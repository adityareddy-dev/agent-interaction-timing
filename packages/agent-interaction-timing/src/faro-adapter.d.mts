import type { AgentInteractionTiming } from './index.mjs';

export function attachFaroAdapter(instrumentation: AgentInteractionTiming, faroApi: {
  pushMeasurement(measurement: {
    type: 'agent_interaction_timing';
    values: Record<string, number>;
  }, options: { skipDedupe: true }): void;
  pushEvent(name: string, attributes: Record<string, string>, domain: string, options: { skipDedupe: true }): void;
}): () => void;
