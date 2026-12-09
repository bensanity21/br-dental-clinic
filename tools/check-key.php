<?php
/**
 * tools/check-key.php - prove the configured key still decrypts live data.
 *
 * Run this:
 *   - before moving the key anywhere, to establish a baseline
 *   - after restoring a backup on another machine, to prove the key matches
 *
 * It is READ-ONLY. It decrypts all current v2 values in encrypted columns and reports how
 * many succeed. It never prints a plaintext value or the key.
 *
 * Usage:
 *   php tools/check-key.php
 *   DB_NAME=clinic_restored php tools/check-key.php
 */

if (PHP_SAPI !== 'cli') {
    http_response_code(404);
    exit;
}

require_once __DIR__ . '/../config/config.php';
require_once __DIR__ . '/../includes/db.php';
require_once __DIR__ . '/../includes/encrypt.php';

$checks = [
    ['users',              'phone_number',            'AES-GCM'],
    ['users',              'home_address',            'AES-GCM'],
    ['users',              'date_of_birth',           'AES-GCM'],
    ['users',              'emergency_contact',       'AES-GCM'],
    ['users',              'emergency_contact_phone', 'AES-GCM'],
    ['dentists',           'phone_number',            'AES-GCM'],
    ['appointments',       'notes',                   'AES-GCM'],
    ['dental_records',     'clinical_notes',          'AES-GCM'],
    ['dental_records',     'patient_contact',         'AES-GCM'],
];

echo "Encryption key check\n";
echo str_repeat('=', 62) . "\n";
printf("  Database : %s\n", getenv('DB_NAME') ?: 'clinic');
printf("  Key      : %s... (not printed in full)\n\n", substr(ENCRYPTION_KEY, 0, 8));

$totalEncrypted = 0;
$totalOk = 0;
$problems = [];

function collectSnapshotCiphertexts(array $node, array &$values): void {
    $sensitiveKeys = ['phone_number', 'patient_contact', 'emergency_contact', 'emergency_contact_phone', 'home_address', 'date_of_birth', 'notes', 'clinical_notes', 'medical_history', 'allergies'];
    foreach ($node as $key => $value) {
        if (is_string($value) && in_array((string)$key, $sensitiveKeys, true) && str_starts_with($value, 'v2:')) {
            $values[] = $value;
        } elseif (is_array($value)) {
            collectSnapshotCiphertexts($value, $values);
        }
    }
}

foreach ($checks as [$table, $column, $label]) {
    try {
        $sql = "SELECT `$column` FROM `$table` WHERE `$column` LIKE 'v2:%' ORDER BY id";
        $rows = $pdo->query($sql)->fetchAll(PDO::FETCH_COLUMN);
    } catch (Throwable $e) {
        printf("  %-40s skipped (column missing)\n", "$table.$column");
        continue;
    }

    if (!$rows) {
        printf("  %-40s no encrypted rows yet\n", "$table.$column");
        continue;
    }

    $ok = 0;
    foreach ($rows as $value) {
        if (decryptData((string)$value) !== null) {
            $ok++;
        }
    }

    $totalEncrypted += count($rows);
    $totalOk += $ok;

    $status = $ok === count($rows) ? 'OK' : ($ok === 0 ? 'FAILED' : 'PARTIAL');
    printf("  %-40s %2d/%2d decrypted  %s\n", "$table.$column", $ok, count($rows), $status);

    if ($ok !== count($rows)) {
        $problems[] = "$table.$column: $ok of " . count($rows) . " decrypted";
    }
}

$archiveRows = $pdo->query("SELECT id, record_data FROM archives WHERE record_data LIKE '%v2:%' ORDER BY id")->fetchAll(PDO::FETCH_ASSOC);
$archiveValues = [];
foreach ($archiveRows as $row) {
    $snapshot = json_decode((string)$row['record_data'], true);
    if (!is_array($snapshot)) {
        $problems[] = 'archives.record_data: an encrypted snapshot contains invalid JSON';
        $archiveValues[] = null;
        continue;
    }
    collectSnapshotCiphertexts($snapshot, $archiveValues);
}
if ($archiveValues) {
    $ok = 0;
    foreach ($archiveValues as $value) {
        if (is_string($value) && decryptData($value) !== null) $ok++;
    }
    $totalEncrypted += count($archiveValues);
    $totalOk += $ok;
    printf("  %-40s %2d/%2d decrypted  %s\n", 'archives.record_data', $ok, count($archiveValues), $ok === count($archiveValues) ? 'OK' : 'FAILED');
    if ($ok !== count($archiveValues)) $problems[] = 'archives.record_data: encrypted snapshot values could not all be decrypted';
} else {
    printf("  %-40s no encrypted rows yet\n", 'archives.record_data');
}

echo "\n" . str_repeat('-', 62) . "\n";

if ($totalEncrypted === 0) {
    echo "No encrypted values found. Either the database is empty or nothing has\n";
    echo "been encrypted yet. Nothing to verify.\n";
    exit(0);
}

printf("  %d of %d encrypted values decrypted\n\n", $totalOk, $totalEncrypted);

if ($problems) {
    echo "\033[31mPROBLEMS FOUND\033[0m\n";
    foreach ($problems as $p) echo "  - $p\n";
    echo "\nThe configured key does not fully match this data.\n";
    echo "If you rotated the key, add the old one as 'previous_key' in\n";
    echo "config/secrets.local.php (or BR_DENTAL_ENCRYPTION_KEY_PREVIOUS) and run this again.\n";
    echo "Do NOT delete any key until this reports every row decrypting.\n";
    exit(1);
}

echo "\033[32mVERIFIED - the configured key decrypts the data in this database.\033[0m\n";
exit(0);
