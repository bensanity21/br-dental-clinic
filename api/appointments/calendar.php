<?php
// api/appointments/calendar.php - Which dates in a month can be booked (public)
// GET: ?month=YYYY-MM[&dentist_id=int][&service_id=int]
//
// Powers the booking calendars. A date is available when at least one time
// slot is free under the exact rules slots.php uses (clinic operating days,
// the dentist's weekly schedule and days off, past times and existing
// bookings). Without dentist_id a date is available when any bookable dentist
// has a free slot. Read-only; returns no patient or appointment details.
require_once '../../includes/response.php';
require_once '../../includes/db.php';
require_once '../../includes/booking.php';

if (($_SERVER['REQUEST_METHOD'] ?? 'GET') !== 'GET') {
    header('Allow: GET');
    respondError('Method not allowed.', null, 405);
}

$tz = new DateTimeZone(BOOKING_TZ);
$today = new DateTimeImmutable('today', $tz);

$month = is_string($_GET['month'] ?? null) ? $_GET['month'] : $today->format('Y-m');
$first = DateTimeImmutable::createFromFormat('!Y-m-d', $month . '-01', $tz);
if (!preg_match('/^\d{4}-\d{2}$/', $month) || !$first || $first->format('Y-m') !== $month) {
    respondError('Choose a valid month.', null, 400);
}
// Only the current month and later, and not absurdly far ahead (keeps the
// public endpoint cheap). This is a request guard, not a booking rule.
$currentMonth = $today->modify('first day of this month');
if ($first < $currentMonth || $first > $currentMonth->modify('+24 months')) {
    respondError('That month cannot be shown.', null, 400);
}

$serviceDuration = BOOKING_SLOT_INTERVAL_MINUTES;
if (isset($_GET['service_id']) && $_GET['service_id'] !== '') {
    $serviceId = filter_var($_GET['service_id'], FILTER_VALIDATE_INT, ['options' => ['min_range' => 1]]);
    if (!$serviceId) respondError('Choose a valid service.', null, 400);
    $stmt = $pdo->prepare('SELECT duration_minutes FROM services WHERE id = ? AND is_active = 1');
    $stmt->execute([$serviceId]);
    $duration = $stmt->fetchColumn();
    if ($duration === false) respondError('Service not found.', null, 404);
    $serviceDuration = (int)$duration;
}

$dentistIds = [];
if (isset($_GET['dentist_id']) && $_GET['dentist_id'] !== '') {
    $dentistId = filter_var($_GET['dentist_id'], FILTER_VALIDATE_INT, ['options' => ['min_range' => 1]]);
    if (!$dentistId) respondError('Choose a valid dentist.', null, 400);
    $stmt = $pdo->prepare('SELECT id FROM dentists WHERE id = ? LIMIT 1');
    $stmt->execute([$dentistId]);
    if (!$stmt->fetchColumn()) respondError('Dentist not found.', null, 404);
    $dentistIds = [(int)$dentistId];
} else {
    foreach ($pdo->query('SELECT id FROM dentists ORDER BY id')->fetchAll(PDO::FETCH_COLUMN) as $id) {
        if (dentistScheduleStatus($pdo, (int)$id) !== 'unavailable') $dentistIds[] = (int)$id;
    }
}

try {
    $dates = [];
    $days = (int)$first->format('t');
    for ($d = 0; $d < $days; $d++) {
        $date = $first->modify("+$d days");
        $key = $date->format('Y-m-d');
        if ($date < $today) { $dates[$key] = ['available' => false, 'reason' => 'past']; continue; }
        if (!isClinicOpenOn($pdo, $date)) { $dates[$key] = ['available' => false, 'reason' => 'closed']; continue; }

        $available = false;
        $anyWorking = false;
        foreach ($dentistIds as $id) {
            $slots = dentistSlotsForDate($pdo, $id, $date, $serviceDuration);
            foreach ($slots as $slot) {
                if ($slot['reason'] !== 'off' && $slot['reason'] !== 'closed') $anyWorking = true;
                if ($slot['available']) { $available = true; break 2; }
            }
        }
        $dates[$key] = $available
            ? ['available' => true, 'reason' => null]
            : ['available' => false, 'reason' => $anyWorking ? 'full' : 'off'];
    }

    header('Cache-Control: no-store, no-cache, must-revalidate, max-age=0');
    respondSuccess('Calendar retrieved', ['month' => $month, 'today' => $today->format('Y-m-d'), 'dates' => $dates]);
} catch (Throwable $e) {
    error_log('calendar failed: ' . $e->getMessage());
    if (!headers_sent()) { respondError('Something went wrong. Please try again.', null, 500); }
    exit;
}
