<?php
// Confirm a patient's email with a single-use, short-lived token.
require_once '../../includes/db.php';
require_once '../../includes/response.php';
require_once '../../includes/activity.php';

header('Cache-Control: no-store, no-cache, must-revalidate, max-age=0');
requireSameOriginJsonMutation();
if (($_SERVER['REQUEST_METHOD'] ?? '') !== 'POST') {
    header('Allow: POST');
    respondError('Method not allowed.', null, 405);
}

$data = json_decode(file_get_contents('php://input'), true);
$rawToken = is_array($data) ? trim((string)($data['token'] ?? '')) : '';
if (!preg_match('/^[a-f0-9]{64}$/', $rawToken)) {
    respondError('This verification link is invalid or expired. Request another verification email.', null, 400);
}
$tokenHash = hash('sha256', $rawToken);
$lookup = $pdo->prepare('SELECT user_id FROM email_verifications WHERE token_hash = ? LIMIT 1');
$lookup->execute([$tokenHash]);
$userId = (int)$lookup->fetchColumn();
if ($userId < 1) {
    respondError('This verification link is invalid or expired. Request another verification email.', null, 400);
}

$pdo->beginTransaction();
try {
    // Match resend's user -> token lock order to avoid deadlocks.
    $userStmt = $pdo->prepare('SELECT id, role, email_verified_at FROM users WHERE id = ? FOR UPDATE');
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
        $pdo->commit();
        respondError('This verification link is invalid or expired. Request another verification email.', null, 400);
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

logActivity($pdo, 'auth.email_verified', 'users', $userId, 'Patient email ownership verified.', null,
    ['id' => $userId, 'name' => 'Patient', 'role' => 'patient']);
respondSuccess('Your email is verified. You can now sign in.');
