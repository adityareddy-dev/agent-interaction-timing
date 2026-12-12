# Prompt API stream delivery

[Runner under review](https://github.com/webmachinelearning/built-in-ai-evals/pull/1) · [Proposed change and regression tests](streams.patch) · [Replay](replay.sh) · [On-device captures](on-device/)

```sh
# Node 26.14.0, git and bash
bash harness/streaming/replay.sh timed-streams
# timed-streams/{before,after}/{A.json,B.json,report.md}
```

| Synthetic stream | Session creation | First chunk, empty | First text | Last text | Close | First chunk with text, UTF-16 units | Later units | Later units/s |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| A | 5 ms | 10 ms | 80 ms | 280 ms | 980 ms | 2 | 24 | 120 |
| B | 5 ms | 10 ms | 80 ms | 680 ms | 980 ms | 101 | 12 | 20 |

```js
const unitsPerSecond = 1000 * (output.length - firstChunkCodeUnits) / (lastTextMs - ttftMs);
```

| Scope | Rule |
| --- | --- |
| Input | Scripted ReadableStream, deterministic clock, same output before and after patch |
| Time origin | Start of prompt streaming, after session creation |
| Rate | UTF-16 code units observed by the reader after the first nonempty chunk, sensitive to chunk boundaries |
| Timing sample | Completed nonempty streams, current records preferred over legacy values |
| Missing rate | One chunk, zero elapsed time, truncation, failure, unsupported input or missing boundaries |
| Aggregation | Per-response rates, median across eligible responses, sample count |
