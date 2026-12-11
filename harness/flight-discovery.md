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
```

## Controlled runs

| Checkpoint | Main | PR #683 |
| --- | ---: | ---: |
| [Native CDP](results/flight-discovery.json) · incomplete catalog at `searchFlights` reply | 20/20 | 0/20 |
| Native CDP · 68 flights after discovery | 20/20 | 20/20 |
| [webmcpx 0.2.8](results/flight-consumer.json) · bundled polyfill · incomplete first `tools/list` | 5/5 | 5/5 |
| webmcpx · first `listFlights` call → `Unknown tool` | 5/5 | 5/5 |
| webmcpx · four tools and 68 flights after `notifications/tools/list_changed` | 5/5 | 5/5 |

## Integration checkpoints

| Observer | Event | Verification |
| --- | --- | --- |
| [CDP](run-flight-discovery.mjs) | `WebMCP.toolsAdded`, `WebMCP.toolsRemoved` | Current catalog per fresh page |
| CDP | `WebMCP.toolResponded` | Synchronous catalog snapshot by invocation ID, before the next event |
| Results route | `#/results` | `listFlights`, `resetFilters`, `searchFlights`, `setFilters` |
| [MCP client](run-flight-consumer.mjs) | `tools/call` response | Immediate `tools/list` and `listFlights` |
| MCP client | `notifications/tools/list_changed` | Fresh `tools/list` and `listFlights` |
| [Comparison](flight-discovery.test.mjs) | Replies missing any expected name / completed navigations | Failed or missing replies counted separately |
