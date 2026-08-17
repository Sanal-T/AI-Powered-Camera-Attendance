$action = New-ScheduledTaskAction -Execute "wscript.exe" -Argument '"D:\Whatsapp Attendance Tracking\launch_hidden.vbs"'
$trigger = New-ScheduledTaskTrigger -Once -At (Get-Date).AddMinutes(1)
Register-ScheduledTask -TaskName "AttendanceServerUser" -Action $action -Trigger $trigger -Force
Write-Host "Scheduled task registered successfully (Hidden mode)"
