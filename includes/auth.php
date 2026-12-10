<?php
// includes/auth.php - Session authentication, 5-minute timeout, role checks
// ============================================================

require_once __DIR__ . '/db.php';
require_once __DIR__ . '/response.php';
require_once __DIR__ . '/session.php';

// Update last activity timestamp on each request
function sessionExpired(): bool {
    if (empty($_SESSION['last_activity'])) {
        return true;
    }
    $elapsed = time() - $_SESSION['last_activity'];
    return $elapsed > (SESSION_TIMEOUT_MINUTES * 60);
}

function touchSession(): void {
    $_SESSION['last_activity'] = time();
}

/**
 * Unix timestamp of when the account's password was last changed, computed from
 * the same clock that wrote the column (MySQL NOW()). Parsing the stored string
 * with PHP strtotime() would compare two clocks whenever the PHP and MySQL
 * timezones differ, and would revoke every session immediately after sign-in.
 */
function brPasswordEpoch($pdo, int $userId): int {
    try {
        $stmt = $pdo->prepare('SELECT UNIX_TIMESTAMP(password_changed_at) FROM users WHERE id = ? LIMIT 1');
        $stmt->execute([$userId]);
        $stamp = $stmt->fetchColumn();
        if ($stamp !== null && $stamp !== false && (int)$stamp > 0) return (int)$stamp;
    } catch (Throwable $e) {
        // Column may not exist yet (migration not run): fall back to a timestamp
        // that cannot revoke anything, instead of locking the user out.
        error_log('password epoch unavailable: ' . $e->getMessage());
    }
    return 0;
}

/**
 * "Now" on the database clock, for stamping a fresh session. Sessions must be
 * dated with the same clock that writes password_changed_at, otherwise the
 * comparison in requireLogin() is between two timezones.
 */
function brDbNow($pdo): int {
    try {
        $now = $pdo->query('SELECT UNIX_TIMESTAMP()')->fetchColumn();
        if ($now !== null && $now !== false && (int)$now > 0) return (int)$now;
    } catch (Throwable $e) {
        error_log('database clock unavailable: ' . $e->getMessage());
    }
    return time();
}

/** Start a short-lived, restricted pre-authentication session for an admin MFA step. */
function brBeginMfaChallenge(array $user, string $kind): string
{
    if (!in_array($kind, ['login', 'enroll'], true)) {
        throw new InvalidArgumentException('Invalid MFA challenge type.');
    }
    session_regenerate_id(true);
    $_SESSION = [];
    $_SESSION['mfa_pending_user_id'] = (int)$user['id'];
    $_SESSION['mfa_pending_kind'] = $kind;
    // 15 minutes: first-time authenticator enrollment (install app, paste key,
    // enter code) regularly exceeds the old 5-minute window.
    $_SESSION['mfa_pending_expires'] = time() + 900;
    $_SESSION['mfa_pending_ip'] = (string)($_SERVER['REMOTE_ADDR'] ?? '0.0.0.0');
    $_SESSION['mfa_pending_csrf'] = bin2hex(random_bytes(32));
    $_SESSION['last_activity'] = time();
    return $_SESSION['mfa_pending_csrf'];
}

/** Upgrade a successfully verified login into the normal authenticated session. */
function brCompleteLoginSession(PDO $pdo, array $user): string
{
    session_regenerate_id(true);
    $_SESSION = [];
    $_SESSION['user_id'] = (int)$user['id'];
    $_SESSION['role'] = (string)$user['role'];
    $_SESSION['full_name'] = (string)$user['full_name'];
    $_SESSION['email'] = (string)$user['email'];
    $_SESSION['last_activity'] = time();
    $_SESSION['csrf_token'] = bin2hex(random_bytes(32));
    $_SESSION['signed_in_at'] = brDbNow($pdo);
    $_SESSION['password_epoch'] = brDbNow($pdo);
    return $_SESSION['csrf_token'];
}

/** Preserve JSON API errors while allowing guarded page shells to redirect/render HTML. */
function brAuthFailure(string $message, int $status, ?string $pageLoginPath = null): void {
    if ($pageLoginPath !== null) {
        if (session_status() === PHP_SESSION_ACTIVE) {
            $_SESSION = [];
            session_destroy();
        }
        if ($status === 401) {
            header('Location: ' . $pageLoginPath, true, 302);
            exit;
        }
        http_response_code($status);
        header('Content-Type: text/html; charset=utf-8');
        echo '<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Access unavailable</title><body><main><h1>Access unavailable</h1><p>' . htmlspecialchars($message, ENT_QUOTES | ENT_SUBSTITUTE, 'UTF-8') . '</p></main></body></html>';
        exit;
    }
    respondError($message, null, $status);
}

