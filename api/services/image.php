<?php
// Private service image upload and authorized image delivery.
require_once '../../includes/auth.php';
require_once '../../includes/response.php';
require_once '../../includes/db.php';
require_once '../../includes/activity.php';
require_once '../../includes/service_images.php';
require_once '../../includes/private_storage.php';

if (!serviceImageColumnAvailable($pdo)) {
    respondError('Service image storage is not initialized. Apply database/migrate-service-images.sql, then retry.', null, 503);
}

$method = strtoupper((string)($_SERVER['REQUEST_METHOD'] ?? 'GET'));
if ($method === 'POST') {
    requireRole(['super-admin']);
    $serviceId = filter_var($_POST['service_id'] ?? null, FILTER_VALIDATE_INT, ['options' => ['min_range' => 1]]);
    $file = $_FILES['image'] ?? null;
    if (!$serviceId || !is_array($file) || ($file['error'] ?? UPLOAD_ERR_NO_FILE) !== UPLOAD_ERR_OK
        || !is_uploaded_file($file['tmp_name'] ?? '')) respondError('Choose a valid service image.', null, 422);
    if ((int)$file['size'] < 1 || (int)$file['size'] > 5 * 1024 * 1024) respondError('Service images must be 5 MB or smaller.', null, 422);
    try {
        $directory = brPrivateStorageDirectory('service-images');
    } catch (Throwable $e) {
        error_log('Service image storage unavailable: ' . $e->getMessage());
        respondError('Private image storage is unavailable.', null, 503);
    }
    $name = bin2hex(random_bytes(32));
    $target = $directory . DIRECTORY_SEPARATOR . $name;
    if (!move_uploaded_file($file['tmp_name'], $target)) respondError('The image could not be stored. Please retry.', null, 500);
    @chmod($target, 0640);
    // Checked here, inside the locked folder, because some hosts do not let PHP
    // read a file while it is still in the upload folder.
    $mime = (new finfo(FILEINFO_MIME_TYPE))->file($target);
    if (!in_array($mime, ['image/jpeg', 'image/png', 'image/webp'], true)) {
        @unlink($target);
        respondError('Upload a JPEG, PNG, or WebP image.', null, 415);
    }
    $info = @getimagesize($target);
    if (!$info || ($info['mime'] ?? '') !== $mime || (int)$info[0] * (int)$info[1] > 20000000) {
        @unlink($target);
        respondError('The image file is invalid or too large.', null, 422);
    }
    try {
        $pdo->beginTransaction();
        $lock = $pdo->prepare('SELECT image_name FROM services WHERE id = ? FOR UPDATE');
        $lock->execute([$serviceId]);
        $oldName = $lock->fetchColumn();
        if ($oldName === false) {
            $pdo->rollBack();
            @unlink($target);
            respondError('Service not found.', null, 404);
        }
        $update = $pdo->prepare('UPDATE services SET image_name = ? WHERE id = ?');
        $update->execute([$name, $serviceId]);
        logActivity($pdo, 'service.image.update', 'services', (int)$serviceId, 'Service image added or replaced.');
        $pdo->commit();
    } catch (Throwable $e) {
        if ($pdo->inTransaction()) $pdo->rollBack();
        @unlink($target);
        error_log('Service image metadata update failed: ' . $e->getMessage());
        respondError('The service image could not be saved.', null, 500);
    }
    if (is_string($oldName) && preg_match('/^[a-f0-9]{64}$/', $oldName)) {
        $oldPath = $directory . DIRECTORY_SEPARATOR . $oldName;
        if (is_file($oldPath)) @unlink($oldPath);
    }
    respondSuccess('Service image saved.');
}

if ($method !== 'GET') respondError('Method not allowed.', null, 405);
$serviceId = filter_var($_GET['id'] ?? null, FILTER_VALIDATE_INT, ['options' => ['min_range' => 1]]);
if (!$serviceId) respondError('Image not found.', null, 404);
$stmt = $pdo->prepare('SELECT image_name, is_active FROM services WHERE id = ? LIMIT 1');
$stmt->execute([$serviceId]);
$service = $stmt->fetch();
if (!$service || !$service['image_name']) respondError('Image not found.', null, 404);
if (!(int)$service['is_active']) {
    requireRole(['super-admin']);
}
$name = (string)$service['image_name'];
if (!preg_match('/^[a-f0-9]{64}$/', $name)) respondError('Image not found.', null, 404);
try {
    $path = brPrivateStorageFile('service-images', $name);
} catch (Throwable $e) {
    error_log('Service image storage unavailable: ' . $e->getMessage());
    respondError('Private image storage is unavailable.', null, 503);
}
if (!is_file($path)) respondError('Image not found.', null, 404);
$mime = (new finfo(FILEINFO_MIME_TYPE))->file($path);
if (!in_array($mime, ['image/jpeg', 'image/png', 'image/webp'], true)) respondError('Image not found.', null, 404);
header('Content-Type: ' . $mime);
header('Content-Length: ' . (string)filesize($path));
header('Cache-Control: private, no-store');
header('X-Content-Type-Options: nosniff');
readfile($path);
