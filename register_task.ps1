$taskName = 'AttendanceServer'
$vbsFile = 'D:\Whatsapp Attendance Tracking\launch_hidden.vbs'

# Remove old task if exists
schtasks /Delete /TN $taskName /F 2>$null

# Register new task: runs at logon, highest privileges, completely hidden background window
schtasks /Create /TN $taskName /TR ('wscript.exe "' + $vbsFile + '"') /SC ONLOGON /RL HIGHEST /F

Write-Host "Scheduled task '$taskName' registered."

# Start it immediately
schtasks /Run /TN $taskName
Write-Host "Task started."
