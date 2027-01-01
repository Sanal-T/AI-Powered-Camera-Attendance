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
