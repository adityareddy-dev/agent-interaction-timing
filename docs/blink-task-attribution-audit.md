# Blink 158 WebMCP Task Attribution and LoAF Audit

Verified directly against Chromium tags `158.0.8127.38` (`bd978cc8489e498e709a40f55b1037e521b5a22d`) and `158.0.8127.91` (`c5a71dfdfc36ad35a0903e86a428da00c64661d8`, identical Blink Git blobs and V8 pin `b601a2347f005e8bfadd32f285df97ffba5cf1bd` / `15.8.62.31`), paired with 50 live Chrome `158.0.8127.91` runs in [`harness/results/async_boundary_experiment.json`](../harness/results/async_boundary_experiment.json).

## 1. Two-Layer Root Cause Across All 5 Async Boundaries

In Chrome `158`, Blink already installs `MakeGarbageCollected<ScriptToolContext>(invocation_id)` via `TaskAttributionTracker::SetTaskStateVariable(ScriptToolContext*)` (introduced by Mason Freed on April 14, 2026, Chromium CL `7722812`, [commit `93215cb6`](https://github.com/chromium/chromium/commit/93215cb6533b7bf6caca38b9bf09b3c44cddd82e)) in both [`ModelContext::ExecuteDeclarativeTool`](https://github.com/chromium/chromium/blob/158.0.8127.38/third_party/blink/renderer/core/script_tools/model_context.cc#L737-L753) (`model_context.cc:751-752`) and [`ModelContext::ExecuteV8Tool`](https://github.com/chromium/chromium/blob/158.0.8127.38/third_party/blink/renderer/core/script_tools/model_context.cc#L817-L822) (`model_context.cc:820-821`).

Our 50-trial Chrome `158.0.8127.91` matrix (`npm run repro:async`) drops `ToolExecuteCallback` on every macrotask boundary for two separate reasons:

1. **Layer 1 (`AnimationFrameTimingMonitor` never queries `ScriptToolContext`):** [`AnimationFrameTimingMonitor::Will(const probe::InvokeCallback&)`](https://github.com/chromium/chromium/blob/158.0.8127.38/third_party/blink/renderer/core/frame/animation_frame_timing_monitor.cc#L1066-L1082) records `kUserCallback` with `probe_data.name` (the outermost callback binding name) and never reads `TaskAttributionTracker::CurrentTaskState()->GetScriptToolContext()`.
2. **Layer 2 (`DOMTimer::Fired` probe-order outlier among audited schedulers):** Three macrotask schedulers (`scheduler.postTask`, `MessagePort`, and `requestAnimationFrame`) already restore `TaskAttributionTracker::TaskScope` *before* their LoAF callback probe opens. Unlike those three, **`DOMTimer::Fired`** opens `probe::InvokeCallback("TimerHandler:setTimeout")` at `dom_timer.cc:439` *before* `ScheduledAction::Execute` restores `task_state_` at `scheduled_action.cc:123`. Sampling the outer LoAF probe on entry is too early, and sampling on exit is too late.

| Async Boundary (120 ms CPU, Chrome `158.0.8127.91`) | Captures `TaskAttributionInfo`? | Restores `TaskScope` Before LoAF Probe? | `ToolExecuteCallback` in LoAF | Observed LoAF Invoker | Verified Blink Source |
| --- | --- | --- | :---: | --- | --- |
| Sync `execute()`, `await Promise.resolve()`, `queueMicrotask` | Active (`ExecuteV8Tool` line 820) | Same probe (`V8RunMicrotasksScope` drains before `CallbackInvokeHelper` exits) | `15 / 15` | `ToolExecuteCallback` | [`callback_invoke_helper.cc:106-126`](https://github.com/chromium/chromium/blob/158.0.8127.38/third_party/blink/renderer/bindings/core/v8/callback_invoke_helper.cc#L106-L126), [`v8_script_runner.cc:880-899`](https://github.com/chromium/chromium/blob/158.0.8127.38/third_party/blink/renderer/bindings/core/v8/v8_script_runner.cc#L880-L899) |
| `scheduler.postTask` | **Yes** (`DOMTask` ctor) | **Yes** (`SetCurrentTaskState` at line 175 before `callback_->Invoke` at line 185) | `0 / 5` | `SchedulerPostTaskCallback` | [`dom_task.cc:150-185`](https://github.com/chromium/chromium/blob/158.0.8127.38/third_party/blink/renderer/core/scheduler/dom_task.cc#L150-L185) |
| `MessageChannel` (same-window entangled port) | **Yes** (`post_message_task_container_`, `task_state_id` over Mojo) | **Yes** (`SetCurrentTaskStateIfTopLevel` at line 448 before `DispatchEvent` at line 457) | `0 / 5` | `MessagePort.onmessage` | [`message_port.cc:182-202`](https://github.com/chromium/chromium/blob/158.0.8127.38/third_party/blink/renderer/core/messaging/message_port.cc#L182-L202), [`message_port.cc:421-457`](https://github.com/chromium/chromium/blob/158.0.8127.38/third_party/blink/renderer/core/messaging/message_port.cc#L421-L457) |
| `requestAnimationFrame` | **Yes** (`local_dom_window.cc:193`, `[SupportsTaskAttribution]`) | **Yes** (`InitializeTaskScope` in `CallbackInvokeHelper` ctor before `CallInternal` opens probe) | `0 / 5` | `FrameRequestCallback` | [`local_dom_window.cc:186-199`](https://github.com/chromium/chromium/blob/158.0.8127.38/third_party/blink/renderer/core/frame/local_dom_window.cc#L186-L199), [`callback_invoke_helper.h:57-113`](https://github.com/chromium/chromium/blob/158.0.8127.38/third_party/blink/renderer/bindings/core/v8/callback_invoke_helper.h#L57-L113) |
| `setTimeout` / `await setTimeout` | **Yes** (`ScheduledAction` ctors lines 67 & 83) | **No** (`DOMTimer::Fired` opens `probe::InvokeCallback` at line 439 before `ScheduledAction::Execute` at line 123) | `0 / 10` | `TimerHandler:setTimeout` | [`dom_timer.cc:439-485`](https://github.com/chromium/chromium/blob/158.0.8127.38/third_party/blink/renderer/core/scheduler/dom_timer.cc#L439-L485), [`scheduled_action.cc:116-147`](https://github.com/chromium/chromium/blob/158.0.8127.38/third_party/blink/renderer/core/scheduler/scheduled_action.cc#L116-L147) |
| Unrelated timer during pending tool (isolation control) | No (`null`) | N/A | `0 / 5` | `TimerHandler:setTimeout` | [`async_boundary_experiment.json`](../harness/results/async_boundary_experiment.json) |

## 2. Minimal Trace-Only Patch Sketch (Zero Web-Visible Actor Bit)

Because `WebKit standards-positions #670` and Privacy WG charter review (`privacy-request #244`) object to exposing agent-caller signals to web pages, a first Chromium prototype can attach the active `ToolInvocationToken` **only to unfiltered DevTools/Perfetto traces** (`AnimationFrame::Script::Execute`), adding zero Web IDL attributes, zero `toJSON()` fields, and zero changes to `PerformanceScriptTiming` eligibility.

To handle `DOMTimer::Fired` without moving LoAF timestamps (and without retroactively blaming a non-tool outer callback that synchronously calls a tool later), sample `CaptureCurrentTaskState(context)` once at the **first observed JS dispatch** inside `pending_script_info_` using Blink's existing `probe::CallFunction` (`v8_script_runner.cc:878-892`, covers function timers and all callbacks) and `probe::ExecuteScript` (`v8_script_runner.cc:534-545`, covers string timers):

```cpp
// third_party/blink/renderer/core/timing/animation_frame_timing_info.h
#include <optional>
#include "third_party/blink/public/common/tokens/tokens.h"
// On ScriptTimingInfo:
const std::optional<ToolInvocationToken>& TraceToolId() const { return trace_tool_id_; }
void SetTraceToolId(const std::optional<ToolInvocationToken>& id) { trace_tool_id_ = id; }
// private:
std::optional<ToolInvocationToken> trace_tool_id_;

// third_party/blink/renderer/core/frame/animation_frame_timing_monitor.h
void Will(const probe::CallFunction&);
void Did(const probe::CallFunction&) {}
void SampleToolAtDispatch(ExecutionContext*);
// On PendingScriptInfo:
bool sampled_dispatch = false;
std::optional<ToolInvocationToken> trace_tool_id = std::nullopt;

// third_party/blink/renderer/core/probe/core_probes.json5
// Add "CallFunction" to AnimationFrameTimingMonitor.probes.

// third_party/blink/renderer/core/frame/animation_frame_timing_monitor.cc
#include "third_party/blink/renderer/core/scheduler/task_attribution_util.h"
#include "third_party/blink/renderer/core/script_tools/script_tool_context.h"

void AnimationFrameTimingMonitor::Will(const probe::CallFunction& probe) {
  SampleToolAtDispatch(probe.context);
}

void AnimationFrameTimingMonitor::SampleToolAtDispatch(ExecutionContext* context) {
  if (!pending_script_info_ || pending_script_info_->sampled_dispatch)
    return;
  auto& entry = *pending_script_info_;
  entry.sampled_dispatch = true;
  using Type = ScriptTimingInfo::InvokerType;
  if (!TRACE_EVENT_CATEGORY_ENABLED("devtools.timeline") || !context ||
      !context->GetIsolate() || entry.invoker_type == Type::kPromiseResolve ||
      entry.invoker_type == Type::kPromiseReject)
    return;
  auto* state = CaptureCurrentTaskState(context);
  if (auto* tool = state ? state->GetScriptToolContext() : nullptr)
    entry.trace_tool_id = tool->GetInvocationId();
}

// 1. At end of Will(const probe::ExecuteScript& probe_data):
SampleToolAtDispatch(probe_data.context);
// 2. In PopScriptEntryPointInternal right after constructing script_timing_info:
script_timing_info->SetTraceToolId(script_info.trace_tool_id);
// 3. In RecordLongAnimationFrameTrace's AnimationFrame::Script::Execute lambda:
if (const auto& id = script->TraceToolId(); id && !ctx.ShouldFilterDebugAnnotations()) {
  ctx.AddDebugAnnotation("webmcp.invocation_at_dispatch", id->ToString());
}
```

### Edge Cases Covered by This Design

- **Function and string `setTimeout`:** Both `ScheduledAction` constructors capture task state (`scheduled_action.cc:67` and `:83`). Sampling inside `probe::CallFunction` (function timer) and `probe::ExecuteScript` (string timer) runs *after* `ScheduledAction::Execute` restores `TaskScope` (`scheduled_action.cc:123`) while preserving the original `DOMTimer::Fired` LoAF start and end timestamps.
- **Overlapping and nested calls:** Because `sampled_dispatch` latches on the first JS dispatch inside an outer script entry, a non-tool page callback that later invokes Tool B does not retroactively acquire Tool B's token, and an unrelated timer running while Tool A is pending stays unlinked.
- **Cross-resolved Promises:** V8 captures continuation-preserved embedder data when `.then()` registers the reaction (`promise-misc.tq:303-317`) and restores it when running the microtask (`builtins-microtask-queue-gen.cc:164-194`). Leaving `kPromiseResolve` / `kPromiseReject` unannotated avoids misattributing Tool A's reaction to an external resolver B.
- **Relation to `w3c/long-animation-frames #3` and `#47`:** Eriko Kurimoto's `#47` (`PerformanceScriptTiming.stackTrace`, ~7 ms mid-execution stack sample inside 50 ms LoAFs) identifies synchronous functions inside a `setTimeout` wrapper on the active call stack, while trace-only `ScriptToolContext` linkage captures cross-task scheduling ancestry back to the originating `ToolInvocationToken`.

## Live Chrome `158.0.8127.91` CDP + `devtools.timeline` Verification

Confirmed live via `npm run repro:cdp-correlate` ([cdp_webmcp_correlator.json](../harness/results/cdp_webmcp_correlator.json)), invoking all 6 cases through Chrome's real browser-side CDP `WebMCP.invokeTool` with `Tracing.start` (`devtools.timeline`) enabled:

| Case (`120 ms` CPU) | `invokeTool -> toolResponded` | `toolInvoked -> toolResponded` | `EventTiming` | `AnimationFrame::Script::Execute` invoker (`devtools.timeline`) | `invocationId` in trace |
|---|---:|---:|---:|---|---|
| `imp_sync_120` | `124.06 ms` | **`0.22 ms`** | `0` | `ToolExecuteCallback` (`execute`) | `false` |
| `decl_sync_120` (`<form toolautosubmit>`) | `123.99 ms` | **`0.09 ms`** | `0` | `FORM#decl-form` / `submit` (`EVENT_HANDLER`) | `false` |
| `imp_settimeout_120` | `148.28 ms` | `147.41 ms` | `0` | `TimerHandler:setTimeout` (`""`) | `false` |
| `imp_posttask_120` | `149.02 ms` | `146.93 ms` | `0` | `SchedulerPostTaskCallback` (`""`) | `false` |
| `imp_messagechannel_120` | `122.39 ms` | `120.40 ms` | `0` | `MessagePort` / `message` (`""`) | `false` |
| `imp_raf_120` | `123.53 ms` | `122.50 ms` | `0` | `FrameRequestCallback` (`""`) | `false` |

Even with both CDP `WebMCP` and `devtools.timeline` active, `0 / 6` trace captures contain the CDP `invocationId`, declarative forms show no tool attribution in `devtools.timeline`, and synchronous tools flush `WebMCP.toolInvoked` right before `WebMCP.toolResponded` (`0.09–0.22 ms`), confirming why Blink's internal `ScriptToolContext` -> `AnimationFrame::Script::Execute` debug annotation is needed for accurate DevTools and Lighthouse attribution.

## 3. Chromium `159` to `main` Regression: Navigation-Associated `ModelContext` Drops Non-Rendering LoAFs and Zeroes `blockingDuration`

Verified December 3, 2026 across 50 live trials (`npm run repro:loaf-159`, [`harness/results/chromium159_loaf_regression.json`](../harness/results/chromium159_loaf_regression.json)) comparing Chrome `158.0.8127.91` against Chromium `159.0.8154.6` with `--enable-features=WebMCPTesting --enable-experimental-web-platform-features`, line-verified against Chromium `main` (`4f7a0a5aee7f`), and filed December 5, 2026 as [Chromium issue 593642231](https://issues.chromium.org/issues/593642231) (`Chromium > Blink > 2021155 > WebMCP`, Assigned, Bug, P2):

1. **Regressing commit ([`c4c0950cf8`](https://github.com/chromium/chromium/commit/c4c0950cf8), CL `8628070`, November 3, 2026, *"WebMCP: Make ModelContextHost navigation-associated"*):** `ModelContext::ModelContext` (`third_party/blink/renderer/core/script_tools/model_context.cc:387-390` on `main`) switched `model_context_host_remote_` and `model_context_receiver_` from standalone pipes on `task_runner_` (`TaskType::kUserInteraction`) to navigation-associated Mojo endpoints on `GetRemoteNavigationAssociatedInterfaces()`.
2. **Unattributed IPC dispatch (`LocalFrame* == nullptr`):** `ChannelAssociatedGroupController::Accept` (`ipc/ipc_mojo_bootstrap.cc:1117-1120` on `main`) dispatches channel-associated messages onto `proxy_task_runner_.get()` when `!endpoint->was_bound_off_sequence()` rather than a frame-attributed `FrameSchedulerImpl` task queue. Because `ModelContext::ExecuteScriptTool` (`model_context.cc:1105`) runs `ExecuteTool(...)` directly on that task, completion enters `AnimationFrameTimingMonitor::DidProcessTask` (`animation_frame_timing_monitor.cc:288` on `main`) with `LocalFrame* frame = nullptr`.
3. **Two LoAF breakages on `main` (`4f7a0a5aee7f`):**
   - **Non-rendering `executeTool()` drops LoAF (`0/5`):** When `execute()` does not schedule a rendering update, `animation_frame_timing_monitor.cc:505` (`if (!frame || (task_duration < kLongAnimationFrameDuration)) return;`, line `528` on `159.0.8154.6`) drops the LoAF completely, while `LongTask` still fires (`5/5` at `300 ms`) via `task_attributed_window_` at lines `434-447` (fallback `439-444`).
   - **DOM-updating `executeTool()` reports `blockingDuration: 0` (`5/5`):** When `execute()` mutates the DOM, line `472` enters `State::kPendingFrame` and emits a `300.6 ms` `ToolExecuteCallback` LoAF (`renderStart: 663.2 ms`), but lines `473-474` (`if (frame || did_see_ui_events) AddTaskInterval(start_time, end_time);`, formerly `ApplyTaskDuration` in `159.0.8154.6`) skip task-interval accounting and report `blockingDuration: 0` (vs `250.5 ms` median in Chrome `158`).
4. **Control contrast (DevTools CDP `WebMCP.invokeTool`):** `LocalFrameMojoHandler::InvokeScriptToolForInspector` (`third_party/blink/renderer/core/frame/local_frame_mojo_handler.cc:1072` on `main`) explicitly posts onto `frame_->GetTaskRunner(TaskType::kInternalInspector)`, so CDP `WebMCP.invokeTool` continues emitting full `ToolExecuteCallback` LoAFs in Chromium `159.0.8154.6` both without DOM changes (`5/5`, `300.2 ms`, `blockingDuration: 250.1 ms`, `renderStart: 0`) and with DOM changes (`5/5`, `300.8 ms`, `blockingDuration: 250.7 ms`).

| Case (`300 ms` CPU, `N = 5`) | Browser | LongTask | LoAF | Median LoAF (ms) | Median `blockingDuration` (ms) | `blockingDuration > 0` | Median `renderStart` (ms) |
| --- | --- | :---: | :---: | ---: | ---: | :---: | ---: |
| `executeTool()` no DOM update | Chrome `158.0.8127.91` | `5/5` | `5/5` | `300.2` | `250.2` | `5/5` | `0` |
| `executeTool()` no DOM update | Chromium `159.0.8154.6` | `5/5` | **`0/5`** | `none` | `none` | **`0/5`** | `none` |
| `executeTool()` + DOM update | Chrome `158.0.8127.91` | `5/5` | `5/5` | `300.6` | `250.5` | `5/5` | `664.4` |
| `executeTool()` + DOM update | Chromium `159.0.8154.6` | `5/5` | `5/5` | `300.6` | **`0`** | **`0/5`** | `663.2` |
| CDP `WebMCP.invokeTool` no DOM update | Chrome `158.0.8127.91` | `5/5` | `5/5` | `300.2` | `250.1` | `5/5` | `0` |
| CDP `WebMCP.invokeTool` no DOM update | Chromium `159.0.8154.6` | `5/5` | `5/5` | `300.2` | `250.1` | `5/5` | `0` |
| CDP `WebMCP.invokeTool` + DOM update | Chrome `158.0.8127.91` | `5/5` | `5/5` | `300.7` | `250.5` | `5/5` | `661.8` |
| CDP `WebMCP.invokeTool` + DOM update | Chromium `159.0.8154.6` | `5/5` | `5/5` | `300.8` | `250.7` | `5/5` | `661.4` |
| `setTimeout` control (no DOM update) | Chrome `158.0.8127.91` | `5/5` | `5/5` | `300.3` | `250.3` | `5/5` | `0` |
| `setTimeout` control (no DOM update) | Chromium `159.0.8154.6` | `5/5` | `5/5` | `300.3` | `250.3` | `5/5` | `0` |
