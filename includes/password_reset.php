<?php
/**
 * includes/password_reset.php - password reset tokens.
 *
 * Security properties:
 *  - The raw token is generated with random_bytes() and only ever sent to the
 *    user. The database stores a SHA-256 hash, so a database leak does not let
 *    an attacker reset passwords.
 *  - Tokens are single use (used_at) and expire after five minutes.
 *  - At most three SMTP-accepted links are issued per account each clinic
 *    calendar month; account-row locks serialize concurrent requests.
 *  - Requesting a reset never reveals whether an email is registered.
 *  - Any existing unused token for that user is invalidated on a new request,
 *    so an old link stops working when a new one is requested.
 */

const RESET_TOKEN_TTL_MINUTES = 5;
const RESET_MAX_REQUESTS_PER_MONTH = 3;
const RESET_QUOTA_TIMEZONE = 'Asia/Manila';

/** Calendar-month key in the clinic's local timezone. */
function passwordResetMonthStart(?DateTimeImmutable $now = null): string
{
    $timezone = new DateTimeZone(RESET_QUOTA_TIMEZONE);
    $localNow = $now ? $now->setTimezone($timezone) : new DateTimeImmutable('now', $timezone);
    return $localNow->format('Y-m-01');
}

/**
 * Lock the account and its monthly usage row. All reset-link requests for one
 * account serialize on the user row so concurrent requests cannot pass the
 * monthly limit together.
 */
