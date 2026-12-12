import { ROOT_CONTEXT, SpanStatusCode, trace } from '@opentelemetry/api';
import { InMemorySpanExporter, SimpleSpanProcessor, TracerProvider } from '@opentelemetry/sdk-trace';
import {
  DEFAULT_CAPTURE_CONFIG, GEN_AI, WEB_AI, readToolCall, spanTimestamp, toolTrafficFrom,
} from '@built-in-ai-obs/core';
import { createSessionState } from './.build/upstream/packages/instrumentation-prompt-api/src/session.ts';
import {
  emitToolExecutionSpans, registerToolCalls,
} from './.build/upstream/packages/instrumentation-prompt-api/src/tool-spans.ts';

let toolName;
const names = ['lookup_flight', 'lookup_hotel'];
const inputCanary = 'ADI112_PRIVATE_ARGUMENT_CANARY';
const outputCanary = 'ADI112_PRIVATE_RESULT_CANARY';
const config = { ...DEFAULT_CAPTURE_CONFIG, captureInput: false, captureOutput: false };

const exporter = new InMemorySpanExporter();
const provider = new TracerProvider({
  spanProcessors: [new SimpleSpanProcessor({ exporter })],
});
const tracer = provider.getTracer('adi-112-local-replay');
const callbackRows = [];
let exchange;
let parent;
let state;
let consumeAtMs;

async function execute({ slot, bodyMs, marker }, actual) {
  const startedAtMs = performance.now();
  if (marker !== inputCanary) throw new Error('The browser callback did not receive the fixture argument');
  await new Promise(resolve => setTimeout(resolve, bodyMs));
  const result = { marker: outputCanary };
  callbackRows.push({ slot, actual, startedAtMs, endedAtMs: performance.now() });
  return result;
}

const modelContext = document.modelContext ?? navigator.modelContext;
if (!modelContext) throw new Error('Chrome WebMCP registration is unavailable');
for (const name of names) modelContext.registerTool({
  name,
  description: name === 'lookup_flight' ? 'Find a flight itinerary' : 'Find a hotel reservation',
  inputSchema: {
    type: 'object',
    properties: { slot: { type: 'string' }, bodyMs: { type: 'number' }, marker: { type: 'string' } },
    required: ['slot', 'bodyMs', 'marker'],
  },
  execute: input => execute(input, name),
});

function initialize(hasSdkTraffic, name) {
  if (!names.includes(name)) throw new Error('Unknown selection');
  toolName = name;
  exporter.reset();
  callbackRows.length = 0;
  consumeAtMs = null;
  state = createSessionState({ sessionId: 'fixture-session', conversationId: 'fixture-conversation' });
  exchange = hasSdkTraffic
    ? tracer.startSpan('fixture.exchange', { startTime: spanTimestamp() }, ROOT_CONTEXT)
    : undefined;
  parent = exchange ? trace.setSpan(ROOT_CONTEXT, exchange) : ROOT_CONTEXT;
}

function register({ id, turnIndex, bodyMs, slot }) {
  const options = { slot, bodyMs, marker: inputCanary };
  const call = readToolCall({ name: toolName, callId: id, arguments: options });
  state.turnIndex = turnIndex;
  const runnableAt = spanTimestamp();
  registerToolCalls(state, [call], parent, runnableAt);
  return runnableAt - performance.timeOrigin;
}

function consume(replies) {
  const at = spanTimestamp();
  consumeAtMs = at - performance.timeOrigin;
  const content = replies.map(({ id, result }) => ({
    type: 'tool-response',
    value: { name: toolName, ...(id === null ? {} : { callId: id }), result },
  }));
  const { responses } = toolTrafficFrom([{ role: 'tool', content }]);
  emitToolExecutionSpans({
    config,
    endTime: at,
    fallbackParent: parent,
    providerName: 'deterministic.fixture',
    responses,
    state,
    tracer,
  });
}

const relativeMs = ([seconds, nanos]) =>
  (seconds * 1000 - performance.timeOrigin) + nanos / 1e6;

async function collect() {
  exchange?.end(spanTimestamp());
  await provider.forceFlush();
  const allSpans = exporter.getFinishedSpans();
  const tools = allSpans.filter(span => span.attributes[GEN_AI.OPERATION_NAME] === 'execute_tool');
  const exchangeContext = exchange?.spanContext();
  const payloadKeys = [
    GEN_AI.TOOL_CALL_ARGUMENTS, GEN_AI.TOOL_CALL_RESULT, 'gen_ai.input.messages',
    'gen_ai.output.messages', 'gen_ai.system_instructions', 'mlflow.spanInputs', 'mlflow.spanOutputs',
  ];
  const privacyPass = allSpans.every(span => {
    const exportedFields = JSON.stringify({
      name: span.name, attributes: span.attributes, status: span.status,
      events: span.events, links: span.links, resource: span.resource.attributes,
    });
    return !payloadKeys.some(key => key in span.attributes)
      && !exportedFields.includes(inputCanary) && !exportedFields.includes(outputCanary);
  });
  return {
    callbackRows,
    consumeAtMs,
    pendingTurns: state.pendingCalls.map(call => call.turnIndex),
    exportedSpans: allSpans.length,
    privacyPass,
    spans: tools.map(span => ({
      startMs: relativeMs(span.startTime),
      endMs: relativeMs(span.endTime),
      durationMs: span.duration[0] * 1000 + span.duration[1] / 1e6,
      hasFixtureParent: span.parentSpanContext?.spanId === exchangeContext?.spanId,
      sameFixtureTrace: span.spanContext().traceId === exchangeContext?.traceId,
      ok: span.status.code === SpanStatusCode.OK,
      actualName: span.attributes[GEN_AI.TOOL_NAME] ?? span.name,
      id: span.attributes[GEN_AI.TOOL_CALL_ID] ?? null,
      turnIndex: span.attributes[WEB_AI.TURN_INDEX] ?? null,
    })),
  };
}

globalThis.adi112 = {
  versions: __SOURCE_VERSIONS__,
  names,
  initialize,
  register,
  consume,
  collect,
  cdpInput: (slot, bodyMs) => ({ slot, bodyMs, marker: inputCanary }),
  direct: async (slot, bodyMs) => (await execute({ slot, bodyMs, marker: inputCanary }, toolName)).marker === outputCanary,
  hasExpectedResponse: result => result?.marker === outputCanary,
};
