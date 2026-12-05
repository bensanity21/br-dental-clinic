<?php
// includes/booking.php - Shared booking rules
// API entry points load db.php/config.php before this file. Keep this helper
// free of connection side effects so its pure schedule parsers are safe to
// load from the CLI test harness.

const BOOKING_TZ = 'Asia/Manila';


function parseBookingDate(string $date): ?DateTimeImmutable {
    $d = DateTimeImmutable::createFromFormat('!Y-m-d', $date, new DateTimeZone(BOOKING_TZ));
    return ($d && $d->format('Y-m-d') === $date) ? $d : null;
}

// "Monday to Saturday", "Mon-Sat", "Mon, Wed, Fri" -> [1..7]. null = invalid.
function operatingDayNumbers(?string $text): ?array {
    if ($text === null || trim($text) === '') return null;

    $names = [
        'mon' => 1, 'monday' => 1, 'tue' => 2, 'tues' => 2, 'tuesday' => 2,
        'wed' => 3, 'wednesday' => 3, 'thu' => 4, 'thur' => 4, 'thurs' => 4,
        'thursday' => 4, 'fri' => 5, 'friday' => 5, 'sat' => 6, 'saturday' => 6,
        'sun' => 7, 'sunday' => 7,
    ];
    $normalized = strtolower(trim($text));
    preg_match_all('/[a-z]+|[-–—,;&]/u', $normalized, $matches);
    $tokens = $matches[0];
    if (!$tokens || implode('', $tokens) !== preg_replace('/\s+/u', '', $normalized)) return null;

    $days = [];
    $previous = null;
    $pendingSeparator = null;
    $expectDay = true;
    foreach ($tokens as $token) {
        if (isset($names[$token])) {
            if (!$expectDay) return null;
            $day = $names[$token];
            if ($pendingSeparator === 'range' && $previous !== null) {
                for ($n = $previous; ; $n = $n % 7 + 1) {
                    $days[$n] = true;
                    if ($n === $day) break;
                }
            } else {
                $days[$day] = true;
            }
            $previous = $day;
            $pendingSeparator = null;
            $expectDay = false;
            continue;
        }

        if ($expectDay || $pendingSeparator !== null) return null;
        if ($token === 'to' || in_array($token, ['-', '–', '—'], true)) {
            $pendingSeparator = 'range';
        } elseif (in_array($token, [',', ';', '&'], true)) {
            $pendingSeparator = 'list';
        } else {
            return null;
        }
        $expectDay = true;
    }

    return (!$expectDay && $days) ? array_keys($days) : null;
}

function isClinicOpenOn(PDO $pdo, DateTimeImmutable $date): bool {
    $value = $pdo->query('SELECT operating_days FROM clinic_schedules WHERE id = 1')->fetchColumn();
    $text = is_string($value) ? $value : null;
    $days = operatingDayNumbers($text);
    if ($days === null) {
        static $loggedInvalidSchedule = false;
        if (!$loggedInvalidSchedule) {
            error_log('Invalid clinic operating_days configuration; bookings are blocked until it is corrected.');
            $loggedInvalidSchedule = true;
        }
        return false;
    }
    return in_array((int)$date->format('N'), $days, true);
}

function slotHasPassed(DateTimeImmutable $date, string $slot): bool {
    $tz = new DateTimeZone(BOOKING_TZ);
    $dt = DateTimeImmutable::createFromFormat('!Y-m-d h:i A', $date->format('Y-m-d') . ' ' . $slot, $tz);
    return !$dt || $dt <= new DateTimeImmutable('now', $tz);
}

function bookingTimeMinutes(string $slot): ?int {
    $tz = new DateTimeZone(BOOKING_TZ);
    foreach (['!h:i A', '!h:i a', '!H:i:s', '!H:i'] as $format) {
        $parsed = DateTimeImmutable::createFromFormat($format, trim($slot), $tz);
        $errors = DateTimeImmutable::getLastErrors();
        if ($parsed && ($errors === false || ($errors['warning_count'] === 0 && $errors['error_count'] === 0))) {
            return (int)$parsed->format('G') * 60 + (int)$parsed->format('i');
        }
    }
    return null;
}

