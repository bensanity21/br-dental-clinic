<?php
// api/appointments/book.php - Book a new appointment with double-booking lock
// POST only
require_once '../../includes/auth.php';
require_once '../../includes/response.php';
require_once '../../includes/db.php';
require_once '../../includes/encrypt.php';
require_once '../../includes/notifications.php';
require_once '../../includes/booking.php';
require_once '../../includes/activity.php';
require_once '../../includes/appointment_email.php';

requireLogin();
requireRole(['patient']);

$user = currentUser();

$data = json_decode(file_get_contents('php://input'), true);
if (!is_array($data)) {
    respondError('Invalid request body.', null, 400);
}

$serviceId = $data['service_id'] ?? null;
$dentistId = $data['dentist_id'] ?? null;
$date = $data['appointment_date'] ?? '';
$timeSlot = $data['time_slot'] ?? '';
$notes = $data['notes'] ?? '';
$validId = static fn($value): bool => (is_int($value) || (is_string($value) && ctype_digit($value)))
    && (int)$value > 0;

if (!$validId($serviceId) || !$validId($dentistId)
    || !is_string($date) || !is_string($timeSlot)
    || (!is_string($notes) && $notes !== null)) {
    respondError('Enter valid service, dentist, date, time, and notes values.', null, 400);
}
$serviceId = (int)$serviceId;
$dentistId = (int)$dentistId;
$notes = trim($notes ?? '');
if (mb_strlen($notes, 'UTF-8') > 10000) {
    respondError('Notes must be 10,000 characters or fewer.', null, 422);
}

// Validate required fields
if (!$date || !$timeSlot) {
    respondError('Service, dentist, date, and time slot are required.', null, 400);
}

// Validate the service before applying the date and availability rules.
$stmt = $pdo->prepare('SELECT id, duration_minutes FROM services WHERE id = ? AND is_active = 1');
$stmt->execute([$serviceId]);
$service = $stmt->fetch();
if (!$service) {
    respondError('Selected service is unavailable.', null, 422);
}
$serviceDuration = (int)$service['duration_minutes'];
if ($serviceDuration < BOOKING_MIN_SERVICE_DURATION || $serviceDuration > BOOKING_MAX_SERVICE_DURATION) {
    respondError('Selected service has an invalid duration. Please contact the clinic.', null, 422);
}

// Validate date and offered slot once before checking availability.
$dateObj = is_string($date) ? parseBookingDate($date) : null;
if (!$dateObj || !is_string($timeSlot) || !in_array($timeSlot, bookingSlots($pdo), true)) {
    respondError('Enter a valid appointment date and time slot.', null, 400);
}
if (slotHasPassed($dateObj, $timeSlot)) {
    respondError('Cannot book appointments in the past.', null, 400);
}

// Validate dentist exists
$stmt = $pdo->prepare('SELECT id, user_id FROM dentists WHERE id = ?');
$stmt->execute([$dentistId]);
$dentist = $stmt->fetch();
if (!$dentist) {
    respondError('Selected dentist does not exist.', null, 400);
}

