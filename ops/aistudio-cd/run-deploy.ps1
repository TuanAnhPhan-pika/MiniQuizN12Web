param([string]$ExpectedSha = '')
$ErrorActionPreference = 'Stop'
$root = $PSScriptRoot
$python = Join-Path $root '.venv\Scripts\python.exe'
if (-not (Test-Path -LiteralPath $python)) { throw 'Run setup.ps1 before starting the runner.' }
& $python -u (Join-Path $root 'deploy.py') --config (Join-Path $root 'config.json') --deploy --expected-sha $ExpectedSha | Tee-Object -FilePath (Join-Path $root 'deploy-output.log')
exit $LASTEXITCODE
