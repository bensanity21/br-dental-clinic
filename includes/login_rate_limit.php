<?php
// Atomic login throttling shared by the login and password-reset paths.
require_once __DIR__ . '/../config/config.php';

const LOGIN_RATE_MAX_ATTEMPTS = 5;
const LOGIN_RATE_WINDOW_MINUTES = 15;
const LOGIN_RATE_LOCK_MINUTES = 15;

/** Return keyed identifiers so email addresses and IPs are not stored here. */
function loginRateLimitKeys(string $email, string $ip): array
{
    $emailKey = strtolower(trim($email));
    // During a planned dual-key rotation, use the previous key so existing
    // counters stay addressable until the rotation window has completed.
    $rateKey = ENCRYPTION_KEY_PREVIOUS !== '' ? ENCRYPTION_KEY_PREVIOUS : ENCRYPTION_KEY;
    $secret = hex2bin($rateKey);
    $accountKey = hash_hmac('sha256', "account\0" . $emailKey, $secret);

    return [
        'account_key' => $accountKey,
        'account' => $accountKey,
        'pair' => hash_hmac('sha256', "pair\0" . $emailKey . "\0" . $ip, $secret),
    ];
}

/**
 * Create and lock the account and account+IP counters in a caller transaction.
 * The caller holds these locks until password verification and the result write
 * finish, so concurrent failures cannot all pass the same threshold check.
 */
function lockLoginRateLimits(PDO $pdo, string $email, string $ip): array
{
    if (!$pdo->inTransaction()) {
        throw new LogicException('Login rate-limit rows must be locked inside a transaction.');
    }

    $keys = loginRateLimitKeys($email, $ip);
    $upsert = $pdo->prepare("INSERT INTO login_rate_limits (scope, rate_key, account_key)
        VALUES (?, ?, ?)
        ON DUPLICATE KEY UPDATE account_key = VALUES(account_key), updated_at = CURRENT_TIMESTAMP");
    $select = $pdo->prepare("SELECT failure_count, locked_until,
            (locked_until IS NOT NULL AND locked_until > NOW()) AS is_locked,
            (locked_until IS NOT NULL AND locked_until <= NOW()) AS lock_expired,
            (window_started_at <= NOW() - INTERVAL " . LOGIN_RATE_WINDOW_MINUTES . " MINUTE) AS window_expired,
            GREATEST(0, CEIL(TIMESTAMPDIFF(SECOND, NOW(), locked_until) / 60)) AS minutes_left
        FROM login_rate_limits WHERE scope = ? AND rate_key = ? FOR UPDATE");
    $reset = $pdo->prepare('UPDATE login_rate_limits
        SET failure_count = 0, window_started_at = NOW(), locked_until = NULL
        WHERE scope = ? AND rate_key = ?');

    $rows = [];
    foreach (['account', 'pair'] as $scope) {
        $key = $keys[$scope];
        $upsert->execute([$scope, $key, $keys['account_key']]);
        $select->execute([$scope, $key]);
        $row = $select->fetch(PDO::FETCH_ASSOC);
        if (!$row) throw new RuntimeException('Login rate-limit row could not be locked.');

        if ((int)$row['is_locked'] === 1) {
            $rows[] = ['scope' => $scope, 'key' => $key, 'blocked' => true, 'minutes' => max(1, (int)$row['minutes_left'])];
            continue;
        }

        if ((int)$row['lock_expired'] === 1 || (int)$row['window_expired'] === 1) {
            $reset->execute([$scope, $key]);
            $row['failure_count'] = 0;
        }

        // A defensive recovery for inconsistent rows; the normal failure
        // writer always sets locked_until when the fifth attempt is recorded.
        if ((int)$row['failure_count'] >= LOGIN_RATE_MAX_ATTEMPTS) {
            $pdo->prepare('UPDATE login_rate_limits
                SET locked_until = DATE_ADD(NOW(), INTERVAL ' . LOGIN_RATE_LOCK_MINUTES . ' MINUTE)
                WHERE scope = ? AND rate_key = ?')->execute([$scope, $key]);
            $rows[] = ['scope' => $scope, 'key' => $key, 'blocked' => true, 'minutes' => LOGIN_RATE_LOCK_MINUTES];
            continue;
        }

        $rows[] = ['scope' => $scope, 'key' => $key, 'blocked' => false, 'minutes' => 0];
    }

    $blocked = array_values(array_filter($rows, static fn(array $row): bool => $row['blocked']));
    if ($blocked) {
        return [
            'allowed' => false,
            'retry_after' => max(array_column($blocked, 'minutes')),
            'keys' => $keys,
        ];
    }

    return ['allowed' => true, 'retry_after' => 0, 'keys' => $keys];
}

/** Record one failed verification for both locked scopes. */
function recordLoginRateLimitFailure(PDO $pdo, array $keys): void
{
    if (!$pdo->inTransaction()) {
        throw new LogicException('Login failures must be recorded inside a transaction.');
    }

    $update = $pdo->prepare('UPDATE login_rate_limits
        SET locked_until = CASE WHEN failure_count + 1 >= ?
                THEN DATE_ADD(NOW(), INTERVAL ' . LOGIN_RATE_LOCK_MINUTES . ' MINUTE)
                ELSE NULL END,
            failure_count = failure_count + 1
        WHERE scope = ? AND rate_key = ?');
    foreach (['account', 'pair'] as $scope) {
        $update->execute([LOGIN_RATE_MAX_ATTEMPTS, $scope, $keys[$scope]]);
    }
}

/** Clear all IP-specific and account-wide lockout rows after recovery/login. */
function clearLoginRateLimits(PDO $pdo, string $email): void
{
    $keys = loginRateLimitKeys($email, '');
    $pdo->prepare('DELETE FROM login_rate_limits WHERE account_key = ?')->execute([$keys['account_key']]);
}

/** Prune old hashed identifiers without retaining an unbounded attempt table. */
function pruneLoginRateLimits(PDO $pdo): void
{
    $pdo->exec('DELETE FROM login_rate_limits WHERE updated_at < (NOW() - INTERVAL 1 DAY) LIMIT 1000');
    // Clean rows from the previous limiter too; the remaining callers use this
    // table only for windows shorter than a day.
    $pdo->exec('DELETE FROM login_attempts WHERE attempted_at < (NOW() - INTERVAL 1 DAY) LIMIT 1000');
}
