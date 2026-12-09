<?php
// Restricted pre-authentication TOTP enrollment and challenge endpoint.
require_once '../../includes/auth.php';
require_once '../../includes/response.php';
require_once '../../includes/db.php';
require_once '../../includes/encrypt.php';
require_once '../../includes/totp.php';
require_once '../../includes/mfa_recovery.php';
require_once '../../includes/login_rate_limit.php';
require_once '../../includes/admin_ip.php';
require_once '../../includes/activity.php';

header('Cache-Control: no-store, no-cache, must-revalidate, max-age=0');

if (($_SERVER['REQUEST_METHOD'] ?? '') !== 'POST') {
    header('Allow: POST');
    respondError('Method not allowed.', null, 405);
}

$pendingUserId = (int)($_SESSION['mfa_pending_user_id'] ?? 0);
$pendingKind = (string)($_SESSION['mfa_pending_kind'] ?? '');
$expiresAt = (int)($_SESSION['mfa_pending_expires'] ?? 0);
if ($pendingUserId < 1 || !in_array($pendingKind, ['login', 'enroll'], true) || $expiresAt < time()) {
    foreach (['mfa_pending_user_id', 'mfa_pending_kind', 'mfa_pending_expires', 'mfa_pending_ip', 'mfa_pending_csrf', 'mfa_enrollment_secret_enc'] as $key) {
        unset($_SESSION[$key]);
    }
    respondError('The sign-in step expired. Please sign in again.', null, 401);
}

$expectedCsrf = (string)($_SESSION['mfa_pending_csrf'] ?? '');
$providedCsrf = (string)($_SERVER['HTTP_X_CSRF_TOKEN'] ?? '');
if ($expectedCsrf === '' || $providedCsrf === '' || !hash_equals($expectedCsrf, $providedCsrf)) {
    respondError('Security token is missing or expired. Restart sign-in and try again.', null, 403);
}

$data = json_decode(file_get_contents('php://input'), true);
if (!is_array($data)) respondError('Invalid request body.', null, 400);
$action = (string)($data['action'] ?? 'verify');
$remoteIp = (string)($_SERVER['REMOTE_ADDR'] ?? '0.0.0.0');

$pendingAccount = $pdo->prepare('SELECT role FROM users WHERE id = ? LIMIT 1');
$pendingAccount->execute([$pendingUserId]);
$pendingRole = $pendingAccount->fetchColumn();
if (!in_array($pendingRole, ['super-admin', 'secretary'], true)) {
    respondError('Sign-in could not be completed. Please start again.', null, 401);
}
if ($pendingRole === 'super-admin' && ipAllowlistAppliesTo('super-admin') && checkAdminIpAccess($pdo)['allowed'] !== true) {
    respondError('This account can only be used from an approved network.', null, 403);
}

if ($action === 'begin-enrollment') {
    if ($pendingKind !== 'enroll') respondError('This sign-in is not awaiting enrollment.', null, 409);

    // Restart the challenge clock when the setup key is actually shown, so the
    // user gets a full window to install an authenticator and enter a code.
    $_SESSION['mfa_pending_expires'] = time() + 900;
    $_SESSION['last_activity'] = time();

    $stmt = $pdo->prepare("SELECT id, email, role, mfa_enabled_at FROM users WHERE id = ? LIMIT 1");
    $stmt->execute([$pendingUserId]);
    $user = $stmt->fetch();
    if (!$user || !in_array($user['role'], ['super-admin', 'secretary'], true) || !empty($user['mfa_enabled_at'])) {
        respondError('Staff MFA setup is no longer available. Sign in again.', null, 409);
    }

    $secret = null;
    if (!empty($_SESSION['mfa_enrollment_secret_enc'])) {
        $secret = decryptData((string)$_SESSION['mfa_enrollment_secret_enc']);
    }
    if (!is_string($secret) || $secret === '') {
        $secret = generateTotpSecret();
        $_SESSION['mfa_enrollment_secret_enc'] = encryptData($secret);
    }

    respondSuccess('Add this account to an authenticator app, then enter its current code.', [
        'secret' => $secret,
        'otpauth_uri' => totpProvisioningUri($secret, (string)$user['email']),
        'issuer' => 'BR Dental Clinic',
        'account' => (string)$user['email'],
        'period_seconds' => 30,
        'digits' => 6,
    ]);
}

if ($action !== 'verify') respondError('Unsupported MFA action.', null, 400);

$rawCode = trim((string)($data['code'] ?? ''));
$normalizedRecoveryCode = strtoupper(preg_replace('/[\s-]/', '', $rawCode) ?? '');
$ip = $remoteIp;
$matchedRecoveryId = null;
$matchedStep = null;
$user = null;
$recoveryCodes = [];

