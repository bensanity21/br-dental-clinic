<?php
// api/archives/restore.php - Restore an archived record (super-admin only)
// POST: { id, table: 'users'|'services'|'appointments'|... }
require_once '../../includes/auth.php';
require_once '../../includes/response.php';
require_once '../../includes/db.php';
require_once '../../includes/activity.php';

requireLogin();
requireRole(['super-admin']);

$data = json_decode(file_get_contents('php://input'), true);
$archiveId = $data['id'] ?? null;

if (!$archiveId) { respondError('Archive ID required.', null, 400); }

$stmt = $pdo->prepare('SELECT record_data, original_table, record_id FROM archives WHERE id = ?');
$stmt->execute([$archiveId]);
$archived = $stmt->fetch();
if (!$archived) { respondError('Archived record not found.', null, 404); }
$table = $archived['original_table'];
$allowedTables = ['users', 'services', 'appointments', 'dental_records', 'dentists'];
if (!in_array($table, $allowedTables, true)) { respondError('Unsupported archived record type.', null, 400); }

// A patient archived in place still has its account row: restoring just
// reactivates it, so nothing is re-inserted and the patient keeps their ID.
if ($table === 'users') {
    $live = $pdo->prepare('SELECT archived_at FROM users WHERE id = ? LIMIT 1');
    $live->execute([(int)$archived['record_id']]);
    $liveRow = $live->fetch();
    if ($liveRow && !empty($liveRow['archived_at'])) {
        $pdo->beginTransaction();
        try {
            $pdo->prepare('UPDATE users SET archived_at = NULL, archived_by = NULL WHERE id = ?')->execute([(int)$archived['record_id']]);
            $pdo->prepare('DELETE FROM archives WHERE id = ?')->execute([$archiveId]);
            $pdo->commit();
        } catch (Throwable $e) {
            $pdo->rollBack();
            respondError('Failed to restore record.', null, 500);
        }
        logActivity($pdo, 'archive.restore', 'archives', (int)$archiveId,
            "Patient account #{$archived['record_id']} restored from archive.");
        respondSuccess('Patient restored. They can sign in again.');
    }
}

// Recently archived services retain their row so historical appointments keep
// valid service references. Restore that row in place instead of inserting a
// duplicate service ID.
if ($table === 'services') {
    $live = $pdo->prepare('SELECT id FROM services WHERE id = ? LIMIT 1');
    $live->execute([(int)$archived['record_id']]);
    if ($live->fetchColumn()) {
        $serviceData = json_decode($archived['record_data'], true);
        if (!is_array($serviceData) || !$serviceData) respondError('Archived service data is invalid.', null, 400);
        $allowed = ['service_name', 'description', 'price', 'duration_minutes', 'image_name', 'is_active'];
        $fields = [];
        $values = [];
        $columnCheck = $pdo->prepare('SELECT COLUMN_NAME FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND COLUMN_NAME = ?');
        foreach ($allowed as $column) {
            if (!array_key_exists($column, $serviceData)) continue;
            $columnCheck->execute(['services', $column]);
            if ($columnCheck->fetchColumn()) { $fields[] = "`$column` = ?"; $values[] = $serviceData[$column]; }
        }
        if (!$fields) respondError('Archived service data is invalid.', null, 400);
        $pdo->beginTransaction();
        try {
            $values[] = (int)$archived['record_id'];
            $pdo->prepare('UPDATE services SET ' . implode(', ', $fields) . ' WHERE id = ?')->execute($values);
            $pdo->prepare('DELETE FROM archives WHERE id = ?')->execute([$archiveId]);
            $pdo->commit();
        } catch (Throwable $e) {
            if ($pdo->inTransaction()) $pdo->rollBack();
            error_log('Service archive restore failed: ' . $e->getMessage());
            respondError('Failed to restore record.', null, 500);
        }
        logActivity($pdo, 'archive.restore', 'archives', (int)$archiveId,
            "Service #{$archived['record_id']} restored from archive.");
        respondSuccess('Service restored from archive');
    }
}

$dataRow = json_decode($archived['record_data'], true);
if (!is_array($dataRow) || !$dataRow) { respondError('Archived record data is invalid.', null, 400); }
unset($dataRow['id']); // let MySQL re-assign

// Column names come from JSON stored in the archives table. That JSON is
// written by this application from a real SELECT *, so the keys are genuine
// column names - but they are still SQL identifiers read from a table, so
// check every one against the live schema before it reaches the query string.
// This closes the only place where untrusted data could become SQL syntax.
$columnCheck = $pdo->prepare(
    "SELECT COLUMN_NAME FROM information_schema.COLUMNS
     WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND COLUMN_NAME = ?"
);
foreach (array_keys($dataRow) as $column) {
    $columnCheck->execute([$table, $column]);
    if (!$columnCheck->fetchColumn()) {
        respondError('Archived record data refers to a column that no longer exists.', null, 409);
    }
}
unset($columnCheck);

// Rebuild insert dynamically from the verified column names.
$columns = implode(', ', array_map(static fn($c) => "`$c`", array_keys($dataRow)));
$placeholders = implode(', ', array_fill(0, count($dataRow), '?'));
$values = array_values($dataRow);

$pdo->beginTransaction();
try {
    $pdo->prepare("INSERT INTO $table ($columns) VALUES ($placeholders)")->execute($values);
    $pdo->prepare('DELETE FROM archives WHERE id = ?')->execute([$archiveId]);
    $pdo->commit();
} catch (Exception $e) {
    $pdo->rollBack();
    respondError('Failed to restore record.', null, 500);
}

logActivity($pdo, 'archive.restore', 'archives', (int)$archiveId,
    "Archived record #$archiveId restored.");

respondSuccess('Record restored from archive');
