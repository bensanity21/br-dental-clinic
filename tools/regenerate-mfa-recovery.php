<?php
/**
 * tools/regenerate-mfa-recovery.php - emergency MFA recovery maintenance (CLI only).
 *
 * Static recovery codes are no longer used: staff sign in with the
 * authenticator app's time-based 6-digit code only. If the phone/app is lost,
 * reset MFA so the next sign-in starts enrollment again.
 *
 * Usage:
 *   php tools/regenerate-mfa-recovery.php admin@brdental.com --reset-mfa
 *       Clear MFA entirely so the next sign-in starts enrollment again
 *       (new setup key). Use only if the phone/app is lost.
 *
 *   php tools/regenerate-mfa-recovery.php --status
 *       Show whether MFA is enabled for each super-admin account.
 */

if (PHP_SAPI !== 'cli') {
    http_response_code(404);
    exit;
}

require_once __DIR__ . '/../includes/db.php';
require_once __DIR__ . '/../includes/activity.php';

$args = array_slice($argv, 1);
$statusOnly = in_array('--status', $args, true);
$resetMfa = in_array('--reset-mfa', $args, true);
$args = array_values(array_filter($args, static fn($a) => !in_array($a, ['--status', '--reset-mfa'], true)));

if ($statusOnly) {
    $rows = $pdo->query("
        SELECT u.id, u.email, u.mfa_enabled_at
        FROM users u
        WHERE u.role = 'super-admin'
        ORDER BY u.id
    ")->fetchAll();
    if (!$rows) {
        fwrite(STDOUT, "No super-admin accounts found.\n");
        exit(0);
    }
    fwrite(STDOUT, "Super-admin MFA status\n");
    fwrite(STDOUT, str_repeat('=', 66) . "\n");
    foreach ($rows as $row) {
        printf("  %-30s MFA %s\n", $row['email'], $row['mfa_enabled_at'] ? 'enabled' : 'NOT enabled');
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
        fwrite(STDOUT, "(new authenticator setup key).\n");
        exit(0);
    }

    $pdo->rollBack();
    fwrite(STDERR, "Recovery codes are no longer used. Staff sign in with the authenticator app's 6-digit code.\n");
    fwrite(STDERR, "If the phone/app is lost, run: php tools/regenerate-mfa-recovery.php {$email} --reset-mfa\n");
    exit(1);
} catch (Throwable $e) {
    if ($pdo->inTransaction()) $pdo->rollBack();
    fwrite(STDERR, "Failed: {$e->getMessage()}\n");
    exit(1);
}
