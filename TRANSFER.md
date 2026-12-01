# Transfer to another laptop (easy clone)

Move **BR Dental Clinic** to a new PC in a few commands.

---

## On the OLD PC (push latest code)

```powershell
cd C:\xampp\htdocs\brdentalclinic
git add .
git commit -m "Update before transfer"
git push origin main
```

Also copy this file to a USB / cloud drive (it is **not** on GitHub):

```
config\secrets.local.php
```

Optional: export the database if you need real patient data:

```powershell
C:\xampp\mysql\bin\mysqldump.exe -u root clinic > C:\Temp\clinic_full.sql
```

---

## On the NEW laptop

### 1. Install

- [Git](https://git-scm.com/download/win)
- [XAMPP](https://www.apachefriends.org) (Apache + MySQL + PHP)

### 2. Clone into XAMPP

Open **PowerShell**:

```powershell
cd C:\xampp\htdocs
git clone https://github.com/bensanity21/br-dental-clinic.git brdentalclinic
cd brdentalclinic
```

### 3. Copy secrets

Copy `secrets.local.php` from the old PC into:

```
C:\xampp\htdocs\brdentalclinic\config\secrets.local.php
```

### 4. Run setup script

```powershell
cd C:\xampp\htdocs\brdentalclinic
powershell -ExecutionPolicy Bypass -File .\setup-new-laptop.ps1
```

The script will:

1. Check Git / PHP / MySQL  
2. Pull the latest code  
3. Check or create `secrets.local.php`  
4. Import `clinic.sql` into database **`clinic`**  
5. Check admin password / Composer  
6. Print your site URL  

### 5. Start XAMPP

XAMPP Control Panel → **Start** Apache + MySQL.

### 6. Open the site

```
http://localhost/brdentalclinic/login.html
```

Hard refresh: **Ctrl + Shift + R**

---

## Fresh empty DB vs full data

| Goal | What to do |
|------|------------|
| Fresh demo / empty patients | Let the script import `clinic.sql` |
| Same data as old PC | Import your `mysqldump` into database `clinic` **instead**, and use the **same** `secrets.local.php` (same encryption key) |

Import full dump manually:

```powershell
C:\xampp\mysql\bin\mysql.exe -u root -e "CREATE DATABASE IF NOT EXISTS clinic CHARACTER SET utf8mb4 COLLATE utf8mb4_general_ci;"
C:\xampp\mysql\bin\mysql.exe -u root clinic C:\Temp\clinic_full.sql
```

---

## Daily updates (after first clone)

**Old PC (has changes):**
```powershell
cd C:\xampp\htdocs\brdentalclinic
git add .
git commit -m "Describe change"
git push origin main
```

**New laptop:**
```powershell
cd C:\xampp\htdocs\brdentalclinic
git pull origin main
```

---

## Troubleshooting

| Problem | Fix |
|---------|-----|
| `'git' is not recognized` | Install Git, close PowerShell, open again |
| Encryption key error | Copy `config\secrets.local.php` from old PC |
| Login fails / missing tables | Re-run `setup-new-laptop.ps1` or re-import SQL into **`clinic`** |
| Page not found | URL folder must match folder name (`brdentalclinic`) |
| Old UI after pull | **Ctrl + Shift + R** |
| Email / forgot-password fails | Set SMTP in `secrets.local.php` + `composer install` |

---

## What is never on GitHub

- `config/secrets.local.php` (keys, DB/SMTP secrets)
- `/backups/` database dumps
- Real patient SQL exports

Always copy those **separately** when transferring live data.
