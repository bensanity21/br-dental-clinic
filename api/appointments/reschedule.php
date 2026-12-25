<?php
// api/appointments/reschedule.php - Patient reschedules their own appointment
// PATCH only: { "id": int, "appointment_date": "YYYY-MM-DD", "time_slot": "h:i A" }
require_once '../../includes/auth.php';
require_once '../../includes/response.php';
require_once '../../includes/db.php';
require_once '../../includes/booking.php';
require_once '../../includes/activity.php';
require_once '../../includes/notifications.php';
require_once '../../includes/appointment_email.php';

requireLogin();
requireRole(['patient', 'super-admin', 'secretary']);
$user = currentUser();

$data = json_decode(file_get_contents('php://input'), true);
if (!is_array($data)) {
    respondError('Invalid request body.', null, 400);
}
$appointmentId = $data['id'] ?? null;
$date = $data['appointment_date'] ?? '';
$timeSlot = $data['time_slot'] ?? '';
if ((!is_int($appointmentId) && !(is_string($appointmentId) && ctype_digit($appointmentId)))
    || (int)$appointmentId < 1 || !is_string($date) || !is_string($timeSlot)) {
    respondError('Appointment ID, date, and time slot are required.', null, 400);
}
$appointmentId = (int)$appointmentId;
$dateObj = parseBookingDate($date);
if (!$dateObj || !in_array($timeSlot, bookingSlots($pdo), true)) {
    respondError('Enter a valid appointment date and time slot.', null, 400);
}
if (slotHasPassed($dateObj, $timeSlot)) {
    respondError('Cannot reschedule to a time in the past.', null, 400);
}

// This unlocked read supplies the lock order only. Ownership and state are
// checked again from the appointment row after it is locked below.
$stmt = $pdo->prepare('SELECT patient_id, service_id, dentist_id FROM appointments WHERE id = ?');
$stmt->execute([$appointmentId]);
$initial = $stmt->fetch();
if (!$initial) respondError('Appointment not found.', null, 404);
if ($user['role'] === 'patient' && (int)$initial['patient_id'] !== (int)$user['id']) {
    respondError('Appointment not found.', null, 404);
}

