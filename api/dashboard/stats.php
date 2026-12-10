<?php
// api/dashboard/stats.php - KPI dashboard stats (role-aware)
// GET only
require_once '../../includes/auth.php';
require_once '../../includes/response.php';
require_once '../../includes/db.php';

requireLogin();
try {
$user = currentUser();

$today = date('Y-m-d');
$startMonth = date('Y-m-01');

/** Run a prepared COUNT query and return it as an int. */
function countQuery(PDO $pdo, string $sql, array $params = []): int {
    $stmt = $pdo->prepare($sql);
    $stmt->execute($params);
    return (int)$stmt->fetchColumn();
}

if ($user['role'] === 'super-admin') {
    $totalPatients = countQuery($pdo, "SELECT COUNT(*) FROM users WHERE role = 'patient' AND email_verified_at IS NOT NULL AND archived_at IS NULL");
    $todayAppts = countQuery($pdo, 'SELECT COUNT(*) FROM appointments WHERE appointment_date = ?', [$today]);
    $pending = countQuery($pdo, "SELECT COUNT(*) FROM appointments WHERE status = 'Pending'");
    $activeDentists = countQuery($pdo, 'SELECT COUNT(*) FROM dentists');
    $completedMonth = countQuery($pdo, "SELECT COUNT(*) FROM appointments WHERE status = 'Completed' AND appointment_date >= ?", [$startMonth]);
    $stmt = $pdo->prepare("
        SELECT a.id, a.appointment_date, a.time_slot, a.status, u.full_name AS patient_name, s.service_name
        FROM appointments a
        LEFT JOIN users u ON a.patient_id = u.id
        LEFT JOIN services s ON a.service_id = s.id
        WHERE a.appointment_date >= ? AND a.status IN ('Pending','Approved')
        ORDER BY a.appointment_date ASC, a.time_slot ASC
        LIMIT 10
    ");
    $stmt->execute([$today]);
    $upcoming = $stmt->fetchAll();
} else {
    // patient — only this patient's own numbers
    $totalPatients = 1;
    $stmt = $pdo->prepare('SELECT COUNT(*) FROM appointments WHERE appointment_date = ? AND patient_id = ?');
    $stmt->execute([$today, $user['id']]);
    $todayAppts = (int)$stmt->fetchColumn();
    $stmt = $pdo->prepare("SELECT COUNT(*) FROM appointments WHERE status = 'Pending' AND patient_id = ?");
    $stmt->execute([$user['id']]);
    $pending = (int)$stmt->fetchColumn();
    $activeDentists = countQuery($pdo, 'SELECT COUNT(*) FROM dentists');
    $completedMonth = 0;
    $stmt = $pdo->prepare("
        SELECT a.id, a.appointment_date, a.time_slot, a.status, s.service_name
        FROM appointments a
        LEFT JOIN services s ON a.service_id = s.id
        WHERE a.patient_id = ? AND a.appointment_date >= ? AND a.status IN ('Pending','Approved')
        ORDER BY a.appointment_date ASC, a.time_slot ASC
        LIMIT 10
    ");
    $stmt->execute([$user['id'], $today]);
    $upcoming = $stmt->fetchAll();
}

respondSuccess('Dashboard stats', [
    'total_patients' => $totalPatients,
    'today_appointments' => $todayAppts,
    'active_dentists' => $activeDentists,
    'pending_requests' => $pending,
    'completed_this_month' => $completedMonth,
    'upcoming' => $upcoming,
]);
} catch (Throwable $e) {
    error_log('stats failed: ' . $e->getMessage());
    if (!headers_sent()) { respondError('Something went wrong. Please try again.', null, 500); }
    exit;
}
