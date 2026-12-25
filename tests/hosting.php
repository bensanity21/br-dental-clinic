<?php
/** Shared hosting limits: GET/POST only, settings from a file, one given database. */
function runHostingTests(TestRunner $t): void
{
    $t->suite('Shared hosting');
    $root = testProjectRoot();
    require_once $root . '/includes/request_method.php';

    $method = static fn(string $real, string $header): string => brEffectiveRequestMethod(
        ['REQUEST_METHOD' => $real, 'HTTP_X_HTTP_METHOD_OVERRIDE' => $header]
    );
    $t->eq('PATCH', $method('POST', 'PATCH'), 'a POST can stand in for PATCH');
    $t->eq('DELETE', $method('POST', 'delete'), 'a POST can stand in for DELETE');
    $t->eq('GET', $method('GET', 'DELETE'), 'a GET can never become a DELETE');
    $t->eq('POST', $method('POST', 'GET'), 'a POST can never become a GET and skip the CSRF check');

    // Real endpoint: works with a token, refused without one.
    testClearRateLimits();
    $jane = new TestClient('jane');
    $jane->login('jane@test.com', 'TestPass123!');
    $send = static function (bool $withCsrf) use ($jane): int {
        $ch = curl_init(TEST_BASE . '/api/preferences/language.php');
        $headers = ['Content-Type: application/json', 'X-HTTP-Method-Override: PATCH',
            'Cookie: ' . SESSION_COOKIE_NAME . '=' . $jane->sessionId()];
        if ($withCsrf) $headers[] = 'X-CSRF-Token: ' . $jane->csrf;
        curl_setopt_array($ch, [CURLOPT_POST => true, CURLOPT_POSTFIELDS => '{"language_preference":"en"}',
            CURLOPT_HTTPHEADER => $headers, CURLOPT_RETURNTRANSFER => true, CURLOPT_TIMEOUT => 20]);
        curl_exec($ch);
        return (int)curl_getinfo($ch, CURLINFO_HTTP_CODE);
    };
    $t->eq(200, $send(true), 'an edit sent as POST reaches a PATCH endpoint');
    $t->eq(403, $send(false), 'an edit sent as POST still needs the CSRF token');

    // No browser code may send a method the host refuses.
    $api = (string)file_get_contents($root . '/scripts/api.js');
    $t->ok(str_contains($api, "config.method = 'POST'") && str_contains($api, 'X-HTTP-Method-Override'), 'api.js sends edits and deletes as POST');
    $direct = [];
    foreach (new RecursiveIteratorIterator(new RecursiveDirectoryIterator($root . '/scripts', FilesystemIterator::SKIP_DOTS)) as $file) {
        if ($file->getExtension() !== 'js' || $file->getFilename() === 'api.js') continue;
        if (preg_match('/method:\s*[\'"](PUT|PATCH|DELETE)/i', (string)file_get_contents($file->getPathname()))) $direct[] = $file->getFilename();
    }
    $t->eq([], $direct, 'no other script sends PUT, PATCH or DELETE directly');

    require_once $root . '/tools/make-hosting-sql.php';
    $expected = brHostingSql((string)file_get_contents($root . '/clinic.sql'));
    $actual = str_replace("\r\n", "\n", (string)@file_get_contents($root . '/clinic-hosting.sql'));
    $t->ok($expected === $actual, 'clinic-hosting.sql matches clinic.sql (run php tools/make-hosting-sql.php)');
}
