<?php
// api/records/add.php - Create a patient-linked clinical record and optional follow-up series.
require_once '../../includes/auth.php';
require_once '../../includes/response.php';
require_once '../../includes/db.php';
require_once '../../includes/activity.php';
require_once '../../includes/phone.php';
require_once '../../includes/notifications.php';
require_once '../../includes/encrypt.php';
require_once '../../includes/booking.php';
require_once '../../includes/appointment_email.php';

requireLogin();
requireRole(['super-admin', 'secretary']);

$data = json_decode(file_get_contents('php://input'), true);
if (!is_array($data)) respondError('Invalid request body.', null, 400);
$admin = currentUser();
$patientId = filter_var($data['patient_id'] ?? null, FILTER_VALIDATE_INT, ['options' => ['min_range' => 1]]);
$dentistId = filter_var($data['dentist_id'] ?? null, FILTER_VALIDATE_INT, ['options' => ['min_range' => 1]]);
$serviceId = filter_var($data['service_id'] ?? null, FILTER_VALIDATE_INT, ['options' => ['min_range' => 1]]);
$contact = is_string($data['patient_contact'] ?? null) ? trim($data['patient_contact']) : '';
$recordDate = $data['record_date'] ?? '';
$recordTime = $data['record_time'] ?? '';
$textFields = [
    'clinical_notes' => 5000,
    'medical_history' => 5000,
    'dental_history' => 5000,
    'allergies' => 5000,
    'current_medications' => 5000,
    'examination_findings' => 5000,
    'treatment_plan' => 5000,
    'procedures_performed' => 5000,
    'prescribed_medication' => 5000,
    'follow_up_recommendations' => 5000,
];
$clinical = [];
foreach ($textFields as $field => $max) {
    $value = $data[$field] ?? '';
    if (!is_string($value)) respondError('Clinical record fields must be text.', null, 422);
    $value = trim($value);
    if (mb_strlen($value, 'UTF-8') > $max) respondError('A clinical text field exceeds 5,000 characters.', null, 422);
    $clinical[$field] = $value;
}
$simpleFields = ['chief_complaint' => 255, 'diagnosis' => 255, 'teeth_treated' => 100,
    'tooth_surfaces' => 100, 'materials_used' => 255, 'anesthesia_used' => 255];
$simple = [];
foreach ($simpleFields as $field => $max) {
    $value = $data[$field] ?? '';
    if (!is_string($value)) respondError('Clinical record fields must be text.', null, 422);
    $value = trim($value);
    if (mb_strlen($value, 'UTF-8') > $max) respondError('A clinical field exceeds its maximum length.', null, 422);
    $simple[$field] = $value;
}
if (!$patientId || !$dentistId || !$serviceId || $contact === '' || strlen($contact) > 40
    || !is_string($recordDate) || !is_string($recordTime)) {
    respondError('Choose a patient, contact number, service, dentist, date, and time.', null, 422);
}
$dateValue = DateTimeImmutable::createFromFormat('!Y-m-d', $recordDate, new DateTimeZone(BOOKING_TZ));
if (!$dateValue || $dateValue->format('Y-m-d') !== $recordDate
    || !preg_match('/^(?:[01]\d|2[0-3]):[0-5]\d$/', $recordTime)) {
    respondError('Enter a valid clinical record date and time.', null, 400);
}
$clinicToday = new DateTimeImmutable('today', new DateTimeZone(BOOKING_TZ));
if ($dateValue > $clinicToday) respondError('A clinical visit record cannot be dated in the future.', null, 422);

$requestKey = $data['request_key'] ?? '';
if ($requestKey === '') {
    $bytes = random_bytes(16);
    $bytes[6] = chr((ord($bytes[6]) & 0x0f) | 0x40);
    $bytes[8] = chr((ord($bytes[8]) & 0x3f) | 0x80);
    $requestKey = vsprintf('%s%s-%s-%s-%s-%s%s%s', str_split(bin2hex($bytes), 4));
}
if (!is_string($requestKey) || !preg_match('/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i', $requestKey)) {
    respondError('Invalid record request key. Please reopen the form and try again.', null, 400);
}
$existing = $pdo->prepare('SELECT id FROM dental_records WHERE request_key = ? LIMIT 1');
$existing->execute([$requestKey]);
if ($existingId = $existing->fetchColumn()) {
    respondSuccess('Clinical record was already saved.', ['id' => (int)$existingId, 'patient_id' => (int)$patientId], 200);
}

$followUpDate = $data['follow_up_date'] ?? '';
if (!is_string($followUpDate)) respondError('Follow-up date must be text.', null, 422);
$followUpDate = trim($followUpDate);
if ($followUpDate !== '' && !parseBookingDate($followUpDate)) respondError('Follow-up date must be YYYY-MM-DD.', null, 400);

