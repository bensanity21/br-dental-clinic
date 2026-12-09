# Migrate to another laptop (full functionality)

Goal: the groupmate’s machine behaves exactly like yours — same code, same
database content, same encrypted patient data, same features.

There are two migration modes. Pick **one**.

| Mode | When to use | What you copy |
|------|-------------|----------------|
| **A. Fresh demo** | Clean school/demo install, no real patient data needed | Git clone only + `setup.bat` |
| **B. Full clone** | Must match this PC (appointments, patients, encryption) | Git + **secrets.local.php** + **DB backup** |

For **no missing features and same data**, use **Mode B**.

---

## Mode B — Full clone (recommended for your case)

### On YOUR PC (source)

1. Start Apache + MySQL.
2. Create a fresh backup of the database:

   ```bat
   cd /d C:\xampp\htdocs\brdentalclinic
   C:\xampp\php\php.exe tools\backup.php --no-prune
   ```

   Note the path printed, e.g.  
   `backups\backup_clinic_2026-12-04_044017.sql`

3. Confirm these three items exist (you will copy them):

   | Item | Path |
   |------|------|
   | Code | whole project folder (via git) |
   | Secrets + encryption key | `config\secrets.local.php` |
   | Database dump | `backups\backup_clinic_*.sql` (newest) |

4. Optional: copy `vendor\` too to skip Composer, or let the other PC run `composer install`.

5. Transfer to the groupmate (USB, Google Drive, network share — **not** public GitHub if secrets are included).

### On GROUPMATE PC (target)

1. Install **XAMPP** (Apache + MySQL + PHP 8.3) and **Git**.
2. Start **Apache** and **MySQL** in XAMPP.
3. Clone **or** copy the project:

   ```bat
   cd /d C:\xampp\htdocs
   git clone https://github.com/bensanity21/br-dental-clinic.git brdentalclinic
   cd brdentalclinic
   ```

   Prefer copying your full folder if you want uncommitted local files too.

4. **Paste secrets BEFORE setup generates a new key:**

   ```
   Copy:  <your PC>\brdentalclinic\config\secrets.local.php
   To:    C:\xampp\htdocs\brdentalclinic\config\secrets.local.php
   ```

   Same key = old encrypted phones/notes still readable.

5. **Paste DB backup** into the project:

   ```
   ...\brdentalclinic\backups\backup_clinic_YYYY-MM-DD_HHMMSS.sql
   ```

6. Install PHP mailer deps:

   ```bat
   composer install
   ```

7. Import the **backup** (not a blank `clinic.sql` if you want your data):

   ```bat
   C:\xampp\mysql\bin\mysql.exe -u root -e "CREATE DATABASE IF NOT EXISTS clinic CHARACTER SET utf8mb4;"
   C:\xampp\mysql\bin\mysql.exe -u root clinic < backups\backup_clinic_YYYY-MM-DD_HHMMSS.sql
   ```

   If you used `setup.bat` first and it imported empty `clinic.sql`, re-import
   the backup **after** to overwrite with real data (setup.bat will ask before
   wiping an existing DB).

8. Run verification:

   ```bat
   C:\xampp\php\php.exe tools\verify-clone.php
   ```

   All **FAIL** lines must be gone. **WARN** for SMTP is OK until you copy full secrets (Mode B secrets already include SMTP).

9. Open:

   ```text
   http://localhost/brdentalclinic/login
   ```

   Sign in with the **same Super Admin password** as on your PC (passwords live
   in the DB dump).

---

## Mode A — Fresh install (no old patient data)

```bat
cd /d C:\xampp\htdocs
git clone https://github.com/bensanity21/br-dental-clinic.git brdentalclinic
cd brdentalclinic
setup.bat
C:\xampp\php\php.exe database\set-password.php admin@brdental.com --generate
C:\xampp\php\php.exe tools\verify-clone.php
```

Then open `http://localhost/brdentalclinic/login`.

**Note:** Mode A gets the same **code/features**, not your existing patients,
appointments, or encryption key from the old database.

---

## Feature checklist after migration

Verify these work on the groupmate’s laptop (login as Super Admin unless noted):

| # | Feature | Where |
|---|---------|--------|
| 1 | Public home / services / dentists pages | `index.html`, nav |
| 2 | Patient signup + email verify (needs SMTP) | `signup.html` |
| 3 | Super Admin login + MFA (if enabled) | `login.html` |
| 4 | Dashboard KPIs + today’s schedule | Admin → Dashboard |
| 5 | Appointments list / approve / cancel | Admin → Appointments |
| 6 | Patients directory + profile modal | Admin → Patients |
| 7 | Dental records add / complete / archive | Admin → Dental Record |
| 8 | Services CRUD | Admin → Services |
| 9 | Availability + **Add dentist** | Admin → Availability |
| 10 | Reports filter + CSV + PDF + print | Admin → Reports |
| 11 | Users & Roles (create **patient** only) | Admin → Users |
| 12 | Archive restore / hard delete | Admin → Archive |
| 13 | Activity log | Admin → Activity Log |
| 14 | Settings: clinic info, hours, IP allowlist, **MFA recovery regenerate** | Admin → Settings |
| 15 | Patient login, book, cancel, reschedule | Patient portal |
| 16 | Patient search bar (own appointments/services/dentists) | Patient navbar |
| 17 | Patient settings: language, password, notifications | Patient → Settings |
| 18 | Password reset email | Forgot password (SMTP) |
| 19 | Daily backup script | `php tools/backup.php` |
| 20 | `verify-clone.php` exit code 0 | CLI |

