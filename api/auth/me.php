<?php
// api/auth/me.php - Get current logged-in user from PHP session
// GET only
require_once '../../includes/auth.php';
require_once '../../includes/response.php';
require_once '../../includes/phone.php';

// Public pages only want to know whether someone is signed in. With
// ?optional=1 a signed-out visitor gets 200 and user: null instead of a 401,
// so browsers do not log an error on every public page. The portal keeps
// calling without it and still gets 401, which sends it to the sign-in page.
if (($_GET['optional'] ?? '') === '1' && empty($_SESSION['user_id'])) {
    header('Cache-Control: no-store, no-cache, must-revalidate, max-age=0');
    respondSuccess('Not signed in', ['user' => null, 'dentist' => null]);
}
requireLogin();
try {
$user = currentUser();
if ($user['role'] === 'patient') {
    $strikes = $pdo->prepare('SELECT COUNT(*) FROM patient_no_show_strikes WHERE patient_id = ? AND revoked_at IS NULL');
    $strikes->execute([(int)$user['id']]);
    $user['active_no_show_strikes'] = (int)$strikes->fetchColumn();
}

// Clinic dentists are directory records managed by the Super Admin; they are
// not a login role. Legacy doctor sessions are rejected in requireLogin().
$dentist = null;

if (empty($_SESSION['csrf_token'])) {
    $_SESSION['csrf_token'] = bin2hex(random_bytes(32));
}
respondSuccess('Current user', ['user' => $user, 'dentist' => $dentist, 'csrf_token' => $_SESSION['csrf_token']]);
} catch (Throwable $e) {
    error_log('me failed: ' . $e->getMessage());
    if (!headers_sent()) { respondError('Something went wrong. Please try again.', null, 500); }
    exit;
}
