<?php
// api/signup.php
// Public registration: always creates a PATIENT account.
// Rate limited per IP so the form cannot be used to mass-create accounts.
header("Content-Type: application/json");
require_once "../connectdb.php";
require_once "../includes/login_rate_limit.php";
require_once "../includes/ip_request_limit.php";
require_once "../includes/email_verification.php";
require_once "../includes/response.php";
require_once "../includes/encrypt.php";
require_once "../includes/phone.php";

const PRIVACY_POLICY_VERSION = '2026-12-01';

requireSameOriginJsonMutation();

const SIGNUP_MAX_PER_WINDOW = 5;    // requests per IP per hour
const SIGNUP_WINDOW_MINUTES = 60;

$ip = $_SERVER['REMOTE_ADDR'] ?? '0.0.0.0';
$rateLimit = null;
try {
    $rateLimit = recordIpRequest($pdo, 'signup', $ip, SIGNUP_MAX_PER_WINDOW, SIGNUP_WINDOW_MINUTES);
} catch (Throwable $e) {
    error_log('Signup rate-limit check failed: ' . $e->getMessage());
    respondError("Sign-up is temporarily unavailable. Please try again.", null, 503);
}

if ($rateLimit['busy']) {
    respondError("Sign-up is busy right now. Please try again.", null, 503);
}
if ($rateLimit['limited']) {
    respondError("Too many sign-up attempts from this connection. Please try again later.", null, 429);
}

$data = json_decode(file_get_contents("php://input"), true);
if (!is_array($data)) respondError('Invalid registration details.', null, 400);

$fullName = is_string($data['fullName'] ?? null) ? trim($data['fullName']) : '';
$emailInput = is_string($data['email'] ?? null) ? trim($data['email']) : '';
$email = filter_var($emailInput, FILTER_VALIDATE_EMAIL);
$password = $data['password'] ?? null;
$phone = is_string($data['phone_number'] ?? null) ? trim($data['phone_number']) : '';
$emergencyContact = is_string($data['emergency_contact'] ?? null) ? trim($data['emergency_contact']) : '';
$emergencyPhone = is_string($data['emergency_contact_phone'] ?? null) ? trim($data['emergency_contact_phone']) : '';
$homeAddress = is_string($data['home_address'] ?? null) ? trim($data['home_address']) : '';
$dateOfBirth = is_string($data['date_of_birth'] ?? null) ? trim($data['date_of_birth']) : '';
$privacyPolicyAccepted = ($data['privacy_policy_accepted'] ?? null) === true;

// Same response whether or not the address already exists (no account enumeration).
$signupAccepted = [
    "success" => true,
    "message" => "If registration can be completed and email delivery succeeds, a verification link will be sent. It expires in 30 minutes.",
    "data" => [
        "next" => "check_email",
        "email" => $email ?: null,
        "cooldown_seconds" => 60,
    ],
];

// ---- Validation ---------------------------------------------------------
// Minimum length is 12 everywhere (signup, change, reset, CLI, setup) so no
// path can create an account weaker than another. bcrypt silently ignores
// anything past 72 bytes, so that stays the ceiling.
const SIGNUP_MIN_PASSWORD = 12;
const SIGNUP_MAX_PASSWORD = 72;

