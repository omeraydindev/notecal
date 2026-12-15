import * as Y from 'yjs';
import { getDefaultStore } from 'jotai';
import { tabsAtom } from '../store';
import { createTab } from '../tabUtils';
import { resetNoteHistory } from '../noteHistory';
import { clearToast } from '../toast';
import type { NoteTab } from '../types';
import { OFF_STATUS, SYNC_STORAGE_KEY, type SyncStatus } from './types';
import { readTabs, writeTabs } from './yTabs';
import {
  SYNC_CODE_LENGTH,
  base64ToBytes,
  bytesToBase64,
  decryptBytes,
  deriveSyncKeys,
  encryptBytes,
  generateSyncCode,
  hasSecureCrypto,
  normalizeSyncCode,
  type SyncKeys,
} from './syncCrypto';

/**
 * Cloud sync engine (prototype).
 *
 * `tabsAtom` stays the app's source of truth. A Y.Doc mirrors it: local atom
 * changes are diffed into the doc, and remote doc changes are written back to
 * the atom synchronously, so `atom == readTabs(doc)` holds between events.
 *
 * `shadow` is a second Y.Doc holding what the relay is known to have (replayed
 * rows + acked uploads). Live edits are uploaded as their own small Yjs
 * updates; after every (re)connect, `doc − shadow` is sent once to cover
 * offline edits and uploads whose ack was lost.
 *
 * Invariants that prevent duplicated text:
 * - Only one tab per device runs a session (Web Locks). Other tabs see changes
 *   through tabsAtom's localStorage sync, and the leader uploads them.
 * - The doc is persisted before ops leave the device and right after remote ops
 *   arrive, so a reload never re-creates already-synced text under new ids.
 *   Local-only edits need no eager persist: resume re-diffs tabsAtom into the doc.
 */

const REMOTE = Symbol('remote');
const LOCAL = Symbol('local');

const LOCK_NAME = 'notecal-sync';
// Batches keystrokes into ≤ 1 upload/s; free-plan row writes are the scarcest quota.
const FLUSH_INTERVAL_MS = 1000;
const PING_INTERVAL_MS = 20_000;
const LIVENESS_TIMEOUT_MS = 45_000;
const ACK_TIMEOUT_MS = 15_000;
const PROBE_TIMEOUT_MS = 5_000;
const RETRY_AFTER_ERROR_MS = 5_000;
const MAX_BACKOFF_MS = 30_000;
const COMPACT_AFTER_ROWS = 200;
// Relay caps frames at 7 MiB chars (DO rows max 8 MB); base64 adds a third.
const MAX_PAYLOAD_BYTES = 5 * 1024 * 1024;

interface PersistedSync {
  v: 2;
  code: string;
  epoch: string | null;
  since: number;
  doc: string;
  shadow: string;
}

type Mode = 'create' | 'join' | 'resume';

type ServerMessage =
  | { type: 'update'; seq: number; data: string }
  | { type: 'ready'; head: number; rows: number; epoch: string }
  | { type: 'ack'; id: number; seq: number }
  | { type: 'error'; code: string; id?: number };

const RETRYABLE_ERRORS: Record<string, string> = {
  rate_limited: 'Too many changes at once. Retrying in a few seconds.',
  room_full: 'Cloud copy is full. Shrinking it and trying again.',
  unavailable: "Can't reach the sync server. Retrying.",
};

const syncUrl = (roomId: string) => {
  const configured = import.meta.env.VITE_SYNC_URL as string | undefined;
  const base = configured
    || `${location.protocol === 'https:' ? 'wss:' : 'ws:'}//${location.host}/sync`;
  return `${base.replace(/\/$/, '')}/${roomId}`;
};

const readPersisted = (): PersistedSync | null => {
  try {
    const parsed = JSON.parse(localStorage.getItem(SYNC_STORAGE_KEY) ?? 'null');
    if ((parsed?.v === 1 || parsed?.v === 2) && typeof parsed.code === 'string' && parsed.code.length === SYNC_CODE_LENGTH) {
      return { ...parsed, v: 2, epoch: parsed.epoch ?? null } as PersistedSync;
    }
  } catch {
    // Corrupt entry: treat as not enabled.
  }
  return null;
};