// Require user to be logged in (session not expired). Page shells may pass a
// fixed local login URL; API callers keep the existing JSON error behavior.
function requireLogin(?string $pageLoginPath = null): void {
    // An MFA challenge session intentionally has no user_id yet. Do not destroy
    // it here: a stray auth/me.php (redirectIfSignedIn, bfcache pageshow, etc.)
    // would otherwise wipe the pending enrollment/challenge mid-setup.
    $hasMfaPending = !empty($_SESSION['mfa_pending_user_id'])
        && (int)($_SESSION['mfa_pending_expires'] ?? 0) >= time();
    if (empty($_SESSION['user_id'])) {
        if ($hasMfaPending) {
            brAuthFailure('Finish the sign-in verification step to continue.', 401, $pageLoginPath);
        }
        $_SESSION = [];
        session_destroy();
        brAuthFailure('Your session has expired. Please log in again.', 401, $pageLoginPath);
    }
    if (sessionExpired()) {
        $_SESSION = [];
        session_destroy();
        brAuthFailure('Your session has expired. Please log in again.', 401, $pageLoginPath);
    }

    // Roles are copied into the session at sign-in for fast routing, but they
    // must not outlive the authorization stored on the account. A demotion,
    // promotion, or account deletion invalidates the old session and requires
    // the user to authenticate again before any protected route can proceed.
    // Only patient, super-admin and secretary are supported login roles; the legacy
    // doctor role is rejected so old sessions cannot keep a staff portal open.
    $pdo = $GLOBALS['pdo'] ?? null;
    if (!$pdo instanceof PDO) {
        brAuthFailure('Your session could not be verified. Please try again.', 503, $pageLoginPath);
    }
    $roleStmt = $pdo->prepare('SELECT role, email_verified_at, mfa_enabled_at, suspended_at, archived_at FROM users WHERE id = ? LIMIT 1');
    $roleStmt->execute([(int)$_SESSION['user_id']]);
    $account = $roleStmt->fetch(PDO::FETCH_ASSOC);
    $databaseRole = $account['role'] ?? null;
    $sessionRole = $_SESSION['role'] ?? null;
    if (!is_string($databaseRole) || $databaseRole === '' || !is_string($sessionRole)
        || $sessionRole === '' || !hash_equals($databaseRole, $sessionRole)) {
        $_SESSION = [];
        session_destroy();
        brAuthFailure('Your account permissions changed. Please sign in again.', 401, $pageLoginPath);
    }
    if (!in_array($databaseRole, ['patient', 'super-admin', 'secretary'], true)) {
        $_SESSION = [];
        session_destroy();
        brAuthFailure('This account type is no longer supported. Please contact the clinic.', 403, $pageLoginPath);
    }
    // An archived (deactivated) account loses any session it still holds.
    if (!empty($account['archived_at'])) {
        $_SESSION = [];
        session_destroy();
        brAuthFailure('This account has been deactivated. Please contact the clinic.', 401, $pageLoginPath);
    }
    if ($databaseRole === 'patient' && !empty($account['suspended_at'])) {
        $_SESSION = [];
        session_destroy();
        brAuthFailure('Patient access is temporarily suspended after missed appointments. Contact the clinic to request a review or appeal.', 401, $pageLoginPath);
    }
    if (($databaseRole === 'patient' && empty($account['email_verified_at']))
        || (in_array($databaseRole, ['super-admin', 'secretary'], true) && empty($account['mfa_enabled_at']))) {
        $_SESSION = [];
        session_destroy();
        brAuthFailure('Complete the required account verification before continuing.', 403, $pageLoginPath);
    }

    // Sessions issued before the last password change are revoked here.
    // password_epoch is set at login and refreshed on password change;
    // password_changed_at is the DB clock for that change.
    if (!empty($_SESSION['password_epoch'])) {
        try {
            // UNIX_TIMESTAMP() keeps the comparison on the database clock: parsing
            // the DATETIME with strtotime() would read it in PHP's timezone and can
            // be hours off, revoking the session that just changed the password.
            $stmt = $pdo->prepare('SELECT UNIX_TIMESTAMP(password_changed_at) FROM users WHERE id = ? LIMIT 1');
            $stmt->execute([(int)$_SESSION['user_id']]);
            $changedTs = $stmt->fetchColumn();
            if ($changedTs !== null && $changedTs !== false && (int)$changedTs > 0) {
                if ((int)$_SESSION['password_epoch'] < (int)$changedTs) {
                    $_SESSION = [];
                    session_destroy();
                    brAuthFailure('Your password was changed. Please sign in again.', 401, $pageLoginPath);
                }
            }
        } catch (Throwable $e) {
            // Column may not exist yet (migration not run). Do not lock users out.
            error_log('password epoch check skipped: ' . $e->getMessage());
        }
    }

    if (in_array($_SERVER['REQUEST_METHOD'] ?? 'GET', ['POST', 'PUT', 'PATCH', 'DELETE'], true)) {
        $expected = (string)($_SESSION['csrf_token'] ?? '');
        $provided = (string)($_SERVER['HTTP_X_CSRF_TOKEN'] ?? '');
        if ($expected === '' || $provided === '' || !hash_equals($expected, $provided)) {
            brAuthFailure('Security token is missing or expired. Refresh the page and try again.', 403, $pageLoginPath);
        }
    }

    // Background notification polling must not keep an otherwise idle session alive.
    $scriptPath = $_SERVER['SCRIPT_NAME'] ?? '';
    $isNotificationPoll = ($_SERVER['HTTP_X_BACKGROUND_POLL'] ?? '') === '1'
        && basename(dirname($scriptPath)) === 'notifications'
        && basename($scriptPath) === 'list.php';
    if (!$isNotificationPoll) touchSession();
}

// Require specific role(s) - accepts string or array
function requireRole($roles): void {
    requireLogin();
    $allowed = is_array($roles) ? $roles : [$roles];
    if (!in_array($_SESSION['role'] ?? '', $allowed, true)) {
        respondError('You do not have permission to perform this action.', null, 403);
    }
}

// Get current logged-in user info
function currentUser(): array {
    return [
        'id' => $_SESSION['user_id'] ?? null,
        'full_name' => $_SESSION['full_name'] ?? '',
        'email' => $_SESSION['email'] ?? '',
        'role' => $_SESSION['role'] ?? '',
    ];
}
