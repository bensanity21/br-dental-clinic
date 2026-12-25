# BR Dental Clinic

Architecture: [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) · Full setup: [docs/SETUP.md](docs/SETUP.md) · **Migrate to another PC: [docs/MIGRATION.md](docs/MIGRATION.md)** · Deploy: [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md)

PHP + MySQL patient/admin portal served by Apache (XAMPP).

**Login roles:** `patient`, `secretary`, and `super-admin`. Clinic dentists are directory records (booking/availability), not sign-in accounts. Secretary access is limited to operational modules.

After clone or migrate, prove feature parity:

```bat
C:\xampp\php\php.exe tools\verify-clone.php
```

---

## Quick clone (fresh machine)

### Requirements

| Tool | Notes |
|------|--------|
| Git | clone the repo |
| XAMPP | Apache + MySQL + PHP 8.3 (`pdo_mysql`, `openssl`, `mbstring`) |
| Composer 2 | optional for email (PHPMailer); install when possible |

### 1. Clone into XAMPP

```bat
cd /d C:\xampp\htdocs
git clone https://github.com/bensanity21/br-dental-clinic.git brdentalclinic
cd brdentalclinic
```

### 2. One-command setup

```bat
setup.bat
```

Or in PowerShell:

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File .\setup-new-laptop.ps1
```

This will:

1. Check Git, PHP, MySQL  
2. Create `config\secrets.local.php` if missing (**new** encryption key)  
3. Import `clinic.sql` into database `clinic` (asks before wiping an existing DB)  
4. Run `composer install` when Composer is available  
5. Print your local site URL  

**If you are restoring old patient data:** copy `config\secrets.local.php` from the old machine **before** setup (the encryption key must match the data). Do not generate a new key for old ciphertext.

### 3. Start servers

XAMPP Control Panel → **Start Apache** and **Start MySQL**.

### 4. Set the Super Admin password

Seeded accounts have no usable password until you set one:

```bat
C:\xampp\php\php.exe database\set-password.php admin@brdental.com --generate
```

Save the printed password once. (Or open `setup.html` only from localhost.)

### 5. Open the site

```text
http://localhost/brdentalclinic/login
```

Use your folder name in the URL if you cloned under a different folder.

---

## What lives where

| Path | Purpose |
|------|---------|
| `*.html` | Existing page templates; public routes use extension-free URLs, while patient/admin portal templates are served through authenticated PHP guards |
| `api/` | PHP JSON endpoints |
| `includes/` | Shared PHP (auth, DB, crypto, mail) |
| `scripts/` | Frontend JS (no build step) |
| `css/` | Stylesheets |
| `clinic.sql` | Fresh schema + seed (no passwords) |
| `config/secrets.local.php` | **Local only** — encryption key, DB, SMTP (gitignored) |
| `database/` | Migrations + `set-password.php` |
| `tools/` | CLI maintenance (backup, keys, MFA recovery) |
| `setup.bat` / `setup-new-laptop.ps1` | Clone bootstrap |
| `docs/` | Setup, deployment, security checklists |

---

## Security (never skip)

- Never commit `config/secrets.local.php`, SMTP passwords, or the encryption key.
- Back up the DB **and** the encryption key separately — encrypted PHI is unreadable without the key.
- Do not import `clinic.sql` over a database you need to keep (it recreates tables).
- After cloning on a public repo, run:  
  `php tools/check-exposed.php`  
  and rotate any account that still accepts a password from Git history.

---

## Publishing online (shared PHP hosting)

The site needs **PHP 8.1+ and MySQL/MariaDB** (for example InfinityFree or Hostinger).
Static hosts such as Netlify or Vercel cannot run it. Full server details are in
[docs/DEPLOYMENT.md](docs/DEPLOYMENT.md); this is the short version for a hosting panel.

1. **Create a MySQL database** in the hosting panel and note its host, name, user and password.
2. **Import `clinic-hosting.sql`**: in the host's phpMyAdmin, click the new empty database, then
   Import. (`clinic.sql` is for XAMPP; it creates its own database, which shared hosts refuse.)
   Never upload anything from `backups/` or a dump of a local database (they contain patient data).
3. **Upload the files** to the web folder (`htdocs` or `public_html`) by File Manager or FTP.
   Leave out `backups/`, `tests/`, `.git/`, `docs/`, `private-storage/`, both `.sql` files and your
   local `config/secrets.local.php`. Do upload `.htaccess` and `vendor/` (email needs it).
4. **Create `config/secrets.local.php` for the host**: copy `config/secrets.hosting.example.php`
   to a folder outside this project, name the copy `secrets.local.php`, fill it in, and upload it to
   `config/` on the host. Keep a copy of the new encryption key somewhere safe: without it,
   encrypted patient fields can never be read again.
5. **Production mode** is already on in that template (`app_env`). Images go in
   `private-storage/` with web access blocked. After uploading, open `/private-storage/`,
   `/config/secrets.local.php` and `/composer.json` on the live site: all must be refused.
6. **Set your web address** before uploading: `php tools/set-domain.php https://your-domain.com`
   fills it into `sitemap.xml`, `robots.txt` and the share-image tags.
7. **Turn on HTTPS** (free SSL) in the panel. `.htaccess` then sends every `http://` visit to `https://`.
8. **Set the admin password** with `php database/set-password.php admin@brdental.com --generate` if the host gives you a
   terminal. Without a terminal, make a hash on your own computer with
   `php -r "echo password_hash('NEW-PASSWORD', PASSWORD_BCRYPT);"` and paste it into the admin
   row's `password_hash` column in phpMyAdmin. Use a new, strong password.
9. **Test**: sign up, verify the email, book, sign in as staff, and open `/terms` and `/privacy`.

---

## Optional email

Password-reset mail needs SMTP settings in `config/secrets.local.php` and `composer install`. See [docs/SETUP.md](docs/SETUP.md).

---

## Tests

```bat
C:\xampp\php\php.exe tests\run.php
```

Requires MySQL running and a test database configured in the test bootstrap.

---

## Docs map

| Doc | When |
|-----|------|
| [docs/SETUP.md](docs/SETUP.md) | Step-by-step local install, backups, SMTP |
| [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md) | Hosted production |
| [docs/PRODUCTION-SECURITY-CHECKLIST.md](docs/PRODUCTION-SECURITY-CHECKLIST.md) | Pre-launch security |
| [docs/REMAINING-WORK.md](docs/REMAINING-WORK.md) | Open operational tasks |
