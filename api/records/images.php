<?php
// api/records/images.php - List or upload private clinical images.
require_once '../../includes/auth.php';
require_once '../../includes/response.php';
require_once '../../includes/db.php';
require_once '../../includes/encrypt.php';
require_once '../../includes/activity.php';
require_once '../../includes/private_storage.php';

requireLogin();
$user = currentUser();
$method = strtoupper($_SERVER['REQUEST_METHOD'] ?? 'GET');
if (!in_array($method, ['GET', 'POST', 'DELETE'], true)) respondError('Method not allowed.', null, 405);
requireRole($method === 'GET' ? ['patient', 'super-admin', 'secretary'] : ['super-admin', 'secretary']);

if ($method === 'DELETE') {
    $data = json_decode((string)file_get_contents('php://input'), true);
    $imageId = is_array($data) ? filter_var($data['image_id'] ?? null, FILTER_VALIDATE_INT, ['options' => ['min_range' => 1]]) : false;
    if (!$imageId) respondError('Image not found.', null, 404);
    $imageStmt = $pdo->prepare('SELECT i.storage_name, i.record_id, r.patient_id
        FROM clinical_record_images i JOIN dental_records r ON r.id = i.record_id
        WHERE i.id = ? LIMIT 1');
    $imageStmt->execute([$imageId]);
    $image = $imageStmt->fetch();
    if (!$image || !$image['patient_id'] || !preg_match('/^[a-f0-9]{64}$/', (string)$image['storage_name'])) {
        respondError('Image not found.', null, 404);
    }
    try {
        $path = brPrivateStorageFile('clinical-images', (string)$image['storage_name']);
    } catch (Throwable $e) {
        error_log('Clinical image storage unavailable: ' . $e->getMessage());
        respondError('Private image storage is unavailable.', null, 503);
    }
    try {
        $pdo->beginTransaction();
        $delete = $pdo->prepare('DELETE FROM clinical_record_images WHERE id = ?');
        $delete->execute([$imageId]);
        if ($delete->rowCount() !== 1) {
            $pdo->rollBack();
            respondError('Image not found.', null, 404);
        }
        logActivity($pdo, 'clinical_image.delete', 'clinical_record_images', (int)$imageId,
            'A clinical image was removed from clinical record #' . (int)$image['record_id'] . '.');
        $pdo->commit();
        if (is_file($path) && !@unlink($path)) error_log('Clinical image storage cleanup failed after deleting image #' . (int)$imageId . '.');
        respondSuccess('Clinical image removed.');
    } catch (Throwable $e) {
        if ($pdo->inTransaction()) $pdo->rollBack();
        error_log('Clinical image removal failed: ' . $e->getMessage());
        respondError('The image could not be removed. Please retry.', null, 500);
    }
}

$recordId = filter_var($method === 'POST' ? ($_POST['record_id'] ?? null) : ($_GET['record_id'] ?? null), FILTER_VALIDATE_INT, ['options' => ['min_range' => 1]]);
if (!$recordId) respondError('A valid clinical record is required.', null, 400);
$recordStmt = $pdo->prepare('SELECT id, patient_id FROM dental_records WHERE id = ? LIMIT 1');
$recordStmt->execute([$recordId]);
$record = $recordStmt->fetch();
if (!$record || ($user['role'] === 'patient' && (int)$record['patient_id'] !== (int)$user['id'])) {
    respondError('Clinical record not found.', null, 404);
}

if ($method === 'GET') {
    $stmt = $pdo->prepare('SELECT i.id, i.mime_type, i.byte_size, i.description, i.image_date, i.created_at, u.full_name AS uploader
        FROM clinical_record_images i LEFT JOIN users u ON u.id = i.uploaded_by
        WHERE i.record_id = ? ORDER BY i.image_date DESC, i.id DESC');
    $stmt->execute([$recordId]);
    $images = $stmt->fetchAll();
    foreach ($images as &$image) {
        if (!empty($image['description'])) $image['description'] = decryptData((string)$image['description']) ?? '';
    }
    unset($image);
    header('Cache-Control: no-store, no-cache, must-revalidate, max-age=0');
    respondSuccess('Clinical images retrieved.', $images);
}

$file = $_FILES['image'] ?? null;
if (!is_array($file) || ($file['error'] ?? UPLOAD_ERR_NO_FILE) !== UPLOAD_ERR_OK || !is_uploaded_file($file['tmp_name'] ?? '')) {
    respondError('Choose one image to upload.', null, 422);
}
$maxBytes = 10 * 1024 * 1024;
if ((int)$file['size'] < 1 || (int)$file['size'] > $maxBytes) respondError('Each image must be 10 MB or smaller.', null, 422);
$description = $_POST['description'] ?? '';
$imageDate = $_POST['image_date'] ?? date('Y-m-d');
if (!is_string($description) || mb_strlen(trim($description), 'UTF-8') > 500
    || !is_string($imageDate) || !preg_match('/^\d{4}-\d{2}-\d{2}$/', $imageDate)) {
    respondError('Enter a description of 500 characters or fewer and a valid image date.', null, 422);
}
$parsedDate = DateTimeImmutable::createFromFormat('!Y-m-d', $imageDate);
if (!$parsedDate || $parsedDate->format('Y-m-d') !== $imageDate) respondError('Enter a valid image date.', null, 422);
$count = $pdo->prepare('SELECT COUNT(*) FROM clinical_record_images WHERE record_id = ?');
$count->execute([$recordId]);
if ((int)$count->fetchColumn() >= 50) respondError('This clinical record already has the maximum of 50 images.', null, 409);

try {
    $directory = brPrivateStorageDirectory('clinical-images');
} catch (Throwable $e) {
    error_log('Clinical image storage unavailable: ' . $e->getMessage());
    respondError('Private image storage is unavailable.', null, 503);
}
$storageName = bin2hex(random_bytes(32));
$destination = $directory . DIRECTORY_SEPARATOR . $storageName;
if (!move_uploaded_file($file['tmp_name'], $destination)) respondError('The image could not be stored. Please retry.', null, 500);
@chmod($destination, 0640);
// Checked here, inside the locked folder, because some hosts do not let PHP
// read a file while it is still in the upload folder.
$finfo = new finfo(FILEINFO_MIME_TYPE);
$mime = $finfo->file($destination);
$allowed = ['image/jpeg', 'image/png', 'image/webp'];
if (!in_array($mime, $allowed, true)) {
    @unlink($destination);
    respondError('Upload a JPEG, PNG, or WebP image.', null, 415);
}
$imageInfo = @getimagesize($destination);
if (!$imageInfo || ($imageInfo['mime'] ?? '') !== $mime
    || (int)$imageInfo[0] < 1 || (int)$imageInfo[1] < 1
    || (int)$imageInfo[0] * (int)$imageInfo[1] > 25000000) {
    @unlink($destination);
    respondError('The image file is invalid or exceeds the supported dimensions.', null, 422);
}
try {
    $storedDescription = trim($description) === '' ? null : encryptData(trim($description));
    $pdo->beginTransaction();
    $stmt = $pdo->prepare('INSERT INTO clinical_record_images (record_id, storage_name, mime_type, byte_size, description, image_date, uploaded_by)
        VALUES (?, ?, ?, ?, ?, ?, ?)');
    $stmt->execute([$recordId, $storageName, $mime, (int)$file['size'], $storedDescription, $imageDate, (int)$user['id']]);
    $imageId = (int)$pdo->lastInsertId();
    logActivity($pdo, 'clinical_image.upload', 'clinical_record_images', $imageId,
        'A clinical image was attached to clinical record #' . (int)$recordId . '.');
    $pdo->commit();
    respondSuccess('Clinical image uploaded.', ['id' => $imageId], 201);
} catch (Throwable $e) {
    if ($pdo->inTransaction()) $pdo->rollBack();
    @unlink($destination);
    error_log('Clinical image metadata save failed: ' . $e->getMessage());
    respondError('The image could not be saved. Please retry.', null, 500);
}