$pdo->beginTransaction();
try {
    // Keep the same service -> dentist -> appointment order as booking/status.
    $serviceLock = $pdo->prepare('SELECT id, duration_minutes FROM services WHERE id = ? FOR UPDATE');
    $serviceLock->execute([$initial['service_id']]);
    $service = $serviceLock->fetch();
    if (!$service) {
        $pdo->rollBack();
        respondError('Appointment service was not found.', null, 409);
    }
    $serviceDuration = (int)$service['duration_minutes'];
    if ($serviceDuration < BOOKING_MIN_SERVICE_DURATION || $serviceDuration > BOOKING_MAX_SERVICE_DURATION) {
        $pdo->rollBack();
        respondError('Appointment service has an invalid duration. Please contact the clinic.', null, 422);
    }

    $dentistLock = $pdo->prepare('SELECT id FROM dentists WHERE id = ? FOR UPDATE');
    $dentistLock->execute([$initial['dentist_id']]);
    if (!$dentistLock->fetch()) {
        $pdo->rollBack();
        respondError('Appointment dentist was not found.', null, 409);
    }

    // Schedule/day-off updates use this dentist-row lock too, so the checks
    // below see the committed availability that governs this reschedule.
    $stmt = $pdo->prepare('SELECT id, patient_id, service_id, dentist_id, appointment_date, time_slot, visit_type, status
        FROM appointments WHERE id = ? FOR UPDATE');
    $stmt->execute([$appointmentId]);
    $apt = $stmt->fetch();
    if (!$apt) {
        $pdo->rollBack();
        respondError('Appointment not found.', null, 404);
    }
    if ($user['role'] === 'patient' && (int)$apt['patient_id'] !== (int)$user['id']) {
        $pdo->rollBack();
        respondError('Appointment not found.', null, 404);
    }
    if ((int)$apt['service_id'] !== (int)$initial['service_id']
        || (int)$apt['dentist_id'] !== (int)$initial['dentist_id']) {
        $pdo->rollBack();
        respondError('This appointment changed while you were rescheduling. Refresh and try again.', null, 409);
    }
    if (!in_array($apt['status'], ['Pending', 'Approved'], true)) {
        $pdo->rollBack();
        respondError('Only pending or approved appointments can be rescheduled.', null, 422);
    }

    $dateString = $dateObj->format('Y-m-d');
    if ($apt['appointment_date'] === $dateString && $apt['time_slot'] === $timeSlot) {
        $pdo->rollBack();
        respondError('Choose a different date or time to reschedule.', null, 422);
    }
    if (!in_array($timeSlot, bookingSlots($pdo), true)) {
        $pdo->rollBack();
        respondError('That time is no longer offered. Please choose another time.', null, 409);
    }
    if (!isClinicOpenOn($pdo, $dateObj)) {
        $pdo->rollBack();
        respondError('The clinic is closed on that day. Please choose another date.', null, 422);
    }
    $dayOff = dentistIsOffOn($pdo, (int)$apt['dentist_id'], $dateString);
    if ($dayOff !== null) {
        $pdo->rollBack();
        respondError('Your dentist is not available on that day' . ($dayOff !== 'Day off' ? " ($dayOff)" : '') . '. Please choose another date.', null, 422);
    }
    $dentistHours = dentistHoursForDate($pdo, (int)$apt['dentist_id'], $dateObj);
    $slotMinutes = bookingTimeMinutes($timeSlot);
    if ($dentistHours === null || $slotMinutes === null
        || $slotMinutes < $dentistHours[0] || $slotMinutes + $serviceDuration > $dentistHours[1]
        || slotHasPassed($dateObj, $timeSlot)) {
        $pdo->rollBack();
        respondError('That time is outside your dentist\'s working hours or no longer available.', null, 422);
    }

    $intervals = appointmentIntervals($pdo, (int)$apt['dentist_id'], $dateString, $appointmentId);
    if (bookingHasOverlap($intervals, $slotMinutes, $serviceDuration)) {
        $pdo->rollBack();
        respondError('This time overlaps another appointment. Please choose another time.', null, 409);
    }

    $newStatus = $user['role'] === 'patient' ? 'Pending' : 'Approved';
    if ($user['role'] === 'patient') {
        $stmt = $pdo->prepare("UPDATE appointments SET appointment_date = ?, time_slot = ?, status = 'Pending'
            WHERE id = ? AND patient_id = ? AND status IN ('Pending','Approved')");
        $stmt->execute([$dateString, $timeSlot, $appointmentId, (int)$user['id']]);
    } else {
        $stmt = $pdo->prepare("UPDATE appointments SET appointment_date = ?, time_slot = ?, status = 'Approved'
            WHERE id = ? AND status IN ('Pending','Approved')");
        $stmt->execute([$dateString, $timeSlot, $appointmentId]);
    }
    if ($stmt->rowCount() !== 1) {
        $pdo->rollBack();
        respondError('This appointment was updated by another request. Refresh and try again.', null, 409);
    }
    $pdo->commit();
} catch (Throwable $e) {
    if ($pdo->inTransaction()) $pdo->rollBack();
    if ($e instanceof PDOException && $e->getCode() === '23000') {
        respondError('This time slot was just taken. Please choose another time.', null, 409);
    }
    error_log('Reschedule failed: ' . $e->getMessage());
    respondError('Reschedule failed. Please try again.', null, 500);
}

$oldDate = (string)($apt['appointment_date'] ?? '');
$oldTime = (string)($apt['time_slot'] ?? '');

try {
    createLinkedNotification($pdo, (int)$user['id'], "Your appointment has been rescheduled to $dateString at $timeSlot and is pending approval.", 'appointment', (int)$appointmentId);
    $admin = $pdo->query("SELECT id FROM users WHERE role = 'super-admin' LIMIT 1")->fetch();
    if ($admin) {
        createLinkedNotification($pdo, (int)$admin['id'], "Appointment #$appointmentId was rescheduled by {$user['full_name']} to $dateString at $timeSlot.", 'appointment', (int)$appointmentId);
    }
    notifySecretaries($pdo, "Appointment #$appointmentId was rescheduled by {$user['full_name']} to $dateString at $timeSlot.", 'appointment', (int)$appointmentId, (int)$user['id']);
} catch (Throwable $e) {
    error_log('Reschedule notification failed: ' . $e->getMessage());
}

// Email the patient about the new pending time (and alert the clinic). The
// emails go out after the reply so the button does not wait for the mail server.
$emailDeliveries = [];
try {
    $meta = $pdo->prepare("SELECT u.email, u.full_name, s.service_name, d.full_name AS dentist_name, a.visit_type
        FROM appointments a
        LEFT JOIN users u ON u.id = a.patient_id
        LEFT JOIN services s ON s.id = a.service_id
        LEFT JOIN dentists d ON d.id = a.dentist_id
        WHERE a.id = ?");
    $meta->execute([$appointmentId]);
    $row = $meta->fetch() ?: [];
    $patientEmail = (string)($row['email'] ?? '');
    $followupMail = $pdo->prepare('SELECT id FROM appointment_followup_notifications WHERE appointment_id = ?');
    $followupMail->execute([$appointmentId]);
    $isFollowup = (bool)$followupMail->fetchColumn();
    if ($patientEmail !== '') {
        $mailContext = [
            'event' => $newStatus === 'Pending' ? 'rescheduled_pending' : 'rescheduled',
            'patient_name' => (string)($row['full_name'] ?? $user['full_name'] ?? ''),
            'appointment_id' => $appointmentId,
            'date' => $dateString,
            'time' => $timeSlot,
            'service' => (string)($row['service_name'] ?? ''),
            'dentist' => (string)($row['dentist_name'] ?? ''),
            'visit_type' => (string)($row['visit_type'] ?? ''),
            'old_date' => $oldDate,
            'old_time' => $oldTime,
        ];
        $patientDelivery = ['to' => $patientEmail, 'context' => $mailContext, 'label' => 'patient-reschedule'];
        if ($isFollowup) {
            $patientDelivery['after_result'] = static function (string $delivery) use ($pdo, $appointmentId): void {
                $pdo->prepare('UPDATE appointment_followup_notifications SET email_status = ?, attempted_at = NOW(), delivered_at = ? WHERE appointment_id = ?')
                    ->execute([$delivery, $delivery === 'sent' ? date('Y-m-d H:i:s') : null, $appointmentId]);
            };
        }
        $emailDeliveries[] = $patientDelivery;
    } elseif ($isFollowup) {
        $pdo->prepare("UPDATE appointment_followup_notifications SET email_status = 'skipped', attempted_at = NOW(), delivered_at = NULL WHERE appointment_id = ?")
            ->execute([$appointmentId]);
    }

    $clinicTo = brClinicAlertEmail();
    if ($clinicTo !== '') {
        $whenNew = brFormatAppointmentDate($dateString) . ' at ' . $timeSlot;
        $whenOld = ($oldDate !== '') ? (brFormatAppointmentDate($oldDate) . ' at ' . $oldTime) : 'previous time';
        $emailDeliveries[] = ['to' => $clinicTo, 'context' => [
            'event' => 'rescheduled_pending',
            'patient_name' => (string)($row['full_name'] ?? $user['full_name'] ?? ''),
            'appointment_id' => $appointmentId,
            'date' => $dateString,
            'time' => $timeSlot,
            'service' => (string)($row['service_name'] ?? ''),
            'dentist' => (string)($row['dentist_name'] ?? ''),
            'visit_type' => (string)($row['visit_type'] ?? ''),
            'old_date' => $oldDate,
            'old_time' => $oldTime,
        ], 'label' => 'clinic-reschedule-alert'];
        error_log("Appointment #{$appointmentId} rescheduled: {$whenOld} → {$whenNew}");
    }
} catch (Throwable $e) {
    error_log('Reschedule email failed: ' . $e->getMessage());
}
sendAppointmentEmailsAfterResponse($emailDeliveries);

logActivity(
    $pdo,
    'appointment.reschedule',
    'appointments',
    $appointmentId,
    "Appointment #$appointmentId was rescheduled.",
    ['status' => $newStatus]
);

respondSuccess('Appointment rescheduled', ['id' => $appointmentId, 'appointment_date' => $dateString, 'time_slot' => $timeSlot, 'status' => $newStatus]);
