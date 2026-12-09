<?php
// api/appointments/mine.php - Appointments for the signed-in user
// GET only
// - patient: their own appointments
// - super-admin/secretary: all appointments (staff overview)
require_once '../../includes/auth.php';
require_once '../../includes/response.php';
require_once '../../includes/db.php';
require_once '../../includes/encrypt.php';

requireLogin();
requireRole(['patient', 'super-admin', 'secretary']);
try {

$user = currentUser();

if ($user['role'] === 'patient') {
    $stmt = $pdo->prepare("
        SELECT a.id, a.patient_id, a.dentist_id, a.service_id, a.appointment_date, a.time_slot, a.notes, a.visit_type,
               a.source_record_id, a.source_appointment_id, a.status, a.created_at, a.updated_at,
               s.service_name, s.description, s.price,
               d.full_name AS dentist_name, d.specialization,
               u.full_name AS patient_name,
               pt.method AS payment_method, pt.status AS payment_status, pt.amount AS payment_amount,
               pt.created_at AS payment_created_at, pt.paid_at AS payment_paid_at
        FROM appointments a
        LEFT JOIN services s ON a.service_id = s.id
        LEFT JOIN dentists d ON a.dentist_id = d.id
        LEFT JOIN users u ON a.patient_id = u.id
        LEFT JOIN payment_transactions pt ON pt.appointment_id = a.id
        WHERE a.patient_id = ?
        ORDER BY a.appointment_date DESC, a.time_slot DESC
        LIMIT 200
    ");
    $stmt->execute([$user['id']]);
} else {
    $stmt = $pdo->prepare("
        SELECT a.id, a.patient_id, a.dentist_id, a.service_id, a.appointment_date, a.time_slot, a.notes, a.visit_type,
               a.source_record_id, a.source_appointment_id, a.status, a.created_at, a.updated_at,
               s.service_name, s.description, s.price,
               d.full_name AS dentist_name, d.specialization,
               u.full_name AS patient_name,
               pt.method AS payment_method, pt.status AS payment_status, pt.amount AS payment_amount,
               pt.created_at AS payment_created_at, pt.paid_at AS payment_paid_at,
               fn.email_status AS followup_email_status
        FROM appointments a
        LEFT JOIN services s ON a.service_id = s.id
        LEFT JOIN dentists d ON a.dentist_id = d.id
        LEFT JOIN users u ON a.patient_id = u.id
        LEFT JOIN payment_transactions pt ON pt.appointment_id = a.id
        LEFT JOIN appointment_followup_notifications fn ON fn.appointment_id = a.id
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
