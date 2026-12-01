# BR Dental Clinic

Architecture overview: [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).

The BR Dental Clinic website and patient/staff portal. The frontend is served
by Apache; PHP API endpoints use MySQL/MariaDB through PDO.

## Requirements

- Git
- XAMPP with PHP 8.3+ and MySQL/MariaDB 10.4+
- PHP extensions: `pdo_mysql`, `openssl`, and `mbstring`
- Composer 2 (to install PHPMailer)
- A current web browser

## Clone on Windows with XAMPP

Open Command Prompt and replace `PASTE_REPOSITORY_CLONE_URL` with the HTTPS or
SSH clone URL for this repository:

```bat
cd /d C:\xampp\htdocs
git clone PASTE_REPOSITORY_CLONE_URL br-dental-clinic-main
cd /d C:\xampp\htdocs\br-dental-clinic-main
```

Install the PHP dependencies from the project directory:

```bat
composer install
```

If Composer is not installed or is not on `PATH`, install Composer for Windows
and make sure it uses the PHP executable included with XAMPP.

## Set up the local database

1. Open the XAMPP Control Panel and start **Apache** and **MySQL**.
2. In Command Prompt, import the schema:

   ```bat
   cd /d C:\xampp\htdocs\br-dental-clinic-main
   C:\xampp\mysql\bin\mysql.exe -u root < clinic.sql
   ```

   `clinic.sql` creates the `clinic` database. **It drops and recreates the
   application's tables**, so only import it for a fresh installation or after
   backing up any existing data.

3. Generate an encryption key:

   ```bat
   C:\xampp\php\php.exe -r "echo bin2hex(random_bytes(32)), PHP_EOL;"
   ```

   Create `config\secrets.local.php` with the generated 64-character hex value:

   ```php
   <?php
   return [
       'current_key' => 'PASTE_THE_GENERATED_KEY_HERE',
   ];
   ```

   Keep this file private and do not commit it. The key is required to read
   encrypted patient information; back it up separately and securely.

4. From the project directory, create and verify the application's
   least-privilege MySQL account:

   ```bat
   C:\xampp\php\php.exe tools\create-db-user.php
   ```

   By default, the tool uses the XAMPP MySQL `root` account with no password.
   It generates an application database password and writes the connection
   settings into the gitignored `config\secrets.local.php`. If your MySQL
   administrator account is different, see `tools\create-db-user.php` for its
   supported options. Re-running this tool changes the application database
   password.

5. Confirm the tables exist:

   ```bat
   C:\xampp\mysql\bin\mysql.exe -u root -e "USE clinic; SHOW TABLES;"
   ```

## Set initial staff passwords

Seeded staff accounts do not have usable passwords until you set them. From the
project directory, generate a password for the account you need:

```bat
C:\xampp\php\php.exe database\set-password.php admin@brdental.com --generate
C:\xampp\php\php.exe database\set-password.php elena@brdental.com --generate
C:\xampp\php\php.exe database\set-password.php smith@brdental.com --generate
```

Each generated password is printed once. Save it securely. The accounts are the
Super Admin (`admin@brdental.com`) and two dentists (`elena@brdental.com` and
`smith@brdental.com`).

## Run the website

Open:

```text
http://localhost/br-dental-clinic-main/
```

The public site is `index.html`; sign-in is `login.html`. Clinic settings are
served from the PHP API and read from the `clinic` database.

If Apache uses a different port, include it in the URL, for example
`http://localhost:8080/br-dental-clinic-main/`.

## Optional email setup

Password-reset email delivery requires SMTP settings in
`config\secrets.local.php` and the installed Composer dependencies. Do not put
mail credentials in tracked files. See [docs/SETUP.md](docs/SETUP.md) for SMTP
configuration, backups, testing, and troubleshooting.

## Important

- Never commit `config\secrets.local.php`, database passwords, SMTP credentials,
  or encryption keys.
- Back up the database and encryption key separately. Encrypted patient data
  cannot be recovered without its key.
- Do not import `clinic.sql` over a database containing records you need; it
  recreates the application's tables.

For the full local setup and maintenance instructions, see
[docs/SETUP.md](docs/SETUP.md). For deployment to a hosted server, see
[docs/DEPLOYMENT.md](docs/DEPLOYMENT.md).
