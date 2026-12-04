import { useEffect } from 'react';
import { webMcpSupport } from '../webMcp';
import { buildTools } from '../webMcpTools';

/**
 * Exposes NoteCal's tools (see webMcpTools.ts) to in-browser AI agents via WebMCP. Does
 * nothing when the browser lacks `document.modelContext` or when `enabled` is false
 * (the user hasn't opted in, or the ?v= shared view, whose notes aren't the user's).
 * Tools read the notes from the Jotai store at call time, so they never need re-registering.
 */
export function useWebMcp(enabled: boolean) {
  useEffect(() => {
    const modelContext = document.modelContext;
    if (!enabled || webMcpSupport !== 'native' || !modelContext) return;

    const controller = new AbortController();
    const warn = (name: string, error: unknown) => {
      if (!controller.signal.aborted) console.warn(`WebMCP: failed to register "${name}"`, error);
    };
    for (const tool of buildTools()) {
      // The API is a moving draft: registerTool may throw synchronously or not return a promise.
      // Either must not escape the effect, or turning WebMCP on would crash the app on every load.
      try {
        Promise.resolve(modelContext.registerTool(tool, { signal: controller.signal })).catch((error: unknown) => warn(tool.name, error));
      } catch (error) {
        warn(tool.name, error);
      }
    }
    return () => controller.abort();
  }, [enabled]);
}
