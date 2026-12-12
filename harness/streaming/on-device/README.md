# Chrome Prompt API stream delivery

[Proposed runner](../streams.patch) · [Separate direct control](direct.json) · [Observed chunks and runner timings from the same eight streams](observed.json) · [Observer](measure.js)

| Case | Rep | Text chunks | Session creation ms | First text ms | Last text ms | Close ms | Later UTF-16 units | Later units/s |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| det-03 | 1 | 1 | 2305 | 1500.1 | 1500.1 | 1500.2 | 0 | n/a |
| det-03 | 2 | 1 | 1 | 174.0 | 174.0 | 174.0 | 0 | n/a |
| det-02 | 1 | 10 | 1 | 166.8 | 314.9 | 315.0 | 9 | 60.8 |
| det-02 | 2 | 10 | 1 | 167.6 | 318.5 | 318.6 | 9 | 59.6 |
| write-04 | 1 | 48 | 1 | 146.7 | 803.4 | 803.5 | 211 | 321.3 |
| write-04 | 2 | 50 | 1 | 147.5 | 831.8 | 832.0 | 225 | 328.8 |
| create-03 | 1 | 38 | 1 | 137.7 | 655.4 | 655.5 | 154 | 297.5 |
| create-03 | 2 | 43 | 1 | 142.2 | 729.4 | 729.5 | 166 | 282.7 |

| Capture | Scope |
| --- | --- |
| Runtime | Windows, Chrome 158.0.8127.108, Node 24.22.3, Playwright Core 1.66.0, installed on-device component 2025.8.8.1141, manifest 1.20261108.2 |
| Protocol | Four starter cases in table order, balanced requested, two fresh sessions per case, direct run first, separate browser launch for observation |
| Fresh profile | [Direct](repeat/direct.json) and [observed](repeat/observed.json) repeat, 183 chunks, zero empty, six eligible rates and two single-chunk responses |
| Table | Patched runner clock starting after session creation, before promptStreaming. Rounding for display only. |
| Observation | 201 chunks, zero empty. Iterator arrival and next read bound each text timestamp. Stream end and the samplingMode read bound total time. |
| Rate | UTF-16 units after the first text chunk divided by seconds from first to last text. Six eligible responses. Two single-chunk responses. |
| Original projection | Rounded observer times from this capture. Original runner executed separately on the [synthetic streams](../). |
| Archive | Case IDs, lengths, timing, configuration and checks. No prompt or response text. |

```sh
# Offline archive check
node harness/streaming/on-device/verify.mjs
# Pinned runner, synthetic tests, observer tests
bash harness/streaming/replay.sh timed-streams
```

```powershell
# From the repository root after replay.sh, using the two installed Windows components
./harness/streaming/on-device/run.ps1 -Replay timed-streams
# Output in a new temporary directory with an isolated profile
```
