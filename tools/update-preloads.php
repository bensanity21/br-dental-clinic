<?php
/**
 * tools/update-preloads.php - rewrite the preload links in every page.
 *
 * A page's scripts and styles load each other in a chain, and the browser only
 * discovers the next file after the previous one arrives. These links name them
 * all up front so they download together. Run this after changing a ?v= number
 * or an import:
 *
 *   php tools/update-preloads.php          rewrite the pages
 *   php tools/update-preloads.php --check  only report pages that are out of date
 */
if (PHP_SAPI !== 'cli') exit;
$root = dirname(__DIR__);
$check = in_array('--check', $argv, true);

/** Collect a module and everything it imports, in load order. */
function collectModules(string $root, string $url, array &$found): void
{
    if (isset($found[$url])) return;
    $path = strtok($url, '?');
    if (!is_file("$root/$path")) {
        fwrite(STDERR, "Missing file: $path\n");
        exit(1);
    }
    $found[$url] = true;
    $code = preg_replace('~^\s*(//|\*|/\*).*$~m', '', (string)file_get_contents("$root/$path"));
    preg_match_all('~(?:\bfrom\s*|\bimport\s*)["\'](\.[^"\']+\.js(?:\?[^"\']*)?)["\']~', $code, $matches);
    foreach ($matches[1] as $import) {
        $parts = explode('/', dirname($path));
        foreach (explode('/', $import) as $part) {
            if ($part === '..') array_pop($parts);
            elseif ($part !== '.') $parts[] = $part;
        }
        collectModules($root, implode('/', $parts), $found);
    }
}

preg_match_all('~@import url\("([^"]+)"\)~', (string)file_get_contents("$root/style.css"), $sheets);
$stale = 0;
foreach (glob("$root/*.html") as $page) {
    $name = basename($page);
    if ($name === '404.html') continue; // shown at any address, so relative links would miss
    $html = (string)file_get_contents($page);
    $eol = str_contains($html, "\r\n") ? "\r\n" : "\n";
    $modules = [];
    preg_match_all('~<script type="module" src="([^"]+)"~', $html, $scripts);
    foreach ($scripts[1] as $src) collectModules($root, $src, $modules);

    $lines = ['  <!-- preload:start (written by tools/update-preloads.php) -->'];
    foreach ($sheets[1] as $sheet) $lines[] = '  <link rel="preload" as="style" href="' . $sheet . '">';
    foreach (array_keys($modules) as $module) $lines[] = '  <link rel="modulepreload" href="' . $module . '">';
    $lines[] = '  <!-- preload:end -->';
    $block = implode($eol, $lines) . $eol;

    $clean = preg_replace('~[ \t]*<!-- preload:start.*?preload:end -->\R~s', '', $html);
    $updated = preg_replace_callback('~^[ \t]*<link rel="stylesheet" href="style\.css[^>]*>\R~m',
        static fn(array $m): string => $m[0] . $block, $clean, 1, $count);
    if ($count !== 1) {
        fwrite(STDERR, "No style.css link found in $name\n");
        exit(1);
    }
    if ($updated === $html) continue;
    $stale++;
    if (!$check) file_put_contents($page, $updated);
    echo ($check ? 'Out of date: ' : 'Updated: ') . $name . PHP_EOL;
}
if (!$stale) echo "All pages are up to date.\n";
exit($check && $stale ? 1 : 0);
