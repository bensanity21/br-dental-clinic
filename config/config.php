<?php
// config/config.php - Application configuration & encryption key
// ============================================================
// Clinic information
define('CLINIC_NAME', 'BR Dental Clinic');
define('CLINIC_PHONE', '09066636112');
define('CLINIC_ADDRESS', '73 Nyugan Road, Paliparan 1, Dasmariñas City, Cavite');
define('CLINIC_EMAIL', 'admin@brdental.com');
define('CLINIC_OPERATING_DAYS', 'Monday to Saturday');
define('CLINIC_HOURS', '8:00 AM - 5:00 PM');

// Keep encryption keys out of source control. Production should provide these
// through the server environment; XAMPP development can use the ignored local file.
$localSecretsPath = __DIR__ . '/secrets.local.php';
$localSecrets = is_file($localSecretsPath) ? require $localSecretsPath : [];
$currentEncryptionKey = getenv('BR_DENTAL_ENCRYPTION_KEY') ?: ($localSecrets['current_key'] ?? '');
$previousEncryptionKey = getenv('BR_DENTAL_ENCRYPTION_KEY_PREVIOUS');
if ($previousEncryptionKey === false || trim($previousEncryptionKey) === '') {
    $previousEncryptionKey = $localSecrets['previous_key'] ?? '';
}
if (!preg_match('/^[a-f0-9]{64}$/i', $currentEncryptionKey)) {
    throw new RuntimeException('A 32-byte BR Dental encryption key must be configured outside source control.');
}
if ($previousEncryptionKey !== '' && !preg_match('/^[a-f0-9]{64}$/i', $previousEncryptionKey)) {
    throw new RuntimeException('The previous BR Dental encryption key is invalid.');
}
define('ENCRYPTION_KEY', $currentEncryptionKey);
define('ENCRYPTION_KEY_PREVIOUS', $previousEncryptionKey);
define('ENCRYPTION_KEY_CANDIDATES', array_values(array_unique(array_filter([
    ENCRYPTION_KEY,
    ENCRYPTION_KEY_PREVIOUS,
]))));

if ((getenv('APP_ENV') ?: 'development') === 'production'
    && (!getenv('DB_USER') || getenv('DB_PASSWORD') === false || getenv('DB_PASSWORD') === '')) {
    throw new RuntimeException('Production database credentials must be supplied through server environment variables.');
}
if ((getenv('APP_ENV') ?: 'development') === 'production') {
    $appBaseUrl = getenv('APP_BASE_URL') ?: '';
    $appBaseParts = parse_url($appBaseUrl);
    if (!$appBaseParts || strtolower((string)($appBaseParts['scheme'] ?? '')) !== 'https'
        || empty($appBaseParts['host']) || isset($appBaseParts['user']) || isset($appBaseParts['pass'])
        || isset($appBaseParts['query']) || isset($appBaseParts['fragment'])) {
        throw new RuntimeException('Production requires APP_BASE_URL set to the canonical HTTPS site URL.');
    }
}

// Session settings
define('SESSION_TIMEOUT_MINUTES', 5); // 5 minutes inactivity timeout
define('SESSION_NAME', 'br_dental_session');
