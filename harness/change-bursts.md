# WebMCP toolchange

[Batching discussion](https://github.com/webmachinelearning/webmcp/issues/374) · [Chrome 158.0.8127.109](results/change-bursts-158.json) · [Chromium 160.0.8195.19](results/change-bursts-160.json) · [React route](flight-discovery.md)

```sh
npm ci
CHROME_BIN=/path/to/chrome node harness/run-change-bursts.mjs > bursts.json
node --test harness/change-bursts.test.mjs
```

## Owner notifications per trial · four registerTool calls · five fresh pages per build

| Schedule | Observed on both builds | Model A · one per task | Model B · one pending microtask | Final owner tools |
| --- | ---: | ---: | ---: | ---: |
| Synchronous | 4 | 1 | 1 | 4 |
| Promise continuation between registrations | 4 | 1 | 4 | 4 |
| Timer between registrations | 4 | 4 | 4 | 4 |
| Attached iframe, synchronous | 4 | 1 | 1 | 4 |
| Remove iframe in the same task | 0 | 0 | 0 | owner gone |
| Remove after all promises fulfill | 4 | timing dependent | timing dependent | owner gone |

## Parent observations · 150 ms window

| Iframe | 158 counts | 160 counts | Final parent tools | Registration promises |
| --- | --- | --- | ---: | --- |
| Attached | 4, 4, 4, 4, 4 | 4, 4, 4, 4, 4 | 4 | 4 fulfilled |
| Immediate removal | 0, 4, 0, 4, 4 | 4, 4, 4, 4, 4 | 0 | 4 pending |
| Removal after fulfillment | 4, 4, 4, 4, 4 | 4, 4, 4, 4, 4 | 0 | 4 fulfilled, all 8 owner and parent events already observed |

| Model assumption | Detail |
| --- | --- |
| A and B | Inactive owner at dispatch → suppress delivery |
| B | First registration queues a microtask ahead of the next promise continuation |
| Immediate removal | Registration requested, no completed registration at removal |
| Chrome 158 React transition | 40 navigations × 5 notifications after initial registration, all 200 reads returned the same four names |
