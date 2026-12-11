<?php
// includes/appointment_status_observers.php - Observer Pattern for appointment
// status changes.
//
// api/appointments/status.php is the SUBJECT: it changes the status, then
// announces the change. It no longer calls notifications, activity logging or
// email itself. Each of those jobs is an OBSERVER that reacts on its own:
//
//   AppointmentStatusSubject            keeps the observers and notifies them
//   AppointmentStatusObserver           what every observer implements
//   AppointmentStatusChange             the event data passed to observers
//
//   PatientNotificationObserver         in-app notice to the patient
//   ActivityLogObserver                 audit entry in activity_logs
//   StaffNotificationObserver           in-app notices to admins / secretaries
//   EmailNotificationObserver           email to the patient
//
// Observers run in one of two phases:
//   IN_TRANSACTION  inside the database transaction, so they are saved together
//                   with the status change (an error rolls everything back).
//   AFTER_COMMIT    after the change is saved; an error is logged and never
//                   undoes the saved status change.
//
// To add a new reaction (for example an SMS), write another observer class and
// attach() it in status.php; the status logic itself does not change.

require_once __DIR__ . '/notifications.php';
require_once __DIR__ . '/activity.php';
require_once __DIR__ . '/appointment_email.php';

/** Everything an observer needs to know about one status change. */
final class AppointmentStatusChange
{
    public function __construct(
        public readonly int $appointmentId,
        public readonly string $from,
        public readonly string $to,
        /** Appointment row with patient, dentist and service names. */
        public readonly array $appointment,
        /** Appointment row read before the change (date/time before any move). */
        public readonly array $before,
        /** The signed-in user who made the change. */
        public readonly int $actorId,
        /** Active no-show strikes after this change (No-show only). */
        public readonly ?int $strikeNumber = null,
        /** Transaction (invoice) opened by this change (Completed only). */
        public readonly ?int $invoiceId = null,
    ) {}

    /** "2026-12-11 at 09:00 AM" */
    public function when(): string
    {
        return "{$this->appointment['appointment_date']} at {$this->appointment['time_slot']}";
    }
}

interface AppointmentStatusObserver
{
    public function onStatusChanged(AppointmentStatusChange $change): void;
}

final class AppointmentStatusSubject
{
    public const IN_TRANSACTION = 'in_transaction';
    public const AFTER_COMMIT = 'after_commit';

    /** @var array<string, AppointmentStatusObserver[]> */
    private array $observers = [self::IN_TRANSACTION => [], self::AFTER_COMMIT => []];

    public function attach(AppointmentStatusObserver $observer, string $phase): void
    {
        if (!isset($this->observers[$phase])) throw new InvalidArgumentException("Unknown observer phase: $phase");
        $this->observers[$phase][] = $observer;
    }

    public function detach(AppointmentStatusObserver $observer): void
    {
        foreach ($this->observers as $phase => $list) {
            $this->observers[$phase] = array_values(array_filter($list, static fn ($o) => $o !== $observer));
        }
    }

    /** Tell every observer of this phase, in the order they were attached. */
    public function notify(AppointmentStatusChange $change, string $phase): void
    {
        foreach ($this->observers[$phase] ?? [] as $observer) {
            if ($phase === self::IN_TRANSACTION) {
                // Let errors reach status.php so the whole change is rolled back.
                $observer->onStatusChanged($change);
                continue;
            }
            try {
                $observer->onStatusChanged($change);
            } catch (Throwable $e) {
                error_log(get_class($observer) . ' failed: ' . $e->getMessage());
            }
        }
    }
}

/** In-app notification to the patient (saved in the same transaction). */
final class PatientNotificationObserver implements AppointmentStatusObserver
{
    public function __construct(private PDO $pdo) {}

    public function onStatusChanged(AppointmentStatusChange $change): void
    {
        $date = $change->appointment['appointment_date'];
        $time = $change->appointment['time_slot'];
        $messages = [
            'Approved'    => "Your appointment on $date at $time has been approved.",
            'Completed'   => "Your appointment on $date at $time has been completed. Thank you for visiting.",
            'Cancelled'   => "Your appointment on $date at $time has been cancelled.",
            'Rescheduled' => "Your appointment on $date at $time has been rescheduled.",
            'No-show'     => $change->strikeNumber >= 2
                ? "You were marked as a no-show for your appointment on $date at $time. Your account is temporarily suspended after two missed appointments. Contact the clinic to request a review or appeal."
                : "You were marked as a no-show for your appointment on $date at $time. This is your first missed-appointment warning. Please contact the clinic if this is incorrect.",
            'Pending'     => "Your appointment on $date at $time is pending approval.",
        ];
        if (!isset($messages[$change->to])) return;
        createLinkedNotification($this->pdo, (int)$change->appointment['patient_id'], $messages[$change->to], 'appointment', $change->appointmentId);
    }
}

/** Audit entry for the status change (saved in the same transaction). */
final class ActivityLogObserver implements AppointmentStatusObserver
{
    public function __construct(private PDO $pdo) {}