interface SessionCallbacks {
  report: (patch: Partial<SyncStatus>) => void;
  fail: (error: string) => void;
}

class Session {
  private doc = new Y.Doc();
  private shadow = new Y.Doc();
  private since = 0;
  private epoch: string | null = null;
  private ws: WebSocket | null = null;
  private ready = false;
  private bridged = false;
  private backlog: Uint8Array[] = [];
  private pending: Uint8Array[] = [];
  private inflight: { id: number; update: Uint8Array; timer: ReturnType<typeof setTimeout> } | null = null;
  private nextId = 1;
  private rowsEstimate = 0;
  private lastSeen = 0;
  private queue: Promise<void> = Promise.resolve();
  private applyingRemote = false;
  private disposed = false;
  private backoff = 1000;
  private flushTimer: ReturnType<typeof setTimeout> | null = null;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private pingTimer: ReturnType<typeof setInterval> | null = null;
  private unsubAtom: (() => void) | null = null;
  private readonly store = getDefaultStore();
  private readonly code: string;
  private readonly keys: SyncKeys;
  private mode: Mode;
  private readonly cb: SessionCallbacks;

  constructor(code: string, keys: SyncKeys, mode: Mode, cb: SessionCallbacks, persisted?: PersistedSync) {
    this.code = code;
    this.keys = keys;
    this.mode = mode;
    this.cb = cb;

    if (persisted) {
      try {
        Y.applyUpdate(this.doc, base64ToBytes(persisted.doc), REMOTE);
        Y.applyUpdate(this.shadow, base64ToBytes(persisted.shadow));
        this.since = persisted.since;
        this.epoch = persisted.epoch;
      } catch {
        // Unreadable local state: start clean; the relay replays everything.
        this.doc = new Y.Doc();
        this.shadow = new Y.Doc();
        this.since = 0;
        this.epoch = null;
      }
    }

    this.doc.on('update', this.onDocUpdate);
    // Joining must not push local tabs before we have seen the room's state.
    if (mode !== 'join') {
      this.bridge();
      if (!this.persist()) return;
    }

    window.addEventListener('online', this.probe);
    document.addEventListener('visibilitychange', this.onVisibility);
    this.connect();
  }

  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    this.unsubAtom?.();
    this.doc.off('update', this.onDocUpdate);
    window.removeEventListener('online', this.probe);
    document.removeEventListener('visibilitychange', this.onVisibility);
    for (const timer of [this.flushTimer, this.reconnectTimer]) {
      if (timer) clearTimeout(timer);
    }
    if (this.pingTimer) clearInterval(this.pingTimer);
    this.clearInflight();
    const ws = this.ws;
    this.ws = null;
    ws?.close(1000, 'Sync stopped');
    this.doc.destroy();
    this.shadow.destroy();
  }

  // ── Local ↔ doc bridge ────────────────────────────────────────────────────

  private bridge() {
    if (this.bridged) return;
    this.bridged = true;
    // Fold in anything that changed locally while sync wasn't running.
    writeTabs(this.doc, this.store.get(tabsAtom).tabs, LOCAL);
    this.unsubAtom = this.store.sub(tabsAtom, () => {
      if (this.applyingRemote) return;
      writeTabs(this.doc, this.store.get(tabsAtom).tabs, LOCAL);
    });
  }

  private onDocUpdate = (update: Uint8Array, origin: unknown) => {
    if (!this.bridged) return;
    if (origin === REMOTE) {
      // Must be synchronous: a deferred write would let a keystroke diff the
      // stale atom back into the doc and erase the remote edit.
      this.syncAtomFromDoc();
    } else if (this.ready) {
      // While offline nothing is queued: the catch-up diff on reconnect covers it.
      this.pending.push(update);
      this.scheduleFlush();
    }
  };

  private syncAtomFromDoc() {
    const current = this.store.get(tabsAtom);
    const synced = readTabs(this.doc);

    if (synced.length === 0) {
      // Every tab got closed (e.g. the last two, concurrently on two devices).
      // Start a fresh note like a new install; it syncs out like any local edit.
      const tab = createTab('', 'New Note');
      this.store.set(tabsAtom, { tabs: [tab], activeTabId: tab.id, updatedAt: Date.now() });
      return;
    }

    const byId = new Map(current.tabs.map((tab) => [tab.id, tab]));
    const tabs: NoteTab[] = synced.map((tab) => {
      const prev = byId.get(tab.id);
      return prev && prev.text === tab.text && prev.title === tab.title
        ? prev
        : { ...tab, lastModified: Date.now() };
    });
    if (tabs.length === current.tabs.length && tabs.every((tab, i) => tab === current.tabs[i])) return;

    this.applyingRemote = true;
    try {
      this.store.set(tabsAtom, {
        tabs,
        activeTabId: tabs.some((tab) => tab.id === current.activeTabId) ? current.activeTabId : tabs[0].id,
        updatedAt: Date.now(),
      });
    } finally {
      this.applyingRemote = false;
    }
  }

  // ── Connection ────────────────────────────────────────────────────────────

  private connect() {
    if (this.disposed || this.ws) return;
    this.cb.report({ phase: 'connecting' });
    const ws = new WebSocket(syncUrl(this.keys.roomId));
    this.ws = ws;
    this.ready = false;
    this.backlog = [];
    this.lastSeen = Date.now();

    ws.onopen = () => {
      ws.send(JSON.stringify({ type: 'hello', since: this.since, auth: this.keys.authToken }));
      this.pingTimer = setInterval(() => {
        if (Date.now() - this.lastSeen > LIVENESS_TIMEOUT_MS) this.drop(ws);
        else if (ws.readyState === WebSocket.OPEN) ws.send('ping');
      }, PING_INTERVAL_MS);
    };
    ws.onmessage = (event) => {
      this.lastSeen = Date.now();
      const raw = event.data;
      // Serialize handling: decryption is async but order matters.
      this.queue = this.queue.then(() => this.handle(ws, raw)).catch((err) => {
        console.error('[sync] failed to handle message', err);
      });
    };
    ws.onclose = () => this.handleClosed(ws);
  }

  /** Treat a socket as dead now; a silently dropped connection may never fire onclose. */
  private drop(ws: WebSocket) {
    this.handleClosed(ws);
    try {
      ws.close();
    } catch {
      // Already closed.
    }
  }

  private handleClosed(ws: WebSocket) {
    if (this.ws !== ws) return;
    this.ws = null;
    this.ready = false;
    this.clearInflight();
    if (this.pingTimer) clearInterval(this.pingTimer);
    this.pingTimer = null;
    if (this.disposed) return;
    this.cb.report({ phase: 'offline' });
    this.scheduleReconnect();
  }

  private scheduleReconnect() {
    if (this.reconnectTimer || this.disposed) return;
    const delay = this.backoff * (0.75 + Math.random() * 0.5);
    this.backoff = Math.min(this.backoff * 2, MAX_BACKOFF_MS);
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      this.connect();
    }, delay);
  }

  /** After network changes or waking up: reconnect now, or verify the socket still answers. */
  private probe = () => {
    if (this.disposed) return;
    const ws = this.ws;
    if (!ws) {
      if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
      this.backoff = 1000;
      this.connect();
      return;
    }
    if (ws.readyState !== WebSocket.OPEN) return;
    const sentAt = Date.now();
    ws.send('ping');
    setTimeout(() => {
      if (this.ws === ws && this.lastSeen < sentAt) this.drop(ws);
    }, PROBE_TIMEOUT_MS);
  };

  private onVisibility = () => {
    if (document.visibilityState === 'visible') this.probe();
  };

  private async handle(ws: WebSocket, raw: unknown) {
    if (ws !== this.ws || typeof raw !== 'string' || raw === 'pong') return;
    let msg: ServerMessage;
    try {
      msg = JSON.parse(raw);
    } catch {
      return;
    }

    switch (msg.type) {
      case 'update': {
        let update: Uint8Array;
        try {
          update = await decryptBytes(this.keys.key, msg.data);
        } catch {
          // Skipping it would advance `since` past it and a later compaction would
          // erase it for everyone; stopping keeps the room intact.
          this.cb.fail("Sync stopped because an update couldn't be decrypted. Your notes on this device are unchanged.");
          return;
        }
        if (ws !== this.ws) return;
        if (!this.ready) {
          this.backlog.push(update);
          return;
        }
        if (!this.applyRemote([update])) return;
        this.since = Math.max(this.since, msg.seq);
        this.rowsEstimate++;
        if (this.persist()) this.maybeCompact(ws);
        return;
      }
      case 'ready':
        this.onReady(ws, msg);
        return;
      case 'ack':
        if (this.inflight?.id === msg.id) {
          Y.applyUpdate(this.shadow, this.inflight.update);
          this.clearInflight();
          // Relay processes frames in order, so every row below `seq` has already reached us.
          this.since = Math.max(this.since, msg.seq);
          this.rowsEstimate++;
          this.cb.report({ error: null });
          this.maybeCompact(ws);
          void this.flush();
        }
        return;
      case 'error':
        this.onServerError(ws, msg.code);
        return;
    }
  }

  private onReady(ws: WebSocket, { head, rows, epoch }: { head: number; rows: number; epoch: string }) {
    if (this.epoch !== null && epoch !== this.epoch) {
      // The relay lost this room (expired or wiped): our cursor and shadow describe
      // a log that no longer exists. Replay the new one from scratch.
      this.epoch = epoch;
      this.since = 0;
      this.shadow.destroy();
      this.shadow = new Y.Doc();
      this.backlog = [];
      if (!this.persist()) return;
      ws.send(JSON.stringify({ type: 'hello', since: 0, auth: this.keys.authToken }));
      return;
    }
    this.epoch = epoch;

    if (!this.applyRemote(this.backlog)) return;
    this.backlog = [];
    this.since = head;
    this.ready = true;
    this.backoff = 1000;
    this.rowsEstimate = rows;

    if (this.mode === 'join') {
      if (readTabs(this.doc).length === 0) {
        this.cb.fail('No synced notebook found for this code.');
        return;
      }
      this.syncAtomFromDoc(); // Replaces local tabs, same as importing.
      resetNoteHistory();
      clearToast();
      this.mode = 'resume';
      this.bridge();
    }

    // Whatever the relay doesn't have yet (offline edits, an upload whose ack was
    // lost) goes up as one catch-up diff; it supersedes queued live updates.
    this.pending = Y.equalSnapshots(Y.snapshot(this.doc), Y.snapshot(this.shadow))
      ? []
      : [Y.encodeStateAsUpdate(this.doc, Y.encodeStateVector(this.shadow))];

    if (!this.persist()) return;
    this.cb.report({ phase: 'synced', error: null });
    this.maybeCompact(ws);
    void this.flush();
  }

  private onServerError(ws: WebSocket, code: string) {
    if (code === 'unauthorized') {
      this.cb.fail('The sync server rejected this code.');
      return;
    }
    const message = RETRYABLE_ERRORS[code];
    if (!message) {
      this.cb.report({ error: `Sync error: ${code}` });
      return;
    }
    // The rejected frame was not stored; put it back and retry later.
    if (this.inflight) {
      this.pending.unshift(this.inflight.update);
      this.clearInflight();
    }
    if (code === 'room_full') void this.compact(ws, this.since);
    this.cb.report({ error: message });
    setTimeout(() => void this.flush(), RETRY_AFTER_ERROR_MS);
  }

  private applyRemote(updates: Uint8Array[]): boolean {
    if (updates.length === 0) return true;
    const merged = updates.length === 1 ? updates[0] : Y.mergeUpdates(updates);
    try {
      Y.applyUpdate(this.shadow, merged);
      Y.applyUpdate(this.doc, merged, REMOTE);
      return true;
    } catch (err) {
      console.error('[sync] could not apply remote update', err);
      this.cb.fail('Sync stopped because an update was damaged. Your notes on this device are unchanged.');
      return false;
    }
  }

  // ── Uploads ───────────────────────────────────────────────────────────────

  private scheduleFlush() {
    this.flushTimer ??= setTimeout(() => {
      this.flushTimer = null;
      void this.flush();
    }, FLUSH_INTERVAL_MS);
  }

  private clearInflight() {
    if (this.inflight) clearTimeout(this.inflight.timer);
    this.inflight = null;
  }

  private async flush() {
    const ws = this.ws;
    if (!ws || ws.readyState !== WebSocket.OPEN || !this.ready || !this.bridged || this.inflight || this.disposed) return;
    if (this.pending.length === 0) return;

    const update = this.pending.length === 1 ? this.pending[0] : Y.mergeUpdates(this.pending);
    if (update.length > MAX_PAYLOAD_BYTES) {
      this.cb.report({ error: 'This change is too large to sync.' });
      return;
    }
    this.pending = [];
    const id = this.nextId++;
    const timer = setTimeout(() => {
      if (this.inflight?.id === id) this.drop(ws); // No ack: assume the connection is dead.
    }, ACK_TIMEOUT_MS);
    this.inflight = { id, update, timer };

    // Once these ops may reach the relay, a reload must find them in the persisted doc.
    if (!this.persist()) return;
    const data = await encryptBytes(this.keys.key, update);
    if (ws !== this.ws || this.inflight?.id !== id) return; // Lost; the next catch-up diff covers it.
    ws.send(JSON.stringify({ type: 'update', id, data }));
  }

  private maybeCompact(ws: WebSocket) {
    if (this.rowsEstimate < COMPACT_AFTER_ROWS) return;
    this.rowsEstimate = 1;
    void this.compact(ws, this.since);
  }

  /** Replace the relay's log up to `upTo` with one snapshot of what it holds. */
  private async compact(ws: WebSocket, upTo: number) {
    if (upTo < 1 || !this.ready) return;
    const snapshot = Y.encodeStateAsUpdate(this.shadow); // Encode before awaiting.
    if (snapshot.length > MAX_PAYLOAD_BYTES) return;
    const data = await encryptBytes(this.keys.key, snapshot);
    if (ws !== this.ws) return;
    ws.send(JSON.stringify({ type: 'compact', id: this.nextId++, upTo, data }));
  }

  // ── Persistence ───────────────────────────────────────────────────────────

  /** Returns false (and stops sync) if the state can't be saved. */
  private persist(): boolean {
    if (this.disposed) return false;
    if (!this.bridged) return true;
    const persisted: PersistedSync = {
      v: 2,
      code: this.code,
      epoch: this.epoch,
      since: this.since,
      doc: bytesToBase64(Y.encodeStateAsUpdate(this.doc)),
      shadow: bytesToBase64(Y.encodeStateAsUpdate(this.shadow)),
    };
    try {
      // shortcut: tabs + doc + shadow share localStorage (~5 MB/origin); move doc/shadow
      // to IndexedDB if notebooks get near ~1 MB.
      localStorage.setItem(SYNC_STORAGE_KEY, JSON.stringify(persisted));
      return true;
    } catch {
      // Continuing without a persisted doc would duplicate text after the next reload.
      this.cb.fail('Sync stopped: this browser\'s storage is full. Your notes on this device are safe.');
      return false;
    }
  }
}

