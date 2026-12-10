<?php
// Short-lived guest booking selection stored encrypted in the PHP session.
require_once '../includes/auth.php';
require_once '../includes/response.php';
require_once '../includes/encrypt.php';
require_once '../includes/payment.php';

$method = strtoupper((string)($_SERVER['REQUEST_METHOD'] ?? 'GET'));
if (!in_array($method, ['GET', 'POST', 'DELETE'], true)) {
    header('Allow: GET, POST, DELETE');
    respondError('Method not allowed.', null, 405);
}

if ($method === 'GET') {
    if (!empty($_SESSION['user_id'])) requireRole(['patient']);
    $encrypted = (string)($_SESSION['pending_booking_intent_enc'] ?? '');
    $expiresAt = (int)($_SESSION['pending_booking_intent_expires'] ?? 0);
    if ($encrypted === '' || $expiresAt <= time()) {
        unset($_SESSION['pending_booking_intent_enc'], $_SESSION['pending_booking_intent_expires']);
        respondSuccess('No saved booking choice.', ['booking' => null]);
    }
    $decoded = json_decode((string)decryptData($encrypted), true);
    if (!is_array($decoded)) {
        unset($_SESSION['pending_booking_intent_enc'], $_SESSION['pending_booking_intent_expires']);
        respondSuccess('No saved booking choice.', ['booking' => null]);
    }
    respondSuccess('Saved booking choice retrieved.', ['booking' => $decoded]);
}

if ($method === 'DELETE') {
    // Patients: session + CSRF. Guests may clear their own session's choice
    // (discarding a booking) under the same guard their save used.
    if (!empty($_SESSION['user_id'])) requireRole(['patient']); // Also validates the authenticated session CSRF token.
    else requireSameOriginJsonMutation();
    unset($_SESSION['pending_booking_intent_enc'], $_SESSION['pending_booking_intent_expires']);
    respondSuccess('Saved booking choice cleared.');
}

// Guest saves are protected by the existing same-origin JSON mutation guard.
// Authenticated patients must also pass the normal session + CSRF checks.
if (!empty($_SESSION['user_id'])) requireRole(['patient']);
else requireSameOriginJsonMutation();

$data = json_decode((string)file_get_contents('php://input'), true);
if (!is_array($data)) respondError('Choose valid appointment details.', null, 400);
$positiveId = static fn($value): bool => (is_int($value) || (is_string($value) && ctype_digit($value))) && (int)$value > 0;
$serviceId = $data['service_id'] ?? null;
$dentistId = $data['dentist_id'] ?? null;
$date = $data['appointment_date'] ?? '';
$time = $data['time_slot'] ?? '';
if (!$positiveId($serviceId) || !$positiveId($dentistId)
    || !is_string($date) || !preg_match('/^\d{4}-\d{2}-\d{2}$/', $date)
    || !is_string($time) || !preg_match('/^(?:(?:[01]\d|2[0-3]):[0-5]\d|(?:0?[1-9]|1[0-2]):[0-5]\d\s?(?:AM|PM))$/i', trim($time))) {
    respondError('Choose a valid service, dentist, date and time.', null, 422);
}
$dateObject = DateTimeImmutable::createFromFormat('!Y-m-d', $date, new DateTimeZone('Asia/Manila'));
$today = new DateTimeImmutable('today', new DateTimeZone('Asia/Manila'));
if (!$dateObject || $dateObject->format('Y-m-d') !== $date || $dateObject < $today) {
    respondError('Choose a valid date that is today or later.', null, 422);
}
try {
    $payment = validateBookingPayment($data);
} catch (InvalidArgumentException $e) {
    respondError($e->getMessage(), null, 422);
}
$booking = [
    'service_id' => (int)$serviceId,
    'dentist_id' => (int)$dentistId,
    'appointment_date' => $date,
    'time_slot' => trim($time),
    'payment_method' => $payment['method'],
    'payment_country_code' => $payment['country_code'] ?? '',
    'payment_mobile_number' => $payment['mobile_number'] ?? '',
    'payment_acknowledged' => ($data['payment_acknowledged'] ?? false) === true,
];
$expiresAt = time() + 1800;
$_SESSION['pending_booking_intent_enc'] = encryptData((string)json_encode($booking, JSON_UNESCAPED_UNICODE | JSON_THROW_ON_ERROR));
$_SESSION['pending_booking_intent_expires'] = $expiresAt;
respondSuccess('Your appointment choice has been saved for 30 minutes.', ['expires_at' => $expiresAt]);