    public function onStatusChanged(AppointmentStatusChange $change): void
    {
        logActivity(
            $this->pdo,
            'appointment.status',
            'appointments',
            $change->appointmentId,
            "Appointment #{$change->appointmentId} status changed from {$change->from} to {$change->to}.",
            ['from' => $change->from, 'to' => $change->to]
        );
    }
}

/** In-app notifications to clinic staff (after the change is saved). */
final class StaffNotificationObserver implements AppointmentStatusObserver
{
    public function __construct(private PDO $pdo) {}

    public function onStatusChanged(AppointmentStatusChange $change): void
    {
        $id = $change->appointmentId;
        $patientName = $change->appointment['patient_name'] ?? '';
        $when = $change->when();
        // Dentists have no login accounts, so other Super Admins and the
        // secretaries are told; the person who made the change is skipped.
        if (in_array($change->to, ['Approved', 'Completed', 'No-show'], true)) {
            $message = "Appointment #$id is now {$change->to} ($patientName, $when).";
            $admins = $this->pdo->prepare("SELECT id FROM users WHERE role = 'super-admin' AND id <> ?");
            $admins->execute([$change->actorId]);
            foreach ($admins->fetchAll() as $admin) {
                createLinkedNotification($this->pdo, (int)$admin['id'], $message, 'appointment', $id);
            }
            notifySecretaries($this->pdo, $message, 'appointment', $id, $change->actorId);
        }
        // A completed visit opens a new transaction (invoice) for billing.
        if ($change->to === 'Completed' && $change->invoiceId) {
            notifySecretaries($this->pdo, "New transaction for $patientName ($when) is ready for payment.", 'transaction', $change->invoiceId, $change->actorId);
        }
    }
}

/** Email to the patient (after the change is saved; sent after the response). */
final class EmailNotificationObserver implements AppointmentStatusObserver
{
    private const EVENTS = [
        'Approved'    => 'approved',
        'Cancelled'   => 'cancelled',
        'No-show'     => 'no_show',
        'Rescheduled' => 'rescheduled',
        'Completed'   => 'completed',
        'Pending'     => 'rescheduled_pending',
    ];

    /** What the API reports back: queued / not-configured / no-address / not-applicable. */
    private string $emailStatus = 'not-applicable';

    public function __construct(private PDO $pdo) {}

    public function emailStatus(): string
    {
        return $this->emailStatus;
    }

    public function onStatusChanged(AppointmentStatusChange $change): void
    {
        if (!isset(self::EVENTS[$change->to])) return;
        $apt = $change->appointment;
        $appointmentId = $change->appointmentId;
        $oldDate = (string)($change->before['appointment_date'] ?? '');
        $oldTime = (string)($change->before['time_slot'] ?? '');
        $moved = ($oldDate !== '' && $oldDate !== (string)$apt['appointment_date'])
            || ($oldTime !== '' && $oldTime !== (string)$apt['time_slot']);
        $context = [
            'event' => self::EVENTS[$change->to],
            'patient_name' => (string)($apt['patient_name'] ?? ''),
            'appointment_id' => $appointmentId,
            'date' => (string)$apt['appointment_date'],
            'time' => (string)$apt['time_slot'],
            'service' => (string)($apt['service_name'] ?? ''),
            'dentist' => (string)($apt['dentist_name'] ?? ''),
            'visit_type' => (string)($apt['visit_type'] ?? ''),
            'old_date' => $moved ? $oldDate : '',
            'old_time' => $moved ? $oldTime : '',
        ];
        // Delivery runs after the response: report only whether it was queued
        // or configured, never that Gmail delivered it.
        if ($change->to === 'Approved') {
            $this->emailStatus = empty($apt['patient_email']) ? 'no-address' : (mailerConfigured() ? 'queued' : 'not-configured');
        }
        $email = (string)($apt['patient_email'] ?? '');
        $followupMail = $this->pdo->prepare('SELECT id FROM appointment_followup_notifications WHERE appointment_id = ?');
        $followupMail->execute([$appointmentId]);
        if ($followupMail->fetchColumn()) {
            // Follow-up checkups record whether their email was delivered.
            if ($email !== '') {
                $pdo = $this->pdo;
                sendAppointmentEmailsAfterResponse([[
                    'to' => $email,
                    'context' => $context,
                    'label' => "status:{$change->to}",
                    'after_result' => static function (string $delivery) use ($pdo, $appointmentId): void {
                        $stmt = $pdo->prepare('UPDATE appointment_followup_notifications
                            SET email_status = ?, attempted_at = NOW(), delivered_at = IF(? = \'sent\', NOW(), NULL)
                            WHERE appointment_id = ?');
                        $stmt->execute([$delivery, $delivery, $appointmentId]);
                    },
                ]]);
            } else {
                $this->pdo->prepare("UPDATE appointment_followup_notifications SET email_status = 'skipped', attempted_at = NOW(), delivered_at = NULL WHERE appointment_id = ?")
                    ->execute([$appointmentId]);
            }
        } elseif ($email !== '') {
            sendAppointmentEmailsAfterResponse([['to' => $email, 'context' => $context, 'label' => "status:{$change->to}"]]);
        }
    }
}
