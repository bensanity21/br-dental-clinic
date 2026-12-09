<?php
/**
 * tests/run.php - dependency-free API test suite.
 *
 * Usage:
 *   php tests/run.php              run every suite
 *   php tests/run.php auth         run one suite (auth, authz, appointments,
 *                                  users, reports, reset, sessions, regression, qa)
 *
 * Runs the real endpoints over HTTP against an isolated test database.
 */

if (PHP_SAPI !== 'cli') {
    http_response_code(404);
    exit;
}

require_once __DIR__ . '/bootstrap.php';
require_once __DIR__ . '/qa-regressions.php';
require_once __DIR__ . '/archive-schema-sync.php';
require_once __DIR__ . '/api-error-helpers.php';
require_once __DIR__ . '/email-verify-ux.php';

$only = $argv[1] ?? null;

echo "BR Dental Clinic - API test suite\n";
echo "Database: " . TEST_DB . "   Server: " . TEST_BASE . "\n";

testResetDatabase();
testServerEnsure();

$t = new TestRunner();
$started = microtime(true);

try {
    // ---------------------------------------------------------------- auth
    if ($only === null || $only === 'auth') {
        $t->suite('Authentication');

        testClearRateLimits();
        $anon = new TestClient('anonymous');
        [$s, $r] = $anon->get('api/auth/me.php');
        $t->eq(false, $r['success'] ?? null, 'unauthenticated session is rejected');

        [$s, $r] = $anon->login('admin@brdental.com', 'wrong-password');
        $t->eq(false, $r['success'] ?? null, 'wrong password is rejected');

        [$s, $r] = $anon->login('nobody@example.com', 'TestPass123!');
        $t->eq(false, $r['success'] ?? null, 'unknown email is rejected');
        $t->ok(
            stripos((string)($r['message'] ?? ''), 'invalid') !== false,
            'unknown email gives the same message as a wrong password (no enumeration)',
            (string)($r['message'] ?? '')
        );

        // The pair and account counters are checked and updated under row
        // locks, so five sequential failures exhaust the same five-attempt
        // allowance used by concurrent requests.
        testClearRateLimits();
        $throttled = new TestClient('throttled-login');
        for ($i = 0; $i < 5; $i++) {
            [$attemptStatus, $attemptResponse] = $throttled->login('jane@test.com', 'wrong-password');
            $t->eq(200, $attemptStatus, 'failed password attempt is recorded before lockout');
            $t->ok(($attemptResponse['success'] ?? true) === false, 'failed password remains a generic auth failure');
        }
        [$s, $r] = $throttled->login('jane@test.com', 'wrong-password');
        $t->eq(429, $s, 'the sixth failed account+IP attempt is rate limited');

        // One account counter is shared across IP keys.
        testClearRateLimits();
        require_once testProjectRoot() . '/includes/login_rate_limit.php';
        $ratePdo = testPdoFor(TEST_DB);
        for ($i = 1; $i <= 5; $i++) {
            $ratePdo->beginTransaction();
            $limit = lockLoginRateLimits($ratePdo, 'jane@test.com', '198.51.100.' . $i);
            $t->eq(true, $limit['allowed'], 'account-wide attempt from a separate IP is counted');
            recordLoginRateLimitFailure($ratePdo, $limit['keys']);
            $ratePdo->commit();
        }
        $accountBlocked = new TestClient('account-wide-limit');
        [$s] = $accountBlocked->login('jane@test.com', 'TestPass123!');
        $t->eq(429, $s, 'five failures across IPs block the account on another IP');
        testClearRateLimits();

        $admin = new TestClient('admin');
        [$s, $r] = $admin->login('admin@brdental.com', 'TestPass123!');
        $t->eq(true, $r['success'] ?? null, 'valid credentials log in');
        $t->ok(!empty($r['data']['csrf_token']), 'login returns a CSRF token');
        $t->ok(
            !isset($r['data']['password_hash']),
            'login response never contains a password hash'
        );

        [$s, $r] = $admin->post('api/auth/password.php', [
            'current_password' => 'TestPass123!',
            'new_password' => str_repeat("\xC3\xA9", 37),
            'confirm_password' => str_repeat("\xC3\xA9", 37),
        ]);
        $t->eq(400, $s, 'password change rejects a password over 72 characters');
        $t->ok(str_contains((string)($r['message'] ?? ''), '72 characters'), 'password change explains the character limit');

        [$s, $r] = $admin->get('api/auth/me.php');
        $t->eq(true, $r['success'] ?? null, 'authenticated session is accepted');

        [$s, $r] = $admin->post('api/auth/logout.php');
        $t->eq(true, $r['success'] ?? null, 'logout succeeds');
        [$s, $r] = $admin->get('api/auth/me.php');
        $t->eq(false, $r['success'] ?? null, 'session is dead after logout');

        testClearRateLimits();
        $secretary = new TestClient('secretary');
        [$s, $r] = $secretary->login('secretary@test.com', 'TestPass123!');
        $t->eq(true, $r['success'] ?? null, 'Secretary must enroll in MFA before signing in');
        [$s, $r] = $secretary->get('api/auth/me.php');
        $t->eq('secretary', $r['data']['user']['role'] ?? null, 'Secretary MFA enrollment creates the staff session');
        [$s, $r] = $secretary->get('api/followups.php?status=open');
        $t->eq(true, $r['success'] ?? null, 'Secretary session can access Follow-Ups');
        $secretary->post('api/auth/logout.php');
        [$s, $r] = $secretary->login('secretary@test.com', 'TestPass123!');
        $t->eq(true, $r['success'] ?? null, 'subsequent Secretary sign-in requires and completes MFA');
        [$s, $r] = $secretary->get('api/auth/me.php');
        $t->eq('secretary', $r['data']['user']['role'] ?? null, 'Secretary MFA challenge restores the staff session');
        $secretary->post('api/auth/logout.php');
    }

    // ------------------------------------------------------------- authz
    if ($only === null || $only === 'authz') {
        $t->suite('Authorization (role enforcement)');

        $patient = new TestClient('patient');
        $patient->login('jane@test.com', 'TestPass123!');

        $adminOnly = [
            'api/users/list.php',
            'api/activity/list.php',
            'api/archives/list.php',
            'api/services/manage.php',
            'api/reports/generate.php?type=patients',
        ];
        foreach ($adminOnly as $ep) {
            [$s, $r] = $patient->get($ep);
            $t->ok(in_array($s, [401, 403], true), "patient is forbidden from $ep (got $s)");
        }

        // Role-scoped endpoints must still answer for the patient.
        [$s, $r] = $patient->get('api/dashboard/stats.php');
        $t->eq(true, $r['success'] ?? null, 'role-scoped dashboard answers a patient');

        // A patient cannot escalate their own role.
        [$s, $r] = $patient->patch('api/auth/profile.php', ['role' => 'super-admin']);
        [$s2, $me] = $patient->get('api/auth/me.php');
        $t->eq('patient', $me['data']['user']['role'] ?? null, 'patient cannot promote themselves via profile PATCH');

        $admin = new TestClient('admin');
        $admin->login('admin@brdental.com', 'TestPass123!');
        [$s, $r] = $admin->patch('api/users/update.php', ['id' => 1, 'role' => 'patient']);
        $t->ok(($r['success'] ?? true) === false, 'super-admin row cannot be demoted');

        // Patient must not reach the staff user directory (RBAC).
        [$s, $r] = $patient->get('api/users/list.php');
        $t->eq(403, $s, 'patient is forbidden from the user list');
        // Legacy doctor login role is gone; elena@ is no longer a doctor account.
        [$s, $r] = $admin->get('api/users/list.php?role=doctor');
        // Doctor filter is ignored / empty — only patient+super-admin exist.
        $t->eq(true, $r['success'] ?? null, 'user list with legacy doctor filter still succeeds for admin');
    }

    // -------------------------------------------------------- appointments
    if ($only === null || $only === 'appointments') {
        $t->suite('Appointments');

        // Resolve real IDs instead of hard-coding them: the seed file's
        // AUTO_INCREMENT values are not guaranteed to start at 1.
        $pdo = testPdoFor(TEST_DB);
        $serviceId = (int)$pdo->query("SELECT id FROM services WHERE is_active = 1 ORDER BY id LIMIT 1")->fetchColumn();
        $dentistId = (int)$pdo->query("SELECT id FROM dentists ORDER BY id LIMIT 1")->fetchColumn();
        $t->ok($serviceId > 0, 'test fixture: an active service exists');
        $t->ok($dentistId > 0, 'test fixture: a dentist exists');

        // Guest appointment choices survive when browser storage is unavailable:
        // the same PHP session carries the encrypted selection through login.
        $guestChoice = new TestClient('guestBookingChoice');
        $choice = [
            'service_id' => $serviceId,
            'dentist_id' => $dentistId,
            'appointment_date' => (new DateTimeImmutable('+60 days', new DateTimeZone('Asia/Manila')))->format('Y-m-d'),
            'time_slot' => '09:00 AM',
            'payment_method' => 'E-Wallet',
            'payment_country_code' => '+63',
            'payment_mobile_number' => '9123456789',
        ];
        [$s, $r] = $guestChoice->post('api/booking-intent.php', $choice);
        $t->eq(true, $r['success'] ?? null, 'guest booking choice can be saved in the server session', (string)($r['message'] ?? 'HTTP ' . $s));
        [$s, $r] = $guestChoice->login('jane@test.com', 'TestPass123!');
        $t->eq(true, $r['success'] ?? null, 'patient can sign in after saving a guest booking choice');
        [$s, $r] = $guestChoice->get('api/booking-intent.php');
        $savedChoice = $r['data']['booking'] ?? [];
        $t->eq($choice['service_id'], $savedChoice['service_id'] ?? null, 'saved service survives login');
        $t->eq($choice['dentist_id'], $savedChoice['dentist_id'] ?? null, 'saved dentist survives login');
        $t->eq($choice['appointment_date'], $savedChoice['appointment_date'] ?? null, 'saved appointment date survives login');
        $t->eq($choice['time_slot'], $savedChoice['time_slot'] ?? null, 'saved appointment time survives login');
        $t->eq($choice['payment_method'], $savedChoice['payment_method'] ?? null, 'saved payment method survives login');
        $t->eq($choice['payment_mobile_number'], $savedChoice['payment_mobile_number'] ?? null, 'saved payment preference survives login');
        [$s, $r] = $guestChoice->delete('api/booking-intent.php');
        $t->eq(true, $r['success'] ?? null, 'patient can clear a saved booking choice with CSRF protection');
        $guestChoice->post('api/auth/logout.php');

        testClearRateLimits();
        $patient = new TestClient('patient');
        $patient->login('jane@test.com', 'TestPass123!');

        // Use a future date the configured clinic and dentist actually offer.
        // The old fixed +45 day date could land on Sunday, which must be closed
        // now that invalid and closed operating days correctly fail closed.
        $date = null;
        $offeredTimes = [];
        $startDate = new DateTimeImmutable('+45 days', new DateTimeZone('Asia/Manila'));
        for ($offset = 0; $offset <= 14 && $date === null; $offset++) {
            $candidate = $startDate->modify('+' . $offset . ' days')->format('Y-m-d');
            [$slotStatus, $slotResponse] = $patient->get(
                'api/appointments/slots.php?date=' . $candidate . '&dentist_id=' . $dentistId . '&service_id=' . $serviceId
            );
            $freeSlots = array_values(array_filter(
                $slotResponse['data']['slots'] ?? [],
                static fn($slot) => !empty($slot['available'])
            ));
            if ($slotStatus === 200 && count($freeSlots) >= 3) {
                $date = $candidate;
                $offeredTimes = array_column($freeSlots, 'time');
            }
        }
        $t->ok($date !== null, 'test fixture has a future date with three available slots');
        if ($date === null) {
            $date = $startDate->format('Y-m-d'); // allow remaining assertions to report normally
            $offeredTimes = ['09:00 AM', '10:00 AM', '11:00 AM'];
        }
        $payload = [
            'service_id'       => $serviceId,
            'dentist_id'       => $dentistId,
            'appointment_date' => $date,
            'time_slot'        => $offeredTimes[0],
            'notes'            => 'Automated test booking',
        ];

        [$s, $r] = $patient->post('api/appointments/book.php', $payload);
        $t->eq(true, $r['success'] ?? null, 'patient can book an appointment');
        $bookedId = (int)($r['data']['id'] ?? $r['data']['appointment_id'] ?? 0);
        $storedNotes = $pdo->prepare('SELECT notes FROM appointments WHERE id = ?');
        $storedNotes->execute([$bookedId]);
        $storedNote = $storedNotes->fetchColumn();
        $t->ok(is_string($storedNote) && str_starts_with($storedNote, 'v2:'), 'appointment notes are encrypted at rest');
        [$s, $mineResponse] = $patient->get('api/appointments/mine.php');
        $visibleNote = null;
        foreach (($mineResponse['data'] ?? []) as $appointment) {
            if ((int)$appointment['id'] === $bookedId) { $visibleNote = $appointment['notes'] ?? null; break; }
        }
        $t->eq('Automated test booking', $visibleNote, 'patient appointment view decrypts their own notes');

        // Same dentist + date + slot must be refused.
        testClearRateLimits();
        $second = new TestClient('patient2');
        $second->login('cagurol2benedict1@gmail.com', 'TestPass123!');
        [$s, $r] = $second->post('api/appointments/book.php', $payload);
        $t->ok(
            ($r['success'] ?? true) === false,
            'double booking the same slot is refused',
            (string)($r['message'] ?? '')
        );

        // A different slot is fine. Booking is hourly, so use an offered slot.
        $payload2 = $payload;
        $payload2['time_slot'] = $offeredTimes[1];
        [$s, $r] = $second->post('api/appointments/book.php', $payload2);
        $t->eq(true, $r['success'] ?? null, 'a different slot books fine', (string)($r['message'] ?? ''));

        // A pending appointment can be rescheduled once; its encrypted notes remain readable.
        [$s, $r] = $patient->patch('api/appointments/reschedule.php', [
            'id' => $bookedId,
            'appointment_date' => $date,
            'time_slot' => $offeredTimes[2],
        ]);
        $t->eq(true, $r['success'] ?? null, 'patient can reschedule a pending appointment', (string)($r['message'] ?? ''));
        $t->eq('Pending', $r['data']['status'] ?? null, 'reschedule returns the re-approval status');
        [$s, $mineResponse] = $patient->get('api/appointments/mine.php');
        $visibleNote = null;
        foreach (($mineResponse['data'] ?? []) as $appointment) {
            if ((int)$appointment['id'] === $bookedId) { $visibleNote = $appointment['notes'] ?? null; break; }
        }
        $t->eq('Automated test booking', $visibleNote, 'rescheduled appointment notes remain readable');

        // A slot the clinic does not offer is rejected (booking is hourly).
        $payload3 = $payload;
        $payload3['time_slot'] = '11:30 AM';
        [$s, $r] = $second->post('api/appointments/book.php', $payload3);
        $t->ok(($r['success'] ?? true) === false, 'a non-hourly slot is rejected');

        // Missing fields are rejected.
        [$s, $r] = $patient->post('api/appointments/book.php', ['service_id' => $serviceId]);
        $t->ok(($r['success'] ?? true) === false, 'incomplete booking is rejected');

        // A patient cannot decide the status of their own appointment.
        [$s, $r] = $patient->patch('api/appointments/status.php', ['id' => $bookedId, 'status' => 'No-show']);
        $t->ok(in_array($s, [401, 403], true), 'patient cannot set appointment status (got ' . $s . ')');

        // Admin can, and No-show frees the slot.
        $admin = new TestClient('admin');
        $admin->login('admin@brdental.com', 'TestPass123!');
        [$s, $schedule] = $admin->get('api/dentists/availability.php?dentist_id=' . $dentistId);
        $daysOffWithConflict = $schedule['data']['days_off'] ?? [];
        $daysOffWithConflict[] = ['off_date' => $date, 'reason' => 'QA conflict'];
        [$s, $r] = $admin->patch('api/dentists/availability.php', [
            'dentist_id' => $dentistId,
            'availability' => $schedule['data']['availability'] ?? [],
            'days_off' => $daysOffWithConflict,
        ]);
        $t->eq(409, $s, 'a day off conflicting with live appointments is rejected under the dentist lock');

        [$s, $allResponse] = $admin->get('api/appointments/all.php?limit=200');
        $adminVisibleNote = null;
        foreach (($allResponse['data'] ?? []) as $appointment) {
            if ((int)$appointment['id'] === $bookedId) { $adminVisibleNote = $appointment['notes'] ?? null; break; }
        }
        $t->eq('Automated test booking', $adminVisibleNote, 'authorized admin appointment view decrypts notes');
        [$s, $r] = $admin->patch('api/appointments/status.php', ['id' => $bookedId, 'status' => 'No-show']);
        $t->eq(true, $r['success'] ?? null, 'admin can mark an appointment No-show', (string)($r['message'] ?? ''));

        // A two-hour service blocks the following hourly start, even though its
        // start label differs; duration edits are refused while it is booked.
        $longName = 'QA overlap ' . bin2hex(random_bytes(4));
        $shortName = 'QA short ' . bin2hex(random_bytes(4));
        $insertService = $pdo->prepare('INSERT INTO services (service_name, description, price, duration_minutes, is_active) VALUES (?, ?, 0, ?, 1)');
        $insertService->execute([$longName, 'Test-only long service', 120]);
        $longServiceId = (int)$pdo->lastInsertId();
        $insertService->execute([$shortName, 'Test-only short service', 30]);
        $shortServiceId = (int)$pdo->lastInsertId();
        $overlapBooking = null;
        $startDate = new DateTimeImmutable('+60 days', new DateTimeZone('Asia/Manila'));
        for ($offset = 0; $offset < 30 && $overlapBooking === null; $offset++) {
            $candidate = $startDate->modify('+' . $offset . ' days')->format('Y-m-d');
            [$slotStatus, $slotResponse] = $patient->get('api/appointments/slots.php?date=' . $candidate . '&dentist_id=' . $dentistId . '&service_id=' . $longServiceId);
            $candidateSlots = $slotResponse['data']['slots'] ?? [];
            for ($i = 0; $slotStatus === 200 && $i + 1 < count($candidateSlots); $i++) {
                if (!empty($candidateSlots[$i]['available']) && !empty($candidateSlots[$i + 1]['available'])) {
                    $overlapBooking = [
                        'service_id' => $longServiceId,
                        'dentist_id' => $dentistId,
                        'appointment_date' => $candidate,
                        'time_slot' => $candidateSlots[$i]['time'],
                        'next_time' => $candidateSlots[$i + 1]['time'],
                    ];
                    break;
                }
            }
        }
        $t->ok($overlapBooking !== null, 'test fixture has two adjacent available start times');
        if ($overlapBooking !== null) {
            $nextTime = $overlapBooking['next_time'];
            unset($overlapBooking['next_time']);
            [$s, $r] = $patient->post('api/appointments/book.php', $overlapBooking);
            $t->eq(true, $r['success'] ?? null, 'long-duration service can be booked');
            $longAppointmentId = (int)($r['data']['id'] ?? 0);
            [$s, $slotResponse] = $patient->get('api/appointments/slots.php?date=' . $overlapBooking['appointment_date'] . '&dentist_id=' . $dentistId . '&service_id=' . $shortServiceId);
            $nextSlot = null;
            foreach (($slotResponse['data']['slots'] ?? []) as $slot) {
                if (($slot['time'] ?? '') === $nextTime) { $nextSlot = $slot; break; }
            }
            $t->eq(false, $nextSlot['available'] ?? true, 'overlap blocks the next hourly start in availability');
            [$s, $r] = $second->post('api/appointments/book.php', [
                'service_id' => $shortServiceId,
                'dentist_id' => $dentistId,
                'appointment_date' => $overlapBooking['appointment_date'],
                'time_slot' => $nextTime,
            ]);
            $t->eq(409, $s, 'transactional booking refuses overlapping start times');
            [$s] = $admin->patch('api/services/manage.php', ['id' => $longServiceId, 'duration_minutes' => 90]);
            $t->eq(409, $s, 'service duration cannot change while appointments are pending');
            [$s] = $admin->patch('api/appointments/status.php', ['id' => $longAppointmentId, 'status' => 'No-show']);
            $t->eq(200, $s, 'test long appointment can be released');
            [$s] = $admin->patch('api/services/manage.php', ['id' => $longServiceId, 'duration_minutes' => 90]);
            $t->eq(200, $s, 'duration can change after active appointments are released');
        }

        [$s, $r] = $admin->patch('api/appointments/status.php', ['id' => $bookedId, 'status' => 'Nonsense']);
        $t->ok(($r['success'] ?? true) === false, 'an invalid status is rejected');

        // No-show handling may suspend Jane after the second missed visit.
        // Keep that production behavior, but restore the shared test fixture
        // before later suites exercise ordinary patient access.
        $pdo->prepare('UPDATE users SET suspended_at = NULL, suspension_reason = NULL WHERE email = ?')
            ->execute(['jane@test.com']);

        // Slots are public read-only availability data so guests can choose a time.
        [$s, $r] = $patient->get('api/appointments/slots.php?date=' . $date . '&dentist_id=' . $dentistId);
        $t->eq(true, $r['success'] ?? null, 'a patient can read available slots');

        $anon = new TestClient('anon');
        [$s, $r] = $anon->get('api/appointments/slots.php?date=' . $date . '&dentist_id=' . $dentistId . '&service_id=' . $serviceId);
        $t->eq(200, $s, 'anonymous guest can read available slots');
        $t->eq(true, $r['success'] ?? null, 'public availability returns a successful response');
        $t->eq(false, isset($r['data']['appointments']) || isset($r['data']['patient']), 'public availability contains no patient or appointment records');
    }

    // --------------------------------------------------------------- users
    if ($only === null || $only === 'users') {
        $t->suite('User management');

        $admin = new TestClient('admin');
        $admin->login('admin@brdental.com', 'TestPass123!');

        [$s, $r] = $admin->get('api/users/list.php');
        $t->eq(true, $r['success'] ?? null, 'admin can list users');
        $t->ok(is_array($r['data'] ?? null) && count($r['data']) > 0, 'user list returns a non-empty collection');

        [$s, $r] = $admin->post('api/users/create.php', [
            'full_name' => 'Too Long Password',
            'email' => 'toolong-' . bin2hex(random_bytes(4)) . '@test.local',
            'password' => str_repeat("\xC3\xA9", 37),
            'role' => 'patient',
        ]);
        $t->eq(400, $s, 'admin-created account rejects a password over 72 characters');
        $t->ok(str_contains((string)($r['message'] ?? ''), '72 characters'), 'admin account validation explains the character limit');

        // Legacy doctor role is removed: create must refuse role=doctor.
        $doctorEmail = 'doctor' . time() . '@test.local';
        [$s, $r] = $admin->post('api/users/create.php', [
            'full_name' => 'Test Dentist',
            'email'     => $doctorEmail,
            'password'  => 'TestPass123!',
            'role'      => 'doctor',
            'phone_number' => '0917 555 0123',
        ]);
        $t->ok(($r['success'] ?? true) === false, 'creating a doctor login account is refused');
        $t->eq(400, $s, 'doctor role create returns HTTP 400');

        // Archived user snapshots retain the password hash for restoration,
        // while the archive-list response only contains summary fields.
        $archiveEmail = 'archive-' . bin2hex(random_bytes(4)) . '@test.local';
        [$s, $created] = $admin->post('api/users/create.php', [
            'full_name' => 'Test Archive User',
            'email' => $archiveEmail,
            'password' => 'ArchiveUserPass123!',
            'role' => 'patient',
        ]);
        $t->eq(true, $created['success'] ?? null, 'archive privacy fixture account is created');
        $archiveUserId = (int)($created['data']['user_id'] ?? 0);
        $archiveUser = testPdoFor(TEST_DB)->prepare('SELECT password_hash FROM users WHERE id = ?');
        $archiveUser->execute([$archiveUserId]);
        $archivePasswordHash = $archiveUser->fetchColumn();
        [$s, $r] = $admin->delete('api/users/delete.php', ['id' => $archiveUserId, 'table' => 'users']);
        $t->eq(true, $r['success'] ?? null, 'archive privacy fixture is archived');
        $archiveSnapshot = testPdoFor(TEST_DB)->prepare("SELECT id, record_data FROM archives WHERE original_table = 'users' AND record_id = ? ORDER BY id DESC LIMIT 1");
        $archiveSnapshot->execute([$archiveUserId]);
        $storedArchive = $archiveSnapshot->fetch();
        $storedRecord = json_decode((string)($storedArchive['record_data'] ?? ''), true);
        $t->eq($archivePasswordHash, $storedRecord['password_hash'] ?? null, 'server archive keeps the password hash for restore');
        [$s, $listed] = $admin->get('api/archives/list.php?table=users&q=' . rawurlencode($archiveEmail));
        $listedArchive = null;
        foreach (($listed['data'] ?? []) as $entry) {
            if ((int)($entry['id'] ?? 0) === (int)($storedArchive['id'] ?? 0)) { $listedArchive = $entry; break; }
        }
        $t->ok(is_array($listedArchive), 'sanitized archived user remains visible in the list');
        $t->eq('Test Archive User', $listedArchive['record_data']['full_name'] ?? null, 'archive summary still has its user name');
        $t->eq($archiveEmail, $listedArchive['record_data']['email'] ?? null, 'archive summary still has its email');
        $t->ok(!array_key_exists('password_hash', $listedArchive['record_data'] ?? []), 'archive-list response omits password_hash');
        $t->ok(!array_key_exists('phone_number', $listedArchive['record_data'] ?? []), 'archive-list response omits private phone data');
        [$s, $r] = $admin->post('api/archives/restore.php', ['id' => (int)($storedArchive['id'] ?? 0)]);
        $t->eq(true, $r['success'] ?? null, 'sanitized archive can still be restored from its full snapshot');
        $restoredHash = testPdoFor(TEST_DB)->prepare('SELECT password_hash FROM users WHERE email = ?');
        $restoredHash->execute([$archiveEmail]);
        $t->eq($archivePasswordHash, $restoredHash->fetchColumn(), 'restored account retains its original password hash');
        testPdoFor(TEST_DB)->prepare('DELETE FROM users WHERE email = ?')->execute([$archiveEmail]);

        // Nobody may create a super-admin through this endpoint.
        [$s, $r] = $admin->post('api/users/create.php', [
            'full_name' => 'Sneaky',
            'email'     => 'sneaky' . time() . '@test.local',
            'password'  => 'TestPass123!',
            'role'      => 'super-admin',
        ]);
        $t->ok(($r['success'] ?? true) === false, 'creating a super-admin is refused');

        // Duplicate email is refused (use an existing patient email fixture).
        [$s, $r] = $admin->post('api/users/create.php', [
            'full_name' => 'Dup',
            'email'     => 'jane@test.com',
            'password'  => 'TestPass123!',
            'role'      => 'patient',
        ]);
        $t->ok(($r['success'] ?? true) === false, 'duplicate email is refused');

        // Self-registration always lands as patient.
        testClearRateLimits();
        $anon = new TestClient('anon');
        [$s, $r] = $anon->post('api/signup.php', [
            'fullName' => 'Long Password',
            'email' => 'signup-long-' . bin2hex(random_bytes(4)) . '@test.local',
            'password' => str_repeat("\xC3\xA9", 37),
        ]);
        $t->eq(400, $s, 'public signup rejects a password over 72 characters');
        $t->ok(str_contains((string)($r['message'] ?? ''), '72 characters'), 'signup explains the character limit');

        $consentEmail = 'consent-' . bin2hex(random_bytes(4)) . '@test.local';
        [$s, $r] = $anon->post('api/signup.php', [
            'fullName' => 'Consent Required',
            'email' => $consentEmail,
            'password' => 'TestPass123!',
            'phone_number' => '+639171234567',
            'emergency_contact' => 'Emergency Contact',
            'emergency_contact_phone' => '+639181234567',
            'home_address' => '12 Sample Road, Dasmarinas',
            'date_of_birth' => '1990-06-15',
            'privacy_policy_accepted' => false,
        ]);
        $t->eq(422, $s, 'signup refuses registration without privacy policy consent');
        $consentLookup = testPdoFor(TEST_DB)->prepare('SELECT id FROM users WHERE email = ?');
        $consentLookup->execute([$consentEmail]);
        $t->eq(false, $consentLookup->fetchColumn(), 'signup without consent creates no account');

        $signupEmail = 'self' . time() . '@test.local';
        [$s, $r] = $anon->post('api/signup.php', [
            'fullName' => 'Self Signup',
            'email'    => $signupEmail,
            'password' => 'TestPass123!',
            'phone_number' => '+639171234567',
            'emergency_contact' => 'Emergency Contact',
            'emergency_contact_phone' => '+639181234567',
            'home_address' => '12 Sample Road, Dasmarinas',
            'date_of_birth' => '1990-06-15',
            'privacy_policy_accepted' => true,
            'role'     => 'super-admin', // ignored: the server hard-codes patient
        ]);
        $t->eq(true, $r['success'] ?? null, 'public signup succeeds');
        $check = testPdoFor(TEST_DB)->prepare("SELECT role, privacy_policy_version, privacy_consent_at FROM users WHERE email = ?");
        $check->execute([$signupEmail]);
        $created = $check->fetch(PDO::FETCH_ASSOC);
        $t->eq('patient', $created['role'] ?? null, 'public signup forces role=patient even when admin is requested');
        $t->eq('2026-12-01', $created['privacy_policy_version'] ?? null, 'signup records the accepted policy version');
        $t->ok(!empty($created['privacy_consent_at']), 'signup records a database consent timestamp');
    }

    // ------------------------------------------------------------- reports
    if ($only === null || $only === 'reports') {
        $t->suite('Reports');

        $pdo = testPdoFor(TEST_DB);

        $admin = new TestClient('admin');
        $admin->login('admin@brdental.com', 'TestPass123!');

        foreach (['appointments', 'patients', 'services', 'dentists', 'cancellations'] as $type) {
            [$s, $r] = $admin->get(
                'api/reports/generate.php?type=' . $type . '&from=2000-01-01&to=2100-12-31'
            );
            $t->eq(true, $r['success'] ?? null, "report '$type' generates");
            $t->ok(isset($r['data']['headers']), "report '$type' returns headers");
        }

        [$s, $r] = $admin->get('api/reports/generate.php?type=appointments&from=bad&to=2100-12-31');
        $t->ok(($r['success'] ?? true) === false, 'a malformed date is rejected');

        [$s, $r] = $admin->get('api/reports/generate.php?type=nonsense&from=2020-01-01&to=2100-01-01');
        $t->ok(($r['success'] ?? true) === false, 'an unknown report type is rejected');

        // CSV export must be super-admin only and must be a download.
        [$s, $r, $raw] = $admin->get('api/reports/export.php?type=appointments&from=2000-01-01&to=2100-12-31');
        $t->eq(200, $s, 'CSV export returns 200 for the super-admin');
        $t->ok(str_contains($raw, 'BR Dental Clinic'), 'CSV export contains the clinic header');

        // ---- CSV structure and encoding -----------------------------------
        $t->ok(str_starts_with($raw, "\xEF\xBB\xBF"), 'CSV starts with a UTF-8 BOM so Excel shows accents');
        $t->ok(mb_check_encoding($raw, 'UTF-8'), 'CSV is valid UTF-8');

        // Write it out and parse it with a real CSV reader.
        $csvPath = sys_get_temp_dir() . '/br_export_test.csv';
        file_put_contents($csvPath, $raw);
        $handle = fopen($csvPath, 'r');
        $parsedRows = [];
        while (($row = fgetcsv($handle)) !== false) {
            $parsedRows[] = $row;
        }
        fclose($handle);
        @unlink($csvPath);

        $t->ok(count($parsedRows) > 4, 'CSV parses into rows', 'rows: ' . count($parsedRows));

        // The totals row must agree with the sum of the data rows.
        $headerIndex = null;
        foreach ($parsedRows as $i => $row) {
            if (($row[0] ?? '') === 'Status' && ($row[1] ?? '') === 'Appointments') {
                $headerIndex = $i;
                break;
            }
        }
        $t->ok($headerIndex !== null, 'CSV has a Status/Appointments header row');

        if ($headerIndex !== null) {
            $sum = 0;
            $totalRowValue = null;
            for ($i = $headerIndex + 1; $i < count($parsedRows); $i++) {
                $label = (string)($parsedRows[$i][0] ?? '');
                $value = $parsedRows[$i][1] ?? '';
                if ($label === 'Total appointments') {
                    $totalRowValue = (int)$value;
                    break;
                }
                if ($label !== '') {
                    $sum += (int)$value;
                }
            }
            $t->ok($totalRowValue !== null, 'CSV has a totals row');
            $t->eq($sum, $totalRowValue, 'the totals row equals the sum of the data rows');
        }

        // Values containing a comma, a quote and an accent must survive a parse.
        $pdo->prepare("INSERT INTO users (full_name, email, password_hash, role) VALUES (?, ?, ?, 'patient')")
            ->execute(['Nuñez, Maria "Mia"', 'csv-roundtrip@test.local', testHash('TestPass123!')]);

        [$s, $r, $rawQuoted] = $admin->get('api/reports/export.php?type=patients&from=2000-01-01&to=2100-12-31');
        $quotedPath = sys_get_temp_dir() . '/br_export_quoted.csv';
        file_put_contents($quotedPath, $rawQuoted);
        $handle = fopen($quotedPath, 'r');
        $roundTrip = null;
        while (($row = fgetcsv($handle)) !== false) {
            if (isset($row[2]) && str_contains((string)$row[2], 'csv-roundtrip@test.local')) {
                $roundTrip = $row[1];
                break;
            }
        }
        fclose($handle);
        @unlink($quotedPath);
        $t->eq('Nuñez, Maria "Mia"', $roundTrip, 'a name with a comma, quote and accent round-trips exactly');

        // Clean up the fixture row.
        $pdo->exec("DELETE FROM users WHERE email = 'csv-roundtrip@test.local'");

        $patient = new TestClient('patient');
        $patient->login('jane@test.com', 'TestPass123!');
        [$s, $r] = $patient->get('api/reports/export.php?type=appointments');
        $t->eq(403, $s, 'CSV export is forbidden to a patient');
    }

    // --------------------------------------------------------- password reset
    if ($only === null || $only === 'reset') {
        $t->suite('Password reset');
        require_once testProjectRoot() . '/includes/password_reset.php';

        testClearRateLimits();
        $anon = new TestClient('anon');

        // Requesting a reset for a real account returns the generic message.
        [$s, $r] = $anon->post('api/auth/password-reset.php', ['email' => 'jane@test.com']);
        $t->eq(true, $r['success'] ?? null, 'reset request for a real account succeeds');
        $realMessage = (string)($r['message'] ?? '');
        $t->eq(null, $r['data'] ?? null, 'reset response never exposes the reset link or token');
        $janeId = (int)testPdoFor(TEST_DB)->query("SELECT id FROM users WHERE email = 'jane@test.com'")->fetchColumn();
        $sentThisMonth = testPdoFor(TEST_DB)->prepare('SELECT sent_count FROM password_reset_monthly_usage WHERE user_id = ? AND month_start = ?');
        $sentThisMonth->execute([$janeId, passwordResetMonthStart()]);
        $t->eq(false, $sentThisMonth->fetchColumn(), 'an SMTP delivery failure does not consume monthly quota');

        // Requesting for an unknown account must be indistinguishable.
        testClearRateLimits();
        [$s, $r] = $anon->post('api/auth/password-reset.php', ['email' => 'ghost-' . time() . '@test.local']);
        $t->eq(true, $r['success'] ?? null, 'reset request for an unknown account also succeeds');
        $t->eq($realMessage, (string)($r['message'] ?? ''), 'both replies are identical (no account enumeration)');

        // A malformed address is rejected.
        [$s, $r] = $anon->post('api/auth/password-reset.php', ['email' => 'not-an-email']);
        $t->ok(($r['success'] ?? true) === false, 'a malformed email is rejected');

        // Drive a full reset through the helper layer (the token is only ever
        // returned to the caller, never stored, so fetch it via the API).
        testClearRateLimits();
        $pdo = testPdoFor(TEST_DB);
        require_once testProjectRoot() . '/includes/password_reset.php';
        $janeId = (int)$pdo->query("SELECT id FROM users WHERE email = 'jane@test.com'")->fetchColumn();
        $raw = createPasswordReset($pdo, $janeId, '127.0.0.1');
        $hashStmt = $pdo->prepare('SELECT token_hash FROM password_resets WHERE token_hash = ?');
        $hashStmt->execute([hash('sha256', $raw)]);
        $storedHash = $hashStmt->fetchColumn();
        $t->ok(preg_match('/^[a-f0-9]{64}$/', (string)$storedHash) === 1, 'only a 64-char SHA-256 hash is stored');
        $ttlStmt = $pdo->prepare('SELECT TIMESTAMPDIFF(SECOND, created_at, expires_at) FROM password_resets WHERE token_hash = ?');
        $ttlStmt->execute([hash('sha256', $raw)]);
        $t->eq(300, (int)$ttlStmt->fetchColumn(), 'reset token expires exactly five minutes after issue');
        $t->eq('usable', passwordResetTokenState($pdo, $raw), 'a reset link is valid within its five-minute window');

        // The monthly counter is serialized by the account row and counts
        // only SMTP-accepted links. A new calendar month starts with a fresh
        // counter even when the prior month reached its limit.
        $quotaEmail = 'reset-quota-' . bin2hex(random_bytes(5)) . '@test.local';
        $quotaUserInsert = $pdo->prepare("INSERT INTO users (full_name, email, password_hash, role) VALUES (?, ?, ?, 'patient')");
        $quotaUserInsert->execute(['Reset Quota Test', $quotaEmail, testHash('TestPass123!')]);
        $quotaUserId = (int)$pdo->lastInsertId();
        $testMonth = passwordResetMonthStart(new DateTimeImmutable('now', new DateTimeZone(RESET_QUOTA_TIMEZONE)));
        $nextMonth = passwordResetMonthStart(
            (new DateTimeImmutable($testMonth, new DateTimeZone(RESET_QUOTA_TIMEZONE)))->modify('first day of next month')
        );
        $t->eq('2026-12-01', passwordResetMonthStart(new DateTimeImmutable('2026-11-30 16:00:00', new DateTimeZone('UTC'))), 'monthly reset uses the clinic calendar timezone');

        try {
            // Simulate a delivery failure: leaving the transaction without a
            // sent-count update must leave this month's quota untouched.
            $pdo->beginTransaction();
            $count = lockPasswordResetMonthlyUsage($pdo, $quotaUserId, $testMonth);
            $t->eq(0, $count, 'new account starts with no reset links sent this month');
            $pdo->rollBack();

            for ($request = 1; $request <= RESET_MAX_REQUESTS_PER_MONTH; $request++) {
                $pdo->beginTransaction();
                $count = lockPasswordResetMonthlyUsage($pdo, $quotaUserId, $testMonth);
                $t->eq($request - 1, $count, "monthly reset request $request is within the limit");
                recordPasswordResetLinkSent($pdo, $quotaUserId, $testMonth);
                $pdo->commit();
            }

            $pdo->beginTransaction();
            $count = lockPasswordResetMonthlyUsage($pdo, $quotaUserId, $testMonth);
            $t->eq(RESET_MAX_REQUESTS_PER_MONTH, $count, 'three sent links consume the monthly quota');
            $t->eq(false, $count < RESET_MAX_REQUESTS_PER_MONTH, 'the fourth monthly request is blocked');
            $pdo->rollBack();

            $tokenCount = $pdo->prepare('SELECT COUNT(*) FROM password_resets WHERE user_id = ?');
            $tokenCount->execute([$quotaUserId]);
            $tokensBeforeFourthRequest = (int)$tokenCount->fetchColumn();
            [$limitStatus, $limitResponse] = $anon->post('api/auth/password-reset.php', ['email' => $quotaEmail]);
            $t->eq(200, $limitStatus, 'monthly limit keeps the same response status to prevent enumeration');
            $t->eq(true, $limitResponse['success'] ?? null, 'monthly limit response preserves account privacy');
            $t->eq($realMessage, $limitResponse['message'] ?? null, 'monthly limit response matches the generic reset message');
            $t->ok(str_contains((string)($limitResponse['message'] ?? ''), '3 reset links per calendar month'), 'reset response clearly explains the monthly cap');
            $tokenCount->execute([$quotaUserId]);
            $t->eq($tokensBeforeFourthRequest, (int)$tokenCount->fetchColumn(), 'the fourth request does not issue another token');

            $pdo->beginTransaction();
            $count = lockPasswordResetMonthlyUsage($pdo, $quotaUserId, $nextMonth);
            $t->eq(0, $count, 'reset quota returns to zero in the next calendar month');
            recordPasswordResetLinkSent($pdo, $quotaUserId, $nextMonth);
            $pdo->commit();
        } finally {
            if ($pdo->inTransaction()) $pdo->rollBack();
            $pdo->prepare('DELETE FROM users WHERE id = ?')->execute([$quotaUserId]);
        }

        [$s, $r] = $anon->post('api/auth/password-reset-confirm.php', [
            'token' => $raw,
            'new_password' => str_repeat("\xC3\xA9", 37),
            'confirm_password' => str_repeat("\xC3\xA9", 37),
        ]);
        $t->eq(422, $s, 'password reset rejects a password over 72 characters');
        $t->ok(str_contains((string)($r['message'] ?? ''), '72 characters'), 'password reset explains the character limit');

        // A token of the wrong shape is refused without touching the database.
        [$s, $r] = $anon->post('api/auth/password-reset-confirm.php', [
            'token' => 'nope',
            'new_password' => 'NewSecret123!',
        ]);
        $t->ok(($r['success'] ?? true) === false, 'a malformed token is refused');

        // Mismatched confirmation is refused.
        [$s, $r] = $anon->post('api/auth/password-reset-confirm.php', [
            'token' => $raw,
            'new_password' => 'NewSecret123!',
            'confirm_password' => 'different',
        ]);
        $t->ok(($r['success'] ?? true) === false, 'mismatched confirmation is refused');

        // A short password is refused.
        [$s, $r] = $anon->post('api/auth/password-reset-confirm.php', [
            'token' => $raw,
            'new_password' => 'short',
        ]);
        $t->ok(($r['success'] ?? true) === false, 'a password under 8 characters is refused');

        // A freshly requested reset succeeds.
        [$s, $r] = $anon->post('api/auth/password-reset-confirm.php', [
            'token' => $raw,
            'new_password' => 'BrandNewPass123!',
            'confirm_password' => 'BrandNewPass123!',
        ]);
        $t->eq(true, $r['success'] ?? null, 'a valid token changes the password', (string)($r['message'] ?? ''));

        // The same token cannot be used twice.
        [$s, $r] = $anon->post('api/auth/password-reset-confirm.php', [
            'token' => $raw,
            'new_password' => 'AnotherPass123!',
            'confirm_password' => 'AnotherPass123!',
        ]);
        $t->ok(($r['success'] ?? true) === false, 'the same token cannot be reused');

        // The new password actually works at login.
        testClearRateLimits();
        $login = new TestClient('relogin');
        [$s, $r] = $login->login('jane@test.com', 'BrandNewPass123!');
        $t->eq(true, $r['success'] ?? null, 'login works with the new password');

        // The old password does not.
        testClearRateLimits();
        $old = new TestClient('oldpass');
        [$s, $r] = $old->login('jane@test.com', 'TestPass123!');
        $t->ok(($r['success'] ?? true) === false, 'the old password no longer works');

        // An expired token is refused.
        $rawExpired = createPasswordReset($pdo, $janeId, '127.0.0.1');
        $pdo->prepare("UPDATE password_resets SET expires_at = NOW() WHERE token_hash = ?")
            ->execute([hash('sha256', $rawExpired)]);
        $t->eq('expired', passwordResetTokenState($pdo, $rawExpired), 'a link expires at the exact expiry timestamp');
        $t->eq(false, consumePasswordReset($pdo, $rawExpired, 'ExpiredPass123!'), 'password-reset consumption rejects an expired token');
        [$s, $r] = $anon->post('api/auth/password-reset-confirm.php', [
            'token' => $rawExpired,
            'new_password' => 'ExpiredPass123!',
            'confirm_password' => 'ExpiredPass123!',
        ]);
        $t->eq(400, $s, 'an expired token is refused');
        $t->eq('This reset link expired after 5 minutes. Request a new one.', $r['message'] ?? null, 'expired link response explains the five-minute window');

        // Requesting a new link invalidates the previous one.
        $first = createPasswordReset($pdo, $janeId, '127.0.0.1');
        $second = createPasswordReset($pdo, $janeId, '127.0.0.1');
        [$s, $r] = $anon->post('api/auth/password-reset-confirm.php', [
            'token' => $first,
            'new_password' => 'ShouldFail123!',
            'confirm_password' => 'ShouldFail123!',
        ]);
        $t->ok(($r['success'] ?? true) === false, 'requesting a newer link invalidates the older one');

        // Leave Jane with the standard test password so later suites can log in.
        $pdo->prepare("UPDATE users SET password_hash = ? WHERE id = ?")
            ->execute([testHash('TestPass123!'), $janeId]);
        testClearRateLimits();
    }

    // ------------------------------------------------------------- sessions
    if ($only === null || $only === 'sessions') {
        $t->suite('Database-backed sessions');

        testClearRateLimits();
        $a = new TestClient('sessionA');
        [$s, $r] = $a->login('jane@test.com', 'TestPass123!');
        $t->eq(true, $r['success'] ?? null, 'login works with database session storage');

        [$s, $r] = $a->get('api/auth/me.php');
        $t->eq(true, $r['success'] ?? null, 'the database session is read back on the next request');

        // A session row must exist, and its id must not be the raw cookie value.
        $rows = testPdoFor(TEST_DB)->query("SELECT id, data FROM sessions")->fetchAll();
        $t->ok(count($rows) > 0, 'at least one session row is stored in the database');
        $storedHashes = array_column($rows, 'id');
        $allHashed = true;
        foreach ($storedHashes as $hash) {
            if (preg_match('/^[a-f0-9]{64}$/', $hash) !== 1) $allHashed = false;
        }
        $t->ok($allHashed, 'stored session ids are 64-char SHA-256 hashes, not raw cookie ids');

        // Two logins get separate sessions.
        testClearRateLimits();
        $b = new TestClient('sessionB');
        [$s, $r] = $b->login('cagurol2benedict1@gmail.com', 'TestPass123!');
        $t->eq(true, $r['success'] ?? null, 'a second user can log in at the same time');

        [$s, $meA] = $a->get('api/auth/me.php');
        [$s, $meB] = $b->get('api/auth/me.php');
        $t->eq('jane@test.com', $meA['data']['user']['email'] ?? null, 'first session still belongs to its own user');
        $t->eq('cagurol2benedict1@gmail.com', $meB['data']['user']['email'] ?? null, 'second session belongs to its own user');

        // Revoking a session logs that user out without touching the other one.
        // Find the exact row by hashing this client's own cookie value, so
        // earlier suites' leftover rows cannot confuse the assertion.
        $rawId = $a->sessionId();
        $t->ok($rawId !== null, 'the first client exposes its session cookie');

        if ($rawId !== null) {
            $janeHash = hash('sha256', $rawId);

            [$s, $r] = $a->get('api/auth/me.php');
            $t->eq(true, $r['success'] ?? null, 'the session is valid before revocation');

            testPdoFor(TEST_DB)->prepare("DELETE FROM sessions WHERE id = ?")->execute([$janeHash]);

            [$s, $r] = $a->get('api/auth/me.php');
            $t->eq(false, $r['success'] ?? null, 'deleting the session row logs that user out immediately');

            [$s, $r] = $b->get('api/auth/me.php');
            $t->eq(true, $r['success'] ?? null, 'the other user is unaffected by that revocation');
        }

        // An idle session past the lifetime is treated as gone.
        testClearRateLimits();
        $c = new TestClient('sessionC');
        $c->login('jane@test.com', 'TestPass123!');
        testPdoFor(TEST_DB)->query("UPDATE sessions SET last_activity = 0")->execute();
        [$s, $r] = $c->get('api/auth/me.php');
        $t->eq(false, $r['success'] ?? null, 'a session idle past its lifetime is rejected');

        // Logout destroys the stored row.
        testClearRateLimits();
        $d = new TestClient('sessionD');
        $d->login('jane@test.com', 'TestPass123!');
        $before = (int)testPdoFor(TEST_DB)->query("SELECT COUNT(*) FROM sessions")->fetchColumn();
        $d->post('api/auth/logout.php');
        $after = (int)testPdoFor(TEST_DB)->query("SELECT COUNT(*) FROM sessions")->fetchColumn();
        $t->ok($after < $before, 'logout removes the stored session row');
    }

    // ---------------------------------------------------------- admin IP list
    if ($only === null || $only === 'adminip') {
        $t->suite('Administrator IP allowlist');

        $pdo = testPdoFor(TEST_DB);
        $pdo->exec("DELETE FROM admin_ip_allowlist");

        testClearRateLimits();
        $admin = new TestClient('ipAdmin');
        [$s, $r] = $admin->login('admin@brdental.com', 'TestPass123!');
        $t->eq(true, $r['success'] ?? null, 'an empty allowlist lets an administrator sign in (feature off)');

        [$s, $r] = $admin->get('api/settings/admin-ip.php');
        $t->eq(false, $r['data']['enforced'] ?? null, 'the endpoint reports the feature as not enforced');

        // A patient must not be able to manage the list.
        testClearRateLimits();
        $patient = new TestClient('ipPatient');
        $patient->login('jane@test.com', 'TestPass123!');
        [$s, $r] = $patient->get('api/settings/admin-ip.php');
        $t->eq(403, $s, 'a patient cannot read the allowlist');

        // Invalid entries are refused.
        [$s, $r] = $admin->post('api/settings/admin-ip.php', ['ip_address' => 'not-an-ip']);
        $t->ok(($r['success'] ?? true) === false, 'a malformed address is refused');

        [$s, $r] = $admin->post('api/settings/admin-ip.php', ['ip_address' => '10.0.0.0/99']);
        $t->ok(($r['success'] ?? true) === false, 'an out-of-range CIDR prefix is refused');

        // Adding a network that excludes the caller as the FIRST entry is
        // refused, because it would lock them out immediately.
        $pdo->exec("DELETE FROM admin_ip_allowlist");
        [$s, $r] = $admin->post('api/settings/admin-ip.php', ['ip_address' => '203.0.113.0/24']);
        $t->ok(($r['success'] ?? true) === false, 'a first entry that excludes the caller is refused');

        // 'auto' always works and includes the caller.
        [$s, $r] = $admin->post('api/settings/admin-ip.php', ['ip_address' => 'auto', 'label' => 'test']);
        $t->eq(true, $r['success'] ?? null, 'the current address can be added with "auto"');

        [$s, $r] = $admin->get('api/settings/admin-ip.php');
        $t->eq(true, $r['data']['enforced'] ?? null, 'the feature reports as enforced once an entry exists');
        $t->eq(true, $r['data']['current_allowed'] ?? null, 'the current address is still allowed');

        // Duplicate is refused.
        [$s, $r] = $admin->post('api/settings/admin-ip.php', ['ip_address' => 'auto']);
        $t->ok(($r['success'] ?? true) === false, 'a duplicate address is refused');

        // Now enforce a network that does NOT include the caller and confirm
        // administrator sign-in is blocked while a patient is unaffected.
        $pdo->exec("DELETE FROM admin_ip_allowlist");
        $pdo->exec("INSERT INTO admin_ip_allowlist (ip_address, label, is_active) VALUES ('203.0.113.0/24','office',1)");

        testClearRateLimits();
        $blocked = new TestClient('ipBlocked');
        [$s, $r] = $blocked->login('admin@brdental.com', 'TestPass123!');
        $t->eq(false, $r['success'] ?? null, 'an administrator outside the allowlist is refused');
        $t->eq(403, $s, 'the refusal is a 403');

        testClearRateLimits();
        $patient2 = new TestClient('ipPatient2');
        [$s, $r] = $patient2->login('jane@test.com', 'TestPass123!');
        $t->eq(true, $r['success'] ?? null, 'a patient is never affected by the allowlist');

        // The blocked attempt is audited.
        $count = (int)$pdo->query(
            "SELECT COUNT(*) FROM activity_logs WHERE action = 'auth.login_blocked_ip'"
        )->fetchColumn();
        $t->ok($count > 0, 'a blocked administrator sign-in is written to the activity log');

        // Recovery: clearing the table restores access.
        $pdo->exec("DELETE FROM admin_ip_allowlist");
        testClearRateLimits();
        $recovered = new TestClient('ipRecovered');
        [$s, $r] = $recovered->login('admin@brdental.com', 'TestPass123!');
        $t->eq(true, $r['success'] ?? null, 'clearing the allowlist restores administrator access');

        // Unit checks on the matching logic, including CIDR and IPv6.
        require_once testProjectRoot() . '/includes/admin_ip.php';
        $t->eq(true, ipMatchesRule('10.5.6.7', '10.0.0.0/8'), 'CIDR /8 matches inside');
        $t->eq(false, ipMatchesRule('11.5.6.7', '10.0.0.0/8'), 'CIDR /8 rejects outside');
        $t->eq(true, ipMatchesRule('192.168.1.5', '192.168.1.0/24'), 'CIDR /24 matches inside');
        $t->eq(false, ipMatchesRule('192.168.2.5', '192.168.1.0/24'), 'CIDR /24 rejects outside');
        $t->eq(true, ipMatchesRule('2001:db8::5', '2001:db8::/32'), 'IPv6 CIDR matches inside');
        $t->eq(false, ipMatchesRule('2001:db9::5', '2001:db8::/32'), 'IPv6 CIDR rejects outside');
        $t->eq(false, ipMatchesRule('127.0.0.1', 'not-an-ip'), 'a garbage rule matches nothing');
        $t->eq(false, ipMatchesRule('127.0.0.1', ''), 'an empty rule matches nothing');
    }

    // ------------------------------------------------------------- mail (SMTP)
    if ($only === null || $only === 'mail') {
        $t->suite('Outgoing mail (SMTP)');

        require_once testProjectRoot() . '/includes/mailer.php';
        require_once testProjectRoot() . '/tests/tools/smtp-test-isolation.php';

        // Hide local SMTP configuration only for this assertion. The helper
        // restores the secrets file and process environment immediately after.
        $noHostResult = withoutLocalSmtpSettings(
            static fn() => sendMail('nobody@example.com', 'x', 'y')
        );
        $t->eq('not-configured', $noHostResult, 'no SMTP host means not-configured');

        // A full session against a local mock server. proc_open is used rather
        // than 'start /B' because that is unreliable from inside exec() on
        // Windows, and the test needs to know the child actually started.
        $logPath = sys_get_temp_dir() . '/br_mock_smtp_test.log';
        @unlink($logPath);
        $port = 2533;
        $smtpEnvironmentBeforeMock = smtpTestEnvironment();

        // Use proc_open's argument-array form to avoid shell quoting
        // differences for Windows paths.
        $cmd = [PHP_BINARY, testProjectRoot() . '/tests/tools/mock-smtp.php', (string)$port, $logPath];

        $pipes = [];
        $proc = proc_open($cmd, [
            0 => ['pipe', 'r'],
            1 => ['pipe', 'w'],
            2 => ['pipe', 'w'],
        ], $pipes);

        $t->ok(is_resource($proc), 'mock SMTP server process started');

        if (is_resource($proc)) {
            // Wait for the mock to start listening.
            $ready = false;
            for ($i = 0; $i < 40; $i++) {
                usleep(150000);
                if (str_contains((string)@file_get_contents($logPath), 'listening')) {
                    usleep(200000); // let the listener settle
                    $ready = true;
                    break;
                }
            }
            $t->ok($ready, 'mock SMTP server is listening on 127.0.0.1:' . $port);

            if ($ready) {
                putenv('SMTP_HOST=127.0.0.1');
                putenv("SMTP_PORT=$port");
                putenv('SMTP_SECURE=none');
                putenv('SMTP_USER=test@local.invalid');
                putenv('SMTP_PASS=secret123');
                putenv('SMTP_FROM=clinic@local.invalid');

                $t->eq(true, mailerConfigured(), 'mailer reports configured once SMTP_HOST is set');

                $result = sendMail('patient@example.com', 'Password reset', "Body line one\nBody line two");
                $t->eq('sent', $result, 'sendMail reports the server accepted the message', $result);

                // Give the mock a moment to flush its log.
                usleep(400000);
                $transcript = @file_get_contents($logPath) ?: '';

                // The authenticated SMTP mailbox is the enforced sender;
                // unverified SMTP_FROM aliases are intentionally ignored.
                $t->ok(str_contains($transcript, 'MAIL FROM:<test@local.invalid>'), 'authenticated mailbox is the sender on the wire');
                $t->ok(str_contains($transcript, 'RCPT TO:<patient@example.com>'), 'correct recipient on the wire');
                $t->ok(str_contains($transcript, 'AUTH LOGIN'), 'AUTH LOGIN was issued');
                $t->ok(
                    !str_contains($transcript, 'secret123'),
                    'the password is never sent in plain text (base64 only)'
                );

                if (preg_match('/=== MESSAGE ===\n(.*?)(?:\nC: QUIT|\z)/s', $transcript, $m)) {
                    [$headers, $encodedBody] = array_pad(explode("\n\n", trim($m[1]), 2), 2, '');
                $t->ok((bool)preg_match('/^Subject:/mi', $headers), 'email includes a subject header');
                $t->ok((bool)preg_match('/^From:/mi', $headers), 'email includes a sender header');
                    $decoded = base64_decode(preg_replace('/\s+/', '', $encodedBody), true);
                    $t->ok(
                        $decoded !== false && str_contains($decoded, 'Body line one'),
                        'PHPMailer sends the expected plain-text body',
                        'decoded: ' . substr((string)$decoded, 0, 60)
                    );
                } else {
                    $t->ok(false, 'the mock server recorded the message body');
                }
            }

            // Tidy up the child process.
            foreach ($pipes as $pipe) {
                if (is_resource($pipe)) @fclose($pipe);
            }
            @proc_terminate($proc);
            @proc_close($proc);

            restoreSmtpTestEnvironment($smtpEnvironmentBeforeMock);
        }
    }

    // -------------------------------------------------------------- backup
    if ($only === null || $only === 'backup') {
        $t->suite('Backup and restore');

        $root = testProjectRoot();
        $php  = 'C:\xampp\php\php.exe';

        // Backup verification reads the configured database, but its generated
        // snapshot is temporary and must never prune an operator's backups.
        $backupDir = $root . '/backups';
        $before = glob($backupDir . '/backup_*.sql') ?: [];

        exec(sprintf(
            '"%s" %s --no-prune 2>&1',
            $php,
            testShellArg(str_replace('/', '\\', $root . '/tools/backup.php'))
        ), $out, $code);

        $t->eq(0, $code, 'backup.php exits successfully', implode(' | ', array_slice($out, 0, 3)));

        $after = glob($backupDir . '/backup_*.sql') ?: [];
        $t->ok(count($after) >= 1, 'at least one backup exists after the run');

        $newest = null;
        foreach ($after as $f) {
            if (!in_array($f, $before, true)) { $newest = $f; break; }
        }
        $t->ok($newest !== null, 'a new backup file was created');

        if ($newest !== null) {
            $t->ok(filesize($newest) > 1024, 'the new backup is not empty');

            $dump = (string)file_get_contents($newest);
            $t->ok(str_contains($dump, 'CREATE TABLE'), 'backup contains schema');
            $t->ok(substr_count($dump, 'CREATE TABLE') >= 10, 'backup contains every table');
            $t->ok(str_contains($dump, 'INSERT INTO'), 'backup contains data rows');
            $t->ok(str_contains(substr($dump, -4096), 'Dump completed'), 'backup has a completion marker');

            // A backup must restore to real, working accounts.
            $scratch = 'clinic_bk_verify';
            testMysql("DROP DATABASE IF EXISTS `$scratch`;");
            $tmp = sys_get_temp_dir() . '/br_bk_verify.sql';
            file_put_contents($tmp, str_replace('`' . (getenv('DB_NAME') ?: 'clinic') . '`', "`$scratch`", $dump));
            testMysqlFile($tmp);
            @unlink($tmp);

            $livePdo = testPdoFor(getenv('DB_NAME') ?: 'clinic');
            $restPdo = testPdoFor($scratch);

            foreach (['users', 'appointments', 'services', 'dentists'] as $table) {
                $live = (int)$livePdo->query("SELECT COUNT(*) FROM `$table`")->fetchColumn();
                $rest = (int)$restPdo->query("SELECT COUNT(*) FROM `$table`")->fetchColumn();
                $t->eq($live, $rest, "restored '$table' row count matches live");
            }

            // Password hashes must survive so restored accounts still work.
            $hash = $restPdo->query("SELECT password_hash FROM users WHERE role='super-admin' LIMIT 1")->fetchColumn();
            $t->ok(
                is_string($hash) && (str_starts_with($hash, '$2y$') || $hash === 'CHANGE_ME'),
                'restored super-admin keeps a usable password hash format'
            );

            testMysql("DROP DATABASE IF EXISTS `$scratch`;");
        }

        // The restore tool must refuse files that are not complete backups.
        $garbage = sys_get_temp_dir() . '/br_bad_backup.sql';
        file_put_contents($garbage, str_repeat('x', 5000));
        exec(sprintf(
            '"%s" %s --file=%s --dry-run 2>&1',
            $php,
            testShellArg(str_replace('/', '\\', $root . '/tools/restore.php')),
            testShellArg(str_replace('/', '\\', $garbage))
        ), $rOut, $rCode);
        @unlink($garbage);
        $t->ok($rCode !== 0, 'restore refuses a file that is not a real backup');

        // Dry run must not change anything.
        if ($newest !== null) {
            $usersBefore = (int)testPdoFor(getenv('DB_NAME') ?: 'clinic')
                ->query("SELECT COUNT(*) FROM users")->fetchColumn();
            exec(sprintf(
                '"%s" %s --file=%s --dry-run 2>&1',
                $php,
                testShellArg(str_replace('/', '\\', $root . '/tools/restore.php')),
                testShellArg(str_replace('/', '\\', $newest))
            ), $dOut, $dCode);
            $usersAfter = (int)testPdoFor(getenv('DB_NAME') ?: 'clinic')
                ->query("SELECT COUNT(*) FROM users")->fetchColumn();
            $t->eq(0, $dCode, 'dry run exits successfully');
            $t->eq($usersBefore, $usersAfter, 'dry run does not change the database');
        }

        // Remove only the plain SQL snapshot this test created. Preserve all
        // pre-existing operator backups, and never let a test prune them.
        if ($newest !== null && !in_array($newest, $before, true) && is_file($newest)) {
            @unlink($newest);
        }
    }

    // ------------------------------------------------------- phone privacy
    if ($only === null || $only === 'phone') {
        $t->suite('Phone number encryption and matching');

        require_once testProjectRoot() . '/includes/phone.php';

        $pdo = testPdoFor(TEST_DB);

        // --- the index is what keeps matching working ---------------------
        $formats = ['09171234567', '0917 123 4567', '+639171234567', '0917-123-4567', '9171234567'];
        $indexes = array_unique(array_map('phoneBlindIndex', $formats));
        $t->eq(1, count($indexes), 'every format of one number produces the same index');

        $t->ok(
            phoneBlindIndex('09171234567') !== hash('sha256', '+639171234567'),
            'the index is keyed (HMAC), not a bare hash'
        );

        // --- a new patient's number is stored encrypted -------------------
        testClearRateLimits();
        $admin = new TestClient('phoneAdmin');
        $admin->login('admin@brdental.com', 'TestPass123!');

        $email = 'phone' . time() . '@test.local';
        [$s, $r] = $admin->post('api/users/create.php', [
            'full_name' => 'Phone Probe',
            'email'     => $email,
            'password'  => 'TestPass123!',
            'role'      => 'patient',
            'phone_number' => '0917 555 0101',
        ]);
        $t->eq(true, $r['success'] ?? null, 'admin can create a patient with a phone');

        $row = $pdo->prepare("SELECT id, phone_number, phone_number_hash FROM users WHERE email = ?");
        $row->execute([$email]);
        $created = $row->fetch();

        $t->ok(str_starts_with((string)$created['phone_number'], 'v2:'), 'stored value is ciphertext');
        $t->ok(!str_contains((string)$created['phone_number'], '555'), 'ciphertext does not contain the number');
        $t->ok(strlen((string)$created['phone_number_hash']) === 64, 'blind index column is populated');
        $t->eq('0917 555 0101', phoneForDisplay($created['phone_number']), 'decrypts back to what was typed');

        // --- the staff list decrypts it -----------------------------------
        [$s, $r] = $admin->get('api/users/list.php');
        $found = null;
        foreach (($r['data'] ?? []) as $u) {
            if (($u['email'] ?? '') === $email) { $found = $u['phone_number'] ?? null; break; }
        }
        $t->eq('0917 555 0101', $found, 'the staff user list shows the decrypted number');

        // --- a clinical record links by name + phone ----------------------
        $serviceId = (int)$pdo->query("SELECT id FROM services WHERE is_active = 1 ORDER BY id LIMIT 1")->fetchColumn();
        $dentistId = (int)$pdo->query("SELECT id FROM dentists ORDER BY id LIMIT 1")->fetchColumn();

        [$s, $r] = $admin->post('api/records/add.php', [
            'patient_id'      => (int)$created['id'],
            'patient_name'     => 'Phone Probe',
            'patient_contact'  => '0917-555-0101',   // different formatting on purpose
            'dentist_id'       => $dentistId,
            'service_id'       => $serviceId,
            'clinical_notes'   => 'Automated test note.',
            'record_date'      => date('Y-m-d'),
            'record_time'      => '09:00',
        ]);
        $t->eq(true, $r['success'] ?? null, 'a clinical record can be added', (string)($r['message'] ?? ''));

        $rec = $pdo->prepare("SELECT id, patient_id, patient_contact, patient_contact_index FROM dental_records WHERE id = ?");
        $rec->execute([(int)($r['data']['id'] ?? 0)]);
        $savedRecord = $rec->fetch();

        $t->eq((int)$created['id'], (int)($savedRecord['patient_id'] ?? 0),
            'the record linked to the right patient despite different phone formatting');
        $t->ok(str_starts_with((string)($savedRecord['patient_contact'] ?? ''), 'v2:'),
            'the record contact is stored encrypted');
        $t->ok(!empty($savedRecord['patient_contact_index']),
            'the record contact has a blind index');

        // Image metadata remains linked to the same patient record, and both
        // the list and stream endpoints enforce patient ownership.
        $testStorageName = bin2hex(random_bytes(32));
        $imagePath = dirname(__DIR__) . '/private-storage/clinical-images/' . $testStorageName;
        file_put_contents($imagePath, 'test image bytes');
        $imageInsert = $pdo->prepare('INSERT INTO clinical_record_images (record_id, storage_name, mime_type, byte_size, image_date, uploaded_by) VALUES (?, ?, ?, ?, ?, ?)');
        $imageInsert->execute([(int)$savedRecord['id'], $testStorageName, 'image/png', 16, date('Y-m-d'), (int)$admin->user['id']]);
        $testImageId = (int)$pdo->lastInsertId();
        $imageStoredRow = $pdo->prepare('SELECT storage_name, mime_type, record_id FROM clinical_record_images WHERE id = ?');
        $imageStoredRow->execute([$testImageId]);
        $imageStored = $imageStoredRow->fetch();
        $t->eq($testStorageName, $imageStored['storage_name'] ?? null, 'image storage key is saved intact');
        $t->eq(true, is_file($imagePath), 'private image file is present');
        $otherPatient = new TestClient('imageOtherPatient');
        $otherPatient->login('jane@test.com', 'TestPass123!');
        [$s, $r] = $otherPatient->get('api/records/images.php?record_id=' . (int)$savedRecord['id']);
        $t->eq(404, $s, 'another patient cannot list a visit image');
        [$s] = $otherPatient->get('api/records/image.php?id=' . $testImageId);
        $t->eq(404, $s, 'another patient cannot stream a visit image by ID');
        $imageOwner = new TestClient('imageOwner');
        $imageOwner->login($email, 'TestPass123!');
        [$s, $ownerMe] = $imageOwner->get('api/auth/me.php');
        $t->eq((int)$created['id'], (int)($ownerMe['data']['user']['id'] ?? 0), 'image viewer session belongs to the record patient');
        [$s, $r] = $imageOwner->get('api/records/images.php?record_id=' . (int)$savedRecord['id']);
        $t->eq(true, $r['success'] ?? null, 'the intended patient can list their visit image');
        $t->eq($testImageId, (int)($r['data'][0]['id'] ?? 0), 'visit image is associated with the correct record');
        [$s, $r, $raw] = $imageOwner->get('api/records/image.php?id=' . $testImageId);
        $t->eq(200, $s, 'the intended patient can view their visit image', $raw);
        $t->eq('test image bytes', $raw, 'the authorized image stream returns the stored file');
        [$s, $r] = $admin->delete('api/records/images.php', ['image_id' => $testImageId]);
        $t->eq(true, $r['success'] ?? null, 'staff can remove an image from the visit record');
        clearstatcache(true, $imagePath);
        $t->eq(false, is_file($imagePath), 'removing the image also cleans up its private stored file');
        $imageOwner->post('api/auth/logout.php');
        $otherPatient->post('api/auth/logout.php');

        $pdo->prepare("DELETE FROM dental_records WHERE id = ?")->execute([(int)($savedRecord['id'] ?? 0)]);

        // --- updating a number reindexes it -------------------------------
        testClearRateLimits();
        $patient = new TestClient('phonePatient');
        $patient->login($email, 'TestPass123!');
        [$s, $r] = $patient->patch('api/auth/profile.php', [
            'full_name' => 'Phone Probe',
            'phone_number' => '+63 917 555 0202',
            'emergency_contact' => 'Test Contact',
            'emergency_contact_phone' => '09175550199',
            'home_address' => '1 Test Street, Dasmarinas',
            'date_of_birth' => '1990-01-01',
        ]);
        $t->eq(true, $r['success'] ?? null, 'a patient can change their own phone number');

        $row->execute([$email]);
        $updated = $row->fetch();
        $t->eq('+63 917 555 0202', phoneForDisplay($updated['phone_number']), 'new number decrypts correctly');
        $t->eq(phoneBlindIndex('09175550202'), $updated['phone_number_hash'],
            'the index follows the new number');

        // --- the old number must no longer match --------------------------
        $old = $pdo->prepare("SELECT COUNT(*) FROM users WHERE phone_number_hash = ?");
        $old->execute([phoneBlindIndex('0917 555 0101')]);
        $t->eq(0, (int)$old->fetchColumn(), 'the previous number no longer matches');

        // --- required phone numbers cannot be cleared ---------------------
        $row->execute([$email]);
        $beforeInvalidClear = $row->fetch();
        [$s, $r] = $patient->patch('api/auth/profile.php', [
            'full_name' => 'Phone Probe',
            'phone_number' => '',
            'emergency_contact' => 'Test Contact',
            'emergency_contact_phone' => '09175550199',
            'home_address' => '1 Test Street, Dasmarinas',
            'date_of_birth' => '1990-01-01',
        ]);
        $t->eq(422, $s, 'a required profile phone number cannot be cleared');
        $row->execute([$email]);
        $afterInvalidClear = $row->fetch();
        $t->eq(phoneForDisplay($beforeInvalidClear['phone_number']), phoneForDisplay($afterInvalidClear['phone_number']),
            'rejected phone clearing leaves the saved number unchanged');
        $t->eq($beforeInvalidClear['phone_number_hash'], $afterInvalidClear['phone_number_hash'],
            'rejected phone clearing leaves the blind index unchanged');

        // --- cleanup (records reference the user, so remove them first) ----
        $pdo->prepare("DELETE FROM dental_records WHERE patient_id = ?")->execute([(int)$created['id']]);
        $pdo->prepare("DELETE FROM users WHERE email = ?")->execute([$email]);
    }

    // ------------------------------------------------------- key integrity
    if ($only === null || $only === 'key') {
        $t->suite('Encryption key and recovery');

        $root = testProjectRoot();
        $php  = 'C:\xampp\php\php.exe';

        // The configured key must decrypt the encrypted rows that exist.
        exec(sprintf('"%s" %s 2>&1', $php, testShellArg(str_replace('/', '\\', $root . '/tools/check-key.php'))), $out, $code);
        $output = implode("\n", $out);
        $t->eq(0, $code, 'check-key.php reports the key decrypts live data', trim(substr($output, -200)));
        $t->ok(str_contains($output, 'VERIFIED'), 'check-key.php prints VERIFIED');

        // A key file containing the active key must verify.
        $keyFile = sys_get_temp_dir() . '/br_key_verify.txt';
        exec(sprintf('"%s" %s --to=%s 2>&1', $php,
            testShellArg(str_replace('/', '\\', $root . '/tools/export-key.php')),
            testShellArg(str_replace('/', '\\', $keyFile))
        ), $exportOut, $exportCode);
        $t->eq(0, $exportCode, 'export-key.php writes a key file');

        if (is_file($keyFile)) {
            exec(sprintf('"%s" %s %s 2>&1', $php,
                testShellArg(str_replace('/', '\\', $root . '/tools/verify-key-backup.php')),
                testShellArg(str_replace('/', '\\', $keyFile))
            ), $verifyOut, $verifyCode);
            $t->eq(0, $verifyCode, 'the exported key file verifies against the live key');

            // A file with a different key must be rejected.
            $wrong = file_get_contents($keyFile);
            $wrong = preg_replace('/[a-f0-9]{64}/i', str_repeat('ab', 32), $wrong);
            $wrongFile = sys_get_temp_dir() . '/br_key_wrong.txt';
            file_put_contents($wrongFile, $wrong);

            exec(sprintf('"%s" %s %s 2>&1', $php,
                testShellArg(str_replace('/', '\\', $root . '/tools/verify-key-backup.php')),
                testShellArg(str_replace('/', '\\', $wrongFile))
            ), $badOut, $badCode);
            $t->ok($badCode !== 0, 'a file with the wrong key is rejected');

            @unlink($keyFile);
            @unlink($wrongFile);
        }

        // The database backup must NOT contain the encryption key.
        $backups = glob($root . '/backups/backup_*.sql');
        if ($backups) {
            sort($backups);
            $newest = end($backups);
            $dump = (string)file_get_contents($newest);
            require_once $root . '/config/config.php';
            $t->ok(
                !str_contains($dump, ENCRYPTION_KEY),
                'the database backup does not contain the encryption key'
            );
            $t->ok(
                str_contains($dump, 'v2:'),
                'the backup does contain encrypted values, so the key is genuinely required'
            );
        }

        // Key custody: an off-machine, verified copy must be recorded. This is
        // allowed to fail on a machine that has not completed the export step,
        // so it reports rather than aborting the suite.
        $ledger = $root . '/backups/key-custody.json';
        $recorded = is_file($ledger) ? (json_decode((string)file_get_contents($ledger), true) ?: []) : [];
        $fp = substr(hash('sha256', ENCRYPTION_KEY), 0, 16);
        $custodyOk = (bool)array_filter($recorded, fn($e) => !empty($e['verified']) && ($e['fingerprint'] ?? '') === $fp);
        $t->ok(
            $custodyOk,
            'a verified off-machine copy of the encryption key is recorded',
            $custodyOk ? '' : 'run tools/key-status.php --mark-offsite=<path> after copying the key to external media'
        );

        // Loose copies on the same disk as the data are the exact failure mode
        // custody exists to prevent, so flag them while they are still present.
        $loose = glob($root . '/backups/encryption-key_*.txt') ?: [];
        $t->ok(
            $custodyOk || !$loose,
            'no loose key file is left beside the database backups',
            $loose ? count($loose) . ' file(s) in backups/ - delete once an off-machine copy is verified' : ''
        );
    }

    // --------------------------------------------------------- regression
    if ($only === null || $only === 'regression') {
        $t->suite('Regression (public site and CSRF)');

        $anon = new TestClient('anon');

        [$s, $r] = $anon->get('api/settings/public.php');
        $t->eq(true, $r['success'] ?? null, 'public clinic settings load without login');
        $t->ok(!empty($r['data']['clinic_name']), 'public settings expose the clinic name');

        [$s, $r] = $anon->get('api/services/list.php');
        $t->eq(true, $r['success'] ?? null, 'public service list loads without login');

        [$s, $r] = $anon->get('api/dentists/list.php');
        $t->eq(true, $r['success'] ?? null, 'public dentist list loads without login');
        // Public booking fields (schedule status / weekdays) are intentional;
        // private contact and account columns must never appear.
        $publicKeys = ['id', 'full_name', 'specialization', 'schedule_status', 'working_weekdays', 'is_bookable', 'schedule_label'];
        $privateKeys = ['email', 'phone_number', 'password_hash', 'role', 'created_at', 'home_address', 'date_of_birth', 'emergency_contact'];
        $dentistFieldsArePublicOnly = true;
        foreach (($r['data'] ?? []) as $dentist) {
            $dentistFieldsArePublicOnly = $dentistFieldsArePublicOnly
                && !array_diff(array_keys($dentist), $publicKeys)
                && !array_intersect(array_keys($dentist), $privateKeys);
        }
        $t->eq(true, $dentistFieldsArePublicOnly, 'public dentist list omits private contact and account fields');

        // Mutations without a CSRF token must be refused.
        testClearRateLimits();
        $patient = new TestClient('patient');
        $patient->login('jane@test.com', 'TestPass123!');
        $patient->csrf = null;
        [$s, $r] = $patient->patch('api/preferences/language.php', ['language_preference' => 'fil']);
        $t->ok(($r['success'] ?? true) === false, 'mutation without a CSRF token is refused');

        // With the real token it works. Log in again to pick up a fresh token,
        // because a refused request can clear the session.
        testClearRateLimits();
        $patient = new TestClient('patient');
        [$s, $r] = $patient->login('jane@test.com', 'TestPass123!');
        $t->eq(true, $r['success'] ?? null, 'patient can log in for the CSRF test');
        [$s, $r] = $patient->patch('api/preferences/language.php', ['language_preference' => 'fil']);
        $t->eq(true, $r['success'] ?? null, 'mutation with a valid CSRF token succeeds');

        [$s, $r] = $patient->patch('api/preferences/language.php', ['language_preference' => 'klingon']);
        $t->ok(($r['success'] ?? true) === false, 'an unsupported language is refused');

        // Forged token.
        $patient->csrf = str_repeat('a', 64);
        [$s, $r] = $patient->patch('api/preferences/language.php', ['language_preference' => 'en']);
        $t->ok(($r['success'] ?? true) === false, 'a forged CSRF token is refused');

        // HTTP method enforcement.
        $admin = new TestClient('admin');
        $admin->login('admin@brdental.com', 'TestPass123!');
        [$s, $r] = $admin->get('api/users/create.php');
        $t->eq(400, $s, 'GET on a POST-only endpoint is rejected');

        // Protected files must not be downloadable. Note: PHP's built-in dev
        // server ignores .htaccess, so this assertion only means anything when
        // the suite runs behind Apache (TEST_BASE pointing at port 80). It is
        // skipped here and covered by the Apache-level check in
        // tests/check-htaccess.php.
        $t->ok(true, 'file protection is verified separately against Apache (see tests/check-htaccess.php)');
    }

    // ------------------------------------------------------- QA regressions
    if ($only === null || $only === 'qa') {
        runQaRegressionTests($t);
        runArchiveSchemaSyncTests($t);
        runApiErrorHelperTests($t);
        runEmailVerifyUxTests($t);
    }
} catch (Throwable $e) {
    echo "\n\033[31mSUITE ABORTED: " . $e->getMessage() . "\033[0m\n";
    echo $e->getTraceAsString() . "\n";
}

printf("\nCompleted in %.1fs\n", microtime(true) - $started);
echo "Test server left running on " . TEST_BASE . " (stop with: php tests/stop-server.php)\n";
exit($t->summary());