$scheduleFollowups = ($data['schedule_followups'] ?? false) === true;
$followupDate = $data['followup_appointment_date'] ?? '';
$followupTimeInput = $data['followup_appointment_time'] ?? '';
$followupCount = filter_var($data['followup_count'] ?? 1, FILTER_VALIDATE_INT, ['options' => ['min_range' => 1, 'max_range' => 12]]);
$intervalWeeks = filter_var($data['followup_interval_weeks'] ?? 4, FILTER_VALIDATE_INT, ['options' => ['min_range' => 1, 'max_range' => 52]]);
$visitType = $data['visit_type'] ?? 'Orthodontic follow-up';
if ($scheduleFollowups) {
    if (!is_string($followupDate) || !parseBookingDate($followupDate)
        || !is_string($followupTimeInput) || !preg_match('/^(?:[01]\d|2[0-3]):[0-5]\d$/', $followupTimeInput)
        || $followupCount === false || $intervalWeeks === false || !is_string($visitType)
        || trim($visitType) === '' || mb_strlen(trim($visitType), 'UTF-8') > 80) {
        respondError('Enter a valid first follow-up date, time, visit type, interval, and number of visits.', null, 422);
    }
} else {
    $followupCount = 0;
    $intervalWeeks = 4;
    $visitType = 'Orthodontic follow-up';
}

$patientStmt = $pdo->prepare("SELECT id, full_name, email, phone_number, phone_number_hash FROM users WHERE id = ? AND role = 'patient' AND archived_at IS NULL LIMIT 1");
$patientStmt->execute([$patientId]);
$patient = $patientStmt->fetch();
if (!$patient) respondError('The selected patient could not be found.', null, 404);
$serviceStmt = $pdo->prepare('SELECT id, service_name, price, duration_minutes FROM services WHERE id = ? AND is_active = 1 LIMIT 1');
$serviceStmt->execute([$serviceId]);
$service = $serviceStmt->fetch();
if (!$service) respondError('The selected service is no longer available.', null, 404);
$duration = (int)$service['duration_minutes'];
if ($duration < BOOKING_MIN_SERVICE_DURATION || $duration > BOOKING_MAX_SERVICE_DURATION) {
    respondError('The selected service has an invalid duration.', null, 422);
}
$dentistStmt = $pdo->prepare('SELECT id, full_name FROM dentists WHERE id = ? LIMIT 1');
$dentistStmt->execute([$dentistId]);
$dentist = $dentistStmt->fetch();
if (!$dentist) respondError('The selected attending doctor could not be found.', null, 404);
$contactStored = phoneForStorage($contact);
$clinicFollowupEmails = [];
$patientFollowupEmails = [];
$followupAppointmentIds = [];

