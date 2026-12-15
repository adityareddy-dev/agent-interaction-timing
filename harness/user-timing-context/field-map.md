# User Timing and long animation frames

| Browser | Instrumentation | SDK | Trace mapping |
| --- | --- | --- | --- |
| Chromium 160.0.8195.19 | Browser 0.15.0 | 0.11.0 | page.js, after capture |

| Web IDL member | Unit or type | Present / sampled | OTLP/JSON · with the bridge |
| --- | --- | ---: | --- |
| `Performance.timeOrigin` | epoch ms | 1/1 | `span and log timestamps (epoch ns)` |
| `PerformanceMark.name` | DOMString | 10/10 | — |
| `PerformanceMark.entryType` | DOMString | 10/10 | — |
| `PerformanceMark.startTime` | ms from timeOrigin | 10/10 | — |
| `PerformanceMark.duration` | elapsed ms | 10/10 | — |
| `PerformanceMark.navigationId` | navigation identifier | 10/10 | — |
| `PerformanceMeasure.name` | DOMString | 5/5 | `span.name` |
| `PerformanceMeasure.entryType` | DOMString | 5/5 | `span.attributes[fixture.source]` |
| `PerformanceMeasure.startTime` | ms from timeOrigin | 5/5 | `span.startTimeUnixNano` |
| `PerformanceMeasure.duration` | elapsed ms | 5/5 | `start + duration → span.endTimeUnixNano` |
| `PerformanceMeasure.navigationId` | navigation identifier | 5/5 | — |
| `PerformanceMeasure.detail` | any (getter) | 5/5 | — |
| `PerformanceLongAnimationFrameTiming.name` | DOMString | 1/1 | — |
| `PerformanceLongAnimationFrameTiming.entryType` | DOMString | 1/1 | `log.eventName = browser.long_animation_frame` |
| `PerformanceLongAnimationFrameTiming.startTime` | ms from timeOrigin | 1/1 | `browser.long_animation_frame.start_time + log.timeUnixNano` |
| `PerformanceLongAnimationFrameTiming.duration` | elapsed ms | 1/1 | `browser.long_animation_frame.duration` |
| `PerformanceLongAnimationFrameTiming.navigationId` | navigation identifier | 1/1 | — |
| `PaintTimingMixin.paintTime` | ms from timeOrigin | 1/1 | — |
| `PaintTimingMixin.presentationTime` | ms from timeOrigin | 1/1 | — |
| `PerformanceLongAnimationFrameTiming.renderStart` | ms from timeOrigin | 1/1 | `browser.long_animation_frame.render_start` |
| `PerformanceLongAnimationFrameTiming.styleAndLayoutStart` | ms from timeOrigin | 1/1 | `browser.long_animation_frame.style_and_layout_start` |
| `PerformanceLongAnimationFrameTiming.firstUIEventTimestamp` | ms from timeOrigin | 1/1 | `browser.long_animation_frame.first_ui_event_timestamp` |
| `PerformanceLongAnimationFrameTiming.blockingDuration` | elapsed ms | 1/1 | `browser.long_animation_frame.blocking_duration` |
| `PerformanceLongAnimationFrameTiming.styleDuration` | elapsed ms | 1/1 | — |
| `PerformanceLongAnimationFrameTiming.layoutDuration` | elapsed ms | 1/1 | — |
| `PerformanceLongAnimationFrameTiming.scripts` | script array | 1/1 | `browser.long_animation_frame.scripts` |
| `PerformanceScriptTiming.name` | DOMString | 1/1 | — |
| `PerformanceScriptTiming.entryType` | DOMString | 1/1 | — |
| `PerformanceScriptTiming.startTime` | ms from timeOrigin | 1/1 | `browser.long_animation_frame.scripts[].start_time` |
| `PerformanceScriptTiming.duration` | elapsed ms | 1/1 | `browser.long_animation_frame.scripts[].duration` |
| `PerformanceScriptTiming.navigationId` | navigation identifier | 1/1 | — |
| `PerformanceScriptTiming.invoker` | DOMString | 1/1 | `browser.long_animation_frame.scripts[].invoker` |
| `PerformanceScriptTiming.invokerType` | enum | 1/1 | `browser.long_animation_frame.scripts[].invoker_type` |
| `PerformanceScriptTiming.windowAttribution` | enum | 1/1 | `browser.long_animation_frame.scripts[].window_attribution` |
| `PerformanceScriptTiming.executionStart` | ms from timeOrigin | 1/1 | `browser.long_animation_frame.scripts[].execution_start` |
| `PerformanceScriptTiming.forcedStyleAndLayoutDuration` | elapsed ms | 1/1 | `browser.long_animation_frame.scripts[].forced_style_and_layout_duration` |
| `PerformanceScriptTiming.forcedStyleDuration` | elapsed ms | 1/1 | — |
| `PerformanceScriptTiming.forcedLayoutDuration` | elapsed ms | 1/1 | — |
| `PerformanceScriptTiming.pauseDuration` | elapsed ms | 1/1 | `browser.long_animation_frame.scripts[].pause_duration` |
| `PerformanceScriptTiming.sourceURL` | DOMString | 1/1 | `browser.long_animation_frame.scripts[].source_url` |
| `PerformanceScriptTiming.sourceFunctionName` | DOMString | 1/1 | `browser.long_animation_frame.scripts[].source_function_name` |
| `PerformanceScriptTiming.sourceCharPosition` | character offset | 1/1 | `browser.long_animation_frame.scripts[].source_char_position` |
| `PerformanceScriptTiming.window` | Window or null (getter) | 1/1 | — |

| Source of context | OTLP/JSON |
| --- | --- |
| checkout context passed to price-render | traceId, parentSpanId |
| checkout reference passed to diagnostic-window | links[].traceId, links[].spanId |
| coincident-window | independent trace, no link |
| stock long-frame log | no traceId or spanId |

[User Timing](https://www.w3.org/TR/user-timing/) · [Performance Timeline](https://www.w3.org/TR/performance-timeline/) · [Long Animation Frames](https://w3c.github.io/long-animation-frames/) · [Trace API](https://opentelemetry.io/docs/specs/otel/trace/api/) · [Browser log fields](https://github.com/open-telemetry/opentelemetry-browser/blob/browser-instrumentation-v0.15.0/packages/instrumentation/src/long-animation-frame/instrumentation.ts)
