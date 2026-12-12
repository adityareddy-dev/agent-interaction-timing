# Requires the two installed components named in capture.mjs and a new replay.sh output.
param([Parameter(Mandatory=$true)][string]$Replay)
$ErrorActionPreference = 'Stop'
$lab = Join-Path $env:TEMP ([guid]::NewGuid().ToString())
$source = Join-Path $Replay 'proposed'
$prepare = Join-Path $PSScriptRoot '../../tool-spans/on-device/prepare.mjs'
node $prepare $lab "$env:LOCALAPPDATA\Google\Chrome\User Data" native
if ($LASTEXITCODE) { throw 'Component staging failed' }
Write-Output $lab
Copy-Item (Join-Path $source 'runner.js'), (Join-Path $source 'data/prompts.jsonl') -Destination $lab
Copy-Item (Join-Path $PSScriptRoot 'capture.mjs'), (Join-Path $PSScriptRoot 'measure.js'), (Join-Path $PSScriptRoot 'local-browser.mjs') -Destination $lab
Push-Location $lab
try {
  npm.cmd --prefix . install --ignore-scripts --no-audit --no-fund playwright-core@1.66.0
  if ($LASTEXITCODE) { throw 'Playwright install failed' }
  node capture.mjs --prime
  if ($LASTEXITCODE) { throw 'Installed component unavailable' }
  node capture.mjs --direct | Set-Content -Encoding ASCII direct.json
  if ($LASTEXITCODE) { throw 'Direct control failed' }
  node capture.mjs | Set-Content -Encoding ASCII observed.json
  if ($LASTEXITCODE) { throw 'Stream observation failed' }
} finally {
  Pop-Location
}
