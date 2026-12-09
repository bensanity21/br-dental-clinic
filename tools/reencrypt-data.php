<?php
// Re-encrypt v2 sensitive fields with the active key during a planned rotation.
if (PHP_SAPI !== 'cli') {
    http_response_code(404);
    exit;
}

require_once __DIR__ . '/../config/config.php';
require_once __DIR__ . '/../includes/db.php';
require_once __DIR__ . '/../includes/encrypt.php';
require_once __DIR__ . '/../includes/phone.php';

$args = array_slice($argv, 1);
$apply = in_array('--apply', $args, true);
if (array_diff($args, ['--apply', '--dry-run']) || ($apply && in_array('--dry-run', $args, true))) {
    fwrite(STDERR, "Usage: php tools/reencrypt-data.php [--dry-run|--apply]\n");
    exit(2);
}
if (ENCRYPTION_KEY_PREVIOUS === '' || hash_equals(ENCRYPTION_KEY, ENCRYPTION_KEY_PREVIOUS)) {
    fwrite(STDERR, "Configure the old key as ENCRYPTION_KEY_PREVIOUS before re-encrypting.\n");
    exit(1);
}

/** Add one field to the in-memory plan without printing its contents. */
function addReencryptPlan(array &$plan, string $table, string $column, array $row, ?string $hashColumn = null, bool $phone = false): void {
    $stored = (string)$row[$column];
    if (!str_starts_with($stored, 'v2:')) return;
    $plain = $phone ? phoneForDisplay($stored) : decryptData($stored);
    if ($plain === null) {
        throw new RuntimeException("Unreadable ciphertext at {$table} #{$row['id']} {$column}.");
    }
    $entry = [
        'table' => $table,
        'column' => $column,
        'id' => (int)$row['id'],
        'old' => $stored,
        'plain' => $plain,
        'new' => encryptData($plain),
    ];
    if ($hashColumn !== null) {
        $entry['hash_column'] = $hashColumn;
        $entry['hash'] = phoneBlindIndex($plain);
    }
    $plan[] = $entry;
}

/** Re-encrypt known encrypted values inside archived JSON snapshots. */
function reencryptArchiveNode(array &$node, int &$changed): void {
    $encryptedKeys = [
        'phone_number', 'patient_contact', 'emergency_contact', 'emergency_contact_phone', 'home_address',
        'date_of_birth', 'notes', 'clinical_notes', 'medical_history', 'allergies',
    ];
    foreach ($node as $key => &$value) {
        if (is_string($value) && in_array((string)$key, $encryptedKeys, true) && str_starts_with($value, 'v2:')) {
            $plain = in_array((string)$key, ['phone_number', 'patient_contact'], true)
                ? phoneForDisplay($value)
                : decryptData($value);
            if ($plain === null) throw new RuntimeException('An archived encrypted value could not be decrypted.');
            $value = encryptData($plain);
            if ($key === 'phone_number' && array_key_exists('phone_number_hash', $node)) {
                $node['phone_number_hash'] = phoneBlindIndex($plain);
            } elseif ($key === 'patient_contact' && array_key_exists('patient_contact_index', $node)) {
                $node['patient_contact_index'] = phoneBlindIndex($plain);
            }
            $changed++;
        } elseif (is_array($value)) {
            reencryptArchiveNode($value, $changed);
        }
    }
    unset($value);
}

