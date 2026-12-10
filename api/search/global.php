<?php
// api/search/global.php - Role-aware search across clinic data
// GET: ?q=search term (role-aware results)
//
// Patient power (signed-in patient may find only):
//   - their own appointments (date, time, status, service, dentist)
//   - active clinic services (booking catalog)
//   - clinic dentists (booking directory)
//   - their own profile
// Patients never see other patients, staff-only sections, or clinical notes.
//
// Super-admin power:
//   - all appointments, all patients, services, dentists
require_once '../../includes/auth.php';
require_once '../../includes/response.php';
require_once '../../includes/db.php';

requireLogin();
requireRole(['patient', 'super-admin']);
try {
$user = currentUser();

$q = trim((string)($_GET['q'] ?? ''));
$q = mb_substr($q, 0, 100, 'UTF-8');
if ($q === '') {
    respondSuccess('Search results', ['appointments' => [], 'services' => [], 'patients' => [], 'dentists' => []]);
}

// Escape LIKE wildcards so user input cannot force full-table pattern scans.
$like = '%' . addcslashes($q, '%_\\') . '%';
$results = ['appointments' => [], 'services' => [], 'patients' => [], 'dentists' => []];

// Active services for patients; staff also see inactive services.
$patientServiceSql = "SELECT id, service_name, description, price FROM services
    WHERE is_active = 1
      AND (service_name LIKE ? OR description LIKE ? OR CAST(price AS CHAR) LIKE ?)
    ORDER BY service_name ASC LIMIT 20";
$adminServiceSql = "SELECT id, service_name, description, price, is_active FROM services
    WHERE (service_name LIKE ? OR description LIKE ? OR CAST(price AS CHAR) LIKE ?)
    ORDER BY is_active DESC, service_name ASC LIMIT 20";

$dentistSql = "SELECT d.id, d.full_name, d.specialization FROM dentists d
    WHERE d.full_name LIKE ? OR d.specialization LIKE ?
    ORDER BY d.full_name ASC LIMIT 20";

if ($user['role'] === 'super-admin') {
    $stmt = $pdo->prepare($adminServiceSql);
    $stmt->execute([$like, $like, $like]);
    $results['services'] = $stmt->fetchAll();

    $stmt = $pdo->prepare($dentistSql);
    $stmt->execute([$like, $like]);
    $results['dentists'] = $stmt->fetchAll();

    $stmt = $pdo->prepare(
        "SELECT id, full_name, email FROM users
         WHERE role = 'patient' AND email_verified_at IS NOT NULL AND archived_at IS NULL AND (full_name LIKE ? OR email LIKE ?)
         ORDER BY full_name ASC LIMIT 20"
    );
    $stmt->execute([$like, $like]);
    $results['patients'] = $stmt->fetchAll();

    $stmt = $pdo->prepare("
        SELECT a.id, a.appointment_date, a.time_slot, a.status,
               u.full_name AS patient_name, s.service_name, d.full_name AS dentist_name
        FROM appointments a
        LEFT JOIN users u ON a.patient_id = u.id
        LEFT JOIN services s ON a.service_id = s.id
        LEFT JOIN dentists d ON a.dentist_id = d.id
        WHERE u.full_name LIKE ? OR u.email LIKE ?
           OR s.service_name LIKE ? OR s.description LIKE ?
           OR d.full_name LIKE ? OR d.specialization LIKE ?
           OR a.status LIKE ?
           OR CAST(a.appointment_date AS CHAR) LIKE ?
           OR a.time_slot LIKE ?
        ORDER BY a.appointment_date DESC, a.time_slot DESC
        LIMIT 20
    ");
    $stmt->execute([$like, $like, $like, $like, $like, $like, $like, $like, $like]);
    $results['appointments'] = $stmt->fetchAll();
} else {
    // Patient: only this account's data + public booking catalog.
    $stmt = $pdo->prepare($patientServiceSql);
    $stmt->execute([$like, $like, $like]);
    $results['services'] = $stmt->fetchAll();

    $stmt = $pdo->prepare($dentistSql);
    $stmt->execute([$like, $like]);
    $results['dentists'] = $stmt->fetchAll();

    // Own profile only — never other patients.
    $stmt = $pdo->prepare(
        "SELECT id, full_name, email FROM users
         WHERE id = ? AND (full_name LIKE ? OR email LIKE ?)
         LIMIT 1"
    );
    $stmt->execute([$user['id'], $like, $like]);
    $results['patients'] = $stmt->fetchAll();

    // Own appointments only; notes stay encrypted and are not searched.
    $stmt = $pdo->prepare("
        SELECT a.id, a.appointment_date, a.time_slot, a.status,
               s.service_name, d.full_name AS dentist_name
        FROM appointments a
        LEFT JOIN services s ON a.service_id = s.id
        LEFT JOIN dentists d ON a.dentist_id = d.id
        WHERE a.patient_id = ?
          AND (s.service_name LIKE ? OR s.description LIKE ?
               OR d.full_name LIKE ? OR d.specialization LIKE ?
               OR a.status LIKE ?
               OR CAST(a.appointment_date AS CHAR) LIKE ?
               OR a.time_slot LIKE ?)
        ORDER BY a.appointment_date DESC, a.time_slot DESC
        LIMIT 20
    ");
    $stmt->execute([$user['id'], $like, $like, $like, $like, $like, $like, $like]);
    $results['appointments'] = $stmt->fetchAll();
}

respondSuccess('Search results', $results);
} catch (Throwable $e) {
    error_log('global failed: ' . $e->getMessage());
    if (!headers_sent()) { respondError('Something went wrong. Please try again.', null, 500); }
    exit;
}
