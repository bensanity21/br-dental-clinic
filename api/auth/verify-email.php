<?php
// Confirm a patient's email with a single-use, short-lived token,
// then sign them in automatically and optionally send a welcome email.
require_once '../../includes/session.php';
require_once '../../includes/auth.php';
require_once '../../includes/db.php';
require_once '../../includes/response.php';
require_once '../../includes/activity.php';
require_once '../../includes/email_verification.php';

header('Cache-Control: no-store, no-cache, must-revalidate, max-age=0');
requireSameOriginJsonMutation();
if (($_SERVER['REQUEST_METHOD'] ?? '') !== 'POST') {
    header('Allow: POST');
    respondError('Method not allowed.', null, 405);
}

$data = json_decode(file_get_contents('php://input'), true);
$rawToken = is_array($data) ? trim((string)($data['token'] ?? '')) : '';
if (!preg_match('/^[a-f0-9]{64}$/', $rawToken)) {
    respondError('This verification link is invalid or expired. Request another verification email.', ['state' => 'invalid'], 400);
}
$tokenHash = hash('sha256', $rawToken);
$lookup = $pdo->prepare('SELECT id, user_id, pending_signup_id FROM email_verifications WHERE token_hash = ? LIMIT 1');
$lookup->execute([$tokenHash]);
$verificationRef = $lookup->fetch();
if (!$verificationRef) {
    respondError('This verification link is invalid or expired. Request another verification email.', ['state' => 'invalid'], 400);
}

