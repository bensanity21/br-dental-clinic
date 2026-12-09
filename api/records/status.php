<?php
// PATCH: { id, status: 'Completed' }
require_once '../../includes/auth.php';
require_once '../../includes/response.php';
require_once '../../includes/db.php';
require_once '../../includes/activity.php';

requireLogin();
requireRole(['super-admin', 'secretary']);
try {

$data = json_decode(file_get_contents('php://input'), true) ?: [];
$id = filter_var($data['id'] ?? null, FILTER_VALIDATE_INT, ['options' => ['min_range' => 1]]);
$status = $data['status'] ?? '';
if (!$id || $status !== 'Completed') {
    respondError('A valid dental record and Completed status are required.', null, 400);
}

$stmt = $pdo->prepare("UPDATE dental_records SET status = 'Completed' WHERE id = ?");
$stmt->execute([$id]);
if ($stmt->rowCount() === 0) {
    $exists = $pdo->prepare('SELECT id, status FROM dental_records WHERE id = ?');
    $exists->execute([$id]);
    $record = $exists->fetch();
    if (!$record) respondError('Dental record not found.', null, 404);
    // Idempotent: already completed is success, not a 500 (double-click / race).
    if ($record['status'] === 'Completed') {
        respondSuccess('Dental record already marked complete.', ['id' => $id, 'status' => 'Completed']);
    }
    respondError('Could not update dental record status.', null, 409);
}

logActivity($pdo, 'record.complete', 'dental_records', (int)$id,
    "Clinical record #$id marked complete.");

respondSuccess('Dental record marked complete.', ['id' => $id, 'status' => 'Completed']);
} catch (Throwable $e) {
    error_log('status failed: ' . $e->getMessage());
    if (!headers_sent()) { respondError('Something went wrong. Please try again.', null, 500); }
    exit;
}
