<?php
// api/patients/list.php - A-Z list of registered patients (super-admin only).
require_once '../../includes/auth.php';
require_once '../../includes/response.php';
require_once '../../includes/db.php';
require_once '../../includes/phone.php';

requireLogin();
requireRole(['super-admin']);

try {
    $stmt = $pdo->query("
        SELECT id, full_name, email, phone_number
        FROM users
        WHERE role = 'patient'
        ORDER BY full_name ASC, id ASC
        LIMIT 500
    ");
    $patients = $stmt->fetchAll();
    foreach ($patients as &$p) {
        $p['phone_number'] = phoneForDisplay($p['phone_number']);
    }
    unset($p);
    respondSuccess('Patients retrieved', $patients);
} catch (Throwable $e) {
    error_log('patient list failed: ' . $e->getMessage());
    if (!headers_sent()) respondError('Something went wrong. Please try again.', null, 500);
    exit;
}
