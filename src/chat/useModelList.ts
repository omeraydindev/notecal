import { useEffect, useState } from 'react';
import { listModels, type ModelInfo } from './providers';
import type { AiSettings, ProviderId } from './settings';

/** One fetch per provider/key/base URL per page load, shared by setup and the composer's picker. */
const cache = new Map<string, Promise<ModelInfo[]>>();

export interface ModelList {
  models: ModelInfo[];
  status: 'loading' | 'ready' | 'failed';
  /** Why the list couldn't be fetched, for display ("Couldn't reach the server", "Key rejected (HTTP 401)"). */
  error?: string;
  /** Fetches the list again, bypassing the cache (new models, a server that was started, …). */
  refresh: () => void;
}

function describeListError(e: unknown): string {
  if ((e as { chatBlocked?: unknown } | null)?.chatBlocked) {
    return 'Lists models, but blocks chat requests from browsers (CORS)';
  }
  const status = (e as { status?: unknown } | null)?.status;
  if (status === 401 || status === 403) return `Key rejected (HTTP ${status})`;
  if (typeof status === 'number') return `Server answered HTTP ${status}`;
  if (e instanceof DOMException && e.name === 'TimeoutError') return 'The server didn’t answer';
  // fetch rejects with a bare TypeError for network and CORS failures alike.
  return 'Couldn’t reach the server';
}

/**
 * The provider's models, or [] while loading or when the list can't be fetched (offline, CORS, a
 * server without /models): callers then fall back to free text. Only the OpenAI-compatible list
 * depends on the settings (base URL and key); the others are the same for everyone.
 */
export function useModelList(provider: ProviderId | null, settings: AiSettings): ModelList {
  const listKey = !provider
    ? ''
    : provider === 'compatible'
      ? `compatible|${settings.baseUrl.trim()}|${settings.keys.compatible?.trim() ?? ''}`
      : provider;
  const [attempt, setAttempt] = useState(0);
  const [loaded, setLoaded] = useState<{ for: string; attempt: number; models: ModelInfo[]; error?: string } | null>(
    null,
  );

  useEffect(() => {
    if (!provider) return;
    let cancelled = false;
    const load = () => {
      let request = cache.get(listKey);
      if (!request) {
        request = listModels(provider, settings, AbortSignal.timeout(15_000));
        cache.set(listKey, request);
        // Forget failures so a later attempt (fixed key, server started) fetches again.
        request.catch(() => cache.delete(listKey));
      }
      request.then(
        (models) => {
          if (!cancelled) setLoaded({ for: listKey, attempt, models });
        },
        (e: unknown) => {
          if (!cancelled) setLoaded({ for: listKey, attempt, models: [], error: describeListError(e) });
        },
      );
    };
    // No debounce: nothing here changes per keystroke (setup checks an OpenAI-compatible server
    // only once its fields are done being edited), and an unchanged key reuses the cached list.
    load();
    return () => {
      cancelled = true;
    };
    // settings is read through listKey's parts.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [listKey, attempt]);

  const refresh = () => {
    cache.delete(listKey);
    setAttempt((n) => n + 1);
  };
  if (loaded?.for !== listKey || loaded.attempt !== attempt) return { models: [], status: 'loading', refresh };
  if (loaded.error !== undefined) return { models: [], status: 'failed', error: loaded.error, refresh };
  return { models: loaded.models, status: 'ready', refresh };
}
