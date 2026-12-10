<?php
// api/appointments/all.php - Get all appointments (super-admin/secretary)
// GET only
require_once '../../includes/auth.php';
require_once '../../includes/response.php';
require_once '../../includes/db.php';
require_once '../../includes/encrypt.php';

requireLogin();
requireRole(['super-admin', 'secretary']);

$user = currentUser();

$pageRaw = $_GET['page'] ?? '1';
$page = is_string($pageRaw) && ctype_digit($pageRaw)
    ? filter_var($pageRaw, FILTER_VALIDATE_INT, ['options' => ['min_range' => 1]])
    : false;
if ($page === false) respondError('Page must be a positive integer.', null, 400);

$limitRaw = $_GET['limit'] ?? '50';
$limit = is_string($limitRaw) && ctype_digit($limitRaw)
    ? filter_var($limitRaw, FILTER_VALIDATE_INT, ['options' => ['min_range' => 1]])
    : false;
if ($limit === false) respondError('Limit must be a positive integer.', null, 400);
$limit = min((int)$limit, 200);
$page = (int)$page;
if ($page > intdiv(PHP_INT_MAX, $limit)) respondError('Page is out of range.', null, 400);

$allowedStatuses = ['Pending', 'Approved', 'Completed', 'Cancelled', 'Rescheduled', 'No-show'];
$where = [];
$params = [];
if (isset($_GET['status']) && $_GET['status'] !== '') {
    if (!is_string($_GET['status']) || !in_array($_GET['status'], $allowedStatuses, true)) {
        respondError('Invalid appointment status filter.', null, 400);
    }
    $where[] = 'a.status = ?';
    $params[] = $_GET['status'];
}
foreach (['date_from' => '>=', 'date_to' => '<='] as $key => $operator) {
    if (!isset($_GET[$key]) || $_GET[$key] === '') continue;
    $value = $_GET[$key];
    $parsed = is_string($value) ? DateTimeImmutable::createFromFormat('!Y-m-d', $value) : false;
    if (!$parsed || $parsed->format('Y-m-d') !== $value) {
        respondError("$key must be a valid YYYY-MM-DD date.", null, 400);
    }
    $where[] = "a.appointment_date $operator ?";
    $params[] = $value;
}
if (isset($_GET['date_from'], $_GET['date_to']) && $_GET['date_from'] !== '' && $_GET['date_to'] !== ''
    && $_GET['date_from'] > $_GET['date_to']) {
    respondError('date_from must not be later than date_to.', null, 400);
}
// Free-text search across the columns staff see in the list.
$search = $_GET['q'] ?? '';
if (!is_string($search)) respondError('Search must be text.', null, 400);
$search = trim($search);
if (strlen($search) > 100) respondError('Search must be 100 characters or fewer.', null, 400);
if ($search !== '') {
    $needle = '%' . addcslashes($search, '%_\\') . '%';
    $searchParts = ['u.full_name LIKE ?', 's.service_name LIKE ?', 'd.full_name LIKE ?', 'a.visit_type LIKE ?', 'a.status LIKE ?'];
    array_push($params, $needle, $needle, $needle, $needle, $needle);
    if (ctype_digit(ltrim($search, '#'))) {
        $searchParts[] = 'a.id = ?';
        $params[] = (int)ltrim($search, '#');
    }
    $where[] = '(' . implode(' OR ', $searchParts) . ')';
}
$whereSql = $where ? 'WHERE ' . implode(' AND ', $where) : '';

// Sorting: Pending appointments always come first (across every page), then
// the chosen column is applied within the Pending group and within the rest.
$sortRaw = $_GET['sort'] ?? 'date';
$dirRaw = $_GET['dir'] ?? 'desc';
$sortColumns = [
    'date' => ["a.appointment_date", "STR_TO_DATE(a.time_slot, '%h:%i %p')"],
    'patient' => ['u.full_name'],
    'service' => ['s.service_name'],
    'dentist' => ['d.full_name'],
    'status' => ['a.status'],
    'payment' => ['pt.status', 'pt.amount'],
];
if (!is_string($sortRaw) || !isset($sortColumns[$sortRaw])) respondError('Unsupported sort column.', null, 400);
if (!is_string($dirRaw) || !in_array(strtolower($dirRaw), ['asc', 'desc'], true)) respondError('Sort direction must be asc or desc.', null, 400);
$direction = strtolower($dirRaw) === 'asc' ? 'ASC' : 'DESC';
$orderSql = "(a.status = 'Pending') DESC, "
    . implode(', ', array_map(static fn(string $column): string => "$column $direction", $sortColumns[$sortRaw]))
    . ", a.id $direction";

