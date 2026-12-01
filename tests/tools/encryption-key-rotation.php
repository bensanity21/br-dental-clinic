<?php
if (PHP_SAPI !== 'cli') {
    http_response_code(404);
    exit;
}
// Focused check for active/previous key decryption; no database is touched.
$currentKey = bin2hex(random_bytes(32));
$previousKey = bin2hex(random_bytes(32));
putenv('APP_ENV=development');
putenv('BR_DENTAL_ENCRYPTION_KEY=' . $currentKey);
putenv('BR_DENTAL_ENCRYPTION_KEY_PREVIOUS=' . $previousKey);
require_once __DIR__ . '/../../includes/encrypt.php';

function check(bool $condition, string $message): void {
    echo ($condition ? "PASS " : "FAIL ") . $message . "\n";
    if (!$condition) exit(1);
}

$plain = 'rotation regression value';
$nonce = random_bytes(12);
$tag = '';
$cipher = openssl_encrypt($plain, 'aes-256-gcm', hex2bin($previousKey), OPENSSL_RAW_DATA, $nonce, $tag, '', 16);
$oldGcm = 'v2:' . base64_encode($nonce . $tag . $cipher);
check(decryptData($oldGcm) === $plain, 'v2 ciphertext decrypts with the previous key');

$newGcm = encryptData($plain);
check(decryptData($newGcm) === $plain, 'new ciphertext decrypts with the active key');

$iv = random_bytes(16);
$oldCbc = openssl_encrypt($plain, 'AES-256-CBC', hex2bin($previousKey), OPENSSL_RAW_DATA, $iv);
check(decryptData(base64_encode($iv . $oldCbc)) === $plain, 'legacy CBC ciphertext decrypts with the previous key');
check(decryptData('legacy plain text') === 'legacy plain text', 'legacy plaintext remains readable');

$wrongNonce = random_bytes(12);
$wrongTag = '';
$wrongCipher = openssl_encrypt($plain, 'aes-256-gcm', random_bytes(32), OPENSSL_RAW_DATA, $wrongNonce, $wrongTag, '', 16);
check(decryptData('v2:' . base64_encode($wrongNonce . $wrongTag . $wrongCipher)) === null, 'unknown-key ciphertext fails closed');