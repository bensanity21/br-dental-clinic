<?php
// api/services/list.php - List active services (public, no login)
// GET only. Inactive services stay in the database but are hidden from
// patients and from the booking form.
require_once '../../includes/db.php';
require_once '../../includes/response.php';
require_once '../../includes/service_images.php';
try {

$stmt = $pdo->query("
    SELECT id, service_name, description, price, duration_minutes,
           " . serviceImageUrlSelect($pdo) . "
    FROM services
    WHERE is_active = 1
    ORDER BY service_name ASC
");
$services = $stmt->fetchAll();

respondSuccess('Services retrieved', $services);
} catch (Throwable $e) {
    error_log('list failed: ' . $e->getMessage());
    if (!headers_sent()) { respondError('Something went wrong. Please try again.', null, 500); }
    exit;
}
