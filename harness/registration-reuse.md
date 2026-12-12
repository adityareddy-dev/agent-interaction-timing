# Cancellation after a tool name is reused

[Event identity](https://github.com/webmachinelearning/webmcp/issues/384) · [Chrome 158.0.8127.109](results/registration-reuse-158.json) · [Chromium 160.0.8195.19](results/registration-reuse-160.json)

```sh
npm ci
CHROME_BIN=/path/to/chrome node harness/run-registration-reuse.mjs > reuse.json
node --test harness/registration-reuse.test.mjs
```

## Old lookup pending → abort registration → register replacement → invoke replacement

| Cancel first, complete the other | Two toolactivated names | toolcancel name | Callback abort label |
| --- | --- | --- | --- |
| Original | lookup, lookup | lookup | old |
| Replacement | lookup, lookup | lookup | replacement |
| Original, distinct names | lookup, other | lookup | old |
| Replacement, distinct names | lookup, other | other | replacement |

| Check | Each build |
| --- | --- |
| Same name | 2 orders × 4 completion and cancellation pairs |
| Distinct names | 2 controls |
| DOM events with a tool or invocationId property | 0 |
| CDP toolInvoked → toolResponded, joined by invocationId | 20 calls, 20 terminals |
| Extra terminals after late resolution through 50 ms after last action | 0 |
