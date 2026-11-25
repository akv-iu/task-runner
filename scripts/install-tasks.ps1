# Registers the task runner's three Windows scheduled tasks for the current user.
# Run once from PowerShell:  powershell -ExecutionPolicy Bypass -File scripts\install-tasks.ps1
#
# Interactive logon is used (not "run whether logged on or not") because gh keeps its token
# in Windows Credential Manager, which a non-interactive task cannot read. The laptop only
# needs to be logged in; locked is fine.

$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$node = (Get-Command node).Source
$user = "$env:USERDOMAIN\$env:USERNAME"
New-Item -ItemType Directory -Force -Path (Join-Path $root 'logs') | Out-Null

function Register-RunnerTask($name, $trigger, $nodeArgs, [switch]$Wake, [switch]$KeepAlive) {
  $action = New-ScheduledTaskAction -Execute $node -Argument "--require ./scripts/file-log.js $nodeArgs" -WorkingDirectory $root
  $settingsArgs = @{
    AllowStartIfOnBatteries    = $true
    DontStopIfGoingOnBatteries = $true
    StartWhenAvailable         = $true
    ExecutionTimeLimit         = [TimeSpan]::Zero
  }
  if ($Wake) { $settingsArgs.WakeToRun = $true }
  if ($KeepAlive) {
    $settingsArgs.RestartCount = 999
    $settingsArgs.RestartInterval = New-TimeSpan -Minutes 1
  }
  $settings = New-ScheduledTaskSettingsSet @settingsArgs
  $principal = New-ScheduledTaskPrincipal -UserId $user -LogonType Interactive -RunLevel Limited
  Register-ScheduledTask -TaskName $name -Action $action -Trigger $trigger -Settings $settings -Principal $principal -Force | Out-Null
  Write-Host "Registered $name"
}

Register-RunnerTask 'TaskRunner' (New-ScheduledTaskTrigger -AtLogOn -User $user) 'src\runner.js' -KeepAlive
Register-RunnerTask 'TaskRunner-ThursdayCheck' (New-ScheduledTaskTrigger -Weekly -DaysOfWeek Thursday -At 3pm) 'scripts\trigger.js check' -Wake
Register-RunnerTask 'TaskRunner-FridayReport' (New-ScheduledTaskTrigger -Weekly -DaysOfWeek Friday -At 8pm) 'scripts\trigger.js report' -Wake

Write-Host "Done. Start the runner now with:  Start-ScheduledTask -TaskName TaskRunner"
