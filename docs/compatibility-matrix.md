# Browser & RUM Compatibility Matrix

This living matrix tracks how browsers and Real User Monitoring (RUM) SDKs observe and attribute human, browser-automation, and WebMCP agent interactions across **Blink (Chrome)**, **Gecko (Firefox)**, and **WebKit (Safari engine)**.

**Contribution rule:** One scenario/runtime row per pull request, and every `Observed` row must link to a reproducible JSON trace or WPT output committed under `harness/results/` (or an upstream issue/PR link). Status values are `Observed`, `Matches spec`, `Open question`, `Unsupported`, and `Untested (PR welcome)`.

---

## Table A: Browser Behavior (Live Cross-Engine Measurements, Dec 1, 2026)

All Chrome 158, Firefox 157, and WebKit 27.2 rows below were measured live on macOS (`arm64`) on December 1, 2026 via `npm run repro`, `npm run benchmark`, and `npm run repro:browsers`.

| Scenario ID | Input / Activation Path | Default Actor (No Heuristic) | Browser Engine & Build | `isTrusted` | Event Timing Entry (`interactionId`) | LoAF Support / Invoker | `ontoolactivated` Delta (median / p95 / range, `n`) | Spec Anchor | Classification | Trace JSON | Date |
|---|---|---|---|---|---|---|---|---|---|---|---|
| `S1` | Synthetic JS `dispatchEvent('click')` (210 ms) | `unknown` (excluded) | Chrome `158.0.8127.38` (WebMCP flags), Chrome `158` default, Firefox `157.0`, WebKit `27.2` | `false` (all 3 engines) | 0 entries (all 3 engines) | Chrome: `BUTTON#btn-slow-promo.onclick` / Firefox & WebKit: LoAF unsupported | N/A | [Event Timing](https://w3c.github.io/event-timing/) | `Matches spec` (3/3 engines) | [cross-browser json](../harness/results/cross_browser_matrix.json) | 2026-12-01 |
| `S2` | Unattributed trusted fast click (55 ms CPU) | `unknown` | Chrome `158.0.8127.38` (WebMCP flags) | `true` | 1 entry (`64 ms`) | Sub-blocking | N/A | [Event Timing](https://w3c.github.io/event-timing/) | `Matches spec` | [benchmark json](../harness/results/chrome158_empirical_report.json) | 2026-12-01 |
| `S3a` | Browser automation click (210 ms, CDP) | `unknown` (`automation` via marker) | Chrome `158.0.8127.38` (WebMCP flags) | `true` | 1 entry (`216 ms`, enters INP) | Standard click handler | N/A | [Event Timing](https://w3c.github.io/event-timing/) / [WICG AIM](https://github.com/WICG/agent-interaction-measurement) | `Matches spec` (`Open question` for actor split) | [benchmark json](../harness/results/chrome158_empirical_report.json) | 2026-12-01 |
| `S3b` | Browser automation click (55 ms -> 210 ms, Playwright) | `unknown` | Chrome `158.0.8127.38` (default flags, no WebMCP) | `true` | 2 interactions (`72 ms` -> `208 ms`, `interactionId` `9784`/`9791`) | `BUTTON#btn-slow.onclick` (`210.7 ms`, `160.5 ms` blk) | N/A (`modelContext`: false) | [Event Timing](https://w3c.github.io/event-timing/) | `Matches spec` | [cross-browser json](../harness/results/cross_browser_matrix.json) | 2026-12-01 |
| `S3c` | Browser automation click (55 ms -> 210 ms, Playwright) | `unknown` | **Firefox `157.0` (Gecko)** | `true` | 2 interactions (`56 ms` -> `208 ms`, `interactionId` `7142`/`7149`, enters INP) | **LoAF unsupported** (`0` entries) | N/A (`modelContext`: false) | [Event Timing](https://w3c.github.io/event-timing/) | `Matches spec` (cross-engine!) | [cross-browser json](../harness/results/cross_browser_matrix.json) | 2026-12-01 |
| `S3d` | Browser automation click (55 ms -> 210 ms, Playwright) | `unknown` | **WebKit `27.2` (Safari engine)** | `true` | 2 interactions (`56 ms` -> `208 ms`, `interactionId` `5736`/`5743`, enters INP) | **LoAF unsupported** (`0` entries) | N/A (`modelContext`: false) | [Event Timing](https://w3c.github.io/event-timing/) | `Matches spec` (cross-engine!) | [cross-browser json](../harness/results/cross_browser_matrix.json) | 2026-12-01 |
| `S4` | Imperative WebMCP `executeTool()` sync (200 ms CPU) | `agent` (`webmcp.imperative`) | Chrome `158.0.8127.38` (WebMCP flags) | N/A | **0 entries** (`0/20`) | `ToolExecuteCallback` (`200.2 ms` median, `150.2 ms` blk) | `200.1 ms` from invoke / `0.0 ms` from sync return (p95 `0.1 ms`, `0.0-0.1 ms`, `n=20`) | [WebMCP](https://github.com/webmachinelearning/webmcp) / [LoAF](https://w3c.github.io/long-animation-frames/) | `Observed` (`Open question` on `ontoolactivated` order) | [timing repro json](../harness/results/ontoolactivated_timing_experiment.json) | 2026-12-01 |
| `S5` | Imperative WebMCP `executeTool()` async (`100 ms await` + `100 ms` CPU) | `unknown` post-await (drops `ToolExecuteCallback`) | Chrome `158.0.8127.38` (WebMCP flags) | N/A | **0 entries** (`0/20`) | **`TimerHandler:setTimeout`** (`100.2 ms` median, `50.1 ms` blk) | `0.1 ms` from invoke / `0.0 ms` from sync yield / `-201.1 ms` before resolve (`n=20`) | [WICG AIM](https://github.com/WICG/agent-interaction-measurement) / [LoAF](https://w3c.github.io/long-animation-frames/) | `Open question` (async continuation loses WebMCP invoker) | [timing repro json](../harness/results/ontoolactivated_timing_experiment.json) | 2026-12-01 |
| `S6` | Declarative WebMCP `<form toolname toolautosubmit>` sync (195 ms CPU) | `agent` (`webmcp.declarative`) | Chrome `158.0.8127.38` (WebMCP flags) | `true` (`SubmitEvent`, `agentInvoked=true` 20/20) | **0 entries** (`0/20`) | `FORM#decl-form.onsubmit` (`195.3 ms` median, `145.3 ms` blk) | `195.2 ms` from invoke / `0.0 ms` from sync return (p95 `0.1 ms`, `0.0-0.1 ms`, `n=20`) | [WebMCP](https://github.com/webmachinelearning/webmcp) / [LoAF](https://w3c.github.io/long-animation-frames/) | `Observed` (`Open question` on LoAF agent signal) | [timing repro json](../harness/results/ontoolactivated_timing_experiment.json) | 2026-12-01 |

### Key Cross-Engine Takeaway (Table A)
1. **Automated clicks enter Event Timing and `web-vitals` INP identically on all 3 engines** (Chrome `158` `208 ms`, Firefox `157` `208 ms`, WebKit `27.2` `208 ms`, all `isTrusted = true`).
2. **LoAF is Chromium-only today** (Firefox `157` and WebKit `27.2` both report `supportsLoaf: false`). Any cross-browser interaction-attribution strategy cannot rely on LoAF alone.

---

## Table B: RUM & Telemetry SDK Behavior

Tracks whether each library counts a scenario in its reported INP metric and whether it emits an explicit `actor` attribute (`human`, `agent`, `automation`, `unknown`).

| Scenario ID | `web-vitals` (`v6.2.3`) | `agent-interaction-timing` (Ref Harness) | OpenTelemetry Browser | Grafana Faro (`@grafana/faro-web-sdk`) | Datadog RUM | Sentry Browser |
|---|---|---|---|---|---|---|
| `S1` Synthetic `dispatchEvent` | INP: No (all 3 engines), Actor: none | INP: No, Actor: none (ignored) | `Untested (PR welcome)` | `Untested (PR welcome)` | `Untested (PR welcome)` | `Untested (PR welcome)` |
| `S2` Unattributed trusted click | INP: Yes (`56-72 ms`), Actor: none | INP: Yes (`64 ms`), Actor: `unknown` (default) | INP: Yes, Actor: none yet ([semconv #35](https://github.com/open-telemetry/semantic-conventions-client-side/issues/35)) | Via ref adapter: `unknown_inp_ms` | `Untested (PR welcome)` | `Untested (PR welcome)` |
| `S3a-d` Automated click (Chrome / Firefox / WebKit) | INP: Yes (`208-216 ms`, merged across all 3 engines), Actor: none | INP: Yes (`216 ms`), Actor: `automation` (via marker) or `unknown` | INP: Yes (merged), Actor: none yet | Via ref adapter: `automation_inp_ms` | `Untested (PR welcome)` | `Untested (PR welcome)` |
| `S4` Imperative WebMCP sync (`200 ms`) | INP: No (0 entries), Actor: none | LoAF: Yes (`200.2 ms`), Actor: `agent` (`webmcp.imperative`) | INP: No, Actor: none yet | Via ref adapter: `agent_webmcp_loaf_ms` | `Untested (PR welcome)` | `Untested (PR welcome)` |
| `S5` Imperative WebMCP async (`100 ms await` + `100 ms` CPU) | INP: No (0 entries), Actor: none | LoAF: `TimerHandler:setTimeout` (`unknown`, loses WebMCP link) | INP: No, Actor: none yet | `unknown` post-await (needs browser causal ID) | `Untested (PR welcome)` | `Untested (PR welcome)` |
| `S6` Declarative `<form toolautosubmit>` | INP: No (0 entries), Actor: none | LoAF: Yes (`195.3 ms`), Actor: `agent` (`webmcp.declarative`) | INP: No, Actor: none yet | Via ref adapter: `agent_webmcp_loaf_ms` | `Untested (PR welcome)` | `Untested (PR welcome)` |
