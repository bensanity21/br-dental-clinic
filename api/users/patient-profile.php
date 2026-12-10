<?php
// api/users/patient-profile.php - Staff view of a patient's profile.
require_once '../../includes/auth.php';
require_once '../../includes/response.php';
require_once '../../includes/db.php';
require_once '../../includes/encrypt.php';
require_once '../../includes/phone.php';

requireLogin();
requireRole(['super-admin', 'secretary']);
$user = currentUser();
$id = filter_input(INPUT_GET, 'id', FILTER_VALIDATE_INT, ['options' => ['min_range' => 1]]);
if (!$id) respondError('A valid patient ID is required.', null, 400);

$stmt = $pdo->prepare("SELECT id, full_name, email, phone_number, emergency_contact, emergency_contact_phone, home_address, date_of_birth, created_at, email_verified_at, suspended_at, suspension_reason, patient_code, archived_at FROM users WHERE id = ? AND role = 'patient' AND email_verified_at IS NOT NULL LIMIT 1");
$stmt->execute([$id]);
$profile = $stmt->fetch();
if (!$profile) respondError('Patient not found.', null, 404);

$profile['phone_number'] = phoneForDisplay($profile['phone_number']);
foreach (['emergency_contact', 'emergency_contact_phone', 'home_address', 'date_of_birth'] as $field) {
    $profile[$field] = $profile[$field] !== null ? decryptData($profile[$field]) : null;
}
$stmt = $pdo->prepare('SELECT COUNT(*) FROM patient_no_show_strikes WHERE patient_id = ? AND revoked_at IS NULL');
$stmt->execute([$id]);
$profile['active_no_show_strikes'] = (int)$stmt->fetchColumn();

$stmt = $pdo->prepare("SELECT COUNT(*) FROM appointments WHERE patient_id = ? AND status = 'Completed'");
$stmt->execute([$id]);
$profile['completed_appointments'] = (int)$stmt->fetchColumn();

$stmt = $pdo->prepare("SELECT a.appointment_date, a.time_slot, a.status, s.service_name
    FROM appointments a LEFT JOIN services s ON s.id = a.service_id
    WHERE a.patient_id = ? AND a.appointment_date >= CURRENT_DATE()
      AND a.status IN ('Pending', 'Approved')
    ORDER BY a.appointment_date ASC, a.time_slot ASC, a.id ASC LIMIT 1");
$stmt->execute([$id]);
$profile['next_appointment'] = $stmt->fetch() ?: null;

$stmt = $pdo->prepare('SELECT record_date, treatment_procedure FROM dental_records WHERE patient_id = ? ORDER BY record_date DESC, id DESC LIMIT 1');
$stmt->execute([$id]);
$profile['latest_record'] = $stmt->fetch() ?: null;
header('Cache-Control: no-store, no-cache, must-revalidate, max-age=0');
try {
respondSuccess('Patient profile retrieved.', $profile);
} catch (Throwable $e) {
    error_log('patient-profile failed: ' . $e->getMessage());
    if (!headers_sent()) { respondError('Something went wrong. Please try again.', null, 500); }
    exit;
}
