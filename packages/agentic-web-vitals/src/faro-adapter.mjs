/**
 * Grafana Faro Adapter for Agent-Originated Vitals & IntentLock
 *
 * Routes separated human vs. agent INP measurements and IntentLock T-25
 * security events directly into Grafana Faro (`@grafana/faro-web-sdk`).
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

    const actor = attrs['browser.web_vital.actor.type'] || ACTOR_TYPES.HUMAN;
    let metricKey = 'human_inp_ms';
    if (actor === ACTOR_TYPES.AGENT_AUTOMATION) metricKey = 'agent_automation_inp_ms';
    else if (actor === ACTOR_TYPES.AGENT_WEBMCP_IMPERATIVE || actor === ACTOR_TYPES.AGENT_WEBMCP_DECLARATIVE) {
      metricKey = 'agent_webmcp_loaf_ms';
    }

    faroApi.pushMeasurement({
      type: 'agent_vitals',
      values: { [metricKey]: val },
    }, { skipDedupe: true });
  };

  instrumentation.onRecord = handler;
  return () => { instrumentation.onRecord = prevOnRecord; };
}
