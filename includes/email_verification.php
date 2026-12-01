<?php
// Single-use email verification tokens for patient self-registration.
require_once __DIR__ . '/../config/config.php';
require_once __DIR__ . '/mailer.php';

const EMAIL_VERIFICATION_TTL_MINUTES = 30;
const EMAIL_VERIFICATION_MAX_SENDS_PER_HOUR = 3;

/** Create a token inside the caller's transaction; only its hash is persisted. */
function createEmailVerificationToken(PDO $pdo, int $userId): string
{
    if (!$pdo->inTransaction()) {
        throw new LogicException('Email verification tokens must be created in a transaction.');
    }
    $pdo->prepare('UPDATE email_verifications SET used_at = NOW() WHERE user_id = ? AND used_at IS NULL')
        ->execute([$userId]);
    $rawToken = bin2hex(random_bytes(32));
    $pdo->prepare('INSERT INTO email_verifications (user_id, token_hash, expires_at)
        VALUES (?, ?, DATE_ADD(NOW(), INTERVAL ' . EMAIL_VERIFICATION_TTL_MINUTES . ' MINUTE))')
        ->execute([$userId, hash('sha256', $rawToken)]);
    return $rawToken;
}

function emailVerificationLink(string $rawToken): string
{
    $base = defined('APP_BASE_URL') ? APP_BASE_URL : '';
    if ($base === '' && PHP_SAPI !== 'cli' && !empty($_SERVER['HTTP_HOST'])) {
        // Dev fallback if config could not define a base (should not happen after config.php).
        require_once __DIR__ . '/../config/config.php';
        $base = defined('APP_BASE_URL') ? APP_BASE_URL : '';
    }
    if ($base === '') {
        throw new RuntimeException('APP_BASE_URL is required before verification links can be issued.');
    }
    return $base . '/verify-email.html#token=' . rawurlencode($rawToken);
}

function sendEmailVerification(string $email, string $rawToken): string
{
    $link = emailVerificationLink($rawToken);
    $body = "Hello,\n\nConfirm your email address for BR Dental Clinic within 30 minutes using this one-time link:\n\n"
        . $link . "\n\nIf you did not create this account, you can ignore this message.\n";
    return sendMail($email, 'Verify your BR Dental Clinic account', $body);
}

/** Token state for a private verification URL; never expose the stored hash. */
function emailVerificationTokenState(PDO $pdo, string $rawToken): string
{
    if (!preg_match('/^[a-f0-9]{64}$/', $rawToken)) return 'invalid';
    $stmt = $pdo->prepare('SELECT used_at, (expires_at <= NOW()) AS is_expired
        FROM email_verifications WHERE token_hash = ? LIMIT 1');
    $stmt->execute([hash('sha256', $rawToken)]);
    $row = $stmt->fetch();
    if (!$row) return 'invalid';
    if ($row['used_at'] !== null) return 'used';
    if ((int)$row['is_expired'] === 1) return 'expired';
    return 'usable';
}
