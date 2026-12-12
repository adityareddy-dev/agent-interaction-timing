# Route changes in webmcpx

[Consumer proposal](https://github.com/webmachinelearning/webmcp/issues/374#issuecomment-6741900639) · [Pinned sources](https://github.com/webmcpx/webmcpx/tree/7994922a61f20903d70cbe9a0df0211d52afefd3/packages/webmcpx) · [Test patch](refresh.patch) · [Native page events](../change-bursts.md)

```sh
# Node 26.14.0, Git, npm and Chrome, new output directory
WEBMCPX_CHROME=/path/to/chrome bash harness/catalog-refresh/replay.sh refresh-trial
```

| Control | Stimulus | Observation |
| --- | --- | --- |
| Local page, published webmcpx 0.2.8, Chrome 158.0.8127.109 | Change the hash, remove three tools and add four. Keep `searchFlights` | One `notifications/tools/list_changed` through the first `listFlights` reply. All three old names gone, all four new names present. Reply `flight 17` |
| Server with mock session | Block the first refresh, change twice, then release the stale read | One further read and one client notification. `tools/list` shows `final_route` |
| Omitted removal, local negative control | Skip `search.abort()` | Browser test fails on all three stale names |
| Dropped pending refresh, local negative control | Return early without setting `again` | Server test fails on `previous_route` |

| Scope | Detail |
| --- | --- |
| Replay | Four MCP server tests and five selected agent tests. Unmodified npm runtime, agent JavaScript compared byte for byte with the pinned source |
| Counts | The browser test counts client notifications. The mock session counts internal reads. The two negative controls are separate mutations |
| Comparison | A scripted hash change with the bundled polyfill. The [React flight comparison](../flight-discovery.md) uses the two application builds |
