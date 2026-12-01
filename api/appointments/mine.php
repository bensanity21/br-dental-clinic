<?php
// api/appointments/mine.php - Appointments for the signed-in user
// GET only
// - patient: their own appointments
// - doctor: appointments assigned to their dentist profile
// - super-admin: all appointments (staff overview)
require_once '../../includes/auth.php';
require_once '../../includes/response.php';
require_once '../../includes/db.php';
require_once '../../includes/encrypt.php';

requireLogin();
requireRole(['patient', 'doctor', 'super-admin']);
try {

$user = currentUser();

if ($user['role'] === 'patient') {
    $stmt = $pdo->prepare("
        SELECT a.id, a.patient_id, a.dentist_id, a.service_id, a.appointment_date, a.time_slot, a.notes, a.status, a.created_at, a.updated_at,
               s.service_name, s.description, s.price,
               d.full_name AS dentist_name, d.specialization,
               u.full_name AS patient_name
        FROM appointments a
        LEFT JOIN services s ON a.service_id = s.id
        LEFT JOIN dentists d ON a.dentist_id = d.id
        LEFT JOIN users u ON a.patient_id = u.id
        WHERE a.patient_id = ?
        ORDER BY a.appointment_date DESC, a.time_slot DESC
        LIMIT 200
    ");
    $stmt->execute([$user['id']]);
} elseif ($user['role'] === 'doctor') {
    $stmt = $pdo->prepare("
        SELECT a.id, a.patient_id, a.dentist_id, a.service_id, a.appointment_date, a.time_slot, a.notes, a.status, a.created_at, a.updated_at,
               s.service_name, s.description, s.price,
               d.full_name AS dentist_name, d.specialization,
               u.full_name AS patient_name
        FROM appointments a
        LEFT JOIN services s ON a.service_id = s.id
        INNER JOIN dentists d ON a.dentist_id = d.id
        LEFT JOIN users u ON a.patient_id = u.id
        WHERE d.user_id = ?
        ORDER BY a.appointment_date DESC, a.time_slot DESC
        LIMIT 200
    ");
    $stmt->execute([$user['id']]);
} else {
    $stmt = $pdo->prepare("
        SELECT a.id, a.patient_id, a.dentist_id, a.service_id, a.appointment_date, a.time_slot, a.notes, a.status, a.created_at, a.updated_at,
               s.service_name, s.description, s.price,
               d.full_name AS dentist_name, d.specialization,
               u.full_name AS patient_name
        FROM appointments a
        LEFT JOIN services s ON a.service_id = s.id
        LEFT JOIN dentists d ON a.dentist_id = d.id
        LEFT JOIN users u ON a.patient_id = u.id
        ORDER BY a.appointment_date DESC, a.time_slot DESC
        LIMIT 500
    ");
    $stmt->execute();
}

$appointments = $stmt->fetchAll();
foreach ($appointments as &$appointment) {
    if ($appointment['notes'] !== null) {
        $appointment['notes'] = decryptData((string)$appointment['notes']);
    }
}
unset($appointment);
respondSuccess('Appointments retrieved', $appointments);
} catch (Throwable $e) {
    error_log('mine failed: ' . $e->getMessage());
    if (!headers_sent()) { respondError('Something went wrong. Please try again.', null, 500); }
    exit;
}
