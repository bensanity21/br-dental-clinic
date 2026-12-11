<?php
// Staff-only billing list and payment history.
require_once '../../includes/auth.php';
require_once '../../includes/response.php';
require_once '../../includes/db.php';
require_once '../../includes/encrypt.php';

requireRole(['super-admin', 'secretary']);

if (isset($_GET['history_id'])) {
    $id = filter_var($_GET['history_id'], FILTER_VALIDATE_INT, ['options' => ['min_range' => 1]]);
    if (!$id) respondError('Transaction not found.', null, 404);
    $stmt = $pdo->prepare('SELECT id FROM clinic_transactions WHERE id = ?');
    $stmt->execute([$id]);
    if (!$stmt->fetchColumn()) respondError('Transaction not found.', null, 404);
    $stmt = $pdo->prepare('SELECT p.id, p.amount, p.method, p.reference_details, p.paid_at, u.full_name AS recorded_by
        FROM clinic_transaction_payments p LEFT JOIN users u ON u.id = p.recorded_by
        WHERE p.transaction_id = ? ORDER BY p.paid_at DESC, p.id DESC');
    $stmt->execute([$id]);
    $rows = $stmt->fetchAll();
    foreach ($rows as &$row) {
        if (!empty($row['reference_details'])) $row['reference_details'] = decryptData((string)$row['reference_details']) ?? '';
    }
    unset($row);
    header('Cache-Control: no-store, no-cache, must-revalidate, max-age=0');
    respondSuccess('Transaction payment history retrieved.', $rows);
}
if (isset($_GET['addons_for'])) {
    $id = filter_var($_GET['addons_for'], FILTER_VALIDATE_INT, ['options' => ['min_range' => 1]]);
    if (!$id) respondError('Transaction not found.', null, 404);
    $stmt = $pdo->prepare('SELECT transaction_id FROM clinic_transactions WHERE id = ?');
    $stmt->execute([$id]);
    if (!$stmt->fetchColumn()) respondError('Transaction not found.', null, 404);
    $stmt = $pdo->prepare('SELECT addon_id, name_snapshot, amount FROM clinic_transaction_addons WHERE transaction_id = ?');
    $stmt->execute([$id]);
    respondSuccess('Transaction add-ons retrieved.', $stmt->fetchAll());
}

$page = filter_var($_GET['page'] ?? '1', FILTER_VALIDATE_INT, ['options' => ['min_range' => 1]]);
$limit = filter_var($_GET['limit'] ?? '25', FILTER_VALIDATE_INT, ['options' => ['min_range' => 1, 'max_range' => 100]]);
if (!$page || !$limit) respondError('Page and limit must be positive integers.', null, 400);
$status = trim((string)($_GET['status'] ?? ''));
if ($status !== '' && !in_array($status, ['Open', 'Partially paid', 'Paid', 'Cancelled'], true)) {
    respondError('Invalid transaction status.', null, 400);
}
$search = trim((string)($_GET['q'] ?? ''));
if (strlen($search) > 100) respondError('Search text is too long.', null, 400);
$where = [];
$params = [];
if ($status !== '') { $where[] = 't.status = ?'; $params[] = $status; }
if ($search !== '') {
    $where[] = '(u.full_name LIKE ? OR t.service_name LIKE ? OR CAST(t.appointment_id AS CHAR) LIKE ?)';
    $like = '%' . $search . '%';
    array_push($params, $like, $like, $like);
}
// Date range on the visit date (falls back to the invoice date).
foreach (['date_from' => '>=', 'date_to' => '<='] as $key => $operator) {
    $value = $_GET[$key] ?? '';
    if ($value === '') continue;
    $parsed = is_string($value) ? DateTimeImmutable::createFromFormat('!Y-m-d', $value) : false;
    if (!$parsed || $parsed->format('Y-m-d') !== $value) respondError("$key must be a valid YYYY-MM-DD date.", null, 400);
    $where[] = "COALESCE(a.appointment_date, DATE(t.created_at)) $operator ?";
    $params[] = $value;
}
if (($_GET['date_from'] ?? '') !== '' && ($_GET['date_to'] ?? '') !== '' && $_GET['date_from'] > $_GET['date_to']) {
    respondError('date_from must not be later than date_to.', null, 400);
}
$whereSql = $where ? ' WHERE ' . implode(' AND ', $where) : '';
$count = $pdo->prepare('SELECT COUNT(*) FROM clinic_transactions t JOIN users u ON u.id = t.patient_id LEFT JOIN appointments a ON a.id = t.appointment_id' . $whereSql);
$count->execute($params);
$total = (int)$count->fetchColumn();
$pages = max(1, (int)ceil($total / $limit));
$page = min($page, $pages);
// focus_id (from a notification): open the page that holds this row.
$focusRaw = $_GET['focus_id'] ?? '';
if ($focusRaw !== '' && (!is_string($focusRaw) || !ctype_digit($focusRaw) || (int)$focusRaw < 1)) respondError('focus_id must be a positive integer.', null, 400);
if ($focusRaw !== '') {
    $position = $pdo->prepare("SELECT x.rn FROM (
            SELECT t.id, ROW_NUMBER() OVER (ORDER BY CASE t.status
                WHEN 'Open' THEN 1 WHEN 'Partially paid' THEN 2 WHEN 'Paid' THEN 3 WHEN 'Cancelled' THEN 4 ELSE 5
            END ASC, t.created_at DESC, t.id DESC) AS rn
            FROM clinic_transactions t JOIN users u ON u.id = t.patient_id LEFT JOIN appointments a ON a.id = t.appointment_id
            $whereSql
        ) x WHERE x.id = ? LIMIT 1");
    $position->execute(array_merge($params, [(int)$focusRaw]));
    $rowNumber = (int)$position->fetchColumn();
    if ($rowNumber > 0) $page = (int)ceil($rowNumber / $limit);
}
$offset = ($page - 1) * $limit;
$stmt = $pdo->prepare("SELECT t.id, t.appointment_id, t.dental_record_id, t.patient_id, u.full_name AS patient_name,
        t.service_id, t.service_name, s.description AS service_description, s.duration_minutes AS service_duration_minutes,
        s.is_active AS service_is_active, t.currency, t.base_amount, t.discount_amount, t.discount_reason, t.status,
        t.created_at, t.updated_at, a.appointment_date, a.time_slot, a.visit_type,
        COALESCE((SELECT SUM(i.amount) FROM clinic_transaction_addons i WHERE i.transaction_id = t.id), 0) AS addons_total,
        COALESCE((SELECT SUM(p.amount) FROM clinic_transaction_payments p WHERE p.transaction_id = t.id), 0) AS amount_paid
    FROM clinic_transactions t JOIN users u ON u.id = t.patient_id
    LEFT JOIN appointments a ON a.id = t.appointment_id
    LEFT JOIN services s ON s.id = t.service_id
    $whereSql
    ORDER BY CASE t.status
        WHEN 'Open' THEN 1
        WHEN 'Partially paid' THEN 2
        WHEN 'Paid' THEN 3
        WHEN 'Cancelled' THEN 4
        ELSE 5
    END ASC, t.created_at DESC, t.id DESC LIMIT $limit OFFSET $offset");
$stmt->execute($params);
$rows = $stmt->fetchAll();
foreach ($rows as &$row) {
    $row['total_amount'] = max(0, round((float)$row['base_amount'] + (float)$row['addons_total'] - (float)$row['discount_amount'], 2));
    $row['balance_due'] = max(0, round($row['total_amount'] - (float)$row['amount_paid'], 2));
}
unset($row);
respondSuccess('Transactions retrieved.', $rows, 200, ['pagination' => ['page' => $page, 'limit' => $limit, 'total' => $total, 'total_pages' => $pages]]);
