#Requires -RunAsAdministrator
$ErrorActionPreference = 'Stop'
Set-Location -LiteralPath $PSScriptRoot
. "$PSScriptRoot\attendance-listener.ps1"
& "$PSScriptRoot\activate-hybrid.ps1" -ForceRestart
$endpoint = 'http://127.0.0.1:5000/api/cctv/status'
$before = Invoke-RestMethod $endpoint -TimeoutSec 5
$ids = @($before.cameras.PSObject.Properties.Name)
if (!$before.success -or !$ids.Count) { throw 'Cannot verify the current cameras.' }
$camera = Get-AttendanceListener 5000 'python.exe' 'face_recognition_api\.py' 'run_face_api\.bat'
$python = (Get-Process -Id $camera).Path
& $python -m py_compile face_recognition_api.py cctv_processor.py
if ($LASTEXITCODE) { throw 'Camera code did not compile.' }
if ((Get-AttendanceListener 5000 'python.exe' 'face_recognition_api\.py' 'run_face_api\.bat') -ne $camera) {
    throw 'Camera service changed during verification.'
}
Write-Host 'Restarting supervised camera service. Capture will pause briefly.'
Stop-Process -Id $camera -Force
for ($i=0; $i -lt 60; $i++) {
    Start-Sleep -Seconds 3
    try { $result = Invoke-RestMethod $endpoint -TimeoutSec 3 } catch { continue }
    if ($result.gateDwellVersion -ne 3) { continue }
    $cutoff = [DateTimeOffset]::UtcNow.ToUnixTimeSeconds() - 30
    $waiting = @($ids | Where-Object {
        $stream = $result.cameras.$_
        !$stream.running -or $stream.last_frame_time -lt $cutoff -or $stream.last_tracking_time -lt $cutoff
    })
    if (!$waiting.Count) {
        Write-Host "Arrival monitoring online. $($ids.Count) camera feeds tracking."
        return
    }
}
throw 'Camera recovery not verified. Check the offline warning and face_api_stderr.log.'
