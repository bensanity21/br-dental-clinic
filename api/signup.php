<?php
// api/signup.php
// Public registration: always creates a PATIENT account.
// Rate limited per IP so the form cannot be used to mass-create accounts.
header("Content-Type: application/json");
require_once "../connectdb.php";
require_once "../includes/login_rate_limit.php";
require_once "../includes/ip_request_limit.php";
require_once "../includes/email_verification.php";

const SIGNUP_MAX_PER_WINDOW = 5;    // requests per IP per hour
const SIGNUP_WINDOW_MINUTES = 60;

function respond(array $payload, int $status = 200): void {
    http_response_code($status);
    echo json_encode($payload);
    exit();
}

$ip = $_SERVER['REMOTE_ADDR'] ?? '0.0.0.0';
$rateLimit = null;
try {
    $rateLimit = recordIpRequest($pdo, 'signup', $ip, SIGNUP_MAX_PER_WINDOW, SIGNUP_WINDOW_MINUTES);
} catch (Throwable $e) {
    error_log('Signup rate-limit check failed: ' . $e->getMessage());
    respond(["success" => false, "message" => "Sign-up is temporarily unavailable. Please try again.", "data" => null], 503);
}

if ($rateLimit['busy']) {
    respond(["success" => false, "message" => "Sign-up is busy right now. Please try again.", "data" => null], 503);
}
if ($rateLimit['limited']) {
    respond([
        "success" => false,
        "message" => "Too many sign-up attempts from this connection. Please try again later.",
        "data" => null,
    ], 429);
}

$signupAccepted = [
    "success" => true,
    "message" => "If this address can be registered, a verification email has been sent. Verify it within 30 minutes before signing in. If you already have an account, sign in or reset your password; you can request another verification email from the sign-in page.",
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
    $insertStmt = $pdo->prepare("INSERT INTO users (full_name, email, password_hash, role, email_verified_at) VALUES (?, ?, ?, 'patient', NULL)");
    $insertStmt->execute([$fullName, $email, $hashedPassword]);
    $newUserId = (int)$pdo->lastInsertId();
    $verificationToken = createEmailVerificationToken($pdo, $newUserId);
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

try {
    $emailDelivery = sendEmailVerification($email, $verificationToken);
    if ($emailDelivery !== 'sent') {
        error_log('Signup verification email was not accepted by SMTP.');
    }
} catch (Throwable $e) {
    // The account remains pending and can use the public resend flow. Never log
    // the raw token or the generated verification URL.
    error_log('Signup verification email could not be issued.');
}

require_once "../includes/activity.php";
logActivity(
    $pdo,
    'user.signup',
    'users',
    $newUserId,
    'New patient account awaiting email verification.',
    null,
    ['id' => $newUserId, 'name' => 'Patient', 'role' => 'patient']
);

respond($signupAccepted, 200);
