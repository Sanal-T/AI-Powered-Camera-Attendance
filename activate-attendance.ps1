#Requires -RunAsAdministrator
$ErrorActionPreference = 'Stop'
Set-Location -LiteralPath $PSScriptRoot
$log = Join-Path $PSScriptRoot 'backups\attendance-cutover.log'
function Write-CutoverLog([string]$Message) {
    Add-Content -LiteralPath $log -Value "$(Get-Date -Format o) $Message"
}
function Get-AttendanceListener([int]$Port, [string]$Executable, [string]$Script, [string]$Supervisor) {
    $listeners = @(Get-NetTCPConnection -State Listen -LocalPort $Port)
    if ($listeners.Count -ne 1) { throw "Unexpected listener count on $Port" }
    $owner = Get-CimInstance Win32_Process -Filter "ProcessId=$($listeners[0].OwningProcess)"
    $parent = Get-CimInstance Win32_Process -Filter "ProcessId=$($owner.ParentProcessId)"
    if ($owner.Name -ne $Executable -or $owner.CommandLine -notmatch $Script -or $parent.CommandLine -notmatch $Supervisor) {
        throw "Could not verify attendance process or supervisor on $Port"
    }
    return $owner.ProcessId
}
function Wait-AttendanceHealth([string]$Url, [string]$Field) {
    for ($attempt=0; $attempt -lt 60; $attempt++) {
        Start-Sleep -Seconds 2
        try {
            $response = Invoke-RestMethod -Uri $Url -TimeoutSec 3
            if ($response.$Field) { return }
        } catch { continue }
    }
    throw "Service did not recover at $Url"
}
try {
    Write-CutoverLog 'Starting preflight'
    if (Test-Path data/postgres-migrated) { throw 'Migration already ran. Check service health before restarting again.' }
    if (Test-Path maintenance.lock) { throw 'Existing maintenance lock' }
    $server = Get-AttendanceListener 3000 'node.exe' 'server\.js' 'supervisor\.js'
    $camera = Get-AttendanceListener 5000 'python.exe' 'face_recognition_api\.py' 'run_face_api\.bat'
    if (!(Invoke-RestMethod -Uri 'http://127.0.0.1:5000/health' -TimeoutSec 5).model_loaded) { throw 'Face model offline' }
    if (!(Test-NetConnection 127.0.0.1 -Port 55432 -InformationLevel Quiet)) { throw 'PostgreSQL offline' }
    if (!(Test-Path backups/full-20261231-150908/data.json)) { throw 'Full backup missing' }
    Write-CutoverLog "Restarting supervised camera process $camera"
    Stop-Process -Id $camera -Force
    Wait-AttendanceHealth 'http://127.0.0.1:5000/health' 'model_loaded'
    if ($server -ne (Get-AttendanceListener 3000 'node.exe' 'server\.js' 'supervisor\.js')) { throw 'Node process changed' }
    $snapshot = "backups/before-cutover-$(Get-Date -Format yyyyMMdd-HHmmss).json"
    Copy-Item -LiteralPath data.json -Destination $snapshot
    Start-Sleep -Seconds 3
    if ((Get-FileHash data.json).Hash -ne (Get-FileHash $snapshot).Hash) { throw 'Attendance busy. Retry during a quiet period.' }
    Write-CutoverLog "Restarting supervised attendance process $server"
    Stop-Process -Id $server -Force
    Wait-AttendanceHealth 'http://127.0.0.1:3000/api/cctv/runtime-state' 'employees'
    if (!(Test-Path data/postgres-migrated)) { throw 'Missing migration marker' }
    Write-CutoverLog 'PostgreSQL migration verified. Both services online.'
} catch {
    Write-CutoverLog $_.Exception.Message
    throw
}