try {
    $pdo->beginTransaction();
    // Shared lock order with booking/rescheduling is service -> dentist -> appointment.
    $serviceLock = $pdo->prepare('SELECT service_name, price, duration_minutes FROM services WHERE id = ? AND is_active = 1 FOR UPDATE');
    $serviceLock->execute([$serviceId]);
    $lockedService = $serviceLock->fetch();
    if (!$lockedService) throw new RuntimeException('Selected service is unavailable.');
    $duration = (int)$lockedService['duration_minutes'];
    if ($duration < BOOKING_MIN_SERVICE_DURATION || $duration > BOOKING_MAX_SERVICE_DURATION) throw new RuntimeException('Invalid service duration.');
    $dentistLock = $pdo->prepare('SELECT id FROM dentists WHERE id = ? FOR UPDATE');
    $dentistLock->execute([$dentistId]);
    if (!$dentistLock->fetch()) throw new RuntimeException('Selected dentist is unavailable.');

    $stmt = $pdo->prepare("INSERT INTO dental_records (
        patient_id, patient_name, dentist_id, treatment_procedure, clinical_notes,
        medical_history, dental_history, allergies, current_medications, examination_findings,
        treatment_plan, procedures_performed, prescribed_medication, follow_up_recommendations,
        chief_complaint, diagnosis, teeth_treated, tooth_surfaces, materials_used, anesthesia_used,
        follow_up_date, record_date, record_time, patient_contact, patient_contact_index, request_key, status
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'In Progress')");
    $stmt->execute([
        $patientId, $patient['full_name'], $dentistId, $lockedService['service_name'],
        $clinical['clinical_notes'] !== '' ? encryptData($clinical['clinical_notes']) : null,
        $clinical['medical_history'] !== '' ? encryptData($clinical['medical_history']) : null,
        $clinical['dental_history'] !== '' ? encryptData($clinical['dental_history']) : null,
        $clinical['allergies'] !== '' ? encryptData($clinical['allergies']) : null,
        $clinical['current_medications'] !== '' ? encryptData($clinical['current_medications']) : null,
        $clinical['examination_findings'] !== '' ? encryptData($clinical['examination_findings']) : null,
        $clinical['treatment_plan'] !== '' ? encryptData($clinical['treatment_plan']) : null,
        $clinical['procedures_performed'] !== '' ? encryptData($clinical['procedures_performed']) : null,
        $clinical['prescribed_medication'] !== '' ? encryptData($clinical['prescribed_medication']) : null,
        $clinical['follow_up_recommendations'] !== '' ? encryptData($clinical['follow_up_recommendations']) : null,
        $simple['chief_complaint'] ?: null, $simple['diagnosis'] ?: null, $simple['teeth_treated'] ?: null,
        $simple['tooth_surfaces'] ?: null, $simple['materials_used'] ?: null, $simple['anesthesia_used'] ?: null,
        $followUpDate !== '' ? $followUpDate : null, $recordDate, $recordTime,
        $contactStored['cipher'], $contactStored['hash'], $requestKey,
    ]);
    $recordId = (int)$pdo->lastInsertId();

    createLinkedNotification($pdo, $patientId, "A new dental record was added on $recordDate.", 'record', $recordId);
    if ($followUpDate !== '') {
        $taskTitle = 'Follow-up: ' . ($simple['diagnosis'] !== '' ? $simple['diagnosis'] : $lockedService['service_name']);
        $pdo->prepare("INSERT INTO follow_up_tasks (patient_id, title, notes, due_date, status, created_by)
            VALUES (?, ?, ?, ?, 'open', ?)")->execute([
                $patientId, mb_substr($taskTitle, 0, 150), 'Auto-created from dental record #' . $recordId,
                $followUpDate, (int)$admin['id'],
            ]);
        notifySecretaries($pdo, "New follow-up task for {$patient['full_name']}, due $followUpDate.", 'followup', (int)$pdo->lastInsertId(), (int)$admin['id']);
    }

    if ($scheduleFollowups) {
        $firstDate = parseBookingDate($followupDate);
        $inputTime = DateTimeImmutable::createFromFormat('!H:i', $followupTimeInput, new DateTimeZone(BOOKING_TZ));
        if (!$firstDate || !$inputTime) throw new InvalidArgumentException('Invalid follow-up date or time.');
        $slot = $inputTime->format('h:i A');
        $slotMinutes = bookingTimeMinutes($slot);
        if ($slotMinutes === null || !in_array($slot, bookingSlots($pdo), true)) throw new InvalidArgumentException('Choose a clinic appointment time for follow-ups.');
        for ($sequence = 1; $sequence <= (int)$followupCount; $sequence++) {
            $visitDate = $firstDate->modify('+' . (($sequence - 1) * (int)$intervalWeeks) . ' weeks');
            $dateKey = $visitDate->format('Y-m-d');
            if ($visitDate <= new DateTimeImmutable('today', new DateTimeZone(BOOKING_TZ)) || slotHasPassed($visitDate, $slot)) {
                throw new InvalidArgumentException('All recurring follow-up visits must be scheduled in the future.');
            }
            if (!isClinicOpenOn($pdo, $visitDate) || dentistIsOffOn($pdo, $dentistId, $dateKey) !== null) {
                throw new InvalidArgumentException('The dentist or clinic is not available on ' . $dateKey . '.');
            }
            $hours = dentistHoursForDate($pdo, $dentistId, $visitDate);
            if (!$hours || $slotMinutes < $hours[0] || $slotMinutes + $duration > $hours[1]) {
                throw new InvalidArgumentException('The selected follow-up time is outside the dentist\'s working hours on ' . $dateKey . '.');
            }
            $intervals = appointmentIntervals($pdo, $dentistId, $dateKey);
            if (bookingHasOverlap($intervals, $slotMinutes, $duration)) {
                throw new InvalidArgumentException('The selected follow-up time conflicts with another appointment on ' . $dateKey . '.');
            }
            $appt = $pdo->prepare("INSERT INTO appointments
                (patient_id, service_id, dentist_id, appointment_date, time_slot, notes, visit_type, source_record_id, followup_sequence, status)
                VALUES (?, ?, ?, ?, ?, NULL, ?, ?, ?, 'Pending')");
            $appt->execute([$patientId, $serviceId, $dentistId, $dateKey, $slot, trim($visitType), $recordId, $sequence]);
            $appointmentId = (int)$pdo->lastInsertId();
            $followupAppointmentIds[] = $appointmentId;
            $pdo->prepare("INSERT INTO appointment_followup_notifications (appointment_id, email_status) VALUES (?, 'pending')")
                ->execute([$appointmentId]);
            $pdo->prepare("INSERT INTO payment_transactions (appointment_id, amount, currency, method, status)
                VALUES (?, ?, 'PHP', 'Cash', 'Pending')")
                ->execute([$appointmentId, (float)($lockedService['price'] ?? 0)]);
            createLinkedNotification($pdo, $patientId, "Orthodontic follow-up appointment requested for $dateKey at $slot; clinic approval is pending.", 'appointment', $appointmentId);
            $emailContext = ['event' => 'booked', 'patient_name' => (string)$patient['full_name'],
                'appointment_id' => $appointmentId, 'date' => $dateKey, 'time' => $slot,
                'service' => (string)$lockedService['service_name'], 'dentist' => (string)$dentist['full_name'],
                'visit_type' => trim($visitType)];
            $patientFollowupEmails[] = [
                'appointment_id' => $appointmentId,
                'to' => (string)($patient['email'] ?? ''), 'context' => $emailContext,
            ];
            $clinicEmail = brClinicAlertEmail();
            if ($clinicEmail !== '') $clinicFollowupEmails[] = [
                'to' => $clinicEmail, 'context' => $emailContext, 'label' => 'clinic-orthodontic-follow-up-booking',
            ];
        }
    }
    if ($followupAppointmentIds) {
        notifySecretaries($pdo, count($followupAppointmentIds) . " orthodontic follow-up visit(s) requested for {$patient['full_name']}; clinic approval is pending.", 'followup_visit', (int)$followupAppointmentIds[0], (int)$admin['id']);
    }
    logActivity($pdo, 'record.create', 'dental_records', $recordId, "Clinical record #$recordId added.");
    $pdo->commit();
} catch (PDOException $e) {
    if ($pdo->inTransaction()) $pdo->rollBack();
    if ($e->getCode() === '23000') {
        $lookup = $pdo->prepare('SELECT id FROM dental_records WHERE request_key = ? LIMIT 1');
        $lookup->execute([$requestKey]);
        if ($existingId = $lookup->fetchColumn()) {
            respondSuccess('Clinical record was already saved.', ['id' => (int)$existingId, 'patient_id' => $patientId], 200);
        }
    }
    error_log('Clinical record creation failed: ' . $e->getMessage());
    respondError('Could not save the clinical record. Please review the appointment choices and try again.', null, 409);
} catch (InvalidArgumentException $e) {
    if ($pdo->inTransaction()) $pdo->rollBack();
    respondError($e->getMessage(), null, 422);
} catch (Throwable $e) {
    if ($pdo->inTransaction()) $pdo->rollBack();
    error_log('Clinical record creation failed: ' . $e->getMessage());
    respondError('Could not save the clinical record. Please try again.', null, 500);
}

// Emails go out after the reply, so saving a record does not wait for the mail
// server. Each result is recorded once it is known.
$emailStatuses = [];
$emailDeliveries = [];
foreach ($patientFollowupEmails as $deliveryRequest) {
    $followupAppointmentId = (int)$deliveryRequest['appointment_id'];
    $saveDelivery = static function (string $delivery) use ($pdo, $followupAppointmentId): void {
        $pdo->prepare('UPDATE appointment_followup_notifications SET email_status = ?, attempted_at = NOW(), delivered_at = ? WHERE appointment_id = ?')
            ->execute([$delivery, $delivery === 'sent' ? date('Y-m-d H:i:s') : null, $followupAppointmentId]);
    };
    if ($deliveryRequest['to'] !== '') {
        // Queued only: never report an email as delivered before it is.
        $deliveryStatus = mailerConfigured() ? 'queued' : 'not-configured';
        $emailDeliveries[] = ['to' => $deliveryRequest['to'], 'context' => $deliveryRequest['context'],
            'label' => 'orthodontic-follow-up', 'after_result' => $saveDelivery];
    } else {
        $deliveryStatus = 'skipped';
        try {
            $saveDelivery($deliveryStatus);
        } catch (Throwable $e) {
            $deliveryStatus = 'pending';
            error_log('Clinical follow-up email status could not be saved for appointment #' . $followupAppointmentId . '.');
        }
    }
    $emailStatuses[] = ['appointment_id' => $followupAppointmentId, 'status' => $deliveryStatus];
}
sendAppointmentEmailsAfterResponse(array_merge($emailDeliveries, $clinicFollowupEmails));
respondSuccess('Clinical record added', [
    'id' => $recordId,
    'patient_id' => $patientId,
    'followup_appointments' => count($followupAppointmentIds),
    'followup_email_statuses' => $emailStatuses,
], 201);
