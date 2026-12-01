<?php
/**
 * scripts/tools/split-css.php - split style.css into ordered, chained CSS files.
 *
 * Why a script instead of moving blocks by hand: a 2,100-line stylesheet cannot
 * be sliced by line number safely, and any reordering changes the cascade. This
 * tool cuts the sheet at five verified section boundaries, asserts every slice
 * has balanced braces, and keeps the ORIGINAL ORDER - so the split is a pure
 * partition and cannot change which rule wins.
 *
 * Order (later files override earlier ones):
 *   base.css        tokens, reset, utilities, buttons, forms, alerts
 *   auth.css        sign-in / sign-up split screen
 *   portal.css      app shell, views, cards, tables, modals, settings, drawer
 *   public.css      marketing site (home, services, dentists, about)
 *   refinements.css late overrides that intentionally retune rules from several
 *                   files above; must stay last
 *
 * Usage: php scripts/tools/split-css.php [--write]
 */

if (PHP_SAPI !== 'cli') {
    http_response_code(404);
    exit;
}

$root = dirname(__DIR__, 2);
$src  = $root . '/style.css';
$css  = file_get_contents($src);
if ($css === false) { fwrite(STDERR, "cannot read $src\n"); exit(1); }
$lines = explode("\n", str_replace("\r\n", "\n", $css));

/** Index of the single line that starts with $needle. */
function lineWith(array $lines, string $needle): int {
    $hits = [];
    foreach ($lines as $i => $line) {
        if (str_starts_with(ltrim($line), $needle)) $hits[] = $i;
    }
    if (count($hits) !== 1) {
        fwrite(STDERR, "marker \"$needle\" must appear exactly once, found " . count($hits) . "\n");
        exit(1);
    }
    return $hits[0];
}

function slice(array $lines, int $from, int $to): array {
    return array_slice($lines, $from, $to - $from);
}

$authStart  = lineWith($lines, '/* 07. AUTHENTICATION');
$shellStart = lineWith($lines, '/* 08. APP SHELL');
$siteStart  = lineWith($lines, '/* Hero ---');
$tailStart  = lineWith($lines, '/* ---------- Administrator IP allowlist');

$ranges = [
    'base'        => [0,          $authStart],
    'auth'        => [$authStart, $shellStart],
    'portal'      => [$shellStart, $siteStart],
    'public'      => [$siteStart, $tailStart],
    'refinements' => [$tailStart, count($lines)],
];

$buckets = [];
foreach ($ranges as $name => [$from, $to]) {
    $chunk = slice($lines, $from, $to);
    $text  = implode("\n", $chunk);
    $open  = substr_count($text, '{');
    $close = substr_count($text, '}');
    if ($open !== $close) {
        fwrite(STDERR, "slice \"$name\" is unbalanced ($open '{' vs $close '}') - a boundary cut a rule\n");
        exit(1);
    }
    $buckets[$name] = $chunk;
    printf("  %-11s lines %4d-%4d  %6d bytes  balanced\n", $name, $from + 1, $to, strlen($text));
}

$order = ['base', 'auth', 'portal', 'public', 'refinements'];
$header = <<<'CSS'
/* %s - part of the BR Dental Clinic stylesheet.
   Load order (cascade order): base -> auth -> portal -> public -> refinements.
   style.css is only the @import entry point; edit these files from now on.
   Split out of the former single style.css by scripts/tools/split-css.php, which
   keeps every rule in its original order so nothing about the cascade changed. */

CSS;

if (in_array('--write', $argv, true)) {
    @mkdir($root . '/css');
    foreach ($order as $name) {
        $out = sprintf($header, "css/$name.css") . trim(implode("\n", $buckets[$name])) . "\n";
        file_put_contents($root . "/css/$name.css", $out);
        printf("wrote css/%s.css (%d bytes)\n", $name, strlen($out));
    }
}
