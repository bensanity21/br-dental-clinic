<?php
// api/appointments/status.php - Update appointment status
// PATCH only: { "id": int, "status": "Approved|Completed|Cancelled|No-show|Rescheduled|Pending" }
require_once '../../includes/auth.php';
require_once '../../includes/response.php';
require_once '../../includes/db.php';
require_once '../../includes/notifications.php';
require_once '../../includes/activity.php';
require_once '../../includes/appointment_email.php';

requireRole(['patient', 'super-admin']);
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

    $stmt = $pdo->prepare('SELECT id, patient_id, service_id, dentist_id, appointment_date, time_slot, status FROM appointments WHERE id = ? FOR UPDATE');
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
// The role guard above explicitly limits the remaining path to super-admin.

$stmt = $pdo->prepare('UPDATE appointments SET status = ? WHERE id = ? AND status = ?');
$stmt->execute([$newStatus, $appointmentId, $from]);
if ($stmt->rowCount() !== 1) {
    $pdo->rollBack();
    respondError('This appointment was updated by another request. Refresh and try again.', null, 409);
}

if ($newStatus === 'Completed') {
    // The appointment-to-record link is unique, so retries cannot create a
    // duplicate clinical visit. Keep this insert in the same transaction as
    // the status update and audit event.
    $detailsStmt = $pdo->prepare("SELECT a.patient_id, a.dentist_id, a.appointment_date, a.time_slot,
            s.service_name, p.full_name AS patient_name, p.phone_number, p.phone_number_hash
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
        (appointment_id, patient_id, patient_name, dentist_id, treatment_procedure, clinical_notes,
         record_date, record_time, patient_contact, patient_contact_index, status)
        VALUES (?, ?, ?, ?, ?, NULL, ?, ?, ?, ?, 'Completed')
        ON DUPLICATE KEY UPDATE appointment_id = VALUES(appointment_id)");
    $recordStmt->execute([
        $appointmentId, $details['patient_id'], $details['patient_name'], $details['dentist_id'],
        $details['service_name'], $details['appointment_date'], $recordTime,
        $details['phone_number'], $details['phone_number_hash'],
    ]);
}

// Keep the patient's in-app status update atomic with the appointment status
// and audit event. Email remains a post-commit, best-effort side effect.
$statusMessages = [
    'Approved'    => "Your appointment on {$apt['appointment_date']} at {$apt['time_slot']} has been approved.",
    'Completed'   => "Your appointment on {$apt['appointment_date']} at {$apt['time_slot']} has been completed. Thank you for visiting.",
    'Cancelled'   => "Your appointment on {$apt['appointment_date']} at {$apt['time_slot']} has been cancelled.",
    'Rescheduled' => "Your appointment on {$apt['appointment_date']} at {$apt['time_slot']} has been rescheduled.",
    'No-show'     => "You were marked as a no-show for your appointment on {$apt['appointment_date']} at {$apt['time_slot']}. Please contact the clinic to rebook.",
    'Pending'     => "Your appointment on {$apt['appointment_date']} at {$apt['time_slot']} is pending approval.",
];
createInAppNotification($pdo, (int)$apt['patient_id'], $statusMessages[$newStatus]);

logActivity(
    $pdo,
    'appointment.status',
    'appointments',
    (int)$appointmentId,
    "Appointment #$appointmentId status changed from {$from} to {$newStatus}.",
    ['from' => $from, 'to' => $newStatus]
);

$pdo->commit();
} catch (Throwable $e) {
    if ($pdo->inTransaction()) $pdo->rollBack();
    error_log('Appointment status update failed: ' . $e->getMessage());
    respondError('Could not update appointment status.', null, 500);
}

$when = "{$apt['appointment_date']} at {$apt['time_slot']}";

// Notify clinic staff after commit; patient notification was saved atomically.
try {
    // Keep the clinic informed. Dentists no longer have login accounts, so
    // notify other Super Admins; the acting admin already sees a success toast.
    if ($newStatus === 'No-show' || in_array($newStatus, ['Approved', 'Completed'], true)) {
        $admins = $pdo->prepare("SELECT id FROM users WHERE role = 'super-admin' AND id <> ?");
        $admins->execute([(int)$user['id']]);
        foreach ($admins->fetchAll() as $admin) {
            createInAppNotification($pdo, (int)$admin['id'], "Appointment #$appointmentId is now $newStatus ({$apt['patient_name']}, $when).");
        }
    }
} catch (Throwable $e) {
    error_log('Appointment status notification failed: ' . $e->getMessage());
}

// Gmail / SMTP alerts for the patient (post-commit, non-blocking for the API).
$emailEventMap = [
    'Approved'    => 'approved',
    'Cancelled'   => 'cancelled',
    'No-show'     => 'no_show',
    'Rescheduled' => 'rescheduled',
    'Completed'   => 'completed',
    'Pending'     => 'rescheduled_pending',
];
if (isset($emailEventMap[$newStatus]) && !empty($apt['patient_email'])) {
    $oldDate = (string)($initial['appointment_date'] ?? '');
    $oldTime = (string)($initial['time_slot'] ?? '');
    $moved = ($oldDate !== '' && $oldDate !== (string)$apt['appointment_date'])
        || ($oldTime !== '' && $oldTime !== (string)$apt['time_slot']);
    sendAppointmentEmailsAfterResponse([['to' => (string)$apt['patient_email'], 'context' => [
        'event' => $emailEventMap[$newStatus],
        'patient_name' => (string)($apt['patient_name'] ?? ''),
        'appointment_id' => $appointmentId,
        'date' => (string)$apt['appointment_date'],
        'time' => (string)$apt['time_slot'],
        'service' => (string)($apt['service_name'] ?? ''),
        'dentist' => (string)($apt['dentist_name'] ?? ''),
        'old_date' => $moved ? $oldDate : '',
        'old_time' => $moved ? $oldTime : '',
    ], 'label' => "status:{$newStatus}"]]);
}

respondSuccess("Appointment status updated to $newStatus");
