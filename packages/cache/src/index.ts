/**
 * Shipwright's cache: one small key/value API with TTLs and tags, used for step results (re-tests and rebuilds
 * skip work whose inputs did not change) and shared knowledge across apps.
 *
 * The default backend is SQLite, in Shipwright's own database (table `cache_entries`, migration 4): synchronous,
 * always there, expired rows are dropped lazily on read and by a periodic prune. Redis is optional: when the
 * setting `cache.redisUrl` is set, it becomes a shared second tier (another machine or teammate can reuse the same
 * results). The local tier stays the source the pipeline reads synchronously; a Redis hit is copied into it.
 * If Redis can't be reached the cache keeps working on SQLite alone and says so once.
 */
import type { DatabaseSync } from 'node:sqlite';

export interface SetOptions {
  /** Time to live in milliseconds; omitted = no expiry. */
  ttlMs?: number;
  /** Tags for invalidation, e.g. `app:<id>`, `role:<role>`. */
  tags?: string[];
}

export interface CacheStats {
  backend: 'sqlite' | 'redis' | 'sqlite+redis';
  entries: number;
  hits: number;
  misses: number;
  sets: number;
  /** Set when Redis was configured but is not in use. */
  remoteError?: string | null;
}

export interface Cache {
  get<T>(key: string): Promise<T | null>;
  set(key: string, value: unknown, opts?: SetOptions): Promise<void>;
  del(key: string): Promise<void>;
  /** Deletes every entry carrying the tag. Returns how many were removed (local tier). */
  invalidateTag(tag: string): Promise<number>;
  stats(): Promise<CacheStats>;
  /** Deletes everything. */
  clear(): Promise<void>;
}

const norm = (tags: string[] | undefined): string => (tags?.length ? `|${[...new Set(tags)].join('|')}|` : '');

type Row = Record<string, unknown>;

/** The SQLite tier. Synchronous methods for callers that can't await (the pipeline's pass). */
export class SqliteCache implements Cache {
  private hits = 0;
  private misses = 0;
  private sets = 0;

  constructor(
    private readonly store: { db: DatabaseSync },
    private readonly now: () => number = Date.now,
  ) {
    // The Store's migration 4 creates the table; this keeps a bare database (tools, tests) working too.
    store.db.exec(
      `CREATE TABLE IF NOT EXISTS cache_entries(key TEXT PRIMARY KEY, value TEXT NOT NULL, tags TEXT NOT NULL DEFAULT '',
        expires_at INTEGER, hits INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL)`,
    );
  }

  private get db() {
    return this.store.db;
  }

  getSync<T>(key: string): T | null {
    const r = this.db.prepare('SELECT value, expires_at FROM cache_entries WHERE key = ?').get(key) as Row | undefined;
    if (!r) {
      this.misses++;
      return null;
    }
    if (r.expires_at != null && Number(r.expires_at) <= this.now()) {
      this.db.prepare('DELETE FROM cache_entries WHERE key = ?').run(key); // lazy expiry
      this.misses++;
      return null;
    }
    this.db.prepare('UPDATE cache_entries SET hits = hits + 1 WHERE key = ?').run(key);
    this.hits++;
    try {
      return JSON.parse(String(r.value)) as T;
    } catch {
      return null;
    }
  }

  /** Reads without counting a hit or miss (for checks that are not a lookup). */
  peekSync<T>(key: string): T | null {
    const r = this.db.prepare('SELECT value, expires_at FROM cache_entries WHERE key = ?').get(key) as Row | undefined;
    if (!r || (r.expires_at != null && Number(r.expires_at) <= this.now())) return null;
    try {
      return JSON.parse(String(r.value)) as T;
    } catch {
      return null;
    }
  }

  setSync(key: string, value: unknown, opts: SetOptions = {}): void {
    const expires = opts.ttlMs ? this.now() + opts.ttlMs : null;
    this.db
      .prepare(
        `INSERT INTO cache_entries(key, value, tags, expires_at, hits, created_at) VALUES (?, ?, ?, ?, 0, ?)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value, tags = excluded.tags, expires_at = excluded.expires_at,
           created_at = excluded.created_at`,
      )
      .run(key, JSON.stringify(value ?? null), norm(opts.tags), expires, new Date(this.now()).toISOString());
    this.sets++;
  }

  delSync(key: string): void {
    this.db.prepare('DELETE FROM cache_entries WHERE key = ?').run(key);
  }

  invalidateTagSync(tag: string): number {
    const r = this.db.prepare("DELETE FROM cache_entries WHERE instr(tags, '|' || ? || '|') > 0").run(tag);
    return Number(r.changes);
  }

  /** Drops expired rows. Returns how many. */
  prune(): number {
    const r = this.db
      .prepare('DELETE FROM cache_entries WHERE expires_at IS NOT NULL AND expires_at <= ?')
      .run(this.now());
    return Number(r.changes);
  }

  clearSync(): void {
    this.db.exec('DELETE FROM cache_entries');
  }

