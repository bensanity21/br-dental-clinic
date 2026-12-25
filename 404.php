<?php
// Serves 404.html with a <base> that points at the site root. Without it, a
// missing address with a slash in it (/foo/bar) looked for the stylesheet and
// links under /foo/ and showed an unstyled page. Works in any install folder.
http_response_code(404);
header('Content-Type: text/html; charset=UTF-8');
header('Cache-Control: no-store');

$base = rtrim(str_replace('\\', '/', dirname($_SERVER['SCRIPT_NAME'] ?? '/')), '/') . '/';
$self = strtok($_SERVER['REQUEST_URI'] ?? '/', '?') ?: '/';
$e = static fn(string $v): string => htmlspecialchars($v, ENT_QUOTES | ENT_SUBSTITUTE, 'UTF-8');

$html = (string)file_get_contents(__DIR__ . '/404.html');
echo strtr($html, [
    '<meta charset="UTF-8">' => '<meta charset="UTF-8">' . "\n  " . '<base href="' . $e($base) . '">',
    // With <base>, a bare "#main-content" would leave this page.
    'href="#main-content"' => 'href="' . $e($self) . '#main-content"',
]);
