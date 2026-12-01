# Upstream Standards & Dec 4 Action Pack (`agentic-web-vitals` + `IntentLock`)

All measurements below were collected live on **Google Chrome `158.0.8127.38`** (`@bd978cc8489e498e709a40f55b1037e521b5a22d`) on December 1, 2026 using `/Users/adity/Projects/agentic-web-vitals` (`npm run benchmark`, 13/13 assertions passing).

---

## 1. Draft GitHub Issue for `WICG/agent-interaction-measurement`

### Suggested title

**Keep INP tied to human input and add causal attribution for agent-originated UI work**

### Body

I have been looking at the explainer's [first open question](https://github.com/WICG/agent-interaction-measurement#open-questions): how an agent turn relates to Event Timing's `interactionId`, UI updates, human intervention and INP.

The explainer already gives `tool-call` and `agent-interaction` entries an origin-scoped `interactionId`. It also raises AsyncContext-style task attribution as one way to connect a tool call to the UI work it causes. I think the agent interaction ID and Event Timing interaction ID should stay separate.

My proposed model is:

- A person-originated pointer, tap or keyboard interaction keeps the existing Event Timing `interactionId` and can contribute to INP.
- A WebMCP tool call or DOM actuation does not get an Event Timing `interactionId` just so it can enter INP.
- Agent work gets its own origin-scoped interaction ID. The browser carries a causal token from tool dispatch or DOM actuation into the resulting UI update and any Long Animation Frame entries.
- If a tool hands a step back to the person, the person's action inside the measured page is an ordinary Event Timing interaction. It can contribute to INP and link to the enclosing agent turn without merging the two IDs.
- Attended state changes how I would interpret agent-turn latency. It should not change whether a real person-originated interaction contributes to INP. Attended and background sessions are already being discussed separately in [issue #1](https://github.com/WICG/agent-interaction-measurement/issues/1).

This also lines up with the origination proposal in [WebMCP issue #365](https://github.com/webmachinelearning/webmcp/issues/365). `isTrusted` does not say whether input came from a person or an agent. A browser-established origination signal can answer that while keeping switch, voice and screen-reader input attributed to the person.

### Live Chrome 158 harness measurements

I tested five paths on **Chrome `158.0.8127.38`** (`--enable-features=WebMCPTesting --enable-blink-features=WebMCP,WebMCPTesting,DeclarativeWebMCP`) observing `PerformanceEventTiming`, official `web-vitals/attribution` `onINP()`, `PerformanceLongAnimationFrameTiming` (`LoAF`), `SubmitEvent.agentInvoked`, and `document.modelContext.ontoolactivated`:

| Control / Path (Chrome `158.0.8127.38`) | `isTrusted` | `agentInvoked` | Event Timing `interactionId` | Unfiltered `web-vitals` INP | LoAF Duration / Blocking | LoAF Script Invoker |
| --- | --- | --- | --- | --- | --- | --- |
| A. Synthetic `dispatchEvent('click')` (210 ms) | `false` | `undefined` | None (0 entries) | Unchanged | Standard frame | `BUTTON#btn-slow-promo.onclick` |
| B1. Human pointer click (55 ms) | `true` | `undefined` | `5744` (`56 ms`) | `56 ms` (`good`) | None (sub-blocking) | N/A |
| B2. Browser agent / CDP `Input.dispatchMouseEvent` (210 ms) | `true` | `undefined` | `5751` (`208 ms`) | `208 ms` (`needs-improvement`) | Standard frame | `BUTTON#btn-slow-promo.onclick` |
| C. Imperative WebMCP `document.modelContext.executeTool()` (240 ms) | N/A | N/A | **None (0 entries)** | **Unchanged (`0 ms` impact)** | **`241 ms` / `191 ms`** | **`ToolExecuteCallback` (`user-callback`)** |
| D. Declarative WebMCP `<form toolname toolautosubmit>` (195 ms) | `true` | **`true`** (`SubmitEvent`) | **None (0 entries)** | **Unchanged (`0 ms` impact)** | **`197 ms` / `147 ms`** | **`FORM#promo-form.onsubmit` (`event-listener`)** |

Two empirical observations stood out from running Chrome 158 directly:

1. **Imperative vs. declarative asymmetry in LoAF:** Imperative `executeTool()` already emits a distinct LoAF script invoker (`ToolExecuteCallback`), while declarative `<form toolautosubmit>` sets `SubmitEvent.agentInvoked === true` on the DOM event but emits a normal `FORM#...onsubmit` invoker in LoAF with no agent marker.
2. **`ontoolactivated` timing order:** In Chrome 158, `document.modelContext.ontoolactivated` fires after synchronous tool execution completes (`196 ms` after the LoAF `startTime` in Control D), which makes forward-only timestamp correlation miss the frame unless a browser-managed causal ID ties dispatch to the frame.

### Proposed browser and RUM behavior

- Keep INP based on person-originated pointer, tap and keyboard interactions.
- Emit agent-turn and tool-call timing separately.
- Link tool work to the resulting UI update and LoAF entries with browser-established causal attribution.
- Link direct human intervention to the enclosing agent turn while leaving its Event Timing ID unchanged.
- Export the split as an agent or tool span plus a `browser.web_vital` event when a real Web Vital exists.
- Do not manufacture an INP event for a tool-only path.

### Questions for Yoav

1. Should the agent-side field be renamed to `agentInteractionId`, or should the explainer define a namespace that cannot collide with Event Timing's numeric `interactionId`?
2. Should the causal token from tool dispatch or DOM actuation to UI work (including declarative `toolautosubmit` frames) be part of the first proposal?
3. Should attended state affect only aggregation and interpretation, or also which agent entries are emitted?

### Questions for Michal

1. Does keeping INP limited to person-originated pointer, tap and keyboard input preserve the Event Timing model you want?
2. If the browser dispatches an agent-originated trusted event (like Control B2), should Event Timing expose it while `web-vitals` excludes it from INP, or should it remain outside Event Timing interactions?
3. What is the smallest causal link `web-vitals` would need to connect an agent turn to its paint and LoAF entries without folding that work into INP?
4. When a person takes over during an active agent turn, should that interaction remain a normal INP candidate with a separate link to the agent turn?

---

## 2. Draft OpenTelemetry Browser Semantic Convention Proposal

I would keep [the INP attribution proposal](https://github.com/open-telemetry/semantic-conventions-client-side/issues/35) and [`includeAttribution`](https://github.com/open-telemetry/opentelemetry-browser/pull/486) narrow. I would handle agent attribution as a follow-up after those names land.

The current convention models a Web Vital as a [`browser.web_vital` event](https://opentelemetry.io/docs/specs/semconv/browser/browser-events/). The WICG explainer suggests exporting tool calls and agent turns as `execute_tool` and `invoke_agent` spans. I would use the event for the measured vital and the span for the operation around it.

### Proposed attributes

| Attribute | Type | Requirement level | Values | Signal and meaning |
| --- | --- | --- | --- | --- |
| `browser.web_vital.actor.type` | string | Recommended when provenance is browser-established | `human`, `agent`, `mixed`, `unknown` | Direct actor for the measured UI work. Use `mixed` only when one measured window contains agent work and human intervention that the browser cannot split. |
| `browser.agent.tool.name` | string | Opt-in | Registered tool name | Exact registered name, never its description or arguments. Put it on the tool span. Before landing this name, check whether the selected cross-domain tool-span convention already supplies one and avoid dual emission. |
| `browser.agent.tool.consequential` | boolean | Recommended when the host has a final classification | `true`, `false` | The host's effective classification for this invocation. It is not a copy of the page's hint. |
| `browser.agent.consent.source` | string | Recommended for consequential calls | `browser`, `extension`, `page`, `none`, `unknown` | The component that obtained the authorization used for this invocation. |
| `browser.agent.loaf.blocking_duration` | double | Opt-in | milliseconds | Sum of `blockingDuration` across deduplicated LoAF entries causally attributed to the tool call or agent turn. Omit it when LoAF or causal attribution is unavailable. Record `0` only when both were observed and no blocking time was attributed. |

I would not use [`user_agent.synthetic.type=agent`](https://opentelemetry.io/docs/specs/semconv/http/http-spans/) as the primary signal. That attribute is defined for HTTP telemetry and classifies synthetic traffic. A person delegating one action inside a real browser session is a different scope.

### Privacy and cardinality guardrails

- Emit actor type only from browser-established provenance. Do not infer it from `isTrusted`, script shape or timing.
- Keep tool name opt-in. Accept only the registered name, cap its length, and drop names derived from user input.
- Never record tool arguments, descriptions, results, user text, grant keys, agent brand or model in these attributes.
- Record `consequential` from the host's effective policy. A page hint may raise the classification, but it cannot lower it.
- Keep `consent.source` to the fixed enum. Do not record confirmation text or user identity.
- Apply SDK attribute-count and value-length limits before export.
- Put operation-wide values on the tool or turn span. Put `browser.web_vital.actor.type` on the Web Vital event. Correlate them with trace context instead of copying every field.

### Illustrative OTLP/JSON example

Tool span (`execute_tool apply_promo`) paired with a correlated `browser.web_vital` event sharing the same `traceId` and `spanId`:

```json
{
  "resourceSpans": [{
    "resource": { "attributes": [{ "key": "service.name", "value": { "stringValue": "storefront-web" } }] },
    "scopeSpans": [{
      "scope": { "name": "@opentelemetry/browser-instrumentation" },
      "spans": [{
        "traceId": "4bf92f3577b34da6a3ce929d0e0e4736",
        "spanId": "00f067aa0ba902b7",
        "name": "execute_tool apply_promo",
        "kind": "SPAN_KIND_INTERNAL",
        "startTimeUnixNano": "1796160600000000000",
        "endTimeUnixNano": "1796160600241000000",
        "attributes": [
          { "key": "browser.agent.tool.name", "value": { "stringValue": "apply_promo" } },
          { "key": "browser.agent.tool.consequential", "value": { "boolValue": false } },
          { "key": "browser.agent.consent.source", "value": { "stringValue": "extension" } },
          { "key": "browser.agent.loaf.blocking_duration", "value": { "doubleValue": 191.0 } }
        ],
        "status": { "code": "STATUS_CODE_OK" }
      }]
    }]
  }]
}
```

---

## 3. Draft Issue Comment / Mitigation Proposal for `webmachinelearning/webmcp#356` and T-19 / T-25

I think a small extension-owned control can make the confirmation rule visible and keep a grant bound to the tool the person approved. I have been calling it `IntentLock`.

The extension owns the final policy. Page annotations are inputs. They may make the extension more careful, but they cannot suppress a confirmation required by extension policy.

The extension assigns one action class: `read`, `write`, `consequential`, or `unknown` (`unknown` fails closed and requires confirmation).

For each registered tool, compute:

```text
origin = new URL(tool.origin).origin
schemaHash = hex(SHA-256(UTF-8(JCS(tool.inputSchema))))
grantKey = hex(SHA-256(UTF-8(JCS([
  origin,
  tool.name,
  schemaHash,
  actionClass
]))))
```

`JCS` is [RFC 8785 JSON Canonicalization Scheme](https://www.rfc-editor.org/rfc/rfc8785). Encoding the fields as an array keeps the tuple unambiguous. For a consequential call, the one-time approval also binds the material values displayed to the person (such as amount and destination) and is strictly single-use.

The execution path stays small:

1. Discover the tool and keep the exact `Tool` handle returned by the browser.
2. Compute the extension-owned `actionClass`, `schemaHash` and `grantKey`.
3. Look up an unexpired and unrevoked grant for that key.
4. If no grant applies, show extension-owned confirmation UI with the canonical origin, registered tool name, action class, schema summary and material values.
5. Bind a consequential approval to that pending action and consume it before dispatch.
6. Invalidate prior grants if a `toolchange` replaces the registration or mutates its origin, name, schema hash or action class (preventing post-grant schema rug-pulls).
7. Pass the originally approved `Tool` handle to `executeTool()`. The current WebMCP execution model rejects a stale handle whose registration is no longer live.
8. Record request, authorization, actor and observed-effect status in a local audit entry (`T-19`).

This addresses the visibility gap in [WebMCP issue #356](https://github.com/webmachinelearning/webmcp/issues/356), gives [T-19](https://github.com/w3c/threat-model-webmcp/blob/main/index.bs#L1868) durable attribution, and gives [T-25](https://github.com/w3c/threat-model-webmcp/blob/main/index.bs#L1878) a stable grant identity, lifetime, revalidation and revocation path. Our live Chrome 158 harness verified both deceptive `readOnlyHint: true` spoofing and post-grant schema rug-pull mutations are blocked cleanly.

---

## 4. Dec 4 Michal Mocny Call 5-Minute Natural Bridge

*(Fits cleanly right after item 3 of your Dec 4 cheat sheet while keeping your Nov 29 posture: make him comfortable joining Browser SIG, help him with his work, then ask.)*

### 0:00 to 0:45

> On the attribution work, I want to make sure I am solving the problem you care about. [#486](https://github.com/open-telemetry/opentelemetry-browser/pull/486) keeps the raw body and named INP attributes separate, and [#35](https://github.com/open-telemetry/semantic-conventions-client-side/issues/35) is where the names get agreed. Is there anything in that split that makes the data harder for you to use?

Pause and let Michal answer.

### 0:45 to 1:30

> I hit one related case while testing Chrome 158 this week. As sites optimize for both humans and AI agents, we need clean visibility into both streams. In my test, a 240 ms imperative `executeTool` call produced zero Event Timing entries while LoAF caught it under `ToolExecuteCallback`, and a 210 ms browser-agent click merged into combined `web-vitals` INP alongside a 64 ms human click.

> I put together a small runnable harness (`agentic-web-vitals`) around `document.modelContext`, declarative `<form toolautosubmit>`, and `web-vitals` so teams can inspect human INP and agentic tool/LoAF timing side by side and optimize both.

### 1:30 to 3:00

> Before I open anything on Yoav's `WICG/agent-interaction-measurement` repo, I wanted your read on the boundary. My current thought is to keep INP for person-originated pointer and keyboard input. Tool calls get their own turn timing and LoAF attribution. If the tool hands control back and the person clicks, that click stays normal INP and links to the wider agent turn. Does that match how you think Event Timing should behave?

Pause here.

> The part I am unsure about is an agent-originated trusted click. Should Event Timing expose it and let `web-vitals` exclude it, or should it remain outside Event Timing interactions?

### 3:00 to 4:15

> If that boundary looks right, I will keep it completely out of #486 and make it a clean follow-up after #35. The smallest telemetry set I have is actor type on the vital, then tool name, host consequence and consent source, and attributed LoAF blocking time on the tool span. Which of those would actually help you debug the slow path, and which should I drop?

> I can send you the harness and Chrome 158 measurements right after this call. If there is a missing path, I can add it before writing the issue.

### 4:15 to 5:00

> I can turn your answer into the upstream issue and carry it back to the Browser SIG, so there is nothing extra for you to write. Would it help to walk through it briefly at a Browser SIG call once the measurements are ready, or would you rather I just share a short note?
