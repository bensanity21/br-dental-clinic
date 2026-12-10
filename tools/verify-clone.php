<?php
/**
 * tools/verify-clone.php - prove a cloned install has full feature parity.
 *
 * READ-ONLY. Checks environment, secrets, database, roles, and critical API
 * surface without changing data. Safe to run any time after setup.bat.
 *
 * Usage:
 *   php tools/verify-clone.php
 *
 * Exit codes:
 *   0 = all critical checks passed (warnings allowed)
 *   1 = at least one critical check failed
 */

if (PHP_SAPI !== 'cli') {
    http_response_code(404);
    exit;
}

$root = dirname(__DIR__);
$pass = 0;
$fail = 0;
$warn = 0;

function ok(string $msg): void
{
    global $pass;
    $pass++;
    fwrite(STDOUT, "  [OK]   $msg\n");
}

function bad(string $msg): void
{
    global $fail;
    $fail++;
    fwrite(STDOUT, "  [FAIL] $msg\n");
}

function soft(string $msg): void
{
    global $warn;
    $warn++;
    fwrite(STDOUT, "  [WARN] $msg\n");
}

fwrite(STDOUT, "BR Dental Clinic — clone verification\n");
fwrite(STDOUT, str_repeat('=', 66) . "\n");
fwrite(STDOUT, "Project: $root\n\n");

// ---------------------------------------------------------------- 1. PHP
fwrite(STDOUT, "1) PHP environment\n");
if (PHP_VERSION_ID >= 80300) {
    ok('PHP ' . PHP_VERSION);
} elseif (PHP_VERSION_ID >= 80200) {
    // App targets 8.3+ but runs on 8.2 for local clone/migration.
    soft('PHP ' . PHP_VERSION . ' — 8.3+ recommended; 8.2 is OK for local use');
} else {
    bad('PHP ' . PHP_VERSION . ' — need 8.2+ (8.3+ recommended)');
}
foreach (['pdo_mysql', 'openssl', 'mbstring'] as $ext) {
    if (extension_loaded($ext)) {
        ok("extension $ext");
    } else {
        bad("missing PHP extension: $ext");
    }
}

// ---------------------------------------------------------------- 2. Files
fwrite(STDOUT, "\n2) Required files\n");
$requiredFiles = [
    'index.html',
    'login.html',
    'admin.html',
    'user.html',
    'clinic.sql',
    'setup.bat',
    'setup-new-laptop.ps1',
    'config/config.php',
    'config/secrets.local.php',
    'includes/auth.php',
    'includes/db.php',
    'includes/mfa_recovery.php',
    'api/login.php',
    'api/signup.php',
    'api/auth/mfa.php',
    'api/auth/mfa-recovery.php',
    'api/search/global.php',
    'api/dentists/create.php',
    'scripts/portal.js',
    'scripts/modules/search.js',
    'css/portal.css',
    'css/refinements.css',
    'database/set-password.php',
];
foreach ($requiredFiles as $rel) {
    if (is_file($root . '/' . $rel)) {
        ok($rel);
    } else {
        bad("missing file: $rel");
    }
}

// ---------------------------------------------------------------- 3. Secrets
fwrite(STDOUT, "\n3) Secrets / encryption\n");
$secretsPath = $root . '/config/secrets.local.php';
if (!is_file($secretsPath)) {
    bad('config/secrets.local.php missing — run setup.bat or copy from the source PC');
} else {
    $secrets = require $secretsPath;
    if (!is_array($secrets)) {
        bad('secrets.local.php did not return an array');
        $secrets = [];
    }
    $key = (string)($secrets['current_key'] ?? '');
    if (preg_match('/^[a-f0-9]{64}$/i', $key)) {
        ok('encryption key present (64 hex chars)');
    } else {
        bad('encryption key missing or invalid');
    }
    foreach (['db_user', 'db_password', 'db_host', 'db_name'] as $k) {
        if (!empty($secrets[$k])) {
            ok("secret $k is set");
        } else {
            bad("secret $k is empty — run tools/create-db-user.php or copy secrets");
        }
    }
    if (!empty($secrets['app_base_url'])) {
        ok('app_base_url = ' . $secrets['app_base_url']);
    } else {
        soft('app_base_url not set (password-reset links may be disabled until configured)');
    }
    $smtpReady = !empty($secrets['smtp_host']) && !empty($secrets['smtp_user']) && !empty($secrets['smtp_pass']);
    if ($smtpReady) {
        ok('SMTP credentials present (email features ready)');
    } else {
        soft('SMTP not fully configured — password-reset email will not send until set');
    }
}

// ---------------------------------------------------------------- 4. Vendor
fwrite(STDOUT, "\n4) Composer vendor/\n");
if (is_file($root . '/vendor/autoload.php')) {
    ok('vendor/autoload.php (PHPMailer available)');
} else {
    soft('vendor/ missing — run: composer install (needed for email only)');
}

