<?php
// api/appointments/status.php - Update appointment status
// PATCH only: { "id": int, "status": "Approved|Completed|Cancelled|No-show|Rescheduled|Pending" }
require_once '../../includes/auth.php';
require_once '../../includes/response.php';
require_once '../../includes/db.php';
require_once '../../includes/appointment_status_observers.php';

requireRole(['patient', 'super-admin', 'secretary']);
$user = currentUser();

$data = json_decode(file_get_contents('php://input'), true);
if (!is_array($data)) {
    respondError('Invalid request body.', null, 400);
}
$appointmentId = $data['id'] ?? null;
$newStatus     = $data['status'] ?? '';

$validStatuses = ['Pending', 'Approved', 'Completed', 'Cancelled', 'Rescheduled', 'No-show'];

if ((!is_int($appointmentId) && !(is_string($appointmentId) && ctype_digit($appointmentId)))
    || (int)$appointmentId < 1 || !is_string($newStatus) || !in_array($newStatus, $validStatuses, true)) {
    respondError('Valid appointment ID and status are required.', null, 400);
}
$appointmentId = (int)$appointmentId;

// Observer Pattern: this handler only changes the status and announces it.
// Notifications, the activity log and email react on their own
// (see includes/appointment_status_observers.php).
$statusEvents = new AppointmentStatusSubject();
$statusEvents->attach(new PatientNotificationObserver($pdo), AppointmentStatusSubject::IN_TRANSACTION);
$statusEvents->attach(new ActivityLogObserver($pdo), AppointmentStatusSubject::IN_TRANSACTION);
$statusEvents->attach(new StaffNotificationObserver($pdo), AppointmentStatusSubject::AFTER_COMMIT);
$emailObserver = new EmailNotificationObserver($pdo);
$statusEvents->attach($emailObserver, AppointmentStatusSubject::AFTER_COMMIT);

