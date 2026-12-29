import { AgentInteractionTiming } from 'agent-interaction-timing';
import { onINP } from 'web-vitals';
import { onINP as withAttribution } from 'web-vitals/attribution';

new AgentInteractionTiming().start({ onINP }).stop();
new AgentInteractionTiming().start({ onINP: withAttribution }).stop();

// web-vitals provides the long animation frame interface for older DOM libraries.
declare const frame: PerformanceLongAnimationFrameTiming;
new AgentInteractionTiming().processLoafEntry(frame);
