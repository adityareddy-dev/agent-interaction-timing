# `"tool-call"` entries: tests, a Chromium patch and measurements

In [my draft](https://github.com/WICG/agent-interaction-measurement/pull/5) for [Agent Interaction Measurement](https://github.com/WICG/agent-interaction-measurement), a finished call to a WebMCP tool that a script registered gets a `"tool-call"` performance entry. This folder has a Chromium patch that adds the entry, a way to run the draft's tests against any other version of it, and [measurements on five public sites](https://adityareddy.dev/agent-interaction-timing/tool-call/).

## Run the tests

In a browser that has the entry, such as your own build of Chromium:

```sh
harness/tool-call/run-tests.sh ~/chromium/src/out/Default/chrome ~/chromium/src/out/Default/chromedriver
```

In Chrome Canary, with [the script](../../README.md#tool-calls) that adds the entry:

```sh
harness/tool-call/run-tests.sh script
```

Both need Git and Python 3. They get [WPT](https://web-platform-tests.org/) and the draft's tests, and the second one also downloads the browser. Everything goes to `harness/tool-call/work`.

The tests find tools with WebMCP's `ToolSource`, which Chrome has from 162.0.8220.0 on. In the patch, calls through the older `document.modelContext.executeTool()` get the same entries.

Anything you add at the end goes to `wpt run`. `--log-mach - --log-mach-verbose` lists every subtest.

Ubuntu 23.10 and later [don't let a browser that you built or downloaded use its sandbox](https://chromium.googlesource.com/chromium/src/+/main/docs/security/apparmor-userns-restrictions.md). It doesn't start then, and the run ends with "Max restarts exceeded". `run-tests.sh script` turns the sandbox off there. For your own build, add `--binary-arg=--no-sandbox`.

| Version | Pass | `PRECONDITION_FAILED` | Fail |
| --- | --- | --- | --- |
| Chromium with `chromium.patch` | 76 | 0 | 0 |
| Chrome Canary with the script | 69 | 5 | 2 |
| Chrome Canary alone | 1 | 0 | 75 |

`results/tests.json` has the status of every subtest.

The five check who made the call, which a script can't know. The two check input that the browser couldn't read, which a script never hears about.

The tests call tools from pages and frames. A page can't make a call as the browser's own agent or as an extension, so a browser that has those needs its own tests for them. In the patch, that's `ModelContextToolCallTimingTest` in `model_context_test.cc`:

```sh
autoninja -C out/Default blink_unittests
out/Default/blink_unittests --gtest_filter='ModelContextToolCallTimingTest.*'
```

It checks the entries for calls by the browser's agent, a call from a page with an opaque origin, and a call to a form, which gets none.

To check them by hand, have the agent call the four tools on [this page](https://adityareddy.dev/agent-interaction-timing/tool-call/try/). It shows every entry, and what `caller` should say.

## Build Chromium with the entry

`chromium.patch` applies to `d3b7136929ca867339fe33e1eb8c5313c263abaf` (162.0.8238.0):

```sh
cd ~/chromium/src
git checkout d3b7136929ca867339fe33e1eb8c5313c263abaf
gclient sync
git apply /path/to/agent-interaction-timing/harness/tool-call/chromium.patch
gn gen out/Default
autoninja -C out/Default chrome chromedriver
```

I ran the tests on `headless_shell`, which builds faster. `run-tests.sh` takes either one.

The entry has its own runtime feature, `ToolCallTiming`. It's on with `--enable-experimental-web-platform-features`, which WPT sets.

It's a prototype, and these calls need more work:

- Chrome's agent framework also runs tasks for an extension API and for remote automation, and doesn't pass on which one a call is for. The patch reports all of them as `"browser-agent"`.
- A call from an extension's content script is `"page"`.
- A call that [goes on in a second callback](https://github.com/webmachinelearning/webmcp/blob/main/continuations-explainer.md) gets one entry, for the first callback.
- A call to a declarative tool, which is a form, gets no entry. The draft leaves those out for now.
- Chromium [doesn't pass on a `SharedArrayBuffer` or a `WebAssembly.Module` yet](https://crbug.com/599870740), even where WebMCP allows it. A call with one in its input gets no entry, and a tool that returns one gets `"error"`. In the draft, that call gets an entry and that tool gets `"success"`.

## Break it

To check that the tests notice a mistake, I broke one step at a time:

```sh
node harness/tool-call/broken-steps.mjs /path/to/canary /path/to/its/chromedriver
node harness/tool-call/broken-steps.mjs /path/to/patched/chrome /path/to/its/chromedriver --native
```

The first command breaks the script in the 28 ways that `broken-steps.json` lists. It needs a browser without the entry, because the script does nothing in one that has it. The second breaks Chromium in the 35 ways in `chromium-broken-steps.json`, and needs a build with `chromium-broken-steps.patch` on top of `chromium.patch`. That build works as usual until `TOOL_CALL_BROKEN_STEP` names a step.

The tests noticed every one. `results/broken-steps-script.json` and `results/broken-steps-browser.json` say which subtests did. Run one command at a time, because WPT's servers always use the same ports.

## Measure the sites

```sh
npm ci
CHROME_BIN=/path/to/canary node harness/tool-call/measure-pages.mjs --out harness/tool-call/results/pages-script.json
CHROME_BIN=/path/to/patched/chrome node harness/tool-call/measure-pages.mjs --native --out harness/tool-call/results/pages-browser.json
node harness/tool-call/build-page.mjs
```

`measure-pages.mjs` lists the sites, the calls and what each round does, and prints a summary. `build-page.mjs` writes [the results page](https://adityareddy.dev/agent-interaction-timing/tool-call/) from the files in `results/`. The page's text describes my results, so it stops with an error if new ones say something else, or if they come from another browser version than `results/tests.json`.
