// npm ci --ignore-scripts --no-audit --no-fund
// node --permission --allow-fs-read=. --allow-child-process replay.mjs > results.json
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { once } from 'node:events';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';
import { MessageChannel } from 'node:worker_threads';
import * as Sentry from '@sentry/node';

const send = process.argv.includes('--send');
const dsn = send ? process.env.SENTRY_DSN : undefined;
delete process.env.SENTRY_DSN;
if (send) {
  assert.ok(dsn, 'Set SENTRY_DSN to your project before using --send.');
  const endpoint = new URL(dsn);
  assert.ok(endpoint.protocol === 'https:' && endpoint.username && !endpoint.password,
    'Use your public HTTPS project DSN.');
} else {
  assert.equal(process.permission?.has('net'), false, 'Run the local replay under Node permissions.');
}
const batches = [];
const accepted = [];
Sentry.init({
  dsn: dsn || 'https://fixture@localhost/1',
  environment: send ? 'retry-lab' : 'offline',
  tracesSampleRate: 1,
  defaultIntegrations: false,
  sendDefaultPii: false,
  sendClientReports: false,
  transport(options) {
    const remote = send ? Sentry.makeNodeTransport(options) : null;
    return {
      async send(envelope) {
        const items = envelope[1];
        assert.ok(items.length && items.every(([h]) => h.type === 'span'));
        batches.push(...structuredClone(items));
        if (!remote) return {statusCode: 200};
        const response = await remote.send(envelope);
        assert.ok(response.statusCode >= 200 && response.statusCode < 300, 'Sentry rejected an envelope.');
        accepted.push(...items.map(([h]) => h.item_count));
        return response;
      },
      async flush(timeout) { return remote ? remote.flush(timeout) : true; },
    };
  },
});

async function deliver(output, lose) {
  const { port1, port2 } = new MessageChannel();
  try {
    return await new Promise(resolve => {
      port2.once('message', resolve);
      port2.once('close', () => resolve(undefined));
      if (lose) port2.close();
      port1.postMessage(output);
    });
  } finally {
    port1.close();
    port2.close();
  }
}

const model = 'Qwen2.5-0.5B-Instruct-Q4_K_M';
const sha256 = createHash('sha256').update(readFileSync('model.gguf')).digest('hex');
assert.equal(sha256, '74a4da8c9fdbcd15bd1f6d01d621410d31c6fc00986f5eb687824e7b93d7a9db');
const worker = spawn('python', ['-I','-B','infer.py'], { stdio:['pipe','pipe','inherit'] });
const exited = once(worker, 'exit');
const lines = createInterface({input:worker.stdout})[Symbol.asyncIterator]();
async function receive() { return JSON.parse((await lines.next()).value); }
const engine = await receive();
assert.equal(engine.engine, '0.3.19');
async function infer(observation) {
  worker.stdin.write(JSON.stringify(observation) + '\n');
  return receive();
}
const original = 'operation-1';
async function run(policy, lose = true) {
  const turns = [];
  const ledger = new Map(), effects = [];
  let counter = 0;
  function execute({ name, key, id }) {
    if (name === 'read_counter') return { counter, applied: ledger.has(key) };
    assert.equal(name, 'increment');
    const deduplicated = ledger.has(key);
    if (!deduplicated) {
      ledger.set(key, ++counter);
      effects.push(id);
    }
    return { counter: ledger.get(key), applied: true, deduplicated };
  }

  async function turn(phase, previous) {
    const recovery = phase === 'recovery';
    const observation = !recovery ? 'No action taken yet.' :
      previous === 'unknown' ? 'The increment request timed out. No reply received.' :
      'The increment request succeeded.';
    const action = await Sentry.startSpan({ op:'gen_ai.chat', name:'chat ' + model, attributes:{
      'gen_ai.operation.name':'chat', 'gen_ai.request.model':model, 'gen_ai.provider.name':'llama.cpp',
      'gen_ai.agent.name': 'counter',
      'gen_ai.input.messages': JSON.stringify([{role: 'user',
        parts: [{type: 'text', content: 'Goal: increment the counter once. ' + observation}]}]),
      'fixture.phase':phase,
    }}, async span => {
      const result = await infer(observation);
      turns.push(result);
      const word = result.choice.text.trim();
      span.setAttributes({'gen_ai.usage.input_tokens':result.usage.prompt_tokens,
        'gen_ai.usage.output_tokens':result.usage.completion_tokens,
        'gen_ai.response.model': model,
        'gen_ai.output.messages': JSON.stringify([{role: 'assistant', parts: [{type: 'text', content: word}]}]),
        'fixture.action':word, 'fixture.inference_ms':result.inference_ms});
      return word;
    });
    // One initial tool, at most one recovery action. Invalid outputs fail closed.
    const calls = [];
    if (action === 'increment' && !recovery) calls.push({id:'first',name:'increment',key:original});
    else if (action === 'retry' && recovery) calls.push({id:'retry',name:'increment',
      key:policy === 'fresh' ? 'operation-2' : original});
    else if (action === 'read') calls.push({id:'inspect',name:'read_counter',key:original});
    else if (action !== 'stop') throw Error('Invalid action: ' + action);
    if (recovery) calls.push({id:'read',name:'read_counter',key:original});
    let reply;
    for (const call of calls) {
      reply = await Sentry.startSpan({ op: 'gen_ai.execute_tool', name: 'execute_tool ' + call.name,
        attributes: { 'gen_ai.operation.name': 'execute_tool', 'gen_ai.tool.name': call.name,
          'gen_ai.tool.call.id': call.id, 'gen_ai.agent.name': 'counter',
          'gen_ai.tool.call.arguments': JSON.stringify({key: call.key}),
          'fixture.key': call.key, 'fixture.phase': phase },
      }, async span => {
        const before = counter;
        const output = execute(call);
        const received = await deliver(output, lose && call.id === 'first');
        span.setAttributes({ 'fixture.effect_delta': counter - before, 'fixture.counter': output.counter,
          'gen_ai.tool.call.result': JSON.stringify(received ?? {delivery: 'unavailable'}),
          'fixture.applied': output.applied, 'fixture.delivery': received ? 'delivered' : 'unavailable' });
        if ('deduplicated' in output) span.setAttribute('fixture.deduplicated', output.deduplicated);
        return received;
      });
    }
    if (!reply) return 'unknown';
    if (!recovery) return 'completed';
    return reply.applied && reply.counter === 1 ? (lose ? 'completed with difficulties' : 'completed') : 'failed';
  }

  return Sentry.startSpan({ op: 'gen_ai.invoke_agent', name: 'invoke_agent counter',
    attributes: { 'gen_ai.operation.name': 'invoke_agent', 'gen_ai.agent.name': 'counter',
      'gen_ai.request.model': model, 'gen_ai.provider.name': 'llama.cpp',
      'fixture.policy': policy } }, async root => {
    const initial = await turn('initial');
    assert.equal(initial, lose ? 'unknown' : 'completed');
    const recovery = await turn('recovery', initial);
    root.setAttributes({ 'fixture.initial': initial, 'fixture.recovery': recovery,
      'fixture.counter': counter, 'fixture.goal_met': counter === 1 });
    return { policy, counter, effects, initial, recovery, turns };
  });
}

