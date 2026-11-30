<?php
// Atomic per-IP request counter shared by public account and recovery flows.
require_once __DIR__ . '/../config/config.php';

/**
 * Check and record one IP-scoped request while holding a MySQL advisory lock.
 * The caller must use a short, fixed bucket name (for example "signup").
 *
 * @return array{allowed:bool,limited:bool,busy:bool}
 */
function recordIpRequest(PDO $pdo, string $bucket, string $ip, int $limit, int $windowMinutes): array
{
    if (!preg_match('/^[a-z][a-z0-9_]{0,30}$/', $bucket)
        || $limit < 1 || $windowMinutes < 1 || $windowMinutes > 1440) {
        throw new InvalidArgumentException('Invalid IP rate-limit settings.');
    }

    $ip = substr($ip !== '' ? $ip : '0.0.0.0', 0, 45);
    $keyHex = ENCRYPTION_KEY_PREVIOUS !== '' ? ENCRYPTION_KEY_PREVIOUS : ENCRYPTION_KEY;
    $lockName = 'br_ip_' . substr(hash_hmac('sha256', $bucket . "\0" . $ip, hex2bin($keyHex)), 0, 58);
    $lockAcquired = false;

    try {
        $pdo->beginTransaction();
        $lock = $pdo->prepare('SELECT GET_LOCK(?, 5)');
        $lock->execute([$lockName]);
        $lockAcquired = (int)$lock->fetchColumn() === 1;

        if (!$lockAcquired) {
            $pdo->rollBack();
            return ['allowed' => false, 'limited' => false, 'busy' => true];
        }

        $window = (int)$windowMinutes;
        $pdo->prepare("DELETE FROM login_attempts
            WHERE email = ? AND attempted_at < (NOW() - INTERVAL $window MINUTE)")
            ->execute([$bucket]);

        $count = $pdo->prepare("SELECT COUNT(*) FROM login_attempts
            WHERE email = ? AND ip_address = ?
              AND attempted_at > (NOW() - INTERVAL $window MINUTE)");
        $count->execute([$bucket, $ip]);
        if ((int)$count->fetchColumn() >= $limit) {
            $pdo->commit();
            return ['allowed' => false, 'limited' => true, 'busy' => false];
        }

        $pdo->prepare('INSERT INTO login_attempts (email, ip_address) VALUES (?, ?)')
            ->execute([$bucket, $ip]);
        $pdo->commit();
        return ['allowed' => true, 'limited' => false, 'busy' => false];
    } catch (Throwable $e) {
        if ($pdo->inTransaction()) $pdo->rollBack();
        throw $e;
    } finally {
        if ($lockAcquired) {
            try {
                $pdo->prepare('SELECT RELEASE_LOCK(?)')->execute([$lockName]);
            } catch (Throwable $e) {
                error_log('IP rate-limit lock release failed.');
            }
        }
    }
}
