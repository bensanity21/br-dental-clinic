<?php
// api/dentists/list.php - List dentists with booking availability status (public)
// GET only
require_once '../../includes/db.php';
require_once '../../includes/response.php';
require_once '../../includes/booking.php';
try {

$stmt = $pdo->query("
    SELECT id, full_name, specialization, has_custom_schedule
    FROM dentists
    ORDER BY full_name ASC
");
$dentists = $stmt->fetchAll();

foreach ($dentists as &$d) {
    $id = (int)$d['id'];
    $status = dentistScheduleStatus($pdo, $id);
    $weekdays = dentistWorkingWeekdays($pdo, $id);
    $d['schedule_status'] = $status; // default | active | unavailable
    $d['working_weekdays'] = $weekdays; // 1-7 or []
    $d['is_bookable'] = $status !== 'unavailable';
    $d['schedule_label'] = match ($status) {
        'active' => 'Active Schedule',
        'unavailable' => 'Currently Unavailable',
        default => 'Clinic Hours',
    };
    unset($d['has_custom_schedule']);
}
unset($d);

respondSuccess('Dentists retrieved', $dentists);
} catch (Throwable $e) {
    error_log('list failed: ' . $e->getMessage());
    if (!headers_sent()) { respondError('Something went wrong. Please try again.', null, 500); }
    exit;
}
