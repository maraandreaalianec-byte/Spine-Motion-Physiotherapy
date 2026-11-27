# Start in Windows PowerShell. Use -InitializeOwner ONLY for a database with no owner.
param([switch]$InitializeOwner)
$ErrorActionPreference = 'Stop'
Set-Location $PSScriptRoot

function Read-Secret([string]$Prompt) {
    $secret = Read-Host $Prompt -AsSecureString
    $ptr = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($secret)
    try { return [Runtime.InteropServices.Marshal]::PtrToStringBSTR($ptr) }
    finally {
        [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($ptr)
        $secret.Dispose()
    }
}

foreach ($tool in @('java', 'mvn')) {
    if (-not (Get-Command $tool -ErrorAction SilentlyContinue)) {
        throw "$tool is not on PATH. Install JDK 17 or 21 and Maven, then reopen VS Code."
    }
}
$listener = Get-NetTCPConnection -LocalPort 8080 -State Listen -ErrorAction SilentlyContinue
if ($listener) { throw "Port 8080 is occupied by PID $($listener.OwningProcess -join ', '). Stop the old backend first." }

# Fixed connection details for the provided Supabase project. No H2 fallback.
$env:DB_HOST = 'aws-1-ap-northeast-2.pooler.supabase.com'
$env:DB_PORT = '5432'
$env:DB_NAME = 'postgres'
$env:DB_USER = 'postgres.badzpymcgqurvjrqlofu'
$env:DB_SSLMODE = 'require'
# Remove legacy connection overrides in this PowerShell process.
foreach ($variable in @('SPRING_DATASOURCE_URL', 'SPRING_DATASOURCE_USERNAME', 'SPRING_DATASOURCE_PASSWORD', 'SPRING_DATASOURCE_DRIVER_CLASS_NAME', 'DB_INIT_SQL', 'SPRING_SQL_INIT_MODE', 'CLINIC_ADMIN_PASSWORD')) {
    Remove-Item "Env:$variable" -ErrorAction SilentlyContinue
}
try {
    $env:DB_PASSWORD = Read-Secret 'Supabase database password (not API key)'
    if ([string]::IsNullOrWhiteSpace($env:DB_PASSWORD)) { throw 'Database password is required.' }
    if ($InitializeOwner) {
        $env:CLINIC_ADMIN_PASSWORD = Read-Secret 'Initial owner password (12 characters minimum, 72 UTF-8 bytes maximum)'
        if ($env:CLINIC_ADMIN_PASSWORD.Length -lt 12 -or [Text.Encoding]::UTF8.GetByteCount($env:CLINIC_ADMIN_PASSWORD) -gt 72) { throw 'Invalid initial owner password length.' }
    }
    Write-Host 'Compiling and running Maven tests...'
    & mvn clean verify
    if ($LASTEXITCODE -ne 0) { throw "Maven build failed (exit $LASTEXITCODE). Review the first error above." }
    Write-Host 'Starting Java on port 8080. Keep this terminal open.'
    & mvn spring-boot:run
    if ($LASTEXITCODE -ne 0) { throw "Backend startup failed (exit $LASTEXITCODE). Review the first Caused by exception above." }
} finally {
    foreach ($variable in @('DB_PASSWORD', 'CLINIC_ADMIN_PASSWORD')) {
        Remove-Item "Env:$variable" -ErrorAction SilentlyContinue
    }
}
