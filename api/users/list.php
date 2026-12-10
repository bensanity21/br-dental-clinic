<?php
// api/users/list.php - List users (super-admin); Secretaries may list patients only.
// GET: ?role=patient|super-admin (optional), ?q=search, ?date_from=, ?date_to=, ?page=, ?limit=
// The doctor login role has been removed; clinic dentists live in the
// `dentists` directory table and are managed from the Availability page.
require_once '../../includes/auth.php';
require_once '../../includes/response.php';
require_once '../../includes/db.php';

requireLogin();
requireRole(['super-admin', 'secretary']);
$user = currentUser();

$roleFilter = $_GET['role'] ?? '';
if ($user['role'] === 'secretary') {
    // A Secretary can read the patient directory, never other staff accounts.
    $roleFilter = 'patient';
}
$qRaw = $_GET['q'] ?? '';
$q = is_string($qRaw) ? trim($qRaw) : '';
$pageRaw = $_GET['page'] ?? '1';
$limitRaw = $_GET['limit'] ?? '50';

if (!is_string($pageRaw) || !ctype_digit($pageRaw)
    || !is_string($limitRaw) || !ctype_digit($limitRaw)) {
    respondError('Page and limit must be positive integers.', null, 400);
}
$page = max(1, (int)$pageRaw);
$limit = min(200, max(1, (int)$limitRaw));
if (strlen($q) > 100) $q = substr($q, 0, 100);
$dateFrom = $_GET['date_from'] ?? '';
$dateTo = $_GET['date_to'] ?? '';
$validDate = static function ($date): bool {
    if (!is_string($date)) return false;
    $parsed = DateTimeImmutable::createFromFormat('!Y-m-d', $date);
    return $parsed && $parsed->format('Y-m-d') === $date;
};
if (($dateFrom !== '' && !$validDate($dateFrom)) || ($dateTo !== '' && !$validDate($dateTo))
    || ($dateFrom !== '' && $dateTo !== '' && $dateFrom > $dateTo)) {
    respondError('Registration date filters must be valid dates in YYYY-MM-DD order.', null, 400);
}

$where = ['u.archived_at IS NULL', "(u.role <> 'patient' OR u.email_verified_at IS NOT NULL)"];
$params = [];
if ($roleFilter && in_array($roleFilter, ['patient', 'super-admin'], true)) {
    $where[] = 'u.role = ?';
    $params[] = $roleFilter;
} else {
    $where[] = "u.role IN ('patient', 'super-admin')";
}
if ($q !== '') {
    $like = '%' . addcslashes($q, '%_\\') . '%';
    $where[] = '(u.full_name LIKE ? OR u.email LIKE ?)';
    $params[] = $like;
    $params[] = $like;
}
if ($dateFrom !== '') { $where[] = 'u.created_at >= ?'; $params[] = $dateFrom . ' 00:00:00'; }
if ($dateTo !== '') { $where[] = 'u.created_at < DATE_ADD(?, INTERVAL 1 DAY)'; $params[] = $dateTo . ' 00:00:00'; }

$whereSql = implode(' AND ', $where);

$count = $pdo->prepare("SELECT COUNT(*) FROM users u WHERE $whereSql");
$count->execute($params);
$total = (int)$count->fetchColumn();
$totalPages = max(1, (int)ceil($total / $limit));
$page = min($page, $totalPages);
$offset = ($page - 1) * $limit;

$stmt = $pdo->prepare("
    SELECT u.id, u.patient_code, u.full_name, u.email, u.phone_number, u.role, u.created_at
    FROM users u
    WHERE $whereSql
    ORDER BY u.full_name ASC, u.id DESC
    LIMIT $limit OFFSET $offset
");
$stmt->execute($params);
$users = $stmt->fetchAll();

// Phone numbers are encrypted at rest; decrypt them for the staff-facing list.
require_once '../../includes/phone.php';
try {
foreach ($users as &$listedUser) {
    $listedUser['phone_number'] = phoneForDisplay($listedUser['phone_number']);
    // Lets the page hide Delete on the signed-in admin's own row.
    $listedUser['is_self'] = (int)$listedUser['id'] === (int)($user['id'] ?? 0);
}
unset($listedUser);

respondSuccess('Users retrieved', $users, 200, [
    'pagination' => [
        'page' => $page,
        'limit' => $limit,
        'total' => $total,
        'total_pages' => $totalPages,
    ],
]);
} catch (Throwable $e) {
    error_log('list failed: ' . $e->getMessage());
    if (!headers_sent()) { respondError('Something went wrong. Please try again.', null, 500); }
    exit;
}
