<?php
// includes/mfa_recovery.php - MFA recovery-code generate / count helpers.
// Shared by enrollment (api/auth/mfa.php), settings regenerate, and CLI tools.

const MFA_RECOVERY_CODE_COUNT = 10;

/** Format a 16-character recovery code as XXXX-XXXX-XXXX-XXXX. */
function formatMfaRecoveryCode(string $plainCode): string
{
    $plainCode = strtoupper($plainCode);
    return substr($plainCode, 0, 4) . '-'
        . substr($plainCode, 4, 4) . '-'
        . substr($plainCode, 8, 4) . '-'
        . substr($plainCode, 12, 4);
}

/**
 * Replace a user's recovery codes with a fresh set.
 * Must run inside a transaction that already holds the user row lock when
 * concurrent sign-in attempts matter (settings regenerate does FOR UPDATE).
 *
 * @return string[] Plain recovery codes (shown once; never stored in clear text).
 */
function regenerateMfaRecoveryCodes(PDO $pdo, int $userId): array
{
    if (!$pdo->inTransaction()) {
        throw new LogicException('MFA recovery codes must be regenerated inside a transaction.');
    }

    $pdo->prepare('DELETE FROM mfa_recovery_codes WHERE user_id = ?')->execute([$userId]);

    $insert = $pdo->prepare('INSERT INTO mfa_recovery_codes (user_id, code_hash) VALUES (?, ?)');
    $codes = [];
    for ($i = 0; $i < MFA_RECOVERY_CODE_COUNT; $i++) {
        // New recovery codes are numeric for straightforward phone-keypad entry.
        // Existing hexadecimal codes remain valid at sign-in.
        $plain = '';
        for ($digit = 0; $digit < 16; $digit++) {
            $plain .= (string)random_int(0, 9);
        }
        $codes[] = formatMfaRecoveryCode($plain);
        $insert->execute([$userId, password_hash($plain, PASSWORD_DEFAULT)]);
    }
    return $codes;
}

/** Remaining unused recovery codes for a user. */
function countMfaRecoveryCodes(PDO $pdo, int $userId): int
{
    $stmt = $pdo->prepare('SELECT COUNT(*) FROM mfa_recovery_codes WHERE user_id = ? AND used_at IS NULL');
    $stmt->execute([$userId]);
    return (int)$stmt->fetchColumn();
}

/** True when remaining codes are low enough to prompt a regenerate. */
function mfaRecoveryCodesAreLow(int $remaining): bool
{
    return $remaining <= 3;
}
