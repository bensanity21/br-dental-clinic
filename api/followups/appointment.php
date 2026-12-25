<?php
// Staff-created follow-up checkups are normal appointments, linked back to
// the visit that prompted them and protected by a client idempotency key.
require_once '../../includes/auth.php';
require_once '../../includes/response.php';
require_once '../../includes/db.php';
require_once '../../includes/booking.php';
require_once '../../includes/encrypt.php';
require_once '../../includes/activity.php';
require_once '../../includes/appointment_email.php';
require_once '../../includes/notifications.php';

requireLogin();
requireRole(['super-admin', 'secretary']);
$staff = currentUser();

$data = json_decode(file_get_contents('php://input'), true);
if (!is_array($data)) respondError('Invalid request body.', null, 400);
$intId = static fn($value): int|false => filter_var($value, FILTER_VALIDATE_INT, ['options' => ['min_range' => 1]]);
$patientId = $intId($data['patient_id'] ?? null);
$serviceId = $intId($data['service_id'] ?? null);
$dentistId = $intId($data['dentist_id'] ?? null);
$sourceAppointmentId = ($data['source_appointment_id'] ?? '') === '' ? null : $intId($data['source_appointment_id']);
$sourceRecordId = ($data['source_record_id'] ?? '') === '' ? null : $intId($data['source_record_id']);
$dateRaw = $data['appointment_date'] ?? '';
$timeSlot = $data['time_slot'] ?? '';
$visitType = trim((string)($data['visit_type'] ?? ''));
$notes = trim((string)($data['notes'] ?? ''));
$requestKey = strtolower(trim((string)($data['request_key'] ?? '')));
$count = filter_var($data['recurrence_count'] ?? 1, FILTER_VALIDATE_INT, ['options' => ['min_range' => 1, 'max_range' => 12]]);
$intervalWeeks = filter_var($data['interval_weeks'] ?? 4, FILTER_VALIDATE_INT, ['options' => ['min_range' => 1, 'max_range' => 52]]);
$reminder = filter_var($data['send_reminder'] ?? true, FILTER_VALIDATE_BOOLEAN, FILTER_NULL_ON_FAILURE);

if (!$patientId || !$serviceId || !$dentistId || ($sourceAppointmentId === false) || ($sourceRecordId === false)
    || !$count || !$intervalWeeks || $reminder === null
    || !is_string($dateRaw) || !is_string($timeSlot)
    || !preg_match('/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/', $requestKey)
    || mb_strlen($visitType, 'UTF-8') < 2 || mb_strlen($visitType, 'UTF-8') > 80
    || mb_strlen($notes, 'UTF-8') > 10000) {
    respondError('Enter a patient, service, dentist, visit type, valid schedule, and request key.', null, 422);
}
if ($sourceAppointmentId !== null && $sourceRecordId !== null) {
    respondError('Link this checkup to either a previous appointment or record.', null, 422);
}
$firstDate = parseBookingDate($dateRaw);
$today = new DateTimeImmutable('today', new DateTimeZone(BOOKING_TZ));
if (!$firstDate || $firstDate <= $today || !in_array($timeSlot, bookingSlots($pdo), true)) {
    respondError('Choose a future date and an offered clinic time.', null, 422);
}

