#Requires -RunAsAdministrator
param([switch]$ForceRestart)
$ErrorActionPreference = 'Stop'
Set-Location -LiteralPath $PSScriptRoot
function Get-AttendanceServer {
    $listeners = @(Get-NetTCPConnection -State Listen -LocalPort 3000)
    if ($listeners.Count -ne 1) { throw 'Expected one process on port 3000.' }
    $service = Get-CimInstance Win32_Process -Filter "ProcessId=$($listeners[0].OwningProcess)"
    $parent = Get-CimInstance Win32_Process -Filter "ProcessId=$($service.ParentProcessId)"
    if ($service.Name -ne 'node.exe' -or $service.CommandLine -notmatch '\bserver\.js\b' -or
        $parent.Name -ne 'node.exe' -or $parent.CommandLine -notmatch '\bsupervisor\.js\b') {
        throw 'Could not verify the supervised attendance server.'
    }
    return $service.ProcessId
}
$health = 'http://127.0.0.1:3000/api/cctv/runtime-state'
$log = Join-Path $PSScriptRoot 'backups\hybrid-activation.log'
try {
    $before = Invoke-RestMethod -Uri $health -TimeoutSec 10
    if (!$ForceRestart -and $before.hybridAttendance -and $before.phoneMatchDigits -eq 10 -and $before.arrivalMonitoring -and $before.gateDwellVersion -eq 3) { Write-Host 'Hybrid attendance and camera monitoring are already running.'; return }
    if (!$before.employees -or !(Test-Path data/postgres-migrated) -or (Test-Path maintenance.lock)) {
        throw 'Attendance preflight failed.'
    }
    $server = Get-AttendanceServer
    foreach ($file in 'database.js','parser.js','hybrid.js','public/phone-match.js','whatsapp.js','camera_health.js','gate.js','attendance_recheck.js','server.js') {
        & "$env:ProgramFiles\nodejs\node.exe" --check $file
        if ($LASTEXITCODE) { throw "Invalid JavaScript in $file" }
    }
    if (!(Get-ChildItem -Path 'backups/before-hybrid-*.dump' -File | Where-Object Length -GT 0)) {
        throw 'Missing PostgreSQL backup.'
    }
    if ((Get-AttendanceServer) -ne $server) { throw 'Server changed during preflight.' }
    Add-Content $log "$(Get-Date -Format o) Restarting supervised Node attendance process $server"
    Stop-Process -Id $server -Force
    for ($i=0; $i -lt 60; $i++) {
        Start-Sleep -Seconds 2
        try { $state = Invoke-RestMethod -Uri $health -TimeoutSec 4 } catch { continue }
        if ($state.hybridAttendance -and $state.phoneMatchDigits -eq 10 -and $state.arrivalMonitoring -and $state.gateDwellVersion -eq 3 -and $state.employees) {
            Add-Content $log "$(Get-Date -Format o) Hybrid attendance online"
            Write-Host 'Hybrid attendance online.'
            return
        }
    }
    throw 'Server did not return healthy. Check server_stderr.log.'
} catch {
    Add-Content $log "$(Get-Date -Format o) $($_.Exception.Message)"
    throw
}
