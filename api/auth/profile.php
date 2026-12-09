<?php
// Current patient's own profile and appointment summary.
// GET: own profile | PATCH: update own patient profile fields
require_once '../../includes/auth.php';
require_once '../../includes/response.php';
require_once '../../includes/db.php';

requireLogin();
requireRole(['patient']);
$user = currentUser();
require_once '../../includes/encrypt.php';
require_once '../../includes/phone.php';

try {
    if ($_SERVER['REQUEST_METHOD'] === 'GET') {
        $stmt = $pdo->prepare('SELECT id, full_name, email, phone_number, emergency_contact, emergency_contact_phone, home_address, date_of_birth, created_at FROM users WHERE id = ? AND role = \'patient\' LIMIT 1');
        $stmt->execute([$user['id']]);
        $profile = $stmt->fetch();
        if (!$profile) respondError('Your profile could not be found.', null, 404);

        // Sensitive fields are encrypted at rest; decrypt only for the owner.
        $profile['phone_number']      = phoneForDisplay($profile['phone_number']);
        $profile['emergency_contact'] = $profile['emergency_contact'] !== null ? decryptData($profile['emergency_contact']) : null;
        $profile['emergency_contact_phone'] = $profile['emergency_contact_phone'] !== null ? decryptData($profile['emergency_contact_phone']) : null;
        $profile['home_address']      = $profile['home_address'] !== null ? decryptData($profile['home_address']) : null;
        $profile['date_of_birth']     = $profile['date_of_birth'] !== null ? decryptData($profile['date_of_birth']) : null;

        $stmt = $pdo->prepare("SELECT COUNT(*) FROM appointments WHERE patient_id = ? AND status = 'Completed'");
        $stmt->execute([$user['id']]);
        $profile['completed_appointments'] = (int)$stmt->fetchColumn();

        $stmt = $pdo->prepare("SELECT a.appointment_date, a.time_slot, a.status, s.service_name
            FROM appointments a JOIN services s ON s.id = a.service_id
            WHERE a.patient_id = ? AND a.appointment_date >= CURRENT_DATE()
              AND a.status IN ('Pending','Approved')
            ORDER BY a.appointment_date ASC, a.time_slot ASC, a.id ASC LIMIT 1");
        $stmt->execute([$user['id']]);
        $profile['next_appointment'] = $stmt->fetch() ?: null;

        header('Cache-Control: no-store, no-cache, must-revalidate, max-age=0');
        respondSuccess('Profile retrieved', $profile);
    }

    if ($_SERVER['REQUEST_METHOD'] !== 'PATCH') {
        header('Allow: GET, PATCH');
        respondError('Method not allowed.', null, 405);
    }

    $data = json_decode(file_get_contents('php://input'), true);
    $requiredFields = ['full_name', 'phone_number', 'emergency_contact', 'emergency_contact_phone', 'home_address', 'date_of_birth'];
    if (!is_array($data)) {
        respondError('Invalid profile details.', null, 400);
    }
    foreach ($requiredFields as $field) {
        if (!array_key_exists($field, $data) || !is_string($data[$field])) {
            respondError('Complete all required profile fields.', null, 400);
        }
    }
    $fullName = trim($data['full_name']);
    $phone = trim($data['phone_number']);
    $emergency = trim($data['emergency_contact']);
    $emergencyPhone = trim($data['emergency_contact_phone']);
    $address = trim($data['home_address']);
    $dob = trim($data['date_of_birth']);
    $nameLength = function_exists('mb_strlen') ? mb_strlen($fullName, 'UTF-8') : strlen($fullName);
    if ($nameLength < 2 || $nameLength > 100 || preg_match('/[\x00-\x1F\x7F]/u', $fullName)) {
        respondError('Enter a name between 2 and 100 characters.', null, 422);
    }
    $phoneDigits = preg_replace('/\D/', '', $phone);
    if (strlen($phone) > 20 || !preg_match('/^\+?[0-9 ()\-\.]{7,20}$/', $phone)
        || strlen($phoneDigits) < 7 || strlen($phoneDigits) > 15) {
        respondError('Enter a valid phone number using digits, spaces, +, parentheses, periods, or hyphens.', null, 422);
    }
    $emergencyLength = function_exists('mb_strlen') ? mb_strlen($emergency, 'UTF-8') : strlen($emergency);
    if ($emergencyLength < 2 || $emergencyLength > 150 || preg_match('/[\x00-\x1F\x7F]/u', $emergency)) {
        respondError('Enter an emergency contact name between 2 and 150 characters.', null, 422);
    }
    $emergencyPhoneDigits = preg_replace('/\D/', '', $emergencyPhone);
    if (strlen($emergencyPhone) > 20 || !preg_match('/^\+?[0-9 ()\-\.]{7,20}$/', $emergencyPhone)
        || strlen($emergencyPhoneDigits) < 7 || strlen($emergencyPhoneDigits) > 15) {
        respondError('Enter a valid emergency contact phone number.', null, 422);
    }
    $addressLength = function_exists('mb_strlen') ? mb_strlen($address, 'UTF-8') : strlen($address);
    if ($addressLength < 5 || $addressLength > 255 || preg_match('/[\x00-\x1F\x7F]/u', $address)) {
        respondError('Enter a complete address between 5 and 255 characters.', null, 422);
    }
    $parsedDob = DateTimeImmutable::createFromFormat('!Y-m-d', $dob);
    $dobErrors = DateTimeImmutable::getLastErrors();
    if (!$parsedDob || ($dobErrors !== false && ($dobErrors['warning_count'] > 0 || $dobErrors['error_count'] > 0))
        || $parsedDob->format('Y-m-d') !== $dob || $parsedDob > new DateTimeImmutable('today')) {
        respondError('Enter a valid date of birth that is not in the future.', null, 422);
    }

    $stmt = $pdo->prepare("UPDATE users SET full_name = ?, phone_number = ?, phone_number_hash = ?, emergency_contact = ?, emergency_contact_phone = ?, home_address = ?, date_of_birth = ? WHERE id = ? AND role = 'patient'");

    // The phone number is personal data, so it is encrypted at rest. A separate
    // keyed hash column keeps it searchable, because staff identify a patient by
    // name + phone when adding a clinical record. See includes/phone.php.
    $phoneStored = phoneForStorage($phone);

    $stmt->execute([
        $fullName,
        $phoneStored['cipher'],
        $phoneStored['hash'],
        encryptData($emergency),
        encryptData($emergencyPhone),
        encryptData($address),
        encryptData($dob),
        $user['id'],
    ]);
    $_SESSION['full_name'] = $fullName;
    $_SESSION['phone_number'] = $phone;

    respondSuccess('Profile updated', [
        'full_name' => $fullName,
        'phone_number' => $phone !== '' ? $phone : null,
        'emergency_contact' => $emergency,
        'emergency_contact_phone' => $emergencyPhone,
        'home_address' => $address,
        'date_of_birth' => $dob,
    ]);
} catch (Throwable $e) {
    error_log('Patient profile request failed: ' . $e->getMessage());
    respondError('We could not process your profile request. Please try again.', null, 500);
}
