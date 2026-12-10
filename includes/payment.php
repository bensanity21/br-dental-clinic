<?php
// includes/payment.php - Validate a preferred payment method at booking.
// Selecting a method is not evidence of payment; staff record receipts separately.

function validateBookingPayment(array $data, bool $requireExactlyTenDigits = false): array
{
    $method = $data['payment_method'] ?? 'Cash'; // Cash preserves compatibility with older callers.
    if ($method === 'E-Cash') $method = 'E-Wallet'; // accept the previous form value during rollout
    if (!is_string($method) || !in_array($method, ['Cash', 'Card', 'E-Wallet', 'Bank Transfer'], true)) {
        throw new InvalidArgumentException('Choose a supported preferred payment method.');
    }
    if ($method !== 'E-Wallet') return ['method' => $method, 'country_code' => null, 'mobile_number' => null];

    $countryCode = $data['payment_country_code'] ?? '';
    $mobile = $data['payment_mobile_number'] ?? '';
    if (!is_string($countryCode) || !is_string($mobile)) {
        throw new InvalidArgumentException('Enter a valid E-Wallet country code and mobile number.');
    }
    $lengths = [
        '+63' => [10, 10, '/^9\d{9}$/'],
        '+1' => [10, 10, '/^\d{10}$/'],
        '+44' => [10, 10, '/^\d{10}$/'],
        '+61' => [9, 9, '/^\d{9}$/'],
        '+65' => [8, 8, '/^\d{8}$/'],
        '+60' => [9, 10, '/^\d{9,10}$/'],
        '+81' => [10, 11, '/^\d{10,11}$/'],
        '+971' => [9, 9, '/^\d{9}$/'],
    ];
    if ($requireExactlyTenDigits) {
        if (!isset($lengths[$countryCode]) || !preg_match('/^\d{10}$/', $mobile)) {
            throw new InvalidArgumentException('Enter exactly 10 digits for the E-Wallet mobile number.');
        }
        return ['method' => 'E-Wallet', 'country_code' => $countryCode, 'mobile_number' => $mobile];
    }
    $mobile = preg_replace('/[\s()-]/', '', $mobile);
    if (!isset($lengths[$countryCode]) || !preg_match($lengths[$countryCode][2], $mobile)
        || strlen($mobile) < $lengths[$countryCode][0] || strlen($mobile) > $lengths[$countryCode][1]) {
        throw new InvalidArgumentException('Enter a valid E-Wallet mobile number for the selected country code.');
    }
    return ['method' => 'E-Wallet', 'country_code' => $countryCode, 'mobile_number' => $mobile];
}
