<?php
// RFC 6238 TOTP helpers (HMAC-SHA1, 30-second step, six-digit code).

function base32Encode(string $bytes): string
{
    $alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
    $buffer = 0;
    $bits = 0;
    $encoded = '';
    for ($i = 0, $length = strlen($bytes); $i < $length; $i++) {
        $buffer = ($buffer << 8) | ord($bytes[$i]);
        $bits += 8;
        while ($bits >= 5) {
            $bits -= 5;
            $encoded .= $alphabet[($buffer >> $bits) & 31];
        }
        $buffer &= (1 << $bits) - 1;
    }
    if ($bits > 0) $encoded .= $alphabet[($buffer << (5 - $bits)) & 31];
    return $encoded;
}

function base32Decode(string $encoded): ?string
{
    $encoded = strtoupper(rtrim(preg_replace('/[\s=-]/', '', $encoded) ?? '', '='));
    if ($encoded === '' || !preg_match('/^[A-Z2-7]+$/', $encoded)) return null;
    $alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
    $buffer = 0;
    $bits = 0;
    $decoded = '';
    for ($i = 0, $length = strlen($encoded); $i < $length; $i++) {
        $value = strpos($alphabet, $encoded[$i]);
        if ($value === false) return null;
        $buffer = ($buffer << 5) | $value;
        $bits += 5;
        if ($bits >= 8) {
            $bits -= 8;
            $decoded .= chr(($buffer >> $bits) & 255);
        }
        $buffer &= (1 << $bits) - 1;
    }
    return $decoded !== '' ? $decoded : null;
}

function generateTotpSecret(): string
{
    return base32Encode(random_bytes(20));
}

function totpCodeAt(string $secret, int $timestamp, int $digits = 6): ?string
{
    $key = base32Decode($secret);
    if ($key === null || !in_array($digits, [6, 8], true) || $timestamp < 0) return null;
    $step = intdiv($timestamp, 30);
    $counter = pack('N2', ($step >> 32) & 0xffffffff, $step & 0xffffffff);
    $hash = hash_hmac('sha1', $counter, $key, true);
    $offset = ord($hash[strlen($hash) - 1]) & 0x0f;
    $binary = ((ord($hash[$offset]) & 0x7f) << 24)
        | ((ord($hash[$offset + 1]) & 0xff) << 16)
        | ((ord($hash[$offset + 2]) & 0xff) << 8)
        | (ord($hash[$offset + 3]) & 0xff);
    return str_pad((string)($binary % (10 ** $digits)), $digits, '0', STR_PAD_LEFT);
}

/** Return the matched time-step so a successful code cannot be replayed. */
function verifyTotp(string $secret, string $code, ?int $timestamp = null): ?int
{
    if (!preg_match('/^\d{6}$/', $code)) return null;
    $timestamp ??= time();
    $currentStep = intdiv($timestamp, 30);
    foreach ([$currentStep, $currentStep - 1, $currentStep + 1] as $step) {
        if ($step < 0) continue;
        $expected = totpCodeAt($secret, $step * 30);
        if ($expected !== null && hash_equals($expected, $code)) return $step;
    }
    return null;
}

function totpProvisioningUri(string $secret, string $email): string
{
    $issuer = 'BR Dental Clinic';
    $label = rawurlencode($issuer . ':' . $email);
    return 'otpauth://totp/' . $label . '?secret=' . rawurlencode($secret)
        . '&issuer=' . rawurlencode($issuer) . '&algorithm=SHA1&digits=6&period=30';
}
