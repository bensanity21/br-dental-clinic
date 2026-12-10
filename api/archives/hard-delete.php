<?php
// api/archives/hard-delete.php - Permanently delete an archived record (super-admin only)
// POST: { id, confirm: "DELETE" }
require_once '../../includes/auth.php';
require_once '../../includes/response.php';
require_once '../../includes/db.php';
require_once '../../includes/activity.php';

requireLogin();
requireRole(['super-admin']);
try {

$data = json_decode(file_get_contents('php://input'), true);
$archiveId = $data['id'] ?? null;
$confirm = $data['confirm'] ?? '';

if (!$archiveId) { respondError('Archive ID required.', null, 400); }
if ($confirm !== 'DELETE') {
    respondError('Type "DELETE" to confirm permanent deletion.', null, 400);
}

$stmt = $pdo->prepare('SELECT original_table, record_id FROM archives WHERE id = ?');
$stmt->execute([$archiveId]);
$archive = $stmt->fetch();
if (!$archive) { respondError('Archived record not found.', null, 404); }
// Archived patients keep all their data, so their entry can only be restored.
if ($archive['original_table'] === 'users') {
    $live = $pdo->prepare('SELECT archived_at FROM users WHERE id = ? LIMIT 1');
    $live->execute([(int)$archive['record_id']]);
    if (!empty($live->fetchColumn())) {
        respondError('Archived patients keep all their data and can only be restored.', null, 409);
    }
}

$imageNames = [];
if ($archive['original_table'] === 'dental_records') {
    $images = $pdo->prepare('SELECT storage_name FROM clinical_record_images WHERE record_id = ?');
    $images->execute([(int)$archive['record_id']]);
    $imageNames = $images->fetchAll(PDO::FETCH_COLUMN);
}
$pdo->beginTransaction();
$pdo->prepare('DELETE FROM archives WHERE id = ?')->execute([$archiveId]);
if ($archive['original_table'] === 'dental_records') {
    $pdo->prepare('DELETE FROM clinical_record_images WHERE record_id = ?')->execute([(int)$archive['record_id']]);
}
logActivity($pdo, 'archive.purge', 'archives', (int)$archiveId,
    "Archived record #$archiveId permanently deleted.", ['permanent' => true]);
$pdo->commit();
foreach ($imageNames as $storageName) {
    if (is_string($storageName) && preg_match('/^[a-f0-9]{64}$/', $storageName)) {
        $path = __DIR__ . '/../../private-storage/clinical-images/' . $storageName;
        if (is_file($path)) @unlink($path);
    }
}
respondSuccess('Record permanently deleted');
} catch (Throwable $e) {
    if ($pdo->inTransaction()) $pdo->rollBack();
    error_log('hard-delete failed: ' . $e->getMessage());
    if (!headers_sent()) { respondError('Something went wrong. Please try again.', null, 500); }
    exit;
}
