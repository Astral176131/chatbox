# Official All-in-One Local PostgreSQL 18.3 Reset + Chatbox DB Provisioning (Windows 11)
# Fixes two Windows-specific PostgreSQL issues:
#   1. Writes pg_hba.conf in ASCII (no UTF-8 BOM, which Postgres rejects on line 1!).
#   2. Restarts postgresql-x64-18 Windows service cleanly instead of pg_ctl reload.
# Also provisions chatbox_admin, chatbox_owner, chatbox_app, and .env in the same pass!

$ErrorActionPreference = 'Stop'

$isAdmin = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole(
  [Security.Principal.WindowsBuiltInRole]::Administrator
)
if (-not $isAdmin) {
  Write-Host "Requesting Windows Administrator (UAC) permission..." -ForegroundColor Yellow
  Start-Process powershell.exe -Verb RunAs -ArgumentList "-NoProfile -ExecutionPolicy Bypass -File `"$PSCommandPath`"" -Wait
  exit
}

$pgDir   = 'C:\Program Files\PostgreSQL\18'
$psql    = Join-Path $pgDir 'bin\psql.exe'
$dataDir = Join-Path $pgDir 'data'
$hba     = Join-Path $dataDir 'pg_hba.conf'
$hbaBak  = Join-Path $dataDir 'pg_hba.conf.chatbox_bak'
$svcName = 'postgresql-x64-18'
$pgPort  = 5434
$asciiNoBom = New-Object System.Text.UTF8Encoding($false)

function New-RandomHex([int]$bytes = 20) {
  $rng = [System.Security.Cryptography.RandomNumberGenerator]::Create()
  $buf = New-Object byte[] $bytes
  $rng.GetBytes($buf)
  return ($buf | ForEach-Object { $_.ToString('x2') }) -join ''
}

try {
  Write-Host "=== Reset PostgreSQL 18 Password & Provision Chatbox DB ===" -ForegroundColor Cyan
  $sec1 = Read-Host "Enter a NEW password for PostgreSQL user 'postgres' (letters/numbers recommended)" -AsSecureString
  $sec2 = Read-Host "Confirm NEW password" -AsSecureString

  $b1 = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($sec1)
  $b2 = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($sec2)
  $newSuperPwd = [Runtime.InteropServices.Marshal]::PtrToStringAuto($b1)
  $newSuperPwd2 = [Runtime.InteropServices.Marshal]::PtrToStringAuto($b2)
  [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($b1)
  [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($b2)

  if ([string]::IsNullOrWhiteSpace($newSuperPwd)) { throw "Password cannot be empty." }
  if ($newSuperPwd -cne $newSuperPwd2) { throw "Passwords did not match." }

  $ownerPwd = New-RandomHex 20
  $appPwd   = New-RandomHex 20

  # Back up exact bytes of original pg_hba.conf
  Copy-Item -Path $hba -Destination $hbaBak -Force
  $origText = [System.IO.File]::ReadAllText($hbaBak, $asciiNoBom)

  try {
    Write-Host "`n[1/4] Temporarily enabling local 127.0.0.1 reset rule (UTF-8 without BOM) & restarting $svcName..." -ForegroundColor Yellow
    $tempRules = "host all postgres 127.0.0.1/32 trust`r`nhost all postgres ::1/128 trust`r`n"
    [System.IO.File]::WriteAllText($hba, ($tempRules + $origText), $asciiNoBom)
    Restart-Service -Name $svcName -Force
    Start-Sleep -Seconds 2

    Write-Host "[2/4] Setting new 'postgres' password & creating chatbox_owner / chatbox_app / chatbox_admin..." -ForegroundColor Yellow
    $escapedSuper = $newSuperPwd.Replace("'", "''")
    $initSql = @"
ALTER USER postgres WITH PASSWORD '$escapedSuper';

DO `$`$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'chatbox_owner') THEN
    CREATE ROLE chatbox_owner LOGIN PASSWORD '$ownerPwd';
  ELSE
    ALTER ROLE chatbox_owner WITH LOGIN PASSWORD '$ownerPwd';
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'chatbox_app') THEN
    CREATE ROLE chatbox_app LOGIN PASSWORD '$appPwd';
  ELSE
    ALTER ROLE chatbox_app WITH LOGIN PASSWORD '$appPwd';
  END IF;
END
`$`$;

