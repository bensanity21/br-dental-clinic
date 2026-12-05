<?php
// api/records/add.php - Add a dental record (super-admin only)
// Structured EHR fields + patient picker (patient_id required).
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

$chiefComplaint = trim((string)($data['chief_complaint'] ?? ''));
$diagnosis = trim((string)($data['diagnosis'] ?? ''));
$teethTreated = trim((string)($data['teeth_treated'] ?? ''));
$toothSurfaces = trim((string)($data['tooth_surfaces'] ?? ''));
$materialsUsed = trim((string)($data['materials_used'] ?? ''));
$anesthesiaUsed = trim((string)($data['anesthesia_used'] ?? ''));
$followUpDate = trim((string)($data['follow_up_date'] ?? ''));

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
if (mb_strlen($chiefComplaint, 'UTF-8') > 255 || mb_strlen($diagnosis, 'UTF-8') > 255
    || mb_strlen($teethTreated, 'UTF-8') > 100 || mb_strlen($toothSurfaces, 'UTF-8') > 100
    || mb_strlen($materialsUsed, 'UTF-8') > 255 || mb_strlen($anesthesiaUsed, 'UTF-8') > 255) {
    respondError('One of the clinical fields exceeds the maximum length.', null, 422);
}
if ($followUpDate !== '') {
    $fu = DateTimeImmutable::createFromFormat('!Y-m-d', $followUpDate);
    if (!$fu || $fu->format('Y-m-d') !== $followUpDate) {
        respondError('Follow-up date must be YYYY-MM-DD.', null, 400);
    }
}

$dateValue = DateTimeImmutable::createFromFormat('!Y-m-d', (string)$date);
if (!$dateValue || $dateValue->format('Y-m-d') !== $date) {
    respondError('Enter a valid clinical record date.', null, 400);
}
if (!is_string($time) || !preg_match('/^(?:[01]\d|2[0-3]):[0-5]\d$/', $time)) {
    respondError('Enter a valid clinical record time.', null, 400);
}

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
    INSERT INTO dental_records (
        patient_id, patient_name, dentist_id, treatment_procedure, clinical_notes,
        chief_complaint, diagnosis, teeth_treated, tooth_surfaces,
        materials_used, anesthesia_used, follow_up_date,
        record_date, record_time, patient_contact, patient_contact_index, status
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'In Progress')
");
$stmt->execute([
    $patientId, $patientName, $dentistId, $treatment, $storedNotes,
    $chiefComplaint !== '' ? $chiefComplaint : null,
    $diagnosis !== '' ? $diagnosis : null,
    $teethTreated !== '' ? $teethTreated : null,
    $toothSurfaces !== '' ? $toothSurfaces : null,
    $materialsUsed !== '' ? $materialsUsed : null,
    $anesthesiaUsed !== '' ? $anesthesiaUsed : null,
    $followUpDate !== '' ? $followUpDate : null,
    $date, $time, $contactStored['cipher'], $contactStored['hash'],
]);

$newRecordId = (int)$pdo->lastInsertId();
createInAppNotification($pdo, $patientId, "A new dental record was added on $date.");

// Optional CRM follow-up when a follow-up date was set.
if ($followUpDate !== '') {
    $fuTitle = 'Follow-up: ' . ($diagnosis !== '' ? $diagnosis : $treatment) . ($teethTreated !== '' ? ' (teeth ' . $teethTreated . ')' : '');
    $pdo->prepare(
        "INSERT INTO follow_up_tasks (patient_id, title, notes, due_date, status, created_by)
         VALUES (?, ?, ?, ?, 'open', ?)"
    )->execute([
        $patientId,
        mb_substr($fuTitle, 0, 150),
        'Auto-created from dental record #' . $newRecordId,
        $followUpDate,
        (int)$user['id'],
    ]);
}

logActivity($pdo, 'record.create', 'dental_records', $newRecordId,
    "Clinical record #$newRecordId added.");

respondSuccess('Dental record added', ['id' => $newRecordId, 'patient_id' => $patientId], 201);
} catch (Throwable $e) {
    error_log('add failed: ' . $e->getMessage());
    if (!headers_sent()) { respondError('Something went wrong. Please try again.', null, 500); }
    exit;
}
