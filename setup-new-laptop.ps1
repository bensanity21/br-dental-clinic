# setup-new-laptop.ps1
# One-script setup for a new laptop after cloning br-dental-clinic.
# Run in PowerShell from the project folder:
#   cd C:\xampp\htdocs\brdentalclinic
#   powershell -ExecutionPolicy Bypass -File .\setup-new-laptop.ps1

$ErrorActionPreference = 'Stop'
$ProjectRoot = $PSScriptRoot
if (-not $ProjectRoot) { $ProjectRoot = (Get-Location).Path }

function Write-Step($n, $msg) { Write-Host "`n[$n] $msg" -ForegroundColor Cyan }
function Write-Ok($msg)       { Write-Host "  OK  $msg" -ForegroundColor Green }
function Write-Warn($msg)     { Write-Host "  ..  $msg" -ForegroundColor Yellow }
function Write-Fail($msg)     { Write-Host "  FAIL $msg" -ForegroundColor Red }

Write-Host "============================================" -ForegroundColor White
Write-Host " BR Dental Clinic - New Laptop Setup" -ForegroundColor White
Write-Host " Project: $ProjectRoot" -ForegroundColor Gray
Write-Host "============================================" -ForegroundColor White

# ---------------------------------------------------------------- 1. Tools
Write-Step 1 "Checking required tools"

$git = Get-Command git -ErrorAction SilentlyContinue
if ($git) { Write-Ok "Git: $($git.Source)" } else { Write-Fail "Git not found. Install from https://git-scm.com/download/win"; exit 1 }

$php = Get-Command php -ErrorAction SilentlyContinue
if (-not $php -and (Test-Path "C:\xampp\php\php.exe")) {
    $phpPath = "C:\xampp\php\php.exe"
} elseif ($php) {
    $phpPath = $php.Source
} else {
    Write-Fail "PHP not found. Install XAMPP and add C:\xampp\php to PATH (or use full path below)."
    $phpPath = "C:\xampp\php\php.exe"
    if (-not (Test-Path $phpPath)) { exit 1 }
}
Write-Ok "PHP: $phpPath"

$mysql = "C:\xampp\mysql\bin\mysql.exe"
if (-not (Test-Path $mysql)) {
    $mysqlCmd = Get-Command mysql -ErrorAction SilentlyContinue
    if ($mysqlCmd) { $mysql = $mysqlCmd.Source }
    else { Write-Fail "MySQL client not found at C:\xampp\mysql\bin\mysql.exe"; exit 1 }
}
Write-Ok "MySQL: $mysql"

# ---------------------------------------------------------------- 2. Git
Write-Step 2 "Git repository"

Set-Location $ProjectRoot
$inRepo = git rev-parse --is-inside-work-tree 2>$null
if ($inRepo -ne 'true') {
    Write-Fail "Not a git repository. Clone first:"
    Write-Host "    cd C:\xampp\htdocs" -ForegroundColor Yellow
    Write-Host "    git clone https://github.com/bensanity21/br-dental-clinic.git brdentalclinic" -ForegroundColor Yellow
    exit 1
}
Write-Ok "Git repo found"

$branch = git branch --show-current
$remote = git remote get-url origin 2>$null
Write-Ok "Branch: $branch"
Write-Ok "Remote: $remote"

Write-Host "  Fetching latest from GitHub..." -ForegroundColor Gray
git fetch origin 2>$null
$status = git status -sb
if ($status -match 'ahead') {
    Write-Warn "Local is ahead of origin. You may want to push from this machine."
} elseif ($status -match 'behind') {
    Write-Warn "Local is behind origin. Pulling..."
    git pull --rebase origin $branch
    Write-Ok "Pulled latest code"
} else {
    Write-Ok "Up to date with origin/$branch"
}

# ---------------------------------------------------------------- 3. Secrets
Write-Step 3 "Secrets file (config\secrets.local.php)"

$secretsPath = Join-Path $ProjectRoot "config\secrets.local.php"
if (Test-Path $secretsPath) {
    Write-Ok "secrets.local.php exists"
} else {
    Write-Warn "Missing config\secrets.local.php"
    Write-Host ""
    Write-Host "  Option A (recommended if you have patient data):" -ForegroundColor Yellow
    Write-Host "    Copy it from the old PC:" -ForegroundColor Yellow
    Write-Host "    Old: C:\xampp\htdocs\draft for clinic\config\secrets.local.php" -ForegroundColor Gray
    Write-Host "    New: $secretsPath" -ForegroundColor Gray
    Write-Host ""
    Write-Host "  Option B (fresh install, new encryption key):" -ForegroundColor Yellow
    $answer = Read-Host "  Generate a NEW key now? (y/N)"
    if ($answer -match '^[Yy]') {
        $key = & $phpPath -r "echo bin2hex(random_bytes(32));"
        $dbPass = -join ((48..57)+(65..90)+(97..122) | Get-Random -Count 24 | ForEach-Object {[char]$_})
        $content = @"
<?php
// Local secrets - NEVER commit this file.
return [
    'current_key' => '$key',
    'db_user' => 'root',
    'db_password' => '',
    'smtp_user' => '',
    'smtp_pass' => '',
];
"@
        if (-not (Test-Path (Join-Path $ProjectRoot "config"))) { New-Item -ItemType Directory -Path (Join-Path $ProjectRoot "config") | Out-Null }
        Set-Content -Path $secretsPath -Value $content -Encoding UTF8
        Write-Ok "Created new secrets.local.php (new encryption key)"
        Write-Warn "If you import OLD encrypted patient data, you MUST use the OLD key instead."
    } else {
        Write-Fail "Copy secrets.local.php from the old machine, then re-run this script."
        exit 1
    }
}