try {
    $pdo->beginTransaction();
    $identity = $pdo->prepare("SELECT id, full_name, email, role FROM users WHERE id = ?");
    $identity->execute([$pendingUserId]);
    $identityRow = $identity->fetch();
    if (!$identityRow || !in_array($identityRow['role'], ['super-admin', 'secretary'], true)) {
        $pdo->rollBack();
        respondError('Sign-in could not be completed. Please start again.', null, 401);
    }

    $rateLimit = lockLoginRateLimits($pdo, (string)$identityRow['email'], $ip);
    if (!$rateLimit['allowed']) {
        $pdo->commit();
        respondError('Too many verification attempts. Please try again later.', null, 429);
    }

    $stmt = $pdo->prepare('SELECT id, full_name, email, role, mfa_totp_secret, mfa_enabled_at, mfa_last_used_step
        FROM users WHERE id = ? FOR UPDATE');
    $stmt->execute([$pendingUserId]);
    $user = $stmt->fetch();
    if (!$user || !in_array($user['role'], ['super-admin', 'secretary'], true)) {
        $pdo->rollBack();
        respondError('Sign-in could not be completed. Please start again.', null, 401);
    }

    $valid = false;
    if ($pendingKind === 'enroll') {
        if (!empty($user['mfa_enabled_at'])) {
            $pdo->rollBack();
            respondError('MFA is already enabled. Sign in again.', null, 409);
        }
        $secret = !empty($_SESSION['mfa_enrollment_secret_enc'])
            ? decryptData((string)$_SESSION['mfa_enrollment_secret_enc'])
            : null;
        if (is_string($secret) && $secret !== '') {
            $matchedStep = verifyTotp($secret, $rawCode);
            $valid = $matchedStep !== null;
        }
        if ($valid) {
            $enable = $pdo->prepare('UPDATE users SET mfa_totp_secret = ?, mfa_enabled_at = NOW(), mfa_last_used_step = ? WHERE id = ? AND mfa_enabled_at IS NULL');
            $enable->execute([encryptData($secret), $matchedStep, $pendingUserId]);
            if ($enable->rowCount() !== 1) throw new RuntimeException('Staff MFA could not be enabled.');

            $recoveryCodes = regenerateMfaRecoveryCodes($pdo, $pendingUserId);
        }
    } else {
        if (empty($user['mfa_enabled_at']) || empty($user['mfa_totp_secret'])) {
            $pdo->rollBack();
            respondError('Staff MFA setup is incomplete. Sign in again.', null, 409);
        }
        $secret = decryptData((string)$user['mfa_totp_secret']);
        if (is_string($secret) && $secret !== '') {
            $matchedStep = verifyTotp($secret, $rawCode);
            if ($matchedStep !== null && ($user['mfa_last_used_step'] === null || $matchedStep > (int)$user['mfa_last_used_step'])) {
                $valid = true;
                $pdo->prepare('UPDATE users SET mfa_last_used_step = ? WHERE id = ?')
                    ->execute([$matchedStep, $pendingUserId]);
            }
        }

        if (!$valid && preg_match('/^[A-F0-9]{16}$/', $normalizedRecoveryCode)) {
            $codes = $pdo->prepare('SELECT id, code_hash FROM mfa_recovery_codes WHERE user_id = ? AND used_at IS NULL FOR UPDATE');
            $codes->execute([$pendingUserId]);
            foreach ($codes->fetchAll() as $candidate) {
                if (password_verify($normalizedRecoveryCode, $candidate['code_hash'])) {
                    $matchedRecoveryId = (int)$candidate['id'];
                    $valid = true;
                    break;
                }
            }
            if ($matchedRecoveryId !== null) {
                $consume = $pdo->prepare('UPDATE mfa_recovery_codes SET used_at = NOW() WHERE id = ? AND user_id = ? AND used_at IS NULL');
                $consume->execute([$matchedRecoveryId, $pendingUserId]);
                if ($consume->rowCount() !== 1) $valid = false;
            }
        }
    }

    if (!$valid) {
        recordLoginRateLimitFailure($pdo, $rateLimit['keys']);
        $pdo->commit();
        logActivity($pdo, 'auth.mfa_failed', 'users', $pendingUserId, 'Staff second-factor verification failed.', null,
            ['id' => $pendingUserId, 'name' => 'Staff member', 'role' => $identityRow['role']]);
        respondError('That code could not be verified. Check it and try again.', null, 422);
    }

    clearLoginRateLimits($pdo, (string)$user['email']);
    $remainingRecovery = countMfaRecoveryCodes($pdo, $pendingUserId);
    $pdo->commit();
} catch (Throwable $e) {
    if ($pdo->inTransaction()) $pdo->rollBack();
    error_log('Staff MFA verification failed: ' . $e->getMessage());
    respondError('Sign-in is temporarily unavailable. Please try again.', null, 503);
}

$csrfToken = brCompleteLoginSession($pdo, $user);
logActivity(
    $pdo,
    $pendingKind === 'enroll' ? 'auth.mfa_enabled' : 'auth.login',
    'users',
    $pendingUserId,
    $pendingKind === 'enroll' ? 'Staff MFA enabled.' : 'Staff member signed in with MFA.',
    null,
    ['id' => $pendingUserId, 'name' => (string)$user['full_name'], 'role' => (string)$user['role']]
);

$usedRecovery = $pendingKind === 'login' && $matchedRecoveryId !== null;
$payload = [
    'id' => (int)$user['id'],
    'name' => (string)$user['full_name'],
    'email' => (string)$user['email'],
    'role' => (string)$user['role'],
    'csrf_token' => $csrfToken,
    'recovery_codes' => $recoveryCodes,
    'recovery_remaining' => $remainingRecovery,
    'recovery_low' => mfaRecoveryCodesAreLow($remainingRecovery),
    'recovery_used_this_sign_in' => $usedRecovery,
];

respondSuccess(
    $pendingKind === 'enroll'
        ? 'MFA is enabled. Save the recovery codes now.'
        : ($usedRecovery
            ? 'Login successful with a recovery code. Save new codes from Settings before you run out.'
            : 'Login successful.'),
    $payload
);