// Lock service then dentist so duration changes and concurrent bookings serialize.
$pdo->beginTransaction();
try {
    $serviceLock = $pdo->prepare('SELECT duration_minutes FROM services WHERE id = ? AND is_active = 1 FOR UPDATE');
    $serviceLock->execute([$serviceId]);
    $lockedService = $serviceLock->fetch();
    if (!$lockedService) {
        $pdo->rollBack();
        respondError('Selected service is unavailable.', null, 422);
    }
    $serviceDuration = (int)$lockedService['duration_minutes'];
    if ($serviceDuration < BOOKING_MIN_SERVICE_DURATION || $serviceDuration > BOOKING_MAX_SERVICE_DURATION) {
        $pdo->rollBack();
        respondError('Selected service has an invalid duration. Please contact the clinic.', null, 422);
    }
    $dentistLock = $pdo->prepare('SELECT id FROM dentists WHERE id = ? FOR UPDATE');
    $dentistLock->execute([$dentistId]);
    if (!$dentistLock->fetch()) {
        $pdo->rollBack();
        respondError('Selected dentist does not exist.', null, 400);
    }

    // Schedule/day-off updates use this same dentist-row lock. Read the clinic
    // calendar and dentist availability only after acquiring it so the insert
    // is checked against the schedule that will remain in effect.
    $lockedDayOff = dentistIsOffOn($pdo, $dentistId, $dateObj->format('Y-m-d'));
    $clinicOpen = isClinicOpenOn($pdo, $dateObj);
    if (!$clinicOpen) {
        $pdo->rollBack();
        respondError('The clinic is closed on that day. Please choose another date.', null, 422);
    }
    if ($lockedDayOff !== null) {
        $pdo->rollBack();
        respondError('The selected dentist is not available on that day' . ($lockedDayOff !== 'Day off' ? " ($lockedDayOff)" : '') . '. Please choose another date.', null, 422);
    }
    $lockedHours = $clinicOpen && $lockedDayOff === null
        ? dentistHoursForDate($pdo, $dentistId, $dateObj)
        : null;
    if ($lockedHours === null) {
        $pdo->rollBack();
        respondError('The selected dentist does not work on that day. Please choose another date.', null, 422);
    }
    $slotMinutes = bookingTimeMinutes($timeSlot);
    if (!in_array($timeSlot, bookingSlots($pdo), true) || !$lockedHours || $slotMinutes === null
        || $slotMinutes < $lockedHours[0] || $slotMinutes + $serviceDuration > $lockedHours[1]
        || slotHasPassed($dateObj, $timeSlot)) {
        $pdo->rollBack();
        respondError('That time is no longer available for this service. Please choose another time.', null, 409);
    }

    $intervals = appointmentIntervals($pdo, $dentistId, $date);
    if (bookingHasOverlap($intervals, $slotMinutes, $serviceDuration)) {
        $pdo->rollBack();
        respondError('This time overlaps another appointment. Please choose another time.', null, 409);
    }
    $storedNotes = $notes === '' ? null : encryptData($notes);
    $stmt = $pdo->prepare("
        INSERT INTO appointments (patient_id, service_id, dentist_id, appointment_date, time_slot, notes, status)
        VALUES (?, ?, ?, ?, ?, ?, 'Pending')
    ");
    $stmt->execute([$user['id'], $serviceId, $dentistId, $date, $timeSlot, $storedNotes]);
    $appointmentId = $pdo->lastInsertId();
    $pdo->commit();
} catch (Throwable $e) {
    if ($pdo->inTransaction()) $pdo->rollBack();
    // The unique index on slot_key is the final guard against a concurrent double booking.
    if ($e instanceof PDOException && $e->getCode() === '23000') {
        respondError('This time slot was just taken. Please choose another time.', null, 409);
    }
    error_log('Booking failed: ' . $e->getMessage());
    respondError('Booking failed.', null, 500);
}

// Notifications and audit are post-commit side effects; their failure must not
// make a successfully committed booking appear to have failed to the patient.
try {
    createInAppNotification($pdo, (int)$user['id'], "Appointment booked for $date at $timeSlot is pending approval.");
    $stmt = $pdo->prepare("SELECT id FROM users WHERE role = 'super-admin' LIMIT 1");
    $stmt->execute();
    $admin = $stmt->fetch();
    if ($admin) {
        createInAppNotification($pdo, (int)$admin['id'], "New appointment booking requested by {$user['full_name']} for $date at $timeSlot.");
    }
    logActivity(
        $pdo,
        'appointment.create',
        'appointments',
        (int)$appointmentId,
        "Appointment #$appointmentId booked.",
        ['dentist_id' => (int)$dentistId, 'service_id' => (int)$serviceId]
    );
} catch (Throwable $e) {
    error_log('Booking side-effect failed after commit: ' . $e->getMessage());
}

// Email confirmation to the patient + alert the clinic inbox.
try {
    $meta = $pdo->prepare("SELECT s.service_name, d.full_name AS dentist_name
        FROM appointments a
        LEFT JOIN services s ON s.id = a.service_id
        LEFT JOIN dentists d ON d.id = a.dentist_id
        WHERE a.id = ?");
    $meta->execute([$appointmentId]);
    $row = $meta->fetch() ?: [];
    $ctx = [
        'event' => 'booked',
        'patient_name' => (string)($user['full_name'] ?? ''),
        'appointment_id' => $appointmentId,
        'date' => $date,
        'time' => $timeSlot,
        'service' => (string)($row['service_name'] ?? ''),
        'dentist' => (string)($row['dentist_name'] ?? ''),
    ];
    if (!empty($user['email'])) {
        trySendAppointmentEmail((string)$user['email'], $ctx, 'booking-confirmation');
    }
    $clinicTo = brClinicAlertEmail();
    if ($clinicTo !== '') {
        trySendAppointmentEmail($clinicTo, $ctx, 'clinic-new-booking');
    }
} catch (Throwable $e) {
    error_log('Booking email failed: ' . $e->getMessage());
}

respondSuccess('Appointment booked successfully', ['id' => $appointmentId, 'status' => 'Pending'], 201);
