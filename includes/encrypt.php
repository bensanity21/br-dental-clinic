<?php
// AES-256-GCM encryption for sensitive clinic data. Decryption tries the active
// key first and the configured previous key while a rotation is in progress.
require_once __DIR__ . '/../config/config.php';

if (!function_exists('encryptData')) {
    function encryptData(string $plaintext): string {
        $key = hex2bin(ENCRYPTION_KEY);
        $nonce = random_bytes(12);
        $tag = '';
        $cipher = openssl_encrypt($plaintext, 'aes-256-gcm', $key, OPENSSL_RAW_DATA, $nonce, $tag, '', 16);
        if ($cipher === false) {
            throw new Exception('Encryption failed');
        }
        return 'v2:' . base64_encode($nonce . $tag . $cipher);
    }
}

if (!function_exists('decryptData')) {
    function decryptData(string $encrypted): ?string {
        if (strncmp($encrypted, 'v2:', 3) === 0) {
            $data = base64_decode(substr($encrypted, 3), true);
            if ($data === false || strlen($data) < 28) return null;

            $nonce = substr($data, 0, 12);
            $tag = substr($data, 12, 16);
            $cipher = substr($data, 28);
            foreach (ENCRYPTION_KEY_CANDIDATES as $keyHex) {
                $plain = openssl_decrypt(
                    $cipher,
                    'aes-256-gcm',
                    hex2bin($keyHex),
                    OPENSSL_RAW_DATA,
                    $nonce,
                    $tag
                );
                if ($plain !== false) return $plain;
            }
            return null;
        }

        // Legacy CBC ciphertext has no version prefix. Try both configured keys
        // before falling back to the legacy plaintext representation.
        $data = base64_decode($encrypted, true);
        if ($data === false || strlen($data) < 17) {
            return $encrypted;
        }

        $iv = substr($data, 0, 16);
        $cipher = substr($data, 16);
        // CBC has no authentication tag. Prefer the previous key for legacy
        // rows after a rotation, then try the active key as a compatibility
        // fallback; accept only text payloads used by these application fields.
        foreach (array_reverse(ENCRYPTION_KEY_CANDIDATES) as $keyHex) {
            $plain = openssl_decrypt($cipher, 'AES-256-CBC', hex2bin($keyHex), OPENSSL_RAW_DATA, $iv);
            if ($plain !== false && preg_match('//u', $plain) === 1) return $plain;
        }
        return null;
    }
}