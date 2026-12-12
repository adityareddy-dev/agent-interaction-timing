# External host · WebDriver BiDi and CDP

[Agent Interaction Measurement](https://github.com/WICG/agent-interaction-measurement#information-needed-from-agents) · [WebDriver BiDi](https://w3c.github.io/webdriver-bidi/) · [Six trials](results/host-comparison.json)

```sh
# Node 26.14.0, Chrome 158.0.8127.109, ChromeDriver 158.0.8127.107
node --test harness/host-handoff.test.mjs
CHROMEDRIVER_BIN=/path/to/chromedriver node harness/run-host-comparison.mjs --trials=3 --out trials.json
```

| Observation | ChromeDriver WebDriver BiDi | Direct CDP 1.3 |
| --- | --- | --- |
| HTTP 200 navigation join | `context` + `navigation` (3/3) | `frameId` + `loaderId` (3/3) |
| Reveal stock | `input.performActions` | `Input.dispatchMouseEvent` |
| Page click, trusted | 3/3 | 3/3 |
| Event Timing click duration | 56 ms | 56–64 ms |
| Long animation frames | 1 per trial | 1 per trial |
| Visible stock | `script.evaluate` → 17 units (3/3) | `Runtime.evaluate` → 17 units (3/3) |
| Page support for `agent-interaction`, `agent-outcome`, `tool-call` | 0/3 | 0/3 |
| Host elapsed time including 55 ms click work and simulated 40 ms processing | 98.056–103.230 ms | 98.869–104.719 ms |

## Proposed host handoff · local simulation

| Field | Source |
| --- | --- |
| `context` | Browser session and target context |
| `interactionId` | Opaque host turn handle, scoped to the receiving origin before page exposure |
| `seq`, `elapsedMs` | Sequence number, monotonic offset from host start |
| `type` | start → browser-action → processing → browser-action → end |
| `commandLinks` | Browser action sequence to driver command IDs within this session |

| [Replay](host-handoff.mjs) | Complete interactions | Duration |
| --- | ---: | --- |
| Original | 6/6 | Host elapsed time |
| Missing start, phase or end | 0/18 | null |
| Repeated processing and end | 6/6 | Original duration |
