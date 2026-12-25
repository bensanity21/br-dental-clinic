<?php
/**
 * includes/appointment_email.php - Patient/clinic emails for appointment lifecycle.
 *
 * Delivery is best-effort and post-commit: callers must never fail a successful
 * booking or status change because SMTP is slow or unavailable.
 */
require_once __DIR__ . '/../config/config.php';
require_once __DIR__ . '/mailer.php';
require_once __DIR__ . '/email_templates.php';

/** "2026-12-06" → "Saturday, December 6, 2026". Falls back to the raw value. */
function brFormatAppointmentDate(string $date): string
{
    $dt = DateTimeImmutable::createFromFormat('!Y-m-d', $date);
    if (!$dt) return $date;
    return $dt->format('l, F j, Y');
}

function brAppointmentPortalUrl(): string
{
    $base = defined('APP_BASE_URL') ? APP_BASE_URL : '';
    if ($base === '') {
        throw new RuntimeException('APP_BASE_URL is required before appointment links can be issued.');
    }
    return $base . '/patient';
}

/**
 * Build subject + HTML + text for one appointment event.
 *
 * @param array{
 *   event: 'booked'|'approved'|'cancelled'|'no_show'|'rescheduled'|'rescheduled_pending'|'completed',
 *   patient_name: string,
 *   appointment_id: int|string,
 *   date: string,
 *   time: string,
 *   service?: string,
 *   dentist?: string,
 *   visit_type?: string,
 *   old_date?: string,
 *   old_time?: string
 * } $ctx
 */
