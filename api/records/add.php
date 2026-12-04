<?php
// api/records/add.php - Add a dental record (super-admin only)
// POST: { patient_name, patient_id?, dentist_id, service_id, patient_contact, clinical_notes, record_date, record_time }
require_once '../../includes/auth.php';
require_once '../../includes/response.php';
require_once '../../includes/db.php';
require_once '../../includes/activity.php';
require_once '../../includes/phone.php';
require_once '../../includes/notifications.php';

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

if ($patientName === '' || strlen($patientName) > 255
    || !filter_var($dentistId, FILTER_VALIDATE_INT, ['options' => ['min_range' => 1]])
    || !filter_var($serviceId, FILTER_VALIDATE_INT, ['options' => ['min_range' => 1]])
    || strlen($contact) > 40) {
    respondError('Enter a patient name and choose a service and attending doctor. Contact number must be 40 characters or fewer.', null, 400);
}
if ($rawNotes !== null && !is_string($rawNotes)) {
    respondError('Clinical notes must be text.', null, 422);
}
$clinicalNotes = is_string($rawNotes) ? trim($rawNotes) : '';
if ($clinicalNotes !== '' && mb_strlen($clinicalNotes, 'UTF-8') > 5000) {
    respondError('Clinical notes must be 5,000 characters or fewer.', null, 422);
}

if ($patientId !== null && $patientId !== '' && !filter_var($patientId, FILTER_VALIDATE_INT, ['options' => ['min_range' => 1]])) {
    respondError('Patient account reference is invalid.', null, 400);
}

$dateValue = DateTimeImmutable::createFromFormat('!Y-m-d', (string)$date);
if (!$dateValue || $dateValue->format('Y-m-d') !== $date) {
    respondError('Enter a valid clinical record date.', null, 400);
}
if (!is_string($time) || !preg_match('/^(?:[01]\d|2[0-3]):[0-5]\d$/', $time)) {
    respondError('Enter a valid clinical record time.', null, 400);
}

$patientId = ($patientId === '' || $patientId === null) ? null : (int)$patientId;

// Phone numbers are stored encrypted, so matching uses the keyed blind index
// rather than the ciphertext (which differs on every save). See includes/phone.php.
$contactIndex = phoneBlindIndex($contact);

if ($patientId !== null) {
    $patientStmt = $pdo->prepare("SELECT id FROM users WHERE id = ? AND role = 'patient' LIMIT 1");
    $patientStmt->execute([$patientId]);
    if (!$patientStmt->fetch()) respondError('The selected patient account could not be found.', null, 404);
} elseif ($contact !== '') {
    // Link a matching registered patient only when name + phone identify one
    // account uniquely; otherwise preserve this as a standalone record.
    // If the phone cannot be indexed, name alone is never enough to link.
    if ($contactIndex !== null) {
        $matchStmt = $pdo->prepare(
            "SELECT id FROM users
             WHERE role = 'patient' AND full_name = ? AND phone_number_hash = ?
             LIMIT 2"
        );
        $matchStmt->execute([$patientName, $contactIndex]);
        $matches = $matchStmt->fetchAll();
        if (count($matches) === 1) $patientId = (int)$matches[0]['id'];
    }
}

$serviceStmt = $pdo->prepare('SELECT service_name FROM services WHERE id = ? LIMIT 1');
$serviceStmt->execute([$serviceId]);
$service = $serviceStmt->fetch();
if (!$service) respondError('The selected service is no longer available.', null, 404);
$treatment = $service['service_name'];

$dentistExists = $pdo->prepare('SELECT id FROM dentists WHERE id = ? LIMIT 1');
$dentistExists->execute([$dentistId]);
if (!$dentistExists->fetch()) respondError('The selected attending doctor could not be found.', null, 404);

// The contact captured on the record is personal data too, so it is encrypted
// at rest and given a blind index so the record can still be matched later.
$contactStored = phoneForStorage($contact);

// Clinical notes are PHI: encrypt at rest with the same AES-GCM helper used
// for appointment notes. Empty notes stay NULL so the column stays sparse.
require_once '../../includes/encrypt.php';
$storedNotes = $clinicalNotes === '' ? null : encryptData($clinicalNotes);

$stmt = $pdo->prepare("
    INSERT INTO dental_records (patient_id, patient_name, dentist_id, treatment_procedure, clinical_notes, record_date, record_time, patient_contact, patient_contact_index, status)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'In Progress')
");
$stmt->execute([$patientId, $patientName, $dentistId, $treatment, $storedNotes, $date, $time, $contactStored['cipher'], $contactStored['hash']]);

// Capture the new id immediately. Anything that inserts another row before
// this point would overwrite lastInsertId(), and createInAppNotification()
// below does exactly that.
$newRecordId = (int)$pdo->lastInsertId();

// Notify patient
if ($patientId !== null) {
    createInAppNotification($pdo, (int)$patientId, "A new dental record was added on $date.");
}

logActivity($pdo, 'record.create', 'dental_records', $newRecordId,
    "Clinical record #$newRecordId added.");

respondSuccess('Dental record added', ['id' => $newRecordId], 201);
} catch (Throwable $e) {
    error_log('add failed: ' . $e->getMessage());
    if (!headers_sent()) { respondError('Something went wrong. Please try again.', null, 500); }
    exit;
}
