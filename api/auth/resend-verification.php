<?php
// Public email-verification resend flow. Responses never reveal account state.
require_once '../../includes/db.php';
require_once '../../includes/response.php';
require_once '../../includes/email_verification.php';
require_once '../../includes/ip_request_limit.php';
require_once '../../includes/activity.php';

const EMAIL_VERIFY_IP_LIMIT = 5;

header('Cache-Control: no-store, no-cache, must-revalidate, max-age=0');
if (($_SERVER['REQUEST_METHOD'] ?? '') !== 'POST') {
    header('Allow: POST');
    respondError('Method not allowed.', null, 405);
}
requireSameOriginJsonMutation();

$data = json_decode(file_get_contents('php://input'), true);
$email = is_array($data) ? filter_var(trim((string)($data['email'] ?? '')), FILTER_VALIDATE_EMAIL) : false;
if (!$email) respondError('Enter a valid email address.', null, 400);

$ip = (string)($_SERVER['REMOTE_ADDR'] ?? '0.0.0.0');
try {
    $rate = recordIpRequest($pdo, 'verify', $ip, EMAIL_VERIFY_IP_LIMIT, 60);
} catch (Throwable $e) {
    error_log('Email verification resend rate-limit failed.');
    respondError('If this address can be verified, a new link will be sent. Try again later.', null, 503);
}
if ($rate['busy']) {
    respondError('If this address can be verified, a new link will be sent. Try again later.', null, 503);
}
if ($rate['limited']) {
    respondError('If this address can be verified, a new link will be sent. Try again later.', null, 429);
}

$generic = 'If this address belongs to an unverified patient account and email delivery succeeds, a new link will be sent. Check your inbox and Spam/Junk folder. Links expire after 30 minutes.';
$pendingLookup = $pdo->prepare('SELECT id FROM pending_patient_signups WHERE email = ? LIMIT 1');
$pendingLookup->execute([$email]);
$pendingId = (int)$pendingLookup->fetchColumn();
if ($pendingId > 0) {
    try {
        $pdo->beginTransaction();
        $pendingStmt = $pdo->prepare('SELECT id, full_name, email FROM pending_patient_signups WHERE id = ? FOR UPDATE');
        $pendingStmt->execute([$pendingId]);
        $pending = $pendingStmt->fetch();
        if (!$pending) {
            $pdo->rollBack();
            respondSuccess($generic, ['cooldown_seconds' => 60]);
        }
        $recent = $pdo->prepare('SELECT COUNT(*) FROM email_verifications
            WHERE pending_signup_id = ? AND created_at > (NOW() - INTERVAL 60 MINUTE)');
        $recent->execute([$pendingId]);
        if ((int)$recent->fetchColumn() >= EMAIL_VERIFICATION_MAX_SENDS_PER_HOUR) {
            $pdo->rollBack();
            respondSuccess($generic, ['cooldown_seconds' => 60]);
        }
        $token = createPendingEmailVerificationToken($pdo, $pendingId);
        $sent = sendEmailVerification((string)$pending['email'], $token, $pending['full_name'] ?? null) === 'sent';
        if ($sent) $pdo->commit();
        else {
            $pdo->rollBack();
            error_log('Pending signup verification resend was not accepted by SMTP.');
        }
    } catch (Throwable $e) {
        if ($pdo->inTransaction()) $pdo->rollBack();
        error_log('Pending signup verification resend failed.');
    }
    respondSuccess($generic, ['cooldown_seconds' => 60]);
}

$lookup = $pdo->prepare("SELECT id FROM users WHERE email = ? AND role = 'patient' LIMIT 1");
$lookup->execute([$email]);
$userId = (int)$lookup->fetchColumn();
if ($userId < 1) respondSuccess($generic, ['cooldown_seconds' => 60]);

$sent = false;
try {
    $pdo->beginTransaction();
    $userStmt = $pdo->prepare("SELECT id, full_name, email, role, email_verified_at FROM users WHERE id = ? FOR UPDATE");
    $userStmt->execute([$userId]);
    $user = $userStmt->fetch();
    if (!$user || $user['role'] !== 'patient' || !empty($user['email_verified_at'])) {
        $pdo->rollBack();
        respondSuccess($generic, ['cooldown_seconds' => 60]);
    }

    $recent = $pdo->prepare('SELECT COUNT(*) FROM email_verifications
        WHERE user_id = ? AND created_at > (NOW() - INTERVAL 60 MINUTE)');
    $recent->execute([$userId]);
    if ((int)$recent->fetchColumn() >= EMAIL_VERIFICATION_MAX_SENDS_PER_HOUR) {
        $pdo->rollBack();
        respondSuccess($generic, ['cooldown_seconds' => 60]);
    }

    $token = createEmailVerificationToken($pdo, $userId);
    $sent = sendEmailVerification((string)$user['email'], $token, $user['full_name'] ?? null) === 'sent';
    if ($sent) {
        $pdo->commit();
    } else {
        $pdo->rollBack();
        error_log('Email verification resend was not accepted by SMTP.');
    }
} catch (Throwable $e) {
    if ($pdo->inTransaction()) $pdo->rollBack();
    error_log('Email verification resend failed.');
    respondSuccess($generic, ['cooldown_seconds' => 60]);
}

if ($sent) {
    logActivity($pdo, 'auth.email_verification_resent', 'users', $userId,
        'Patient email verification link reissued.', null,
        ['id' => $userId, 'name' => 'Patient', 'role' => 'patient']);
}
// Keep the same response for eligible and ineligible addresses so this route
// cannot be used to discover patient accounts or claim delivery on SMTP failure.
respondSuccess($generic, ['cooldown_seconds' => 60]);
