# Deployment guide

How to take this project from XAMPP to a live server, and what must change first.

---

## 1. Set passwords and review exposed credentials

`clinic.sql` deliberately contains **no usable passwords**. Every seeded
account has the placeholder `CHANGE_ME`, which `password_verify()` can never
match. For an existing installation, run `php tools/check-exposed.php` from a
private terminal configured for the target database, rotate every reported
account through the hidden-input password command, and run the checker again.
Keep its account-level output private and release only after it reports zero
accounts accepting a published password. Do not rely on old account lists or
local check results for the current target.

For an imported empty database, see `SETUP.md` steps 3-5. For existing exposed
accounts, follow `PRODUCTION-SECURITY-CHECKLIST.md`.

Generate a new encryption key for a new empty installation:

```bash
php -r "echo bin2hex(random_bytes(32)), PHP_EOL;"
```

Store the key in a protected environment/secret manager or in the gitignored
local `config/secrets.local.php`. Never commit it.

> The browser alternative is `setup.html`, which is restricted to requests from
> the clinic server itself and works only while the administrator still has
> the `CHANGE_ME` placeholder. For remote hosting, use
> `php database/set-password.php admin@brdental.com --generate` in the server's
> terminal.

---

## 1a. Phone numbers are encrypted

Patient phone numbers are stored as AES-256-GCM ciphertext, with a keyed
HMAC-SHA256 blind index in `phone_number_hash` so staff can still find a
patient by name + phone when adding a clinical record.

Nothing to configure — it is automatic on every write path. If you import an
older database that holds plain-text numbers, run:

```bash
php tools/encrypt-phones.php --dry-run   # preview
php tools/encrypt-phones.php             # apply (takes a backup first)
```

The blind index is derived from the active encryption key. Changing the active
key makes existing phone indexes stop matching; retaining the previous key
keeps ciphertext readable but does not preserve phone searches. Follow the key
rotation procedure in section 5: re-encrypt the values and rebuild their indexes
before removing the previous key.

---

## 2. Configure mail (password reset delivery)

Password reset messages are sent through PHPMailer and Gmail SMTP. The reset
token is never returned in the API response or written to logs. Install the
Composer dependency from the project root with `composer install` after cloning.
Reset links expire exactly 5 minutes after issuance. Each account can receive
up to 3 reset links per calendar month in the clinic timezone (Asia/Manila);
only SMTP-accepted links count. Existing databases should apply
`database/migrate-password-reset-monthly-limit.sql` as a schema administrator.

For local XAMPP, add the settings to the returned array in the ignored
`config/secrets.local.php`. `.env.example` is a reference only; PHP does not
load it automatically. For Gmail, use an App Password, never your normal
Google password:

```php
'smtp_host' => 'smtp.gmail.com',
'smtp_port' => '587',
'smtp_secure' => 'starttls',
'smtp_user' => 'your Gmail address',
'smtp_pass' => 'your 16-character Google App Password',
'smtp_from_name' => 'BR Dental Clinic',
```

The sender address defaults to `smtp_user`. Gmail requires 2-Step Verification
before App Passwords are available. Keep `config/secrets.local.php` out of Git.
To test delivery without requesting a password reset:

```bash
php tools/test-mail.php you@example.com
```

Sample Gmail settings:

| Setting | Value |
|---|---|
| `SMTP_HOST` | `smtp.gmail.com` |
| `SMTP_PORT` | `587` |
| `SMTP_SECURE` | `starttls` |
| `SMTP_USER` | your Gmail address |
| `SMTP_PASS` | an **App Password**, not your login password |
| `SMTP_FROM_NAME` | `BR Dental Clinic` |

The authenticated `SMTP_USER` mailbox is used for both `From` and `Reply-To`;
the app ignores unverified sender aliases. To receive separate booking alerts,
set `CLINIC_ALERT_EMAIL` to a valid staff inbox. Leave it blank in local/dev to
skip the secondary staff email while patient confirmations continue normally.

The reset API uses the same confirmation for registered and unregistered
addresses. If SMTP delivery fails, the error is written to the PHP error log;
the token is not exposed in the response. Reset tokens use a URL fragment (not
sent to the web server), are removed from the address bar after the page reads
them, and the reset page is marked no-referrer and no-store.

---

## 3. Set the environment to production

