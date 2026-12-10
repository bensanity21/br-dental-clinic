<?php
// includes/patient_code.php - Year + sequence patient IDs (202601, 202602, ...).
//
// The sequence restarts each calendar year and keeps growing past 99
// (2026100, 2026101, ...). Numbers come from patient_code_sequences, which
// only ever counts up, so a number is never handed out twice - archived or
// deleted patients never free theirs. Existing patients are not renumbered.

/**
 * Give a new patient account its patient ID. Call inside the transaction that
 * inserts the account, so a failed signup also rolls back the counter.
 */
function assignPatientCode(PDO $pdo, int $userId, ?int $year = null): string
{
    // New accounts use the current year (the year they are created). The
    // backfill tool passes each older account's creation year instead.
    $year = $year ?? (int)$pdo->query('SELECT YEAR(CURRENT_DATE())')->fetchColumn();
    // The upsert row-locks this year's counter until the caller commits, so
    // two signups at the same moment can never read the same number.
    $pdo->prepare('INSERT INTO patient_code_sequences (year, last_seq) VALUES (?, 1)
        ON DUPLICATE KEY UPDATE last_seq = last_seq + 1')->execute([$year]);
    $stmt = $pdo->prepare('SELECT last_seq FROM patient_code_sequences WHERE year = ?');
    $stmt->execute([$year]);
    $sequence = (int)$stmt->fetchColumn();
    $code = $year . str_pad((string)$sequence, 2, '0', STR_PAD_LEFT);
    $pdo->prepare('UPDATE users SET patient_code = ? WHERE id = ? AND patient_code IS NULL')->execute([$code, $userId]);
    return $code;
}
