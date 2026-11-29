import { useCallback, useEffect, useSyncExternalStore } from 'react';
import { OFF_STATUS, SYNC_STORAGE_KEY, type SyncStatus } from '../sync/types';
import type { CloudSync } from '../sync/cloudSync';

// The engine (and Yjs) is only downloaded once sync is used or already enabled.
let status: SyncStatus = OFF_STATUS;
const listeners = new Set<() => void>();
let enginePromise: Promise<CloudSync> | null = null;

const loadEngine = () => {
  enginePromise ??= import('../sync/cloudSync').then(({ cloudSync }) => {
    cloudSync.subscribe((next) => {
      status = next;
      listeners.forEach((listener) => listener());
    });
    return cloudSync;
  });
  return enginePromise;
};

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};

const getSnapshot = () => status;

const isSyncEnabledLocally = () => {
  try {
    return localStorage.getItem(SYNC_STORAGE_KEY) !== null;
  } catch {
    return false;
  }
};

export function useCloudSync() {
  const syncStatus = useSyncExternalStore(subscribe, getSnapshot);

  useEffect(() => {
    // resume() is idempotent, so StrictMode's double effect is harmless.
    if (isSyncEnabledLocally()) void loadEngine().then((engine) => engine.resume());
  }, []);

  const create = useCallback(() => loadEngine().then((engine) => engine.create()), []);
  const join = useCallback((code: string) => loadEngine().then((engine) => engine.join(code)), []);
  const stop = useCallback(() => loadEngine().then((engine) => engine.stop()), []);

  return { status: syncStatus, create, join, stop };
}