SELECT 'CREATE DATABASE chatbox_admin OWNER chatbox_owner ENCODING ''UTF8'''
WHERE NOT EXISTS (SELECT FROM pg_database WHERE datname = 'chatbox_admin')\gexec

GRANT ALL PRIVILEGES ON DATABASE chatbox_admin TO chatbox_owner;
GRANT CONNECT ON DATABASE chatbox_admin TO chatbox_app;
"@
    $tmpSql = Join-Path $env:TEMP "chatbox_reset_$([guid]::NewGuid().ToString('N')).sql"
    [System.IO.File]::WriteAllText($tmpSql, $initSql, $asciiNoBom)
    try {
      & $psql -h 127.0.0.1 -p $pgPort -U postgres -d postgres -w -v ON_ERROR_STOP=1 -f $tmpSql
      if ($LASTEXITCODE -ne 0) { throw "psql init failed (code $LASTEXITCODE)" }

      & $psql -h 127.0.0.1 -p $pgPort -U postgres -d chatbox_admin -w -v ON_ERROR_STOP=1 -c "CREATE EXTENSION IF NOT EXISTS pgcrypto; CREATE EXTENSION IF NOT EXISTS pg_trgm; GRANT ALL ON SCHEMA public TO chatbox_owner;"
      if ($LASTEXITCODE -ne 0) { throw "psql extensions failed (code $LASTEXITCODE)" }
    } finally {
      if (Test-Path $tmpSql) { Remove-Item $tmpSql -Force }
    }
  } finally {
    Write-Host "[3/4] Restoring original scram-sha-256 pg_hba.conf & restarting $svcName..." -ForegroundColor Yellow
    Copy-Item -Path $hbaBak -Destination $hba -Force
    Remove-Item -Path $hbaBak -Force -ErrorAction SilentlyContinue
    Restart-Service -Name $svcName -Force
    Start-Sleep -Seconds 2
  }

  Write-Host "[4/4] Verifying scram-sha-256 password login for chatbox_owner and writing .env..." -ForegroundColor Yellow
  $env:PGPASSWORD = $ownerPwd
  & $psql -h 127.0.0.1 -p $pgPort -U chatbox_owner -d chatbox_admin -w -c "SELECT current_user, current_database();"
  $env:PGPASSWORD = ''
  if ($LASTEXITCODE -ne 0) { throw "Verification login as chatbox_owner failed!" }

  # Ensure PII keys exist in C:\chatbox-data\secrets
  $secretsDir = 'C:\chatbox-data\secrets'
  New-Item -ItemType Directory -Force -Path $secretsDir | Out-Null
  $keyFile = Join-Path $secretsDir 'pii_keys.json'
  if (-not (Test-Path $keyFile)) {
    $keysJson = @{
      aes256Hex     = (New-RandomHex 32)
      hmacSha256Hex = (New-RandomHex 32)
      createdAt     = (Get-Date).ToString('o')
    } | ConvertTo-Json
    [System.IO.File]::WriteAllText($keyFile, $keysJson, $asciiNoBom)
  }

  $projectRoot = Split-Path -Parent $PSScriptRoot
  $envPath = Join-Path $projectRoot '.env'
  $envContent = @"
PGHOST=127.0.0.1
PGPORT=$pgPort
PGDATABASE=chatbox_admin
PGUSER=chatbox_app
PGPASSWORD=$appPwd
PG_MIGRATE_USER=chatbox_owner
PG_MIGRATE_PASSWORD=$ownerPwd
CHATBOX_DATA_DIR=C:\chatbox-data
BACKEND_PORT=3100
BACKEND_HOST=127.0.0.1
FRONTEND_PORT=5173
SESSION_IDLE_MINUTES=30
SESSION_MAX_HOURS=12
EMBEDDING_MODEL_ID=Xenova/multilingual-e5-small
DEMO_AS_OF_DATE=2026-12-15
DEFAULT_TIMEZONE=Asia/Kolkata
"@
  [System.IO.File]::WriteAllText($envPath, $envContent, $asciiNoBom)

  Write-Host "`nSUCCESS! PostgreSQL 'postgres' password reset, scram-sha-256 restored, chatbox_admin provisioned, and .env written!" -ForegroundColor Green
} catch {
  Write-Host "`nERROR: $($_.Exception.Message)" -ForegroundColor Red
}

Write-Host "`nPress Enter to close this window."
Read-Host | Out-Null
