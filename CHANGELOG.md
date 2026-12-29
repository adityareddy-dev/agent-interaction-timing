# Changelog

## Unreleased

- Import the observer from `agent-interaction-timing`, the installer from `/tool-call` and the Faro adapter from `/faro`. Each entry point includes TypeScript declarations.
- Stop forwarding INP reports after `stop()`. Reuse the same subscription on restart and count each buffered Event Timing entry once.
- Compare WebMCP calls with and without instrumentation in Chrome. The report includes the individual runs and checks each call against the callback that ran.
- Set `AIT_RESULTS_DIR` to rerun the Chrome 158 benchmark without overwriting the recorded measurements.

## December 28, 2026

- Support `exposedToOrigins` in the frame replay and enum hints in IntentLock. [Source](https://github.com/adityareddy-dev/agent-interaction-timing/commit/a78f945ba952b0079bb9236f7c96e45df06501ba)

## December 24, 2026

- Add the draft `tool-call` entry, classic script, Chromium patch and five-site measurements. [Source](https://github.com/adityareddy-dev/agent-interaction-timing/commit/53d4a790a695317f4a69b8a40623fcd17aed1ba2)
