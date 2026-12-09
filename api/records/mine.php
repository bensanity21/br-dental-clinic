<?php
// api/records/mine.php - Get dental records for logged-in user
// GET only
// patient → own records; super-admin/secretary → all (paginated)
require_once '../../includes/auth.php';
require_once '../../includes/response.php';
require_once '../../includes/db.php';
require_once '../../includes/phone.php';
require_once '../../includes/encrypt.php';

requireLogin();
requireRole(['patient', 'super-admin', 'secretary']);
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
               dr.medical_history, dr.dental_history, dr.allergies, dr.current_medications,
               dr.examination_findings, dr.treatment_plan, dr.procedures_performed,
               dr.prescribed_medication, dr.follow_up_recommendations,
               dr.chief_complaint, dr.diagnosis, dr.teeth_treated, dr.tooth_surfaces,
               dr.materials_used, dr.anesthesia_used, dr.follow_up_date,
               dr.treatment_procedure, dr.visit_type,
               (SELECT COUNT(*) FROM clinical_record_images cri WHERE cri.record_id = dr.id) AS image_count";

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
$encryptedClinicalFields = ['clinical_notes', 'medical_history', 'dental_history', 'allergies',
    'current_medications', 'examination_findings', 'treatment_plan', 'procedures_performed',
    'prescribed_medication', 'follow_up_recommendations'];
// Decrypt clinical details only after the patient ownership or super-admin check above.
foreach ($records as &$r) {
    if (array_key_exists('patient_contact', $r) && $r['patient_contact'] !== null) {
        $r['patient_contact'] = phoneForDisplay($r['patient_contact']);
    }
    foreach ($encryptedClinicalFields as $field) {
        if (!array_key_exists($field, $r) || $r[$field] === null || $r[$field] === '') continue;
        $decrypted = decryptData((string)$r[$field]);
        // Preserve legacy plaintext clinical notes and null newly added fields.
        if ($decrypted !== null) $r[$field] = $decrypted;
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
