<?php
/**
 * Put the real web address into sitemap.xml, robots.txt and the share-image tags.
 *
 *   php tools/set-domain.php https://www.example.com
 *   php tools/set-domain.php https://new.example.com https://www.example.com   (change it later)
 */
if (PHP_SAPI !== 'cli') { http_response_code(403); exit; }

$new = rtrim((string)($argv[1] ?? ''), '/');
$old = rtrim((string)($argv[2] ?? 'https://YOUR-DOMAIN.example'), '/');
if (!preg_match('#^https://[a-z0-9.-]+\.[a-z]{2,}$#i', $new)) {
    fwrite(STDERR, "Usage: php tools/set-domain.php https://your-domain.com\n");
    exit(1);
}

$root = dirname(__DIR__);
$total = 0;
foreach (array_merge(glob($root . '/*.html') ?: [], [$root . '/sitemap.xml', $root . '/robots.txt']) as $file) {
    $text = (string)file_get_contents($file);
    $text = str_replace($old, $new, $text, $count);
    if ($count === 0) continue;
    file_put_contents($file, $text);
    $total += $count;
    echo basename($file) . ": {$count}\n";
}
echo $total ? "Done: {$total} addresses now use {$new}\n" : "Nothing to change: {$old} was not found.\n";
