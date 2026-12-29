# Contributing

I maintain the reference observer and the browser experiments here. Open a
[GitHub issue](https://github.com/adityareddy-dev/agent-interaction-timing/issues)
for a question, a bug or a result that differs from a recorded run. Include
the browser build, enabled features, Node version, command, expected result
and what you observed. A small local page helps me reproduce a timing issue.
Remove credentials, user data and tool inputs from any trace you share.

For a patch, work from the current main branch. Include a regression test
and describe which browser behavior the test relies on. I review changes
through pull requests. For a change to attribution, include a control where
the caller is unknown. Keep dated measurements intact when rerunning a study.

```sh
npm ci
npm run build
npm run typecheck
npm run test:package
CHROME_BIN=/path/to/chrome-162 npm test
node --test harness/benchmark-tool-call.test.mjs
CHROME_BIN=/path/to/chrome-162 npm run benchmark:tool-call
```

The package checks use Node 22.13 or later. For browser experiments see
[the replay commands](README.md#replays--december-11-2026) and
[the draft tests](harness/tool-call/README.md). Include the command and the
browser version when reporting a test result.
