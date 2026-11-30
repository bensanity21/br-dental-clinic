<?php
// api/signup.php
// Public registration: always creates a PATIENT account.
// Rate limited per IP so the form cannot be used to mass-create accounts.
header("Content-Type: application/json");
require_once "../connectdb.php";
require_once "../includes/login_rate_limit.php";

const SIGNUP_MAX_PER_WINDOW = 5;    // requests per IP per hour
const SIGNUP_WINDOW_MINUTES = 60;

function respond(array $payload, int $status = 200): void {
    http_response_code($status);
    echo json_encode($payload);
    exit();
}

$ip = $_SERVER['REMOTE_ADDR'] ?? '0.0.0.0';
$signupRateSecret = hex2bin(ENCRYPTION_KEY_PREVIOUS !== '' ? ENCRYPTION_KEY_PREVIOUS : ENCRYPTION_KEY);
$signupRateLock = 'br_signup_' . substr(hash_hmac('sha256', "ip\0" . $ip, $signupRateSecret), 0, 48);
$lockAcquired = false;
$rateLimited = false;
$lockBusy = false;
$rateLimitFailed = false;

// Serialize per-IP signup attempts on a MySQL advisory lock. The counter
// insert and limit check happen in the same transaction, so simultaneous
// requests cannot all pass the same count.
try {
    $pdo->beginTransaction();
    $lockStmt = $pdo->prepare('SELECT GET_LOCK(?, 5)');
    $lockStmt->execute([$signupRateLock]);
    $lockAcquired = (int)$lockStmt->fetchColumn() === 1;

    if (!$lockAcquired) {
        $pdo->rollBack();
        $lockBusy = true;
    } else {
        $pdo->prepare("DELETE FROM login_attempts
            WHERE email = 'signup' AND attempted_at < (NOW() - INTERVAL " . SIGNUP_WINDOW_MINUTES . " MINUTE)")
            ->execute();

        $countStmt = $pdo->prepare("SELECT COUNT(*) FROM login_attempts
            WHERE email = 'signup' AND ip_address = ?
              AND attempted_at > (NOW() - INTERVAL " . SIGNUP_WINDOW_MINUTES . " MINUTE)");
        $countStmt->execute([$ip]);
        $recentAttempts = (int)$countStmt->fetchColumn();

        if ($recentAttempts >= SIGNUP_MAX_PER_WINDOW) {
            $pdo->commit();
            $rateLimited = true;
        } else {
            $pdo->prepare("INSERT INTO login_attempts (email, ip_address) VALUES ('signup', ?)")
                ->execute([$ip]);
            $pdo->commit();
        }
    }
} catch (Throwable $e) {
    if ($pdo->inTransaction()) $pdo->rollBack();
    error_log('Signup rate-limit check failed: ' . $e->getMessage());
    $rateLimitFailed = true;
} finally {
    if ($lockAcquired) {
        try {
            $pdo->prepare('SELECT RELEASE_LOCK(?)')->execute([$signupRateLock]);
        } catch (Throwable $e) {
            error_log('Signup rate-limit lock release failed: ' . $e->getMessage());
        }
    }
}

if ($rateLimitFailed) {
    respond(["success" => false, "message" => "Sign-up is temporarily unavailable. Please try again.", "data" => null], 503);
}
if ($lockBusy) {
    respond(["success" => false, "message" => "Sign-up is busy right now. Please try again.", "data" => null], 503);
}
if ($rateLimited) {
    respond([
        "success" => false,
        "message" => "Too many sign-up attempts from this connection. Please try again later.",
        "data" => null,
    ], 429);
}

$signupAccepted = [
    "success" => true,
    "message" => "If this address was not already registered, your patient account is ready. If you already have an account, sign in or reset your password.",
    "data" => null,
];

$data = json_decode(file_get_contents("php://input"), true);

$fullName = trim($data['fullName'] ?? '');
$email = filter_var($data['email'] ?? '', FILTER_VALIDATE_EMAIL);
$password = $data['password'] ?? '';

// ---- Validation ---------------------------------------------------------
// Minimum length is 12 everywhere (signup, change, reset, CLI, setup) so no
// path can create an account weaker than another. bcrypt silently ignores
// anything past 72 bytes, so that stays the ceiling.
const SIGNUP_MIN_PASSWORD = 12;
const SIGNUP_MAX_PASSWORD = 72;

if (empty($fullName) || !$email || !is_string($password) || strlen($password) < SIGNUP_MIN_PASSWORD) {
    respond([
        "success" => false,
        "message" => "Please complete all fields properly. Passwords need at least " . SIGNUP_MIN_PASSWORD . " bytes.",
        "data" => null,
    ], 400);
}
if (strlen($password) > SIGNUP_MAX_PASSWORD) {
    respond(["success" => false, "message" => "Password must not exceed 72 bytes.", "data" => null], 400);
}

$nameLength = function_exists('mb_strlen') ? mb_strlen($fullName, 'UTF-8') : strlen($fullName);
if ($nameLength > 100) {
    respond(["success" => false, "message" => "Your name must be 100 characters or fewer.", "data" => null], 422);
}

// Reject the most obvious weak passwords, mirroring what the form promises.
$lowerPassword = strtolower($password);
$firstName = strtolower(explode(' ', $fullName)[0] ?? '');
if (preg_match('/^(password|12345678|qwerty|letmein|admin)/', $lowerPassword)
    || strcasecmp($password, $email) === 0
    || ($firstName !== '' && mb_strlen($firstName) >= 4 && strpos($lowerPassword, $firstName) !== false)) {
    respond([
        "success" => false,
        "message" => "Choose a stronger password. Avoid common words, your name or your email.",
        "data" => null,
    ], 422);
}

// Check if email already exists
$checkStmt = $pdo->prepare("SELECT id FROM users WHERE email = ?");
$checkStmt->execute([$email]);
if ($checkStmt->fetch()) {
    respond($signupAccepted, 200);
}

// ---- Create the account -------------------------------------------------
try {
    $pdo->beginTransaction();
    $hashedPassword = password_hash($password, PASSWORD_BCRYPT);
    // Role is hard-coded: the client cannot ask for a privileged account.
    $insertStmt = $pdo->prepare("INSERT INTO users (full_name, email, password_hash, role) VALUES (?, ?, ?, 'patient')");
    $insertStmt->execute([$fullName, $email, $hashedPassword]);
    $newUserId = (int)$pdo->lastInsertId();
    clearLoginRateLimits($pdo, $email);
    $pdo->commit();
} catch (Throwable $e) {
    if ($pdo->inTransaction()) $pdo->rollBack();
    // A duplicate key here means the address was registered a moment ago.
    if ($e instanceof PDOException && $e->getCode() === '23000') {
        respond($signupAccepted, 200);
    }
    error_log('Signup failed: ' . $e->getMessage());
    respond(["success" => false, "message" => "Failed to create account in database.", "data" => null], 500);
}

require_once "../includes/activity.php";
logActivity(
    $pdo,
    'user.signup',
    'users',
    $newUserId,
    "New patient account registered: $fullName ($email).",
    ['role' => 'patient'],
    ['id' => $newUserId, 'name' => $fullName, 'role' => 'patient']
);

respond($signupAccepted, 200);