  count(): number {
    const r = this.db
      .prepare('SELECT COUNT(*) AS n FROM cache_entries WHERE expires_at IS NULL OR expires_at > ?')
      .get(this.now()) as Row;
    return Number(r.n);
  }

  statsSync(): CacheStats {
    return { backend: 'sqlite', entries: this.count(), hits: this.hits, misses: this.misses, sets: this.sets };
  }

  async get<T>(key: string): Promise<T | null> {
    return this.getSync<T>(key);
  }
  async set(key: string, value: unknown, opts?: SetOptions): Promise<void> {
    this.setSync(key, value, opts);
  }
  async del(key: string): Promise<void> {
    this.delSync(key);
  }
  async invalidateTag(tag: string): Promise<number> {
    return this.invalidateTagSync(tag);
  }
  async stats(): Promise<CacheStats> {
    return this.statsSync();
  }
  async clear(): Promise<void> {
    this.clearSync();
  }
}

/**
 * The calls Shipwright makes on a node-redis (v4+) client. Tests pass an in-memory fake with the same calls.
 * Every key is prefixed; tags are Redis sets of keys.
 */
export interface RedisLike {
  connect?(): Promise<unknown>;
  get(key: string): Promise<string | null>;
  set(key: string, value: string): Promise<unknown>;
  pExpire(key: string, ms: number): Promise<unknown>;
  del(keys: string | string[]): Promise<number>;
  sAdd(key: string, members: string | string[]): Promise<number>;
  sMembers(key: string): Promise<string[]>;
  quit?(): Promise<unknown>;
  close?(): Promise<unknown>;
  on?(event: 'error', fn: (e: Error) => void): unknown;
}

interface Envelope {
  v: unknown;
  tags: string[];
  at: string;
  ttlMs?: number;
}

/** The Redis tier. */
export class RedisCache implements Cache {
  private hits = 0;
  private misses = 0;
  private sets = 0;
  private readonly all: string;

  constructor(
    private readonly client: RedisLike,
    private readonly prefix = 'shipwright:cache:',
  ) {
    this.all = `${prefix}__all`;
  }

  private k = (key: string) => `${this.prefix}${key}`;
  private t = (tag: string) => `${this.prefix}__tag:${tag}`;

  async getEnvelope(key: string): Promise<Envelope | null> {
    const raw = await this.client.get(this.k(key));
    if (raw == null) return null;
    try {
      return JSON.parse(raw) as Envelope;
    } catch {
      return null;
    }
  }

  async get<T>(key: string): Promise<T | null> {
    const e = await this.getEnvelope(key);
    if (!e) {
      this.misses++;
      return null;
    }
    this.hits++;
    return e.v as T;
  }

  async set(key: string, value: unknown, opts: SetOptions = {}): Promise<void> {
    const env: Envelope = { v: value ?? null, tags: opts.tags ?? [], at: new Date().toISOString() };
    if (opts.ttlMs) env.ttlMs = opts.ttlMs;
    const k = this.k(key);
    await this.client.set(k, JSON.stringify(env));
    if (opts.ttlMs) await this.client.pExpire(k, opts.ttlMs);
    await this.client.sAdd(this.all, key);
    for (const tag of opts.tags ?? []) await this.client.sAdd(this.t(tag), key);
    this.sets++;
  }

  async del(key: string): Promise<void> {
    await this.client.del(this.k(key));
  }

  async invalidateTag(tag: string): Promise<number> {
    const keys = await this.client.sMembers(this.t(tag));
    if (keys.length) await this.client.del(keys.map(this.k));
    await this.client.del(this.t(tag));
    return keys.length;
  }

  async stats(): Promise<CacheStats> {
    const keys = await this.client.sMembers(this.all);
    return { backend: 'redis', entries: keys.length, hits: this.hits, misses: this.misses, sets: this.sets };
  }

  async clear(): Promise<void> {
    const keys = await this.client.sMembers(this.all);
    if (keys.length) await this.client.del(keys.map(this.k));
    await this.client.del(this.all);
  }

  async close(): Promise<void> {
    try {
      await (this.client.close?.() ?? this.client.quit?.());
    } catch {
      /* already closed */
    }
  }
}

/**
 * SQLite first, Redis second. Writes go to both; a Redis hit is copied into SQLite so the next synchronous read
 * finds it. A Redis error turns the remote tier off for this run (the local tier keeps everything working).
 */
export class TieredCache implements Cache {
  remote: RedisCache | null = null;
  remoteError: string | null = null;

  constructor(
    readonly local: SqliteCache,
    private readonly onRemoteError?: (message: string) => void,
  ) {}

  /** Synchronous local read (no Redis): the pipeline's fast path. */
  peek<T>(key: string): T | null {
    return this.local.getSync<T>(key);
  }

  /** Synchronous local write; Redis is updated in the background. */
  put(key: string, value: unknown, opts?: SetOptions): void {
    this.local.setSync(key, value, opts);
    if (this.remote) void this.remote.set(key, value, opts).catch((e) => this.fail(e));
  }

