<?php
// api/users/list.php - List users (admin only)
// GET: ?role=patient|doctor|super-admin (optional), ?page=, ?limit=
require_once '../../includes/auth.php';
require_once '../../includes/response.php';
require_once '../../includes/db.php';

requireLogin();
requireRole(['super-admin']);

$roleFilter = $_GET['role'] ?? '';
$pageRaw = $_GET['page'] ?? '1';
$limitRaw = $_GET['limit'] ?? '50';

if (!is_string($pageRaw) || !ctype_digit($pageRaw)
    || !is_string($limitRaw) || !ctype_digit($limitRaw)) {
    respondError('Page and limit must be positive integers.', null, 400);
}
$page = max(1, (int)$pageRaw);
$limit = min(200, max(1, (int)$limitRaw));

$where = ['1=1'];
$params = [];
if ($roleFilter && in_array($roleFilter, ['patient', 'doctor', 'super-admin'], true)) {
    $where[] = 'role = ?';
    $params[] = $roleFilter;
}
$whereSql = implode(' AND ', $where);

$count = $pdo->prepare("SELECT COUNT(*) FROM users WHERE $whereSql");
$count->execute($params);
$total = (int)$count->fetchColumn();
$totalPages = max(1, (int)ceil($total / $limit));
$page = min($page, $totalPages);
$offset = ($page - 1) * $limit;

$stmt = $pdo->prepare("
    SELECT id, full_name, email, phone_number, role, created_at
    FROM users
    WHERE $whereSql
    ORDER BY created_at DESC
    LIMIT $limit OFFSET $offset
");
$stmt->execute($params);
$users = $stmt->fetchAll();

// Phone numbers are encrypted at rest; decrypt them for the staff-facing list.
require_once '../../includes/phone.php';
try {
foreach ($users as &$listedUser) {
    $listedUser['phone_number'] = phoneForDisplay($listedUser['phone_number']);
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
