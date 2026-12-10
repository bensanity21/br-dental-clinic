<?php
// includes/account_validation.php - Shared rules for Sign Up and the admin
// account editor. Each check returns an error message, or null when valid.
// The browser applies the same rules in scripts/account-validation.js.
//
// These rules apply only to data being entered or changed. Existing accounts
// whose stored details predate them keep working (sign-in never re-checks).

/** Letters (incl. ñ and accents), spaces, hyphen, apostrophe, period. */
function accountNameError(string $value, string $label, int $maxLength): ?string
{
    $value = trim($value);
    if ($value === '') return "$label is required.";
    $length = function_exists('mb_strlen') ? mb_strlen($value, 'UTF-8') : strlen($value);
    if ($length < 2 || $length > $maxLength) return "$label must be 2 to $maxLength characters.";
    // \p{L} = any letter, \p{M} = accent marks; ’ is the typographic apostrophe.
    if (!preg_match("/^[\\p{L}\\p{M} .'’\\-]+$/u", $value)) {
        return "$label can only use letters, spaces, hyphens (-), apostrophes (') and periods (.).";
    }
    if (!preg_match('/\p{L}/u', $value)) return "$label must contain letters.";
    return null;
}

/** Exactly 11 digits, numbers only (e.g. 09171234567). */
function accountPhoneError(string $value, string $label): ?string
{
    $value = trim($value);
    if ($value === '') return "$label is required.";
    if (!preg_match('/^[0-9]{11}$/', $value)) return "$label must be exactly 11 digits (numbers only).";
    return null;
}

/** Complete address ending in @gmail.com or @yahoo.com (any letter case). */
function accountEmailError(string $value): ?string
{
    $value = trim($value);
    if ($value === '') return 'Email address is required.';
    if (!filter_var($value, FILTER_VALIDATE_EMAIL) || !preg_match('/^[^@\s]+@(gmail|yahoo)\.com$/i', $value)) {
        return 'Use a complete Gmail or Yahoo address (ending in @gmail.com or @yahoo.com).';
    }
    return null;
}

/**
 * Date of birth typed as MM/DD/YYYY. On success $isoDate receives YYYY-MM-DD,
 * the format the system already stores.
 */
function accountDobError(string $value, ?string &$isoDate = null): ?string
{
    $isoDate = null;
    $value = trim($value);
    if ($value === '') return 'Date of birth is required.';
    if (!preg_match('#^(\d{2})/(\d{2})/(\d{4})$#', $value, $m)) return 'Enter the date of birth as MM/DD/YYYY.';
    [, $month, $day, $year] = $m;
    if (!checkdate((int)$month, (int)$day, (int)$year)) return 'That date does not exist.';
    $dob = new DateTimeImmutable("$year-$month-$day");
    $today = new DateTimeImmutable('today');
    if ($dob > $today) return 'Date of birth cannot be in the future.';
    if ($dob < $today->modify('-120 years')) return 'Age cannot be over 120 years.';
    $isoDate = $dob->format('Y-m-d');
    return null;
}
