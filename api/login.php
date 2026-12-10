<?php
// api/login.php
// Rate limited: 5 failed attempts per account or account+IP lock for 15 minutes.
header("Content-Type: application/json");
require_once "../config/config.php";
require_once "../includes/session.php";
require_once "../connectdb.php";
require_once "../includes/admin_ip.php";
require_once "../includes/auth.php";
require_once "../includes/login_rate_limit.php";
require_once "../includes/response.php";

requireSameOriginJsonMutation();

function clientIp(): string {
    // Trust the direct connection; don't blindly trust X-Forwarded-For.
    return $_SERVER['REMOTE_ADDR'] ?? '0.0.0.0';
}

$data = json_decode(file_get_contents("php://input"), true);

$email = filter_var($data['email'] ?? '', FILTER_VALIDATE_EMAIL);
$password = $data['password'] ?? '';
$ip = clientIp();

if (!$email || !is_string($password) || $password === '') {
    respondError('Please enter a valid email address and password.', null, 400);
}

// Counters are keyed by HMACs, so their table does not retain submitted email
// addresses or IPs. Lock both scopes through verification to serialize failures.
try {
    pruneLoginRateLimits($pdo);
    $pdo->beginTransaction();
    $rateLimit = lockLoginRateLimits($pdo, $email, $ip);
    if (!$rateLimit['allowed']) {
        $pdo->commit();
        $minutesLeft = (int)$rateLimit['retry_after'];
        respondError("Too many failed login attempts. Please try again in {$minutesLeft} minute(s).", null, 429);
    }

    // Fetch the user only after the same generic rate-limit decision has been
    // made for existing and non-existing account names.
    $stmt = $pdo->prepare("SELECT id, full_name, email, password_hash, role, email_verified_at, mfa_enabled_at, suspended_at, archived_at FROM users WHERE email = ?");
    $stmt->execute([$email]);
    $user = $stmt->fetch();

    if (!$user) {
        $pendingStmt = $pdo->prepare('SELECT password_hash FROM pending_patient_signups WHERE email = ? LIMIT 1');
        $pendingStmt->execute([$email]);
        $pending = $pendingStmt->fetch();
        if ($pending && password_verify($password, $pending['password_hash'])) {
            clearLoginRateLimits($pdo, $email);
            $pdo->prepare('DELETE FROM login_attempts WHERE email = ? AND ip_address = ?')->execute([$email, $ip]);
            $pdo->commit();
            respondError(
                'Your email is not verified yet. Please check your inbox or click Resend Verification.',
                ['requires_email_verification' => true],
                200
            );
        }
    }

    if (!$user || !password_verify($password, $user['password_hash'])) {
        recordLoginRateLimitFailure($pdo, $rateLimit['keys']);
        $pdo->commit();
        respondError('Invalid email or password.', null, 200);
    }

    // Administrator accounts may be restricted to a list of allowed networks.
    // Patients are never checked, and the feature is off unless an admin has
    // added an entry. See includes/admin_ip.php.
    if (ipAllowlistAppliesTo((string)$user['role'])) {
        $ipCheck = checkAdminIpAccess($pdo);

        if (!$ipCheck['allowed']) {
            // Count this as a refused sign-in and commit before audit logging.
            recordLoginRateLimitFailure($pdo, $rateLimit['keys']);
            $pdo->commit();

            require_once __DIR__ . '/../includes/activity.php';
            logActivity(
                $pdo,
                'auth.login_blocked_ip',
                'users',
                (int)$user['id'],
                'Administrator sign-in blocked by the IP allowlist.',
                ['ip' => $ipCheck['ip']],
                ['id' => $user['id'], 'name' => $user['full_name'], 'role' => $user['role']]
            );

            respondError("This account can only be used from an approved network.", null, 403);
        }
    }

    if ($user['role'] === 'patient' && empty($user['email_verified_at'])) {
        // Password was correct: do not burn a failed-attempt slot. Surface a
        // distinct, actionable verification prompt (HTTP 200 JSON contract).
        clearLoginRateLimits($pdo, $email);
        $pdo->prepare("DELETE FROM login_attempts WHERE email = ? AND ip_address = ?")->execute([$email, $ip]);
        $pdo->commit();
        respondError(
            'Your email is not verified yet. Please check your inbox or click Resend Verification.',
            ['requires_email_verification' => true],
            200
        );
    }

    // Dentist directory entries do not have login accounts; only these three
    // authenticated roles are supported.
    if (!in_array($user['role'], ['patient', 'super-admin', 'secretary'], true)) {
        recordLoginRateLimitFailure($pdo, $rateLimit['keys']);
        $pdo->commit();
        respondError('This account type is no longer supported. Please contact the clinic.', null, 403);
    }

    if (!empty($user['archived_at'])) {
        clearLoginRateLimits($pdo, $email);
        $pdo->prepare("DELETE FROM login_attempts WHERE email = ? AND ip_address = ?")->execute([$email, $ip]);
        $pdo->commit();
        respondError('This account has been deactivated. Please contact the clinic.', null, 403);
    }

    if ($user['role'] === 'patient' && !empty($user['suspended_at'])) {
        clearLoginRateLimits($pdo, $email);
        $pdo->prepare("DELETE FROM login_attempts WHERE email = ? AND ip_address = ?")->execute([$email, $ip]);
        $pdo->commit();
        respondError('Patient access is temporarily suspended after missed appointments. Contact the clinic to request a review or appeal.', null, 403);
    }

    if ($user['role'] === 'patient') {
        // Staff failures remain in place until the second factor succeeds.
        clearLoginRateLimits($pdo, $email);
        $pdo->prepare("DELETE FROM login_attempts WHERE email = ? AND ip_address = ?")->execute([$email, $ip]);
    }
    $pdo->commit();
} catch (Throwable $e) {
    if ($pdo->inTransaction()) $pdo->rollBack();
    error_log('Login rate-limit/authentication transaction failed: ' . $e->getMessage());
    respondError("Sign-in is temporarily unavailable. Please try again.", null, 500);
}