// Field rules shared with the admin account editor (includes/account_validation.php).
// Every failing field is reported at once so the form can mark each one.
require_once "../includes/account_validation.php";
$fieldErrors = [];
$addError = static function (string $field, ?string $message) use (&$fieldErrors): void {
    if ($message !== null && !isset($fieldErrors[$field])) $fieldErrors[$field] = $message;
};
$addError('full_name', accountNameError($fullName, 'Full name', 100));
$addError('email', accountEmailError($emailInput));
$addError('phone_number', accountPhoneError($phone, 'Phone number'));
$addError('emergency_contact', accountNameError($emergencyContact, 'Emergency contact person', 150));
$addError('emergency_contact_phone', accountPhoneError($emergencyPhone, 'Emergency contact number'));
$addressLength = function_exists('mb_strlen') ? mb_strlen($homeAddress, 'UTF-8') : strlen($homeAddress);
if ($addressLength < 5 || $addressLength > 255 || preg_match('/[\x00-\x1F\x7F]/u', $homeAddress)) {
    $addError('home_address', 'Enter a complete address between 5 and 255 characters.');
}
$dobIso = null;
$addError('date_of_birth', accountDobError($dateOfBirth, $dobIso));
if (!is_string($password) || strlen($password) < SIGNUP_MIN_PASSWORD) {
    $addError('password', 'Passwords need at least ' . SIGNUP_MIN_PASSWORD . ' characters.');
} elseif (strlen($password) > SIGNUP_MAX_PASSWORD) {
    $addError('password', 'Password must not exceed 72 characters.');
}
if (!$privacyPolicyAccepted) {
    $addError('privacy_policy_accepted', 'Please agree to the Privacy Policy before creating your account.');
}
if ($fieldErrors) {
    $status = isset($fieldErrors['password']) && count($fieldErrors) === 1 ? 400 : 422;
    respondError(reset($fieldErrors), ['fields' => $fieldErrors], $status);
}
// Stored exactly as before: YYYY-MM-DD, encrypted below.
$dateOfBirth = $dobIso;

// Only refuse a password that matches the email. Common words and names are allowed.
if (strcasecmp($password, $email) === 0) {
    respondError("Your password must not be the same as your email address.", null, 422);
}

// Check if email already exists
$checkStmt = $pdo->prepare("SELECT id FROM users WHERE email = ?");
$checkStmt->execute([$email]);
if ($checkStmt->fetch()) {
    respondSuccess($signupAccepted['message'], $signupAccepted['data']);
}

// ---- Create the account -------------------------------------------------
try {
    $pdo->beginTransaction();
    $hashedPassword = password_hash($password, PASSWORD_BCRYPT);
    $phoneStored = phoneForStorage($phone);
    // Role is hard-coded: the client cannot ask for a privileged account.
    $insertStmt = $pdo->prepare("INSERT INTO users
        (full_name, email, password_hash, phone_number, phone_number_hash, emergency_contact, emergency_contact_phone, home_address, date_of_birth, role, email_verified_at, privacy_policy_version, privacy_consent_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'patient', NULL, ?, CURRENT_TIMESTAMP)");
    $insertStmt->execute([
        $fullName,
        $email,
        $hashedPassword,
        $phoneStored['cipher'],
        $phoneStored['hash'],
        encryptData($emergencyContact),
        encryptData($emergencyPhone),
        encryptData($homeAddress),
        encryptData($dateOfBirth),
        PRIVACY_POLICY_VERSION,
    ]);
    $newUserId = (int)$pdo->lastInsertId();
    require_once '../includes/patient_code.php';
    assignPatientCode($pdo, $newUserId);
    $verificationToken = createEmailVerificationToken($pdo, $newUserId);
    clearLoginRateLimits($pdo, $email);
    $pdo->commit();
} catch (Throwable $e) {
    if ($pdo->inTransaction()) $pdo->rollBack();
    // A duplicate key here means the address was registered a moment ago.
    if ($e instanceof PDOException && $e->getCode() === '23000') {
        respondSuccess($signupAccepted['message'], $signupAccepted['data']);
    }
    error_log('Signup failed: ' . $e->getMessage());
    respondError("Failed to create account in database.", null, 500);
}

try {
    $emailDelivery = sendEmailVerification($email, $verificationToken, $fullName);
    if ($emailDelivery !== 'sent') {
        error_log('Signup verification email delivery was not accepted by SMTP (status=' . $emailDelivery . ').');
    }
} catch (Throwable $e) {
    // The account remains pending and can use the public resend flow. Never log
    // the raw token or the generated verification URL.
    error_log('Signup verification email could not be issued (status=exception).');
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

respondSuccess($signupAccepted['message'], $signupAccepted['data']);
