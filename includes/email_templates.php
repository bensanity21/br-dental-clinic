<?php
/**
 * includes/email_templates.php - branded HTML email bodies (inline CSS).
 *
 * Designed for Gmail/Outlook: table layout, max-width 520px, no external CSS.
 * Always pair with a plain-text AltBody from the caller.
 */

/** Shared chrome: outer gray background + white card + clinic footer. */
function brEmailShell(string $innerHtml, string $preheader = '', string $footerNote = ''): string
{
    $clinic = defined('CLINIC_NAME') ? CLINIC_NAME : 'BR Dental Clinic';
    $address = defined('CLINIC_ADDRESS') ? CLINIC_ADDRESS : '73 Nyugan Road, Paliparan 1, Dasmariñas City, Cavite';
    if ($footerNote === '') {
        $footerNote = 'You received this message because a patient account was created for this address.';
    }
    $preheaderEsc = htmlspecialchars($preheader, ENT_QUOTES, 'UTF-8');
    $clinicEsc = htmlspecialchars($clinic, ENT_QUOTES, 'UTF-8');
    $addressEsc = htmlspecialchars($address, ENT_QUOTES, 'UTF-8');
    $footerEsc = htmlspecialchars($footerNote, ENT_QUOTES, 'UTF-8');

    return <<<HTML
<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>{$clinicEsc}</title>
</head>
<body style="margin:0;padding:0;background:#F4F6F8;font-family:Segoe UI,Roboto,Helvetica,Arial,sans-serif;">
  <div style="display:none;max-height:0;overflow:hidden;opacity:0;color:transparent;">{$preheaderEsc}</div>
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#F4F6F8;padding:24px 12px;">
    <tr>
      <td align="center">
        <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:520px;background:#FFFFFF;border:1px solid #E5EAF0;border-radius:12px;overflow:hidden;">
          <tr>
            <td style="padding:28px 32px 8px 32px;">
              <div style="font-size:18px;font-weight:700;color:#116D5B;letter-spacing:-0.02em;">{$clinicEsc}</div>
              <div style="height:3px;width:48px;background:#137360;border-radius:2px;margin:10px 0 0;"></div>
            </td>
          </tr>
          <tr>
            <td style="padding:16px 32px 8px 32px;">
{$innerHtml}
            </td>
          </tr>
          <tr>
            <td style="padding:20px 32px 28px 32px;border-top:1px solid #EEF2F6;margin-top:12px;">
              <p style="margin:0;font-size:12px;line-height:1.6;color:#6B7A86;">
                {$clinicEsc} &bull; {$addressEsc}<br>
                {$footerEsc}
              </p>
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>
HTML;
}

function brEmailHeading(string $text): string
{
    return '<h1 style="margin:0 0 12px;font-size:22px;line-height:1.3;color:#1A2B33;font-weight:700;">'
        . htmlspecialchars($text, ENT_QUOTES, 'UTF-8') . '</h1>';
}

function brEmailParagraph(string $text): string
{
    return '<p style="margin:0 0 14px;font-size:15px;line-height:1.65;color:#3D4F5A;">'
        . htmlspecialchars($text, ENT_QUOTES, 'UTF-8') . '</p>';
}

function brEmailCtaButton(string $url, string $label): string
{
    $u = htmlspecialchars($url, ENT_QUOTES, 'UTF-8');
    $l = htmlspecialchars($label, ENT_QUOTES, 'UTF-8');
    return '<table role="presentation" cellpadding="0" cellspacing="0" style="margin:8px 0 18px;">'
        . '<tr><td align="center" style="background:#116D5B;border-radius:8px;">'
        . '<a href="' . $u . '" style="display:inline-block;padding:14px 28px;font-size:15px;font-weight:700;color:#FFFFFF;text-decoration:none;border-radius:8px;">'
        . $l . '</a></td></tr></table>';
}

function brEmailMutedNote(string $text): string
{
    return '<p style="margin:0 0 10px;font-size:13px;line-height:1.6;color:#6B7A86;">'
        . htmlspecialchars($text, ENT_QUOTES, 'UTF-8') . '</p>';
}

function brEmailFallbackLink(string $url): string
{
    $u = htmlspecialchars($url, ENT_QUOTES, 'UTF-8');
    return '<p style="margin:4px 0 0;font-size:12px;line-height:1.6;color:#8A97A3;word-break:break-all;">'
        . 'Button not working? Copy and paste this link into your browser:<br>'
        . '<a href="' . $u . '" style="color:#137360;">' . $u . '</a></p>';
}

/** Verification email: subject + HTML + plain text. */
function brVerificationEmail(string $firstName, string $verifyUrl): array
{
    $subject = 'Action Required: Verify your BR Dental Clinic account';
    $greet = $firstName !== '' ? 'Hi ' . $firstName . ',' : 'Hi Patient,';

    $inner = brEmailHeading('Verify your email address')
        . brEmailParagraph($greet)
        . brEmailParagraph('Welcome to BR Dental Clinic! To protect your patient records and finish setting up your account, please confirm your email address by clicking the button below.')
        . brEmailCtaButton($verifyUrl, 'Verify Email Address')
        . brEmailMutedNote('For your security, this verification link will expire in 30 minutes. If you didn’t create a BR Dental Clinic account, you can safely ignore this email.')
        . brEmailFallbackLink($verifyUrl);

    $html = brEmailShell($inner, 'Confirm your email to activate your BR Dental Clinic patient account.');
    $text = "Hi {$greet}\n\n"
        . "Welcome to BR Dental Clinic! Please confirm your email address to finish setting up your patient account.\n\n"
        . "Verify Email Address:\n{$verifyUrl}\n\n"
        . "This link expires in 30 minutes. If you did not create this account, ignore this email.\n\n"
        . "BR Dental Clinic\n"
        . "73 Nyugan Road, Paliparan 1, Dasmariñas City, Cavite\n";

    // Fix greeting line in plain text (avoid double Hi)
    $text = str_replace("Hi {$greet}", $greet, $text);

    return ['subject' => $subject, 'html' => $html, 'text' => $text];
}

/** Optional welcome email after verification. */
function brWelcomeEmail(string $firstName, string $portalUrl): array
{
    $subject = 'Welcome to BR Dental Clinic — Your account is ready';
    $greet = $firstName !== '' ? 'Hi ' . $firstName : 'Hi there';

    $inner = brEmailHeading('Your account is ready')
        . brEmailParagraph($greet . ',')
        . brEmailParagraph('Welcome to BR Dental Clinic! Your email is verified and your patient account is active.')
        . brEmailParagraph('You can now book appointments, view your dental records, and manage your profile from the patient portal.')
        . brEmailCtaButton($portalUrl, 'Go to Patient Portal')
        . brEmailMutedNote('If you did not create this account, please contact the clinic so we can secure it.');

    $html = brEmailShell($inner, 'Your BR Dental Clinic patient account is active.');
    $text = $greet . ",\n\n"
        . "Welcome to BR Dental Clinic! Your email is verified and your patient account is active.\n"
        . "Book appointments, view dental records, and manage your profile online.\n\n"
        . "Patient Portal:\n{$portalUrl}\n\n"
        . "BR Dental Clinic\n"
        . "73 Nyugan Road, Paliparan 1, Dasmariñas City, Cavite\n";

    return ['subject' => $subject, 'html' => $html, 'text' => $text];
}