if (in_array($user['role'], ['super-admin', 'secretary'], true)) {
    $kind = !empty($user['mfa_enabled_at']) ? 'login' : 'enroll';
    $challengeToken = brBeginMfaChallenge($user, $kind);
    respondSuccess($kind === 'login'
        ? 'Enter your authenticator code to continue.'
        : 'Set up an authenticator app to finish staff sign-in.', [
        'mfa_required' => $kind === 'login',
        'mfa_enrollment_required' => $kind === 'enroll',
        'csrf_token' => $challengeToken,
    ]);
}

if ($user) {
    $pendingBookingCiphertext = (string)($_SESSION['pending_booking_intent_enc'] ?? '');
    $pendingBookingExpires = (int)($_SESSION['pending_booking_intent_expires'] ?? 0);
    session_regenerate_id(true); // Prevent session fixation after successful authentication.
    // Drop any leftover pre-auth keys (e.g. a prior MFA challenge) so a fresh
    // login session cannot inherit them.
    $_SESSION = [];
    if ($user['role'] === 'patient' && $pendingBookingCiphertext !== '' && $pendingBookingExpires > time()) {
        $_SESSION['pending_booking_intent_enc'] = $pendingBookingCiphertext;
        $_SESSION['pending_booking_intent_expires'] = $pendingBookingExpires;
    }
    // Save session variables
    $_SESSION['user_id'] = $user['id'];
    $_SESSION['role'] = $user['role'];
    $_SESSION['full_name'] = $user['full_name'];
    $_SESSION['email'] = $user['email'];
    $_SESSION['last_activity'] = time();
    $_SESSION['csrf_token'] = bin2hex(random_bytes(32));
    $_SESSION['signed_in_at'] = brDbNow($pdo);
    // Epoch used to revoke sessions after a password change (see requireLogin).
    // It must come from the DB clock, because password_changed_at is written with
    // MySQL NOW(). Using PHP time() compares two clocks that can be hours apart
    // (PHP timezone vs server timezone), which revokes every session instantly.
    $_SESSION['password_epoch'] = brDbNow($pdo);

    // Audit the sign-in, now that the session identifies who it was.
    require_once "../includes/activity.php";
    logActivity($pdo, 'auth.login', 'users', (int)$user['id'], 'User signed in.');

    respondSuccess('Login successful', [
        'id' => $user['id'],
        'name' => $user['full_name'],
        'email' => $user['email'],
        'role' => $user['role'],
        'csrf_token' => $_SESSION['csrf_token'],
    ]);
}
?>
