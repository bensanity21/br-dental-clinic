<?php
require __DIR__ . '/config/config.php';
require __DIR__ . '/includes/db.php';

$email = 'admin@brdental.com';
$tries = [
    'brdentalclinic2026',
    'brdentalclinic2026!',
    'Admin123!',
    'password',
    'admin',
];

$stmt = $pdo->prepare('SELECT id, email, role, password_hash, email_verified_at, mfa_enabled_at, password_changed_at FROM users WHERE email = ?');
$stmt->execute([$email]);
$user = $stmt->fetch();
if (!$user) {
    echo "NO user row for {$email}\n";
    // list admins
    foreach ($pdo->query("SELECT id,email,role FROM users WHERE role LIKE '%admin%'") as $r) {
        echo "  admin-ish: {$r['email']} role={$r['role']}\n";
    }
    exit(0);
}
echo "id={$user['id']} role={$user['role']}\n";
echo "hash_prefix=" . substr((string)$user['password_hash'], 0, 7) . " len=" . strlen((string)$user['password_hash']) . "\n";
echo "verified_at=" . var_export($user['email_verified_at'], true) . "\n";
echo "mfa=" . var_export($user['mfa_enabled_at'], true) . "\n";

foreach ($tries as $p) {
    $ok = password_verify($p, (string)$user['password_hash']);
    echo ($ok ? 'MATCH' : 'no   ') . "  {$p}\n";
}

// rate limit rows
try {
    $n = $pdo->query('SELECT COUNT(*) c FROM login_attempts')->fetch()['c'];
    echo "login_attempts rows={$n}\n";
    foreach ($pdo->query('SELECT email_key, fail_count, locked_until FROM login_attempts ORDER BY id DESC LIMIT 10') as $r) {
        echo "  attempt fail={$r['fail_count']} locked_until=" . var_export($r['locked_until'], true) . "\n";
    }
} catch (Throwable $e) {
    echo "login_attempts: " . $e->getMessage() . "\n";
}
