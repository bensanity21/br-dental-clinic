<?php
/** Archive allowlist must stay in sync with archivable tables in clinic.sql. */
function runArchiveSchemaSyncTests(TestRunner $t): void
{
    $t->suite('Archive / restore schema sync');

    $root = testProjectRoot();
    $sql = file_get_contents($root . '/clinic.sql');
    $t->ok(is_string($sql) && $sql !== '', 'clinic.sql is readable');

    // Tables that users/delete.php and archives/restore.php allow.
    $archivable = ['users', 'services', 'appointments', 'dental_records', 'dentists'];
    foreach ($archivable as $table) {
        $t->ok(
            str_contains($sql, "CREATE TABLE `$table`"),
            "clinic.sql defines archivable table `$table`"
        );
    }

    // restore.php allowlist must match this list (read source, not DB).
    $restoreSrc = file_get_contents($root . '/api/archives/restore.php');
    $deleteSrc = file_get_contents($root . '/api/users/delete.php');
    foreach ($archivable as $table) {
        $t->ok(
            str_contains($restoreSrc, "'$table'"),
            "restore.php allowlist includes `$table`"
        );
        $t->ok(
            str_contains($deleteSrc, "'$table'"),
            "users/delete.php allowlist includes `$table`"
        );
    }

    // No extra tables in restore allowlist beyond the canonical set.
    if (preg_match('/\$allowedTables\s*=\s*\[([^\]]+)\]/', $restoreSrc, $m)) {
        $found = array_values(array_filter(array_map(
            static fn($s) => trim($s, " \t\n\r\0\x0B'\""),
            explode(',', $m[1])
        )));
        sort($found);
        $expected = $archivable;
        sort($expected);
        $t->eq($expected, $found, 'restore.php allowlist matches canonical archivable set');
    } else {
        $t->ok(false, 'restore.php $allowedTables pattern found');
    }
}
