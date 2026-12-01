<?php
if (PHP_SAPI !== 'cli') {
    http_response_code(404);
    exit;
}
/** Test-only helpers for isolating SMTP settings from local developer secrets. */

function smtpTestEnvironment(): array
{
    $values = [];
    foreach (['SMTP_HOST', 'SMTP_PORT', 'SMTP_SECURE', 'SMTP_USER', 'SMTP_PASS', 'SMTP_FROM', 'SMTP_FROM_NAME'] as $name) {
        $values[$name] = getenv($name);
    }
    return $values;
}

function restoreSmtpTestEnvironment(array $values): void
{
    foreach ($values as $name => $value) {
        if ($value === false) {
            putenv($name);
        } else {
            putenv($name . '=' . $value);
        }
    }
}

/** Temporarily hide local mail settings while exercising the no-host path. */
function withoutLocalSmtpSettings(callable $test): mixed
{
    $environment = smtpTestEnvironment();
    $secretsPath = dirname(__DIR__, 2) . '/config/secrets.local.php';
    $backupPath = $secretsPath . '.smtp-test-' . bin2hex(random_bytes(8));
    $secretsMoved = false;

    foreach ($environment as $name => $_value) {
        putenv($name);
    }

    try {
        if (is_file($secretsPath)) {
            if (!rename($secretsPath, $backupPath)) {
                throw new RuntimeException('Could not temporarily isolate local SMTP settings.');
            }
            $secretsMoved = true;
        }

        return $test();
    } finally {
        if ($secretsMoved && !rename($backupPath, $secretsPath)) {
            throw new RuntimeException('Could not restore config/secrets.local.php after the SMTP test.');
        }
        restoreSmtpTestEnvironment($environment);
    }
}