$plan = [];
try {
    $fields = [
        ['users', 'phone_number', 'phone_number_hash', true],
        ['users', 'emergency_contact', null, false],
        ['users', 'emergency_contact_phone', null, false],
        ['users', 'home_address', null, false],
        ['users', 'date_of_birth', null, false],
        ['dentists', 'phone_number', null, true],
        ['appointments', 'notes', null, false],
        ['dental_records', 'patient_contact', 'patient_contact_index', true],
        ['dental_records', 'clinical_notes', null, false],
    ];
    foreach ($fields as [$table, $column, $hashColumn, $phone]) {
        $stmt = $pdo->query("SELECT id, `$column` FROM `$table` WHERE `$column` LIKE 'v2:%' ORDER BY id");
        foreach ($stmt->fetchAll(PDO::FETCH_ASSOC) as $row) {
            addReencryptPlan($plan, $table, $column, $row, $hashColumn, $phone);
        }
    }

    $archiveRows = $pdo->query("SELECT id, record_data FROM archives WHERE record_data LIKE '%v2:%' ORDER BY id")->fetchAll(PDO::FETCH_ASSOC);
    $archiveChanged = 0;
    foreach ($archiveRows as $row) {
        $snapshot = json_decode((string)$row['record_data'], true);
        if (!is_array($snapshot)) throw new RuntimeException("Archive #{$row['id']} contains invalid JSON.");
        $changed = 0;
        reencryptArchiveNode($snapshot, $changed);
        if ($changed === 0) continue;
        $encoded = json_encode($snapshot, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES);
        if ($encoded === false) throw new RuntimeException("Archive #{$row['id']} could not be encoded.");
        $plan[] = [
            'table' => 'archives', 'column' => 'record_data', 'id' => (int)$row['id'],
            'old' => (string)$row['record_data'], 'new' => $encoded, 'archive' => true,
        ];
        $archiveChanged += $changed;
    }
} catch (Throwable $e) {
    fwrite(STDERR, "Re-encryption preflight failed: " . $e->getMessage() . "\nNo database changes were made.\n");
    exit(1);
}

printf("Sensitive fields planned : %d\n", count($plan));
printf("Archive values included  : %d\n", $archiveChanged);
if (!$plan) {
    echo "No v2 values found. Nothing to re-encrypt.\n";
    exit(0);
}
if (!$apply) {
    echo "DRY RUN: no values changed. Back up the database, then rerun with --apply.\n";
    exit(0);
}

try {
    $pdo->beginTransaction();
    foreach ($plan as $entry) {
        if (!empty($entry['archive'])) {
            $stmt = $pdo->prepare('UPDATE archives SET record_data = ? WHERE id = ? AND record_data = ?');
            $stmt->execute([$entry['new'], $entry['id'], $entry['old']]);
        } elseif (isset($entry['hash_column'])) {
            $sql = "UPDATE `{$entry['table']}` SET `{$entry['column']}` = ?, `{$entry['hash_column']}` = ? WHERE id = ? AND `{$entry['column']}` = ?";
            $stmt = $pdo->prepare($sql);
            $stmt->execute([$entry['new'], $entry['hash'], $entry['id'], $entry['old']]);
        } else {
            $sql = "UPDATE `{$entry['table']}` SET `{$entry['column']}` = ? WHERE id = ? AND `{$entry['column']}` = ?";
            $stmt = $pdo->prepare($sql);
            $stmt->execute([$entry['new'], $entry['id'], $entry['old']]);
        }
        if ($stmt->rowCount() !== 1) {
            throw new RuntimeException("A row changed during re-encryption ({$entry['table']} #{$entry['id']}).");
        }

        if (empty($entry['archive'])) {
            $check = $pdo->prepare("SELECT `{$entry['column']}` FROM `{$entry['table']}` WHERE id = ?");
            $check->execute([$entry['id']]);
            $storedAgain = $check->fetchColumn();
            $plainAgain = !empty($entry['hash_column']) ? phoneForDisplay((string)$storedAgain) : decryptData((string)$storedAgain);
            if ($plainAgain !== $entry['plain']) {
                throw new RuntimeException("Round-trip verification failed ({$entry['table']} #{$entry['id']}).");
            }
        } else {
            $check = $pdo->prepare('SELECT record_data FROM archives WHERE id = ?');
            $check->execute([$entry['id']]);
            if (!is_array(json_decode((string)$check->fetchColumn(), true))) {
                throw new RuntimeException("Archive verification failed (#{$entry['id']}).");
            }
        }
    }
    $pdo->commit();
    printf("Re-encrypted %d row field(s) with the active key.\n", count($plan));
} catch (Throwable $e) {
    if ($pdo->inTransaction()) $pdo->rollBack();
    fwrite(STDERR, "Re-encryption failed and was rolled back: " . $e->getMessage() . "\n");
    exit(1);
}
