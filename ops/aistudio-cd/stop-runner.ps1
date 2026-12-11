$ErrorActionPreference = 'Stop'
$workers = Get-Process -Name 'Runner.Worker' -ErrorAction SilentlyContinue | Where-Object { $_.Path -eq 'C:\actions-runner\bin\Runner.Worker.exe' }
if ($workers) { throw 'A job is still running. Let it finish or cancel it in GitHub Actions, then stop the runner.' }
$listeners = Get-Process -Name 'Runner.Listener' -ErrorAction SilentlyContinue | Where-Object { $_.Path -eq 'C:\actions-runner\bin\Runner.Listener.exe' }
if ($listeners) { $listeners | Stop-Process; Write-Host 'MiniQuiz runner stopped. It will appear Offline on GitHub.' } else { Write-Host 'MiniQuiz runner is already stopped.' }