function brAppointmentEmail(array $ctx): array
{
    $event = (string)($ctx['event'] ?? '');
    $firstName = emailFirstNameLocal((string)($ctx['patient_name'] ?? ''));
    $greet = $firstName !== '' ? "Hi {$firstName}," : 'Hello,';
    $apptId = (string)($ctx['appointment_id'] ?? '');
    $when = brFormatAppointmentDate((string)($ctx['date'] ?? ''))
        . ' at ' . (string)($ctx['time'] ?? '');
    $service = trim((string)($ctx['service'] ?? ''));
    $dentist = trim((string)($ctx['dentist'] ?? ''));
    $portal = brAppointmentPortalUrl();
    $clinic = defined('CLINIC_NAME') ? CLINIC_NAME : 'BR Dental Clinic';
    $address = defined('CLINIC_ADDRESS') ? CLINIC_ADDRESS : '';
    $phone = defined('CLINIC_PHONE') ? CLINIC_PHONE : '';

    $detailLines = [];
    if ($service !== '') $detailLines[] = "Service: {$service}";
    $visitType = trim((string)($ctx['visit_type'] ?? ''));
    if ($visitType !== '') $detailLines[] = "Visit type: {$visitType}";
    if ($dentist !== '') $detailLines[] = "Dentist: {$dentist}";
    if ($apptId !== '') $detailLines[] = "Appointment #: {$apptId}";
    $detailText = $detailLines !== [] ? implode("\n", $detailLines) : '';
    $detailHtml = '';
    if ($detailLines !== []) {
        $rows = '';
        foreach ($detailLines as $line) {
            $rows .= '<tr><td style="padding:6px 0;font-size:14px;color:#3D4F5A;">'
                . htmlspecialchars($line, ENT_QUOTES, 'UTF-8')
                . '</td></tr>';
        }
        $detailHtml = '<table role="presentation" cellpadding="0" cellspacing="0" style="margin:0 0 16px;width:100%;background:#F7F9FB;border:1px solid #E5EAF0;border-radius:8px;padding:12px 16px;">'
            . $rows . '</table>';
    }

    $footer = "You received this message about your appointment with {$clinic}.";
    if ($phone !== '') {
        $footer .= ' Questions? Call ' . $phone . '.';
    }

    $map = [
        'booked' => [
            'subject' => "Appointment request received — {$when}",
            'heading' => 'Appointment request received',
            'body' => "We received your appointment request for {$when}. The clinic will review it and you will get another email once it is approved.",
            'cta' => 'View My Appointments',
            'preheader' => 'Your appointment request is pending clinic approval.',
        ],
        'approved' => [
            'subject' => "Appointment Approved / Confirmed — {$when}",
            'heading' => 'Appointment Approved / Confirmed',
            'body' => "Great news! Your appointment on {$when} has been approved. Please arrive a few minutes early. If you need to change or cancel, use the patient portal or contact the clinic.",
            'cta' => 'View My Appointments',
            'preheader' => 'Your appointment has been approved.',
        ],
        'cancelled' => [
            'subject' => "Appointment Cancelled — {$when}",
            'heading' => 'Appointment Cancelled',
            'body' => "Your appointment on {$when} has been cancelled. You can book a new time from the patient portal whenever you are ready.",
            'cta' => 'Book a New Appointment',
            'preheader' => 'Your appointment has been cancelled.',
        ],
        'no_show' => [
            'subject' => "Missed Appointment / No-Show Notice — {$when}",
            'heading' => 'Missed Appointment / No-Show Notice',
            'body' => "Our records show you did not attend your appointment on {$when}. If this was a mistake or you would like to rebook, please contact the clinic or book a new time in the portal.",
            'cta' => 'Contact / Rebook',
            'preheader' => 'You were marked as a no-show. Contact the clinic to rebook.',
        ],
        'rescheduled' => [
            'subject' => "Appointment rescheduled — {$when}",
            'heading' => 'Your appointment was rescheduled',
            'body' => "Your appointment has been moved to {$when}. Please confirm this new time works for you. If you need another change, use the patient portal.",
            'cta' => 'View My Appointments',
            'preheader' => 'Your appointment date or time has changed.',
        ],
        'rescheduled_pending' => [
            'subject' => "Reschedule requested — now {$when}",
            'heading' => 'Reschedule requested',
            'body' => "Your appointment was moved to {$when} and is now pending clinic approval. You will receive another email when the clinic approves the new time.",
            'cta' => 'View My Appointments',
            'preheader' => 'Your reschedule request is pending approval.',
        ],
        'completed' => [
            'subject' => "Visit Completed — Thank You — {$when}",
            'heading' => 'Visit Completed — Thank You',
            'body' => "Your appointment on {$when} has been marked completed. We look forward to seeing you again. You can review your visit details in the patient portal.",
            'cta' => 'Open Patient Portal',
            'preheader' => 'Your visit has been marked completed.',
        ],
    ];

    if (!isset($map[$event])) {
        throw new InvalidArgumentException('Unknown appointment email event: ' . $event);
    }
    $m = $map[$event];

    $oldNote = '';
    if (!empty($ctx['old_date']) && !empty($ctx['old_time'])) {
        $oldWhen = brFormatAppointmentDate((string)$ctx['old_date']) . ' at ' . (string)$ctx['old_time'];
        $oldNote = "Previous time: {$oldWhen}.";
    }

    $inner = brEmailHeading($m['heading'])
        . brEmailParagraph($greet)
        . brEmailParagraph($m['body'])
        . ($oldNote !== '' ? brEmailMutedNote($oldNote) : '')
        . $detailHtml
        . brEmailCtaButton($portal, $m['cta'])
        . brEmailMutedNote('For your security, never share your account password. The clinic will never ask for it by email.');

    $html = brEmailShell($inner, $m['preheader'], $footer);

    $text = $greet . "\n\n"
        . $m['heading'] . "\n\n"
        . $m['body'] . "\n\n";
    if ($oldNote !== '') $text .= $oldNote . "\n\n";
    if ($detailText !== '') $text .= $detailText . "\n\n";
    $text .= "Open the patient portal:\n{$portal}\n\n"
        . "{$clinic}\n";
    if ($address !== '') $text .= "Address: {$address}\n";
    if ($phone !== '') $text .= "Phone: {$phone}\n";

    return ['subject' => $m['subject'], 'html' => $html, 'text' => $text];
}

