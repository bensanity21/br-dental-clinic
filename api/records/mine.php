<?php
// api/records/mine.php - Get dental records for logged-in user
// GET only
// patient → own records; super-admin → all (paginated)
require_once '../../includes/auth.php';
require_once '../../includes/response.php';
require_once '../../includes/db.php';
require_once '../../includes/phone.php';
require_once '../../includes/encrypt.php';

requireLogin();
requireRole(['patient', 'super-admin']);
try {

$user = currentUser();

$pageRaw = $_GET['page'] ?? '1';
$limitRaw = $_GET['limit'] ?? '50';
if (!is_string($pageRaw) || !ctype_digit($pageRaw)
    || !is_string($limitRaw) || !ctype_digit($limitRaw)) {
    respondError('Page and limit must be positive integers.', null, 400);
}
$page = max(1, (int)$pageRaw);
$limit = min(200, max(1, (int)$limitRaw));

// Shared column list: notes are returned for authorized viewers and decrypted
// below. Staff tables show them; patients see their own history via this API.
$columns = "dr.id, dr.patient_id, dr.record_date, dr.record_time, dr.status,
               COALESCE(dr.patient_name, p.full_name) AS patient_name,
               COALESCE(dr.patient_contact, p.phone_number) AS patient_contact,
               dr.clinical_notes,
               dr.chief_complaint, dr.diagnosis, dr.teeth_treated, dr.tooth_surfaces,
               dr.materials_used, dr.anesthesia_used, dr.follow_up_date,
               dr.treatment_procedure";

if ($user['role'] === 'patient') {
    $count = $pdo->prepare('SELECT COUNT(*) FROM dental_records WHERE patient_id = ?');
    $count->execute([$user['id']]);
    $total = (int)$count->fetchColumn();
    $totalPages = max(1, (int)ceil($total / $limit));
    $page = min($page, $totalPages);
    $offset = ($page - 1) * $limit;

    $stmt = $pdo->prepare("
        SELECT $columns,
               d.full_name AS dentist_name
        FROM dental_records dr
        LEFT JOIN users p ON dr.patient_id = p.id
        LEFT JOIN dentists d ON dr.dentist_id = d.id
        WHERE dr.patient_id = ?
        ORDER BY dr.record_date DESC, dr.record_time DESC, dr.id DESC
        LIMIT $limit OFFSET $offset
    ");
    $stmt->execute([$user['id']]);
} else {
    $count = $pdo->query('SELECT COUNT(*) FROM dental_records');
    $total = (int)$count->fetchColumn();
    $totalPages = max(1, (int)ceil($total / $limit));
    $page = min($page, $totalPages);
    $offset = ($page - 1) * $limit;

    $stmt = $pdo->prepare("
        SELECT $columns,
               d.full_name AS dentist_name
        FROM dental_records dr
        LEFT JOIN users p ON dr.patient_id = p.id
        LEFT JOIN dentists d ON dr.dentist_id = d.id
        ORDER BY dr.record_date DESC, dr.record_time DESC, dr.id DESC
        LIMIT $limit OFFSET $offset
    ");
    $stmt->execute();
}

$records = $stmt->fetchAll();
// Decrypt contact and clinical notes only for authorized viewers.
foreach ($records as &$r) {
    if (array_key_exists('patient_contact', $r) && $r['patient_contact'] !== null) {
        $r['patient_contact'] = phoneForDisplay($r['patient_contact']);
    }
    if (array_key_exists('clinical_notes', $r) && $r['clinical_notes'] !== null && $r['clinical_notes'] !== '') {
        $decryptedNotes = decryptData((string)$r['clinical_notes']);
        // Tolerate legacy plaintext rows that predate encryption.
        $r['clinical_notes'] = $decryptedNotes !== null ? $decryptedNotes : (string)$r['clinical_notes'];
    }
}
unset($r);

respondSuccess('Dental records retrieved', $records, 200, [
    'pagination' => [
        'page' => $page,
        'limit' => $limit,
        'total' => $total,
        'total_pages' => $totalPages,
    ],
]);
} catch (Throwable $e) {
    error_log('mine failed: ' . $e->getMessage());
    if (!headers_sent()) { respondError('Something went wrong. Please try again.', null, 500); }
    exit;
}
