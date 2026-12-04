<?php
// api/records/add.php - Add a dental record (super-admin only)
// POST: { patient_id, patient_name, dentist_id, service_id, patient_contact, clinical_notes, record_date, record_time }
// patient_id is required: staff pick a patient from the A-Z dropdown.
require_once '../../includes/auth.php';
require_once '../../includes/response.php';
require_once '../../includes/db.php';
require_once '../../includes/activity.php';
require_once '../../includes/phone.php';
require_once '../../includes/notifications.php';
require_once '../../includes/encrypt.php';

requireLogin();
requireRole(['super-admin']);
try {

$user = currentUser();
$data = json_decode(file_get_contents('php://input'), true) ?: [];

$patientId = $data['patient_id'] ?? null;
$patientName = trim((string)($data['patient_name'] ?? ''));
$dentistId = $data['dentist_id'] ?? null;
$serviceId = $data['service_id'] ?? null;
$contact = trim($data['patient_contact'] ?? '');
$date = $data['record_date'] ?? date('Y-m-d');
$time = $data['record_time'] ?? '';
$rawNotes = $data['clinical_notes'] ?? null;

if (!filter_var($patientId, FILTER_VALIDATE_INT, ['options' => ['min_range' => 1]])) {
    respondError('Select a patient from the dropdown list.', null, 422);
}
$patientId = (int)$patientId;

if ($patientName === '' || strlen($patientName) > 255
    || !filter_var($dentistId, FILTER_VALIDATE_INT, ['options' => ['min_range' => 1]])
    || !filter_var($serviceId, FILTER_VALIDATE_INT, ['options' => ['min_range' => 1]])
    || strlen($contact) > 40) {
    respondError('Choose a patient, service, and attending doctor. Contact number must be 40 characters or fewer.', null, 400);
}
if ($rawNotes !== null && !is_string($rawNotes)) {
    respondError('Clinical notes must be text.', null, 422);
}
$clinicalNotes = is_string($rawNotes) ? trim($rawNotes) : '';
if ($clinicalNotes !== '' && mb_strlen($clinicalNotes, 'UTF-8') > 5000) {
    respondError('Clinical notes must be 5,000 characters or fewer.', null, 422);
}

$dateValue = DateTimeImmutable::createFromFormat('!Y-m-d', (string)$date);
if (!$dateValue || $dateValue->format('Y-m-d') !== $date) {
    respondError('Enter a valid clinical record date.', null, 400);
}
if (!is_string($time) || !preg_match('/^(?:[01]\d|2[0-3]):[0-5]\d$/', $time)) {
    respondError('Enter a valid clinical record time.', null, 400);
}

// Resolve the registered patient; always store their canonical name.
$patientStmt = $pdo->prepare("SELECT id, full_name FROM users WHERE id = ? AND role = 'patient' LIMIT 1");
$patientStmt->execute([$patientId]);
$patientRow = $patientStmt->fetch();
if (!$patientRow) respondError('The selected patient could not be found.', null, 404);
$patientName = (string)$patientRow['full_name'];

$contactIndex = phoneBlindIndex($contact);

$serviceStmt = $pdo->prepare('SELECT service_name FROM services WHERE id = ? LIMIT 1');
$serviceStmt->execute([$serviceId]);
$service = $serviceStmt->fetch();
if (!$service) respondError('The selected service is no longer available.', null, 404);
$treatment = $service['service_name'];

$dentistExists = $pdo->prepare('SELECT id FROM dentists WHERE id = ? LIMIT 1');
$dentistExists->execute([$dentistId]);
if (!$dentistExists->fetch()) respondError('The selected attending doctor could not be found.', null, 404);

$contactStored = phoneForStorage($contact);
$storedNotes = $clinicalNotes === '' ? null : encryptData($clinicalNotes);

$stmt = $pdo->prepare("
    INSERT INTO dental_records (patient_id, patient_name, dentist_id, treatment_procedure, clinical_notes, record_date, record_time, patient_contact, patient_contact_index, status)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'In Progress')
");
$stmt->execute([$patientId, $patientName, $dentistId, $treatment, $storedNotes, $date, $time, $contactStored['cipher'], $contactStored['hash']]);

$newRecordId = (int)$pdo->lastInsertId();
createInAppNotification($pdo, $patientId, "A new dental record was added on $date.");
logActivity($pdo, 'record.create', 'dental_records', $newRecordId,
    "Clinical record #$newRecordId added.");

respondSuccess('Dental record added', ['id' => $newRecordId, 'patient_id' => $patientId], 201);
} catch (Throwable $e) {
    error_log('add failed: ' . $e->getMessage());
    if (!headers_sent()) { respondError('Something went wrong. Please try again.', null, 500); }
    exit;
}
