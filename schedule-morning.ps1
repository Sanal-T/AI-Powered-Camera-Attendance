$ErrorActionPreference = 'Stop'
$name = 'Attendance Morning Camera Archive'
$task = Get-ScheduledTask -TaskName $name -TaskPath '\'
if ($task.Actions.Count -ne 1 -or $task.Actions[0].Arguments -notlike '*scripts\morning_recorder.py*') {
    throw 'Unexpected recorder task. No changes made.'
}
$backup = Join-Path $PSScriptRoot 'backups\morning-task-before-0630.xml'
if (!(Test-Path -LiteralPath $backup)) {
    Export-ScheduledTask -TaskName $name | Set-Content -LiteralPath $backup -Encoding Unicode
}
$task.Settings.WakeToRun = $true
$task.Settings.StartWhenAvailable = $true
$task.Settings.ExecutionTimeLimit = 'PT3H'
$trigger = New-ScheduledTaskTrigger -Daily -At '06:30'
Set-ScheduledTask -TaskName $name -TaskPath '\' -Trigger $trigger -Settings $task.Settings | Out-Null
$updated = Get-ScheduledTask -TaskName $name -TaskPath '\'
$next = (Get-ScheduledTaskInfo -TaskName $name).NextRunTime
if (!$updated.Settings.WakeToRun -or $next.ToString('HH:mm') -ne '06:30') {
    throw 'Could not verify wake timer.'
}
Write-Host "Recorder wake enabled. Next run $next"
