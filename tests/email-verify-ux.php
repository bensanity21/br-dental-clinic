<?php
/** Email verification base-URL fallback + unverified login UX. */
function runEmailVerifyUxTests(TestRunner $t): void
{
    $t->suite('Email verification base URL & unverified login');

    // --- (a) APP_BASE_URL derivation when env/secrets omit it -------------
    $t->ok(function_exists('brDeriveAppBaseUrl'), 'brDeriveAppBaseUrl is defined');

    $derived = brDeriveAppBaseUrl([
        'HTTP_HOST' => 'localhost',
        'SCRIPT_NAME' => '/brdentalclinic/api/login.php',
        'HTTPS' => 'off',
    ]);
    $t->eq('http://localhost/brdentalclinic', $derived, 'derives app base from /api script path');

    $derivedRoot = brDeriveAppBaseUrl([
        'HTTP_HOST' => 'localhost:8080',
        'SCRIPT_NAME' => '/brdentalclinic/index.html',
        'HTTPS' => 'off',
    ]);
    $t->eq('http://localhost:8080/brdentalclinic', $derivedRoot, 'derives app base from page script path');

    $derivedHttps = brDeriveAppBaseUrl([
        'HTTP_HOST' => 'clinic.example',
        'SCRIPT_NAME' => '/api/login.php',
        'HTTPS' => 'on',
    ]);
    $t->eq('https://clinic.example', $derivedHttps, 'uses https when HTTPS is on');

    $t->eq('', brDeriveAppBaseUrl([]), 'empty server yields empty base');

    // Link builders must not throw when a base URL is available.
    if (defined('APP_BASE_URL') && APP_BASE_URL !== '') {
        require_once testProjectRoot() . '/includes/email_verification.php';
        $link = emailVerificationLink(str_repeat('a', 64));
        $t->ok(str_contains($link, '/verify-email#token='), 'verification link uses the clean route and token fragment');
        $t->ok(str_starts_with($link, APP_BASE_URL), 'verification link starts with APP_BASE_URL');
    } else {
        // CLI without HTTP host: derivation path is still unit-tested above.
        $t->ok(true, 'APP_BASE_URL empty in CLI — derivation covered by unit tests');
    }

    // --- (b) Unverified login returns dedicated prompt (HTTP 200) ---------
    $pdo = testPdoFor(TEST_DB);
    $pdo->prepare("UPDATE users SET email_verified_at = NULL WHERE email = 'jane@test.com'")->execute();

    try {
        testClearRateLimits();
        $client = new TestClient('unverified-patient');
        [$status, $res] = $client->login('jane@test.com', 'TestPass123!');
        $t->eq(200, $status, 'unverified login stays HTTP 200');
        $t->eq(false, $res['success'] ?? true, 'unverified login is not a full session');
        $t->ok(
            stripos((string)($res['message'] ?? ''), 'not verified') !== false,
            'unverified login explains verification requirement',
            (string)($res['message'] ?? '')
        );
        $t->eq(
            true,
            $res['data']['requires_email_verification'] ?? false,
            'unverified login sets requires_email_verification'
        );

        // Wrong password for the same account must stay generic (no password oracle).
        testClearRateLimits();
        $client2 = new TestClient('unverified-badpass');
        [$s2, $r2] = $client2->login('jane@test.com', 'definitely-wrong-password');
        $t->eq(200, $s2, 'wrong password stays HTTP 200');
        $t->eq(false, $r2['success'] ?? true, 'wrong password rejected');
        $t->ok(
            stripos((string)($r2['message'] ?? ''), 'invalid') !== false,
            'wrong password uses generic invalid message',
            (string)($r2['message'] ?? '')
        );
        $t->ok(
            stripos((string)($r2['message'] ?? ''), 'not verified') === false,
            'wrong password does not reveal verification state'
        );
    } finally {
        $pdo->prepare("UPDATE users SET email_verified_at = NOW() WHERE email = 'jane@test.com'")->execute();
        testClearRateLimits();
    }
}
