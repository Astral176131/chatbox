# Local PostgreSQL 18.3 Database & Least-Privilege Roles Provisioning (G2-1)
# Run this script yourself so your `postgres` superuser password is typed interactively
# and NEVER passed to the AI assistant or logged in conversation history.

$ErrorActionPreference = 'Stop'
$pgBin = 'C:\Program Files\PostgreSQL\18\bin'
$psql = Join-Path $pgBin 'psql.exe'
$pgPort = 5434

if (-not (Test-Path $psql)) {
  Write-Error "psql.exe not found at $psql"
}

Write-Host "=== Chatbox Stage 1 PostgreSQL Setup (Port $pgPort) ===" -ForegroundColor Cyan
Write-Host "Generating random local passwords for 'chatbox_owner' (migrations/imports) and 'chatbox_app' (least-privilege runtime)..."

Add-Type -AssemblyName System.Web
function New-RandomHex([int]$bytes = 24) {
  $rng = [System.Security.Cryptography.RandomNumberGenerator]::Create()
  $buf = New-Object byte[] $bytes
  $rng.GetBytes($buf)
  return ($buf | ForEach-Object { $_.ToString('x2') }) -join ''
}

$ownerPwd = New-RandomHex 20
$appPwd   = New-RandomHex 20

$sql = @"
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

$tmpSql = Join-Path $env:TEMP "chatbox_pg_init_$([guid]::NewGuid().ToString('N')).sql"
Set-Content -Path $tmpSql -Value $sql -Encoding UTF8

try {
  Write-Host "`nPlease enter your local PostgreSQL 'postgres' superuser password when prompted by psql:" -ForegroundColor Yellow
  & $psql -h 127.0.0.1 -p $pgPort -U postgres -d postgres -v ON_ERROR_STOP=1 -f $tmpSql
  if ($LASTEXITCODE -ne 0) {
    throw "psql exited with code $LASTEXITCODE"
  }

  Write-Host "`nGranting schema & extension rights inside chatbox_admin (enter 'postgres' password once more if prompted):" -ForegroundColor Yellow
  & $psql -h 127.0.0.1 -p $pgPort -U postgres -d chatbox_admin -v ON_ERROR_STOP=1 -c "CREATE EXTENSION IF NOT EXISTS pgcrypto; CREATE EXTENSION IF NOT EXISTS pg_trgm; GRANT ALL ON SCHEMA public TO chatbox_owner;"
  if ($LASTEXITCODE -ne 0) {
    throw "psql schema setup exited with code $LASTEXITCODE"
  }
} finally {
  if (Test-Path $tmpSql) { Remove-Item $tmpSql -Force }
}

# Write local .env (gitignored) and ensure AES-256-GCM key exists in C:\chatbox-data\secrets
$secretsDir = 'C:\chatbox-data\secrets'
New-Item -ItemType Directory -Force -Path $secretsDir | Out-Null
$keyFile = Join-Path $secretsDir 'pii_keys.json'
if (-not (Test-Path $keyFile)) {
  $aesKey  = New-RandomHex 32
  $hmacKey = New-RandomHex 32
  $keysJson = @{
    aes256Hex  = $aesKey
    hmacSha256Hex = $hmacKey
    createdAt  = (Get-Date).ToString('o')
  } | ConvertTo-Json
  Set-Content -Path $keyFile -Value $keysJson -Encoding UTF8
  Write-Host "Created PII encryption keys in $keyFile (back this file up!)" -ForegroundColor Green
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

Set-Content -Path $envPath -Value $envContent -Encoding UTF8
Write-Host "`nDatabase 'chatbox_admin', roles ('chatbox_owner', 'chatbox_app'), and local .env configured!" -ForegroundColor Green