/** Return active appointment intervals in minutes from midnight. */
function appointmentIntervals(PDO $pdo, int $dentistId, string $date, ?int $excludeAppointmentId = null): array {
    $sql = "SELECT a.id, a.time_slot, s.duration_minutes
        FROM appointments a
        JOIN services s ON s.id = a.service_id
        WHERE a.dentist_id = ? AND a.appointment_date = ?
          AND a.status IN ('Pending','Approved','Rescheduled','Completed')";
    $params = [$dentistId, $date];
    if ($excludeAppointmentId !== null) {
        $sql .= ' AND a.id <> ?';
        $params[] = $excludeAppointmentId;
    }
    $stmt = $pdo->prepare($sql);
    $stmt->execute($params);

    $intervals = [];
    foreach ($stmt->fetchAll() as $row) {
        $start = bookingTimeMinutes((string)$row['time_slot']);
        $duration = (int)$row['duration_minutes'];
        if ($start === null || $duration < BOOKING_MIN_SERVICE_DURATION || $duration > BOOKING_MAX_SERVICE_DURATION) {
            // A malformed existing appointment blocks the day rather than
            // being silently ignored by the overlap check.
            $intervals[] = ['id' => (int)$row['id'], 'start' => 0, 'end' => 24 * 60];
            continue;
        }
        $intervals[] = ['id' => (int)$row['id'], 'start' => $start, 'end' => $start + $duration];
    }
    return $intervals;
}

function bookingHasOverlap(array $intervals, int $start, int $duration): bool {
    $end = $start + $duration;
    foreach ($intervals as $interval) {
        if ($start < $interval['end'] && $interval['start'] < $end) return true;
    }
    return false;
}