$count = $pdo->prepare("SELECT COUNT(*) FROM appointments a
    LEFT JOIN services s ON a.service_id = s.id
    LEFT JOIN users u ON a.patient_id = u.id
    LEFT JOIN dentists d ON a.dentist_id = d.id
    $whereSql");
$count->execute($params);
$total = (int)$count->fetchColumn();

// focus_id (from a notification): open the page that holds this appointment
// under the current filters and sort, and tell the client which page that is.
$focusRaw = $_GET['focus_id'] ?? '';
$focusFound = null;
if ($focusRaw !== '') {
    if (!is_string($focusRaw) || !ctype_digit($focusRaw) || (int)$focusRaw < 1) respondError('focus_id must be a positive integer.', null, 400);
    $position = $pdo->prepare("SELECT x.rn FROM (
            SELECT a.id, ROW_NUMBER() OVER (ORDER BY $orderSql) AS rn
            FROM appointments a
            LEFT JOIN services s ON a.service_id = s.id
            LEFT JOIN users u ON a.patient_id = u.id
            LEFT JOIN dentists d ON a.dentist_id = d.id
            LEFT JOIN payment_transactions pt ON pt.appointment_id = a.id
            $whereSql
        ) x WHERE x.id = ? LIMIT 1");
    $position->execute(array_merge($params, [(int)$focusRaw]));
    $rowNumber = (int)$position->fetchColumn();
    $focusFound = $rowNumber > 0;
    if ($focusFound) $page = (int)ceil($rowNumber / $limit);
}
$offset = ($page - 1) * $limit;

$stmt = $pdo->prepare("
    SELECT a.id, a.patient_id, a.dentist_id, a.service_id, a.appointment_date, a.time_slot, a.notes, a.visit_type, a.status, a.created_at,
           s.service_name, s.price,
           u.full_name AS patient_name, u.email AS patient_email, u.phone_number AS patient_phone,
           d.full_name AS dentist_name,
           pt.id AS payment_id, pt.method AS payment_method, pt.status AS payment_status,
           pt.amount AS payment_amount, pt.created_at AS payment_created_at, pt.paid_at AS payment_paid_at
    FROM appointments a
    LEFT JOIN services s ON a.service_id = s.id
    LEFT JOIN users u ON a.patient_id = u.id
    LEFT JOIN dentists d ON a.dentist_id = d.id
    LEFT JOIN payment_transactions pt ON pt.appointment_id = a.id
    $whereSql
    ORDER BY $orderSql
    LIMIT $limit OFFSET $offset
");
$stmt->execute($params);

$appointments = $stmt->fetchAll();
foreach ($appointments as &$appointment) {
    if ($appointment['notes'] !== null) {
        $appointment['notes'] = decryptData((string)$appointment['notes']);
    }
}
unset($appointment);

// The stored phone number is ciphertext; decrypt it for staff looking at the
// appointment list. Anything unencrypted (legacy) passes through unchanged.
require_once '../../includes/phone.php';
try {
foreach ($appointments as &$appointment) {
    if (array_key_exists('patient_phone', $appointment)) {
        $appointment['patient_phone'] = phoneForDisplay($appointment['patient_phone']);
    }
}
unset($appointment);

// Keep data as the same flat array for existing frontend callers; pagination
// is exposed both as top-level (legacy) and under meta (respondSuccess).
respondSuccess('All appointments retrieved', $appointments, 200, [
    'pagination' => [
        'page' => $page,
        'limit' => $limit,
        'total' => $total,
        'total_pages' => (int)ceil($total / $limit),
    ],
    'focus' => $focusFound === null ? null : ['id' => (int)$focusRaw, 'found' => $focusFound, 'page' => $page],
]);
} catch (Throwable $e) {
    error_log('all failed: ' . $e->getMessage());
    if (!headers_sent()) { respondError('Something went wrong. Please try again.', null, 500); }
    exit;
}
