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
$appEnvironment = getenv('APP_ENV') ?: 'development';
$appBaseUrlEnv = getenv('APP_BASE_URL');
$appBaseUrl = ($appBaseUrlEnv !== false && trim($appBaseUrlEnv) !== '')
    ? trim($appBaseUrlEnv)
    : trim((string)($localSecrets['app_base_url'] ?? ''));
$appBaseParts = $appBaseUrl !== '' ? parse_url($appBaseUrl) : false;
$appBaseHost = is_array($appBaseParts) ? trim((string)($appBaseParts['host'] ?? ''), '[]') : '';
$appBaseScheme = is_array($appBaseParts) ? strtolower((string)($appBaseParts['scheme'] ?? '')) : '';
$appBaseHostValid = $appBaseHost !== '' && (
    strtolower($appBaseHost) === 'localhost'
    || filter_var($appBaseHost, FILTER_VALIDATE_IP) !== false
    || filter_var($appBaseHost, FILTER_VALIDATE_DOMAIN, FILTER_FLAG_HOSTNAME) !== false
);
$appBasePortValid = !is_array($appBaseParts) || !isset($appBaseParts['port'])
    || ($appBaseParts['port'] >= 1 && $appBaseParts['port'] <= 65535);
$appBaseUrlValid = is_array($appBaseParts)
    && in_array($appBaseScheme, ['http', 'https'], true)
    && $appBaseHostValid
    && $appBasePortValid
    && !isset($appBaseParts['user'])
    && !isset($appBaseParts['pass'])
    && !array_key_exists('query', $appBaseParts)
    && !array_key_exists('fragment', $appBaseParts)
    && !preg_match('/[\x00-\x20<>"\'`\\\\]/', $appBaseUrl);

if ($appBaseUrl !== '' && !$appBaseUrlValid) {
    error_log('APP_BASE_URL is invalid; password reset links are disabled until it is corrected.');
    $appBaseUrl = '';
}
if ($appEnvironment === 'production'
    && ($appBaseUrlEnv === false || trim($appBaseUrlEnv) === '' || !$appBaseUrlValid || $appBaseScheme !== 'https')) {
    error_log('Production APP_BASE_URL must be set to the canonical HTTPS site URL; password reset links are disabled.');
    $appBaseUrl = '';
}
define('APP_BASE_URL', rtrim($appBaseUrl, '/'));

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

if ($appEnvironment === 'production'
    && (!getenv('DB_USER') || getenv('DB_PASSWORD') === false || getenv('DB_PASSWORD') === '')) {
    throw new RuntimeException('Production database credentials must be supplied through server environment variables.');
}

// Session settings
define('SESSION_TIMEOUT_MINUTES', 5); // 5 minutes inactivity timeout
define('SESSION_NAME', 'br_dental_session');
