<?php
// api/users/create.php - Create a Patient account (super-admin only)
// Role 'super-admin' and the legacy 'doctor' role are NOT allowed here.
// Clinic dentists are directory rows in `dentists` (no login account).
// POST: { full_name, email, password, role: 'patient', phone_number }
require_once '../../includes/auth.php';
require_once '../../includes/response.php';
require_once '../../includes/db.php';
require_once '../../includes/activity.php';
require_once '../../includes/encrypt.php';
require_once '../../includes/login_rate_limit.php';

requireLogin();
requireRole(['super-admin']);

$data = json_decode(file_get_contents('php://input'), true);

$fullName = trim($data['full_name'] ?? '');
$email = filter_var($data['email'] ?? '', FILTER_VALIDATE_EMAIL);
$password = $data['password'] ?? '';
$role = $data['role'] ?? 'patient';
$phone = trim($data['phone_number'] ?? '');

// Security: only patient login accounts can be created from this form.
if ($role !== 'patient') {
    respondError('Invalid role. Only patient accounts can be created here. Clinic dentists are managed on the Availability page.', null, 400);
}
if (!$fullName || !$email || !is_string($password) || $password === '') {
    respondError('Full name, valid email, and password are required.', null, 400);
}
if (strlen($password) < 12) {
    respondError('Password must be at least 12 characters.', null, 400);
}
if (strlen($password) > 72) {
    respondError('Password must not exceed 72 characters.', null, 400);
}

// Email uniqueness
$chk = $pdo->prepare('SELECT id FROM users WHERE email = ?');
$chk->execute([$email]);
if ($chk->fetch()) { respondError('Email already registered.', null, 409); }
$pending = $pdo->prepare('SELECT id FROM pending_patient_signups WHERE email = ? LIMIT 1');
$pending->execute([$email]);
if ($pending->fetch()) { respondError('Email already registered.', null, 409); }

$hash = password_hash($password, PASSWORD_BCRYPT);

// Encrypt the phone number at rest and keep a keyed index for matching.
require_once '../../includes/phone.php';
$phoneStored = phoneForStorage($phone);

$pdo->beginTransaction();
try {
    $stmt = $pdo->prepare('INSERT INTO users (full_name, email, password_hash, phone_number, phone_number_hash, role) VALUES (?, ?, ?, ?, ?, ?)');
    $stmt->execute([$fullName, $email, $hash, $phoneStored['cipher'], $phoneStored['hash'], 'patient']);
    $userId = $pdo->lastInsertId();
    require_once '../../includes/patient_code.php';
    $patientCode = assignPatientCode($pdo, (int)$userId);
    clearLoginRateLimits($pdo, $email);
    $pdo->commit();
} catch (Exception $e) {
    $pdo->rollBack();
    respondError('Failed to create account.', null, 500);
}

logActivity($pdo, 'user.create', 'users', $userId,
    'User account created.',
    ['role' => 'patient']);

respondSuccess('Patient account created successfully', ['user_id' => $userId, 'role' => 'patient', 'patient_code' => $patientCode], 201);
