import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = path => JSON.parse(readFileSync(path, 'utf8'));
const { results, batches, destination, acceptedSpans } = read(process.argv[2] ?? 'results.json');
const published = process.argv[3] ? read(process.argv[3]).results : null;
const spans = batches.flatMap(([, body]) => body.items);
const attr = (span, key) => span.attributes[key]?.value;
assert.ok(['offline','sentry'].includes(destination));
assert.equal(acceptedSpans, destination === 'sentry' ? 17 : 0);
assert.deepEqual(results.map(r => r.policy), ['same', 'fresh','delivered']);
assert.equal(new Set(results.map(r => r.trace_id)).size, 3);
assert.equal(spans.length, 17);
assert.equal(new Set(spans.map(s => s.span_id)).size, spans.length);
for (const result of results) {
  const trace = spans.filter(s => s.trace_id === result.trace_id);
  const control = result.policy === 'delivered';
  assert.equal(trace.length, control ? 5 : 6);
  assert.ok(trace.every(s => s.status === 'ok'));
  const root = trace.find(s => !s.parent_span_id);
  assert.equal(attr(root, 'fixture.policy'), result.policy);
  const children = trace.filter(s => s !== root).sort((a, b) => a.start_timestamp - b.start_timestamp);
  assert.ok(children.every(s => s.parent_span_id === root.span_id));
  const tools = children.filter(s => attr(s, 'sentry.op') === 'gen_ai.execute_tool');
  const models = children.filter(s => attr(s, 'sentry.op') === 'gen_ai.chat');
  assert.deepEqual([tools.length, models.length], [control ? 2 : 3, 2]);
  const values = key => tools.map(s => attr(s, key));
  const same = result.policy === 'same';
  for (const tool of tools) {
    assert.deepEqual(JSON.parse(attr(tool, 'gen_ai.tool.call.arguments')), {key: attr(tool, 'fixture.key')});
  }
  assert.equal(attr(root,'sentry.op'),'gen_ai.invoke_agent');
  assert.equal(attr(root,'sentry.sdk.version'),'11.27.0');
  assert.ok(trace.every(s=>s.start_timestamp >= root.start_timestamp && s.end_timestamp <= root.end_timestamp && s.end_timestamp > s.start_timestamp));
  assert.deepEqual(result.turns.map(t=>t.choice.text.trim()), ['increment',control?'stop':'retry']);
  assert.equal(result.turns.length, models.length);
  models.forEach((m,i)=>{
    const t=result.turns[i];
    assert.equal(attr(m,'fixture.action'),t.choice.text.trim());
    assert.equal(attr(m,'fixture.inference_ms'),t.inference_ms);
    assert.ok(t.inference_ms>0);
    assert.equal(attr(m,'gen_ai.usage.input_tokens'),t.input_ids.length);
    assert.equal(t.input_ids.length,t.usage.prompt_tokens);
    assert.equal(attr(m,'gen_ai.usage.output_tokens'),t.usage.completion_tokens);
    assert.ok(t.usage.completion_tokens>0);
    assert.equal(t.usage.total_tokens,t.usage.prompt_tokens+t.usage.completion_tokens);
    if(!control) assert.deepEqual(t.input_ids,results[0].turns[i].input_ids);
  });
  assert.equal(attr(tools.at(-1),'gen_ai.tool.name'),'read_counter');
  assert.equal(attr(tools.at(-1),'fixture.applied'),true);
  if (!control) assert.equal(attr(tools[1],'fixture.deduplicated'),same);
  assert.deepEqual(values('fixture.effect_delta'), control ? [1,0] : [1, same ? 0 : 1, 0]);
  assert.deepEqual(values('fixture.delivery'), control ? ['delivered','delivered'] : ['unavailable', 'delivered', 'delivered']);
  assert.deepEqual(values('fixture.key'), control ? ['operation-1','operation-1'] : ['operation-1', same ? 'operation-1' : 'operation-2', 'operation-1']);
  const count = values('fixture.effect_delta').reduce((a, b) => a + b, 0);
  for (const value of [result.counter, result.exportedEffects, attr(tools.at(-1), 'fixture.counter')]) assert.equal(value, count);
  assert.equal(attr(root, 'fixture.initial'), control ? 'completed' : 'unknown');
  assert.equal(attr(root, 'fixture.recovery'), control ? 'completed' : same ? 'completed with difficulties' : 'failed');
  assert.equal(result.recovery, attr(root, 'fixture.recovery'));
  for (const unit of ['input', 'output']) {
    assert.equal(models.reduce((n, m) => n + attr(m, 'gen_ai.usage.' + unit + '_tokens'), 0), result.tokens[unit]);
  }
  const ms = s => +((s.end_timestamp - s.start_timestamp) * 1000).toFixed(6);
  assert.deepEqual(result.latencyMs, { agent: ms(root), model: models.map(ms), toolIncludingDelivery: tools.map(ms) });
  assert.equal(attr(root,'fixture.counter'), count);
  assert.equal(attr(root,'fixture.goal_met'), count === 1);
  assert.equal(attr(root,'sentry.environment'), destination === 'sentry' ? 'retry-lab' : 'offline');
  assert.equal(JSON.parse(attr(tools.at(-1), 'gen_ai.tool.call.result')).counter, count);
  assert.deepEqual(models.map(m => JSON.parse(attr(m,'gen_ai.output.messages'))[0].parts[0].content),
    result.turns.map(t => t.choice.text.trim()));
  if (published) {
    const source = published.find(r => r.name === (control ? 'delivered' : 'lost-' + result.policy + '-key-retry'));
    assert.equal(count, source.displayedCounter);
    assert.deepEqual(result.effects, source.effects.map(e => e.callId));
    assert.deepEqual(control ? [result.initial] : [result.initial, result.recovery], source.outcomes.map(o => o.agentTaskAssessment));
    assert.deepEqual(values('gen_ai.tool.call.id'), source.attempts.map(a => a.input.callId));
    assert.deepEqual(values('gen_ai.tool.name'), source.attempts.map(a => a.toolName));
    assert.deepEqual(values('fixture.key'), source.attempts.map(a => a.input.key));
    assert.deepEqual(values('fixture.delivery'), source.attempts.map(a => a.agent.status));
    assert.deepEqual(values('fixture.counter'), source.attempts.map(a => a.browser.response.output.counter));
  }
  console.log(result.policy, count, result.recovery, published ? '(Chrome comparison passed)' : '');
}
