<?php
// api/auth/password.php - Change password (with current password verification)
// POST: { current_password, new_password, confirm_password }
require_once '../../includes/auth.php';
require_once '../../includes/response.php';
require_once '../../includes/db.php';
require_once '../../includes/login_rate_limit.php';

requireLogin();
try {
$user = currentUser();

$data = json_decode(file_get_contents('php://input'), true);
$currentPassword = is_array($data) ? ($data['current_password'] ?? '') : '';
$newPassword = is_array($data) ? ($data['new_password'] ?? '') : '';
$confirmPassword = is_array($data) ? ($data['confirm_password'] ?? null) : null;

// Minimum length matches every other password path (see docs/PASSWORD-POLICY.md).
// bcrypt ignores bytes past 72, so that remains the upper bound.
if (!is_string($currentPassword) || $currentPassword === '' || !is_string($newPassword) || strlen($newPassword) < 12) {
    respondError('Enter your current password and a new password of at least 12 characters.', null, 400);
}
if (strlen($newPassword) > 72) {
    respondError('New password must not exceed 72 characters.', null, 400);
}
// Confirmation is required for every role so a typo cannot lock staff out either.
if (!is_string($confirmPassword) || !hash_equals($newPassword, $confirmPassword)) {
    respondError('The new password confirmation does not match.', null, 422);
}
if (hash_equals($currentPassword, $newPassword)) {
    respondError('Choose a new password different from your current password.', null, 422);
}

// Reuse the login lockout counters so a hijacked session cannot brute-force
// the current password without bound. Failures clear only on a successful change.
// lockLoginRateLimits() requires an open transaction (same contract as login).
$ip = $_SERVER['REMOTE_ADDR'] ?? '0.0.0.0';
try {
    $pdo->beginTransaction();
    $rateLimit = lockLoginRateLimits($pdo, (string)$user['email'], $ip);
    if (!$rateLimit['allowed']) {
        $pdo->commit();
        $minutesLeft = (int)$rateLimit['retry_after'];
        respondError("Too many failed password attempts. Please try again in {$minutesLeft} minute(s).", null, 429);
    }

    // Verify current password
    $stmt = $pdo->prepare('SELECT id, email, password_hash FROM users WHERE id = ?');
    $stmt->execute([$user['id']]);
    $row = $stmt->fetch();
    if (!$row || !password_verify($currentPassword, $row['password_hash'])) {
        recordLoginRateLimitFailure($pdo, $rateLimit['keys']);
        $pdo->commit();
        respondError('Current password is incorrect.', null, 401);
    }

    // Hash and save new password. Bump password_changed_at so every other
    // session for this account is rejected on its next request (see requireLogin).
    $hash = password_hash($newPassword, PASSWORD_DEFAULT);
    $pdo->prepare('UPDATE users SET password_hash = ?, password_changed_at = NOW() WHERE id = ?')
        ->execute([$hash, $user['id']]);
    clearLoginRateLimits($pdo, (string)$row['email']);
    $pdo->commit();
} catch (Throwable $e) {
    if ($pdo->inTransaction()) $pdo->rollBack();
    throw $e;
}

// Align this session's epoch with the DB clock so the session performing the
// change keeps working, while every older session is revoked on its next request.
// brPasswordEpoch() reads UNIX_TIMESTAMP() from MySQL, the same clock that wrote
// the column - parsing it with PHP strtotime() would mix two timezones.
$_SESSION['password_epoch'] = brPasswordEpoch($pdo, (int)$user['id']);

respondSuccess('Password changed successfully');
} catch (Throwable $e) {
    error_log('password failed: ' . $e->getMessage());
    if (!headers_sent()) { respondError('Something went wrong. Please try again.', null, 500); }
    exit;
}
