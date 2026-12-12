# WebMCP callback time and reconstructed tool spans

[Chrome 158.0.8127.109 · 40 trials](results.json) · [Rakuten span implementation](https://github.com/rakutentech/built-in-ai-observability/blob/dc376608724c917729e59f872a1741e51fd284df/packages/instrumentation-prompt-api/src/tool-spans.ts) · [Endpoint checks](verify.mjs)

```sh
# From the repository root, Node 22+, Git, npm and Chrome
npm ci
bash harness/tool-spans/replay.sh > fresh-spans.json
npm --prefix harness/tool-spans test
```

| Option | Default | Override |
| --- | --- | --- |
| Chrome | Installed Google Chrome on macOS, Playwright Chromium elsewhere | `CHROME_BIN=/path/to/chrome` |
| SDK | Git fetch by revision, archive of core and Prompt API sources | `RAKUTEN_REPO=/path/to/clone` |

## Single call · medians in milliseconds · five trials each

| Host pause before dispatch / after reply | Callback | SDK span | Callback start minus span start | Span end minus callback end |
| --- | ---: | ---: | ---: | ---: |
| 20 / 20 | 42.0 | 91.6 | 22.6 | 27.2 |
| 100 / 20 | 42.1 | 172.1 | 102.6 | 27.6 |
| 20 / 100 | 42.1 | 172.6 | 22.7 | 107.8 |

## Correlation · 50 callbacks · 45 CDP completions · 45 tool spans

| Reply | Callbacks | SDK result |
| --- | ---: | --- |
| Direct page call, no turn | 5 | No span |
| One pending call with matching ID | 15 | 15 matching turns |
| Two distinct IDs, reversed replies | 10 | 10 matching turns |
| Unknown ID | 5 | 5 zero-duration spans, pending call retained |
| Missing ID | 5 | 5 zero-duration spans, pending call retained |
| Two identical IDs, reversed replies | 10 | 10 wrong turns, first pending ID taken first |

## Trace fields

| Field | Source |
| --- | --- |
| `rows[].callbackRows` | Page `performance.now()` at entry and return of the same async function, including a 40 ms timer |
| `rows[].registrations` | Fixture requesting-turn end via SDK `spanTimestamp()`, before host dispatch |
| `rows[].consumeAtMs` | Fixture consuming-turn start after CDP replies, shared by both replies in a batch |
| `rows[].delivery` | Independent slot labels. Calls a then b, delivery b then a. One tool name, two turn indices, one synthetic exchange parent |
| `rows[].spans` | OpenTelemetry endpoints relative to the page time origin, SDK turn index and supplied call ID |
| `clocks` | Epoch origins and a host/page/host offset sample. Both measured intervals use the page clock |
| `privacyPass` | Input and output capture disabled. Successful fixture responses only. Checks for payload fields and two marker values across all 80 exported spans |
| Caller | Deterministic CDP client on loopback. Session and turn boundaries supplied by the fixture. [On-device selection and call IDs](on-device/) |
