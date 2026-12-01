# Browser & RUM Compatibility Matrix

This living matrix tracks how browsers and Real User Monitoring (RUM) SDKs observe and attribute human, browser-automation, and WebMCP agent interactions.

**Contribution rule:** One scenario/runtime row per pull request, and every `Observed` row must link to a reproducible JSON trace or WPT output committed under `harness/results/` (or an upstream issue/PR link). Status values are `Observed`, `Matches spec`, `Open question`, `Unsupported`, and `Untested (PR welcome)`.

---

## Table A: Browser Behavior

Every Chrome 158 row below was measured on macOS (`arm64`) against **Google Chrome `158.0.8127.38`** (`--enable-features=WebMCPTesting --enable-blink-features=WebMCP,WebMCPTesting,DeclarativeWebMCP`) on December 1, 2026.

| Scenario ID | Input / Activation Path | Default Actor (No Heuristic) | Browser Build & Flags | `isTrusted` | Event Timing Entry (`interactionId`) | LoAF Script Invoker | `ontoolactivated` Delta (median / p95 / range, `n`) | Spec Anchor | Classification | Trace JSON | Date |
|---|---|---|---|---|---|---|---|---|---|---|---|
| `S1` | Synthetic JS `dispatchEvent('click')` (210 ms CPU) | `unknown` (excluded) | Chrome `158.0.8127.38` (WebMCP flags) | `false` | 0 entries (`0`) | `BUTTON#btn-slow-promo.onclick` | N/A | [Event Timing](https://w3c.github.io/event-timing/) | `Matches spec` | [benchmark json](../harness/results/chrome158_empirical_report.json) | 2026-12-01 |
| `S2` | Trusted pointer click, 55 ms CPU (unattributed) | `unknown` | Chrome `158.0.8127.38` (WebMCP flags) | `true` | 1 entry (`interactionId > 0`, `64 ms`) | None (sub-blocking) | N/A | [Event Timing](https://w3c.github.io/event-timing/) | `Matches spec` | [benchmark json](../harness/results/chrome158_empirical_report.json) | 2026-12-01 |
| `S3` | Browser automation CDP `Input.dispatchMouseEvent` (210 ms CPU) | `unknown` (`automation` only via explicit marker) | Chrome `158.0.8127.38` (WebMCP flags) | `true` | 1 entry (`interactionId > 0`, `216 ms`) | Standard click handler | N/A | [Event Timing](https://w3c.github.io/event-timing/) / [WICG #1](https://github.com/WICG/agent-interaction-measurement) | `Matches spec` (`Open question` for actor split) | [benchmark json](../harness/results/chrome158_empirical_report.json) | 2026-12-01 |
| `S4` | Imperative WebMCP `executeTool()` sync (200 ms CPU) | `agent` (`webmcp.imperative`) | Chrome `158.0.8127.38` (WebMCP flags) | N/A | **0 entries** (`0`) | `ToolExecuteCallback` (`200.2 ms` median, `150.2 ms` blocking) | `200.1 ms` from invoke / `0.0 ms` from sync return (p95 `0.1 ms`, `0.0-0.1 ms`, `n=20`) | [WebMCP](https://github.com/webmachinelearning/webmcp) / [LoAF](https://w3c.github.io/long-animation-frames/) | `Observed` (`Open question` on `ontoolactivated` order) | [timing repro json](../harness/results/ontoolactivated_timing_experiment.json) | 2026-12-01 |
| `S5` | Imperative WebMCP `executeTool()` async (`100 ms await` + `100 ms` CPU) | `unknown` post-await (drops `ToolExecuteCallback`) | Chrome `158.0.8127.38` (WebMCP flags) | N/A | **0 entries** (`0`) | `TimerHandler:setTimeout` (`100.2 ms` median, `50.1 ms` blocking) | `0.1 ms` from invoke / `0.0 ms` from sync yield / `-201.1 ms` before resolve (`n=20`) | [WICG AIM](https://github.com/WICG/agent-interaction-measurement) / [LoAF](https://w3c.github.io/long-animation-frames/) | `Open question` (async continuation loses WebMCP invoker) | [timing repro json](../harness/results/ontoolactivated_timing_experiment.json) | 2026-12-01 |
| `S6` | Declarative WebMCP `<form toolname toolautosubmit>` sync (195 ms CPU) | `agent` (`webmcp.declarative`) | Chrome `158.0.8127.38` (WebMCP flags) | `true` (`SubmitEvent`, `agentInvoked=true` 20/20) | **0 entries** (`0`) | `FORM#decl-form.onsubmit` (`195.3 ms` median, `145.3 ms` blocking) | `195.2 ms` from invoke / `0.0 ms` from sync return (p95 `0.1 ms`, `0.0-0.1 ms`, `n=20`) | [WebMCP](https://github.com/webmachinelearning/webmcp) / [LoAF](https://w3c.github.io/long-animation-frames/) | `Observed` (`Open question` on LoAF agent signal) | [timing repro json](../harness/results/ontoolactivated_timing_experiment.json) | 2026-12-01 |
| `S1-S6` | Same fixtures on Chrome Stable (default flags) | `Untested` | Chrome Stable | `Untested` | `Untested` | `Untested` | `Untested` | N/A | `Untested (PR welcome)` | N/A | N/A |
| `S1-S6` | Same fixtures on Firefox Nightly | `Untested` | Firefox | `Untested` | `Untested` | `Untested` | `Untested` | N/A | `Untested (PR welcome)` | N/A | N/A |
| `S1-S6` | Same fixtures on Safari / WebKit | `Untested` | WebKit | `Untested` | `Untested` | `Untested` | `Untested` | N/A | `Untested (PR welcome)` | N/A | N/A |

---

## Table B: RUM & Telemetry SDK Behavior

Tracks whether each library counts a scenario in its reported INP metric and whether it emits an explicit `actor` attribute (`human`, `agent`, `automation`, `unknown`).

| Scenario ID | `web-vitals` (`v6.2.3`) | `agent-interaction-timing` (Ref Harness) | OpenTelemetry Browser | Grafana Faro (`@grafana/faro-web-sdk`) | Datadog RUM | Sentry Browser |
|---|---|---|---|---|---|---|
| `S1` Synthetic `dispatchEvent` | INP: No, Actor: none | INP: No, Actor: none (ignored) | `Untested (PR welcome)` | `Untested (PR welcome)` | `Untested (PR welcome)` | `Untested (PR welcome)` |
| `S2` Unattributed trusted click | INP: Yes (`64 ms`), Actor: none | INP: Yes (`64 ms`), Actor: `unknown` (default) | INP: Yes, Actor: none yet ([semconv #35](https://github.com/open-telemetry/semantic-conventions-client-side/issues/35)) | Via ref adapter: `unknown_inp_ms` | `Untested (PR welcome)` | `Untested (PR welcome)` |
| `S3` CDP `Input.dispatchMouseEvent` | INP: Yes (`216 ms`, merged), Actor: none | INP: Yes (`216 ms`), Actor: `automation` (via marker) or `unknown` | INP: Yes (merged), Actor: none yet | Via ref adapter: `automation_inp_ms` | `Untested (PR welcome)` | `Untested (PR welcome)` |
| `S4` Imperative WebMCP sync (`200 ms`) | INP: No (0 entries), Actor: none | LoAF: Yes (`200.2 ms`), Actor: `agent` (`webmcp.imperative`) | INP: No, Actor: none yet | Via ref adapter: `agent_webmcp_loaf_ms` | `Untested (PR welcome)` | `Untested (PR welcome)` |
| `S5` Imperative WebMCP async (`100 ms await` + `100 ms` CPU) | INP: No (0 entries), Actor: none | LoAF: `TimerHandler:setTimeout` (`unknown`, loses WebMCP link) | INP: No, Actor: none yet | `unknown` post-await (needs browser causal ID) | `Untested (PR welcome)` | `Untested (PR welcome)` |
| `S6` Declarative `<form toolautosubmit>` | INP: No (0 entries), Actor: none | LoAF: Yes (`195.3 ms`), Actor: `agent` (`webmcp.declarative`) | INP: No, Actor: none yet | Via ref adapter: `agent_webmcp_loaf_ms` | `Untested (PR welcome)` | `Untested (PR welcome)` |
