<?php
/**
 * tools/regenerate-mfa-recovery.php - emergency MFA recovery maintenance (CLI only).
 *
 * Use when recovery codes are exhausted or lost while the authenticator still works,
 * or (with --reset-mfa) when both authenticator and recovery codes are gone.
 *
 * Usage:
 *   php tools/regenerate-mfa-recovery.php admin@brdental.com
 *       Regenerate 10 recovery codes (requires DB access only).
 *
 *   php tools/regenerate-mfa-recovery.php admin@brdental.com --reset-mfa
 *       Clear MFA entirely so the next sign-in starts enrollment again
 *       (new setup key + new recovery codes). Use only if the phone/app is lost.
 *
 *   php tools/regenerate-mfa-recovery.php --status
 *       Show remaining recovery codes for all super-admin accounts.
 *
 * Plain codes are printed once. Never commit them or paste them into chat logs.
 */

if (PHP_SAPI !== 'cli') {
    http_response_code(404);
    exit;
}

require_once __DIR__ . '/../includes/db.php';
require_once __DIR__ . '/../includes/mfa_recovery.php';
require_once __DIR__ . '/../includes/activity.php';

$args = array_slice($argv, 1);
$statusOnly = in_array('--status', $args, true);
$resetMfa = in_array('--reset-mfa', $args, true);
$args = array_values(array_filter($args, static fn($a) => !in_array($a, ['--status', '--reset-mfa'], true)));

if ($statusOnly) {
    $rows = $pdo->query("
        SELECT u.id, u.email, u.mfa_enabled_at,
               COALESCE(SUM(r.used_at IS NULL), 0) AS remaining,
               COUNT(r.id) AS total_rows
        FROM users u
        LEFT JOIN mfa_recovery_codes r ON r.user_id = u.id
        WHERE u.role = 'super-admin'
        GROUP BY u.id, u.email, u.mfa_enabled_at
        ORDER BY u.id
    ")->fetchAll();
    if (!$rows) {
        fwrite(STDOUT, "No super-admin accounts found.\n");
        exit(0);
    }
    fwrite(STDOUT, "Super-admin MFA recovery status\n");
    fwrite(STDOUT, str_repeat('=', 66) . "\n");
    foreach ($rows as $row) {
        $mfa = $row['mfa_enabled_at'] ? 'enabled' : 'NOT enabled';
        $remaining = (int)$row['remaining'];
        $flag = $mfa === 'enabled' && $remaining === 0 ? '  ** EXHAUSTED **'
            : ($mfa === 'enabled' && $remaining <= 3 ? '  ** LOW **' : '');
        printf("  %-30s MFA %-12s remaining=%d%s\n", $row['email'], $mfa, $remaining, $flag);
    }
    exit(0);
}

$email = filter_var($args[0] ?? '', FILTER_VALIDATE_EMAIL);
if (!$email) {
    fwrite(STDERR, "usage: php tools/regenerate-mfa-recovery.php <email> [--reset-mfa]\n");
    fwrite(STDERR, "       php tools/regenerate-mfa-recovery.php --status\n");
    exit(1);
}

$stmt = $pdo->prepare("SELECT id, full_name, email, role, mfa_enabled_at FROM users WHERE email = ? LIMIT 1");
$stmt->execute([$email]);
$user = $stmt->fetch();
if (!$user) {
    fwrite(STDERR, "No account with that email address.\n");
    exit(1);
}
if ($user['role'] !== 'super-admin') {
    fwrite(STDERR, "This tool only manages super-admin MFA (role={$user['role']}).\n");
    exit(1);
}

try {
    $pdo->beginTransaction();

    if ($resetMfa) {
        $stmt = $pdo->prepare('SELECT id FROM users WHERE id = ? FOR UPDATE');
        $stmt->execute([(int)$user['id']]);
        if (!$stmt->fetch()) throw new RuntimeException('User row lock failed.');

        $pdo->prepare('UPDATE users SET mfa_totp_secret = NULL, mfa_enabled_at = NULL, mfa_last_used_step = NULL WHERE id = ?')
            ->execute([(int)$user['id']]);
        $pdo->prepare('DELETE FROM mfa_recovery_codes WHERE user_id = ?')->execute([(int)$user['id']]);
        $pdo->commit();

        logActivity($pdo, 'auth.mfa_reset_cli', 'users', (int)$user['id'],
            'Administrator MFA reset from CLI (recovery codes and authenticator cleared).',
            null,
            ['id' => $user['id'], 'name' => $user['full_name'], 'role' => 'super-admin']);

        fwrite(STDOUT, "MFA was cleared for {$email}.\n");
        fwrite(STDOUT, "Next browser sign-in will require setting up MFA again\n");
        fwrite(STDOUT, "(new authenticator setup key + 10 new recovery codes).\n");
        exit(0);
    }

    if (empty($user['mfa_enabled_at'])) {
        $pdo->rollBack();
        fwrite(STDERR, "MFA is not enabled for {$email}. Sign in once to enroll first.\n");
        exit(1);
    }

    $stmt = $pdo->prepare('SELECT id FROM users WHERE id = ? FOR UPDATE');
    $stmt->execute([(int)$user['id']]);
    if (!$stmt->fetch()) throw new RuntimeException('User row lock failed.');

    $codes = regenerateMfaRecoveryCodes($pdo, (int)$user['id']);
    $pdo->commit();

    logActivity($pdo, 'auth.mfa_recovery_regenerated_cli', 'users', (int)$user['id'],
        'Administrator regenerated MFA recovery codes from CLI.',
        ['remaining' => countMfaRecoveryCodes($pdo, (int)$user['id'])],
        ['id' => $user['id'], 'name' => $user['full_name'], 'role' => 'super-admin']);

    fwrite(STDOUT, "Generated " . count($codes) . " new recovery codes for {$email}.\n");
    fwrite(STDOUT, "Previous unused recovery codes no longer work.\n");
    fwrite(STDOUT, "The authenticator app is unchanged.\n\n");
    fwrite(STDOUT, "SAVE THESE NOW (shown once):\n");
    fwrite(STDOUT, str_repeat('-', 40) . "\n");
    foreach ($codes as $code) {
        fwrite(STDOUT, "  {$code}\n");
    }
    fwrite(STDOUT, str_repeat('-', 40) . "\n");
    exit(0);
} catch (Throwable $e) {
    if ($pdo->inTransaction()) $pdo->rollBack();
    fwrite(STDERR, "Failed: {$e->getMessage()}\n");
    exit(1);
}
