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

// An admin can never delete (deactivate) their own account.
$self = $_SESSION['user_id'] ?? null;
if ($table === 'users' && (int)$id === (int)$self) {
    respondError('You cannot delete your own account.', null, 400);
}

if ($table === 'users') {
    $roleStmt = $pdo->prepare("SELECT role FROM users WHERE id = ? LIMIT 1");
    $roleStmt->execute([(int)$id]);
    $targetRole = $roleStmt->fetchColumn();
}

// Accounts are deactivated in place: the account row and every linked record
// stay in the database, the account is marked archived (so it is hidden, cannot
// sign in and open sessions end), and an Archive entry lets an admin restore it.
if ($table === 'users' && in_array($targetRole ?? null, ['patient', 'secretary', 'super-admin'], true)) {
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
            respondError('This account is already deactivated.', null, 409);
        }
        // Keep at least one active admin. Locking every active admin row makes
        // two simultaneous deletes unable to remove the last two admins.
        if ($record['role'] === 'super-admin') {
            $admins = $pdo->query("SELECT id FROM users WHERE role = 'super-admin' AND archived_at IS NULL FOR UPDATE")->fetchAll(PDO::FETCH_COLUMN);
            if (count($admins) <= 1) {
                $pdo->rollBack();
                respondError('This is the last remaining admin account, so it cannot be deleted.', null, 409);
            }
        }
        $pdo->prepare('UPDATE users SET archived_at = NOW(), archived_by = ? WHERE id = ?')->execute([$self, (int)$id]);
        $pdo->prepare('INSERT INTO archives (original_table, record_id, record_data, deleted_by) VALUES (?, ?, ?, ?)')
            ->execute(['users', (int)$id, json_encode($record), $self]);
        $pdo->commit();
    } catch (Throwable $e) {
        if ($pdo->inTransaction()) $pdo->rollBack();
        respondError('Could not deactivate this account.', null, 500);
    }
    $isPatient = ($record['role'] ?? '') === 'patient';
    logActivity($pdo, 'record.archive', 'users', (int)$id,
        ($isPatient ? 'Patient' : 'Staff') . " account #$id archived (deactivated; data kept).",
        ['table' => 'users', 'soft' => true, 'role' => $record['role'] ?? null]);
    respondSuccess($isPatient
        ? 'Patient archived. They can no longer sign in, and all their records are kept.'
        : 'Account deleted (deactivated). It can no longer sign in and can be restored from Archived Records.');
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