On the live host, set these as real environment variables (most panels have an
"Environment Variables" section). If the host has none, as on InfinityFree, use
`config/secrets.local.php` instead: copy `config/secrets.hosting.example.php`,
which already sets `app_env` to `production`. An environment variable wins when
both are set.

See `PRODUCTION-SECURITY-CHECKLIST.md` for the complete environment-variable
snippet. In addition to the database variables, production requires
`BR_DENTAL_ENCRYPTION_KEY` and a canonical HTTPS `APP_BASE_URL`.

`APP_ENV=production` enforces the following application behavior:

1. **Refuses to start** if `DB_USER`/`DB_PASSWORD` are missing, instead of
   silently falling back to `root` with no password.
2. Stops the reset endpoint from ever returning the link in the response.
3. Forces session cookies to use the `Secure` flag, so they are never sent over
   plain HTTP. Configure HTTPS and an HTTP-to-HTTPS redirect before enabling
   production mode.
4. Requires `APP_BASE_URL` to be the canonical HTTPS URL for reset links.
   Missing or invalid configuration disables password-reset requests with a
   service-unavailable response; links are never built from an untrusted Host
   header.

`display_errors=Off` is a PHP configuration requirement; `APP_ENV` does not
change it. Apply the PHP/Apache settings in section 7 separately.

If HTTPS terminates at a reverse proxy and Apache receives plain HTTP, keep
`TRUST_PROXY_HEADERS` unset unless that proxy always overwrites
`X-Forwarded-Proto`. When it does, set `TRUST_PROXY_HEADERS=1` so PHP can
recognize HTTPS for development-mode sessions. Production cookies are Secure
regardless. Never enable this setting when clients can supply the forwarded
header directly.

> Verified: `APP_ENV=production` with no DB credentials returns a fatal error
> naming the missing configuration rather than connecting as root.

---

## 4. Database user

Never deploy as `root`. Create a dedicated account limited to this schema:

Follow the SQL and verification steps in `PRODUCTION-SECURITY-CHECKLIST.md`.
Replace its password placeholder with a generated secret and store that value
in the host's secret manager.

Note there is no `DROP` or `ALTER` in that grant. Schema changes should be run
deliberately with the migrations in `database/`, not by the web application.
For existing databases, apply `database/migrate-appointment-dental-record-link.sql`
as a schema administrator so marking a visit Completed can safely create its
linked clinical record. The migration is repeatable and preserves existing
records; the application database user intentionally cannot run it.
Before deploying the account-wide login limiter to an existing database, apply
`database/migrate-login-rate-limits.sql` as a schema administrator. No new grant
is needed when the application user already has DML access on the `clinic` schema.
For existing databases, also apply
`database/migrate-patient-emergency-phone.sql` as a schema administrator before
deploying patient registration/profile code that stores the separate encrypted
emergency contact phone. Fresh installations already receive this column from
`clinic.sql`.
For patient privacy consent tracking, apply
`database/migrate-privacy-consent.sql` as a schema administrator before deploying
the signup change. New signups record the server-defined policy version and the
database timestamp; existing accounts remain unmarked and are not treated as
having consented retroactively.

Apache `mod_rewrite` and `AllowOverride` must be enabled for the app directory.
The clean public URLs (`/login`, `/services`, `/book`, etc.) map to the existing
HTML templates; `/patient` and `/admin` route through `patient.php` and `admin.php`,
which reuse the session's database-backed role and verification checks before
including the portal shells. Legacy `.html` URLs redirect to their clean routes.

---

## 5. Encryption key and safe rotation

`config/config.php` reads the active AES-256 key from the ignored
`config/secrets.local.php` or `BR_DENTAL_ENCRYPTION_KEY`. It can also read one
previous key from `previous_key` or `BR_DENTAL_ENCRYPTION_KEY_PREVIOUS` during a
rotation. `encryptData()` always writes with the active key; `decryptData()`
tries the active key and then the previous key for authenticated `v2:` AES-GCM
values. For legacy CBC it tries the previous key first, then the active key,
and accepts only valid text payloads. Unprefixed legacy plaintext remains readable.

For a new installation, generate a new 32-byte key:

```powershell
php -r "echo bin2hex(random_bytes(32)), PHP_EOL;"
```

For a planned rotation, complete these steps in order:

