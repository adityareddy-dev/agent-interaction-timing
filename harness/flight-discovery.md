# React flight search · LON → NYC

[Demo](https://github.com/GoogleChromeLabs/webmcp-tools/tree/d4ae8c418ac787dd38bdcd55d5ed6a0e12c7daf5/demos/react-flightsearch) · [Results route change](https://github.com/GoogleChromeLabs/webmcp-tools/pull/683) · [Craft Quantities](https://github.com/webmachinelearning/webmcp/issues/402) · [Catalog refresh](https://github.com/webmachinelearning/webmcp/issues/374)

## Local replay

```sh
npm ci
# Chrome 158.0.8127.109, Node 26.14.0
# export CHROME_BIN=/path/to/chrome
bash harness/flight-discovery.sh flight-trial
# flight-trial/native.json
# flight-trial/consumer.json
# flight-trial/report.json  (compact result for comparison)
# Recheck an existing pair without launching Chrome
node harness/flight-report.mjs flight-trial/native.json flight-trial/consumer.json
```

## Controlled runs · Chrome 158.0.8127.109

| Checkpoint | Main | PR #683 |
| --- | ---: | ---: |
| [Native CDP](results/flight-discovery.json) · incomplete catalog at `searchFlights` reply | 20/20 | 0/20 |
| Native CDP · 68 flights after discovery | 20/20 | 20/20 |
| [webmcpx 0.2.8](results/flight-consumer.json) · bundled polyfill · incomplete first `tools/list` | 5/5 | 5/5 |
| webmcpx · first `listFlights` call → `Unknown tool` | 5/5 | 5/5 |
| webmcpx · four tools and 68 flights after `notifications/tools/list_changed` | 5/5 | 5/5 |

## Local repeat · Chrome for Testing 160.0.8195.19

| Checkpoint | Main | PR #683 |
| --- | ---: | ---: |
| [Native CDP](results/flight-discovery-160.json) · missing `listFlights` at reply | 20/20 | 0/20 |
| Native CDP · 68 flights after discovery | 20/20 | 20/20 |
| [webmcpx 0.2.8](results/flight-consumer-160.json) · immediate `listFlights` → `Unknown tool` | 5/5 | 5/5 |
| webmcpx · four tools and 68 flights after notification | 5/5 | 5/5 |

| [Report](flight-report.mjs) | Included checks |
| --- | --- |
| Inputs | Same browser and Node versions, pinned source revisions, matching bundle hashes across observers |
| Counts | Event order at the reply, completed and missing responses, early notifications, immediate errors, unexpected counts and successful flight reads |
| Flight rows | New captures validate JSON arrays on both reads and keep per-read errors. The original Chrome 158 consumer capture stores only the count for a successful read |
| Exit status | Nonzero for mismatched captures, unverified final results, missing or failed native responses, or an unexpected immediate error or count. The measured partial rate can differ from these runs |

## Integration checkpoints

| Observer | Event | Verification |
| --- | --- | --- |
| [CDP](run-flight-discovery.mjs) | `WebMCP.toolsAdded`, `WebMCP.toolsRemoved` | Current catalog per fresh page |
| CDP | `WebMCP.toolResponded` | Synchronous catalog snapshot by invocation ID, before the next event |
| Results route | `#/results` | `listFlights`, `resetFilters`, `searchFlights`, `setFilters` |
| [MCP client](run-flight-consumer.mjs) | `tools/call` response | Immediate `tools/list` and `listFlights` |
| MCP client | `notifications/tools/list_changed` | Fresh `tools/list` and `listFlights` |
| [Comparison](flight-discovery.test.mjs) | Replies missing any expected name / completed navigations | Failed or missing replies counted separately |