// ---------------------------------------------------------------- 5. Database
fwrite(STDOUT, "\n5) Database\n");
try {
    require $root . '/config/config.php';
    require $root . '/includes/db.php';
    ok('PDO connection succeeded');

    $tables = $pdo->query('SHOW TABLES')->fetchAll(PDO::FETCH_COLUMN);
    $requiredTables = [
        'users', 'appointments', 'dental_records', 'dentists', 'services',
        'sessions', 'notifications', 'activity_logs', 'archives',
        'password_resets', 'email_verifications', 'pending_patient_signups', 'mfa_recovery_codes',
        'login_rate_limits', 'admin_ip_allowlist', 'clinic_settings',
        'clinic_schedules', 'dentist_availability', 'follow_up_tasks',
    ];
    foreach ($requiredTables as $t) {
        if (in_array($t, $tables, true)) {
            ok("table $t");
        } else {
            bad("missing table: $t (re-import clinic.sql or restore backup)");
        }
    }

    // Roles must be patient + super-admin only (doctor login removed).
    $roles = $pdo->query('SELECT DISTINCT role FROM users')->fetchAll(PDO::FETCH_COLUMN);
    sort($roles);
    $roleStr = implode(', ', $roles);
    if ($roles === [] ) {
        soft('no users in database yet');
    } elseif (array_diff($roles, ['patient', 'super-admin']) === []) {
        ok("login roles are only: $roleStr");
    } else {
        bad("unexpected roles present: $roleStr (doctor login should be removed)");
    }

    $adminCount = (int)$pdo->query("SELECT COUNT(*) FROM users WHERE role='super-admin'")->fetchColumn();
    if ($adminCount >= 1) {
        $hash = (string)$pdo->query("SELECT password_hash FROM users WHERE role='super-admin' LIMIT 1")->fetchColumn();
        if ($hash === 'CHANGE_ME' || $hash === '') {
            bad('Super Admin has no usable password — run database/set-password.php');
        } else {
            ok("Super Admin account present (password hash set)");
        }
    } else {
        bad('no Super Admin account — import clinic.sql');
    }

    $patientCount = (int)$pdo->query("SELECT COUNT(*) FROM users WHERE role='patient'")->fetchColumn();
    $apptCount = (int)$pdo->query('SELECT COUNT(*) FROM appointments')->fetchColumn();
    $dentistCount = (int)$pdo->query('SELECT COUNT(*) FROM dentists')->fetchColumn();
    $serviceCount = (int)$pdo->query('SELECT COUNT(*) FROM services')->fetchColumn();
    ok("counts: patients=$patientCount appointments=$apptCount dentists=$dentistCount services=$serviceCount");

    if ($dentistCount === 0) {
        soft('no dentists in directory — add via Admin → Availability → Add dentist');
    }
    if ($serviceCount === 0) {
        soft('no services — add via Admin → Services');
    }

    // Feature: MFA recovery regenerate helper table usable
    $recovery = (int)$pdo->query('SELECT COUNT(*) FROM mfa_recovery_codes')->fetchColumn();
    ok("mfa_recovery_codes rows: $recovery");

} catch (Throwable $e) {
    bad('database check failed: ' . $e->getMessage());
}

// ---------------------------------------------------------------- 6. Apache
fwrite(STDOUT, "\n6) Web server (port 80)\n");
$ctx = stream_context_create(['http' => ['timeout' => 2, 'ignore_errors' => true]]);
$home = @file_get_contents('http://127.0.0.1/brdentalclinic/', false, $ctx);
if ($home !== false && strlen($home) > 100) {
    ok('GET /brdentalclinic/ responded');
} else {
    soft('could not fetch http://127.0.0.1/brdentalclinic/ — is Apache started? folder name brdentalclinic?');
}
$login = @file_get_contents('http://127.0.0.1/brdentalclinic/login', false, $ctx);
if ($login !== false && stripos($login, 'signin-form') !== false) {
    ok('clean /login route served with sign-in form');
} else {
    soft('clean /login route not reachable or unexpected content');
}

// ---------------------------------------------------------------- Summary
fwrite(STDOUT, "\n" . str_repeat('=', 66) . "\n");
fwrite(STDOUT, "RESULT: $pass OK, $fail FAIL, $warn WARN\n");
if ($fail > 0) {
    fwrite(STDOUT, "\nCritical problems remain. Fix FAIL items, then re-run:\n");
    fwrite(STDOUT, "  php tools/verify-clone.php\n");
    fwrite(STDOUT, "\nTypical fixes:\n");
    fwrite(STDOUT, "  - setup.bat                     (secrets + clinic.sql)\n");
    fwrite(STDOUT, "  - copy config/secrets.local.php from the source PC\n");
    fwrite(STDOUT, "  - copy backups\\*.sql and import if restoring live data\n");
    fwrite(STDOUT, "  - database/set-password.php admin@brdental.com --generate\n");
    fwrite(STDOUT, "  - composer install\n");
    fwrite(STDOUT, "  - Start Apache + MySQL in XAMPP\n");
    exit(1);
}
fwrite(STDOUT, "\nClone looks complete. Next: open http://localhost/brdentalclinic/login\n");
fwrite(STDOUT, "and sign in as Super Admin, then walk through the feature checklist in\n");
fwrite(STDOUT, "docs/MIGRATION.md.\n");
exit(0);