$user = null;
$userId = 0;
if (!empty($verificationRef['pending_signup_id'])) {
    $pendingId = (int)$verificationRef['pending_signup_id'];
    $pdo->beginTransaction();
    try {
        $pendingStmt = $pdo->prepare('SELECT * FROM pending_patient_signups WHERE id = ? FOR UPDATE');
        $pendingStmt->execute([$pendingId]);
        $pending = $pendingStmt->fetch();
        $tokenStmt = $pdo->prepare('SELECT id, expires_at, used_at, (expires_at <= NOW()) AS is_expired
            FROM email_verifications WHERE id = ? AND pending_signup_id = ? FOR UPDATE');
        $tokenStmt->execute([(int)$verificationRef['id'], $pendingId]);
        $token = $tokenStmt->fetch();
        if (!$pending || !$token || $token['used_at'] !== null || (int)$token['is_expired'] === 1) {
            if ($token && $token['used_at'] === null && (int)$token['is_expired'] === 1) {
                $pdo->prepare('UPDATE email_verifications SET used_at = NOW() WHERE id = ? AND used_at IS NULL')
                    ->execute([$token['id']]);
                $pdo->commit();
            } else {
                $pdo->rollBack();
            }
            respondError('This verification link is invalid or expired. Request another verification email.', ['state' => 'expired'], 400);
        }

        $insert = $pdo->prepare("INSERT INTO users
            (full_name, email, password_hash, phone_number, phone_number_hash, emergency_contact, emergency_contact_phone, home_address, date_of_birth, role, email_verified_at, privacy_policy_version, privacy_consent_at, created_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'patient', NOW(), ?, COALESCE(?, CURRENT_TIMESTAMP), ?)");
        $insert->execute([
            $pending['full_name'], $pending['email'], $pending['password_hash'], $pending['phone_number'],
            $pending['phone_number_hash'], $pending['emergency_contact'], $pending['emergency_contact_phone'],
            $pending['home_address'], $pending['date_of_birth'], $pending['privacy_policy_version'], $pending['privacy_consent_at'], $pending['created_at'],
        ]);
        $userId = (int)$pdo->lastInsertId();
        require_once '../../includes/patient_code.php';
        assignPatientCode($pdo, $userId);
        $pdo->prepare('UPDATE email_verifications SET user_id = ?, pending_signup_id = NULL, used_at = NOW() WHERE id = ?')
            ->execute([$userId, $token['id']]);
        $pdo->prepare('UPDATE email_verifications SET used_at = NOW() WHERE pending_signup_id = ? AND id <> ? AND used_at IS NULL')
            ->execute([$pendingId, $token['id']]);
        $pdo->prepare('DELETE FROM pending_patient_signups WHERE id = ?')->execute([$pendingId]);
        $pdo->commit();
        $user = [
            'id' => $userId, 'full_name' => $pending['full_name'], 'email' => $pending['email'],
            'role' => 'patient', 'email_verified_at' => date('Y-m-d H:i:s'),
        ];
    } catch (Throwable $e) {
        if ($pdo->inTransaction()) $pdo->rollBack();
        error_log('Pending email verification failed: ' . $e->getMessage());
        respondError('Email verification is temporarily unavailable. Please try again.', null, 503);
    }
} else {
    $userId = (int)$verificationRef['user_id'];
    if ($userId < 1) {
        respondError('This verification link is invalid or expired. Request another verification email.', ['state' => 'invalid'], 400);
    }
    $pdo->beginTransaction();
    try {
    $userStmt = $pdo->prepare('SELECT id, full_name, email, role, email_verified_at FROM users WHERE id = ? FOR UPDATE');
    $userStmt->execute([$userId]);
    $user = $userStmt->fetch();
    $tokenStmt = $pdo->prepare('SELECT id, expires_at, used_at, (expires_at <= NOW()) AS is_expired
        FROM email_verifications WHERE token_hash = ? AND user_id = ? FOR UPDATE');
    $tokenStmt->execute([$tokenHash, $userId]);
    $token = $tokenStmt->fetch();

    if (!$user || $user['role'] !== 'patient' || !$token || $token['used_at'] !== null || (int)$token['is_expired'] === 1) {
        if ($token && $token['used_at'] === null && (int)$token['is_expired'] === 1) {
            $pdo->prepare('UPDATE email_verifications SET used_at = NOW() WHERE id = ? AND used_at IS NULL')
                ->execute([$token['id']]);
        }
        $alreadyVerified = $user && !empty($user['email_verified_at']);
        $pdo->rollBack();
        $isAlready = $alreadyVerified && $token && $token['used_at'] !== null;
        respondError(
            $isAlready
                ? 'This email is already verified. You can sign in.'
                : 'This verification link is invalid or expired. Request another verification email.',
            ['state' => $isAlready ? 'already_verified' : 'expired'],
            400
        );
    }

    $pdo->prepare('UPDATE users SET email_verified_at = COALESCE(email_verified_at, NOW()) WHERE id = ? AND role = \'patient\'')
        ->execute([$userId]);
    $pdo->prepare('UPDATE email_verifications SET used_at = NOW() WHERE id = ? AND used_at IS NULL')
        ->execute([$token['id']]);
    $pdo->prepare('UPDATE email_verifications SET used_at = NOW() WHERE user_id = ? AND id <> ? AND used_at IS NULL')
        ->execute([$userId, $token['id']]);
    $pdo->commit();
    } catch (Throwable $e) {
        if ($pdo->inTransaction()) $pdo->rollBack();
        error_log('Email verification failed: ' . $e->getMessage());
        respondError('Email verification is temporarily unavailable. Please try again.', null, 503);
    }
}

// Auto sign-in after successful verification.
$csrfToken = brCompleteLoginSession($pdo, $user);

logActivity($pdo, 'auth.email_verified', 'users', $userId, 'Patient email ownership verified and signed in.', null,
    ['id' => $userId, 'name' => 'Patient', 'role' => 'patient']);
if (!empty($verificationRef['pending_signup_id'])) {
    logActivity($pdo, 'user.signup', 'users', $userId, 'Patient account created after email verification.', null,
        ['id' => $userId, 'name' => 'Patient', 'role' => 'patient']);
}

// Best-effort welcome email (never blocks the success response).
$welcomeStatus = 'skipped';
try {
    $welcomeStatus = sendWelcomeEmail((string)$user['email'], $user['full_name'] ?? null);
} catch (Throwable $e) {
    error_log('Welcome email failed: ' . $e->getMessage());
    $welcomeStatus = 'failed';
}

respondSuccess('Email verified!', [
    'state' => 'success',
    'csrf_token' => $csrfToken,
    'user' => [
        'id' => (int)$user['id'],
        'full_name' => (string)$user['full_name'],
        'email' => (string)$user['email'],
        'role' => (string)$user['role'],
    ],
    'redirect' => 'login',
    'welcome_email' => $welcomeStatus,
]);
