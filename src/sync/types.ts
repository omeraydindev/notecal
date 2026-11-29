export type SyncPhase = 'off' | 'standby' | 'connecting' | 'synced' | 'offline' | 'error';

export interface SyncStatus {
  phase: SyncPhase;
  /** Normalized sync code (no dashes) while sync is enabled on this device. */
  code: string | null;
  error: string | null;
}

export const SYNC_STORAGE_KEY = 'notecal-sync';

export const OFF_STATUS: SyncStatus = { phase: 'off', code: null, error: null };

/** Production builds only offer sync when a relay URL is configured; dev uses the Vite proxy. */
export const SYNC_AVAILABLE = import.meta.env.DEV || Boolean(import.meta.env.VITE_SYNC_URL);
