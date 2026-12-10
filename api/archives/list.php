<?php
// api/archives/list.php - List all archived records (super-admin only)
// GET: ?table=users|services|appointments|... (optional)
require_once '../../includes/auth.php';
require_once '../../includes/response.php';
require_once '../../includes/db.php';

requireLogin();
requireRole(['super-admin']);
try {

$tableFilter = $_GET['table'] ?? '';
$query = $_GET['q'] ?? '';
$from = $_GET['date_from'] ?? '';
$to = $_GET['date_to'] ?? '';
$pageRaw = $_GET['page'] ?? '1';
$limitRaw = $_GET['limit'] ?? '25';
if (!is_string($tableFilter) || !is_string($query) || !is_string($from) || !is_string($to)
    || !is_string($pageRaw) || !ctype_digit($pageRaw) || !is_string($limitRaw) || !ctype_digit($limitRaw)) {
    respondError('Archive filters must use valid text and positive numeric pagination values.', null, 400);
}
$query = trim($query);
if (strlen($query) > 100) respondError('Archive search must be 100 characters or fewer.', null, 400);
$page = max(1, (int)$pageRaw);
$limit = min(100, max(1, (int)$limitRaw));
$validDate = static function (string $date): bool {
    $parsed = DateTimeImmutable::createFromFormat('!Y-m-d', $date);
    return $parsed && $parsed->format('Y-m-d') === $date;
};
if (($from !== '' && !$validDate($from)) || ($to !== '' && !$validDate($to)) || ($from !== '' && $to !== '' && $from > $to)) {
    respondError('Archive date filters must be valid dates in YYYY-MM-DD order.', null, 400);
}

$sql = "SELECT id, original_table, record_id, record_data, deleted_by, deleted_at FROM archives WHERE 1=1";
$params = [];
if ($tableFilter) {
    $sql .= ' AND original_table = ?';
    $params[] = $tableFilter;
}
$countSql = str_replace('SELECT id, original_table, record_id, record_data, deleted_by, deleted_at', 'SELECT COUNT(*)', $sql);
$countParams = $params;
if ($from !== '') { $sql .= ' AND deleted_at >= ?'; $countSql .= ' AND deleted_at >= ?'; $params[] = $from . ' 00:00:00'; $countParams[] = $from . ' 00:00:00'; }
if ($to !== '') { $sql .= ' AND deleted_at < DATE_ADD(?, INTERVAL 1 DAY)'; $countSql .= ' AND deleted_at < DATE_ADD(?, INTERVAL 1 DAY)'; $params[] = $to . ' 00:00:00'; $countParams[] = $to . ' 00:00:00'; }
if ($query !== '') {
    $sql .= ' AND (original_table LIKE ? OR record_data LIKE ?)';
    $countSql .= ' AND (original_table LIKE ? OR record_data LIKE ?)';
    $needle = '%' . addcslashes($query, '%_\\') . '%';
    array_push($params, $needle, $needle);
    array_push($countParams, $needle, $needle);
}
$countStmt = $pdo->prepare($countSql);
$countStmt->execute($countParams);
$total = (int)$countStmt->fetchColumn();
$totalPages = max(1, (int)ceil($total / $limit));
$page = min($page, $totalPages);
$sql .= ' ORDER BY deleted_at DESC, id DESC LIMIT ' . $limit . ' OFFSET ' . (($page - 1) * $limit);

$stmt = $pdo->prepare($sql);
$stmt->execute($params);
$archives = $stmt->fetchAll();

// Keep the original snapshot in archives for restore, but return only fields
// needed by the archive summary. In particular, never serialize credentials
// (such as password_hash) or private clinical/contact fields to the browser.
$displayFields = [
    'users' => ['full_name', 'email', 'role'],
    'services' => ['service_name', 'description', 'price', 'duration_minutes', 'is_active'],
    'appointments' => ['appointment_date', 'time_slot', 'patient_id', 'dentist_id', 'service_id', 'status'],
    'dental_records' => ['patient_id', 'patient_name', 'dentist_id', 'treatment_procedure'],
    'dentists' => ['full_name'],
];
foreach ($archives as &$a) {
    $record = json_decode($a['record_data'], true);
    if (!is_array($record)) {
        $a['record_data'] = [];
        continue;
    }
    $allowed = $displayFields[$a['original_table']] ?? [];
    $a['record_data'] = array_intersect_key($record, array_flip($allowed));
    // Add only names needed by the archive summary. The original snapshot stays
    // private and restore continues to use the full record_data value.
    if (in_array($a['original_table'], ['appointments', 'dental_records'], true)) {
        $patientId = (int)($record['patient_id'] ?? 0);
        if ($patientId > 0 && empty($a['record_data']['patient_name'])) {
            $nameLookup = $pdo->prepare('SELECT full_name FROM users WHERE id = ? LIMIT 1');
            $nameLookup->execute([$patientId]);
            $a['record_data']['patient_name'] = $nameLookup->fetchColumn() ?: null;
        }
        $dentistId = (int)($record['dentist_id'] ?? 0);
        if ($dentistId > 0) {
            $dentistLookup = $pdo->prepare('SELECT full_name FROM dentists WHERE id = ? LIMIT 1');
            $dentistLookup->execute([$dentistId]);
            $a['record_data']['dentist_name'] = $dentistLookup->fetchColumn() ?: null;
        }
        $serviceId = (int)($record['service_id'] ?? 0);
        if ($serviceId > 0) {
            $serviceLookup = $pdo->prepare('SELECT service_name FROM services WHERE id = ? LIMIT 1');
            $serviceLookup->execute([$serviceId]);
            $a['record_data']['service_name'] = $serviceLookup->fetchColumn() ?: null;
        }
    }
    // Show the patient's current patient ID in appointment summaries.
    if ($a['original_table'] === 'appointments' && isset($record['patient_id'])) {
        $codeLookup = $pdo->prepare('SELECT patient_code FROM users WHERE id = ? LIMIT 1');
        $codeLookup->execute([(int)$record['patient_id']]);
        $a['record_data']['patient_code'] = $codeLookup->fetchColumn() ?: null;
    }
    // Patients archived in place can be restored but not permanently deleted.
    $a['restore_only'] = false;
    if ($a['original_table'] === 'users') {
        $liveCheck = $pdo->prepare('SELECT archived_at FROM users WHERE id = ? LIMIT 1');
        $liveCheck->execute([(int)$a['record_id']]);
        $a['restore_only'] = !empty($liveCheck->fetchColumn());
    }
    if ($a['original_table'] === 'services') {
        $liveCheck = $pdo->prepare('SELECT id FROM services WHERE id = ? LIMIT 1');
        $liveCheck->execute([(int)$a['record_id']]);
        if ($liveCheck->fetchColumn()) {
            $useCheck = $pdo->prepare('SELECT COUNT(*) FROM appointments WHERE service_id = ?');
            $useCheck->execute([(int)$a['record_id']]);
            $a['restore_only'] = (int)$useCheck->fetchColumn() > 0;
        }
    }
}
unset($a);

respondSuccess('Archived records retrieved', $archives, 200, [
    'pagination' => ['page' => $page, 'limit' => $limit, 'total' => $total, 'total_pages' => $totalPages],
]);
} catch (Throwable $e) {
    error_log('list failed: ' . $e->getMessage());
    if (!headers_sent()) { respondError('Something went wrong. Please try again.', null, 500); }
    exit;
}
