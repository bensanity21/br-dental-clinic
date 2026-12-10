<?php
// api/users/update.php - Update user info / deactivate (super-admin only)
// PATCH: { id, full_name?, email?, phone_number?, emergency_contact?,
//          emergency_contact_phone?, date_of_birth? (MM/DD/YYYY), restore_access? }
// Only the fields sent are validated and saved, so old data in untouched
// fields never blocks an edit. Field rules: includes/account_validation.php.
require_once '../../includes/auth.php';
require_once '../../includes/response.php';
require_once '../../includes/db.php';
require_once '../../includes/activity.php';
require_once '../../includes/account_validation.php';
require_once '../../includes/encrypt.php';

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

    // Validate only the fields being changed, before any write.
    $fieldErrors = [];
    $textField = static function (string $key) use ($data): ?string {
        if (!array_key_exists($key, $data)) return null;
        return is_string($data[$key]) ? trim($data[$key]) : '';
    };
    $changes = [];
    if (($v = $textField('full_name')) !== null) {
        if ($e = accountNameError($v, 'Full name', 100)) $fieldErrors['full_name'] = $e; else $changes['full_name'] = $v;
    }
    if (($v = $textField('email')) !== null) {
        if ($e = accountEmailError($v)) {
            $fieldErrors['email'] = $e;
        } else {
            $chk = $pdo->prepare('SELECT id FROM users WHERE email = ? AND id <> ?');
            $chk->execute([$v, $id]);
            if ($chk->fetch()) $fieldErrors['email'] = 'That email address is already in use.';
            else {
                $pending = $pdo->prepare('SELECT id FROM pending_patient_signups WHERE email = ? LIMIT 1');
                $pending->execute([$v]);
                if ($pending->fetch()) $fieldErrors['email'] = 'That email address is already in use.';
                else $changes['email'] = $v;
            }
        }
    }
    if (($v = $textField('phone_number')) !== null) {
        if ($e = accountPhoneError($v, 'Phone number')) $fieldErrors['phone_number'] = $e; else $changes['phone_number'] = $v;
    }
    if (($v = $textField('emergency_contact')) !== null) {
        if ($e = accountNameError($v, 'Emergency contact person', 150)) $fieldErrors['emergency_contact'] = $e; else $changes['emergency_contact'] = $v;
    }
    if (($v = $textField('emergency_contact_phone')) !== null) {
        if ($e = accountPhoneError($v, 'Emergency contact number')) $fieldErrors['emergency_contact_phone'] = $e; else $changes['emergency_contact_phone'] = $v;
    }
    if (($v = $textField('date_of_birth')) !== null) {
        $dobIso = null;
        if ($e = accountDobError($v, $dobIso)) $fieldErrors['date_of_birth'] = $e; else $changes['date_of_birth'] = $dobIso;
    }
    if ($fieldErrors) {
        respondError(reset($fieldErrors), ['fields' => $fieldErrors], 422);
    }

    $stmt = $pdo->prepare('SELECT role, suspended_at, archived_at FROM users WHERE id = ?');
    $stmt->execute([$id]);
    $target = $stmt->fetch();
    if (!$target) { respondError('User not found.', null, 404); }
    if (!empty($target['archived_at'])) { respondError('This account is deactivated. Restore it from Archived Records first.', null, 409); }
    // Admin accounts can have their name, email and phone edited, but their
    // role can never be changed here.
    if ($target['role'] !== 'patient' && isset($data['role'])) {
        respondError('The role of an admin account cannot be changed from this page.', null, 403);
    }
    $patientOnly = array_intersect(array_keys($changes), ['emergency_contact', 'emergency_contact_phone', 'date_of_birth']);
    if ($patientOnly && $target['role'] !== 'patient') {
        respondError('Emergency contact and date of birth apply to patient accounts only.', null, 422);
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

    // Build the update from the validated changes. Phone numbers keep their
    // encrypted value and keyed index in step; private patient details are
    // encrypted exactly as Sign Up stores them.
    $fields = []; $params = [];
    if (isset($data['role'])) { $fields[] = 'role = ?'; $params[] = 'patient'; }
    foreach (['full_name', 'email'] as $f) {
        if (isset($changes[$f])) { $fields[] = "$f = ?"; $params[] = $changes[$f]; }
    }
    if (isset($changes['phone_number'])) {
        require_once '../../includes/phone.php';
        $stored = phoneForStorage($changes['phone_number']);
        $fields[] = 'phone_number = ?';
        $params[]  = $stored['cipher'];
        $fields[] = 'phone_number_hash = ?';
        $params[]  = $stored['hash'];
    }
    foreach (['emergency_contact', 'emergency_contact_phone', 'date_of_birth'] as $f) {
        if (isset($changes[$f])) { $fields[] = "$f = ?"; $params[] = encryptData($changes[$f]); }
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