/** Local copy of first-name helper so this module does not depend on verification. */
function emailFirstNameLocal(string $fullName): string
{
    $full = trim($fullName);
    if ($full === '') return '';
    $parts = preg_split('/\s+/', $full);
    return (string)($parts[0] ?? '');
}

/**
 * Send one appointment lifecycle email.
 * @return string 'sent' | 'not-configured' | 'failed'
 */
function sendAppointmentEmail(string $toEmail, array $ctx): string
{
    if (!filter_var($toEmail, FILTER_VALIDATE_EMAIL)) {
        error_log('Appointment email skipped: invalid recipient address.');
        return 'failed';
    }
    try {
        $tpl = brAppointmentEmail($ctx);
    } catch (Throwable $e) {
        error_log('Appointment email template failed: ' . $e->getMessage());
        return 'failed';
    }
    return emailService()->send($toEmail, $tpl['subject'], $tpl['text'], $tpl['html']);
}

/**
 * Fire-and-forget helper for API endpoints (post-commit).
 * Never throws; logs transport/template failures only.
 */
function trySendAppointmentEmail(string $toEmail, array $ctx, string $label): string
{
    try {
        $result = sendAppointmentEmail($toEmail, $ctx);
        if ($result !== 'sent') {
            error_log("Appointment email ({$label}) not delivered: {$result}");
        }
        return $result;
    } catch (Throwable $e) {
        error_log("Appointment email ({$label}) failed: " . $e->getMessage());
        return 'failed';
    }
}

/**
 * Deliver appointment mail after the JSON response has been flushed so SMTP
 * latency cannot hold up the patient/admin portal. Delivery remains best-effort
 * and failures are logged by trySendAppointmentEmail().
 * @param array<int, array{to:string, context:array, label:string, after_result?:callable}> $deliveries
 */
function sendAppointmentEmailsAfterResponse(array $deliveries): void
{
    if (!$deliveries) return;
    // Hold the whole reply so its exact length is known when it is sent.
    ob_start();
    register_shutdown_function(static function () use ($deliveries): void {
        // Save the session before SMTP work so the next portal API requests
        // can render refreshed tables and notifications at once.
        if (session_status() === PHP_SESSION_ACTIVE) session_write_close();
        brFinishResponse();
        foreach ($deliveries as $delivery) {
            $result = trySendAppointmentEmail($delivery['to'], $delivery['context'], $delivery['label']);
            if (isset($delivery['after_result']) && is_callable($delivery['after_result'])) {
                try {
                    ($delivery['after_result'])($result);
                } catch (Throwable $e) {
                    error_log('Appointment email delivery status could not be saved.');
                }
            }
        }
    });
}

/**
 * Complete the reply to the browser while this script keeps running.
 * Flushing alone is not enough on Apache: without a length the browser waits
 * for the script to end, so every click would also wait for the mail server.
 */
function brFinishResponse(): void
{
    ignore_user_abort(true);
    foreach (['fastcgi_finish_request', 'litespeed_finish_request'] as $finish) {
        if (function_exists($finish)) {
            $finish();
            return;
        }
    }
    if (!headers_sent() && !ini_get('zlib.output_compression')) {
        $body = '';
        while (ob_get_level() > 0) $body = ob_get_clean() . $body;
        // Compression would drop the length again, so skip it for this reply.
        if (function_exists('apache_setenv')) @apache_setenv('no-gzip', '1');
        header('Content-Length: ' . strlen($body));
        header('Connection: close');
        echo $body;
    }
    while (ob_get_level() > 0) @ob_end_flush();
    @flush();
}

/** Clinic inbox for operational alerts (new bookings, etc.). */
function brClinicAlertEmail(): string
{
    $clinic = defined('CLINIC_EMAIL') && CLINIC_EMAIL !== '' ? CLINIC_EMAIL : '';
    if (filter_var($clinic, FILTER_VALIDATE_EMAIL)) return $clinic;
    error_log('Clinic appointment alert skipped: configure a valid CLINIC_ALERT_EMAIL recipient.');
    return '';
}
