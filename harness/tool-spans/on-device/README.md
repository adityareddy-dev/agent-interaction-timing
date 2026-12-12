# Chrome tool selection, WebMCP callbacks and SDK spans

[Prompt API and CDP host](native.mjs) · [Page and SDK bridge](bridge.mjs) · [Archived row checks](verify.py) · [Scripted comparison](../)

| Capture | Typed calls | Other native results | Constrained name matches | SDK ID for typed calls |
| --- | ---: | --- | ---: | --- |
| [First](observations.json) | 0/8 | 8 without a typed call, output kinds unrecorded | 8/8 | — |
| [Repeat](repeat.json) | 3/8 | 5 text | 8/8 | Host |
| [Chrome call IDs](native.json) | 5/16 | 11 text | 16/16 | Chrome |
| [New profile before activation](cold.json) | — | 16 downloadable | 16 downloadable | — |
| [Same profile after activation](activated.json) | 1/16 | 14 text, 1 UnknownError | 16/16 | Chrome |

| Page clock, milliseconds | Callback entry to return | SDK registration to consumption | Median paired difference |
| --- | ---: | ---: | ---: |
| Chrome call IDs, 5 calls | 47.1 | 129.3 | 82.5 |
| After activation, 1 call | 46.9 | 126.8 | 79.9 |

| Boundary | Observation |
| --- | --- |
| Selection | Four fixed questions, two tools, both catalog orders. Separate Prompt API session per request. Text-only and failed native choices stop before dispatch. |
| Prompt resolution | In `native.json`, median time from prompt to full result was 214.5 ms for five typed calls and 8,054.2 ms for eleven text replies. Both intervals precede SDK registration. |
| Host | The host supplies the catalog, registers the selected name and ID with the SDK helpers, and dispatches through CDP. The model session ends after selection. The host feeds the reply to the SDK fixture. |
| Time | Page-relative endpoints. The span includes a 20 ms host wait before dispatch, a 40 ms timer in the callback, a 20 ms host wait after receipt, and dispatch and handling time. |
| IDs | In `native.json`, turn 13 carries Chrome’s `selection.id` into `spans[0].id`. CDP pairs its own `invocationId` and `responseId`. Constrained selections use host IDs. Each row has fresh SDK state. |
| Controls | Turn 3 calls the page function directly. Turn 4 consumes a reply without registration. Across five captures, 64 direct calls emitted no tool span and 64 unregistered replies produced a zero-duration span with a null turn. |
| Payloads | Input and output capture disabled. Runtime checks for payload fields and a result marker in exported spans. An argument marker only in the [first bridge](original-bridge.mjs). Data files contain timings, identifiers, checks and selected fields. |

## Archive check

```sh
python3 -BO harness/tool-spans/on-device/verify.py
```

## Fresh capture

Windows PowerShell, Node 24.22.3, Git, npm, Chrome 158.0.8127.108. Installed components `OptGuideOnDeviceModel/2025.8.8.1141` and `OptimizationGuideModelsManifest/1.20261108.2`. New temporary directory with copies of those two components and an isolated browser profile. Pinned [Rakuten source](../build.mjs). Variable timing, readiness and model output.

```powershell
$lab = Join-Path $env:TEMP ([guid]::NewGuid().ToString())
node harness/tool-spans/on-device/prepare.mjs $lab "$env:LOCALAPPDATA\Google\Chrome\User Data" native
if ($LASTEXITCODE) { throw "Preparation failed" }
Push-Location $lab
try {
  npm.cmd --prefix . install --ignore-scripts --no-audit --no-fund playwright-core@1.66.0
  if ($LASTEXITCODE) { throw "Playwright install failed" }
  npm.cmd --prefix harness/tool-spans ci --ignore-scripts --no-audit --no-fund
  if ($LASTEXITCODE) { throw "SDK dependencies failed" }
  node harness/tool-spans/build.mjs
  if ($LASTEXITCODE) { throw "Build failed" }
  node run.mjs | Set-Content -Encoding ASCII before.json
  if ($LASTEXITCODE) { throw "Initial capture failed" }
  node prime.mjs
  if ($LASTEXITCODE) { throw "Installed component unavailable" }
  node run.mjs | Set-Content -Encoding ASCII after.json
  if ($LASTEXITCODE) { throw "Second capture failed" }
  Write-Output $lab
} finally {
  Pop-Location
}
python -BO harness/tool-spans/on-device/verify.py --fresh "$lab\before.json"
python -BO harness/tool-spans/on-device/verify.py --fresh "$lab\after.json"
```
