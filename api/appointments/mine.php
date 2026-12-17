<?php
// api/appointments/mine.php - Appointments for the signed-in user
// GET only
// - patient: their own appointments
// - super-admin/secretary: all appointments (staff overview)
require_once '../../includes/auth.php';
require_once '../../includes/response.php';
require_once '../../includes/db.php';
require_once '../../includes/encrypt.php';
require_once '../../includes/online_payment.php';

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
} elseif (isset($_GET['followups'])) {
    // Staff: one page of follow-up checkups (appointments scheduled from a
    // record or an earlier visit), for the paginated Follow-ups table.
    $pageRaw = $_GET['page'] ?? '1';
    $limitRaw = $_GET['limit'] ?? '10';
    if (!is_string($pageRaw) || !ctype_digit($pageRaw) || !is_string($limitRaw) || !ctype_digit($limitRaw)) {
        respondError('Page and limit must be positive integers.', null, 400);
    }
    $limit = min(100, max(1, (int)$limitRaw));
    $where = "((a.visit_type IS NOT NULL AND a.visit_type <> '') OR a.source_record_id IS NOT NULL OR a.source_appointment_id IS NOT NULL)";
    $total = (int)$pdo->query('SELECT COUNT(*) FROM appointments a WHERE ' . $where)->fetchColumn();
    $totalPages = max(1, (int)ceil($total / $limit));
    $page = min(max(1, (int)$pageRaw), $totalPages);
    // focus_id (from a notification): open the page that holds this row.
    $focusRaw = $_GET['focus_id'] ?? '';
    if ($focusRaw !== '' && (!is_string($focusRaw) || !ctype_digit($focusRaw) || (int)$focusRaw < 1)) respondError('focus_id must be a positive integer.', null, 400);
    if ($focusRaw !== '') {
        $position = $pdo->prepare("SELECT x.rn FROM (
                SELECT a.id, ROW_NUMBER() OVER (ORDER BY a.appointment_date DESC, a.time_slot DESC, a.id DESC) AS rn
                FROM appointments a WHERE $where
            ) x WHERE x.id = ? LIMIT 1");
        $position->execute([(int)$focusRaw]);
        $rowNumber = (int)$position->fetchColumn();
        if ($rowNumber > 0) $page = (int)ceil($rowNumber / $limit);
    }
    $offset = ($page - 1) * $limit;
    $stmt = $pdo->prepare("
        SELECT a.id, a.patient_id, a.dentist_id, a.service_id, a.appointment_date, a.time_slot, a.visit_type,
               a.source_record_id, a.source_appointment_id, a.status,
               s.service_name, d.full_name AS dentist_name, u.full_name AS patient_name,
               fn.email_status AS followup_email_status
        FROM appointments a
        LEFT JOIN services s ON a.service_id = s.id
        LEFT JOIN dentists d ON a.dentist_id = d.id
        LEFT JOIN users u ON a.patient_id = u.id
        LEFT JOIN appointment_followup_notifications fn ON fn.appointment_id = a.id
        WHERE $where
        ORDER BY a.appointment_date DESC, a.time_slot DESC, a.id DESC
        LIMIT $limit OFFSET $offset
    ");
    $stmt->execute();
    respondSuccess('Follow-up checkups retrieved', $stmt->fetchAll(), 200, [
        'pagination' => ['page' => $page, 'limit' => $limit, 'total' => $total, 'total_pages' => $totalPages],
    ]);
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
    if ($user['role'] === 'patient') {
        // The visit's bill as the clinic sees it, so patients see real balances.
        $invoice = $pdo->prepare('SELECT id, base_amount, discount_amount, status FROM clinic_transactions WHERE appointment_id = ?');
        $invoice->execute([(int)$appointment['id']]);
        $tx = $invoice->fetch();
        $appointment['invoice_status'] = $tx ? $tx['status'] : null;
        $appointment['invoice_total'] = $tx ? invoiceTotal($pdo, (int)$tx['id'], (float)$tx['base_amount'], (float)$tx['discount_amount']) : null;
        $appointment['invoice_paid'] = $tx ? invoicePaid($pdo, (int)$tx['id']) : null;
        $due = onlinePaymentDue($pdo, (int)$appointment['id'], (int)$user['id']);
        $appointment['amount_due'] = $due['amount'] ?? null;
        $appointment['can_pay_online'] = $due !== null && paymentGateway() !== null;
    }
}
unset($appointment);
respondSuccess('Appointments retrieved', $appointments);
} catch (Throwable $e) {
    error_log('mine failed: ' . $e->getMessage());
    if (!headers_sent()) { respondError('Something went wrong. Please try again.', null, 500); }
    exit;
}
