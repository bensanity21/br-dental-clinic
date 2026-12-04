# Automated tests

Dependency-free test suite: plain PHP + the curl extension, no Composer, no
PHPUnit. Run it with the XAMPP PHP binary.

## Running

```bash
php tests/run.php              # every suite
php tests/run.php auth         # one suite
php tests/run.php authz
php tests/run.php appointments
php tests/run.php users
php tests/run.php reports
php tests/run.php backup
php tests/run.php phone
php tests/run.php regression

php tests/check-htaccess.php   # Apache-level file protection
php tests/tools/phone-index.php  # blind index behaviour
php tests/tools/encryption-key-rotation.php  # current/previous-key decryption without a database
php tests/tools/smtp-matrix.php  # SMTP transports (mock server)
php tests/stop-server.php      # stop the test server
```

## How it works

The suite never touches the live `clinic` database.

1. `tests/bootstrap.php` rebuilds a separate **`clinic_test`** database from
   `clinic.sql`, then seeds two patient accounts and lower-cost password
   hashes so the run is fast.
2. It starts PHP's built-in server on **port 8099** with `DB_NAME=clinic_test`,
   so the endpoints under test read and write only the test database.
3. Each simulated user gets its own cookie jar, so sessions and CSRF tokens
   stay isolated per role.
4. Assertions run over real HTTP against real endpoints - nothing is mocked.

The live database is never opened, and no test performs a destructive
operation against it.

## Suites

| Suite | Covers |
|---|---|
| `auth` | login, logout, wrong password, unknown email, no-enumeration message, atomic per-account/per-IP throttling, CSRF token issuance |
| `authz` | role enforcement, self-promotion blocked, super-admin protected, patient forbidden from staff user list |
| `appointments` | booking, double-booking refusal, hourly slot rule, status changes, No-show, slot availability |
| `users` | listing, doctor-role create refused, 72-character password cap, archive response sanitization and full-snapshot restore, super-admin creation refused, duplicate email, signup forces patient |
| `reports` | all five report types, date validation, unknown type, CSV export permission |
| `reset` | five-minute token expiry, single use, three-per-month delivered-link limit, calendar rollover, enumeration safety |
| `phone` | phone encryption, blind-index matching, reindexing on update, archive snapshots |
| `regression` | public endpoints, CSRF enforcement, HTTP method enforcement |

`reset` also covers token expiry, the monthly delivery quota, and calendar
rollover. Suites restore any account they modify, so a full run can be repeated
without side effects.

## Notes

- PHP's built-in server ignores `.htaccess`, so protected-file rules cannot be
  checked there. `tests/check-htaccess.php` verifies them against the real
  Apache site instead.
- Booking is hourly, and existing slots are unique per dentist/date/time. Tests
  that book must pick an offered slot and an **unused** one.
- Login is throttled per account and per account + IP. Tests clear both the
  legacy signup/reset attempt table and the keyed login counters between cases.
- Service and dentist IDs are resolved from the database at run time; the seed
  file's AUTO_INCREMENT values are not guaranteed to start at 1.
