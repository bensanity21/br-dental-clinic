<?php
// config/config.php - Application configuration & encryption key
// ============================================================
// Clinic information
define('CLINIC_NAME', 'BR Dental Clinic');
define('CLINIC_PHONE', '09066636112');
define('CLINIC_ADDRESS', '73 Nyugan Road, Paliparan 1, Dasmariñas City, Cavite');
define('CLINIC_OPERATING_DAYS', 'Monday to Saturday');
define('CLINIC_HOURS', '8:00 AM - 5:00 PM');

require_once __DIR__ . '/../includes/request_method.php';

/**
 * Read one setting: the server environment first, then the gitignored
 * config/secrets.local.php. Many shared hosts have no environment settings, so
 * the file is a full alternative there, production mode included.
 */
function brSetting(string $environmentName, string $secretsKey): string
{
    $value = getenv($environmentName);
    if ($value !== false && trim($value) !== '') return $value;
    static $secrets = null;
    if ($secrets === null) {
        $path = __DIR__ . '/secrets.local.php';
        $loaded = is_file($path) ? require $path : [];
        $secrets = is_array($loaded) ? $loaded : [];
    }
    return (string)($secrets[$secretsKey] ?? '');
}

/** 'production' on the live site, 'testing' in the test suite, else 'development'. */
function brAppEnvironment(): string
{
    return strtolower(trim(brSetting('APP_ENV', 'app_env'))) ?: 'development';
}

// Keep encryption keys out of source control. They come from the server
// environment, or from the ignored local file when the host has none.
$localSecretsPath = __DIR__ . '/secrets.local.php';
$localSecrets = is_file($localSecretsPath) ? require $localSecretsPath : [];
$clinicAlertEmail = getenv('CLINIC_ALERT_EMAIL');
if ($clinicAlertEmail === false || trim($clinicAlertEmail) === '') {
    $clinicAlertEmail = $localSecrets['clinic_alert_email'] ?? '';
}
$clinicAlertEmail = trim((string)$clinicAlertEmail);
if ($clinicAlertEmail !== '' && filter_var($clinicAlertEmail, FILTER_VALIDATE_EMAIL) === false) {
    error_log('CLINIC_ALERT_EMAIL is invalid; clinic appointment alert messages will be skipped.');
    $clinicAlertEmail = '';
}
define('CLINIC_EMAIL', $clinicAlertEmail);
$appEnvironment = brAppEnvironment();
$appBaseUrl = trim(brSetting('APP_BASE_URL', 'app_base_url'));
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
    && (!$appBaseUrlValid || $appBaseScheme !== 'https')) {
    error_log('Production APP_BASE_URL must be set to the canonical HTTPS site URL; password reset links are disabled.');
    $appBaseUrl = '';
}

// Development fallback: derive a safe base URL from the current request when
// neither env nor secrets.local.php configured one (e.g. first local clone).
// Production still requires an explicit HTTPS APP_BASE_URL (checked above).
if ($appBaseUrl === '' && $appEnvironment !== 'production' && !empty($_SERVER['HTTP_HOST'])) {
    $derived = brDeriveAppBaseUrl($_SERVER);
    $derivedParts = parse_url($derived);
    $derivedValid = is_array($derivedParts)
        && in_array(strtolower((string)($derivedParts['scheme'] ?? '')), ['http', 'https'], true)
        && !empty($derivedParts['host'])
        && !isset($derivedParts['user'])
        && !isset($derivedParts['pass'])
        && !array_key_exists('query', $derivedParts)
        && !array_key_exists('fragment', $derivedParts);
    if ($derivedValid) {
        $appBaseUrl = $derived;
    }
}
define('APP_BASE_URL', rtrim($appBaseUrl, '/'));

/**
 * Build an absolute app base URL from a web SAPI request (dev fallback only).
 * Example: SCRIPT_NAME=/brdentalclinic/api/login.php → http://localhost/brdentalclinic
 */
function brDeriveAppBaseUrl(array $server): string
{
    $host = trim((string)($server['HTTP_HOST'] ?? ''));
    if ($host === '') {
        return '';
    }
    $https = !empty($server['HTTPS']) && $server['HTTPS'] !== '' && strtolower((string)$server['HTTPS']) !== 'off';
    $trustedProxy = getenv('TRUST_PROXY_HEADERS') === '1'
        && strtolower((string)($server['HTTP_X_FORWARDED_PROTO'] ?? '')) === 'https';
    $scheme = ($https || $trustedProxy) ? 'https' : 'http';
    $script = (string)($server['SCRIPT_NAME'] ?? '');
    if ($script === '') {
        return $scheme . '://' . $host;
    }
    if (str_contains($script, '/api/')) {
        $path = (string)preg_replace('#/api/.*$#', '', $script);
    } else {
        $path = str_replace('\\', '/', dirname($script));
        if ($path === '/' || $path === '.' || $path === '\\') {
            $path = '';
        }
    }
    return $scheme . '://' . $host . $path;
}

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
    && (brSetting('DB_USER', 'db_user') === '' || brSetting('DB_PASSWORD', 'db_password') === '')) {
    throw new RuntimeException('Production database credentials must be set in the server environment or config/secrets.local.php.');
}

// Session settings
// Security vs usability tradeoff: 5 minutes is strict (good for PHI / shared
// clinic PCs). Raise to 10–15 for demos or less-frequent staff machines.
// Absolute ceiling is still 1 hour (session_handler LIFETIME_SECONDS).
define('SESSION_TIMEOUT_MINUTES', 5);
define('SESSION_NAME', 'br_dental_session');
