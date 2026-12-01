<?php
/**
 * scripts/tools/move-block.php - move a top-level block from portal.js into a module.
 *
 * Usage:
 *   php scripts/tools/move-block.php <target-file> <start-marker> <end-marker>
 *
 * Removes the lines from the line containing <start-marker> up to but not
 * including the line containing <end-marker>, appends them to <target-file>, and
 * runs `node --check` on both files. Fails loudly if a marker is missing or
 * ambiguous, or if either result would not parse - the source file is only
 * written after both checks pass.
 *
 * This exists because hand-slicing a 2,500-line module by line number is how you
 * corrupt it, and because a split that silently drops a function still "loads".
 */

if (PHP_SAPI !== 'cli') {
    http_response_code(404);
    exit;
}

$root = dirname(__DIR__, 2);

if ($argc < 4) {
    fwrite(STDERR, "usage: php move-block.php <target> \"<start>\" \"<end>\"\n");
    exit(1);
}

$sourceFile = $root . '/scripts/portal.js';
$targetFile = $argv[1];
$startMarker = $argv[2];
$endMarker   = $argv[3];

$source = file_get_contents($sourceFile);
if ($source === false) { fwrite(STDERR, "cannot read $sourceFile\n"); exit(1); }

$startCount = substr_count($source, $startMarker);
$endCount   = substr_count($source, $endMarker);
if ($startCount !== 1) { fwrite(STDERR, "start marker must appear exactly once, found $startCount\n"); exit(1); }
if ($endCount !== 1)   { fwrite(STDERR, "end marker must appear exactly once, found $endCount\n"); exit(1); }

$start = strpos($source, $startMarker);
$end   = strpos($source, $endMarker);
if ($end < $start) { fwrite(STDERR, "end marker appears before start marker\n"); exit(1); }

$start = strrpos(substr($source, 0, $start), "\n") + 1;
$end   = strrpos(substr($source, 0, $end), "\n") + 1;

$block  = substr($source, $start, $end - $start);
$result = substr($source, 0, $start) . substr($source, $end);

$target = file_get_contents($targetFile);
if ($target === false) { fwrite(STDERR, "cannot read $targetFile - create it with its imports first\n"); exit(1); }
$target .= "\n" . rtrim($block, "\n") . "\n";

// Syntax-check both before writing either.
$tmpSource = $root . '/scripts/.portal_check.js';
$tmpTarget = $root . '/scripts/.module_check.js';
file_put_contents($tmpSource, $result);
file_put_contents($tmpTarget, $target);

foreach ([[$tmpSource, 'portal.js'], [$tmpTarget, basename($targetFile)]] as [$tmp, $label]) {
    exec('node --check ' . escapeshellarg(str_replace('/', '\\', $tmp)) . ' 2>&1', $out, $code);
    if ($code !== 0) {
        @unlink($tmpSource); @unlink($tmpTarget);
        fwrite(STDERR, "$label would not parse - aborting:\n" . implode("\n", $out) . "\n");
        exit(1);
    }
    $out = [];
}
@unlink($tmpSource); @unlink($tmpTarget);

file_put_contents($sourceFile, $result);
file_put_contents($targetFile, $target);

printf("moved %d lines into %s\n", substr_count($block, "\n"), $targetFile);
printf("portal.js is now %d lines\n", substr_count($result, "\n"));