---

## What must never be missing

| Asset | Why |
|-------|-----|
| `config/secrets.local.php` | Encryption key + DB + SMTP — **not in git** |
| Full DB backup (or live DB) | Patients, appointments, password hashes |
| Matching encryption key | Without it, phones/addresses/notes are unreadable |
| `vendor/` or Composer | Password-reset email |
| Apache + MySQL running | Everything |

**Do not** run `setup.bat` “generate NEW key” if you are restoring old encrypted data.

---

## Quick commands (groupmate terminal)

```bat
cd /d C:\xampp\htdocs\brdentalclinic
C:\xampp\php\php.exe tools\verify-clone.php
C:\xampp\php\php.exe tools\backup.php --list
C:\xampp\php\php.exe tools\test-mail.php you@example.com
```

If `verify-clone.php` reports FAIL, fix those lines first, then re-run until
exit code is 0, then complete the feature checklist above.

---

## Troubleshooting

| Symptom | Fix |
|---------|-----|
| Site can’t be reached | Start Apache; try `http://127.0.0.1/brdentalclinic/` |
| Login fails | Confirm DB was imported; Super Admin hash present (`verify-clone.php`) |
| Encrypted data garbled / empty | Wrong key — copy **your** `secrets.local.php` |
| Email not sending | `composer install` + SMTP in secrets + `test-mail.php` |
| Dentist login refused | Expected — dentist directory entries do not sign in; patient, Secretary, and Super Admin are supported account roles |
| Tables missing | Import `clinic.sql` or your backup again |

---

## Clinical records, follow-ups, payments, and no-show migration

For an existing database, take a verified backup first. If it predates the
patient profile/privacy updates, import `database/migrate-patient-emergency-phone.sql`
and `database/migrate-privacy-consent.sql` first. Then import
`database/migrate-clinical-workflows.sql` **once** into the application database
using phpMyAdmin or the MySQL CLI. Use a database administrator for migrations;
the runtime `br_dental_app` account intentionally does not have `ALTER` privileges.
The clinical migration adds encrypted clinical-history fields and visit labels,
recurring-follow-up references, patient suspension metadata, and the payment,
no-show-strike, and private-image metadata tables. Do not rerun its `ALTER TABLE`
statements. Fresh installs receive these objects from `clinic.sql`.

### Secretary portal, transactions, and staff-scheduled checkups

For an existing database, back it up and run
`database/migrate-secretary-transactions.sql` **once**, after the patient profile,
privacy, and clinical workflow migrations above. It adds the `secretary` role,
the expanded payment method enum, transaction/add-on/payment tables, follow-up
email delivery tracking, and appointment idempotency/link columns. It also
creates invoices for already-completed appointments and carries already-paid
legacy booking payments into the invoice ledger once. Do not rerun its `ALTER TABLE` statements. Fresh installs receive the matching schema from `clinic.sql`.

Create the initial Secretary account from an elevated local PowerShell terminal
after the migration. The seed is CLI-only, hashes the initial password with
`password_hash()`, and safely skips an existing Secretary account. Set the
clinic-approved initial password only for this command; do not save it in a
project file or commit it:

```powershell
cd C:\xampp\htdocs\brdentalclinic
$env:SECRETARY_INITIAL_PASSWORD = '<clinic-approved initial password>'
C:\xampp\php\php.exe database\seed-secretary.php
Remove-Item Env:SECRETARY_INITIAL_PASSWORD
```

The Secretary signs in at `/login` and is sent to `/admin`; the portal exposes
Appointments, Clinical Records, Follow-ups, Activity Log, and Transactions.
Other administration pages remain Super Admin-only. Require a password change
after the first Secretary sign-in.

Transactions are manual clinic records in PHP; no card or e-wallet gateway is
integrated. The method selected during booking is only a preference. A payment
is recorded as received only when authorized staff enter and verify the amount.
Service prices are snapshotted when the appointment is booked; optional
service-specific add-ons and discounts are saved on the completed-visit invoice.
SMTP must be configured in the existing secrets/environment settings for
follow-up scheduling emails. The UI records `sent`, `failed`, or `not-configured`
based on the mailer result; a failed email does not undo the scheduled visit.

The web server's PHP upload settings must allow at least a 10 MB file and an
11 MB request (`upload_max_filesize` and `post_max_size`). Keep
`private-storage/clinical-images` writable by Apache but inaccessible over
HTTP; `.htaccess` denies direct requests and the API streams images only after
checking the record's patient ownership or super-admin role.

Cash, Card, E-Wallet, and Bank Transfer are manual payment selections. They do
not charge a gateway; the booking preference remains pending until staff record
the actual payment in Appointments or Transactions. Configure SMTP as before
for follow-up appointment emails.
