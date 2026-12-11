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
require_once '../../includes/payment.php';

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
try {
    $payment = validateBookingPayment($data, true);
} catch (InvalidArgumentException $e) {
    respondError($e->getMessage(), null, 422);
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
$patientNotificationId = null;
$createdAppointment = null;
$pdo->beginTransaction();
try {
    $serviceLock = $pdo->prepare('SELECT duration_minutes, price FROM services WHERE id = ? AND is_active = 1 FOR UPDATE');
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

    $paymentStmt = $pdo->prepare("INSERT INTO payment_transactions
        (appointment_id, amount, currency, method, status, mobile_country_code, mobile_number)
        VALUES (?, ?, 'PHP', ?, 'Pending', ?, ?)");
    $paymentStmt->execute([
        (int)$appointmentId,
        (float)($lockedService['price'] ?? 0),
        $payment['method'],
        $payment['country_code'],
        $payment['mobile_number'] !== null ? encryptData($payment['mobile_number']) : null,
    ]);

    // Persist the patient's in-app notice in the same transaction as the
    // appointment, so the patient never sees a successful booking without its
    // corresponding portal notification (unless they disabled that preference).
    createInAppNotification(
        $pdo,
        (int)$user['id'],
        "Appointment booked for $date at $timeSlot is pending approval.",
        $patientNotificationId,
        'appointment',
        (int)$appointmentId
    );

    $createdStmt = $pdo->prepare("SELECT a.id, a.patient_id, a.dentist_id, a.service_id,
            a.appointment_date, a.time_slot, a.status, a.created_at, a.updated_at,
            a.visit_type, s.service_name, s.price, d.full_name AS dentist_name, u.full_name AS patient_name,
            p.method AS payment_method, p.status AS payment_status, p.amount AS payment_amount,
            p.created_at AS payment_created_at, p.paid_at AS payment_paid_at
        FROM appointments a
        JOIN services s ON s.id = a.service_id
        JOIN dentists d ON d.id = a.dentist_id
        JOIN users u ON u.id = a.patient_id
        LEFT JOIN payment_transactions p ON p.appointment_id = a.id
        WHERE a.id = ?");
    $createdStmt->execute([$appointmentId]);
    $createdAppointment = $createdStmt->fetch();
    if (!$createdAppointment) throw new RuntimeException('Created appointment could not be loaded.');
    $pdo->commit();
unset($_SESSION['pending_booking_intent_enc'], $_SESSION['pending_booking_intent_expires']);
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
    $stmt = $pdo->prepare("SELECT id FROM users WHERE role = 'super-admin' LIMIT 1");
    $stmt->execute();
    $admin = $stmt->fetch();
    if ($admin) {
        createLinkedNotification($pdo, (int)$admin['id'], "New appointment booking requested by {$user['full_name']} for $date at $timeSlot.", 'appointment', (int)$appointmentId);
    }
    notifySecretaries($pdo, "New appointment booking requested by {$user['full_name']} for $date at $timeSlot.", 'appointment', (int)$appointmentId, (int)$user['id']);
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

$emailContext = [
    'event' => 'booked',
    'patient_name' => (string)($user['full_name'] ?? ''),
    'appointment_id' => $appointmentId,
    'date' => $date,
    'time' => $timeSlot,
    'service' => (string)($createdAppointment['service_name'] ?? ''),
    'dentist' => (string)($createdAppointment['dentist_name'] ?? ''),
];
$emailDeliveries = [];
if (!empty($user['email'])) {
    $emailDeliveries[] = ['to' => (string)$user['email'], 'context' => $emailContext, 'label' => 'booking-confirmation'];
}
$clinicTo = brClinicAlertEmail();
if ($clinicTo !== '') {
    $emailDeliveries[] = ['to' => $clinicTo, 'context' => $emailContext, 'label' => 'clinic-new-booking'];
}
sendAppointmentEmailsAfterResponse($emailDeliveries);

$createdNotification = null;
if ($patientNotificationId !== null) {
    $notificationStmt = $pdo->prepare('SELECT id, message, is_read, created_at FROM notifications WHERE id = ? AND user_id = ? LIMIT 1');
    $notificationStmt->execute([$patientNotificationId, (int)$user['id']]);
    $createdNotification = $notificationStmt->fetch() ?: null;
}
$unreadStmt = $pdo->prepare('SELECT COUNT(*) FROM notifications WHERE user_id = ? AND is_read = 0');
$unreadStmt->execute([(int)$user['id']]);
$unreadCount = (int)$unreadStmt->fetchColumn();

respondSuccess('Appointment booked successfully', [
    'id' => (int)$appointmentId,
    'status' => 'Pending',
    'appointment' => $createdAppointment,
    'notification' => $createdNotification,
    'unread_count' => $unreadCount,
], 201);