1. Schedule a short maintenance window. Take a full database backup and export
the currently configured key with `php tools/export-key.php`. Store the key
file separately from the database backup and verify its copy before proceeding.
2. Set the newly generated key as `current_key` / `BR_DENTAL_ENCRYPTION_KEY` and
the old active key as `previous_key` /
`BR_DENTAL_ENCRYPTION_KEY_PREVIOUS`. Keep both keys available; do not rotate a
second time while older rows still depend on the previous key.
3. Preview the re-encryption plan, then apply it after the backup is verified:

   ```powershell
   php tools/reencrypt-data.php --dry-run
   php tools/reencrypt-data.php --apply
   ```

   The tool re-encrypts `v2:` values in user profile fields, dentist phones,
   appointment notes, dental records, and sensitive fields in archive snapshots.
   It rebuilds phone blind indexes using the active key, verifies the row
   round-trips, and prints no plaintext. Keep the app in the maintenance window;
   the tool rolls back if a row changed during the operation.
4. Run `php tools/check-key.php`. It checks every current `v2:` value in those
   columns and archive snapshots. Also sign in as a patient and staff member,
   open a profile, view appointment notes, and search for a patient by phone.
5. Only after re-encryption and checks pass, remove the previous key from the
   host configuration and run `php tools/check-key.php` again. If any check
   fails, restore the previous key and do not delete its offline copy.
6. Take a fresh backup, restore it into a separate scratch database, configure
the active key on the restore, and run `php tools/check-key.php` there. Never
restore a test backup over the live database.

`tools/reencrypt-data.php` handles the application's `v2:` values. If a legacy
unprefixed CBC ciphertext is still present, keep its key configured until that
value has been separately migrated and verified. Plaintext legacy values do not
depend on the old key. The phone blind index is derived from the active key, so
phone search must be verified after re-encryption.

If a key is lost before encrypted data is re-encrypted, that data is
**unrecoverable**. Keep verified offline key copies separate from the database
and its backups.

---
## 6. HTTPS

Production session cookies always set `Secure`; HTTPS must be terminated by
the web server or trusted proxy, and HTTP must redirect to HTTPS.

Minimum on Apache:

