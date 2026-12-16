import { atomWithStorage, createJSONStorage, unstable_withStorageValidator as withStorageValidator } from 'jotai/utils';

export type ProviderId = 'openrouter' | 'anthropic' | 'openai' | 'compatible';

export const PROVIDERS: ReadonlyArray<{ id: ProviderId; label: string }> = [
  { id: 'openrouter', label: 'OpenRouter' },
  { id: 'anthropic', label: 'Anthropic' },
  { id: 'openai', label: 'OpenAI' },
  { id: 'compatible', label: 'OpenAI-compatible' },
];


export interface AiSettings {
  provider: ProviderId | null;
  /** API keys per provider. Never synced, exported or shared: they live only under AI_STORAGE_KEY. */
  keys: Partial<Record<ProviderId, string>>;
  models: Partial<Record<ProviderId, string>>;
  /** Base URL for the OpenAI-compatible provider, e.g. http://localhost:11434/v1 */
  baseUrl: string;
  /** Model names added by hand for the OpenAI-compatible provider (servers without /models). */
  customModels?: string[];
  /** The base URL the OpenAI-compatible model was chosen for: another server may not have it. */
  compatibleModelUrl?: string;
}

export const AI_STORAGE_KEY = 'notecal-ai';

const EMPTY: AiSettings = { provider: null, keys: {}, models: {}, baseUrl: '' };

const isRecordOfStrings = (v: unknown) =>
  typeof v === 'object' && v !== null && Object.values(v).every((x) => typeof x === 'string');

const isAiSettings = (v: unknown): v is AiSettings => {
  if (typeof v !== 'object' || v === null) return false;
  const s = v as Record<string, unknown>;
  return (
    (s.provider === null || PROVIDERS.some((p) => p.id === s.provider)) &&
    isRecordOfStrings(s.keys) &&
    isRecordOfStrings(s.models) &&
    typeof s.baseUrl === 'string' &&
    (s.customModels === undefined ||
      (Array.isArray(s.customModels) && s.customModels.every((m) => typeof m === 'string'))) &&
    (s.compatibleModelUrl === undefined || typeof s.compatibleModelUrl === 'string')
  );
};

export const aiSettingsAtom = atomWithStorage<AiSettings>(
  AI_STORAGE_KEY,
  EMPTY,
  withStorageValidator(isAiSettings)(createJSONStorage(() => localStorage)),
  { getOnInit: true },
);

/**
 * The chosen model, or ''. There are deliberately no defaults: the user picks one (from models
 * that can call tools) before the first message. A blank stored value counts as none.
 */
export const modelFor = (s: AiSettings, provider: ProviderId) => {
  // Each provider keeps its own choice, so switching provider never carries a model across. An
  // OpenAI-compatible choice only holds for the server it was made on (keyed by URL rather than
  // cleared on change, since the URL saves per keystroke and a fixed typo shouldn't lose it).
  if (provider === 'compatible' && s.compatibleModelUrl !== undefined && s.compatibleModelUrl !== s.baseUrl.trim()) {
    return '';
  }
  return s.models[provider]?.trim() ?? '';
};

/** Settings with `model` chosen for `provider` (recording the server for OpenAI-compatible). */
export const withModel = (s: AiSettings, provider: ProviderId, model: string): AiSettings => ({
  ...s,
  provider,
  models: { ...s.models, [provider]: model },
  ...(provider === 'compatible' ? { compatibleModelUrl: s.baseUrl.trim() } : {}),
});

/** What the connection still needs (provider, key or base URL), or null. The model is separate:
 *  it's chosen in the chat, so setup can be left without one. */
export function missingConnection(s: AiSettings): string | null {
  if (!s.provider) return 'Choose a provider.';
  if (s.provider === 'compatible') {
    if (!s.baseUrl.trim()) return 'Enter the base URL.';
  } else if (!s.keys[s.provider]?.trim()) {
    return s.provider === 'openrouter' ? 'Connect OpenRouter.' : 'Enter an API key.';
  }
  return null;
}

/** Whether `s` has everything needed to send a message, or what's missing. */
export function missingSetting(s: AiSettings): string | null {
  const missing = missingConnection(s);
  if (missing || !s.provider) return missing;
  if (!modelFor(s, s.provider)) return 'Choose a model.';
  return null;
}
