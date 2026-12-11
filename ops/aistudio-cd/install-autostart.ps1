$ErrorActionPreference = 'Stop'
$taskName = 'MiniQuiz AI Studio Runner'
$starter = 'C:\aistudio-cd\start-runner.ps1'
if (-not (Test-Path -LiteralPath $starter) -or -not (Test-Path -LiteralPath 'C:\actions-runner\.runner')) {
  throw 'Install and register the local MiniQuiz runner first.'
}
$identity = [System.Security.Principal.WindowsIdentity]::GetCurrent()
$userSid = $identity.User.Value
$engine = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
if (-not (Test-Path -LiteralPath $engine)) { throw 'The built-in Windows PowerShell executable was not found.' }
$existing = Get-ScheduledTask -TaskName $taskName -ErrorAction SilentlyContinue
if ($existing -and -not ($existing.Actions.Arguments -like '*C:\aistudio-cd\start-runner.ps1*')) {
  throw 'An unrelated task already uses this name. No task was replaced.'
}
$action = New-ScheduledTaskAction -Execute $engine -Argument '-NoLogo -NoProfile -NonInteractive -WindowStyle Hidden -File "C:\aistudio-cd\start-runner.ps1"' -WorkingDirectory 'C:\aistudio-cd'
$trigger = New-ScheduledTaskTrigger -AtLogOn -User $userSid
$trigger.Delay = 'PT20S'
$principal = New-ScheduledTaskPrincipal -UserId $userSid -LogonType Interactive -RunLevel Limited
$settings = New-ScheduledTaskSettingsSet -StartWhenAvailable -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -MultipleInstances IgnoreNew -ExecutionTimeLimit ([TimeSpan]::Zero)
Register-ScheduledTask -TaskName $taskName -Action $action -Trigger $trigger -Principal $principal -Settings $settings -Description 'Start the local MiniQuiz AI Studio runner 20 seconds after this user logs on. Uses the existing dedicated Google profile; no password stored and no Windows service.' -Force | Out-Null
Write-Host "Installed: $taskName for $($identity.Name), interactive login only."
