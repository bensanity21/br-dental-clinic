<?php
// api/users/delete.php - Soft delete a user (move to archives) — super-admin only
// DELETE: { id, table: 'users' }
require_once '../../includes/auth.php';
require_once '../../includes/response.php';
require_once '../../includes/db.php';
require_once '../../includes/activity.php';

requireLogin();
requireRole(['super-admin']);

$data = json_decode(file_get_contents('php://input'), true);
$id = $data['id'] ?? null;
$table = $data['table'] ?? 'users';
$allowedTables = ['users', 'services', 'appointments', 'dental_records', 'dentists'];

if (!$id) { respondError('Record ID required.', null, 400); }
if (!in_array($table, $allowedTables, true)) { respondError('Unsupported record type.', null, 400); }

// Prevent deleting the super-admin account itself
$self = $_SESSION['user_id'] ?? null;
if ($table === 'users' && (int)$id === (int)$self) {
    respondError('You cannot archive your own account.', null, 400);
}

// Never archive any super-admin row (self or another), so the privileged
// role cannot be removed through this endpoint.
if ($table === 'users') {
    $roleStmt = $pdo->prepare("SELECT role FROM users WHERE id = ? LIMIT 1");
    $roleStmt->execute([(int)$id]);
    $targetRole = $roleStmt->fetchColumn();
    if ($targetRole === 'super-admin') {
        respondError('Super-admin accounts cannot be archived.', null, 403);
    }
}

// Patients are archived in place: the account row and every linked record stay
// in the database, the account is marked archived (so it cannot sign in and
// open sessions end), and an Archive entry lets an admin restore it later.
if ($table === 'users' && ($targetRole ?? null) === 'patient') {
    try {
        $pdo->beginTransaction();
        $stmt = $pdo->prepare('SELECT * FROM users WHERE id = ? FOR UPDATE');
        $stmt->execute([(int)$id]);
        $record = $stmt->fetch();
        if (!$record) {
            $pdo->rollBack();
            respondError('Record not found.', null, 404);
        }
        if (!empty($record['archived_at'])) {
            $pdo->rollBack();
            respondError('This patient is already archived.', null, 409);
        }
        $pdo->prepare('UPDATE users SET archived_at = NOW(), archived_by = ? WHERE id = ?')->execute([$self, (int)$id]);
        $pdo->prepare('INSERT INTO archives (original_table, record_id, record_data, deleted_by) VALUES (?, ?, ?, ?)')
            ->execute(['users', (int)$id, json_encode($record), $self]);
        $pdo->commit();
    } catch (Throwable $e) {
        if ($pdo->inTransaction()) $pdo->rollBack();
        respondError('Could not archive this patient.', null, 500);
    }
    logActivity($pdo, 'record.archive', 'users', (int)$id,
        "Patient account #$id archived (deactivated; data kept).",
        ['table' => 'users', 'soft' => true]);
    respondSuccess('Patient archived. They can no longer sign in, and all their records are kept.');
}

try {
    $pdo->beginTransaction();
    $stmt = $pdo->prepare("SELECT * FROM `$table` WHERE id = ? FOR UPDATE");
    $stmt->execute([$id]);
    $record = $stmt->fetch();
    if (!$record) {
        $pdo->rollBack();
        respondError('Record not found.', null, 404);
    }

    $stmt = $pdo->prepare('INSERT INTO archives (original_table, record_id, record_data, deleted_by) VALUES (?, ?, ?, ?)');
    $stmt->execute([$table, $id, json_encode($record), $self]);
    $pdo->prepare("DELETE FROM `$table` WHERE id = ?")->execute([$id]);
    $pdo->commit();
} catch (Throwable $e) {
    if ($pdo->inTransaction()) $pdo->rollBack();
    respondError('Could not archive this record.', null, 500);
}

logActivity($pdo, 'record.archive', $table, (int)$id,
    ucfirst(str_replace('_', ' ', $table)) . " record #$id archived.",
    ['table' => $table]);

respondSuccess("$table record archived (soft deleted)");
