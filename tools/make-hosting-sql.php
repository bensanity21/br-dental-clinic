<?php
/**
 * tools/make-hosting-sql.php - build clinic-hosting.sql from clinic.sql.
 *
 * Shared hosts give you one database with a name they choose, and do not let
 * you create another. clinic.sql creates and selects `clinic`, so it fails
 * there. This writes the same tables and starting data without those lines.
 *
 * Usage: php tools/make-hosting-sql.php     (run again after changing clinic.sql)
 */

if (PHP_SAPI !== 'cli') {
    http_response_code(404);
    exit;
}

function brHostingSql(string $sql): string
{
    $sql = str_replace("\r\n", "\n", $sql);
    $sql = preg_replace('/^CREATE DATABASE .*;\n/m', '', $sql, -1, $created);
    $sql = preg_replace('/^USE `clinic`;\n/m', '', $sql, -1, $used);
    if ($created !== 1 || $used !== 1) {
        throw new RuntimeException('clinic.sql no longer has the expected CREATE DATABASE and USE lines.');
    }
    return "-- For shared hosting (InfinityFree and similar). Made by tools/make-hosting-sql.php.\n"
        . "-- In phpMyAdmin, click your new EMPTY database first, then Import this file.\n"
        . "-- Never import it over a database you want to keep: it replaces the tables.\n--\n" . $sql;
}

if (realpath((string)($_SERVER['SCRIPT_FILENAME'] ?? '')) === __FILE__) {
    $root = dirname(__DIR__);
    file_put_contents($root . '/clinic-hosting.sql', brHostingSql((string)file_get_contents($root . '/clinic.sql')));
    echo "Wrote clinic-hosting.sql\n";
}