function takenSlots(PDO $pdo, int $dentistId, string $date): array {
    // Compatibility helper for code that only needs existing start labels.
    $stmt = $pdo->prepare("SELECT time_slot FROM appointments
        WHERE dentist_id = ? AND appointment_date = ?
          AND status IN ('Pending','Approved','Rescheduled','Completed')");
    $stmt->execute([$dentistId, $date]);
    return $stmt->fetchAll(PDO::FETCH_COLUMN);
}

const BOOKING_SLOT_INTERVAL_MINUTES = 60; // allowed appointment start-time cadence
const BOOKING_MIN_SERVICE_DURATION = 15;
const BOOKING_MAX_SERVICE_DURATION = 480;
function operatingHourRange(string $text): ?array {
    if (!preg_match('/(\d{1,2})(?::(\d{2}))?\s*(am|pm)\s*(?:-|–|—|to)\s*(\d{1,2})(?::(\d{2}))?\s*(am|pm)/i', $text, $m)) return null;
    $toMin = function (string $h, string $min, string $ap): int {
        $h = (int)$h % 12;
        if (strtolower($ap) === 'pm') $h += 12;
        return $h * 60 + (int)$min;
    };
    $open = $toMin($m[1], $m[2] ?: '0', $m[3]);
    $close = $toMin($m[4], $m[5] ?: '0', $m[6]);
    return $close > $open ? [$open, $close] : null;
}

function bookingSlots(PDO $pdo): array {
    $text = (string)$pdo->query('SELECT operating_hours FROM clinic_schedules WHERE id = 1')->fetchColumn();
    [$open, $close] = operatingHourRange($text) ?? operatingHourRange(CLINIC_HOURS);
    $base = new DateTimeImmutable('today', new DateTimeZone(BOOKING_TZ));
    $slots = [];
    for ($m = $open; $m + BOOKING_SLOT_INTERVAL_MINUTES <= $close; $m += BOOKING_SLOT_INTERVAL_MINUTES) {
        $slots[] = $base->setTime(intdiv($m, 60), $m % 60)->format('h:i A');
    }
    return $slots;
}

/**
 * A dentist's working window for one weekday.
 * Returns [startMinute, endMinute], or null when the dentist does not work
 * that day. A dentist with no availability rows at all follows the clinic
 * schedule, so accounts created before this feature keep working.
 */
/** Dentist schedule status: default | active | unavailable (all days off). */
function dentistScheduleStatus(PDO $pdo, int $dentistId): string {
    $stmt = $pdo->prepare('SELECT has_custom_schedule FROM dentists WHERE id = ?');
    $stmt->execute([$dentistId]);
    $row = $stmt->fetch();
    if (!$row) return 'unavailable';
    $custom = (int)($row['has_custom_schedule'] ?? 0) === 1;
    if (!$custom) return 'default';
    $count = $pdo->prepare('SELECT COUNT(*) FROM dentist_availability WHERE dentist_id = ?');
    $count->execute([$dentistId]);
    return ((int)$count->fetchColumn() > 0) ? 'active' : 'unavailable';
}

/** Weekdays (1-7) the dentist works; empty when unavailable. */
function dentistWorkingWeekdays(PDO $pdo, int $dentistId): array {
    $status = dentistScheduleStatus($pdo, $dentistId);
    if ($status === 'unavailable') return [];
    if ($status === 'default') {
        $text = (string)$pdo->query('SELECT operating_days FROM clinic_schedules WHERE id = 1')->fetchColumn();
        return operatingDayNumbers($text) ?: [];
    }
    $stmt = $pdo->prepare('SELECT weekday FROM dentist_availability WHERE dentist_id = ? ORDER BY weekday');
    $stmt->execute([$dentistId]);
    return array_map('intval', $stmt->fetchAll(PDO::FETCH_COLUMN));
}

function dentistHoursForDate(PDO $pdo, int $dentistId, DateTimeImmutable $date): ?array {
    $weekday = (int)$date->format('N');
    $status = dentistScheduleStatus($pdo, $dentistId);

    // Explicitly all-days-off after a save: never fall back to clinic hours.
    if ($status === 'unavailable') {
        return null;
    }

    // Never configured: inherit clinic hours for that weekday.
    if ($status === 'default') {
        if (!isClinicOpenOn($pdo, $date)) return null;
        $text = (string)$pdo->query('SELECT operating_hours FROM clinic_schedules WHERE id = 1')->fetchColumn();
        return operatingHourRange($text) ?? operatingHourRange(CLINIC_HOURS);
    }

    // Custom schedule: only listed weekdays have hours.
    $stmt = $pdo->prepare('SELECT start_minute, end_minute FROM dentist_availability WHERE dentist_id = ? AND weekday = ?');
    $stmt->execute([$dentistId, $weekday]);
    $row = $stmt->fetch();
    if ($row) {
        return [(int)$row['start_minute'], (int)$row['end_minute']];
    }
    return null;
}
/** Is the dentist taking a specific dated day off? */
function dentistIsOffOn(PDO $pdo, int $dentistId, string $date): ?string {
    $stmt = $pdo->prepare('SELECT reason FROM dentist_days_off WHERE dentist_id = ? AND off_date = ?');
    $stmt->execute([$dentistId, $date]);
    $row = $stmt->fetch();
    if (!$row) return null;
    return $row['reason'] ?: 'Day off';
}

/**
 * Bookable slots for one dentist on one date.
 * Each entry: ['time' => 'h:i A', 'available' => bool, 'reason' => ?string]
 * reason is one of: closed, off, passed, booked
 */
function dentistSlotsForDate(PDO $pdo, int $dentistId, DateTimeImmutable $date, int $durationMinutes = BOOKING_SLOT_INTERVAL_MINUTES): array {
    $dateStr = $date->format('Y-m-d');
    $clinicOpen = isClinicOpenOn($pdo, $date);
    $dayOff = $clinicOpen ? dentistIsOffOn($pdo, $dentistId, $dateStr) : null;
    $hours = ($clinicOpen && $dayOff === null) ? dentistHoursForDate($pdo, $dentistId, $date) : null;
    $intervals = $hours ? appointmentIntervals($pdo, $dentistId, $dateStr) : [];
    $durationValid = $durationMinutes >= BOOKING_MIN_SERVICE_DURATION && $durationMinutes <= BOOKING_MAX_SERVICE_DURATION;
    $slots = [];

    foreach (bookingSlots($pdo) as $slot) {
        $reason = null;
        $start = bookingTimeMinutes($slot);
        if (!$clinicOpen) {
            $reason = 'closed';
        } elseif ($dayOff !== null || $hours === null) {
            $reason = 'off';
        } elseif (!$durationValid || $start === null) {
            $reason = 'off';
        } else {
            [$open, $close] = $hours;
            if ($start < $open || $start + $durationMinutes > $close) {
                $reason = 'off';
            } elseif (slotHasPassed($date, $slot)) {
                $reason = 'passed';
            } elseif (bookingHasOverlap($intervals, $start, $durationMinutes)) {
                $reason = 'booked';
            }
        }
        $slots[] = ['time' => $slot, 'available' => $reason === null, 'reason' => $reason];
    }

    return $slots;
}
