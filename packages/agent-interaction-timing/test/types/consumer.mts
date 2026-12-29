import { AgentInteractionTiming, buildOtelRecord, type Actor, type TimingRecord } from 'agent-interaction-timing';
import { attachFaroAdapter } from 'agent-interaction-timing/faro';
import { installToolCallTiming, type ToolCallEntry } from 'agent-interaction-timing/tool-call';

const timing = new AgentInteractionTiming({
  onRecord(record) {
    const actor: Actor = record.attributes['browser.interaction.actor'];
    console.log(actor, record.attributes['browser.web_vital.value'].toFixed(2));
  },
});
const detach = attachFaroAdapter(timing, {
  pushMeasurement({ values }) { console.log(values); },
  pushEvent() {},
});
const installed = installToolCallTiming(window);
if (!installed.native) installed.uninstall();
declare const event: PerformanceEventTiming;
declare const entry: ToolCallEntry;
timing.processEventTimingEntry(event);
timing.processLoafEntry({ startTime: 1, duration: 80, scripts: [{ invoker: "ToolExecuteCallback" }] });
const record: TimingRecord | null = timing.processToolCallEntry(entry);
if (record) timing.emit(record);
detach();
// @ts-expect-error A callback result is not a timing status.
timing.processToolCallEntry({ ...entry, status: 'sold' });
// @ts-expect-error An unrecognized signal cannot identify a caller.
timing.processEventTimingEntry({ ...event, nativeActorSignal: 'bot' });

const metric = { eventName: 'app', metricName: 'duration', valueMs: 10 };
const { attributes } = buildOtelRecord({
  ...metric,
  extraAttributes: {
    'app.cart.items': 2,
    'browser.agent.tool.status': 'success',
    'browser.agent.tool.caller': 'page',
  },
});
attributes['browser.web_vital.value'].toFixed(1);
const actor: Actor = attributes['browser.interaction.actor'];
const status: ToolCallEntry['status'] | undefined = attributes['browser.agent.tool.status'];
// @ts-expect-error Only valueMs supplies the measured value.
buildOtelRecord({ ...metric, extraAttributes: { 'browser.web_vital.value': 0 } });
// @ts-expect-error A string cannot replace the numeric value.
buildOtelRecord({ ...metric, extraAttributes: { 'browser.web_vital.value': 'unknown' } });
// @ts-expect-error An undefined extra cannot remove a required attribute.
buildOtelRecord({ ...metric, extraAttributes: { 'browser.web_vital.value': undefined } });
// @ts-expect-error An extra cannot replace the actor.
buildOtelRecord({ ...metric, extraAttributes: { 'browser.interaction.actor': 'bot' } });
// @ts-expect-error Only tool-call statuses are valid.
buildOtelRecord({ ...metric, extraAttributes: { 'browser.agent.tool.status': 'sold' } });
// @ts-expect-error Only tool-call callers are valid.
buildOtelRecord({ ...metric, extraAttributes: { 'browser.agent.tool.caller': 'bot' } });
