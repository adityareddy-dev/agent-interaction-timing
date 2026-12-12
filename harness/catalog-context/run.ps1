$ErrorActionPreference = 'Stop'
$lab = Join-Path $env:TEMP ([guid]::NewGuid().ToString())
$prepare = Join-Path $PSScriptRoot '../tool-spans/on-device/prepare.mjs'
node $prepare $lab "$env:LOCALAPPDATA\Google\Chrome\User Data" native
if ($LASTEXITCODE) { throw 'Component staging failed' }
Write-Output $lab
foreach ($file in @('../streaming/on-device/local-browser.mjs', '../catalog-fixture.mjs', 'capture-context.mjs', 'catalog-context.mjs')) {
  Copy-Item (Join-Path $PSScriptRoot $file) -Destination $lab
}
Push-Location $lab
try {
  npm.cmd --prefix . install --ignore-scripts --no-audit --no-fund playwright-core@1.66.0
  if ($LASTEXITCODE) { throw 'Playwright install failed' }
  node capture-context.mjs | Set-Content -Encoding ASCII measured.json
  if ($LASTEXITCODE) { throw 'Context measurement failed' }
} finally {
  Pop-Location
}
