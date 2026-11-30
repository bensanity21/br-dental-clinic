<?php
// One-time CLI backfill for legacy plaintext dentists.phone_number values.
if (PHP_SAPI !== 'cli') {
    http_response_code(404);
    exit;
}

require_once __DIR__ . '/../includes/db.php';
require_once __DIR__ . '/../includes/phone.php';

try {
    $pdo->beginTransaction();
    $stmt = $pdo->query("SELECT id, phone_number FROM dentists
        WHERE phone_number IS NOT NULL AND phone_number <> ''
          AND phone_number NOT LIKE 'v2:%'
        FOR UPDATE");
    $rows = $stmt->fetchAll(PDO::FETCH_ASSOC);
    $update = $pdo->prepare('UPDATE dentists SET phone_number = ? WHERE id = ?');

    foreach ($rows as $row) {
        $plainPhone = phoneForDisplay($row['phone_number']);
        $encrypted = phoneForStorage($plainPhone);
        $update->execute([$encrypted['cipher'], $row['id']]);
    }

    $pdo->commit();
    printf("Encrypted %d dentist phone number(s).\n", count($rows));
} catch (Throwable $e) {
    if ($pdo->inTransaction()) {
        $pdo->rollBack();
    }
    fwrite(STDERR, "Dentist phone encryption migration failed.\n");
    exit(1);
}