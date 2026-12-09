<?php
// api/payments/receipt.php - Retrieve a confirmed appointment receipt for staff printing.
require_once '../../includes/auth.php';
require_once '../../includes/response.php';
require_once '../../includes/db.php';

requireRole(['super-admin', 'secretary']);

$appointmentId = filter_var($_GET['appointment_id'] ?? null, FILTER_VALIDATE_INT, ['options' => ['min_range' => 1]]);
if (!$appointmentId) respondError('Receipt not found.', null, 404);

$stmt = $pdo->prepare("SELECT pt.id AS payment_id, pt.amount, pt.currency, pt.method, pt.paid_at,
        a.id AS appointment_id, a.appointment_date, a.time_slot,
        u.full_name AS patient_name, s.service_name, d.full_name AS dentist_name,
        verifier.full_name AS verified_by,
        c.clinic_name, c.phone_number AS clinic_phone, c.address AS clinic_address
    FROM payment_transactions pt
    JOIN appointments a ON a.id = pt.appointment_id
    LEFT JOIN users u ON u.id = a.patient_id
    LEFT JOIN services s ON s.id = a.service_id
    LEFT JOIN dentists d ON d.id = a.dentist_id
    LEFT JOIN users verifier ON verifier.id = pt.verified_by
    LEFT JOIN clinic_settings c ON c.id = 1
    WHERE a.id = ? AND pt.status = 'Paid'
    LIMIT 1");
$stmt->execute([$appointmentId]);
$receipt = $stmt->fetch();
if (!$receipt) respondError('Receipt not found.', null, 404);

header('Cache-Control: no-store, no-cache, must-revalidate, max-age=0');
respondSuccess('Payment receipt retrieved.', $receipt);
