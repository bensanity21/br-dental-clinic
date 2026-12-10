<?php
// api/patients/list.php - A-Z list of registered patients (super-admin only).
// Includes DOB / emergency contact for clinical forms (auto-fill + allergy banner).
require_once '../../includes/auth.php';
require_once '../../includes/response.php';
require_once '../../includes/db.php';
require_once '../../includes/phone.php';
require_once '../../includes/encrypt.php';

requireLogin();
requireRole(['super-admin', 'secretary']);

try {
    $stmt = $pdo->query("
        SELECT id, full_name, email, phone_number, emergency_contact, date_of_birth, created_at
        FROM users
        WHERE role = 'patient' AND email_verified_at IS NOT NULL AND archived_at IS NULL
        ORDER BY full_name ASC, id ASC
        LIMIT 500
    ");
    $patients = $stmt->fetchAll();
    foreach ($patients as &$p) {
        $p['phone_number'] = phoneForDisplay($p['phone_number']);
        $p['date_of_birth'] = $p['date_of_birth'] !== null ? decryptData((string)$p['date_of_birth']) : null;
        $p['emergency_contact'] = $p['emergency_contact'] !== null ? decryptData((string)$p['emergency_contact']) : null;
        // Age in years for the clinical form (nullable).
        $age = null;
        if ($p['date_of_birth']) {
            $dob = DateTimeImmutable::createFromFormat('Y-m-d', (string)$p['date_of_birth']);
            if ($dob) {
                $age = (int)$dob->diff(new DateTimeImmutable('today'))->y;
            }
        }
        $p['age'] = $age;
        $p['medical_alert'] = $p['emergency_contact'] !== null && trim((string)$p['emergency_contact']) !== ''
            ? (string)$p['emergency_contact']
            : null;
    }
    unset($p);
    respondSuccess('Patients retrieved', $patients);
} catch (Throwable $e) {
    error_log('patient list failed: ' . $e->getMessage());
    if (!headers_sent()) respondError('Something went wrong. Please try again.', null, 500);
    exit;
}
