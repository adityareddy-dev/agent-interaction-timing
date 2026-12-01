# agentic-web-vitals

Neutral browser observability and attribution library separating **Human Web Vitals** and **Agentic Web Vitals** so engineering teams can measure and optimize both human UX and AI-agent / WebMCP flows cleanly. Built and empirically verified against **Google Chrome 158.0.8127.38** with native WebMCP (`document.modelContext`), Long Animation Frames (`LoAF`), OpenTelemetry Browser, Grafana Faro, tentative WPT tests, and a slimmed `IntentLock` (T-19 / T-25) consent guard.

![agentic-web-vitals Chrome 158 live workbench](harness/results/demo_dashboard_live.png)

## Live Empirical Findings on Chrome `158.0.8127.38`

Measured on December 1, 2026 (`harness/results/chrome158_empirical_report.json`) with `--enable-features=WebMCPTesting --enable-blink-features=WebMCP,WebMCPTesting,DeclarativeWebMCP` and official `web-vitals/attribution`:

| Control / Actor Path | `event.isTrusted` | `event.agentInvoked` | `PerformanceEventTiming` (`interactionId`) | Combined `web-vitals` INP | `LongAnimationFrame` (LoAF) | Observability Signal Provided |
|---|---|---|---|---|---|---|
| **A. Synthetic JS `dispatchEvent('click')`** (210 ms CPU) | `false` | `undefined` | 0 entries | Unchanged | Standard click frame | Filtered cleanly by Event Timing. |
| **B1. Human click** (55 ms CPU) | `true` | `undefined` | `interactionId: 5744` (`56 ms`) | `56 ms` (`good`) | None (sub-blocking) | Attributed cleanly to `actor.type = human`. |
| **B2. Browser Agent / CDP `Input.dispatchMouseEvent`** (210 ms CPU) | `true` | `undefined` | `interactionId: 5751` (`208 ms`) | Mixed (`208 ms`) | Standard click frame | Separated into `actor.type = agent.automation` so teams can track human UX and browser-agent latency independently. |
| **C. Imperative WebMCP (`document.modelContext.executeTool`)** (240 ms CPU) | N/A | N/A | **0 entries** | Not captured in INP | **`241 ms` (`191 ms` blocking), `invoker: "ToolExecuteCallback"`** | Captured cleanly via LoAF (`actor.type = agent.webmcp.imperative`) so teams can optimize WebMCP tool responsiveness. |
| **D. Declarative WebMCP (`<form toolname toolautosubmit>`)** (195 ms CPU) | `true` | **`true`** (`SubmitEvent`) | **0 entries** | Not captured in INP | **`197 ms` (`147 ms` blocking), `invoker: "FORM#promo-form.onsubmit"`** | Captured via `SubmitEvent.agentInvoked` + LoAF (`actor.type = agent.webmcp.declarative`). Note: `ontoolactivated` fires after synchronous execution returns in Chrome 158. |
| **E. `IntentLock` T-25 Guard** (`checkout.submitOrder` + `apply_promo` schema check) | N/A | N/A | N/A | N/A | N/A | Verifies browser-owned local policy and SHA-256 schema-drift checks (`spoofBlocked: true`, `rugPullBlocked: true`) with structured OTel `browser.agent.consent.decision` events. |

### Key Chrome 158 Timing Discovery
During live testing on Chrome `158.0.8127.38`, `document.modelContext.ontoolactivated` fired **after** synchronous tool execution returned (for example, `196 ms` after the LoAF `startTime` on declarative `<form toolautosubmit>`). Any runtime correlating `ontoolactivated` with LoAF must look backward across the tool's blocking window rather than assuming `ontoolactivated` precedes execution.

## Quick Start

```bash
npm install
npm test          # 9 unit tests (agent-vitals attribution + 5 IntentLock T-25 attack tests)
npm run benchmark # Launches local Chrome 158, runs Controls A-E, verifies 13 live assertions
npm run demo      # Serves interactive split-screen dashboard at http://127.0.0.1:4158/
```

Launch Chrome 158 against the interactive demo with WebMCP enabled:

```bash
"/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" \
  --enable-features=WebMCPTesting \
  --enable-blink-features=WebMCP,WebMCPTesting,DeclarativeWebMCP \
  http://127.0.0.1:4158/
```

## Repository Layout

- `packages/agentic-web-vitals/src/index.mjs` - Zero-dependency runtime instrumentation separating human INP from automation INP and imperative/declarative WebMCP LoAF stalls, emitting OpenTelemetry Browser records.
- `packages/agentic-web-vitals/src/faro-adapter.mjs` - Grafana Faro adapter pushing separated `human_inp_ms`, `agent_automation_inp_ms`, `agent_webmcp_loaf_ms`, and `intentlock.consent_violation` events.
- `packages/intent-lock/src/index.mjs` - Slimmed browser-owned `IntentLock` policy engine with canonical SHA-256 schema hashing, single-use consequential consent, and post-grant rug-pull invalidation.
- `packages/intent-lock/extension/` - Unpacked Manifest V3 Chrome extension hooking `document.modelContext.executeTool`.
- `wpt/event-timing/` & `wpt/webmcp/` - Tentative W3C Web Platform Tests (`testharness.js`).
- `harness/` - Live Chrome 158 CDP benchmark runner, interactive demo app, and verified results (`harness/results/chrome158_empirical_report.json`, `harness/results/demo_dashboard_live.png`).
- `docs/upstream-standards-and-dec4-pack.md` - Ready-to-file WICG issue draft, OTel Browser semantic convention proposal, WebMCP `#356` / `T-19` & `T-25` proposal, and Dec 4 Michal Mocny call bridge.
