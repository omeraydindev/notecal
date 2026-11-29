/**
 * Sync links, encoded in the QRs of the sync dialog:
 *   #sync=CODE       — a synced device's QR: scanning it pre-fills the join form.
 *   #sync-pair=CODE  — a new device's pairing QR: scanning it from a synced device
 *                      offers to send that device the sync code (useSyncPairing).
 * Codes ride in the URL fragment, which browsers never send to the server: the
 * sync code is the encryption key, and it must never leave the user's devices.
 * That's also why these aren't nuqs query params like the share link's ?v=.
 */

export interface SyncLink {
  kind: 'join' | 'pair';
  code: string;
}

const PARAM: Record<SyncLink['kind'], string> = { join: 'sync', pair: 'sync-pair' };

export const buildSyncLink = ({ kind, code }: SyncLink) =>
  `${window.location.origin}${window.location.pathname}#${PARAM[kind]}=${code}`;

const parseHash = (hash: string): SyncLink | null => {
  const params = new URLSearchParams(hash.replace(/^#/, ''));
  for (const kind of ['join', 'pair'] as const) {
    const code = params.get(PARAM[kind]);
    if (code) return { kind, code };
  }
  return null;
};

/** The code inside a pasted join link, or null if `text` isn't one. */
export const codeFromSyncLink = (text: string) => {
  try {
    const link = parseHash(new URL(text.trim()).hash);
    return link?.kind === 'join' ? link.code : null;
  } catch {
    return null; // Not a URL
  }
};

/**
 * Reads a sync link from the address bar and strips it right away, so the code
 * doesn't linger in the visible URL. The code is raw: callers validate it.
 */
export const takeSyncLinkFromLocation = () => {
  const link = parseHash(window.location.hash);
  if (link) history.replaceState(history.state, '', `${window.location.pathname}${window.location.search}`);
  return link;
};
