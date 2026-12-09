<?php
// api/records/detail.php - Read one clinical record for its patient or a super-admin.
require_once '../../includes/auth.php';
require_once '../../includes/response.php';
require_once '../../includes/db.php';
require_once '../../includes/encrypt.php';

requireLogin();
requireRole(['patient', 'super-admin', 'secretary']);
$user = currentUser();
$id = filter_input(INPUT_GET, 'id', FILTER_VALIDATE_INT, ['options' => ['min_range' => 1]]);
if (!$id) respondError('Clinical record not found.', null, 404);
$sql = "SELECT dr.id, dr.patient_id, COALESCE(NULLIF(dr.patient_name, ''), p.full_name) AS patient_name, dr.dentist_id, dr.treatment_procedure, dr.visit_type,
        dr.clinical_notes, dr.medical_history, dr.dental_history, dr.allergies, dr.current_medications,
        dr.examination_findings, dr.treatment_plan, dr.procedures_performed, dr.prescribed_medication,
        dr.follow_up_recommendations, dr.chief_complaint, dr.diagnosis, dr.teeth_treated,
        dr.tooth_surfaces, dr.materials_used, dr.anesthesia_used, dr.follow_up_date,
        dr.record_date, dr.record_time, dr.status, d.full_name AS dentist_name,
        (SELECT COUNT(*) FROM clinical_record_images i WHERE i.record_id = dr.id) AS image_count
    FROM dental_records dr LEFT JOIN dentists d ON d.id = dr.dentist_id
    LEFT JOIN users p ON p.id = dr.patient_id
    WHERE dr.id = ?";
$params = [$id];
if ($user['role'] === 'patient') { $sql .= ' AND dr.patient_id = ?'; $params[] = (int)$user['id']; }
$stmt = $pdo->prepare($sql . ' LIMIT 1');
$stmt->execute($params);
$record = $stmt->fetch();
if (!$record) respondError('Clinical record not found.', null, 404);
foreach (['clinical_notes', 'medical_history', 'dental_history', 'allergies', 'current_medications',
    'examination_findings', 'treatment_plan', 'procedures_performed', 'prescribed_medication', 'follow_up_recommendations'] as $field) {
    if (!empty($record[$field])) $record[$field] = decryptData((string)$record[$field]) ?? (string)$record[$field];
}
header('Cache-Control: no-store, no-cache, must-revalidate, max-age=0');
respondSuccess('Clinical record retrieved.', $record);
