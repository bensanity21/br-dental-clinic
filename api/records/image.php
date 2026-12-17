<?php
// api/records/image.php - Stream one image after record-level authorization.
require_once '../../includes/auth.php';
require_once '../../includes/response.php';
require_once '../../includes/db.php';
require_once '../../includes/private_storage.php';

requireLogin();
requireRole(['patient', 'super-admin', 'secretary']);
$user = currentUser();
$imageId = filter_input(INPUT_GET, 'id', FILTER_VALIDATE_INT, ['options' => ['min_range' => 1]]);
if (!$imageId) respondError('Image not found.', null, 404);
$stmt = $pdo->prepare('SELECT i.storage_name, i.mime_type, i.record_id, r.patient_id
    FROM clinical_record_images i LEFT JOIN dental_records r ON r.id = i.record_id
    WHERE i.id = ? LIMIT 1');
$stmt->execute([$imageId]);
$image = $stmt->fetch();
if (!$image || !$image['patient_id'] || ($user['role'] === 'patient' && (int)$image['patient_id'] !== (int)$user['id'])) {
    respondError('Image not found.', null, 404);
}
if (!preg_match('/^[a-f0-9]{64}$/', (string)$image['storage_name'])
    || !in_array($image['mime_type'], ['image/jpeg', 'image/png', 'image/webp'], true)) {
    respondError('Image not found.', null, 404);
}
try {
    $path = brPrivateStorageFile('clinical-images', (string)$image['storage_name']);
} catch (Throwable $e) {
    error_log('Clinical image storage unavailable: ' . $e->getMessage());
    respondError('Private image storage is unavailable.', null, 503);
}
// On Windows/XAMPP, PHP's is_readable() can report false for files chmod'd
// to Unix-style 0640 even though readfile() can read them under the Apache user.
if (!is_file($path)) respondError('Image not found.', null, 404);
header('Content-Type: ' . $image['mime_type']);
header('Content-Length: ' . (string)filesize($path));
header('Content-Disposition: inline; filename="clinical-image"');
header('X-Content-Type-Options: nosniff');
header('Cache-Control: private, no-store, no-cache, must-revalidate, max-age=0');
header("Content-Security-Policy: default-src 'none'; sandbox");
readfile($path);
exit;
