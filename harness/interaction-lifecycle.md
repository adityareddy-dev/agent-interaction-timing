# One instruction across documents

[Interaction and outcome proposal](https://github.com/WICG/agent-interaction-measurement#2-agent-interaction) · [Trace](results/interaction-lifecycle.json) · [Expected records](interaction-lifecycle.fixture.json)

```sh
npm ci
node --test harness/interaction-lifecycle.test.mjs
node harness/run-interaction-lifecycle.mjs > lifecycle.json
```

## Chrome 158.0.8127.109 · Playwright 1.64.1

| Journal sequence on origin A | Browser event | Clock |
| ---: | --- | --- |
| 3 | Start click | 35.2 ms |
| 6 | Reload | New time origin, +38.5 ms |
| 9, 12 | Hidden, visible during same-origin navigation | Reloaded document |
| 13, 19 | BFCache returns from A and B, both `pageshow.persisted` | Reloaded document |
| 20 | Finish click | 78.8 ms |

```js
// Milliseconds, relative to the first click
const localDifference = 78.8 - 35.2;              // 43.6
const elapsed = (end.timeOriginMs - start.timeOriginMs)
  + end.nowMs - start.nowMs;                       // 82.1
```

## Simulated delivery · fixture IDs in per-origin sessionStorage

| Case | Final retained / duplicates / missing | Outcome retained / duplicates / missing |
| --- | --- | --- |
| Completed after close | 1 / 0 / 0 | 1 / 0 / 0 |
| Abandoned after close | 1 / 0 / 0 | 1 / 0 / 0 |
| Repeated delivery | 1 / 1 / 0 | 1 / 1 / 0 |
| Lost outcome with retry | 1 / 0 / 0 | 1 / 0 / 0 |
| Lost final | 0 / 0 / 1 | 1 / 0 / 0 |
| Lost outcome | 1 / 0 / 0 | 0 / 0 / 1 |
| Optional outcome omitted | 1 / 0 / 0 | 0 / 0 / 0 |

| Collector check | Result |
| --- | --- |
| Distinct partials before close | 4 per replay |
| Outcome reference | End click at sequence 20 |
| Submissions carrying A’s identifier accepted by B | 0/26 |
| [Invalid sequence 999 before the valid envelope](interaction-lifecycle.test.mjs) | Rejected |
| Identical retry / changed payload under retained key | Duplicate / conflict |
