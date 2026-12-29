# agent-interaction-timing

A WebMCP tool can hold the main thread for 200 ms without producing an Event Timing interaction. This library records tool callbacks alongside Event Timing and long animation frames. The experiments below let you repeat the measurements and check which signals a browser exposes.

**Interactive Trace Viewer:** [adityareddy.dev/agent-interaction-timing](https://adityareddy.dev/agent-interaction-timing/)

**`"tool-call"` entries:** [What they show on five public sites](https://adityareddy.dev/agent-interaction-timing/tool-call/) · [My draft of the entry](https://github.com/WICG/agent-interaction-measurement/pull/5) · [Tests and a Chromium patch](harness/tool-call/README.md) · [A script that adds the entry today](#tool-calls)

## Try the library locally

From a checkout with Node 22.13 or later, run `npm ci`, `npm run build` and `npm pack`. Install the resulting tarball in your app with `npm install /path/to/agent-interaction-timing-0.3.0.tgz`. In your browser bundle, start the observer before registering tools.

```js
import { AgentInteractionTiming } from 'agent-interaction-timing';

const timing = new AgentInteractionTiming({
  onRecord({ name, attributes }) {
    console.log(name, attributes['browser.web_vital.value'], attributes['browser.interaction.actor']);
  },
});
timing.start();
// Register tools and run the interaction you want to measure.
// When collection ends, call timing.stop() and inspect timing.getSummary().
```

For INP reports, pass `timing.start({ onINP })` with `onINP` from your own installation of `web-vitals/attribution`. The [Faro adapter](packages/agent-interaction-timing/src/faro-adapter.mjs) exports `attachFaroAdapter` from `agent-interaction-timing/faro`. It returns a function that detaches the adapter. Each module ships TypeScript declarations. CommonJS callers on Node 22.13+ can use `require('agent-interaction-timing')` to load the same ES module.

The observer retains records for the lifetime of the instance. A restart preserves the summary and ignores buffered events it has already seen. Multiple entries can share an interaction ID. Coverage counts records, including unknown callers.

## Measure the cost of observing a tool

```sh
CHROME_BIN=/path/to/chrome-162 npm run benchmark:tool-call -- /tmp/ait-results
```

The [benchmark](harness/benchmark-tool-call.mjs) uses local pages in Chrome for Testing `162.0.8245.0` with WebMCP v2. Each of 12 pairs alternates which page runs first. One page uses the observer and the other calls the same tools directly. After 32 warmup calls per page, each page makes 256 calls in the order `lookup`, `empty`, `lookup`, `reject`, repeated 64 times. The empty result fulfils the callback and the rejection throws.

The run fails if a result, callback sequence, record count, tool name, status or unknown caller check differs. The two reports, `tool-call-benchmark.json` and `tool-call-benchmark.md`, give each batch time and the median of the paired differences per call. Caller time includes the work during the batch and excludes setup and final observer draining. Timing varies with machine load. Keep the raw pairs, including negative differences.

For research use, cite [the software](CITATION.cff) and record the commit, browser build and flags. [Changelog](CHANGELOG.md) · [Contributing and support](CONTRIBUTING.md)

![agent-interaction-timing Chrome 158 workbench](harness/results/demo_dashboard_live.png)

## Replays · December 11, 2026

| Experiment and trace | Command after `npm ci` |
| --- | --- |
| [React flight search · CDP and webmcpx](harness/flight-discovery.md) | `npm run repro:flight -- flight-trial` |
| [WebDriver BiDi and CDP](harness/host-comparison.md) | `CHROMEDRIVER_BIN=/path/to/chromedriver npm run repro:host -- --trials=3 --out trials.json` |
| [Reload, BFCache and delayed outcomes](harness/interaction-lifecycle.md) | `npm run repro:lifecycle` |
| [Registration bursts and iframe removal](harness/change-bursts.md) | `npm run repro:changes` |
| [webmcpx route and blocked refresh tests](harness/catalog-refresh/README.md) | `bash harness/catalog-refresh/replay.sh refresh-trial` |
| [Cancellation after name reuse](harness/registration-reuse.md) | `npm run repro:reuse` |
| [Simulated attendance and takeover](harness/attendance.md) | `npm run repro:attendance` |
| [Fixed, dynamic and deferred catalogs](harness/catalog.md) | `npm run repro:catalog` |
| [Saved CDP names and registration IDs](harness/retained-reference.md) | `node harness/run-retained-reference.mjs` |
| [Prompt API stream delivery, synthetic clock](harness/streaming/README.md) | `bash harness/streaming/replay.sh timed-streams` |
| [WebMCP callback and reconstructed tool span](harness/tool-spans/README.md) | `bash harness/tool-spans/replay.sh` |
| [`"tool-call"` entries, web platform tests](harness/tool-call/README.md) | `npm run test:tool-call` |
| Top-level harness tests with flight builds | `FLIGHT_BUILDS=flight-trial npm run test:replays` |

## Key Empirical Findings on Chrome `158` (`158.0.8127.38` / `158.0.8127.91`, `n = 20` per variant)

Measured December 1 to 2, 2026 with `--enable-features=WebMCPTesting --enable-blink-features=WebMCP,WebMCPTesting,DeclarativeWebMCP` (`npm run repro` -> [ontoolactivated_timing_experiment.json](harness/results/ontoolactivated_timing_experiment.json), `npm run repro:async` -> [async_boundary_experiment.json](harness/results/async_boundary_experiment.json), `npm run benchmark` -> [chrome158_empirical_report.json](harness/results/chrome158_empirical_report.json)):

| Path (`Chrome 158.0.8127.91`) | `EventTiming` (delivered / `interactionId > 0`) | `LoAF` Script Invoker | `ontoolactivated` Timing (`n = 20` median) | Observation Summary |
|---|---|---|---|---|
| **Synthetic `dispatchEvent('click')`** (`210 ms`) | 0 / 0 entries | `BUTTON#btn-slow-promo.onclick` | N/A | `isTrusted = false`, excluded by Event Timing (matches spec). |
| **Unmarked CDP click** (`55 ms` / matched `210 ms`) | 1 entry (`64 ms` / `216 ms`) | Sub-blocking / click handler | N/A | Labeled `actor = unknown` by default (headless runs test CDP, never assumed human). |
| **Matched marked CDP click** (`210 ms`) | 1 entry (`208 ms`) | Standard click handler | N/A | `isTrusted = true` for both marked and unmarked CDP clicks. The saved INP remained at the earlier unmarked click's `216 ms`. |
| **Page-script imperative `executeTool()` sync** (`200 ms`) | **0 / 0 entries** (0/20) | `ToolExecuteCallback` (`200.2 ms` dur, `150.1 ms` blk) | **`200.1 ms` from invoke** (`0.0 ms` after sync return, p95 `0.1 ms`) | Invisible to Event Timing/INP; `ToolExecuteCallback` identifies the WebMCP path even from page JS. |
| **Imperative `executeTool()` async** (`100 ms await` + `100 ms` CPU) | **0 / 0 entries** (0/20) | **`TimerHandler:setTimeout`** (`100.2 ms` dur, `50.2 ms` blk) | **`0.1 ms` from invoke** (`0.0 ms` after sync yield, `-202.1 ms` before resolve) | **Async continuation loses `"ToolExecuteCallback"` in LoAF**, leaving no browser-established WebMCP link. |
| **Declarative `<form toolautosubmit>` sync** (`195 ms`) | **0 / 0 entries** (0/20) | `FORM#decl-form.onsubmit` (`195.3 ms` dur, `145.3 ms` blk) | **`195.2 ms` from invoke** (`0.0 ms` after sync return, p95 `0.1 ms`) | `SubmitEvent.agentInvoked === true` (20/20), but LoAF entry carries no agent marker. |

### Concurrent INP Tax (`npm run repro:inp-tax`)

The harness sends CDP clicks to the same `20 ms` button in Chrome `158.0.8127.91`. It runs `web-vitals/attribution`. A local function reproduces the INP attribute mapping from OTel Browser `0.13.0` (`@opentelemetry/browser-instrumentation`). Across five trials per scenario, median INP rose from **24 ms** when idle to **248 ms** during a `260 ms` WebMCP tool. Median input delay rose from `0.3 ms` to `224.7 ms` for the synchronous tool and `225.2 ms` for the async tool. The longest script was `ToolExecuteCallback` for the synchronous tool and `TimerHandler:setTimeout` after `await`. [Saved CDP click measurements](harness/results/concurrent_inp_tax.json)

### Live Production WebMCP Probe & 12-Site Census (`npm run repro:prod`, `npm run repro:census`)

Read-only Chrome `158.0.8127.91` probe on `craftquantities.com` ([production_craftquantities_probe.json](harness/results/production_craftquantities_probe.json), linked on [webmcp #402](https://github.com/webmachinelearning/webmcp/issues/402#issuecomment-7358140497)): on `/calculators/materials-quantities/concrete-calculator/`, `window.load` finished at `754.2 ms`, Wave 1 registered `8` tools at `881.4 ms`, and Wave 2 settled all `19` page tools at `1,492.9 ms`. Read-only production calls (`get_citation` `116.1 ms`, `get_my_project_summary` `472.1 ms`) emitted `0` Event Timing entries while `ontoolactivated` fired `115.7 ms` and `467.6 ms` before promise resolution. On December 3, `@Axelima` independently replicated these measurements across `90` page kinds (`270` cold loads, ~`400` read-only tool calls, `0` Event Timing entries) and shipped a live fix reducing post-resolve registration races from `36/42` to `1/42` and calculator-to-calculator navigation from `8 s` failure (`3/3`) to ~`0.2 s` ([reply](https://github.com/webmachinelearning/webmcp/issues/402#issuecomment-7374115335)).

Expanding the read-only probe to **12 live public WebMCP pages** (`npm run repro:census` -> [webmcp_live_census.json](harness/results/webmcp_live_census.json): `craftquantities.com` x2, `webperf-snippets.net`, 5 official `GoogleChromeLabs/webmcp-tools` demos, `webmcp-flight-demo.netlify.app` x2, `h3manth.com/ai/webmcp/`, and `demo.openforagents.com`): all 12 loaded `HTTP 200` and 10 registered live tools in Chrome `158` via `WebMCP.toolsAdded`. Four read-only invocations across three independent production/WordPress stacks (`craftquantities.com` `get_my_project_summary` `323.3 ms` / `-316.3 ms`, `get_calculator_method` `8.9 ms` / `-2.8 ms`, `webperf-snippets.net` `list_snippets` `373.4 ms` / `-373.4 ms`, and `demo.openforagents.com` `get_site_info_api` `807.9 ms` / `-799.6 ms`) all emitted **`0` Event Timing entries**. Legacy `navigator.modelContext` regex detection matched only `3/12` pages (`1/10` working Chrome 158 pages), whereas checking declarative `<form toolname>` plus `document.modelContext`, optional chaining, and `window.toolManager` detected `12/12`.

### Chromium `158` vs `159` `ModelContext` LoAF Regression (`npm run repro:loaf-159`)

Running `50` live trials (`N = 5` per cell, [chromium159_loaf_regression.json](harness/results/chromium159_loaf_regression.json)) comparing Chrome `158.0.8127.91` against Chromium `159.0.8154.6` under `--enable-features=WebMCPTesting --enable-experimental-web-platform-features` reproduces a Blink regression introduced by Chromium commit [`c4c0950cf8`](https://github.com/chromium/chromium/commit/c4c0950cf8) (still present on Chromium `main` at `4f7a0a5aee7f`, filed as [Chromium issue 593642231](https://issues.chromium.org/issues/593642231)):

- **Non-rendering `document.modelContext.executeTool()` (`300 ms` CPU, no DOM change):** Chrome `158` emits `5/5` `ToolExecuteCallback` LoAFs (`300.2 ms` median, `250.2 ms` `blockingDuration`, `renderStart: 0`). Chromium `159` drops LoAF completely (`0/5`) while `longtask` still fires (`5/5` at `300 ms`).
- **DOM-updating `document.modelContext.executeTool()` (`300 ms` CPU + DOM change):** Chromium `159` emits `5/5` `ToolExecuteCallback` LoAFs (`300.6 ms` median, `renderStart: 663.2 ms`), but reports `blockingDuration: 0` in `5/5` runs (vs `250.5 ms` in Chrome `158`).
- **DevTools CDP `WebMCP.invokeTool` control:** Posts explicitly to `TaskType::kInternalInspector` (`local_frame_mojo_handler.cc:1072`) and still emits `5/5` full `ToolExecuteCallback` LoAFs (`250.1` / `250.7 ms` `blockingDuration`) in Chromium `159`. See [docs/blink-task-attribution-audit.md](docs/blink-task-attribution-audit.md#3-chromium-159-to-main-regression-navigation-associated-modelcontext-drops-non-rendering-loafs-and-zeroes-blockingduration).

### Chromium `159` `waitForToolsUntil()` Lifecycle Benchmark (`npm run repro:wait-for-tools`)

Measured on live Chromium `159.0.8154.6` with `--enable-features=WebMCP,WebMCPTesting,WebMCPWaitForToolsUntil --enable-experimental-web-platform-features` ([wait_for_tools_until_benchmark.json](harness/results/wait_for_tools_until_benchmark.json), `N = 5` trials):

- **Hold activation verified:** Rejected holds settle with `0` console warnings, while an unsettled hold triggers Blink's exact `10 s` console warning at `10,005.37 ms`.
- **Discovery still leaks partial/stale lists to page & CDP callers:** With an inline head-stub `waitForToolsUntil(promise)` active before `DOMContentLoaded`, `document.modelContext.getTools()` returned `0` at `DCL`, `0` at `load`, partial Wave 1 (`2/5` tools) while the hold was still pending (`5/5`), and `5` after settle, while CDP `WebMCP.toolsAdded` emitted both waves immediately (`5/5`).
- **Post-settle UI paint gap remains after `waitForToolsUntil()` resolves:** On a `search_flights` -> `list_flights` SPA transition, `ontoolactivated` fired `-92.2 ms` median before async resolve (`0` Event Timing entries across all `15` calls), and calling `list_flights` right after `waitForToolsUntil` settled and `search_flights` resolved returned `0` visible rows (`5/5`) across a `105.5 ms` median (`101.8–107.4 ms`) post-settle DOM paint gap before returning all `12` visible rows (`5/5`).

### Cross-Engine Event Timing Reporting Order & Blocked-Pan Matrix (`npm run repro:event-timing-order`)

Measured December 4, 2026 across **Chromium `159.0.8154.6`**, **Firefox `157.0`**, and **WebKit `27.2`** ([event_timing_order_and_pan.json](harness/results/event_timing_order_and_pan.json)):

- **`w3c/event-timing#164` (`held-key`):** Chromium `159.0.8154.6` (`cbAt: 156.6 ms`, IDs `8219`, `8226`, `8233`) and Firefox `157.0` (`cbAt: 188 ms`, IDs `6928`, `6935`, `6942`) deliver `keydown 'a'` immediately while `'a'` stays held with `interactionId`s in dispatch order. WebKit `27.2` holds `keydown 'a'` `412 ms` until `keyup 'a'` (`cbAt: 477 ms`, same batch `5`) and assigns IDs on release out of dispatch order (`click: 3001`, `'b': 3008`, `'a': 3015`).
- **`w3c/event-timing#164` (`held-pointer`):** Both Chromium `159.0.8154.6` (`485.4 ms`, `333.8 ms` after `keyup 'k'`) and Firefox `157.0` (`448 ms`, `312 ms` after `keyup 'k'`) head-of-line block completed `'k'` entries behind pending `pointerdown` until `pointerup`. WebKit `27.2` delivers `'k'` immediately at `161 ms` while the pointer stays held and buffers only `pointerdown` until `453 ms`.
- **`w3c/event-timing#169` (`blocked-pan` vs `idle-pan`, `N = 5` trials each on Chromium `159.0.8154.6`, passive listeners + `touch-action: pan-y` + `350 ms` busy task):** All `5/5` `idle-pan` trials scrolled, fired `pointercancel`, and kept `interactionId: 0` (`24 ms` median duration, vs `5/5` nonzero `interactionId` on `idle-tap`). All `5/5` `blocked-pan` trials also scrolled (`scrollMoved: 5/5`) yet fired `0/5` `pointercancel`, received nonzero `interactionId`s (`5/5`), and reported `304 ms` duration (`287.7 ms` median `inputDelay`, `0.1 ms` `processing`). Switching to `processingEnd - startTime` still leaves `287.9 ms` median (`287.4–288.4 ms`).

### Event Timing `#169` Scroll-Start Signals (`npm run repro:scroll-start-169`)

Measured December 5, 2026 on **Chrome `158.0.8127.108`** and **Chromium `159.0.8154.6`** (`N = 5` per cell, two listener variants: pointer-only and pointer plus passive touch listeners, [scroll_start_signals_169.json](harness/results/scroll_start_signals_169.json)). Asks which page-observable signals show that a composited scroll started before `pointerdown` was dispatched:

- **`blocked-pan` never fires `pointercancel`:** In every `blocked-pan` trial on both browsers and both variants (`10/10` per browser, `20/20` total), the trusted sequence is `pointerdown > pointerup` (plus `touchstart`/`touchend` when touch listeners exist), with no `pointercancel` and no `click`. `idle-pan` fires `pointerdown > pointercancel` (`20/20`) and `blocked-tap` fires `pointerdown > pointerup > click` (`20/20`).
- **The scroll had already happened, but the page cannot see it at dispatch:** `window.scrollY` read inside the `pointerdown` and `pointerup` listeners is `0` in every `blocked-pan` trial, yet the first `scroll` event after the task already reports `scrollY` of `394–400 px` (vs `30 px` on `idle-pan`), and the page ends at `1,370–1,460 px`.
- **`event.timeStamp` carries the input time, not the scroll start:** `pointerdown.timeStamp` matches the Event Timing `startTime` in every blocked trial. `pointerdown` and `pointerup` dispatch within `0.0–2.5 ms` of each other after the task, while `pointerup.timeStamp - pointerdown.timeStamp` is `106.9–109.0 ms` (the swipe length) vs `16.9–19.0 ms` on `blocked-tap`. Both events share one nonzero `interactionId`, and `pointerdown` reports `288 ms` duration.
- **Touch-only signals do not separate the cases:** With passive touch listeners, `touchstart.cancelable` is `false` in all three cases.

### Long Animation Frames `#52` `navigationId` Capture Timing (`npm run repro:loaf-nav-id`)

Measured December 5, 2026 on **Chrome `158.0.8127.108`** and **Chromium `159.0.8154.6`** (`N = 5` trials per case per browser, `40` total trials, `--enable-blink-features=SoftNavigationHeuristics --enable-experimental-web-platform-features`, [loaf_navigation_id_52.json](harness/results/loaf_navigation_id_52.json)) for [`w3c/long-animation-frames#52`](https://github.com/w3c/long-animation-frames/issues/52):

- **Pre-navigation presentation race (`prenav-presentation-race`, `10/10` across both browsers):** Frame 1 burns `75 ms`, inserts `<section elementtiming="case3-hero">`, and paints under `nav0` with no `history.pushState()` yet. A post-`requestAnimationFrame` `MessageChannel` task calls `history.pushState()` between Frame 1's `paintTime` and `presentationTime`. On the exact same Frame 1 `paintTime`, `click` Event Timing (`10/10`) and `PerformanceElementTiming` (`10/10`, using the `paint_timing.cc:375-377` snapshot) stay on `nav0`, while `PerformanceLongAnimationFrameTiming` and its `BUTTON#btn-case3.onclick` `PerformanceScriptTiming` jump to `nav1` (`10/10`), because `paint_timing.cc:529` and `:636` omit `navigation_id` when calling `WindowPerformance::QueueLongAnimationFrameTiming` (`window_performance.cc:1419` reads live `NavigationId().web_exposed_id` at presentation flush).
- **Same-frame soft navigation (`same-frame-soft-nav`, `10/10`):** A click listener that burns `75 ms`, mounts DOM, and calls `pushState()` splits `click` Event Timing (`nav0`, `10/10`) from the enclosing LoAF and `BUTTON#btn-case1.onclick` script (`nav1`, `10/10`).
- **Mid-frame `pushState()` (`mid-frame-late-pushstate`, `10/10`):** After Frame 1 paints under `nav0`, `script1` (`TimerHandler:setTimeout`) starts under `nav0`, calls `pushState()`, and `script2` (`FrameRequestCallback`) runs under `nav1` in the same frame. Both scripts and the LoAF entry receive `nav1` (`10/10`).
- **Same-origin iframe descendant script (`same-origin-iframe-script`, `10/10`):** A child-defined `requestAnimationFrame` callback (`windowAttribution: "descendant"`) inside a same-origin iframe with its own distinct `navigationId` receives the top-level LoAF's `nav1` (`10/10`, `0/10` child `navigationId`) via `performance_long_animation_frame_timing.cc:115-117`.

### Live CDP `WebMCP` <-> `devtools.timeline` Correlator (`npm run repro:cdp-correlate`)

Running real browser-initiated `WebMCP.invokeTool` alongside `Tracing.start` (`devtools.timeline`) on Chrome `158.0.8127.91` ([cdp_webmcp_correlator.json](harness/results/cdp_webmcp_correlator.json), 6 cases at `120 ms` CPU) confirmed two live trace facts:

- **Zero `invocationId` in `devtools.timeline` (`0 / 6`):** Chrome's CDP `WebMCP` domain assigns a unique `invocationId` to every invocation (`WebMCP.toolInvoked` / `WebMCP.toolResponded`), yet `AnimationFrame::Script::Execute` in `devtools.timeline` never carries it. Declarative `<form toolname toolautosubmit>` appears as `FORM#decl-form.onsubmit`, and all `4/4` async schedulers drop `ToolExecuteCallback`.
- **Sync `WebMCP.toolInvoked -> toolResponded` IPC skew (`0.09–0.22 ms` for `120 ms` sync tools):** For synchronous imperative (`imp_sync_120`: `124.06 ms` call-to-response) and declarative (`decl_sync_120`: `123.99 ms`) tools, `WebMCP.toolInvoked` is flushed right before `WebMCP.toolResponded` (`0.22 ms` and `0.09 ms` apart), meaning harnesses measuring `toolResponded - toolInvoked` under-report synchronous `120 ms` tools as sub-millisecond.

### Async-Boundary & Concurrency Matrix (`npm run repro:async`, 50 trials on Chrome `158.0.8127.91`)

Same-task microtasks (`sync_execute`, `await Promise.resolve()`, `queueMicrotask`) keep `ToolExecuteCallback` in `15/15` trials (`120.3`/`120.2 ms` median LoAF, `70.2`/`70.1 ms` blocking). Every macrotask or scheduler boundary (`setTimeout` callback body, `await setTimeout`, `scheduler.postTask`, pure `MessageChannel`, `requestAnimationFrame`, and a cross-resolved external Promise) drops `ToolExecuteCallback` in `0/30` trials into generic invokers (`TimerHandler:setTimeout`, `SchedulerPostTaskCallback`, `MessagePort.onmessage`, `FrameRequestCallback`). An overlapping unrelated page timer (`overlap_unrelated_timer`) does not inherit `ToolExecuteCallback` (`0/5`). All `50` trials emitted `0` delivered Event Timing entries (even with `interactionId === 0`). See [docs/blink-task-attribution-audit.md](docs/blink-task-attribution-audit.md) for the exact Chromium `158` 5-scheduler C++ audit and minimal trace-only patch sketch.

Read the full breakdown of observed behavior, spec anchors, and open questions in [docs/chrome158-observations.md](docs/chrome158-observations.md), and see the dated cross-browser and RUM SDK tables in [docs/compatibility-matrix.md](docs/compatibility-matrix.md).

## Canonical 4-Value Actor Model

Because CDP clicks set `isTrusted === true` and enter Event Timing, client-side instrumentation cannot prove a click came from a person without a browser-established signal. The reference instrumentation uses four canonical actor values with **`unknown` as the strict default**:

- `human` (only when explicitly established by a native browser signal or controlled test harness)
- `agent` (only when a native browser signal identifies an agent as the caller of that specific interaction)
- `automation` (explicit automation/CDP correlation marker)
- `unknown` (strict default for all unattributed Event Timing and LoAF entries)

`ToolExecuteCallback` identifies the WebMCP execution path, including calls from page JavaScript. `SubmitEvent.agentInvoked` describes a form submission. Neither supplies the caller of an INP click.

Every summary also reports `attributionCoverage` (`attributed`, `unknown`, `coveragePct`) so dashboards never hide unattributed traffic.

## Tool calls

[Agent Interaction Measurement](https://github.com/WICG/agent-interaction-measurement) proposes a `"tool-call"` performance entry for WebMCP. In [my draft](https://github.com/WICG/agent-interaction-measurement/pull/5), a finished call to a tool that a script registered gets one. No browser has the entry yet. `packages/agent-interaction-timing/src/tool-call.mjs` adds it from page script:

```js
import { installToolCallTiming } from 'agent-interaction-timing/tool-call';

installToolCallTiming();
new PerformanceObserver(list => {
  for (const call of list.getEntries()) console.log(call.name, call.status, call.duration);
}).observe({ type: 'tool-call', buffered: true });
```

`agent-interaction-timing/tool-call.js` resolves to `packages/agent-interaction-timing/dist/tool-call.js`, a classic script that installs itself. It works with `window.toolManager` and with the older `document.modelContext`. If the browser has the entry, it changes nothing.

It replaces `registerTool()` and `PerformanceObserver`, so it has to run before the page registers its tools and before other scripts create observers. If the page gets WebMCP from an origin trial token or a polyfill, that has to come first. Each frame needs its own copy.

This is where it differs from an entry that the browser adds:

- It doesn't know who made a call. `caller` is always `"unknown"` and `callerOrigin` is `null`.
- It never hears about input that the browser couldn't read, so `status` is never `"invalid-input"`.
- It doesn't see calls to tools that an extension's content script registered.
- An observer of `"tool-call"` and other types gets the tool calls in callbacks of their own.
- A tool's result is serialized twice, once here and once by the browser.
- If a tool returns a `SharedArrayBuffer` or a `WebAssembly.Module`, `status` is `"success"`. Chrome [can't pass those on yet](https://crbug.com/599870740), so the caller gets an error.
- Long animation frames can't name a tool's callback or its file any more, because the browser now calls this script instead.

Calls to declarative tools get no entry either way. The draft leaves them out for now.

`AgentInteractionTiming` records each entry as `browser.agent.tool_call`, or `browser.agent.tool_cancel` if the call was cancelled.

## Quick Start & Reproducibility

Use Node 22.13 or later. Set `CHROME_BIN` to the build for each experiment. The original controls use Chrome 158 and the new observer tests use Chrome 162.

```bash
npm ci
npm run build
npm run typecheck       # Strict consumer checks with both web-vitals entry points
npm run test:package    # Pack, install offline, load from ESM and CommonJS, compile both consumers
npm test                # Unit tests (4-value actor model + OTel #486 actor draft + experimental consent checks)
CHROME_BIN=/path/to/chrome npm test # Also runs the tool-call tests in a headless Chrome 162 or later
npm run build:tool-call # Writes packages/agent-interaction-timing/dist/tool-call.js
npm run test:wpt        # Runs 3 local Chrome 158 harness files (7 subtests)
npm run repro           # Runs 60 live Chrome 158 trials (20x sync, 20x async, 20x declarative) -> JSON trace
npm run repro:async     # Runs 50 live Chrome 158 trials across 10 async-boundary and concurrency cases -> JSON trace
npm run repro:inp-tax   # Measures CDP click INP (24 ms -> 248 ms) with web-vitals and the reproduced OTel 0.13.0 mapping
npm run repro:prod          # Runs read-only production WebMCP probe on craftquantities.com -> JSON trace
npm run repro:census        # Runs 12-site live public WebMCP census on Chrome 158 -> webmcp_live_census.json
npm run repro:cdp-correlate # Runs real CDP WebMCP.invokeTool + devtools.timeline correlator -> JSON trace
npm run repro:loaf-159      # Runs 50-trial Chrome 158 vs Chromium 159 ModelContext LoAF regression check -> JSON trace
npm run repro:wait-for-tools # Runs Chromium 159 waitForToolsUntil() hydration, SPA paint-gap, and 10 s warning benchmark -> JSON trace
npm run repro:event-timing-order # Runs 3-engine Event Timing #164 reporting-order and Chromium 159 #169 blocked-pan benchmark -> JSON trace
npm run repro:scroll-start-169   # Records pointer/touch/scroll sequences, scrollY at dispatch, and timeStamps for #169 on Chrome 158 and Chromium 159 -> JSON trace
npm run repro:loaf-nav-id        # Measures LoAF & PerformanceScriptTiming navigationId capture timing across soft navigations for #52 on Chrome 158 and Chromium 159 -> JSON trace
npm run repro:browsers  # Runs cross-engine sweep across Chrome 158 default, Firefox 157 (Gecko), and WebKit 27.2
npm run repro:softnavs  # Compares web-vitals 6.2.3, OTel Browser #512, Faro #2370 current & guarded across 3 engines
npm run replay:inp      # Replays web-vitals v6.2.3 vs main (#810/#815/#816/#817/#822) on saved INP attribution traces
AIT_RESULTS_DIR=/tmp/ait-158 npm run benchmark # Controls A-E in Chrome 158, preserving saved results
npm run demo            # Serves interactive workbench at http://127.0.0.1:4158/
```

Upstream WebMCP tests cover declarative `agentInvoked`, the `toolactivated` lifecycle, and `NotFoundError` for stale tool handles over HTTPS. See the [upstream WebMCP suite](https://github.com/web-platform-tests/wpt/tree/master/webmcp). The upstream PR for [w3c/event-timing#171](https://github.com/w3c/event-timing/issues/171) is [web-platform-tests/wpt#63735](https://github.com/web-platform-tests/wpt/pull/63735).

## Cross-Engine Summary (Measured Dec 1, 2026)

Running `npm run repro:browsers` ([cross_browser_matrix.json](harness/results/cross_browser_matrix.json)) and `npm run repro:softnavs` ([soft_nav_comparison.json](harness/results/soft_nav_comparison.json)) across Blink, Gecko, and WebKit confirmed three interop facts:

- **Chrome 158, Firefox 157, and WebKit 27.2** each recorded a trusted `208 ms` Event Timing entry for the automated click with a `210 ms` handler. Firefox and WebKit also reported `208 ms` INP in `web-vitals`. Chrome's saved INP sequence recorded only the earlier `72 ms` click. All three excluded the synthetic `dispatchEvent('click')` from Event Timing.
- **Only Chromium ships Long Animation Frames (`LoAF`) today** (`Firefox 157.0` and `WebKit 27.2` report `supportsLoaf = false`), meaning LoAF-only attribution cannot serve as a cross-browser substitute for native interaction origination.
- **Soft Navigations cross-SDK guard divergence (`reportSoftNavs: true`):** On Chrome 158 (`--enable-features=SoftNavigationHeuristics`), `web-vitals` 6.2.3 emits real soft-navigation LCP/FCP/CLS for `/checkout-route`. On Firefox 157 and WebKit 27.2 (no `soft-navigation` API), `web-vitals` returns `navigationId: 0` and keeps `navigationURL` on the initial landing URL after `history.pushState`. Guarding both fields (as in OpenTelemetry Browser `#512`) emits `0` placeholder zeros and `0` stale URLs; omitting those guards (as in Grafana Faro `#2370`) emits `navigation_id: "0"` and stale landing URLs on every non-Chromium measurement.

## Repository Layout

- `docs/compatibility-matrix.md` - Living two-table matrix (Table A: Browser Behavior, Table B: RUM SDK Behavior). One row per PR with reproducible JSON trace.
- `docs/chrome158-observations.md` - Observed Chrome 158 behavior, spec references, and open questions.
- `harness/run-timing-repro.mjs` - 60-trial (`n = 20 x 3`) sync vs. async vs. declarative `ontoolactivated` and LoAF timing repro (`npm run repro`).
- `harness/run-cross-browser-matrix.mjs` - Cross-engine Blink / Gecko / WebKit Event Timing and LoAF sweep (`npm run repro:browsers`).
- `harness/run-soft-nav-fixture.mjs` - 3-engine Soft Navigations cross-SDK comparison fixture with before/after guard verification (`npm run repro:softnavs`).
- `harness/replay-web-vitals-attribution.mjs` - Reusable `web-vitals` `v6.2.3` vs. `main` INP attribution replay script (`npm run replay:inp`).
- `harness/run-wpt.mjs` - Serves the local Chrome 158 checks over loopback HTTP with testharness and testdriver shims.
- `harness/run-chrome158-benchmark.mjs` - End-to-end Chrome 158 + `web-vitals/attribution` benchmark (`npm run benchmark`).
- `wpt/event-timing/` & `wpt/webmcp/` - Local Chrome 158 harness checks. The `consequential-consent-isolation` file tests a client-side SHA-256 helper that fingerprints tool registrations independently of any browser consent decision.
- `packages/agent-interaction-timing/` - Reference observer (`human`, `agent`, `automation`, `unknown`), `"tool-call"` entries in page script and Grafana Faro adapter.
- `packages/otel-browser-actor-draft/` - Experimental OpenTelemetry Browser actor attribution prototype composing with `browser.web_vital.inp.*` (`#486`).
- `packages/intent-lock/` - Separate experimental extension policy prototype (held out of core timing scope).