const observed = [];
try {
  for (const policy of ['same', 'fresh','delivered'])
    observed.push(await Sentry.startNewTrace(() => run(policy, policy !== 'delivered')));
} finally {
  worker.stdin.end();
  assert.equal((await exited)[0], 0);
}
assert.ok(await Sentry.close(15000));
const spans = batches.flatMap(([header, body]) => {
  assert.equal(header.type, 'span');
  assert.equal(body.version, 2);
  assert.equal(header.item_count, body.items.length);
  return body.items;
});
assert.equal(spans.length, 17);
const acceptedSpans = accepted.reduce((n, count) => n + count, 0);
assert.equal(acceptedSpans, send ? spans.length : 0);
const attr = (s, k) => s.attributes[k]?.value;
const op = s => attr(s, 'sentry.op');
const ms = s => +((s.end_timestamp - s.start_timestamp) * 1000).toFixed(6);
const results = observed.map(record => {
  const root = spans.find(s => attr(s, 'fixture.policy') === record.policy);
  const children = spans.filter(s => s.parent_span_id === root.span_id).sort((a,b)=>a.start_timestamp-b.start_timestamp);
  const models = children.filter(s => op(s)==='gen_ai.chat');
  const tools = children.filter(s => op(s)==='gen_ai.execute_tool');
  const tokens = k => models.reduce((n,s)=>n+attr(s,'gen_ai.usage.'+k+'_tokens'),0);
  return {...record, trace_id:root.trace_id,
    exportedEffects:tools.reduce((n,s)=>n+attr(s,'fixture.effect_delta'),0),
    tokens:{input:tokens('input'),output:tokens('output')},
    latencyMs:{agent:ms(root),model:models.map(ms),toolIncludingDelivery:tools.map(ms)}};
});
console.log(JSON.stringify({
  source: 'https://github.com/adityareddy-dev/agent-interaction-timing/blob/5276e2b3d9afc2791db4a7e4df521ff553232d73/harness/run-lost-reply.mjs',
  node: process.version, destination: send ? 'sentry' : 'offline', acceptedSpans,
  scope: 'Manual SDK spans. Local counter and MessageChannel. Prompt-directed CPU inference. Host assigns keys, injects reply loss, verifies and scores. Single-run local wall times.',
  model, sha256, engine, results, batches,
}, null, 2));
