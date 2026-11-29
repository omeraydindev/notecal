import { DurableObject } from 'cloudflare:workers';

/**
 * NoteCal sync relay.
 *
 * One Durable Object per sync room. The room id is a SHA-256 hash of the
 * user's sync code, and every payload is AES-GCM encrypted client-side, so this
 * relay only ever sees opaque base64 blobs: it appends them to SQLite, replays
 * them to newly connected devices, and fans them out to connected ones.
 *
 * Writes require an auth token derived from the code (trust on first use: the
 * first hello pins its hash), so knowing only the room id is not enough to
 * tamper with a room.
 *
 * Protocol (JSON text frames):
 *   client → { type: 'hello', since, auth }       replay rows with seq > since, then 'ready'
 *   client → { type: 'update', id, data }         append; 'ack' to sender, 'update' to others
 *   client → { type: 'compact', id, upTo, data }  replace rows ≤ upTo with one snapshot row
 *   server → { type: 'update', seq, data }
 *   server → { type: 'ready', head, rows, epoch } epoch changes if the room was ever wiped
 *   server → { type: 'ack', id, seq }
 *   server → { type: 'error', code, id? }
 */

const ROOM_PATH = /^\/sync\/([0-9a-f]{64})$/;
const AUTH_TOKEN = /^[0-9a-f]{64}$/;
// DO SQLite rows max out at 8 MB; stay under it (received WS frames may be up to 32 MiB).
const MAX_MESSAGE_CHARS = 7 * 1024 * 1024;
const MAX_ROOM_BYTES = 16 * 1024 * 1024;
const MAX_SOCKETS_PER_ROOM = 16;
const ROOM_TTL_MS = 90 * 24 * 60 * 60 * 1000;
const ALARM_REFRESH_MS = 24 * 60 * 60 * 1000;
// Token bucket per socket: bursts of 20 messages, sustained 4/s (clients send ≤ 1 upload/s).
const RATE_CAPACITY = 20;
const RATE_REFILL_PER_MS = 4 / 1000;

type ClientMessage =
  | { type: 'hello'; since?: unknown; auth?: unknown }
  | { type: 'update'; id?: unknown; data?: unknown }
  | { type: 'compact'; id?: unknown; upTo?: unknown; data?: unknown };

interface SocketState {
  tokens: number;
  last: number;
  authed: boolean;
}

const isOriginAllowed = (origin: string | null, allowed: string) => {
  if (allowed.trim() === '*') return true;
  if (!origin) return false;
  return allowed.split(',').map((o) => o.trim()).includes(origin);
};

const sha256Hex = async (value: string) => {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value));
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
};

export default {
  async fetch(request, env) {
    const match = new URL(request.url).pathname.match(ROOM_PATH);
    if (!match) return new Response('Not found', { status: 404 });
    if (request.headers.get('Upgrade')?.toLowerCase() !== 'websocket') {
      return new Response('Expected WebSocket upgrade', { status: 426 });
    }
    if (!isOriginAllowed(request.headers.get('Origin'), env.ALLOWED_ORIGINS)) {
      return new Response('Origin not allowed', { status: 403 });
    }
    const stub = env.SYNC_ROOM.get(env.SYNC_ROOM.idFromName(match[1]));
    return stub.fetch(request);
  },
} satisfies ExportedHandler<Env>;