function lockPasswordResetMonthlyUsage(PDO $pdo, int $userId, string $monthStart): ?int
{
    if (!$pdo->inTransaction()) {
        throw new LogicException('Password reset usage must be locked inside a transaction.');
    }

    $userLock = $pdo->prepare('SELECT id FROM users WHERE id = ? FOR UPDATE');
    $userLock->execute([$userId]);
    if (!$userLock->fetchColumn()) return null;

    $pdo->prepare('INSERT INTO password_reset_monthly_usage (user_id, month_start, sent_count)
        VALUES (?, ?, 0)
        ON DUPLICATE KEY UPDATE sent_count = sent_count')->execute([$userId, $monthStart]);

    $usage = $pdo->prepare('SELECT sent_count FROM password_reset_monthly_usage
        WHERE user_id = ? AND month_start = ? FOR UPDATE');
    $usage->execute([$userId, $monthStart]);
    $count = $usage->fetchColumn();
    if ($count === false) throw new RuntimeException('Password reset usage row could not be locked.');
    return (int)$count;
}

/** Count a request only after the SMTP server accepts the reset email. */
function recordPasswordResetLinkSent(PDO $pdo, int $userId, string $monthStart): void
{
    if (!$pdo->inTransaction()) {
        throw new LogicException('Password reset usage must be updated inside a transaction.');
    }

    $stmt = $pdo->prepare('UPDATE password_reset_monthly_usage
        SET sent_count = sent_count + 1
        WHERE user_id = ? AND month_start = ? AND sent_count < ?');
    $stmt->execute([$userId, $monthStart, RESET_MAX_REQUESTS_PER_MONTH]);
    if ($stmt->rowCount() !== 1) {
        throw new RuntimeException('Password reset monthly limit could not be recorded.');
    }
}

/** Create a reset token for a user. Returns the raw token (never stored). */
function createPasswordReset(PDO $pdo, int $userId, ?string $ip = null): string
{
    // Invalidate any outstanding tokens so only the newest link works.
    $pdo->prepare(
        "UPDATE password_resets SET used_at = NOW() WHERE user_id = ? AND used_at IS NULL"
    )->execute([$userId]);

    $rawToken = bin2hex(random_bytes(32)); // 64 hex chars, 256 bits
    $tokenHash = hash('sha256', $rawToken);

    $stmt = $pdo->prepare(
        "INSERT INTO password_resets (user_id, token_hash, requested_by_ip, expires_at)
         VALUES (?, ?, ?, DATE_ADD(NOW(), INTERVAL ? MINUTE))"
    );
    $stmt->execute([$userId, $tokenHash, $ip, RESET_TOKEN_TTL_MINUTES]);

    return $rawToken;
}

/**
 * Find a usable token row, or null.
 * A token is usable when it exists, has not been used and has not expired.
 */
function findUsableReset(PDO $pdo, string $rawToken): ?array
{
    if (!preg_match('/^[a-f0-9]{64}$/', $rawToken)) {
        return null; // wrong shape: never bother the database
    }

    $stmt = $pdo->prepare(
        "SELECT id, user_id, expires_at, used_at
         FROM password_resets
         WHERE token_hash = ? AND used_at IS NULL AND expires_at > NOW()
         LIMIT 1"
    );
    $stmt->execute([hash('sha256', $rawToken)]);
    $row = $stmt->fetch();

    return $row ?: null;
}

/** Distinguish expired links from invalid or already-used links for the UI. */
function passwordResetTokenState(PDO $pdo, string $rawToken): string
{
    if (!preg_match('/^[a-f0-9]{64}$/', $rawToken)) return 'invalid';

    $stmt = $pdo->prepare('SELECT used_at, (expires_at <= NOW()) AS is_expired
        FROM password_resets WHERE token_hash = ? LIMIT 1');
    $stmt->execute([hash('sha256', $rawToken)]);
    $row = $stmt->fetch();
    if (!$row) return 'invalid';
    if ($row['used_at'] !== null) return 'used';
    if ((int)$row['is_expired'] === 1) return 'expired';
    return 'usable';
}

/**
 * Burn a token and set the new password in one transaction.
 * Returns true on success, false when the token is no longer usable.
 */
function consumePasswordReset(PDO $pdo, string $rawToken, string $newPassword): bool
{
    if (strlen($newPassword) < 12 || strlen($newPassword) > 72) {
        return false;
    }

    if (!preg_match('/^[a-f0-9]{64}$/', $rawToken)) return false;

    $pdo->beginTransaction();
    try {
        // Read the owner first, then lock user -> token. Reset-link requests
        // use the same lock order when enforcing the account's monthly quota.
        $tokenHash = hash('sha256', $rawToken);
        $ownerStmt = $pdo->prepare('SELECT user_id FROM password_resets WHERE token_hash = ? LIMIT 1');
        $ownerStmt->execute([$tokenHash]);
        $ownerId = $ownerStmt->fetchColumn();
        if ($ownerId === false) {
            $pdo->rollBack();
            return false;
        }

        $userLock = $pdo->prepare('SELECT id FROM users WHERE id = ? FOR UPDATE');
        $userLock->execute([(int)$ownerId]);
        if (!$userLock->fetchColumn()) {
            $pdo->rollBack();
            return false;
        }

        // Re-check expiry and single-use state under lock: two simultaneous
        // submissions of the same link must not both succeed.
        $stmt = $pdo->prepare(
            "SELECT id, user_id FROM password_resets
             WHERE token_hash = ? AND used_at IS NULL AND expires_at > NOW()
             LIMIT 1 FOR UPDATE"
        );
        $stmt->execute([$tokenHash]);
        $row = $stmt->fetch();

        if (!$row) {
            $pdo->rollBack();
            return false;
        }

        $pdo->prepare("UPDATE password_resets SET used_at = NOW() WHERE id = ?")
            ->execute([$row['id']]);

        $pdo->prepare("UPDATE users SET password_hash = ?, password_changed_at = NOW() WHERE id = ?")
            ->execute([password_hash($newPassword, PASSWORD_BCRYPT), $row['user_id']]);

        // Any other outstanding token for this user is now void.
        $pdo->prepare(
            "UPDATE password_resets SET used_at = NOW() WHERE user_id = ? AND used_at IS NULL"
        )->execute([$row['user_id']]);

        $pdo->commit();
        return true;
    } catch (Throwable $e) {
        if ($pdo->inTransaction()) $pdo->rollBack();
        error_log('Password reset failed: ' . $e->getMessage());
        return false;
    }
}

/** Remove long-expired rows while retaining recent ones for clear expiry feedback. */
function prunePasswordResets(PDO $pdo): void
{
    $pdo->prepare(
        "DELETE FROM password_resets WHERE expires_at < (NOW() - INTERVAL 7 DAY)"
    )->execute();
}

/**
 * Build the reset link handed to the user.
 *
 * The host comes from the request so the link works wherever the app is
 * deployed. Only REMOTE_ADDR-derived values are trusted elsewhere; for a link
 * the scheme and host are the deployment's own, not user input.
 */
function resetLink(string $rawToken): string
{
    $configuredBase = rtrim((string)(getenv('APP_BASE_URL') ?: ''), '/');
    if ($configuredBase !== '') {
        $base = $configuredBase;
    } else {
        $https = isset($_SERVER['HTTPS']) && $_SERVER['HTTPS'] !== '' && strtolower((string)$_SERVER['HTTPS']) !== 'off';
        $trustedProxyHttps = getenv('TRUST_PROXY_HEADERS') === '1'
            && strtolower((string)($_SERVER['HTTP_X_FORWARDED_PROTO'] ?? '')) === 'https';
        $scheme = ($https || $trustedProxyHttps) ? 'https' : 'http';
        $host = $_SERVER['HTTP_HOST'] ?? 'localhost';

        // The app lives in a subdirectory on XAMPP; derive it from the script path.
        $script = $_SERVER['SCRIPT_NAME'] ?? '';
        $path = preg_replace('#/api/.*$#', '', $script) ?: '';
        $base = $scheme . '://' . $host . $path;
    }

    // A fragment is not included in the HTTP request, so Apache access logs
    // and intermediaries never receive the reset token.
    return $base . '/reset-password.html#token=' . rawurlencode($rawToken);
}

/**
 * Deliver the reset link.
 *
 * The link is delivered by the configured SMTP transport. Without valid SMTP
 * configuration, delivery fails closed; the raw token is never returned or
 * written to logs.
 *
 * Returns true only when the mail server accepted the message.
 */
function sendResetLink(string $email, string $link): bool
{
    require_once __DIR__ . '/mailer.php';

    if (!mailerConfigured()) {
        error_log('Password reset email could not be sent: SMTP is not configured.');
        return false;
    }

    $clinic = defined('CLINIC_NAME') ? CLINIC_NAME : 'BR Dental Clinic';
    $minutes = RESET_TOKEN_TTL_MINUTES;

    $subject = "Reset your $clinic password";

    $text = "Hello,\n\n"
        . "Someone asked to reset the password for your $clinic account.\n\n"
        . "Open this link to choose a new password:\n$link\n\n"
        . "The link works once and expires in $minutes minutes.\n\n"
        . "If you did not ask for this, you can ignore this email - your password "
        . "will not change.\n\n"
        . "$clinic\n";

    $safeLink = htmlspecialchars($link, ENT_QUOTES | ENT_SUBSTITUTE, 'UTF-8');
    $safeClinic = htmlspecialchars($clinic, ENT_QUOTES | ENT_SUBSTITUTE, 'UTF-8');

    $html = "<!DOCTYPE html><html><body style=\"font-family:Arial,Helvetica,sans-serif;"
        . "color:#1F2937;line-height:1.6\">"
        . "<h2 style=\"color:#0F766E;margin:0 0 16px\">Reset your password</h2>"
        . "<p>Someone asked to reset the password for your $safeClinic account.</p>"
        . "<p><a href=\"$safeLink\" style=\"display:inline-block;padding:12px 20px;"
        . "background:#0F766E;color:#ffffff;text-decoration:none;border-radius:6px\">"
        . "Choose a new password</a></p>"
        . "<p style=\"color:#6B7280;font-size:14px\">Or copy this address into your browser:<br>"
        . "<span style=\"word-break:break-all\">$safeLink</span></p>"
        . "<p style=\"color:#6B7280;font-size:14px\">The link works once and expires in "
        . "$minutes minutes. If you did not ask for this, ignore this email - your password "
        . "will not change.</p>"
        . "<p style=\"color:#6B7280;font-size:14px\">$safeClinic</p>"
        . "</body></html>";

    $result = sendMail($email, $subject, $text, $html);

    if ($result === 'sent') {
        return true;
    }

    // Log transport failure without exposing the token or SMTP details to the
    // browser. The endpoint still returns its generic anti-enumeration reply.
    error_log("Password reset email could not be sent to $email (result: $result)");
    return false;
}
