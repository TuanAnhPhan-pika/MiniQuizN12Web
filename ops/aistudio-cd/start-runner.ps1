$ErrorActionPreference = 'Stop'
$existing = Get-Process -Name 'Runner.Listener' -ErrorAction SilentlyContinue | Where-Object { $_.Path -eq 'C:\actions-runner\bin\Runner.Listener.exe' }
if ($existing) { Write-Host 'MiniQuiz runner is already running.'; exit 0 }
$task = Start-Process -FilePath 'C:\actions-runner\bin\Runner.Listener.exe' -ArgumentList 'run' -WorkingDirectory 'C:\actions-runner' -WindowStyle Hidden -PassThru -RedirectStandardOutput 'C:\aistudio-cd\runner-output.log' -RedirectStandardError 'C:\aistudio-cd\runner-error.log'
Write-Host "Started MiniQuiz runner PID $($task.Id). Use stop-runner.ps1 after the demo."
