<?php
/**
 * tools/backfill-patient-codes.php - give existing patients a year + sequence
 * patient ID (202601, 202602, ...), the same format new accounts get.
 *
 * Rules (identical to includes/patient_code.php):
 *  - The year is the year the account was created; the yearly counter in
 *    patient_code_sequences hands out the next number. That counter only
 *    counts up, so no ID collides with one already issued, now or later.
 *  - Patients that already have an ID are skipped, so running this twice
 *    changes nothing.
 *  - Only users.patient_code is filled in. Appointments, records,
 *    notifications, payments and every other table link to patients by their
 *    internal account number (users.id), which this never changes, so nothing
 *    is disconnected.
 *
 * Safety: a full backup is taken first with tools/backup.php (the run stops if
 * that fails), all IDs are assigned in one transaction, and a CSV mapping the
 * old ID shown on screen (the account number) to the new patient ID is
 * written to backups/.
 *
 * Usage:
 *   php tools/backfill-patient-codes.php --dry-run   show the plan, change nothing
 *   php tools/backfill-patient-codes.php             back up, then assign IDs
 */

if (PHP_SAPI !== 'cli') {
    http_response_code(404);
    exit;
}

require_once __DIR__ . '/../includes/db.php';
require_once __DIR__ . '/../includes/patient_code.php';

$dryRun = in_array('--dry-run', array_slice($argv, 1), true);
$skipBackup = in_array('--skip-backup', array_slice($argv, 1), true); // test suite only

$pending = $pdo->query("SELECT id, full_name, created_at, YEAR(created_at) AS created_year
    FROM users WHERE role = 'patient' AND patient_code IS NULL
    ORDER BY created_at ASC, id ASC")->fetchAll(PDO::FETCH_ASSOC);

echo "Patients without a new-format ID: " . count($pending) . "\n";
if (!$pending) {
    echo "Nothing to do.\n";
    exit(0);
}

if ($dryRun) {
    // Preview the numbers the counter would hand out, without touching it.
    $next = [];
    foreach ($pending as $row) {
        $year = (int)($row['created_year'] ?: date('Y'));
        if (!isset($next[$year])) {
            $stmt = $pdo->prepare('SELECT last_seq FROM patient_code_sequences WHERE year = ?');
            $stmt->execute([$year]);
            $next[$year] = (int)$stmt->fetchColumn();
        }
        $next[$year]++;
        printf("  account #%d  ->  %s%s  (%s)\n", $row['id'], $year, str_pad((string)$next[$year], 2, '0', STR_PAD_LEFT), $row['full_name']);
    }
    echo "Dry run: nothing was changed.\n";
    exit(0);
}

if (!$skipBackup) {
    echo "Backing up the database first...\n";
    $command = escapeshellarg(PHP_BINARY) . ' ' . escapeshellarg(__DIR__ . '/backup.php') . ' --no-prune';
    passthru($command, $backupStatus);
    if ($backupStatus !== 0) {
        fwrite(STDERR, "Backup failed, so no patient IDs were changed.\n");
        exit(1);
    }
}

$mapping = [];
try {
    $pdo->beginTransaction();
    // Re-read under lock so a signup or a second run cannot overlap this one.
    $rows = $pdo->query("SELECT id, full_name, created_at, YEAR(created_at) AS created_year
        FROM users WHERE role = 'patient' AND patient_code IS NULL
        ORDER BY created_at ASC, id ASC FOR UPDATE")->fetchAll(PDO::FETCH_ASSOC);
    foreach ($rows as $row) {
        $year = (int)($row['created_year'] ?: date('Y'));
        $code = assignPatientCode($pdo, (int)$row['id'], $year);
        $mapping[] = [(int)$row['id'], (string)$row['id'], $code, (string)$row['full_name'], (string)$row['created_at']];
    }
    $pdo->commit();
} catch (Throwable $e) {
    if ($pdo->inTransaction()) $pdo->rollBack();
    fwrite(STDERR, 'Backfill failed and was rolled back: ' . $e->getMessage() . "\n");
    exit(1);
}

$backupDir = dirname(__DIR__) . '/backups';
if (!is_dir($backupDir)) mkdir($backupDir, 0700, true);
$mapFile = $backupDir . '/patient-id-map-' . date('Ymd-His') . '.csv';
$handle = fopen($mapFile, 'w');
fputcsv($handle, ['account_number', 'old_patient_id', 'new_patient_id', 'full_name', 'created_at']);
foreach ($mapping as $line) {
    fputcsv($handle, $line);
    printf("  account #%d: %s -> %s  (%s)\n", $line[0], $line[1], $line[2], $line[3]);
}
fclose($handle);

echo "Assigned " . count($mapping) . " patient IDs.\n";
echo "Old-to-new ID list: $mapFile\n";