// A retry after a timeout must return the appointments already saved, not
// create another follow-up series or charge.
$existing = $pdo->prepare('SELECT a.id, a.appointment_date, a.time_slot, a.status, n.email_status
    FROM appointments a LEFT JOIN appointment_followup_notifications n ON n.appointment_id = a.id
    WHERE a.followup_request_key = ? ORDER BY a.followup_sequence');
$existing->execute([$requestKey]);
$alreadyCreated = $existing->fetchAll();
if ($alreadyCreated) {
    if (count($alreadyCreated) !== $count) respondError('This follow-up request is already being processed. Refresh the page before retrying.', null, 409);
    respondSuccess('Follow-up checkup already scheduled.', ['appointments' => $alreadyCreated, 'replayed' => true]);
}

$pdo->beginTransaction();
try {
    // Match booking's lock order: service -> dentist -> appointment.
    $serviceLock = $pdo->prepare('SELECT id, service_name, duration_minutes FROM services WHERE id = ? AND is_active = 1 FOR UPDATE');
    $serviceLock->execute([$serviceId]);
    $service = $serviceLock->fetch();
    if (!$service) { $pdo->rollBack(); respondError('Selected treatment is unavailable.', null, 422); }
    $duration = (int)$service['duration_minutes'];
    if ($duration < BOOKING_MIN_SERVICE_DURATION || $duration > BOOKING_MAX_SERVICE_DURATION) {
        $pdo->rollBack(); respondError('Selected treatment has an invalid duration.', null, 422);
    }
    $dentistLock = $pdo->prepare('SELECT id, full_name FROM dentists WHERE id = ? FOR UPDATE');
    $dentistLock->execute([$dentistId]);
    $dentist = $dentistLock->fetch();
    if (!$dentist) { $pdo->rollBack(); respondError('Selected dentist was not found.', null, 404); }

    $patientStmt = $pdo->prepare("SELECT id, full_name, email FROM users WHERE id = ? AND role = 'patient' AND archived_at IS NULL");
    $patientStmt->execute([$patientId]);
    $patient = $patientStmt->fetch();
    if (!$patient) { $pdo->rollBack(); respondError('Selected patient was not found.', null, 404); }

    if ($sourceAppointmentId !== null) {
        $sourceStmt = $pdo->prepare('SELECT id, patient_id, status FROM appointments WHERE id = ? FOR UPDATE');
        $sourceStmt->execute([$sourceAppointmentId]);
        $source = $sourceStmt->fetch();
        if (!$source || (int)$source['patient_id'] !== $patientId || $source['status'] === 'Cancelled') {
            $pdo->rollBack(); respondError('The linked appointment is unavailable for this patient.', null, 422);
        }
    }
    $sequenceStart = 0;
    if ($sourceRecordId !== null) {
        $recordStmt = $pdo->prepare('SELECT id FROM dental_records WHERE id = ? AND patient_id = ?');
        $recordStmt->execute([$sourceRecordId, $patientId]);
        if (!$recordStmt->fetchColumn()) { $pdo->rollBack(); respondError('The linked clinical record was not found for this patient.', null, 422); }
        $sequenceStmt = $pdo->prepare('SELECT COALESCE(MAX(followup_sequence), 0) FROM appointments WHERE source_record_id = ?');
        $sequenceStmt->execute([$sourceRecordId]);
        $sequenceStart = (int)$sequenceStmt->fetchColumn();
    }

    $insert = $pdo->prepare("INSERT INTO appointments
        (patient_id, service_id, dentist_id, appointment_date, time_slot, notes, visit_type,
         source_appointment_id, source_record_id, followup_sequence, followup_request_key, status)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'Approved')");
    $notification = $pdo->prepare("INSERT INTO appointment_followup_notifications (appointment_id, email_status) VALUES (?, ?)");
    $created = [];
    for ($i = 0; $i < $count; $i++) {
        $visitDate = $firstDate->modify('+' . ($i * $intervalWeeks) . ' weeks');
        $dateKey = $visitDate->format('Y-m-d');
        if ($visitDate <= $today || slotHasPassed($visitDate, $timeSlot)) {
            $pdo->rollBack(); respondError('Every follow-up date must be in the future.', null, 422);
        }
        if (!isClinicOpenOn($pdo, $visitDate)) {
            $pdo->rollBack(); respondError('The clinic is closed on ' . $dateKey . '.', null, 422);
        }
        $dayOff = dentistIsOffOn($pdo, $dentistId, $dateKey);
        $hours = $dayOff === null ? dentistHoursForDate($pdo, $dentistId, $visitDate) : null;
        $start = bookingTimeMinutes($timeSlot);
        if ($dayOff !== null || !$hours || $start === null || $start < $hours[0] || $start + $duration > $hours[1]) {
            $pdo->rollBack(); respondError('The dentist is unavailable at the selected time on ' . $dateKey . '.', null, 409);
        }
        if (!in_array($timeSlot, bookingSlots($pdo), true)
            || bookingHasOverlap(appointmentIntervals($pdo, $dentistId, $dateKey), $start, $duration)) {
            $pdo->rollBack(); respondError('The selected time conflicts with another visit on ' . $dateKey . '.', null, 409);
        }

        $sequence = $sequenceStart + $i + 1;
        $insert->execute([
            $patientId, $serviceId, $dentistId, $dateKey, $timeSlot,
            $notes !== '' ? encryptData($notes) : null, $visitType,
            $sourceAppointmentId, $sourceRecordId, $sequence, $requestKey,
        ]);
        $appointmentId = (int)$pdo->lastInsertId();
        $emailStatus = $reminder ? 'pending' : 'skipped';
        $notification->execute([$appointmentId, $emailStatus]);
        createLinkedNotification($pdo, $patientId, "A follow-up checkup is scheduled for $dateKey at $timeSlot.", 'appointment', $appointmentId);
        $created[] = ['id' => $appointmentId, 'appointment_date' => $dateKey, 'time_slot' => $timeSlot, 'status' => 'Approved', 'email_status' => $emailStatus];
    }

    $firstVisit = $created[0];
    notifySecretaries($pdo, count($created) > 1
        ? count($created) . " follow-up checkups scheduled for {$patient['full_name']}, starting {$firstVisit['appointment_date']} at {$firstVisit['time_slot']}."
        : "Follow-up checkup scheduled for {$patient['full_name']} on {$firstVisit['appointment_date']} at {$firstVisit['time_slot']}.",
        'followup_visit', (int)$firstVisit['id'], (int)$staff['id']);
    logActivity($pdo, 'followup.appointments.create', 'appointments', (int)$created[0]['id'],
        'Follow-up checkup series scheduled.', ['appointment_count' => count($created), 'service_id' => $serviceId, 'dentist_id' => $dentistId]);
    $pdo->commit();
} catch (Throwable $e) {
    if ($pdo->inTransaction()) $pdo->rollBack();
    if ($e instanceof PDOException && $e->getCode() === '23000') {
        $existing->execute([$requestKey]);
        $rows = $existing->fetchAll();
        if ($rows) respondSuccess('Follow-up checkup already scheduled.', ['appointments' => $rows, 'replayed' => true]);
        respondError('The selected time was just taken. Choose another time.', null, 409);
    }
    error_log('Follow-up appointment scheduling failed: ' . $e->getMessage());
    respondError('Could not schedule the follow-up checkup. Please try again.', null, 500);
}

// Email is sent after the reply, so scheduling does not wait for the mail
// server. The result is recorded and shown in the follow-ups list, and a failed
// delivery never rolls back the saved checkup.
$emailDeliveries = [];
$emailStatusUpdate = $pdo->prepare('UPDATE appointment_followup_notifications
    SET email_status = ?, attempted_at = NOW(), delivered_at = ? WHERE appointment_id = ?');
foreach ($created as &$appointment) {
    if (!$reminder) continue;
    $appointmentId = (int)$appointment['id'];
    $emailDeliveries[] = ['to' => (string)$patient['email'], 'label' => 'follow-up-scheduled', 'context' => [
        'event' => 'approved', 'patient_name' => (string)$patient['full_name'],
        'appointment_id' => $appointment['id'], 'date' => $appointment['appointment_date'],
        'time' => $appointment['time_slot'], 'service' => (string)$service['service_name'],
        'dentist' => (string)$dentist['full_name'], 'visit_type' => $visitType,
    ], 'after_result' => static function (string $delivery) use ($emailStatusUpdate, $appointmentId): void {
        $emailStatusUpdate->execute([$delivery, $delivery === 'sent' ? date('Y-m-d H:i:s') : null, $appointmentId]);
    }];
    // Queued only: never report an email as delivered before it is.
    $appointment['email_status'] = mailerConfigured() ? 'queued' : 'not-configured';
}
unset($appointment);
sendAppointmentEmailsAfterResponse($emailDeliveries);

respondSuccess('Follow-up checkup scheduled.', ['appointments' => $created], 201);
