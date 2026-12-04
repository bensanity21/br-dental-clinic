# Transfer to another laptop (easy clone)

Move **BR Dental Clinic** to a new PC so code, secrets, and (optionally) data match.

**Roles:** `patient` + `super-admin` only. Clinic dentists are directory records (no login).

---

## On the OLD PC (push latest code)

```powershell
cd C:\xampp\htdocs\brdentalclinic
git add -A
git commit -m "Update before transfer"
git push origin main
```

Also copy (never on GitHub) via USB / secure drive:

```
config\secrets.local.php
```

Optional — full patient data:

```powershell
C:\xampp\php\php.exe tools\backup.php --no-prune
# then copy the newest backups\backup_clinic_*.sql
```

---

## On the NEW laptop

### 1. Install Git + XAMPP (Apache, MySQL, PHP)

### 2. Clone

```powershell
cd C:\xampp\htdocs
git clone https://github.com/bensanity21/br-dental-clinic.git brdentalclinic
cd brdentalclinic
```

### 3. Copy secrets

`config\secrets.local.php` from the old PC (same encryption key for old PHI).

### 4. Fresh demo OR restore data

```powershell
setup.bat
```

Or import a backup after starting MySQL:

```powershell
cmd /c "C:\xampp\mysql\bin\mysql.exe -u root clinic < backups\backup_clinic_YYYY-MM-DD_HHMMSS.sql"
```

Strip MariaDB sandbox first line (`/*M!999999\- ... */`) if import errors with `Unknown command \-`.

### 5. Start Apache + MySQL

### 6. Verify

```powershell
C:\xampp\php\php.exe tools\verify-clone.php
```

Open `http://localhost/brdentalclinic/login.html` and hard-refresh.

Set admin password if needed:

```powershell
C:\xampp\php\php.exe database\set-password.php admin@brdental.com --generate
```

---

## Daily updates

- Old PC: `git add -A` → `commit` → `push`
- New PC: `git pull` then **Ctrl+Shift+R**

---

## Troubleshooting

| Problem | Fix |
|---------|-----|
| git not found | Install Git, reopen PowerShell |
| Unreadable PHI | Copy secrets.local.php |
| Database connection failed | `tools/create-db-user.php` on new machine |
| Missing tables | setup.bat or re-import backup |
| `Unknown command \-` | Strip sandbox line from SQL dump |
| Old UI | Ctrl+Shift+R |
| Email fails | SMTP in secrets + composer install |

---

## Never on GitHub

- `config/secrets.local.php`
- `/backups/`
- Real patient SQL exports
