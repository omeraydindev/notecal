// WebMCP (https://github.com/webmachinelearning/webmcp) types and feature detection.
// Chrome 150+ exposes `document.modelContext`. Chrome 149 only had an older API shape
// on `navigator.modelContext`, which we don't target; it reports as 'outdated'.

// Subset of the draft spec's IDL (https://webmachinelearning.github.io/webmcp/) that we use.
export interface ModelContextToolAnnotations {
  readOnlyHint?: boolean;
  untrustedContentHint?: boolean;
  consequentialHint?: boolean;
}

export interface ModelContextTool {
  name: string;
  title?: string;
  description: string;
  inputSchema?: object;
  execute: (input: Record<string, unknown>, options: { signal: AbortSignal }) => Promise<unknown>;
  annotations?: ModelContextToolAnnotations;
}

export interface ModelContext extends EventTarget {
  registerTool(tool: ModelContextTool, options?: { signal?: AbortSignal; exposedTo?: string[] }): Promise<void>;
}

declare global {
  interface Document {
    readonly modelContext?: ModelContext;
  }
}

export type WebMcpSupport = 'native' | 'outdated' | 'none';

function detectWebMcp(): WebMcpSupport {
  if (typeof document !== 'undefined' && document.modelContext != null) return 'native';
  if (typeof navigator !== 'undefined' && 'modelContext' in navigator && navigator.modelContext != null) return 'outdated';
  return 'none';
}

// Availability can't change while the page is open, so detect once.
export const webMcpSupport: WebMcpSupport = detectWebMcp();