- A certificate (Let's Encrypt is fine)
- `Redirect permanent / https://your-domain/` for port 80
- Confirm the existing conditional HSTS header on HTTPS responses after TLS works

The current `.htaccess` sends `Strict-Transport-Security` only when Apache
detects HTTPS. Verify the header on the actual host. If TLS ends at a reverse
proxy, configure HSTS at that proxy instead.

---

## 7. Server configuration checklist

These are PHP/Apache settings, not application code:

| Setting | Why | Where |
|---|---|---|
| `expose_php = Off` | Stops `X-Powered-By: PHP/8.3.36` advertising the version | `php.ini` |
| `display_errors = Off` | Errors should never render into a JSON response | `php.ini` |
| `log_errors = On` | Keep the detail, in the log only | `php.ini` |
| `session.cookie_secure = 1` | Belt-and-braces with the app-level flag | `php.ini` |
| `ServerTokens Prod` | Hides the Apache version banner | `httpd.conf` |

> Currently `expose_php` is **On** in this XAMPP install. It leaks only the PHP
> version, but turn it off on the live host.

---

## 8. Files that must not be reachable

`.htaccess` already blocks them, and `php tests/check-htaccess.php` proves it:

- `clinic.sql`, any `.sql`
- `config/secrets.local.php`
- `.env` and `.env.example`
- `database/`, `tools/`, `docs/` directories
- `.gitignore`, `.md` and `.txt` files

If the host is **nginx** or another server that ignores `.htaccess`, these rules
do not apply. Recreate them in the server config, for example:

```nginx
location ~* \.(sql|env|log|bak|md|txt|example)$ { deny all; }
location ^~ /database/ { deny all; }
location ^~ /tools/    { deny all; }
location ^~ /docs/     { deny all; }
location ^~ /config/   { deny all; }
```

**This is the single biggest deployment risk if the host is not Apache.**

---

## 9. Before going live

Complete every item in `PRODUCTION-SECURITY-CHECKLIST.md` first.

- [ ] `clinic.sql` imported, then a real password set for every staff account
- [ ] `APP_ENV=production` and DB credentials in environment variables
- [ ] Dedicated database user, not `root`
- [ ] `BR_DENTAL_ENCRYPTION_KEY`, backed up offline
- [ ] SMTP configured and `php tools/test-mail.php` succeeds
- [ ] HTTPS working, HTTP redirects, HSTS added
- [ ] `php tests/check-htaccess.php` all green
- [ ] `php tests/run.php` all green
- [ ] `expose_php = Off`, `display_errors = Off`
- [ ] `.git` directory not uploaded (or blocked by the server config)
- [ ] Decide whether the IP allowlist is on (see `docs/ADMIN-IP-ALLOWLIST.md`)

---

## 10. What is still not production-grade

Stated plainly, because these matter more than a checklist:

1. **Backup operations still need operational setup.** `tools/backup.php`
   creates local SQL backups, and `php tools/backup.php --encrypt` creates
   authenticated encrypted backup files. Scheduling, off-device copies,
   separate encryption-key custody, alerting, and a documented restore drill
   still need to be established for any real deployment. See
   `LOCAL-BACKUP-RECOVERY.md` for the local XAMPP procedure.
2. **No CSRF rotation.** The token is per-session and never rotated. Acceptable
   with `SameSite=Lax` and the existing checks, but not ideal.
3. **Single-server sessions.** Sessions live in MySQL, which works across
   multiple web servers only if they share that database.
4. **No automated test run on deploy.** `tests/run.php` is manual. Wire it into a
   deploy step if you want a real safety net.
5. **Email is fire-and-forget.** A failed send is logged, not retried or queued.
6. **The PHP built-in server must not be used in production.** Only Apache or
   nginx.

---

## Server environment matrix (summary)

| Variable | Required in production | Notes |
|---|---|---|
| `APP_ENV` | Yes (`production`) | Enables fail-closed checks in `config/config.php` |
| `APP_BASE_URL` | Yes | Canonical **HTTPS** origin only (no trailing path/query) |
| `DB_HOST` / `DB_NAME` / `DB_USER` / `DB_PASSWORD` | Yes | Least-privilege app user, not root |
| `BR_DENTAL_ENCRYPTION_KEY` | Yes | 64 hex chars; generate: `php -r "echo bin2hex(random_bytes(32)), PHP_EOL;"` |
| `BR_DENTAL_PRIVATE_STORAGE_PATH` | Yes, unless the next row is used | Absolute path outside the public document root; only the web-service account may access it |
| `BR_DENTAL_PRIVATE_STORAGE_IN_WEB_FOLDER` | Only if the host has no folder outside the web root | `1` keeps images in `private-storage/`, used only while its deny-all `.htaccess` is in place. Apache-type servers only; less safe than an outside folder |
| `BR_DENTAL_ENCRYPTION_KEY_PREVIOUS` | Only during rotation | Former key while re-encrypting |
| `SMTP_*` | Only if password-reset email is used | App password, never the mailbox login password |
| `TRUST_PROXY_HEADERS` | Only behind a trusted TLS-terminating proxy | Default off |

**Secret storage:** Prefer the host environment / secret manager. Do **not**
rely solely on uploading a laptop copy of `config/secrets.local.php` as the
production secret store if your policy forbids local secret files on the server.
`.gitignore` continues to exclude `.env`, `config/secrets.local.php`, and
`backups/`.

**Production php.ini (host action):**

```ini
display_errors = Off
display_startup_errors = Off
log_errors = On
expose_php = Off
```

Project `.user.ini` / `.htaccess` already request `display_errors=Off` for the
app directory when the SAPI allows it; the host `php.ini` is the authoritative
backstop.

---

## Error monitoring and analytics

- **Errors:** Point the host error inbox (panel mail, `error_log` path, or a
  service such as Sentry / Bugsnag / equivalent) at PHP and Apache logs.
  Application code already routes uncaught exceptions to `error_log` and a
  generic JSON body via `includes/db.php`.
- **Log hygiene:** Application logs must not contain raw patient emails,
  phone numbers, or reset tokens (password-reset failures log a keyed HMAC
  only). Rotate or scrub historical logs before go-live if they contain PII.
- **Analytics / consent:** This project does **not** ship third-party trackers.
  A cookie/consent banner is only required if you later add analytics,
  advertising, or non-essential cookies. Do not inject trackers without a
  privacy review against `privacy.html`.
- **Deploy-time dependency check:** When Composer is available on the host:

  ```bash
  composer install --no-dev
  composer audit
  ```
