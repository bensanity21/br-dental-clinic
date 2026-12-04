<?php
// api/auth/password-reset-confirm.php
// Complete a password reset.
//
// POST { token, new_password, confirm_password }
//
// The token is single use and expires. A successful reset also clears the
// login rate limit for that account, so a user who was locked out after
// forgetting their password can sign in immediately.

header('Content-Type: application/json');
require_once '../../config/config.php';
require_once '../../connectdb.php';
require_once '../../includes/password_reset.php';
require_once '../../includes/login_rate_limit.php';
require_once '../../includes/ip_request_limit.php';
require_once '../../includes/response.php';

requireSameOriginJsonMutation();

if (($_SERVER['REQUEST_METHOD'] ?? '') !== 'POST') {
    respondError('Method not allowed.', null, 405);
}

// Per-IP throttle: slows token brute-force without revealing account state.
const RESET_CONFIRM_MAX_PER_WINDOW = 20;
const RESET_CONFIRM_WINDOW_MINUTES = 15;
$confirmIp = (string)($_SERVER['REMOTE_ADDR'] ?? '0.0.0.0');
try {
    $confirmRate = recordIpRequest($pdo, 'reset_confirm', $confirmIp, RESET_CONFIRM_MAX_PER_WINDOW, RESET_CONFIRM_WINDOW_MINUTES);
} catch (Throwable $e) {
    error_log('Password-reset confirm rate-limit failed: ' . $e->getMessage());
    respondError('Password reset is temporarily unavailable. Please try again later.', null, 503);
}
if ($confirmRate['busy']) {
    respondError('Password reset is temporarily unavailable. Please try again later.', null, 503);
}
if ($confirmRate['limited']) {
    respondError('Too many password reset attempts from this connection. Please try again in a few minutes.', null, 429);
}

$data = json_decode(file_get_contents('php://input'), true);
if (!is_array($data)) {
    respondError('Invalid request body.', null, 400);
}
$tokenValue = $data['token'] ?? '';
$passwordValue = $data['new_password'] ?? '';
$token = is_string($tokenValue) ? trim($tokenValue) : '';
$newPassword = is_string($passwordValue) ? $passwordValue : '';
$confirm = $data['confirm_password'] ?? null;

if ($token === '') {
    respondError('This reset link is not valid.', null, 400);
}

if (strlen($newPassword) < 12) {
    respondError('Choose a password of at least 12 characters.', null, 422);
}
if (strlen($newPassword) > 72) {
    respondError('New password must not exceed 72 characters.', null, 422);
}

if (!is_string($confirm) || trim($confirm) === '') {
    respondError('Confirm your new password.', null, 422);
}

if (!hash_equals($newPassword, $confirm)) {
    respondError('The passwords do not match.', null, 422);
}

// Length is enforced above. Common words and personal names are allowed;
// only the length ceiling applies here (signup also blocks password == email,
// but this form does not know the account email until the token is resolved).
$usable = findUsableReset($pdo, $token);
if (!$usable) {
    $tokenState = passwordResetTokenState($pdo, $token);
    respondError(
        $tokenState === 'expired'
            ? 'This reset link expired after 5 minutes. Request a new one.'
            : 'This reset link is invalid or has already been used. Request a new one.',
        null,
        400
    );
}

$userId = (int)$usable['user_id'];

try {
    if (!consumePasswordReset($pdo, $token, $newPassword)) {
        $tokenState = passwordResetTokenState($pdo, $token);
        respondError(
            $tokenState === 'expired'
                ? 'This reset link expired after 5 minutes. Request a new one.'
                : 'This reset link is invalid or has already been used. Request a new one.',
            null,
            400
        );
    }

    // Clear the login lockout for this account.
    $stmt = $pdo->prepare("SELECT email, full_name, role FROM users WHERE id = ?");
    $stmt->execute([$userId]);
    $user = $stmt->fetch();
    if ($user) {
        clearLoginRateLimits($pdo, (string)$user['email']);
        $pdo->prepare("DELETE FROM login_attempts WHERE email = ?")->execute([$user['email']]);

        require_once '../../includes/activity.php';
        logActivity(
            $pdo,
            'auth.password_reset_completed',
            'users',
            $userId,
            'Password changed via reset link.',
            null,
            ['id' => $userId, 'name' => $user['full_name'], 'role' => $user['role']]
        );
    }
} catch (Throwable $e) {
    error_log('Password reset confirm failed: ' . $e->getMessage());
    respondError('Password reset is temporarily unavailable. Please try again.', null, 503);
}

respondSuccess('Your password has been changed. You can sign in now.');
