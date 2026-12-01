# Launch checklist

Two phases: things that must happen before the site holds real patient data
(the password rotation and the key move), and things that depend on where you
host it.

Nothing here is automated for you. **Every step that touches a real account or
real patient data is performed by you, through the interface named in the step.**
The project tools are read-only or verifiable-by-design wherever possible.

For the consolidated production environment variables, database grants, and
HTTPS checklist, follow `PRODUCTION-SECURITY-CHECKLIST.md` before deployment.

---

# Phase 1 â€” check and rotate exposed passwords

Run the exposed-password check against the database used by the target release,
including production before launch. Do not rely on historical account lists or
prior local results; the target database may have changed.

From a private terminal on the target host, with its production database
configuration loaded, run:

```powershell
php tools/check-exposed.php
```

Keep the full output private. It contains account-level information; do not
paste it into tickets, chat, screenshots, or shared build logs. Record only the
number of affected accounts and the verification date. Confirm the database
name shown by the tool is the intended target before rotating anything.

For every account reported as exposed, rotate its password through the
interactive CLI prompt:

```powershell
php database/set-password.php <account-email>
```

Use a unique password of at least 12 characters and save it in the clinic's
password manager. The tool invalidates existing sessions. Do not put passwords
in command arguments, scripts, chat, or Git.

Run `php tools/check-exposed.php` again against the same target database after
all rotations. Release is blocked until it reports:

```text
accounts still accepting a published password : 0
```

Keep both runs' account-level output private; retain only the zero-count sign-off.

---
# Phase 2 â€” move the encryption key off the database machine

**Why:** the key exists in exactly one place, on the same disk as MySQL and the
backups. A single disk failure loses the database, the backups, and the key.
Restored data is then permanently unreadable â€” verified: decryption with the
wrong key hard-fails.

### Step 2.1 â€” establish a baseline first

```bash
php tools/check-key.php
```

Expect `5 of 5 encrypted values decrypted` and `VERIFIED`. Write that number
down. It is your reference point for every later check.

### Step 2.2 â€” export the key

```bash
php tools/export-key.php
```

It writes `backups/encryption-key_<timestamp>.txt` and prints the path. The file
contains the active key and the retired one.

### Step 2.3 â€” copy it to the offline location

Your choice of medium. Copy the **file**, do not open and retype it.

- USB drive, unplugged after copying
- Password manager, as a secure note
- Printed and sealed in an envelope, if you prefer paper

### Step 2.4 â€” prove the copy is correct before deleting anything

```bash
php tools/verify-key-backup.php E:\encryption-key_2026-11-01_125814.txt
```

Point it at the copy, not the original. Expect:

```
Contains the ACTIVE key   : YES
VERIFIED - this file holds the key that decrypts the current database.
```

This reads both files and compares them without printing either key.

### Step 2.5 â€” delete the local copy

Only after 2.4 says VERIFIED:

```bash
del backups\encryption-key_*.txt
```

The key remains in `config/secrets.local.php`, which is where the application
reads it. What you removed is the loose exported copy sitting next to the
database backups.

### Step 2.6 â€” confirm the app still works

```bash
php tools/check-key.php
```

Still `VERIFIED`, same count as 2.1. Then sign in and open a patient profile â€”
phone and address must still display.

### Step 2.7 â€” prove you can restore AND decrypt

This is the step people skip, and it is the only one that actually proves the
key file is useful.

```bash
php tools/backup.php
```

Then restore into a **separate database** so live data is untouched. Ask me and I
will give you the exact commands for your setup, or:

```bash
# 1. find the newest backup
php tools/backup.php --list
```

```bash
# 2. restore it into a scratch database (NOT clinic)
#    ask for these commands tailored to your shell
```

The rule: **never test a restore by overwriting the live database.** Restore to a
copy, then verify:

```bash
DB_NAME=clinic_restoretest php tools/check-key.php
```

Same count as 2.1 means the backup and the key together are sufficient. Only then
delete the scratch database.

> This exact cycle was rehearsed on 2026-11-01: restored a backup into a separate
> database, then decrypted â€” 5 of 5 values recovered. The procedure works. Yours
> re-proves it on your machine.

### What could go wrong

| Problem | Cause | Fix |
|---|---|---|
| `MISMATCH` from verify-key-backup | wrong file, or truncated copy | re-copy; do not delete the original yet |
| `File not found` | drive not mounted | plug it in, retry |
| `check-key` shows PARTIAL | key rotated without `previous_key` | add the old key as `previous_key` |
| Restored data shows blanks | key on the new machine is not the same | copy the verified key file across |
| Lost the key entirely | no offline copy | **unrecoverable.** Every encrypted field is gone |

That last row is the whole reason this phase exists.

---

# Phase 3 â€” email delivery (only if real patients will use it)

Skip this phase only if password resets are not needed. Reset tokens are never
shown on the request page or written to the PHP error log; without valid SMTP
credentials, email delivery fails and the API keeps the same generic response.
Reset links expire after 5 minutes, and each account is limited to 3 links per
calendar month. Existing databases need the monthly usage migration before the
updated reset flow is deployed.

For real use you need an SMTP account. Gmail requires 2-Step Verification, then
an **App Password** â€” your normal password will be rejected.