# ---------------------------------------------------------------- 4. XAMPP / MySQL
Write-Step 4 "MySQL server"

$mysqlUp = $false
try {
    $ping = & $mysql -u root -e "SELECT 1;" 2>&1
    if ($LASTEXITCODE -eq 0) { $mysqlUp = $true }
} catch { $mysqlUp = $false }

if (-not $mysqlUp) {
    Write-Fail "Cannot connect to MySQL as root."
    Write-Host "  Open XAMPP Control Panel and Start MySQL (and Apache)." -ForegroundColor Yellow
    Write-Host "  Then re-run this script." -ForegroundColor Yellow
    exit 1
}
Write-Ok "MySQL is running"

# ---------------------------------------------------------------- 5. Database
Write-Step 5 "Database import (clinic)"

$existing = & $mysql -u root -N -e "SELECT COUNT(*) FROM information_schema.TABLES WHERE TABLE_SCHEMA='clinic';" 2>$null
$existing = [int]("$existing").Trim()

if ($existing -gt 0) {
    Write-Ok "Database 'clinic' already has $existing table(s)"
    $reimport = Read-Host "  Re-import clinic.sql? This REPLACES tables (type yes to confirm)"
    if ($reimport -eq 'yes') {
        & $mysql -u root -e "DROP DATABASE IF EXISTS clinic; CREATE DATABASE clinic CHARACTER SET utf8mb4 COLLATE utf8mb4_general_ci;"
        & $mysql -u root clinic (Get-Item (Join-Path $ProjectRoot "clinic.sql")).FullName
        if ($LASTEXITCODE -ne 0) { Write-Fail "Import failed"; exit 1 }
        Write-Ok "Re-imported clinic.sql"
    } else {
        Write-Ok "Kept existing data"
    }
} else {
    Write-Host "  Importing clinic.sql into database 'clinic'..." -ForegroundColor Gray
    & $mysql -u root -e "CREATE DATABASE IF NOT EXISTS clinic CHARACTER SET utf8mb4 COLLATE utf8mb4_general_ci;"
    & $mysql -u root clinic (Get-Item (Join-Path $ProjectRoot "clinic.sql")).FullName
    if ($LASTEXITCODE -ne 0) { Write-Fail "Import failed"; exit 1 }
    $count = & $mysql -u root -N -e "SELECT COUNT(*) FROM information_schema.TABLES WHERE TABLE_SCHEMA='clinic';"
    Write-Ok "Imported clinic.sql ($count tables in 'clinic')"
}

# ---------------------------------------------------------------- 6. Admin password
Write-Step 6 "Admin password"

$hash = & $mysql -u root -N -e "SELECT password_hash FROM clinic.users WHERE role='super-admin' LIMIT 1;" 2>$null
$hash = "$hash".Trim()
$usable = $hash.StartsWith('$2y$') -or $hash.StartsWith('$argon')

if ($usable) {
    Write-Ok "Super-admin already has a password hash (skip set-password)"
} else {
    Write-Warn "Super-admin has no usable password yet."
    Write-Host "  Run interactively:" -ForegroundColor Yellow
    Write-Host "    cd `"$ProjectRoot`"" -ForegroundColor Gray
    Write-Host "    & `"$phpPath`" database\set-password.php" -ForegroundColor Gray
    Write-Host "  Or open setup.html once in the browser." -ForegroundColor Gray
}

# ---------------------------------------------------------------- 7. Composer
Write-Step 7 "PHP dependencies (vendor/)"

$autoload = Join-Path $ProjectRoot "vendor\autoload.php"
if (Test-Path $autoload) {
    Write-Ok "vendor\autoload.php present"
} else {
    $composer = Get-Command composer -ErrorAction SilentlyContinue
    if ($composer) {
        Write-Host "  Running composer install..." -ForegroundColor Gray
        Push-Location $ProjectRoot
        & composer install --no-interaction
        Pop-Location
        if (Test-Path $autoload) { Write-Ok "composer install done" }
        else { Write-Fail "composer install failed - install Composer 2 and retry" }
    } else {
        Write-Warn "Composer not found. Needed for password-reset email (PHPMailer)."
        Write-Host "  Install from https://getcomposer.org/ then run: composer install" -ForegroundColor Yellow
    }
}

# ---------------------------------------------------------------- 8. Summary
Write-Step 8 "Summary"

$siteUrl = "http://localhost/$(Split-Path $ProjectRoot -Leaf)/login.html"
Write-Host ""
Write-Host "  Project folder : $ProjectRoot" -ForegroundColor White
Write-Host "  Site URL       : $siteUrl" -ForegroundColor Green
Write-Host "  Database       : clinic (MySQL root)" -ForegroundColor White
Write-Host ""
Write-Host "  Next:" -ForegroundColor Cyan
Write-Host "    1. Start Apache + MySQL in XAMPP (if not running)" -ForegroundColor Gray
Write-Host "    2. Open the Site URL above" -ForegroundColor Gray
Write-Host "    3. Hard-refresh with Ctrl+Shift+R" -ForegroundColor Gray
if (-not $usable) {
    Write-Host "    4. Set admin password (step 6 command)" -ForegroundColor Gray
}
Write-Host ""
Write-Host "  Done." -ForegroundColor Green
