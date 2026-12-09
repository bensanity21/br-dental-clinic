<?php
// Run from CLI after migrate-secretary-transactions.sql.
// Supply the initial password through SECRETARY_INITIAL_PASSWORD so it is never
// committed to source or printed into the terminal.
if (PHP_SAPI !== 'cli') {
    http_response_code(404);
    exit;
}

require_once __DIR__ . '/../includes/db.php';

$email = 'secretary@brdental.com';
$password = getenv('SECRETARY_INITIAL_PASSWORD');
if (!is_string($password) || strlen($password) < 12 || strlen($password) > 72) {
    fwrite(STDERR, "Set SECRETARY_INITIAL_PASSWORD to the provided initial password (12-72 bytes), then rerun.\n");
    exit(1);
}

$existing = $pdo->prepare('SELECT id, role FROM users WHERE email = ? LIMIT 1');
$existing->execute([$email]);
$account = $existing->fetch(PDO::FETCH_ASSOC);
if ($account) {
    if ($account['role'] !== 'secretary') {
        fwrite(STDERR, "That email already belongs to a different role; no changes were made.\n");
        exit(1);
    }
    echo "Secretary account already exists; no changes made.\n";
    exit(0);
}

$hash = password_hash($password, PASSWORD_DEFAULT);
if ($hash === false) {
    fwrite(STDERR, "Could not hash the initial password.\n");
    exit(1);
}

try {
    $stmt = $pdo->prepare("INSERT INTO users (full_name, email, password_hash, role, email_verified_at)
        VALUES ('Clinic Secretary', ?, ?, 'secretary', NOW())");
    $stmt->execute([$email, $hash]);
    echo "Secretary account created. Change its password after first sign-in.\n";
} catch (PDOException $e) {
    if ($e->getCode() === '23000') {
        echo "Secretary account already exists; no duplicate was created.\n";
        exit(0);
    }
    throw $e;
}