export class SyncRoom extends DurableObject<Env> {
  private sql: SqlStorage;
  private schemaReady = false;
  private alarmCheckedAt = 0;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.sql = ctx.storage.sql;
    this.ensureSchema();
    // Answered by the runtime without waking the object.
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair('ping', 'pong'));
  }

  async fetch(): Promise<Response> {
    if (this.ctx.getWebSockets().length >= MAX_SOCKETS_PER_ROOM) {
      return new Response('Too many connections', { status: 429 });
    }
    this.ensureSchema();
    const [client, server] = Object.values(new WebSocketPair());
    this.ctx.acceptWebSocket(server);
    server.serializeAttachment({ tokens: RATE_CAPACITY, last: Date.now(), authed: false } satisfies SocketState);
    await this.refreshExpiry();
    return new Response(null, { status: 101, webSocket: client });
  }

  async webSocketMessage(ws: WebSocket, raw: string | ArrayBuffer) {
    if (typeof raw !== 'string' || raw.length > MAX_MESSAGE_CHARS) {
      ws.close(1009, 'Message too large');
      return;
    }
    if (!this.takeToken(ws)) {
      this.send(ws, { type: 'error', code: 'rate_limited' });
      return;
    }

    let msg: ClientMessage;
    try {
      msg = JSON.parse(raw);
    } catch {
      ws.close(1003, 'Malformed message');
      return;
    }

    if (msg.type === 'hello') {
      if (!(await this.authorize(ws, msg.auth))) {
        this.send(ws, { type: 'error', code: 'unauthorized' });
        ws.close(4003, 'Unauthorized');
        return;
      }
      this.replay(ws, Number.isSafeInteger(msg.since) ? (msg.since as number) : 0);
      return;
    }

    if (!this.state(ws).authed) {
      this.send(ws, { type: 'error', code: 'unauthorized', id: 'id' in msg ? msg.id : undefined });
      return;
    }
    if (msg.type === 'update') await this.append(ws, msg.id, msg.data);
    else if (msg.type === 'compact') await this.compact(ws, msg.id, msg.upTo, msg.data);
    else this.send(ws, { type: 'error', code: 'unknown_type' });
  }

  async webSocketClose(ws: WebSocket, code: number) {
    try {
      ws.close(code === 1005 ? 1000 : code, 'Closing');
    } catch {
      // Already closed.
    }
  }

  async alarm() {
    if (this.ctx.getWebSockets().length > 0) {
      await this.ctx.storage.setAlarm(Date.now() + ROOM_TTL_MS);
      return;
    }
    // Abandoned room: drop everything. A later connection recreates it with a new epoch.
    await this.ctx.storage.deleteAll();
    this.schemaReady = false;
  }

  private ensureSchema() {
    if (this.schemaReady) return;
    this.sql.exec(`
      CREATE TABLE IF NOT EXISTS updates (seq INTEGER PRIMARY KEY, data TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS room (epoch TEXT NOT NULL, auth_hash TEXT);
    `);
    if (this.sql.exec('SELECT 1 FROM room').toArray().length === 0) {
      this.sql.exec('INSERT INTO room (epoch, auth_hash) VALUES (?, NULL)', crypto.randomUUID());
    }
    this.schemaReady = true;
  }

  private async authorize(ws: WebSocket, auth: unknown): Promise<boolean> {
    if (typeof auth !== 'string' || !AUTH_TOKEN.test(auth)) return false;
    const hash = await sha256Hex(auth);
    const pinned = this.sql.exec<{ auth_hash: string | null }>('SELECT auth_hash FROM room').one().auth_hash;
    if (pinned === null) this.sql.exec('UPDATE room SET auth_hash = ?', hash);
    else if (pinned !== hash) return false;
    ws.serializeAttachment({ ...this.state(ws), authed: true } satisfies SocketState);
    return true;
  }

  private replay(ws: WebSocket, since: number) {
    for (const row of this.sql.exec<{ seq: number; data: string }>(
      'SELECT seq, data FROM updates WHERE seq > ? ORDER BY seq',
      since,
    )) {
      this.send(ws, { type: 'update', seq: row.seq, data: row.data });
    }
    const { epoch } = this.sql.exec<{ epoch: string }>('SELECT epoch FROM room').one();
    this.send(ws, { type: 'ready', head: this.head(), rows: this.rowCount(), epoch });
  }

  private async append(ws: WebSocket, id: unknown, data: unknown) {
    if (typeof data !== 'string' || data.length === 0) {
      this.send(ws, { type: 'error', code: 'bad_update', id });
      return;
    }
    if (this.sql.databaseSize > MAX_ROOM_BYTES) {
      // Clients respond by compacting, which shrinks the log.
      this.send(ws, { type: 'error', code: 'room_full', id });
      return;
    }

    let seq: number;
    try {
      // Without AUTOINCREMENT, seq = max + 1. The max row is never deleted (compaction
      // rewrites it in place), so seqs are not reused within an epoch.
      seq = this.sql.exec<{ seq: number }>('INSERT INTO updates (data) VALUES (?) RETURNING seq', data).one().seq;
    } catch {
      // E.g. the account's daily write quota is used up.
      this.send(ws, { type: 'error', code: 'unavailable', id });
      return;
    }

    this.send(ws, { type: 'ack', id, seq });
    const frame = JSON.stringify({ type: 'update', seq, data });
    for (const peer of this.ctx.getWebSockets()) {
      if (peer !== ws) this.trySend(peer, frame);
    }
    await this.refreshExpiry();
  }

  private async compact(ws: WebSocket, id: unknown, upTo: unknown, data: unknown) {
    const head = this.head();
    if (
      typeof data !== 'string' || data.length === 0
      || !Number.isSafeInteger(upTo) || (upTo as number) < 1 || (upTo as number) > head
    ) {
      this.send(ws, { type: 'error', code: 'bad_compact', id });
      return;
    }

    try {
      this.ctx.storage.transactionSync(() => {
        this.sql.exec('DELETE FROM updates WHERE seq <= ?', upTo);
        // Reuse seq = upTo so every client's `since` cursor stays valid.
        this.sql.exec('INSERT INTO updates (seq, data) VALUES (?, ?)', upTo, data);
      });
    } catch {
      this.send(ws, { type: 'error', code: 'unavailable', id });
      return;
    }
    this.send(ws, { type: 'ack', id, seq: upTo });
  }

  private head(): number {
    return this.sql.exec<{ head: number | null }>('SELECT MAX(seq) AS head FROM updates').one().head ?? 0;
  }

  /** Scans the log (billed as rows read), but compaction keeps it to a few hundred rows. */
  private rowCount(): number {
    return this.sql.exec<{ n: number }>('SELECT COUNT(*) AS n FROM updates').one().n;
  }

  private state(ws: WebSocket): SocketState {
    return (ws.deserializeAttachment() as SocketState | null) ?? { tokens: RATE_CAPACITY, last: Date.now(), authed: false };
  }

  private takeToken(ws: WebSocket): boolean {
    const now = Date.now();
    const state = this.state(ws);
    const tokens = Math.min(RATE_CAPACITY, state.tokens + (now - state.last) * RATE_REFILL_PER_MS);
    const allowed = tokens >= 1;
    ws.serializeAttachment({ ...state, tokens: allowed ? tokens - 1 : tokens, last: now } satisfies SocketState);
    return allowed;
  }

  /** Keep the deletion alarm ~90 days out: one read per wake-up, one write per day at most. */
  private async refreshExpiry() {
    const now = Date.now();
    if (now - this.alarmCheckedAt < ALARM_REFRESH_MS) return;
    this.alarmCheckedAt = now;
    const current = await this.ctx.storage.getAlarm();
    if (current === null || current < now + ROOM_TTL_MS - ALARM_REFRESH_MS) {
      await this.ctx.storage.setAlarm(now + ROOM_TTL_MS);
    }
  }

  private send(ws: WebSocket, payload: Record<string, unknown>) {
    this.trySend(ws, JSON.stringify(payload));
  }

  private trySend(ws: WebSocket, frame: string) {
    try {
      ws.send(frame);
    } catch {
      // Socket went away mid-send; the runtime will deliver webSocketClose.
    }
  }
}
