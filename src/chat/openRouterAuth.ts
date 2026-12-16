// OpenRouter OAuth with PKCE (https://openrouter.ai/docs/use-cases/oauth-pkce): no client secret,
// so the whole flow runs in the browser and the key goes straight into this browser's storage.

/** Progress of the return from OpenRouter's sign-in, shown in chat setup. */
export type OpenRouterAuthStatus =
  | { state: 'connecting' }
  | { state: 'connected' }
  | { state: 'failed'; message: string };

const VERIFIER_KEY = 'notecal-openrouter-verifier';
const CALLBACK_PARAM = 'openrouter';

const base64url = (bytes: Uint8Array) =>
  btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

/** Redirects to OpenRouter's consent page; it comes back to this page with ?code=… */
export async function startOpenRouterAuth() {
  if (!crypto.subtle) throw new Error('Connecting OpenRouter needs a secure (https) page.');
  const verifier = base64url(crypto.getRandomValues(new Uint8Array(32)));
  const challenge = base64url(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier))));
  sessionStorage.setItem(VERIFIER_KEY, verifier);
  // A plain URL: OpenRouter appends ?code=… itself. The marker parameter only helps recognise a
  // return without a code (sign-in cancelled) and is optional for takeOpenRouterCallback.
  const callback = new URL(location.pathname, location.origin);
  const auth = new URL('https://openrouter.ai/auth');
  auth.searchParams.set('callback_url', callback.toString());
  auth.searchParams.set('code_challenge', challenge);
  auth.searchParams.set('code_challenge_method', 'S256');
  location.assign(auth.toString());
}

/**
 * If this page load is OpenRouter's redirect back, strips its parameters from the URL and returns
 * the code ('' when the user came back without one). Returns null on any other load.
 *
 * What marks the return is the verifier saved before leaving, not our own query parameter:
 * OpenRouter appends `?code=` to the callback URL, so a callback that already has a query can
 * come back as `?openrouter=callback?code=…`, or without our parameter at all.
 */
export function takeOpenRouterCallback(): string | null {
  let verifier: string | null = null;
  try {
    verifier = sessionStorage.getItem(VERIFIER_KEY);
  } catch {
    return null;
  }
  const search = location.search;
  const code = /[?&]code=([^&#?]*)/.exec(search)?.[1];
  const marked = new RegExp(`[?&]${CALLBACK_PARAM}=`).test(search);
  if (!verifier || (code === undefined && !marked)) return null;
  const url = new URL(location.href);
  url.search = search
    .replace(/^\?/, '')
    .split(/[&?]/)
    .filter((p) => p && !p.startsWith('code=') && !p.startsWith(`${CALLBACK_PARAM}=`))
    .join('&');
  history.replaceState(history.state, '', url.toString());
  return code === undefined ? '' : decodeURIComponent(code);
}

/** Trades the callback's code for an API key. */
export async function exchangeOpenRouterCode(code: string): Promise<string> {
  const verifier = sessionStorage.getItem(VERIFIER_KEY);
  sessionStorage.removeItem(VERIFIER_KEY);
  if (!code) throw new Error('OpenRouter sign-in was cancelled.');
  if (!verifier) throw new Error('The OpenRouter sign-in expired. Try Connect again.');
  const res = await fetch('https://openrouter.ai/api/v1/auth/keys', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ code, code_verifier: verifier, code_challenge_method: 'S256' }),
  });
  if (!res.ok) {
    throw new Error(
      res.status === 403
        ? 'OpenRouter rejected the sign-in (expired or already used). Try Connect again.'
        : `OpenRouter sign-in failed (HTTP ${res.status}). Try Connect again.`,
    );
  }
  const { key } = (await res.json()) as { key?: unknown };
  if (typeof key !== 'string' || !key) throw new Error('OpenRouter returned no key. Try Connect again.');
  return key;
}
