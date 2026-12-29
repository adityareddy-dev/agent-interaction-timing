/** One entry from the draft. Only native implementations can report invalid input or identify callers. */
export interface ToolCallEntry {
  readonly name: string;
  readonly entryType: 'tool-call';
  readonly startTime: number;
  readonly duration: number;
  readonly status: 'success' | 'error' | 'invalid-input' | 'cancelled';
  readonly caller: 'browser-agent' | 'extension' | 'page' | 'unknown';
  readonly callerOrigin: string | null;
}

export type ToolCallInstallation =
  | { native: true }
  | { native: false; installed: boolean; uninstall(): void };

export function installToolCallTiming(win?: Window | typeof globalThis): ToolCallInstallation;
