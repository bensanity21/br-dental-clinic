<?php
// api/auth/password-reset.php
// Request a password reset link.
//
// POST { email }
//
// Always answers with the same message, whether or not the address is
// registered or has reached its monthly sending limit, so the endpoint cannot
// be used to discover valid accounts.
// Rate limited per IP to stop the form being used to spam a mailbox.

header('Content-Type: application/json');
require_once '../../config/config.php';
require_once '../../connectdb.php';
require_once '../../includes/password_reset.php';
require_once '../../includes/ip_request_limit.php';

const RESET_REQUEST_MAX_PER_HOUR = 5;

function respond(array $payload, int $status = 200): void
{
    http_response_code($status);
    echo json_encode($payload);
    exit();
}

if (($_SERVER['REQUEST_METHOD'] ?? '') !== 'POST') {
    respond(['success' => false, 'message' => 'Method not allowed.', 'data' => null], 405);
}

// Fail before looking up an address so a missing local reset-link setting
// cannot create different responses for registered and unregistered emails.
if (!defined('APP_BASE_URL') || APP_BASE_URL === '') {
    error_log('Password reset is unavailable because APP_BASE_URL is not configured.');
    respond([
        'success' => false,
        'message' => 'Password reset is temporarily unavailable. Please contact the clinic.',
        'data' => null,
    ], 503);
}

$data  = json_decode(file_get_contents('php://input'), true) ?: [];
$email = filter_var($data['email'] ?? '', FILTER_VALIDATE_EMAIL);
$ip    = $_SERVER['REMOTE_ADDR'] ?? '0.0.0.0';

if (!$email) {
    respond(['success' => false, 'message' => 'Enter a valid email address.', 'data' => null], 400);
}

// ---- Atomic per-IP rate limit ------------------------------------------
try {
    $rateLimit = recordIpRequest($pdo, 'reset', $ip, RESET_REQUEST_MAX_PER_HOUR, 60);
} catch (Throwable $e) {
    error_log('Password reset rate-limit check failed: ' . $e->getMessage());
    respond([
        'success' => false,
        'message' => 'Password reset is temporarily unavailable. Please try again later.',
        'data' => null,
    ], 503);
}
if ($rateLimit['busy']) {
    respond([
        'success' => false,
        'message' => 'Password reset is temporarily unavailable. Please try again later.',
        'data' => null,
    ], 503);
}
if ($rateLimit['limited']) {
    respond([
        'success' => false,
        'message' => 'Too many reset requests from this connection. Please try again later.',
        'data'    => null,
    ], 429);
}

// ---- Issue the token ----------------------------------------------------
// Keep the same message for registered, unregistered, and limited addresses.
// Reset links are emailed only and are never included in the API response.
$genericReply = [
    'success' => true,
    'message' => 'If this email is registered, check your inbox for a reset link. Links expire after 5 minutes, and accounts may receive up to 3 reset links per calendar month. If you have reached the limit, try again next month.',
    'data'    => null,
];

$stmt = $pdo->prepare("SELECT id, full_name, email, role FROM users WHERE email = ? LIMIT 1");
$stmt->execute([$email]);
$user = $stmt->fetch();

if (!$user) {
    respond($genericReply);
}

prunePasswordResets($pdo);
$monthStart = passwordResetMonthStart();
$delivered = false;

try {
    $pdo->beginTransaction();
    $sentCount = lockPasswordResetMonthlyUsage($pdo, (int)$user['id'], $monthStart);

    if ($sentCount === null || $sentCount >= RESET_MAX_REQUESTS_PER_MONTH) {
        $pdo->rollBack();
        respond($genericReply);
    }

    // Token invalidation, issuance, SMTP delivery, and quota accounting are
    // serialized per account. A failed delivery rolls the transaction back,
    // preserving any previous usable link and not consuming this month's quota.
    $token = createPasswordReset($pdo, (int)$user['id'], $ip);
    $link = resetLink($token);
    $delivered = sendResetLink($user['email'], $link);

    if ($delivered) {
        recordPasswordResetLinkSent($pdo, (int)$user['id'], $monthStart);
        $pdo->commit();
    } else {
        $pdo->rollBack();
    }
} catch (Throwable $e) {
    if ($pdo->inTransaction()) $pdo->rollBack();
    error_log('Password reset request failed: ' . $e->getMessage());
    throw $e;
}

require_once '../../includes/activity.php';
logActivity(
    $pdo,
    'auth.password_reset_requested',
    'users',
    (int)$user['id'],
    'Password reset link requested.',
    ['ip' => $ip, 'email_delivered' => $delivered],
    ['id' => $user['id'], 'name' => $user['full_name'], 'role' => $user['role'] ?? 'patient']
);

respond($genericReply);
