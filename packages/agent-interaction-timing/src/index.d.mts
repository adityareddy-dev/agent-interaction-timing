import type { ToolCallEntry } from './tool-call.mjs';

export const ACTOR_TYPES: {
  readonly HUMAN: 'human';
  readonly AGENT: 'agent';
  readonly AUTOMATION: 'automation';
  readonly UNKNOWN: 'unknown';
};
export const ACTOR_DETAILS: {
  readonly WEBMCP_IMPERATIVE: 'webmcp.imperative';
  readonly WEBMCP_DECLARATIVE: 'webmcp.declarative';
  readonly CDP_AUTOMATION: 'cdp.automation';
  readonly CONTROLLED_HUMAN: 'controlled.human';
  readonly UNATTRIBUTED: 'unattributed';
};
export type Actor = typeof ACTOR_TYPES[keyof typeof ACTOR_TYPES];

interface BuiltAttributes {
  'browser.interaction.actor': Actor;
  'browser.interaction.actor.detail': string;
  'browser.interaction.actor.provenance': string;
  'browser.web_vital.name': string;
  'browser.web_vital.value': number;
  'browser.web_vital.interaction_id'?: number;
  'browser.web_vital.attribution.interaction_target'?: string;
  'browser.agent.loaf.blocking_duration'?: number;
  'browser.agent.tool.name'?: string;
  'browser.agent.script.invoker'?: string;
  'browser.agent.script.source_url'?: string;
}

interface ExtraAttributes extends Record<string, unknown> {
  'browser.agent.tool.status'?: ToolCallEntry['status'];
  'browser.agent.tool.caller'?: ToolCallEntry['caller'];
}

export interface TimingRecord {
  name: string;
  timestamp: number;
  attributes: BuiltAttributes & ExtraAttributes;
}

export interface EventTimingEntry {
  name: string;
  interactionId: number;
  startTime: number;
  duration: number;
  target?: Node | { tagName?: string; id?: string } | null;
  nativeActorSignal?: Actor;
}

export interface InpMetric {
  value: number;
  rating?: string;
  entries?: readonly EventTimingEntry[];
  attribution?: {
    interactionTarget?: string;
    inputDelay?: number;
    processingDuration?: number;
    presentationDelay?: number;
  };
}

export interface FrameScript {
  invoker?: string;
  invokerType?: string;
  startTime?: number;
  duration?: number;
  sourceURL?: string;
  sourceFunctionName?: string;
}

interface Interval { startTime: number; endTime: number | null }
interface Turn extends Interval { turnId: string }
interface AutomationTurn extends Turn { agentLabel: string }
interface ToolWindow extends Interval { toolName: string; mode: 'imperative' | 'declarative' }

export interface AttributionCoverage {
  total: number;
  attributed: number;
  unknown: number;
  coveragePct: number;
  byActor: Record<Actor, number>;
}

export interface TimingSummary {
  totalRecords: number;
  humanInpCount: number;
  humanMaxInpMs: number;
  agentInpCount: number;
  agentMaxInpMs: number;
  unknownInpCount: number;
  unknownMaxInpMs: number;
  automationInpCount: number;
  automationMaxInpMs: number;
  webMcpLoafCount: number;
  webMcpMaxLoafMs: number;
  agentWebMcpLoafCount: number;
  agentWebMcpMaxLoafMs: number;
  attributionCoverage: AttributionCoverage;
}

export function classifyLoafScript(script: FrameScript | null, activeToolWindow?: Partial<ToolWindow> | null): {
  actorType: 'unknown';
  actorDetail: 'webmcp.imperative' | 'webmcp.declarative' | 'unattributed';
  reason: string;
  toolName?: string | null;
  invoker?: string;
  invokerType?: string;
};
export function overlapsWindow<T extends Interval>(
  startTime: number, duration: number, windows: readonly T[], toleranceMs?: number
): T | null;
export function buildOtelRecord(options: {
  eventName: string;
  metricName: string;
  valueMs: number;
  actorType?: Actor;
  actorDetail?: string;
  blockingDurationMs?: number | null;
  interactionId?: number;
  targetSelector?: string | null;
  toolName?: string | null;
  invoker?: string | null;
  sourceURL?: string | null;
  provenanceMode?: string;
  extraAttributes?: ExtraAttributes & { [K in keyof BuiltAttributes]?: never };
}): TimingRecord;

export class AgentInteractionTiming {
  constructor(options?: { onRecord?: (record: TimingRecord) => void; durationThreshold?: number });
  onRecord: (record: TimingRecord) => void;
  durationThreshold: number;
  records: TimingRecord[];
  toolWindows: ToolWindow[];
  automationWindows: AutomationTurn[];
  humanWindows: Turn[];
  started: boolean;
  emit(record: TimingRecord): TimingRecord;
  start(options?: {
    onINP?: (report: (metric: InpMetric) => void, options: { reportAllChanges: true }) => void;
  }): this;
  stop(): void;
  beginAutomationTurn(turnId?: string, agentLabel?: string): AutomationTurn;
  endAutomationTurn(turnId: string): AutomationTurn | undefined;
  beginHumanTurn(turnId?: string): Turn;
  endHumanTurn(turnId: string): Turn | undefined;
  recordToolActivation(toolName: string, mode?: ToolWindow['mode'], startTime?: number | null): ToolWindow;
  processEventTimingEntry(entry: EventTimingEntry): TimingRecord | null;
  processInPMetric(metric: InpMetric): TimingRecord;
  processLoafEntry(entry: {
    startTime: number;
    duration: number;
    blockingDuration?: number;
    scripts?: readonly FrameScript[];
  }): TimingRecord | null;
  processToolCallEntry(entry: ToolCallEntry): TimingRecord | null;
  getAttributionCoverage(): AttributionCoverage;
  getSummary(): TimingSummary;
}
export { AgentInteractionTiming as AgentVitalsInstrumentation };
