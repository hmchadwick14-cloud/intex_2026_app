param([switch]$InspectOnly)

$ErrorActionPreference = 'Stop'
$projectDirectory = Split-Path -Parent $PSScriptRoot
$previousPassword = $env:PGPASSWORD
$passwordPointer = [IntPtr]::Zero
$securePassword = $null

Push-Location -LiteralPath $projectDirectory
try {
    # Read-Host does not echo the password or place it in shell history.
    # Only this process and its child Node process receive the environment value.
    $securePassword = Read-Host 'PostgreSQL password for postgres on localhost:5432/srca' -AsSecureString
    $passwordPointer = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($securePassword)
    $env:PGPASSWORD = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($passwordPointer)
    [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($passwordPointer)
    $passwordPointer = [IntPtr]::Zero

    & node --env-file-if-exists=.env scripts/inspect-database.js
    $inspectionCode = $LASTEXITCODE
    if ($inspectionCode -ne 0) {
        Write-Host 'The app was not restarted. Review the inspection result; no migration was applied.'
    } elseif (-not $InspectOnly) {
        Write-Host 'Starting Field App. Keep this terminal open; Ctrl+C stops the server.'
        & node --env-file-if-exists=.env server/index.js
    }
} finally {
    if ($passwordPointer -ne [IntPtr]::Zero) {
        [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($passwordPointer)
    }
    if ($securePassword) { $securePassword.Dispose() }
    if ($null -eq $previousPassword) {
        Remove-Item Env:PGPASSWORD -ErrorAction SilentlyContinue
    } else {
        $env:PGPASSWORD = $previousPassword
    }
    Pop-Location
}
