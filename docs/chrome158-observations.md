# Chrome 158 Empirical Observations & Open Spec Questions

The original measurements were collected live on **Google Chrome `158.0.8127.38`** (`--enable-features=WebMCPTesting --enable-blink-features=WebMCP,WebMCPTesting,DeclarativeWebMCP`) on December 1, 2026 using `npm run repro` (60 trials across 3 WebMCP variants), `npm run benchmark` (Controls A-E), and `npm run test:wpt` (6/6 tentative WPT subtests).

This document separates **observed browser behavior**, **existing spec references**, and **open questions** for browser and telemetry maintainers.

---

## 1. Observed Behavior vs. Current Specifications

### Observation A: CDP Input Produces Trusted Event Timing Entries
- **Observed:** `Input.dispatchMouseEvent` (`210 ms` click handler) sets `event.isTrusted === true`, emits a `PerformanceEventTiming` entry with a non-zero `interactionId`, and enters `web-vitals` `onINP()` (`216 ms`, `needs-improvement`) alongside an unattributed `64 ms` click.
- **Spec reference:** This matches the [Event Timing specification](https://w3c.github.io/event-timing/) and [UI Events](https://w3c.github.io/uievents/) by design. `isTrusted` indicates UA-dispatched input rather than distinguishing a human from browser automation (also noted in [webmachinelearning/webmcp#365](https://github.com/webmachinelearning/webmcp/issues/365)).
- **Implication for RUM:** A page script cannot reliably claim an unattributed `isTrusted === true` click came from a person. Until browsers expose native origination, RUM SDKs should default unattributed Event Timing entries to `actor = "unknown"` and report attribution coverage alongside every metric.

### Observation B: Imperative and Declarative WebMCP Tool Calls Produce Zero Event Timing Entries
- **Observed:** Across **60/60 trials** (`20` imperative sync, `20` imperative async, `20` declarative `<form toolautosubmit>`), `PerformanceEventTiming` emitted **0 entries** with `interactionId > 0`, and `web-vitals` `onINP()` did not change.
- **Spec reference:** This matches Event Timing by design because `document.modelContext.executeTool()` and declarative form auto-submission do not dispatch pointer or keyboard input events.
- **Implication for RUM:** A tool can delay a separate click that does enter INP. In the December 2 run on Chrome `158.0.8127.91`, median INP for CDP clicks rose from `24 ms` when idle to `248 ms` during a synchronous tool. The click's longest script was `ToolExecuteCallback`. Control C also produced that invoker when page JavaScript called `executeTool()`. Both observations identify the execution path and leave the click's caller unattributed without a separate signal. [Concurrent click measurements](../harness/results/concurrent_inp_tax.json) · [Control C](../harness/results/chrome158_empirical_report.json)

### Observation C: `document.modelContext.ontoolactivated` Fires Immediately After Synchronous Handler Return (`0.0 ms` Median Delta)
- **Observed (`n = 20` per variant via `npm run repro`):**
  - **Imperative sync (`200 ms` CPU):** `handlerEntry` median `0.1 ms`, `handlerSyncReturn` median `200.1 ms`, `toolactivated.timeStamp` median **`200.1 ms`**, `listenerEntry - handlerSyncReturn` median **`0.0 ms`** (p95 `0.1 ms`, range `0.0-0.1 ms`).
  - **Declarative `<form toolautosubmit>` (`195 ms` CPU):** `handlerEntry` median `0.2 ms`, `handlerSyncReturn` median `195.2 ms`, `toolactivated.timeStamp` median **`195.2 ms`**, `listenerEntry - handlerSyncReturn` median **`0.0 ms`** (p95 `0.1 ms`, range `0.0-0.1 ms`). `SubmitEvent.agentInvoked === true` in `20/20` trials.
  - **Imperative async (`100 ms await` + `100 ms` CPU):** `handlerEntry` median `0.1 ms`, synchronous yield median `0.1 ms`, `toolactivated.timeStamp` median **`0.1 ms`** (`0.0 ms` after sync yield, **`-201.1 ms` before the tool Promise resolves** at `201.2 ms`).
- **Open question:** Is `ontoolactivated` intended to fire after the handler's synchronous return (meaning a synchronous long task finishes before the activation event fires), or should activation timing expose the dispatch start timestamp before handler entry?

### Observation D: Async WebMCP Continuations Lose `"ToolExecuteCallback"` in LoAF
- **Observed (`n = 20` via `npm run repro`):**
  - On synchronous imperative `executeTool()`, LoAF records `scripts[0].invoker === "ToolExecuteCallback"` (`200.2 ms` median duration, `150.2 ms` blocking).
  - On declarative `<form toolautosubmit>`, LoAF records `scripts[0].invoker === "FORM#decl-form.onsubmit"` (`195.3 ms` median duration, `145.3 ms` blocking) with no agent marker inside the LoAF entry itself.
  - On async imperative `executeTool()` (`100 ms await` followed by `100 ms` CPU), the post-`await` long frame records `scripts[0].invoker === "TimerHandler:setTimeout"` (`100.2 ms` median duration, `50.1 ms` blocking) with **no `"ToolExecuteCallback"` invoker**.
- **Spec reference:** This matches how [Long Animation Frames](https://w3c.github.io/long-animation-frames/) attributes individual script entry points today without cross-async-boundary task propagation.
- **Open question:** Because real-world WebMCP tools commonly `await` network or state work before rendering UI updates, should browser-established causal attribution (as discussed in [WICG/agent-interaction-measurement](https://github.com/WICG/agent-interaction-measurement)) propagate an origin-scoped agent interaction token across async continuations into LoAF and paint entries?

---

## 2. Proposed 4-Value Canonical Actor Taxonomy (OpenTelemetry Browser Draft)

For downstream RUM and OpenTelemetry Browser semantic conventions (as a clean follow-up after [semantic-conventions-client-side#35](https://github.com/open-telemetry/semantic-conventions-client-side/issues/35) and [opentelemetry-browser#486](https://github.com/open-telemetry/opentelemetry-browser/pull/486)):

| Attribute | Type | Values | Notes |
|---|---|---|---|
| `browser.interaction.actor` | string | `human`, `agent`, `automation`, `unknown` | Default is `unknown`. An `agent` label requires a native signal bound to the interaction. |
| `browser.interaction.actor.provenance` | string | `native-browser-signal`, `correlation-marker`, `controlled-harness`, `unattributed` | Allows dashboards to report attribution coverage honestly beside every metric. |
| `browser.agent.tool.name` | string (opt-in) | Registered tool name | Never record tool arguments, descriptions, results, or user text. |
| `browser.agent.loaf.blocking_duration` | double (opt-in) | Milliseconds | Recorded only when LoAF and causal attribution are both available. |

---

## 3. Open Questions for Spec & Browser Maintainers

1. **Event Timing boundary:** Should INP remain scoped to pointer, tap, and keyboard interactions, while WebMCP and agent turns emit separate origin-scoped interaction timing entries?
2. **`ontoolactivated` timestamp semantics:** In Chrome 158, `ontoolactivated` fires `0.0 ms` after synchronous handler return (`200.1 ms` after invocation on a `200 ms` sync tool, `0.1 ms` on an async tool). Is that firing point intended, and which timestamp should RUM tools treat as tool start?
3. **Async LoAF attribution:** Since post-`await` tool work loses `"ToolExecuteCallback"` in LoAF and declarative `<form toolautosubmit>` emits a normal `.onsubmit` invoker, is browser-managed causal propagation into LoAF the smallest missing link?
4. **Trusted automation input:** When a browser automation client dispatches trusted input (`isTrusted === true`), should Event Timing keep emitting it with a browser-established origination field, or keep automation outside Event Timing interactions?
