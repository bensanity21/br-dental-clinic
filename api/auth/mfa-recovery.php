<?php
// api/auth/mfa-recovery.php - Staff MFA recovery + authenticator setup key.
//
// GET  -> { remaining, mfa_enabled }
// POST { totp_code, action? }
//   action=recover (default) -> rotate recovery codes; returns a fresh list
//   action=show_setup_key    -> reveal TOTP secret/URI for moving to a new phone
//
// Both actions require a valid current authenticator code (and rate limiting).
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

requireLogin();
requireRole(['super-admin', 'secretary']);
$user = currentUser();

if (ipAllowlistAppliesTo('super-admin') && checkAdminIpAccess($pdo)['allowed'] !== true) {
    respondError('This account can only be used from an approved network.', null, 403);
}

$method = $_SERVER['REQUEST_METHOD'] ?? 'GET';

if ($method === 'GET') {
    $remaining = countMfaRecoveryCodes($pdo, (int)$user['id']);
    $enabled = false;
    $stmt = $pdo->prepare('SELECT mfa_enabled_at FROM users WHERE id = ? LIMIT 1');
    $stmt->execute([(int)$user['id']]);
    $row = $stmt->fetch();
    $enabled = $row && !empty($row['mfa_enabled_at']);
    respondSuccess('MFA recovery status', [
        'mfa_enabled' => $enabled,
        'remaining' => $remaining,
        'total_codes' => MFA_RECOVERY_CODE_COUNT,
        'low' => $enabled && mfaRecoveryCodesAreLow($remaining),
    ]);
}

if ($method !== 'POST') {
    header('Allow: GET, POST');
    respondError('Method not allowed.', null, 405);
}

$data = json_decode(file_get_contents('php://input'), true) ?: [];
$rawCode = trim((string)($data['totp_code'] ?? $data['code'] ?? ''));
$action = (string)($data['action'] ?? 'recover');
if (!in_array($action, ['recover', 'show_setup_key'], true)) {
    respondError('Unsupported action.', null, 400);
}

$ip = $_SERVER['REMOTE_ADDR'] ?? '0.0.0.0';
$revealedSecret = null;
$newCodes = [];

try {
    $pdo->beginTransaction();

    $rateLimit = lockLoginRateLimits($pdo, (string)$user['email'], $ip);
    if (!$rateLimit['allowed']) {
        $pdo->commit();
        $minutesLeft = (int)$rateLimit['retry_after'];
        respondError("Too many attempts. Please try again in {$minutesLeft} minute(s).", null, 429);
    }

    $stmt = $pdo->prepare('SELECT id, email, full_name, mfa_totp_secret, mfa_enabled_at, mfa_last_used_step
        FROM users WHERE id = ? FOR UPDATE');
    $stmt->execute([(int)$user['id']]);
    $account = $stmt->fetch();
    if (!$account || empty($account['mfa_enabled_at']) || empty($account['mfa_totp_secret'])) {
        $pdo->rollBack();
        respondError('MFA is not enabled for this account.', null, 409);
    }

    $secret = decryptData((string)$account['mfa_totp_secret']);
    if (!is_string($secret) || $secret === '') {
        $pdo->rollBack();
        respondError('MFA secret could not be read. Contact support or use the CLI reset tool.', null, 500);
    }

    $matchedStep = verifyTotp($secret, $rawCode);
    $valid = $matchedStep !== null
        && ($account['mfa_last_used_step'] === null || $matchedStep > (int)$account['mfa_last_used_step']);
    if (!$valid) {
        recordLoginRateLimitFailure($pdo, $rateLimit['keys']);
        $pdo->commit();
        respondError('That authenticator code could not be verified. Check it and try again.', null, 422);
    }

    $pdo->prepare('UPDATE users SET mfa_last_used_step = ? WHERE id = ?')
        ->execute([$matchedStep, (int)$user['id']]);

    if ($action === 'show_setup_key') {
        // Reveal the existing TOTP secret so the admin can add it on a new phone.
        // No recovery codes are rotated; last_used_step is updated to prevent replay.
        clearLoginRateLimits($pdo, (string)$user['email']);
        $pdo->commit();
        $revealedSecret = $secret;
    } else {
        $newCodes = regenerateMfaRecoveryCodes($pdo, (int)$user['id']);
        clearLoginRateLimits($pdo, (string)$user['email']);
        $pdo->commit();
    }
} catch (Throwable $e) {
    if ($pdo->inTransaction()) $pdo->rollBack();
    error_log('MFA recovery request failed: ' . $e->getMessage());
    respondError('Could not complete the request. Please try again.', null, 500);
}

if ($action === 'show_setup_key') {
    logActivity($pdo, 'auth.mfa_setup_key_viewed', 'users', (int)$user['id'],
        'Staff member viewed authenticator setup key for phone migration.', null,
        ['id' => $user['id'], 'name' => $account['full_name'] ?? 'Staff member', 'role' => $user['role']]);
    respondSuccess('Authenticator setup key revealed. Add it to your new phone, then save recovery codes.', [
        'action' => 'show_setup_key',
        'secret' => $revealedSecret,
        'otpauth_uri' => totpProvisioningUri($revealedSecret, (string)$account['email']),
        'issuer' => 'BR Dental Clinic',
        'account' => (string)$account['email'],
    ]);
}

logActivity($pdo, 'auth.mfa_recovery_regenerated', 'users', (int)$user['id'],
    'Staff member regenerated MFA recovery codes.',
    ['remaining' => countMfaRecoveryCodes($pdo, (int)$user['id'])],
    ['id' => $user['id'], 'name' => $user['full_name'] ?? 'Staff member', 'role' => $user['role']]);

respondSuccess('New recovery codes generated. Save them now — previous unused codes no longer work.', [
    'action' => 'recover',
    'remaining' => countMfaRecoveryCodes($pdo, (int)$user['id']),
    'total_codes' => MFA_RECOVERY_CODE_COUNT,
    'recovery_codes' => $newCodes,
]);