class CloudSync {
  private status: SyncStatus = OFF_STATUS;
  private listeners = new Set<(status: SyncStatus) => void>();
  private session: Session | null = null;
  private releaseLock: (() => void) | null = null;
  private generation = 0;

  constructor() {
    // Another tab of this device stopped sync: the leader tab must stop too.
    window.addEventListener('storage', (event) => {
      if (event.key === SYNC_STORAGE_KEY && event.newValue === null && this.status.phase !== 'off') this.stop();
    });
  }

  subscribe(listener: (status: SyncStatus) => void) {
    this.listeners.add(listener);
    listener(this.status);
    return () => {
      this.listeners.delete(listener);
    };
  }

  /** Start syncing this device's notebook under a fresh code. */
  create() {
    return this.claim(generateSyncCode(), 'create');
  }

  /** Replace this device's notebook with the one synced under `input`. */
  join(input: string) {
    const code = normalizeSyncCode(input);
    if (code.length !== SYNC_CODE_LENGTH) {
      this.setStatus({ ...OFF_STATUS, phase: 'error', error: `Sync codes have ${SYNC_CODE_LENGTH} characters.` });
      return Promise.resolve();
    }
    return this.claim(code, 'join');
  }

  /**
   * Reconnect using the code saved on this device, if any. Idempotent. Waits
   * (as 'standby') while another tab of this device holds the sync connection.
   */
  resume() {
    if (this.session || this.status.phase !== 'off') return Promise.resolve();
    const persisted = readPersisted();
    if (!persisted || !this.checkSupport()) return Promise.resolve();

    const generation = ++this.generation;
    this.setStatus({ phase: 'standby', code: persisted.code, error: null });
    navigator.locks.request(LOCK_NAME, () => {
      if (generation !== this.generation) return undefined;
      // Re-read: the previous leader may have switched codes or stopped sync.
      const latest = readPersisted();
      if (!latest) {
        this.setStatus(OFF_STATUS);
        return undefined;
      }
      return this.holdLock(() => this.startSession(latest.code, 'resume', generation, latest));
    }).catch(() => this.onLockLost(generation));
    return Promise.resolve();
  }

