# Production security setup

Use this checklist before the site accepts real patient data. Do not commit
passwords, encryption keys, SMTP credentials, or populated environment files.
`.env.example` is a reference only; PHP does not load it automatically.

## 1. Check and rotate exposed account passwords on the target environment

Before release, run the checker against the database actually used by the target
release. From a private terminal on the production host, with its production DB
credentials/environment loaded, run:

```powershell
Set-Location -LiteralPath 'C:\xampp\htdocs\brdentalclinic'
php tools/check-exposed.php
```

Confirm the database name printed by the tool matches the intended target. Its
output includes account-level information: keep the terminal/output private and
do not copy it into tickets, chat, screenshots, or shared CI logs. Record only
the affected-account count and sign-off.

For every reported account, rotate the password using the hidden interactive
prompt:

```powershell
php database/set-password.php <account-email>
```

Use a unique password of at least 12 characters and store it in the clinic
password manager. The tool invalidates existing sessions. Never put a password
in a command argument, script, chat, or Git.

Run the checker again against the same target database after all rotations.
Release verification requires `accounts still accepting a published password : 0`.
Do not rely on historical Git notes or a previous local check as evidence for
the current production database.
## 2. Create the least-privilege MySQL account

The web application needs only `SELECT`, `INSERT`, `UPDATE`, and `DELETE` on
the `clinic` schema. Do this using the database administrator account in the
host's database console. Replace the password placeholder with a newly
generated secret; do not run this SQL unchanged:

```sql
CREATE USER 'br_dental_app'@'localhost' IDENTIFIED BY 'REPLACE_WITH_A_GENERATED_SECRET';
GRANT SELECT, INSERT, UPDATE, DELETE ON `clinic`.* TO 'br_dental_app'@'localhost';
SHOW GRANTS FOR 'br_dental_app'@'localhost';
```

For a database on a separate host, use the host pattern required by the
provider, restricted to the application server's address when possible. Do
not grant `DROP`, `ALTER`, `CREATE`, `FILE`, `GRANT OPTION`, or global `*.*`
access to the application account. Run schema migrations separately with an
administrator account.

The local helper `php tools/create-db-user.php` generates a strong password,
applies these four grants, verifies them, and writes local credentials to the
gitignored `config/secrets.local.php`. On hosted production, store the account
credentials in the provider's secret/environment-variable manager instead.

## 3. Configure production environment variables

Set these in the hosting panel, service manager, or PHP-FPM/Apache environment
configuration. Do not put real values in `.env.example`, `.htaccess`, or a
tracked file:

```text
APP_ENV=production
APP_BASE_URL=https://your-real-clinic-domain.example
DB_HOST=127.0.0.1
DB_NAME=clinic
DB_USER=br_dental_app
DB_PASSWORD=<generated database password>
BR_DENTAL_ENCRYPTION_KEY=<64 hexadecimal characters>
BR_DENTAL_PRIVATE_STORAGE_PATH=<absolute path outside the public document root>
SMTP_HOST=<provider SMTP host>
SMTP_PORT=587
SMTP_SECURE=starttls
SMTP_USER=<clinic mailbox>
SMTP_PASS=<mail provider secret or app password>
SMTP_FROM_NAME=BR Dental Clinic
CLINIC_ALERT_EMAIL=<verified clinic staff inbox>
```

The authenticated `SMTP_USER` mailbox is used as `From` and `Reply-To`.

Generate a new 32-byte encryption key for a new installation:

```powershell
php -r "echo bin2hex(random_bytes(32)), PHP_EOL;"
```

Store it in the secret manager as `BR_DENTAL_ENCRYPTION_KEY`. Keep a protected
offline copy separate from the server and database backups. If restoring
existing encrypted records, use the key that encrypted those records; do not
replace it with a new key. For planned rotation, set the former key as
`BR_DENTAL_ENCRYPTION_KEY_PREVIOUS` and follow the key-rotation and re-encryption procedure in `DEPLOYMENT.md`.

Only set `TRUST_PROXY_HEADERS=1` when a trusted reverse proxy strips any
client-supplied `X-Forwarded-Proto` and writes its own value.

Configure all required variables before setting `APP_ENV=production`; the app
refuses startup if the database credentials, canonical HTTPS URL, or encryption
key are missing. Restart PHP/Apache after changing service-level variables.

Clinical and service images use the configured private storage directory in
production. Create it outside the public document root, grant read/write access
only to the web-service account, and place it on encrypted storage. For an
existing installation, copy the contents of both private-storage/clinical-images
and private-storage/service-images to the matching subdirectories under the new
path, preserving each 64-character file name. Keep the source copy until file
counts and image access have been checked after deployment.

## 4. Require HTTPS

Install and verify the TLS certificate first. On Apache, configure the port 80
virtual host to redirect to the canonical HTTPS host:

```apache
<VirtualHost *:80>
    ServerName your-real-clinic-domain.example
    Redirect permanent / https://your-real-clinic-domain.example/
</VirtualHost>
```

After HTTPS and the redirect work, confirm the application sends HSTS on the
HTTPS response. This repository's `.htaccess` sends HSTS only when Apache
detects HTTPS. If TLS ends at a reverse proxy, configure HSTS at that proxy and
follow its trusted-proxy guidance. Do not enable HSTS until the HTTPS hostname
is stable and valid.

## 5. Verify the live configuration

- [ ] Run `php tools/check-exposed.php` against the target production database before and after password rotation; it reports 0 exposed accounts, and account-level output remains private.
- [ ] Application connects as the dedicated database user, never `root`.
- [ ] `SHOW GRANTS` shows only the four required privileges on `clinic`.
- [ ] Production variables are set in the host's secret manager; no secret is in Git.
- [ ] BR_DENTAL_PRIVATE_STORAGE_PATH points outside the web root; folder ACLs and encrypted storage are verified.
- [ ] `APP_BASE_URL` is the canonical HTTPS URL and has no query or fragment.
- [ ] HTTP redirects to HTTPS; session cookies have `Secure`, `HttpOnly`, and `SameSite=Lax`.
- [ ] SMTP test succeeds and a reset message arrives at a real inbox.
- [ ] `expose_php=Off`, `display_errors=Off`, and `log_errors=On` on the host.
- [ ] Server blocks `.git`, database dumps, `config`, `database`, `tools`, `docs`, and backups.
- [ ] HSTS is present on HTTPS responses only after HTTPS was confirmed.

Do not begin real-patient use until every item is complete. Continue with the
separate backup and recovery procedure in `LAUNCH-CHECKLIST.md` and
`DEPLOYMENT.md` before considering the system operationally ready.

### Secret store policy

Do not treat a laptop-only copy of `config/secrets.local.php` as the sole
production secret store when policy requires a central secret manager or
environment injection. Prefer host environment variables (matrix above).
`config/secrets.local.php` remains gitignored for local development only.
