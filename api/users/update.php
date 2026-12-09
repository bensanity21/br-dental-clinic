<?php
// api/users/update.php - Update user info / deactivate (super-admin only)
// PATCH: { id, full_name?, email?, phone_number?, role?, is_active? }
require_once '../../includes/auth.php';
require_once '../../includes/response.php';
require_once '../../includes/db.php';
require_once '../../includes/activity.php';

requireLogin();
requireRole(['super-admin']);

try {
    $data = json_decode(file_get_contents('php://input'), true);
    if (!is_array($data)) {
        respondError('Invalid request body.', null, 400);
    }
    $id = $data['id'] ?? null;
    if (!$id || (!(is_int($id) || (is_string($id) && ctype_digit($id))) || (int)$id < 1)) {
        respondError('User ID required.', null, 400);
    }
    $id = (int)$id;

    // Prevent demoting/promoting to super-admin via this form.
    // The doctor login role has been removed; only patient is updatable here.
    if (isset($data['role']) && $data['role'] !== 'patient') {
        respondError('Invalid role. Only patient accounts can be changed here.', null, 400);
    }

    // Validate optional plain fields before any write.
    if (isset($data['full_name'])) {
        if (!is_string($data['full_name'])) {
            respondError('Full name must be text.', null, 422);
        }
        $fullName = trim($data['full_name']);
        $nameLength = function_exists('mb_strlen') ? mb_strlen($fullName, 'UTF-8') : strlen($fullName);
        if ($nameLength < 2 || $nameLength > 100) {
            respondError('Full name must be between 2 and 100 characters.', null, 422);
        }
        $data['full_name'] = $fullName;
    }

    if (isset($data['email'])) {
        $email = is_string($data['email']) ? trim($data['email']) : '';
        $email = filter_var($email, FILTER_VALIDATE_EMAIL);
        if (!$email) {
            respondError('Enter a valid email address.', null, 422);
        }
        $chk = $pdo->prepare('SELECT id FROM users WHERE email = ? AND id <> ?');
        $chk->execute([$email, $id]);
        if ($chk->fetch()) {
            respondError('That email address is already in use.', null, 409);
        }
        $data['email'] = $email;
    }

    // There is exactly one Super Admin (created by the seed SQL); this endpoint never touches it.
    $stmt = $pdo->prepare('SELECT role, suspended_at FROM users WHERE id = ?');
    $stmt->execute([$id]);
    $target = $stmt->fetch();
    if (!$target) { respondError('User not found.', null, 404); }
    if ($target['role'] === 'super-admin') {
        respondError('The Super Admin account cannot be modified from this page.', null, 403);
    }

    if (($data['restore_access'] ?? false) === true) {
        $pdo->beginTransaction();
        $lock = $pdo->prepare("SELECT id, role FROM users WHERE id = ? FOR UPDATE");
        $lock->execute([$id]);
        $locked = $lock->fetch();
        if (!$locked || $locked['role'] !== 'patient') {
            $pdo->rollBack();
            respondError('Patient account not found.', null, 404);
        }
        $pdo->prepare('UPDATE users SET suspended_at = NULL, suspension_reason = NULL WHERE id = ?')
            ->execute([$id]);
        logActivity($pdo, 'user.access_restored', 'users', $id,
            'Patient access was restored after clinic review.');
        $pdo->commit();
        respondSuccess('Patient access restored.');
    }

    // Build dynamic update. phone_number is handled separately below because it is
    // encrypted at rest and carries a keyed index that must stay in step.
    $fields = []; $params = [];
    $plainFields = ['full_name', 'email', 'role'];
    if (!isset($data['phone_number'])) {
        $plainFields[] = 'phone_number';
    }
    foreach ($plainFields as $f) {
        if (isset($data[$f])) { $fields[] = "$f = ?"; $params[] = $data[$f]; }
    }

    if (isset($data['phone_number'])) {
        require_once '../../includes/phone.php';
        $stored = phoneForStorage((string)$data['phone_number']);
        $fields[] = 'phone_number = ?';
        $params[]  = $stored['cipher'];
        $fields[] = 'phone_number_hash = ?';
        $params[]  = $stored['hash'];
    }

    if ($fields) {
        $params[] = $id;
        $pdo->prepare('UPDATE users SET ' . implode(', ', $fields) . ' WHERE id = ?')->execute($params);
    }

    logActivity($pdo, 'user.update', 'users', (int)$id,
        'Account #' . (int)$id . ' updated (' . implode(', ', array_map(fn($f) => str_replace(' = ?', '', $f), $fields)) . ').',
        ['changed' => array_map(fn($f) => str_replace(' = ?', '', $f), $fields)]);

    respondSuccess('User updated');
} catch (Throwable $e) {
    error_log('update failed: ' . $e->getMessage());
    if (!headers_sent()) { respondError('Something went wrong. Please try again.', null, 500); }
    exit;
}
