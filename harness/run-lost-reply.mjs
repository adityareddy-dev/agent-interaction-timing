import { MessageChannel } from 'node:worker_threads';
import { isMain, withWebMcpPage } from './timing-browser.mjs';

const scenarios = [
  { name: 'delivered', read: true },
  { name: 'lost-unconfirmed', dropFirstReply: true },
  { name: 'lost-same-key-retry', dropFirstReply: true, retryKey: 'operation-1', read: true },
  { name: 'lost-fresh-key-retry', dropFirstReply: true, retryKey: 'operation-2', read: true },
  { name: 'callback-rejects-before-effect', rejectFirst: true, read: true },
];

const counterPage = `
<title>WebMCP counter recovery</title>
<output aria-label="Counter">0</output>
<script>
  const modelContext = document.modelContext || navigator.modelContext;
  if (!modelContext) throw new Error('The WebMCP API is unavailable');

  const display = document.querySelector('output');
  const operations = new Map();
  const timeline = [];
  let counter = 0;

  function record(event, toolName, input, details = {}) {
    timeline.push({ event, toolName, callId: input.callId, key: input.key, pageAtMs: performance.now(), ...details });
  }

  function register(name, description, readOnlyHint, execute) {
    modelContext.registerTool({
      name,
      description,
      annotations: { readOnlyHint },
      inputSchema: {
        type: 'object',
        properties: {
          callId: { type: 'string' },
          key: { type: 'string' },
          rejectBeforeEffect: { type: 'boolean' },
        },
        required: ['callId', 'key'],
      },
      async execute(input) {
        record('callback-started', name, input);
        try {
          const output = execute(input);
          record('callback-fulfilled', name, input, { output });
          return output;
        } catch (error) {
          record('callback-rejected', name, input, { error: error.message });
          throw error;
        }
      },
    });
  }

  register('increment', 'Increment once for the operation key', false, input => {
    if (input.rejectBeforeEffect) throw new Error('Fixture rejection before increment');
    const { key } = input;
    if (operations.has(key)) return { applied: true, counter: operations.get(key), deduplicated: true };
    counter++;
    operations.set(key, counter);
    display.textContent = String(counter);
    record('effect-applied', 'increment', input, { counter });
    return { applied: true, counter, deduplicated: false };
  });

  register('read_counter', 'Read the counter and check the original operation key', true, ({ key }) => {
    return { counter, applied: operations.has(key) };
  });

  window.counterFixture = {
    reset() {
      counter = 0;
      display.textContent = '0';
      operations.clear();
      timeline.length = 0;
    },
    observe() {
      return { displayedCounter: Number(display.textContent), pageTimeline: timeline };
    },
  };
</script>
`;

async function deliverReply(response, disconnect) {
  const { port1: bridge, port2: agent } = new MessageChannel();
  try {
    return await new Promise(resolve => {
      agent.once('message', response => resolve({ status: 'delivered', atMs: performance.now(), response }));
      agent.once('close', () => resolve({ status: 'unavailable', atMs: performance.now() }));
      if (disconnect) agent.close();
      bridge.postMessage(response);
    });
  } finally {
    bridge.close();
    agent.close();
  }
}

export async function runLostReply() {
  return withWebMcpPage(counterPage, async ({ page, start, finish, chrome }) => {
    const results = [];
    for (const scenario of scenarios) {
      await page.evaluate(() => window.counterFixture.reset());
      const attempts = [];

      async function call(interactionId, toolName, input, dropReply = false) {
        const browser = await finish(await start(toolName, input));
        const agent = await deliverReply(browser.response, dropReply);
        attempts.push({ interactionId, toolName, input, browser, agent });
        return agent;
      }

      const key = 'operation-1';
      const first = await call('initial', 'increment', {
        callId: 'first', key, rejectBeforeEffect: Boolean(scenario.rejectFirst),
      }, scenario.dropFirstReply);
      const initialAssessment = first.status === 'unavailable' ? 'unknown'
        : first.response.status === 'Completed' ? 'completed' : 'failed';
      const outcomes = [{ interactionId: 'initial', agentTaskAssessment: initialAssessment, userFeedback: 'none' }];

      if (scenario.retryKey) {
        await call('recovery', 'increment', { callId: 'retry', key: scenario.retryKey });
      }
      if (scenario.read) {
        const read = await call(scenario.retryKey ? 'recovery' : 'initial', 'read_counter', { callId: 'read', key });
        if (scenario.retryKey) {
          const confirmed = read.response.output.applied && read.response.output.counter === 1;
          outcomes.push({
            interactionId: 'recovery',
            agentTaskAssessment: confirmed ? 'completed with difficulties' : 'failed',
            userFeedback: 'none',
          });
        }
      }

      const observation = await page.evaluate(() => window.counterFixture.observe());
      const effects = observation.pageTimeline.filter(entry => entry.event === 'effect-applied');
      results.push({ name: scenario.name, attempts, outcomes, ...observation, effects });
    }
    return { chrome, faultBoundary: 'after WebMCP.toolResponded, before fixture agent receives reply', results };
  });
}

if (isMain(import.meta.url)) {
  console.log(JSON.stringify(await runLostReply(), null, 2));
}
