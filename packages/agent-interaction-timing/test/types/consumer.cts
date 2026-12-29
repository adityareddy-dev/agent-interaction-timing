import timing = require('agent-interaction-timing');
import faro = require('agent-interaction-timing/faro');
import calls = require('agent-interaction-timing/tool-call');

const instance: timing.AgentInteractionTiming = new timing.AgentVitalsInstrumentation();
const count: number = instance.getSummary().attributionCoverage.byActor.unknown;
const detach = faro.attachFaroAdapter(instance, { pushMeasurement() {}, pushEvent() {} });
detach();
const installation = calls.installToolCallTiming();
if (!installation.native) installation.uninstall();
