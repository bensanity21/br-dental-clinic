<?php
/**
 * Regression: API endpoints must use respondError/respondSuccess for JSON
 * outcomes (not bare respond() with hand-built arrays), so the contract and
 * Cache-Control defaults stay consistent.
 */
function runApiErrorHelperTests(TestRunner $t): void
{
    $t->suite('API error-response helpers');

    $root = testProjectRoot() . '/api';
    $iterator = new RecursiveIteratorIterator(new RecursiveDirectoryIterator($root));
    $files = [];
    foreach ($iterator as $file) {
        if ($file->isFile() && $file->getExtension() === 'php') {
            $files[] = $file->getPathname();
        }
    }
    sort($files);
    $t->ok(count($files) >= 40, 'found api PHP endpoints', 'count=' . count($files));

    $bare = [];
    foreach ($files as $path) {
        $src = file_get_contents($path);
        // Strip comments so documentation about respond() does not fail the check.
        $src = preg_replace('~/\*.*?\*/~s', '', $src);
        $src = preg_replace('~//.*$~m', '', $src);
        // Bare respond( not preceded by Error/Success identifier characters.
        if (preg_match_all('~(?<![A-Za-z])respond\(~', $src, $m)) {
            $rel = str_replace('\\', '/', substr($path, strlen(str_replace('\\', '/', testProjectRoot())) + 1));
            $bare[] = $rel . ' (' . count($m[0]) . ')';
        }
    }

    $t->eq([], $bare, 'no bare respond() calls in api/**/*.php', implode(', ', $bare));

    // Critical endpoints must include the shared helpers.
    foreach (['login.php', 'signup.php', 'auth/password-reset.php', 'auth/password-reset-confirm.php', 'setup/first-admin.php'] as $rel) {
        $path = testProjectRoot() . '/api/' . $rel;
        $t->ok(is_file($path), "endpoint exists: $rel");
        if (is_file($path)) {
            $src = file_get_contents($path);
            $t->ok(
                str_contains($src, 'respondError') || str_contains($src, 'respondSuccess'),
                "$rel uses respondError/respondSuccess"
            );
        }
    }
}
