<?php
// Single-use email verification tokens for patient self-registration.
require_once __DIR__ . '/../config/config.php';
require_once __DIR__ . '/mailer.php';
require_once __DIR__ . '/email_templates.php';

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

/** Create a verification token for a staged signup, before it is a user account. */
function createPendingEmailVerificationToken(PDO $pdo, int $pendingSignupId): string
{
    if (!$pdo->inTransaction()) {
        throw new LogicException('Email verification tokens must be created in a transaction.');
    }
    $pdo->prepare('UPDATE email_verifications SET used_at = NOW() WHERE pending_signup_id = ? AND used_at IS NULL')
        ->execute([$pendingSignupId]);
    $rawToken = bin2hex(random_bytes(32));
    $pdo->prepare('INSERT INTO email_verifications (user_id, pending_signup_id, token_hash, expires_at)
        VALUES (NULL, ?, ?, DATE_ADD(NOW(), INTERVAL ' . EMAIL_VERIFICATION_TTL_MINUTES . ' MINUTE))')
        ->execute([$pendingSignupId, hash('sha256', $rawToken)]);
    return $rawToken;
}

function emailVerificationLink(string $rawToken): string
{
    $base = defined('APP_BASE_URL') ? APP_BASE_URL : '';
    if ($base === '' && PHP_SAPI !== 'cli' && !empty($_SERVER['HTTP_HOST'])) {
        require_once __DIR__ . '/../config/config.php';
        $base = defined('APP_BASE_URL') ? APP_BASE_URL : '';
    }
    if ($base === '') {
        throw new RuntimeException('APP_BASE_URL is required before verification links can be issued.');
    }
    return $base . '/verify-email#token=' . rawurlencode($rawToken);
}

function emailVerificationPortalUrl(): string
{
    $base = defined('APP_BASE_URL') ? APP_BASE_URL : '';
    if ($base === '') {
        throw new RuntimeException('APP_BASE_URL is required before portal links can be issued.');
    }
    return $base . '/login';
}

/** First token of a display name for the email greeting. */
function emailFirstName(?string $fullName): string
{
    $full = trim((string)$fullName);
    if ($full === '') return '';
    $parts = preg_split('/\s+/', $full);
    return (string)($parts[0] ?? '');
}

/**
 * Send the branded verification email (HTML + text).
 * @return string 'sent' | 'not-configured' | 'failed'
 */
function sendEmailVerification(string $email, string $rawToken, ?string $fullName = null): string
{
    $link = emailVerificationLink($rawToken);
    $tpl = brVerificationEmail(emailFirstName($fullName), $link);
    return emailService()->send($email, $tpl['subject'], $tpl['text'], $tpl['html']);
}

/** Send the optional post-verification welcome email. */
function sendWelcomeEmail(string $email, ?string $fullName = null): string
{
    $portal = emailVerificationPortalUrl();
    $tpl = brWelcomeEmail(emailFirstName($fullName), $portal);
    return emailService()->send($email, $tpl['subject'], $tpl['text'], $tpl['html']);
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
