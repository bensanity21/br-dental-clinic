<?php
// api/dentists/create.php - Create a clinic dentist directory record (super-admin only)
// Dentists are staff directory rows used for booking/availability. They do not
// have login accounts — the doctor role has been removed from the system.
// POST: { full_name, specialization?, phone_number? }
require_once '../../includes/auth.php';
require_once '../../includes/response.php';
require_once '../../includes/db.php';
require_once '../../includes/activity.php';
require_once '../../includes/phone.php';
require_once '../../includes/encrypt.php';

requireLogin();
requireRole(['super-admin']);

if (($_SERVER['REQUEST_METHOD'] ?? '') !== 'POST') {
    header('Allow: POST');
    respondError('Method not allowed.', null, 405);
}

$data = json_decode(file_get_contents('php://input'), true) ?: [];
$fullName = trim((string)($data['full_name'] ?? ''));
$specialization = trim((string)($data['specialization'] ?? ''));
$phone = trim((string)($data['phone_number'] ?? ''));

$nameLength = function_exists('mb_strlen') ? mb_strlen($fullName, 'UTF-8') : strlen($fullName);
if ($nameLength < 2 || $nameLength > 100) {
    respondError('Enter a dentist name between 2 and 100 characters.', null, 422);
}
if (function_exists('mb_strlen') ? mb_strlen($specialization, 'UTF-8') > 100 : strlen($specialization) > 100) {
    respondError('Specialization must be 100 characters or fewer.', null, 422);
}
if ($phone !== '' && (strlen($phone) > 20 || !preg_match('/^\+?[0-9 ()\-\.]{7,20}$/', $phone))) {
    respondError('Enter a valid phone number using digits, spaces, +, parentheses, periods, or hyphens.', null, 422);
}

$phoneStored = phoneForStorage($phone);

try {
    $pdo->beginTransaction();
    $stmt = $pdo->prepare('INSERT INTO dentists (user_id, full_name, specialization, phone_number) VALUES (NULL, ?, ?, ?)');
    $stmt->execute([$fullName, $specialization !== '' ? $specialization : null, $phoneStored['cipher']]);
    $dentistId = (int)$pdo->lastInsertId();

    logActivity($pdo, 'dentist.create', 'dentists', $dentistId,
        'Clinic dentist directory entry created.',
        ['name' => $fullName]);
    $pdo->commit();
} catch (Throwable $e) {
    if ($pdo->inTransaction()) $pdo->rollBack();
    error_log('dentist create failed: ' . $e->getMessage());
    respondError('Could not create the dentist entry.', null, 500);
}

respondSuccess('Dentist added to the clinic directory', ['id' => $dentistId], 201);
