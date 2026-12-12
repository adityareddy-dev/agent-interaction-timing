# Reusing a CDP reference after a catalog change

[WebMCP #357](https://github.com/webmachinelearning/webmcp/issues/357#issuecomment-6496141851) · [Shopping catalog](catalog.md) · [CDP runner](run-retained-reference.mjs) · [Callback identity test](retained-reference.test.mjs)

```sh
npm ci
export CHROME_BIN=/path/to/chrome
node --test harness/retained-reference.test.mjs
node harness/run-retained-reference.mjs > retained-reference.json
```

## One document · browse → cart → account → browse

| Saved fields from the first `product_price` registration | At cart | Back at browse | Fresh reference at browse |
| --- | --- | --- | --- |
| [Chrome 158.0.8127.109](results/retained-reference-158.json) · frame and name | Tool not found | 2,800 cents | 2,800 cents |
| [Chrome for Testing 160.0.8195.19](results/retained-reference-160.json) · frame and name | Tool not found | 2,800 cents, new registration ID | 2,800 cents |
| Same 160 headless shell · frame and original `toolId` | Tool not found | Tool not found | 2,800 cents with the new ID |

| Check | Evidence |
| --- | --- |
| Saved reference | Original frame and name or ID sent directly to `WebMCP.invokeTool` |
| Rejection | CDP command error, zero invocation events and zero page callbacks |
| Success | One page callback, one `toolInvoked` and one `toolResponded` sharing the returned `invocationId` |
| Callback identity control | Distinct A and B callback markers under the same name. The saved name and fresh reference both returned B after replacement |
| Scope | One local trace per build, scripted CDP calls, no model or prefix cache measurement |
