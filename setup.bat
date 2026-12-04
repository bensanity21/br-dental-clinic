@echo off
REM ============================================================
REM  BR Dental Clinic - one-command local setup
REM
REM  Usage (from the project folder after git clone):
REM    setup.bat
REM
REM  What it does:
REM    1. Checks Git / PHP / MySQL
REM    2. Creates config\secrets.local.php if missing (new encryption key)
REM    3. Imports clinic.sql (asks before replacing an existing DB)
REM    4. Installs Composer deps (vendor/) when possible
REM    5. Prints the site URL and next steps
REM ============================================================
setlocal
cd /d "%~dp0"

echo ============================================
echo  BR Dental Clinic - Local Setup
echo  Folder: %CD%
echo ============================================
echo.

where powershell >nul 2>&1
if errorlevel 1 (
  echo FAIL PowerShell not found. Install Windows PowerShell or use setup-new-laptop.ps1 manually.
  exit /b 1
)

powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0setup-new-laptop.ps1"
set ERR=%ERRORLEVEL%
echo.
if not "%ERR%"=="0" (
  echo Setup finished with errors (exit %ERR%). See messages above.
  exit /b %ERR%
)
echo Setup finished. Start Apache + MySQL in XAMPP, then open the URL above.
exit /b 0