Set `SMTP_HOST`, `SMTP_PORT`, `SMTP_SECURE`, `SMTP_USER`, `SMTP_PASS`, and
`SMTP_FROM_NAME` in the host's secret/environment-variable manager. For Gmail,
use `smtp.gmail.com`, port `587`, and `starttls`. For local XAMPP, add them
inside the existing `return [...]` array in `config/secrets.local.php`. Do not
put real values in `.env.example` or Git.

```bash
php tools/test-mail.php your.address@gmail.com
```

Expect `SUCCESS`, then check the actual inbox.

---

# Phase 4 â€” depends on where you host

You left the hosting field blank, so both branches are below. Tell me which one
and I will cut this down to the applicable half.

## If you run it on your own computer only

| Step | Needed | Verify | Risk if skipped |
|---|---|---|---|
| Keep Apache + MySQL running | XAMPP Control Panel | site loads | nothing works |
| Schedule nightly backup | Task Scheduler | `backups/` grows | data loss on disk failure |
| Copy backups OFF this machine | USB / cloud | file exists elsewhere | disk failure = everything gone |
| Keep the key on separate media | already done in Phase 2 | verify-key-backup says YES | same |
| Rotate passwords | Phase 1 | check-exposed says 0 | **published admin password** |

**Not applicable locally:** HTTPS, HSTS, nginx rules, `expose_php`. Change them
anyway when you deploy.

**Dedicated database user** (done locally): the app now connects as
`br_dental_app` with only SELECT/INSERT/UPDATE/DELETE on the `clinic` schema.
Credentials live in `config/secrets.local.php` (gitignored). Run
`php tools/create-db-user.php` to provision or rotate.

## If you deploy to shared hosting or a VPS

| # | Step | You need | Verify | Risk if skipped |
|---|---|---|---|---|
| 4.1 | `APP_ENV=production`, DB creds as env vars | hosting panel | app loads, no fatal | runs as `root`, no password |
| 4.2 | Dedicated MySQL user | cPanel/panel | app connects | one SQL bug compromises the server |
| 4.3 | **Recreate `.htaccess` rules if not Apache** | host type | `clinic.sql` â†’ 403 | **full schema downloadable** |
| 4.4 | HTTPS + HSTS | domain + cert | padlock, HTTP redirects | patient data in cleartext |
| 4.5 | `expose_php=Off`, `display_errors=Off` | php.ini | no `X-Powered-By` | version leak, error spill |
| 4.6 | Restore drill on the server | SSH/panel | `check-key` VERIFIED | backup never proven |
| 4.7 | Off-server backups | S3/rsync/panel | file exists off the box | disk failure = total loss |

**4.3 is the highest-risk item.** Every file-protection rule in this project is
`.htaccess`. On nginx or a host that ignores it, those rules do nothing and
`clinic.sql` â€” the entire schema plus seed data â€” is downloadable.

---

# What "ready" means

**Historical verification on 2026-11-01:**

- 173/173 API assertions Â· 29/29 phone-index checks Â· full PHP lint
- 10 sensitive paths blocked, 12 app routes reachable
- Role isolation, CSRF, session handling, password reset, rate limiting
- Phone encryption round-trips; matching survives reformatting; key-rotation repair
- Backup restores byte-identically across ten tables
- A restored copy decrypts with the exported key: 5 of 5
- Key file verification rejects a wrong key
- The database backup provably does not contain the key

The latest recorded local test result is 175/175 assertions on 2026-11-05;
`tests/check-htaccess.php` also passed on that date. These are local results,
not production deployment verification.

**Not verified â€” no claim made:**

1. Email to a real inbox. TLS handshakes to Gmail on 465 and 587 succeed;
   delivery does not.
2. Any non-Apache host.
3. Restore on a different physical machine.
4. Load or concurrency.
5. Encryption at thousands of rows (exercised on 2).

**Release decision:** run Phase 1 against the target database and block release
until the current check reports zero exposed accounts. Historical local results
are not production evidence. Complete Phase 2 and verify a separate restore
before the clinic stores real patient data.

---

# Two facts still needed

1. **Is `bensanity21/br-dental-clinic` public?** Phase 1 is urgent if yes,
   housekeeping if no.
2. **Local, shared hosting, or VPS?** Cuts Phase 4 in half.

Answer those in chat â€” no credentials, no keys.

---

# Phase 5 — monitoring, privacy, and post-deploy verification

| Step | Action |
|---|---|
| 5.1 | Configure host error inbox / Sentry (or equivalent) for PHP + Apache errors. See `DEPLOYMENT.md` “Error monitoring and analytics”. |
| 5.2 | Confirm `display_errors=Off` and `expose_php=Off` on the live PHP SAPI (force a controlled warning; response body must not show paths). |
| 5.3 | Confirm `privacy.html` is linked from public footers and the patient portal; replace `YOUR-DOMAIN.example` in `og:image`, `robots.txt`, and `sitemap.xml` with the real HTTPS origin. |
| 5.4 | Run `php tests/check-htaccess.php https://your-domain.example` against the live host (or local base). |
| 5.5 | `composer audit` when Composer is on the host; address any reported advisories. |
| 5.6 | Manual browser pass: 404 page body, login, booking, role portals, forgot-password email if used. |

Analytics/consent banners are **not** required until third-party tracking is
introduced.
