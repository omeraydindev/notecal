import type { LanguageModel } from 'ai';
import { modelFor, type AiSettings, type ProviderId } from './settings';

// Each provider package is its own chunk, downloaded only when that provider is used.

const ANTHROPIC_BROWSER_HEADERS = { 'anthropic-dangerous-direct-browser-access': 'true' };

const trimSlash = (url: string) => url.trim().replace(/\/+$/, '');

export async function createModel(s: AiSettings): Promise<LanguageModel> {
  const provider = s.provider;
  if (!provider) throw new Error('No provider chosen.');
  const model = modelFor(s, provider).trim();
  const key = s.keys[provider]?.trim() ?? '';
  switch (provider) {
    case 'openrouter': {
      const { createOpenRouter } = await import('@openrouter/ai-sdk-provider');
      return createOpenRouter({ apiKey: key, appName: 'NoteCal', appUrl: location.origin }).chat(model);
    }
    case 'anthropic': {
      const { createAnthropic } = await import('@ai-sdk/anthropic');
      return createAnthropic({ apiKey: key, headers: ANTHROPIC_BROWSER_HEADERS })(model);
    }
    case 'openai': {
      const { createOpenAI } = await import('@ai-sdk/openai');
      return createOpenAI({ apiKey: key })(model);
    }
    case 'compatible': {
      const { createOpenAICompatible } = await import('@ai-sdk/openai-compatible');
      return createOpenAICompatible({ name: 'compatible', baseURL: trimSlash(s.baseUrl), apiKey: key || undefined })(model);
    }
  }
}

export interface ModelInfo {
  id: string;
  /** Display name, when the source has one ("Claude Sonnet 5.5"). */
  name?: string;
}

/**
 * models.dev's catalog (https://models.dev/api.json, CORS-open), for Anthropic and OpenAI: their
 * own /models endpoints need the key and OpenAI's mixes in embedding, image and speech models,
 * while models.dev says which models take tool calls (the assistant needs them). There is no
 * per-provider endpoint, so it's the whole catalog (~800 KB compressed): fetched once per page
 * load, only when one of these providers is picked, keeping just their entries.
 */
type ModelsDevModel = { id?: unknown; name?: unknown; tool_call?: unknown; status?: unknown; release_date?: unknown };
let modelsDev: Promise<Record<string, ModelInfo[]>> | null = null;

function modelsDevCatalog(): Promise<Record<string, ModelInfo[]>> {
  modelsDev ??= fetch('https://models.dev/api.json')
    .then((res) => {
      if (!res.ok) throw Object.assign(new Error(`HTTP ${res.status}`), { status: res.status });
      return res.json() as Promise<Record<string, { models?: Record<string, ModelsDevModel> }>>;
    })
    .then((catalog) => {
      const out: Record<string, ModelInfo[]> = {};
      for (const provider of ['anthropic', 'openai']) {
        out[provider] = Object.values(catalog[provider]?.models ?? {})
          .filter((m) => typeof m.id === 'string' && m.tool_call === true && m.status !== 'deprecated')
          .sort((a, b) => String(b.release_date ?? '').localeCompare(String(a.release_date ?? '')))
          .map((m) => ({ id: m.id as string, name: typeof m.name === 'string' ? m.name : undefined }));
      }
      return out;
    });
  // Forget a failure so the next attempt refetches.
  modelsDev.catch(() => {
    modelsDev = null;
  });
  return modelsDev;
}

/**
 * Models to offer in the pickers, newest first, limited to ones that can call tools where the
 * source says so. Throws when the list can't be fetched (offline, CORS, a server without
 * /models); the picker then offers what was typed.
 */
export async function listModels(provider: ProviderId, s: AiSettings, signal: AbortSignal): Promise<ModelInfo[]> {
  switch (provider) {
    case 'anthropic':
    case 'openai':
      return (await modelsDevCatalog())[provider];
    case 'openrouter': {
      const res = await fetch('https://openrouter.ai/api/v1/models', { signal });
      if (!res.ok) throw Object.assign(new Error(`HTTP ${res.status}`), { status: res.status });
      const body = (await res.json()) as {
        data?: Array<{ id?: unknown; name?: unknown; created?: unknown; supported_parameters?: unknown }>;
      };
      return (body.data ?? [])
        .filter(
          (m) =>
            typeof m.id === 'string' &&
            Array.isArray(m.supported_parameters) &&
            m.supported_parameters.includes('tools'),
        )
        .sort((a, b) => Number(b.created ?? 0) - Number(a.created ?? 0))
        .map((m) => ({ id: m.id as string, name: typeof m.name === 'string' ? m.name : undefined }));
    }
    case 'compatible': {
      if (!s.baseUrl.trim()) return [];
      const key = s.keys.compatible?.trim();
      const res = await fetch(`${trimSlash(s.baseUrl)}/models`, {
        headers: key ? { Authorization: `Bearer ${key}` } : {},
        signal,
      });
      if (!res.ok) throw Object.assign(new Error(`HTTP ${res.status}`), { status: res.status });
      const body = (await res.json()) as { data?: Array<{ id?: unknown }> };
      // Some servers allow browsers on /models but not on the chat endpoint (e.g. OpenCode Zen
      // answers the CORS preflight with 404), so "N models found" would promise a chat that
      // can't work. An empty request costs nothing (it's rejected as invalid) and shows whether
      // the browser may talk to it at all.
      await fetch(`${trimSlash(s.baseUrl)}/chat/completions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...(key ? { Authorization: `Bearer ${key}` } : {}) },
        body: '{}',
        signal,
      }).catch((e: unknown) => {
        if (e instanceof TypeError) throw Object.assign(new Error('Chat endpoint blocked'), { chatBlocked: true });
        throw e;
      });
      return (body.data ?? [])
        .map((m) => m.id)
        .filter((id): id is string => typeof id === 'string')
        .sort()
        .map((id) => ({ id }));
    }
  }
}