$snapshot = $pdo->prepare('SELECT a.status, a.patient_id, a.service_id, a.dentist_id,
        a.appointment_date, a.time_slot
    FROM appointments a
    WHERE a.id = ?');
$snapshot->execute([$appointmentId]);
$initial = $snapshot->fetch();
if (!$initial) {
    respondError('Appointment not found.', null, 404);
}
if ($user['role'] === 'patient' && (int)$initial['patient_id'] !== (int)$user['id']) {
    // Do not distinguish an unowned appointment from an unknown ID.
    respondError('Appointment not found.', null, 404);
}

$pdo->beginTransaction();
try {
    // Keep service -> dentist -> appointment lock order across all appointment
    // mutations so booking, reschedule, and status changes serialize safely.
    $serviceLock = $pdo->prepare('SELECT id FROM services WHERE id = ? FOR UPDATE');
    $serviceLock->execute([$initial['service_id']]);
    if (!$serviceLock->fetch()) {
        $pdo->rollBack();
        respondError('Appointment service was not found.', null, 409);
    }
    $dentistLock = $pdo->prepare('SELECT id FROM dentists WHERE id = ? FOR UPDATE');
    $dentistLock->execute([$initial['dentist_id']]);
    if (!$dentistLock->fetch()) {
        $pdo->rollBack();
        respondError('Appointment dentist was not found.', null, 409);
    }

    $stmt = $pdo->prepare('SELECT id, patient_id, service_id, dentist_id, appointment_date, time_slot, visit_type, status FROM appointments WHERE id = ? FOR UPDATE');
    $stmt->execute([$appointmentId]);
    $lockedAppointment = $stmt->fetch();
    if (!$lockedAppointment) {
        $pdo->rollBack();
        respondError('Appointment not found.', null, 404);
    }

    $stmt = $pdo->prepare("SELECT u.full_name AS patient_name, u.email AS patient_email,
            d.full_name AS dentist_name, s.service_name
        FROM appointments a
        LEFT JOIN users u ON a.patient_id = u.id
        LEFT JOIN dentists d ON a.dentist_id = d.id
        LEFT JOIN services s ON a.service_id = s.id
        WHERE a.id = ?");
    $stmt->execute([$appointmentId]);
    $names = $stmt->fetch() ?: [];
    $apt = array_merge($lockedAppointment, $names);
    if ($user['role'] === 'patient' && (int)$apt['patient_id'] !== (int)$user['id']) {
        $pdo->rollBack();
        respondError('Appointment not found.', null, 404);
    }
    if ((int)$apt['service_id'] !== (int)$initial['service_id']
        || (int)$apt['dentist_id'] !== (int)$initial['dentist_id']) {
        $pdo->rollBack();
        respondError('This appointment changed while it was being updated. Refresh and try again.', null, 409);
    }
    if ($apt['status'] !== $initial['status']) {
        $pdo->rollBack();
        respondError('This appointment was updated by another request. Refresh and try again.', null, 409);
    }

// Which transitions make sense from the current status.
// A finished appointment is final, so its history cannot be rewritten.
$allowedTransitions = [
    'Pending'     => ['Approved', 'Cancelled', 'Rescheduled', 'No-show'],
    'Approved'    => ['Completed', 'Cancelled', 'Rescheduled', 'No-show'],
    'Rescheduled' => ['Pending', 'Approved', 'Cancelled', 'No-show'],
    'Completed'   => [],
    'Cancelled'   => [],
    'No-show'     => ['Pending'], // lets the clinic correct a mistaken no-show
];
$from = $apt['status'];
$strikeNumber = null;

// Check the caller's permitted action after ownership is established but
// before exposing the current-status transition result.
if ($user['role'] === 'patient' && $newStatus !== 'Cancelled') {
    $pdo->rollBack();
    respondError('Patients can only cancel their own appointments.', null, 403);
}

if (!in_array($newStatus, $allowedTransitions[$from] ?? [], true)) {
    $pdo->rollBack();
    respondError("An appointment that is already {$from} cannot be changed to {$newStatus}.", null, 422);
}
// The role guard above explicitly limits the remaining path to authorized staff.

$stmt = $pdo->prepare('UPDATE appointments SET status = ? WHERE id = ? AND status = ?');
$stmt->execute([$newStatus, $appointmentId, $from]);
if ($stmt->rowCount() !== 1) {
    $pdo->rollBack();
    respondError('This appointment was updated by another request. Refresh and try again.', null, 409);
}

if ($newStatus === 'Cancelled') {
    // Keep an unpaid appointment claim in step with cancellation. A payment
    // already verified as received remains in the ledger for reconciliation.
    $pdo->prepare("UPDATE payment_transactions SET status = 'Cancelled' WHERE appointment_id = ? AND status = 'Pending'")
        ->execute([$appointmentId]);
    $pdo->prepare("UPDATE clinic_transactions SET status = 'Cancelled', updated_by = ? WHERE appointment_id = ? AND status = 'Open'")
        ->execute([(int)$user['id'], $appointmentId]);
}

if ($from === 'No-show' && $newStatus === 'Pending') {
    // A super-admin can correct a mistaken no-show. Access suspension remains
    // in force until a separate review/restoration action is taken.
    $pdo->prepare('UPDATE patient_no_show_strikes SET revoked_at = NOW(), revoked_by = ? WHERE appointment_id = ? AND revoked_at IS NULL')
        ->execute([(int)$user['id'], $appointmentId]);
}

if ($newStatus === 'No-show') {
    $patientLock = $pdo->prepare('SELECT id FROM users WHERE id = ? AND role = \'patient\' FOR UPDATE');
    $patientLock->execute([(int)$apt['patient_id']]);
    if (!$patientLock->fetch()) throw new RuntimeException('No-show patient account could not be locked.');
    $countStmt = $pdo->prepare('SELECT COUNT(*) FROM patient_no_show_strikes WHERE patient_id = ? AND revoked_at IS NULL');
    $countStmt->execute([(int)$apt['patient_id']]);
    $strikeNumber = (int)$countStmt->fetchColumn() + 1;
    $strikeStmt = $pdo->prepare("INSERT INTO patient_no_show_strikes (patient_id, appointment_id, strike_number, created_by)
        VALUES (?, ?, ?, ?)
        ON DUPLICATE KEY UPDATE strike_number = VALUES(strike_number), created_by = VALUES(created_by), revoked_at = NULL, revoked_by = NULL");
    $strikeStmt->execute([(int)$apt['patient_id'], $appointmentId, min(255, $strikeNumber), (int)$user['id']]);
    $countStmt->execute([(int)$apt['patient_id']]);
    $strikeNumber = (int)$countStmt->fetchColumn();
    if ($strikeNumber >= 2) {
        $pdo->prepare("UPDATE users SET suspended_at = COALESCE(suspended_at, NOW()), suspension_reason = COALESCE(suspension_reason, 'Two missed appointments; clinic review required') WHERE id = ?")
            ->execute([(int)$apt['patient_id']]);
    }
}

if ($newStatus === 'Completed') {
    // The appointment-to-record link is unique, so retries cannot create a
    // duplicate clinical visit. Keep this insert in the same transaction as
    // the status update and audit event.
    $detailsStmt = $pdo->prepare("SELECT a.patient_id, a.dentist_id, a.appointment_date, a.time_slot,
            a.visit_type, a.notes, s.service_name, p.full_name AS patient_name, p.phone_number, p.phone_number_hash
        FROM appointments a
        JOIN services s ON s.id = a.service_id
        JOIN users p ON p.id = a.patient_id
        WHERE a.id = ?");
    $detailsStmt->execute([$appointmentId]);
    $details = $detailsStmt->fetch();
    if (!$details) throw new RuntimeException('Completed appointment details could not be loaded.');
    $recordTime = null;
    if (preg_match('/^(?:[01]?[0-9]|2[0-3]):[0-5][0-9]$/', $details['time_slot'])) {
        $recordTime = $details['time_slot'];
    } else {
        foreach (['g:i A', 'g:i a', 'h:i A', 'h:i a'] as $format) {
            $parsedTime = DateTimeImmutable::createFromFormat('!' . $format, $details['time_slot']);
            if ($parsedTime) { $recordTime = $parsedTime->format('H:i:s'); break; }
        }
    }
    $recordStmt = $pdo->prepare("INSERT INTO dental_records
        (appointment_id, patient_id, patient_name, dentist_id, treatment_procedure, visit_type, clinical_notes,
         record_date, record_time, patient_contact, patient_contact_index, status)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'Completed')
        ON DUPLICATE KEY UPDATE appointment_id = VALUES(appointment_id)");
    $recordStmt->execute([
        $appointmentId, $details['patient_id'], $details['patient_name'], $details['dentist_id'],
        $details['service_name'], $details['visit_type'], $details['notes'], $details['appointment_date'], $recordTime,
        $details['phone_number'], $details['phone_number_hash'],
    ]);

    $linkedRecord = $pdo->prepare('SELECT id FROM dental_records WHERE appointment_id = ? LIMIT 1');
    $linkedRecord->execute([$appointmentId]);
    $recordId = (int)$linkedRecord->fetchColumn();
    if ($recordId < 1) throw new RuntimeException('Completed visit record could not be linked to its transaction.');
    // One invoice per appointment. The booking ledger retains its original
    // service price, so later price edits cannot change an existing charge.
    $invoice = $pdo->prepare("INSERT INTO clinic_transactions
        (appointment_id, dental_record_id, patient_id, service_id, service_name, currency, base_amount, created_by)
        SELECT a.id, ?, a.patient_id, a.service_id, s.service_name, 'PHP', COALESCE(pt.amount, s.price), ?
        FROM appointments a JOIN services s ON s.id = a.service_id
        LEFT JOIN payment_transactions pt ON pt.appointment_id = a.id
        WHERE a.id = ?
        ON DUPLICATE KEY UPDATE dental_record_id = COALESCE(VALUES(dental_record_id), dental_record_id)");
    $invoice->execute([$recordId, (int)$user['id'], $appointmentId]);
    $invoiceIdStmt = $pdo->prepare('SELECT id FROM clinic_transactions WHERE appointment_id = ? LIMIT 1');
    $invoiceIdStmt->execute([$appointmentId]);
    $invoiceId = (int)$invoiceIdStmt->fetchColumn();
    if ($invoiceId < 1) throw new RuntimeException('Completed visit invoice could not be created.');

    // Carry an existing confirmed booking payment into the ledger only once.
    $legacyPayment = $pdo->prepare("SELECT id, amount, method, paid_at, verified_by FROM payment_transactions WHERE appointment_id = ? AND status = 'Paid' LIMIT 1");
    $legacyPayment->execute([$appointmentId]);
    $payment = $legacyPayment->fetch();
    if ($payment) {
        $method = $payment['method'] === 'E-Cash' ? 'E-Wallet' : $payment['method'];
        if (!in_array($method, ['Cash', 'Card', 'E-Wallet', 'Bank Transfer'], true)) $method = 'Cash';
        $pdo->prepare("INSERT IGNORE INTO clinic_transaction_payments
            (transaction_id, source_payment_id, amount, method, paid_at, recorded_by)
            VALUES (?, ?, ?, ?, COALESCE(?, NOW()), ?)")
            ->execute([$invoiceId, (int)$payment['id'], $payment['amount'], $method, $payment['paid_at'], $payment['verified_by']]);
    }
    $invoicePaidStmt = $pdo->prepare('SELECT COALESCE(SUM(amount),0) FROM clinic_transaction_payments WHERE transaction_id = ?');
    $invoicePaidStmt->execute([$invoiceId]);
    $invoicePaid = (float)$invoicePaidStmt->fetchColumn();
    $invoiceBaseStmt = $pdo->prepare('SELECT base_amount FROM clinic_transactions WHERE id = ?');
    $invoiceBaseStmt->execute([$invoiceId]);
    $invoiceBase = (float)$invoiceBaseStmt->fetchColumn();
    $invoiceStatus = $invoicePaid <= 0 ? 'Open' : ($invoicePaid + 0.0001 >= $invoiceBase ? 'Paid' : 'Partially paid');
    $pdo->prepare("UPDATE clinic_transactions SET status = ? WHERE id = ? AND status <> 'Cancelled'")
        ->execute([$invoiceStatus, $invoiceId]);
}

// Announce the change. The patient notification and the activity log are
// saved in this same transaction, so they succeed or fail with the status.
$statusChange = new AppointmentStatusChange(
    $appointmentId,
    $from,
    $newStatus,
    $apt,
    $initial,
    (int)$user['id'],
    $strikeNumber,
    isset($invoiceId) ? (int)$invoiceId : null,
);
$statusEvents->notify($statusChange, AppointmentStatusSubject::IN_TRANSACTION);

$pdo->commit();
} catch (Throwable $e) {
    if ($pdo->inTransaction()) $pdo->rollBack();
    error_log('Appointment status update failed: ' . $e->getMessage());
    respondError('Could not update appointment status.', null, 500);
}

// After the change is saved: staff notifications and the patient's email.
// A failure here is logged and never undoes the saved status change.
$statusEvents->notify($statusChange, AppointmentStatusSubject::AFTER_COMMIT);

respondSuccess("Appointment status updated to $newStatus", ['email_status' => $emailObserver->emailStatus()]);