  get hasRemote(): boolean {
    return !!this.remote;
  }

  private fail(e: unknown) {
    const msg = (e as Error)?.message ?? String(e);
    if (this.remote) {
      const r = this.remote;
      this.remote = null;
      void r.close();
    }
    this.remoteError = msg;
    this.onRemoteError?.(msg);
  }

  async get<T>(key: string): Promise<T | null> {
    const hit = this.local.getSync<T>(key);
    if (hit !== null || !this.remote) return hit;
    try {
      const env = await this.remote.getEnvelope(key);
      if (!env) return null;
      this.local.setSync(key, env.v, { tags: env.tags, ...(env.ttlMs ? { ttlMs: env.ttlMs } : {}) });
      return env.v as T;
    } catch (e) {
      this.fail(e);
      return null;
    }
  }

  async set(key: string, value: unknown, opts?: SetOptions): Promise<void> {
    this.local.setSync(key, value, opts);
    if (!this.remote) return;
    try {
      await this.remote.set(key, value, opts);
    } catch (e) {
      this.fail(e);
    }
  }

  async del(key: string): Promise<void> {
    this.local.delSync(key);
    if (!this.remote) return;
    try {
      await this.remote.del(key);
    } catch (e) {
      this.fail(e);
    }
  }

  /** Local invalidation is immediate; Redis follows in the background. */
  invalidateTagNow(tag: string): number {
    const n = this.local.invalidateTagSync(tag);
    if (this.remote) void this.remote.invalidateTag(tag).catch((e) => this.fail(e));
    return n;
  }

  async invalidateTag(tag: string): Promise<number> {
    const n = this.local.invalidateTagSync(tag);
    if (this.remote)
      try {
        await this.remote.invalidateTag(tag);
      } catch (e) {
        this.fail(e);
      }
    return n;
  }

  async stats(): Promise<CacheStats> {
    const s = this.local.statsSync();
    if (!this.remote) return { ...s, remoteError: this.remoteError };
    try {
      const r = await this.remote.stats();
      return { ...s, backend: 'sqlite+redis', hits: s.hits + r.hits, remoteError: null };
    } catch (e) {
      this.fail(e);
      return { ...s, remoteError: this.remoteError };
    }
  }

  async clear(): Promise<void> {
    this.local.clearSync();
    if (!this.remote) return;
    try {
      await this.remote.clear();
    } catch (e) {
      this.fail(e);
    }
  }

  prune(): number {
    return this.local.prune();
  }

  /** Prunes expired rows every `ms` (unref'd). Returns a stop function. */
  startPruning(ms = 10 * 60_000): () => void {
    const timer = setInterval(() => {
      try {
        this.prune();
      } catch {
        /* a busy database: next time */
      }
    }, ms);
    timer.unref?.();
    return () => clearInterval(timer);
  }

  async close(): Promise<void> {
    await this.remote?.close();
    this.remote = null;
  }
}

/** Connects a node-redis client. Imported lazily, so nothing loads Redis unless `cache.redisUrl` is set. */
export async function connectRedis(url: string, timeoutMs = 3000): Promise<RedisLike> {
  const name = 'redis';
  const mod = (await import(/* @vite-ignore */ name)) as {
    createClient: (o: { url: string; socket?: Record<string, unknown> }) => RedisLike;
  };
  const client = mod.createClient({ url, socket: { connectTimeout: timeoutMs, reconnectStrategy: false } });
  client.on?.('error', () => {
    /* surfaced through the failing call */
  });
  await Promise.race([
    client.connect?.(),
    new Promise((_, rej) => setTimeout(() => rej(new Error(`Redis did not answer in ${timeoutMs} ms`)), timeoutMs)),
  ]);
  return client;
}

/**
 * The cache Shipwright runs on: SQLite always, plus Redis when `redisUrl` is given and reachable. Returns at once;
 * Redis attaches when it connects. `connect` is a seam for tests (an in-memory fake).
 */
export function createCache(input: {
  store: { db: DatabaseSync };
  redisUrl?: string | null;
  /** Called once when Redis was asked for but can't be used (the cache falls back to SQLite). */
  warn?: (message: string) => void;
  connect?: (url: string) => Promise<RedisLike>;
  now?: () => number;
}): { cache: TieredCache; ready: Promise<void> } {
  let warned = false;
  const warn = (m: string) => {
    if (warned) return;
    warned = true;
    input.warn?.(m);
  };
  const cache = new TieredCache(new SqliteCache(input.store, input.now), (m) =>
    warn(`Redis cache stopped (${m}); using SQLite only.`),
  );
  const url = input.redisUrl?.trim();
  if (!url) return { cache, ready: Promise.resolve() };
  const ready = (input.connect ?? connectRedis)(url).then(
    (client) => {
      cache.remote = new RedisCache(client);
    },
    (e: Error) => {
      cache.remoteError = e.message;
      warn(`Redis at ${url} is not reachable (${e.message}); the cache uses SQLite only.`);
    },
  );
  return { cache, ready };
}
