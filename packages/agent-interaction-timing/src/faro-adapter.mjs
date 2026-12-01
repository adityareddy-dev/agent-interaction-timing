/**
 * Grafana Faro Adapter for agent-interaction-timing
 *
 * Routes interaction measurements by canonical actor (`human`, `agent`,
 * `automation`, `unknown`) into Grafana Faro (`@grafana/faro-web-sdk`).
 * Unattributed Event Timing entries stay `unknown_inp_ms` instead of being
 * assumed human.
 */

import { ACTOR_TYPES } from './index.mjs';

export function attachFaroAdapter(instrumentation, faroApi) {
  if (!faroApi || typeof faroApi.pushMeasurement !== 'function' || typeof faroApi.pushEvent !== 'function') {
    throw new Error('attachFaroAdapter requires a Grafana Faro API with pushMeasurement and pushEvent');
  }

  const prevOnRecord = instrumentation.onRecord;
  const handler = (record) => {
    if (typeof prevOnRecord === 'function') prevOnRecord(record);
    const attrs = record?.attributes || {};

    if (record.name === 'browser.agent.consent.decision' && attrs['browser.agent.consent.decision'] === 'blocked') {
      faroApi.pushEvent('intentlock.consent_violation', {
        tool: String(attrs['browser.agent.tool.name'] || 'unknown'),
        reason: String(attrs['browser.agent.consent.reason'] || 'blocked'),
        t25_spoof: String(Boolean(attrs['browser.agent.security.t25_annotation_spoof'])),
        t25_drift: String(Boolean(attrs['browser.agent.security.t25_schema_drift'])),
      }, 'security', { skipDedupe: true });
      return;
    }

    const val = attrs['browser.web_vital.value'];
    if (typeof val !== 'number' || !Number.isFinite(val) || val < 0) return;

    const actor = attrs['browser.interaction.actor'] || ACTOR_TYPES.UNKNOWN;
    let metricKey = 'unknown_inp_ms';
    if (actor === ACTOR_TYPES.HUMAN) metricKey = 'human_inp_ms';
    else if (actor === ACTOR_TYPES.AUTOMATION) metricKey = 'automation_inp_ms';
    else if (actor === ACTOR_TYPES.AGENT) metricKey = 'agent_webmcp_loaf_ms';

    faroApi.pushMeasurement({
      type: 'agent_interaction_timing',
      values: { [metricKey]: val },
    }, { skipDedupe: true });
  };

  instrumentation.onRecord = handler;
  return () => { instrumentation.onRecord = prevOnRecord; };
}