  /** Stop syncing on this device. Local tabs and the relay's copy are kept. */
  stop() {
    this.generation++;
    this.teardown();
    localStorage.removeItem(SYNC_STORAGE_KEY);
    this.setStatus(OFF_STATUS);
  }

  private claim(code: string, mode: 'create' | 'join') {
    const generation = ++this.generation;
    this.teardown();
    if (!this.checkSupport()) return Promise.resolve();
    // Also tells a leader in another tab to stop (storage event).
    localStorage.removeItem(SYNC_STORAGE_KEY);
    this.setStatus({ phase: 'connecting', code, error: null });
    navigator.locks.request(LOCK_NAME, { steal: true }, () => {
      if (generation !== this.generation) return undefined;
      return this.holdLock(() => this.startSession(code, mode, generation));
    }).catch(() => this.onLockLost(generation));
    return Promise.resolve();
  }

  /** Keeps the lock until teardown() resolves the returned promise. */
  private holdLock(start: () => Promise<void>) {
    return new Promise<void>((resolve) => {
      this.releaseLock = resolve;
      void start();
    });
  }

  /** Another tab stole the lock (it started or joined sync): step back and wait our turn. */
  private onLockLost(generation: number) {
    if (generation !== this.generation) return;
    this.generation++;
    this.session?.dispose();
    this.session = null;
    this.releaseLock = null;
    this.setStatus(OFF_STATUS);
    void this.resume();
  }

  private teardown() {
    this.session?.dispose();
    this.session = null;
    this.releaseLock?.();
    this.releaseLock = null;
  }

  private checkSupport() {
    if (hasSecureCrypto() && typeof navigator !== 'undefined' && navigator.locks) return true;
    this.setStatus({ phase: 'error', code: null, error: 'Cloud sync needs HTTPS or localhost.' });
    return false;
  }

  private async startSession(code: string, mode: Mode, generation: number, persisted?: PersistedSync) {
    const keys = await deriveSyncKeys(code);
    if (generation !== this.generation) return;
    const session = new Session(code, keys, mode, {
      report: (patch) => {
        if (generation === this.generation) this.setStatus({ ...this.status, ...patch });
      },
      fail: (error) => {
        if (generation !== this.generation) return;
        this.stop();
        this.setStatus({ ...OFF_STATUS, phase: 'error', error });
      },
    }, persisted);
    // The session may have failed (and sync stopped) during construction.
    if (generation === this.generation) this.session = session;
    else session.dispose();
  }

  private setStatus(next: SyncStatus) {
    this.status = next;
    for (const listener of this.listeners) listener(next);
  }
}

export const cloudSync = new CloudSync();
export type { CloudSync };
