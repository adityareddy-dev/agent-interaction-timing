# Fixed, dynamic and deferred WebMCP catalogs

[WebMCP #357](https://github.com/webmachinelearning/webmcp/issues/357#issuecomment-6496141851) · [Fixture](catalog-fixture.mjs) · [Runner](run-catalog.mjs) · [Chrome 158.0.8127.109 trace](results/catalog.json)

```sh
npm ci
node --test harness/catalog.test.mjs
CHROME_BIN=/path/to/chrome node harness/run-catalog.mjs 12 > catalog.json
```

## 12 definitions · four reads per task · 12 rounds in all six orders twice

| Turn | Group | Read | Expected |
| --- | --- | --- | --- |
| 1 | Browse | Blue shirt price | 2,400 cents |
| 2 | Cart | Current total | 5,200 cents |
| 3 | Account | Order 7 | Shipped |
| 4 | Browse | Green shirt price | 2,800 cents |

| Page strategy | Host delivery | Registrations / removals | Catalog updates | CDP events | Definitions supplied | JSON bytes |
| --- | --- | ---: | ---: | ---: | ---: | ---: |
| Fixed | Entire set once | 12 / 0 | 1 | 12 | 12 | 2,238 |
| Dynamic | Four current definitions at each group change | 16 / 12 | 4 | 28 | 16 | 2,996 |
| Fixed, host-deferred | One exact-name match per read | 12 / 0 | 1 | 12 | 4 | 753 |

| Strategy | Correct tasks | Cold median ms (range) | Warm median ms (range) |
| --- | ---: | ---: | ---: |
| Fixed | 24/24 | 4.839 (3.090–7.922) | 3.551 (3.078–4.689) |
| Dynamic | 24/24 | 3.949 (3.538–7.397) | 3.398 (2.576–6.570) |
| Host-deferred | 24/24 | 4.820 (3.403–6.248) | 3.779 (2.390–5.510) |

| Scope | Measurement |
| --- | --- |
| Consumer | Scripted names and arguments, local CDP, model inference and cache reuse unmeasured |
| Bytes | Sum of serialized UTF-8 definition arrays including repeated definitions and punctuation |
| Deferred | Host discovers 12 definitions, supplies 4, including the repeated price lookup |
| Cold | First task in a new context and page under one Chrome process |
| Warm | Same page and session after clearing registrations and callbacks, empty host catalog verified |
| Elapsed | First step through final response and inline checks, setup and reset recorded separately |
| Local host processing | Catalog bookkeeping and delivery construction only |
| Failed CLI run | Nonzero exit, incomplete trace with trials recorded before failure |
| Negative controls | Missing registration, failed exact lookup, completed call with wrong value |

## Chrome 158 input size per request

[Prompt API method](https://webmachinelearning.github.io/prompt-api/#dom-languagemodel-measurecontextusage) · [Matched inputs](catalog-context/catalog-context.mjs) · [16 measurements](catalog-context/measured.json) · [Archive check](catalog-context/archive.test.mjs)

| Request | Empty array, context units | Added by all 12 | Added by current 4 | Added by exact match |
| --- | ---: | ---: | ---: | ---: |
| Blue shirt price | 25 | 497 | 163 | 41 |
| Cart total | 25 | 497 | 164 | 41 |
| Order 7 status | 27 | 497 | 168 | 41 |
| Green shirt price | 25 | 497 | 163 | 41 |

| Input check | Method |
| --- | --- |
| Per request | One user message with the same JSON request and a definitions array. Difference from the same request with an empty array. |
| Fixed | All 12 definitions in each standalone input measurement. One delivery across the four reads in the host test above. |
| Runtime | Windows Chrome 158.0.8127.108, component 2025.8.8.1141, manifest 1.20261108.2 |
| Session | Four rotations of the measurement order. Context usage zero before and after every measurement. Window 9,216. |
| Scope | Input size for serialized JSON. Tool choice scripted. Native tool declarations, inference and prefix cache reuse unmeasured. |

```sh
node --test harness/catalog-context/*.test.mjs
```

```powershell
# Fresh temporary profile, installed Windows components, Node 24.22.3
./harness/catalog-context/run.ps1
```
