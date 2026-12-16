import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
  type Account,
  type App,
  type NeedsYou,
  type NeedsYouType,
  type Notification,
  newId,
  nowIso,
  type RoleConfig,
  RoleConfig as RoleConfigSchema,
  type RouteDecision,
  type SessionRow,
  type Usage,
  type UsageWindow,
} from '@shipwright/shared';
import { MIGRATIONS } from './migrations';

type Row = Record<string, unknown>;

const snake = (s: string): string => s.replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`);

function toSession(r: Row): SessionRow {
  return {
    id: String(r.id),
    appId: (r.app_id as string) ?? null,
    role: String(r.role),
    task: String(r.task),
    cli: r.cli as SessionRow['cli'],
    accountId: String(r.account_id),
    model: String(r.model),
    effort: r.effort as SessionRow['effort'],
    cwd: String(r.cwd),
    pid: (r.pid as number) ?? null,
    state: r.state as SessionRow['state'],
    parentId: (r.parent_id as string) ?? null,
    lineage: r.lineage as SessionRow['lineage'],
    cliSessionId: (r.cli_session_id as string) ?? null,
    turns: Number(r.turns),
    freshTokens: Number(r.fresh_tokens),
    cacheReadTokens: Number(r.cache_read_tokens),
    outputTokens: Number(r.output_tokens),
    costUsd: Number(r.cost_usd),
    startedAt: String(r.started_at),
    lastEventAt: String(r.last_event_at),
    transcriptPath: (r.transcript_path as string) ?? null,
    summary: (r.summary as string) ?? null,
    command: String(r.command ?? ''),
  };
}

function toAccount(r: Row): Account {
  return {
    id: String(r.id),
    kind: r.kind as Account['kind'],
    label: String(r.label),
    owner: String(r.owner),
    configDir: (r.config_dir as string) ?? null,
    keyName: (r.key_name as string) ?? null,
    plan: (r.plan as string) ?? null,
    health: r.health as Account['health'],
    coolingUntil: (r.cooling_until as string) ?? null,
    reservePct: Number(r.reserve_pct),
    slotsMax: Number(r.slots_max),
    monthCapUsd: r.month_cap_usd == null ? null : Number(r.month_cap_usd),
  };
}

export interface SpendTotals {
  freshTokens: number;
  cacheTokens: number;
  outputTokens: number;
  costUsd: number;
}

/**
 * Shipwright's database: an append-only event log plus the projection tables that screens read.
 * Every write records an event and updates its projection in one transaction.
 */
/** A context pack as recorded for one session (see @shipwright/vault). */
export interface StoredPack {
  sessionId: string;
  appId: string | null;
  at: string;
  title: string;
  tokens: number;
  budget: number;
  items: { path: string; group: string; reason: string; tokens: number }[];
  leftOut: { path: string; reason: string }[];
}

/** One row of the append-only event log; `data` is the stored JSON text. */
export interface StoredEvent {
  seq: number;
  at: string;
  type: string;
  appId: string | null;
  subject: string | null;
  data: string;
}

/** A router decision as it is recorded (live listeners and the routing graph). */
export type LiveDecision = RouteDecision & { seq: number; at: string; kind: string; repeat: boolean };

export class Store {
  readonly db: DatabaseSync;

  constructor(path: string) {
    if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
    this.db = new DatabaseSync(path);
    this.db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;');
    this.migrate();
  }

  private migrate(): void {
    this.db.exec('CREATE TABLE IF NOT EXISTS schema_migrations(id INTEGER PRIMARY KEY, at TEXT NOT NULL)');
    const done = new Set((this.db.prepare('SELECT id FROM schema_migrations').all() as Row[]).map((r) => Number(r.id)));
    for (const m of MIGRATIONS) {
      if (done.has(m.id)) continue;
      this.tx(() => {
        this.db.exec(m.sql);
        this.db.prepare('INSERT INTO schema_migrations(id, at) VALUES (?, ?)').run(m.id, nowIso());
      });
    }
  }

  private depth = 0;

  /** Runs fn in a transaction. Nested calls join the outer transaction. */
  tx<T>(fn: () => T): T {
    if (this.depth > 0) {
      this.depth++;
      try {
        return fn();
      } finally {
        this.depth--;
      }
    }
    this.db.exec('BEGIN');
    this.depth = 1;
    try {
      const out = fn();
      this.db.exec('COMMIT');
      this.flushLive();
      return out;
    } catch (e) {
      this.db.exec('ROLLBACK');
      this.pendingLive = [];
      throw e;
    } finally {
      this.depth = 0;
    }
  }

  // ---------- live listeners (activity feed, routing graph) ----------

  private eventListeners = new Set<(e: StoredEvent) => void>();
  private decisionListeners = new Set<(d: LiveDecision) => void>();
  /** Calls queued inside a transaction; they run after COMMIT and are dropped on ROLLBACK. */
  private pendingLive: (() => void)[] = [];

  private live(fn: () => void): void {
    if (this.depth > 0) this.pendingLive.push(fn);
    else fn();
  }

  private flushLive(): void {
    const calls = this.pendingLive;
    this.pendingLive = [];
    for (const c of calls) c();
  }

  private emit<T>(set: Set<(v: T) => void>, v: T): void {
    for (const fn of set)
      try {
        fn(v);
      } catch {
        /* a listener never breaks the caller */
      }
  }

  /** Every row appended to the event log, after it is committed. Returns an unsubscribe function. */
  onEvent(fn: (e: StoredEvent) => void): () => void {
    this.eventListeners.add(fn);
    return () => this.eventListeners.delete(fn);
  }

  /** Every router decision (pick, fallback, wait), including a repeated wait that only moved its time. */
  onDecision(fn: (d: LiveDecision) => void): () => void {
    this.decisionListeners.add(fn);
    return () => this.decisionListeners.delete(fn);
  }

  close(): void {
    this.db.close();
  }

  // ---------- events ----------

  event(type: string, data: unknown, opts: { appId?: string | null; subject?: string | null } = {}): number {
    const at = nowIso();
    const json = JSON.stringify(data ?? {});
    const r = this.db
      .prepare('INSERT INTO events(at, type, app_id, subject, data) VALUES (?, ?, ?, ?, ?)')
      .run(at, type, opts.appId ?? null, opts.subject ?? null, json);
    const seq = Number(r.lastInsertRowid);
    if (this.eventListeners.size) {
      const e: StoredEvent = { seq, at, type, appId: opts.appId ?? null, subject: opts.subject ?? null, data: json };
      this.live(() => this.emit(this.eventListeners, e));
    }
    return seq;
  }

  events(filter: { type?: string; subject?: string; limit?: number } = {}): Row[] {
    const where: string[] = [];
    const args: (string | number)[] = [];
    if (filter.type) {
      where.push('type = ?');
      args.push(filter.type);
    }
    if (filter.subject) {
      where.push('subject = ?');
      args.push(filter.subject);
    }
    const sql = `SELECT * FROM events ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY seq DESC LIMIT ?`;
    return this.db.prepare(sql).all(...args, filter.limit ?? 200) as Row[];
  }

  /**
   * The event log for the Activity dashboard, newest first, joined with the session it is about (session events carry
   * the session id as subject and no app). `appId` matches the event's app or its session's app; `prefixes` keeps
   * types that start with any of them; `q` searches type, subject, data and the session's task.
   */
  activityRows(
    f: { appId?: string | null; prefixes?: string[]; before?: number; since?: string; q?: string; limit?: number } = {},
  ): Row[] {
    const where: string[] = [];
    const args: (string | number)[] = [];
    if (f.appId) {
      where.push('COALESCE(e.app_id, s.app_id) = ?');
      args.push(f.appId);
    }
    if (f.prefixes?.length) {
      where.push(`(${f.prefixes.map(() => 'e.type LIKE ?').join(' OR ')})`);
      args.push(...f.prefixes.map((p) => `${p.replace(/[%_]/g, '')}%`));
    }
    if (f.before) {
      where.push('e.seq < ?');
      args.push(f.before);
    }
    if (f.since) {
      where.push('e.at >= ?');
      args.push(f.since);
    }
    if (f.q?.trim()) {
      const like = `%${f.q.trim().replace(/[%_]/g, '')}%`;
      where.push('(e.type LIKE ? OR e.subject LIKE ? OR e.data LIKE ? OR s.task LIKE ?)');
      args.push(like, like, like, like);
    }
    const sql = `SELECT e.seq, e.at, e.type, e.subject, e.data, COALESCE(e.app_id, s.app_id) AS app_id,
        s.role AS s_role, s.task AS s_task, s.cli AS s_cli, s.model AS s_model
      FROM events e LEFT JOIN sessions s ON s.id = e.subject
      ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY e.seq DESC LIMIT ?`;
    return this.db.prepare(sql).all(...args, Math.min(f.limit ?? 100, 20000)) as Row[];
  }

  // ---------- settings ----------

  getSetting<T>(key: string, fallback: T): T {
    const r = this.db.prepare('SELECT value FROM settings WHERE key = ?').get(key) as Row | undefined;
    return r ? (JSON.parse(String(r.value)) as T) : fallback;
  }

  setSetting(key: string, value: unknown): void {
    this.tx(() => {
      this.db
        .prepare('INSERT INTO settings(key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
        .run(key, JSON.stringify(value));
      this.event('setting.updated', { key, value });
    });
  }

  /** Settings whose key starts with `prefix`, sorted by key (the Developer view's settings inspector). */
  settingsList(prefix = '', limit = 2000): { key: string; value: unknown }[] {
    return (
      this.db
        .prepare("SELECT key, value FROM settings WHERE key LIKE ? ESCAPE '\\' ORDER BY key LIMIT ?")
        .all(`${prefix.replace(/[\\%_]/g, (c) => `\\${c}`)}%`, limit) as Row[]
    ).map((r) => ({ key: String(r.key), value: JSON.parse(String(r.value)) }));
  }

  /** Recent log lines across sessions, newest first, filtered by kind and/or a substring (Developer view). */
  linesWhere(filter: { kinds?: string[]; contains?: string; limit?: number } = {}): {
    sessionId: string;
    seq: number;
    at: string;
    kind: string;
    text: string;
  }[] {
    const where: string[] = [];
    const args: (string | number)[] = [];
    if (filter.kinds?.length) {
      where.push(`kind IN (${filter.kinds.map(() => '?').join(',')})`);
      args.push(...filter.kinds);
    }
    if (filter.contains) {
      where.push('instr(text, ?) > 0');
      args.push(filter.contains);
    }
    return (
      this.db
        .prepare(
          `SELECT session_id, seq, at, kind, text FROM session_lines ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY at DESC LIMIT ?`,
        )
        .all(...args, filter.limit ?? 1000) as Row[]
    ).map((r) => ({
      sessionId: String(r.session_id),
      seq: Number(r.seq),
      at: String(r.at),
      kind: String(r.kind),
      text: String(r.text),
    }));
  }

  // ---------- apps ----------

  registerApp(input: { name: string; path: string; budgetUsd?: number; color?: string }): App {
    const app: App = {
      id: newId('app_'),
      name: input.name,
      path: input.path,
      status: 'active',
      budgetUsd: input.budgetUsd ?? 40,
      color: input.color ?? '#2A5BD7',
    };
    this.tx(() => {
      this.db
        .prepare('INSERT INTO apps(id, name, path, status, budget_usd, color, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
        .run(app.id, app.name, app.path, app.status, app.budgetUsd, app.color, nowIso());
      this.event('app.registered', app, { appId: app.id, subject: app.id });
    });
    return app;
  }

  apps(): App[] {
    return (this.db.prepare('SELECT * FROM apps ORDER BY created_at').all() as Row[]).map((r) => ({
      id: String(r.id),
      name: String(r.name),
      path: String(r.path),
      status: r.status as App['status'],
      budgetUsd: Number(r.budget_usd),
      color: String(r.color),
    }));
  }

  setAppStatus(id: string, status: App['status']): void {
    this.tx(() => {
      this.db.prepare('UPDATE apps SET status = ? WHERE id = ?').run(status, id);
      this.event(`app.${status === 'active' ? 'resumed' : status}`, { id }, { appId: id, subject: id });
    });
  }

  /**
   * Takes an app out of Shipwright: its row and its `app.<id>.*` settings. Sessions, spend and events stay as
   * history; the app's folder on disk is never touched.
   */
  removeApp(id: string): void {
    this.tx(() => {
      this.db.prepare('DELETE FROM apps WHERE id = ?').run(id);
      this.db
        .prepare("DELETE FROM settings WHERE key LIKE ? ESCAPE '\\'")
        .run(`app.${id.replace(/[%_\\]/g, '\\$&')}.%`);
      this.event('app.removed', { id }, { appId: id, subject: id });
    });
  }

  /** The app's monthly budget in USD (0: no app budget, only the monthly cap applies). */
  setAppBudget(id: string, usd: number): void {
    this.tx(() => {
      this.db.prepare('UPDATE apps SET budget_usd = ? WHERE id = ?').run(usd, id);
      this.event('app.budget', { id, usd }, { appId: id, subject: id });
    });
  }

  /** The app's display name (its folder stays where it is). */
  renameApp(id: string, name: string): void {
    this.tx(() => {
      this.db.prepare('UPDATE apps SET name = ? WHERE id = ?').run(name, id);
      this.event('app.renamed', { id, name }, { appId: id, subject: id });
    });
  }

  // ---------- accounts and usage ----------

  upsertAccount(a: Account): void {
    this.tx(() => {
      this.db
        .prepare(
          `INSERT INTO accounts(id, kind, label, owner, config_dir, key_name, plan, health, cooling_until, reserve_pct,
             slots_max, month_cap_usd, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(id) DO UPDATE SET label = excluded.label, owner = excluded.owner, config_dir = excluded.config_dir,
             key_name = excluded.key_name, plan = excluded.plan, reserve_pct = excluded.reserve_pct,
             slots_max = excluded.slots_max, month_cap_usd = excluded.month_cap_usd`,
        )
        .run(
          a.id,
          a.kind,
          a.label,
          a.owner,
          a.configDir,
          a.keyName,
          a.plan,
          a.health,
          a.coolingUntil,
          a.reservePct,
          a.slotsMax,
          a.monthCapUsd,
          nowIso(),
        );
      this.event('account.added', a, { subject: a.id });
    });
  }

  accounts(): Account[] {
    return (this.db.prepare('SELECT * FROM accounts ORDER BY created_at').all() as Row[]).map(toAccount);
  }

  account(id: string): Account | undefined {
    const r = this.db.prepare('SELECT * FROM accounts WHERE id = ?').get(id) as Row | undefined;
    return r ? toAccount(r) : undefined;
  }

  accountFailures(id: string): number {
    const r = this.db.prepare('SELECT failures FROM accounts WHERE id = ?').get(id) as Row | undefined;
    return r ? Number(r.failures) : 0;
  }

  setAccountHealth(id: string, health: Account['health'], coolingUntil: string | null, failures: number): void {
    this.tx(() => {
      this.db
        .prepare('UPDATE accounts SET health = ?, cooling_until = ?, failures = ? WHERE id = ?')
        .run(health, coolingUntil, failures, id);
      this.event('account.health', { id, health, coolingUntil, failures }, { subject: id });
    });
  }

  removeAccount(id: string): void {
    this.tx(() => {
      this.db.prepare('DELETE FROM accounts WHERE id = ?').run(id);
      this.db.prepare('DELETE FROM usage WHERE account_id = ?').run(id);
      this.event('account.removed', { id }, { subject: id });
    });
  }

  /** Forgets an account's window readings (its login moved to another account). */
  clearUsage(accountId: string): void {
    this.db.prepare('DELETE FROM usage WHERE account_id = ?').run(accountId);
  }

  setUsage(u: Usage): void {
    this.db
      .prepare(
        `INSERT INTO usage(account_id, window, used_pct, resets_at, source, read_at) VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(account_id, window) DO UPDATE SET used_pct = excluded.used_pct, resets_at = excluded.resets_at,
           source = excluded.source, read_at = excluded.read_at`,
      )
      .run(u.accountId, u.window, u.usedPct, u.resetsAt, u.source, u.readAt);
  }

  usage(accountId?: string): Usage[] {
    const rows = (
      accountId
        ? this.db.prepare('SELECT * FROM usage WHERE account_id = ?').all(accountId)
        : this.db.prepare('SELECT * FROM usage').all()
    ) as Row[];
    const now = Date.now();
    return rows.map((r) => {
      const resetsAt = (r.resets_at as string) ?? null;
      // A window whose reset time has passed is empty again until the CLI reports a new reading.
      const expired = !!resetsAt && Date.parse(resetsAt) <= now;
      return {
        accountId: String(r.account_id),
        window: r.window as UsageWindow,
        usedPct: expired ? 0 : Number(r.used_pct),
        resetsAt: expired ? null : resetsAt,
        source: expired ? `${String(r.source)} · reset since` : String(r.source),
        readAt: String(r.read_at),
      };
    });
  }

  // ---------- roles and chains ----------

  roles(): RoleConfig[] {
    return (this.db.prepare('SELECT config FROM roles ORDER BY rowid').all() as Row[]).map((r) =>
      RoleConfigSchema.parse(JSON.parse(String(r.config))),
    );
  }

  setRole(cfg: RoleConfig): void {
    this.tx(() => {
      this.db
        .prepare(
          'INSERT INTO roles(role, config) VALUES (?, ?) ON CONFLICT(role) DO UPDATE SET config = excluded.config',
        )
        .run(cfg.role, JSON.stringify(cfg));
      this.event('role.updated', cfg, { subject: cfg.role });
    });
  }

  chain(routingRole: string): { accountId: string; model: string }[] {
    return (
      this.db
        .prepare('SELECT account_id, model FROM chains WHERE routing_role = ? ORDER BY position')
        .all(routingRole) as Row[]
    ).map((r) => ({ accountId: String(r.account_id), model: String(r.model) }));
  }

  chains(): Record<string, { accountId: string; model: string }[]> {
    const out: Record<string, { accountId: string; model: string }[]> = {};
    for (const r of this.db.prepare('SELECT * FROM chains ORDER BY routing_role, position').all() as Row[]) {
      const k = String(r.routing_role);
      out[k] ??= [];
      out[k].push({ accountId: String(r.account_id), model: String(r.model) });
    }
    return out;
  }

  setChain(routingRole: string, steps: { accountId: string; model: string }[]): void {
    this.tx(() => {
      this.db.prepare('DELETE FROM chains WHERE routing_role = ?').run(routingRole);
      const ins = this.db.prepare('INSERT INTO chains(routing_role, position, account_id, model) VALUES (?, ?, ?, ?)');
      for (const [i, s] of steps.entries()) ins.run(routingRole, i, s.accountId, s.model);
      this.event('chain.updated', { routingRole, steps }, { subject: routingRole });
    });
  }

  // ---------- route decisions ----------

  recordDecision(d: RouteDecision, kind: 'pick' | 'fallback' | 'wait' = 'pick'): void {
    if (kind === 'wait') {
      // A task that keeps waiting is rechecked every few minutes: keep one row and move its time, not one row per check.
      const last = this.db
        .prepare(
          'SELECT seq, kind, reasons FROM route_decisions WHERE app_id IS ? AND role = ? AND task = ? ORDER BY seq DESC LIMIT 1',
        )
        .get(d.appId, d.role, d.task) as Row | undefined;
      if (last && last.kind === 'wait' && last.reasons === JSON.stringify(d.reasons)) {
        const at = nowIso();
        this.db.prepare('UPDATE route_decisions SET at = ? WHERE seq = ?').run(at, last.seq as number);
        this.live(() => this.emit(this.decisionListeners, { ...d, seq: Number(last.seq), at, kind, repeat: true }));
        return;
      }
    }
    this.tx(() => {
      const at = nowIso();
      const r = this.db
        .prepare(
          `INSERT INTO route_decisions(at, app_id, role, task, picked_account, picked_model, score, kind, reasons, runners_up)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          at,
          d.appId,
          d.role,
          d.task,
          d.picked?.accountId ?? null,
          d.picked?.model ?? null,
          d.picked?.score ?? null,
          kind,
          JSON.stringify(d.reasons),
          JSON.stringify(d.runnersUp),
        );
      this.event(kind === 'pick' ? 'route.decided' : `route.${kind}`, d, { appId: d.appId, subject: d.role });
      const seq = Number(r.lastInsertRowid);
      this.live(() => this.emit(this.decisionListeners, { ...d, seq, at, kind, repeat: false }));
    });
  }

  decisions(limit = 100): (RouteDecision & { at: string; kind: string })[] {
    return (this.db.prepare('SELECT * FROM route_decisions ORDER BY seq DESC LIMIT ?').all(limit) as Row[]).map(
      (r) => ({
        at: String(r.at),
        kind: String(r.kind),
        role: String(r.role),
        task: String(r.task),
        appId: (r.app_id as string) ?? null,
        picked: r.picked_account
          ? {
              accountId: String(r.picked_account),
              model: String(r.picked_model),
              score: Number(r.score),
              parts: {},
              blockedBy: null,
            }
          : null,
        waitUntil: null,
        reasons: JSON.parse(String(r.reasons)),
        runnersUp: JSON.parse(String(r.runners_up)),
      }),
    );
  }

  // ---------- sessions ----------

  insertSession(s: SessionRow): void {
    this.tx(() => {
      const cols = Object.keys(s).map(snake);
      this.db
        .prepare(`INSERT INTO sessions(${cols.join(', ')}) VALUES (${cols.map(() => '?').join(', ')})`)
        .run(...(Object.values(s) as (string | number | null)[]));
      this.event('session.queued', s, { appId: s.appId, subject: s.id });
    });
  }

  updateSession(id: string, patch: Partial<SessionRow>, eventType?: string): void {
    const entries = Object.entries(patch);
    if (!entries.length) return;
    this.tx(() => {
      this.db
        .prepare(`UPDATE sessions SET ${entries.map(([k]) => `${snake(k)} = ?`).join(', ')} WHERE id = ?`)
        .run(...(entries.map(([, v]) => v) as (string | number | null)[]), id);
      if (eventType) this.event(eventType, patch, { subject: id });
    });
  }

  session(id: string): SessionRow | undefined {
    const r = this.db.prepare('SELECT * FROM sessions WHERE id = ?').get(id) as Row | undefined;
    return r ? toSession(r) : undefined;
  }

  sessions(filter: { states?: string[]; appId?: string; limit?: number } = {}): SessionRow[] {
    const where: string[] = [];
    const args: (string | number)[] = [];
    if (filter.states?.length) {
      where.push(`state IN (${filter.states.map(() => '?').join(', ')})`);
      args.push(...filter.states);
    }
    if (filter.appId) {
      where.push('app_id = ?');
      args.push(filter.appId);
    }
    const sql = `SELECT * FROM sessions ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY started_at DESC LIMIT ?`;
    return (this.db.prepare(sql).all(...args, filter.limit ?? 500) as Row[]).map(toSession);
  }

  addLine(sessionId: string, kind: string, text: string, keep = 2000): number {
    const r = this.db
      .prepare('SELECT COALESCE(MAX(seq), 0) AS m FROM session_lines WHERE session_id = ?')
      .get(sessionId) as Row;
    const seq = Number(r.m) + 1;
    this.db
      .prepare('INSERT INTO session_lines(session_id, seq, at, kind, text) VALUES (?, ?, ?, ?, ?)')
      .run(sessionId, seq, nowIso(), kind, text.slice(0, 4000));
    if (seq > keep)
      this.db.prepare('DELETE FROM session_lines WHERE session_id = ? AND seq <= ?').run(sessionId, seq - keep);
    // First token: the first streamed text or tool line, measured from the latest launch (else from queueing).
    if (kind === 'text' || kind === 'tool')
      this.db
        .prepare(
          `UPDATE sessions SET first_token_ms = MAX(0, CAST((julianday(?) - julianday(COALESCE(
             (SELECT MAX(e.at) FROM events e WHERE e.subject = sessions.id AND e.type = 'session.started'), started_at)))
             * 86400000 AS INTEGER)) WHERE id = ? AND first_token_ms IS NULL`,
        )
        .run(nowIso(), sessionId);
    return seq;
  }

  // ---------- provider activity (Settings › Providers) ----------

  /**
   * Per account, sessions started since `since`: requests, failures (failed state), limits hit (`session.limited`),
   * tokens and the first-token times (ms, for a p50) of the sessions that streamed anything.
   */
  providerStats(
    since: string,
  ): Record<string, { requests: number; failed: number; limited: number; tokens: number; firstTokenMs: number[] }> {
    const out: Record<
      string,
      { requests: number; failed: number; limited: number; tokens: number; firstTokenMs: number[] }
    > = {};
    const rows = this.db
      .prepare(
        `SELECT s.account_id a, s.state st, s.first_token_ms ft, s.fresh_tokens + s.cache_read_tokens + s.output_tokens tk,
           EXISTS (SELECT 1 FROM events e WHERE e.subject = s.id AND e.type = 'session.limited') lim
         FROM sessions s WHERE s.started_at >= ?`,
      )
      .all(since) as Row[];
    for (const r of rows) {
      const k = String(r.a);
      out[k] ??= { requests: 0, failed: 0, limited: 0, tokens: 0, firstTokenMs: [] };
      const o = out[k];
      o.requests++;
      if (r.st === 'failed') o.failed++;
      if (Number(r.lim)) o.limited++;
      o.tokens += Number(r.tk);
      if (r.ft != null) o.firstTokenMs.push(Number(r.ft));
    }
    return out;
  }

  /** Sessions started since `since`, counted by app, role and account (the routing flow). */
  routeFlows(since: string): { appId: string | null; role: string; accountId: string; n: number }[] {
    return (
      this.db
        .prepare(
          'SELECT app_id, role, account_id, COUNT(*) n FROM sessions WHERE started_at >= ? GROUP BY app_id, role, account_id',
        )
        .all(since) as Row[]
    ).map((r) => ({
      appId: (r.app_id as string) ?? null,
      role: String(r.role),
      accountId: String(r.account_id),
      n: Number(r.n),
    }));
  }

  /**
   * Per account and UTC hour (`YYYY-MM-DDTHH`) since `since`: sessions started, failed and limited, plus the
   * account's health changes in that hour (cooling, expired …).
   */
  accountHours(since: string): {
    accountId: string;
    hour: string;
    requests: number;
    failed: number;
    limited: number;
    health: string[];
  }[] {
    const map = new Map<
      string,
      { accountId: string; hour: string; requests: number; failed: number; limited: number; health: string[] }
    >();
    const at = (accountId: string, hour: string) => {
      const k = `${accountId}|${hour}`;
      const v = map.get(k) ?? { accountId, hour, requests: 0, failed: 0, limited: 0, health: [] };
      map.set(k, v);
      return v;
    };
    for (const r of this.db
      .prepare(
        `SELECT s.account_id a, substr(s.started_at, 1, 13) h, COUNT(*) n, SUM(s.state = 'failed') f,
           SUM(EXISTS (SELECT 1 FROM events e WHERE e.subject = s.id AND e.type = 'session.limited')) l
         FROM sessions s WHERE s.started_at >= ? GROUP BY a, h`,
      )
      .all(since) as Row[]) {
      const v = at(String(r.a), String(r.h));
      v.requests = Number(r.n);
      v.failed = Number(r.f);
      v.limited = Number(r.l);
    }
    for (const r of this.db
      .prepare(
        `SELECT subject a, substr(at, 1, 13) h, json_extract(data, '$.health') hl FROM events
         WHERE type = 'account.health' AND at >= ? AND subject IS NOT NULL ORDER BY seq`,
      )
      .all(since) as Row[]) {
      const v = at(String(r.a), String(r.h));
      if (r.hl && !v.health.includes(String(r.hl))) v.health.push(String(r.hl));
    }
    return [...map.values()].sort((a, b) => a.hour.localeCompare(b.hour));
  }

  /** Queue-to-launch times (ms) of sessions started since `since`: `session.started` minus queueing. */
  launchTimes(since: string): number[] {
    return (
      this.db
        .prepare(
          `SELECT CAST((julianday(MIN(e.at)) - julianday(s.started_at)) * 86400000 AS INTEGER) ms
           FROM sessions s JOIN events e ON e.subject = s.id AND e.type = 'session.started'
           WHERE s.started_at >= ? GROUP BY s.id`,
        )
        .all(since) as Row[]
    )
      .map((r) => Number(r.ms))
      .filter((n) => Number.isFinite(n) && n >= 0);
  }

  /** First-token time of one session in ms (null until it streamed a text or tool line). */
  firstTokenMs(sessionId: string): number | null {
    const r = this.db.prepare('SELECT first_token_ms v FROM sessions WHERE id = ?').get(sessionId) as Row | undefined;
    return r?.v == null ? null : Number(r.v);
  }

  lines(sessionId: string, afterSeq = 0, limit = 500): { seq: number; at: string; kind: string; text: string }[] {
    return (
      this.db
        .prepare('SELECT seq, at, kind, text FROM session_lines WHERE session_id = ? AND seq > ? ORDER BY seq LIMIT ?')
        .all(sessionId, afterSeq, limit) as Row[]
    ).map((r) => ({ seq: Number(r.seq), at: String(r.at), kind: String(r.kind), text: String(r.text) }));
  }

  /** Deletes stored log lines of sessions that ended before `beforeIso`. Returns the number of sessions pruned. */
  pruneLines(beforeIso: string): number {
    const ids = (
      this.db
        .prepare(
          `SELECT id FROM sessions WHERE state IN ('ended','stopped','failed') AND last_event_at < ?
           AND EXISTS (SELECT 1 FROM session_lines l WHERE l.session_id = sessions.id)`,
        )
        .all(beforeIso) as Row[]
    ).map((r) => String(r.id));
    for (const id of ids) this.db.prepare('DELETE FROM session_lines WHERE session_id = ?').run(id);
    return ids.length;
  }

  /** Tool lines (`<tool> <detail>`) of many sessions at once, newest sessions first. */
  toolLines(sessionIds: string[]): { sessionId: string; text: string }[] {
    if (!sessionIds.length) return [];
    return (
      this.db
        .prepare(
          `SELECT session_id, text FROM session_lines WHERE kind = 'tool' AND session_id IN (${sessionIds.map(() => '?').join(',')})`,
        )
        .all(...sessionIds) as Row[]
    ).map((r) => ({ sessionId: String(r.session_id), text: String(r.text) }));
  }

  // ---------- prompt cache by hour ----------

  addUsageHourly(u: {
    appId: string | null;
    role: string;
    model: string;
    input: number;
    cacheRead: number;
    cacheWrite: number;
    cacheWrite1h: number;
    output: number;
    costUsd: number;
    savedUsd: number;
  }): void {
    const hour = `${nowIso().slice(0, 13)}:00`;
    this.db
      .prepare(
        `INSERT INTO usage_hourly(hour, app_id, role, model, input_tokens, cache_read_tokens, cache_write_tokens, cache_write_1h_tokens, output_tokens, cost_usd, saved_usd)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(hour, app_id, role, model) DO UPDATE SET input_tokens = input_tokens + excluded.input_tokens,
           cache_read_tokens = cache_read_tokens + excluded.cache_read_tokens, cache_write_tokens = cache_write_tokens + excluded.cache_write_tokens,
           cache_write_1h_tokens = cache_write_1h_tokens + excluded.cache_write_1h_tokens, output_tokens = output_tokens + excluded.output_tokens,
           cost_usd = cost_usd + excluded.cost_usd, saved_usd = saved_usd + excluded.saved_usd`,
      )
      .run(
        hour,
        u.appId ?? '',
        u.role,
        u.model,
        u.input,
        u.cacheRead,
        u.cacheWrite,
        u.cacheWrite1h,
        u.output,
        u.costUsd,
        u.savedUsd,
      );
  }

  usageHourly(opts: { since: string; appId?: string | null }): {
    hour: string;
    appId: string;
    role: string;
    model: string;
    input: number;
    cacheRead: number;
    cacheWrite: number;
    cacheWrite1h: number;
    output: number;
    costUsd: number;
    savedUsd: number;
  }[] {
    const rows = (
      opts.appId
        ? this.db
            .prepare('SELECT * FROM usage_hourly WHERE hour >= ? AND app_id = ? ORDER BY hour')
            .all(opts.since, opts.appId)
        : this.db.prepare('SELECT * FROM usage_hourly WHERE hour >= ? ORDER BY hour').all(opts.since)
    ) as Row[];
    return rows.map((r) => ({
      hour: String(r.hour),
      appId: String(r.app_id),
      role: String(r.role),
      model: String(r.model),
      input: Number(r.input_tokens),
      cacheRead: Number(r.cache_read_tokens),
      cacheWrite: Number(r.cache_write_tokens),
      cacheWrite1h: Number(r.cache_write_1h_tokens),
      output: Number(r.output_tokens),
      costUsd: Number(r.cost_usd),
      savedUsd: Number(r.saved_usd),
    }));
  }

  // ---------- cache savings (step results reused, shared knowledge injected) ----------

  /**
   * Counts work the cache saved. `kind`: `step` (an agent step served from cache), `script` (checks reused),
   * `shared` (a shared blueprint, research note or skill pointer put in a context pack). `tokens` and `usd` are
   * the original run's totals (an estimate of what was not spent again).
   */
  addCacheSaving(input: { appId: string | null; kind: string; hits?: number; tokens?: number; usd?: number }): void {
    this.db
      .prepare(
        `INSERT INTO cache_savings(day, app_id, kind, hits, tokens, usd) VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(day, app_id, kind) DO UPDATE SET hits = hits + excluded.hits, tokens = tokens + excluded.tokens,
           usd = usd + excluded.usd`,
      )
      .run(
        nowIso().slice(0, 10),
        input.appId ?? '',
        input.kind,
        input.hits ?? 1,
        Math.round(input.tokens ?? 0),
        input.usd ?? 0,
      );
  }

  /** Savings since a day (YYYY-MM-DD), per kind. */
  cacheSavings(opts: {
    since: string;
    appId?: string | null;
  }): Record<string, { hits: number; tokens: number; usd: number }> {
    const rows = (
      opts.appId
        ? this.db
            .prepare(
              'SELECT kind, SUM(hits) h, SUM(tokens) t, SUM(usd) u FROM cache_savings WHERE day >= ? AND app_id = ? GROUP BY kind',
            )
            .all(opts.since, opts.appId)
        : this.db
            .prepare(
              'SELECT kind, SUM(hits) h, SUM(tokens) t, SUM(usd) u FROM cache_savings WHERE day >= ? GROUP BY kind',
            )
            .all(opts.since)
    ) as Row[];
    const out: Record<string, { hits: number; tokens: number; usd: number }> = {};
    for (const r of rows) out[String(r.kind)] = { hits: Number(r.h), tokens: Number(r.t), usd: Number(r.u) };
    return out;
  }

  // ---------- context packs ----------

  savePack(p: StoredPack): void {
    this.db
      .prepare(
        `INSERT INTO context_packs(session_id, app_id, at, title, tokens, budget, items, left_out) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(session_id) DO UPDATE SET at = excluded.at, title = excluded.title, tokens = excluded.tokens,
           budget = excluded.budget, items = excluded.items, left_out = excluded.left_out`,
      )
      .run(p.sessionId, p.appId, p.at, p.title, p.tokens, p.budget, JSON.stringify(p.items), JSON.stringify(p.leftOut));
  }

  packs(appId: string | null, limit = 20): StoredPack[] {
    const rows = (
      appId
        ? this.db.prepare('SELECT * FROM context_packs WHERE app_id = ? ORDER BY at DESC LIMIT ?').all(appId, limit)
        : this.db.prepare('SELECT * FROM context_packs ORDER BY at DESC LIMIT ?').all(limit)
    ) as Row[];
    return rows.map((r) => ({
      sessionId: String(r.session_id),
      appId: (r.app_id as string) ?? null,
      at: String(r.at),
      title: String(r.title),
      tokens: Number(r.tokens),
      budget: Number(r.budget),
      items: JSON.parse(String(r.items)),
      leftOut: JSON.parse(String(r.left_out)),
    }));
  }

  // ---------- spend ----------

  addSpend(input: {
    appId: string | null;
    provider: string;
    model: string;
    freshTokens: number;
    cacheTokens: number;
    outputTokens: number;
    costUsd: number;
  }): void {
    const day = nowIso().slice(0, 10);
    this.db
      .prepare(
        `INSERT INTO spend_daily(day, app_id, provider, model, fresh_tokens, cache_tokens, output_tokens, cost_usd)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(day, app_id, provider, model) DO UPDATE SET fresh_tokens = fresh_tokens + excluded.fresh_tokens,
           cache_tokens = cache_tokens + excluded.cache_tokens, output_tokens = output_tokens + excluded.output_tokens,
           cost_usd = cost_usd + excluded.cost_usd`,
      )
      .run(
        day,
        input.appId ?? '',
        input.provider,
        input.model,
        input.freshTokens,
        input.cacheTokens,
        input.outputTokens,
        input.costUsd,
      );
  }

  spend(opts: { since: string; appId?: string }): SpendTotals {
    const r = this.db
      .prepare(
        `SELECT COALESCE(SUM(fresh_tokens),0) f, COALESCE(SUM(cache_tokens),0) c, COALESCE(SUM(output_tokens),0) o,
           COALESCE(SUM(cost_usd),0) usd FROM spend_daily WHERE day >= ? ${opts.appId ? 'AND app_id = ?' : ''}`,
      )
      .get(...(opts.appId ? [opts.since, opts.appId] : [opts.since])) as Row;
    return { freshTokens: Number(r.f), cacheTokens: Number(r.c), outputTokens: Number(r.o), costUsd: Number(r.usd) };
  }

  spendByModel(since: string): (SpendTotals & { provider: string; model: string })[] {
    return (
      this.db
        .prepare(
          `SELECT provider, model, SUM(fresh_tokens) f, SUM(cache_tokens) c, SUM(output_tokens) o, SUM(cost_usd) usd
           FROM spend_daily WHERE day >= ? GROUP BY provider, model ORDER BY usd DESC`,
        )
        .all(since) as Row[]
    ).map((r) => ({
      provider: String(r.provider),
      model: String(r.model),
      freshTokens: Number(r.f),
      cacheTokens: Number(r.c),
      outputTokens: Number(r.o),
      costUsd: Number(r.usd),
    }));
  }

  // ---------- needs you ----------

  openNeed(input: {
    appId: string | null;
    type: NeedsYouType;
    title: string;
    detail: string;
    secretName?: string | null;
    blocksSession?: string | null;
    link?: string | null;
  }): NeedsYou {
    const n: NeedsYou = {
      id: newId('need_'),
      appId: input.appId,
      type: input.type,
      title: input.title,
      detail: input.detail,
      secretName: input.secretName ?? null,
      blocksSession: input.blocksSession ?? null,
      link: input.link ?? null,
      status: 'open',
      snoozedUntil: null,
      createdAt: nowIso(),
    };
    this.tx(() => {
      this.db
        .prepare(
          `INSERT INTO needs_you(id, app_id, type, title, detail, secret_name, blocks_session, link, status, snoozed_until, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          n.id,
          n.appId,
          n.type,
          n.title,
          n.detail,
          n.secretName,
          n.blocksSession,
          n.link ?? null,
          n.status,
          n.snoozedUntil,
          n.createdAt,
        );
      this.event('needs.opened', n, { appId: n.appId, subject: n.id });
    });
    return n;
  }

  needs(includeResolved = false): NeedsYou[] {
    const now = nowIso();
    return (
      this.db
        .prepare(
          `SELECT * FROM needs_you ${includeResolved ? '' : "WHERE status != 'resolved'"} ORDER BY created_at DESC`,
        )
        .all() as Row[]
    )
      .map((r) => ({
        id: String(r.id),
        appId: (r.app_id as string) ?? null,
        type: r.type as NeedsYouType,
        title: String(r.title),
        detail: String(r.detail),
        secretName: (r.secret_name as string) ?? null,
        blocksSession: (r.blocks_session as string) ?? null,
        link: (r.link as string) ?? null,
        status: r.status as NeedsYou['status'],
        snoozedUntil: (r.snoozed_until as string) ?? null,
        createdAt: String(r.created_at),
      }))
      .map((n) =>
        n.status === 'snoozed' && n.snoozedUntil && n.snoozedUntil <= now ? { ...n, status: 'open' as const } : n,
      );
  }

  need(id: string): NeedsYou | undefined {
    return this.needs(true).find((n) => n.id === id);
  }

  resolveNeed(id: string, note: string): void {
    this.tx(() => {
      this.db.prepare("UPDATE needs_you SET status = 'resolved' WHERE id = ?").run(id);
      this.event('needs.resolved', { id, note }, { subject: id });
    });
  }

  snoozeNeed(id: string, until: string): void {
    this.tx(() => {
      this.db.prepare("UPDATE needs_you SET status = 'snoozed', snoozed_until = ? WHERE id = ?").run(until, id);
      this.event('needs.snoozed', { id, until }, { subject: id });
    });
  }

  // ---------- notifications ----------

  notify(input: { appId?: string | null; source: string; text: string; link?: string | null }): Notification {
    const n: Notification = {
      id: newId('ntf_'),
      at: nowIso(),
      appId: input.appId ?? null,
      source: input.source,
      text: input.text,
      read: false,
      link: input.link ?? (input.appId ? `/apps/${input.appId}` : null),
    };
    this.db
      .prepare('INSERT INTO notifications(id, at, app_id, source, text, read, link) VALUES (?, ?, ?, ?, ?, 0, ?)')
      .run(n.id, n.at, n.appId, n.source, n.text, n.link ?? null);
    for (const fn of this.notifyListeners)
      try {
        fn(n);
      } catch {
        /* a listener never breaks the caller */
      }
    return n;
  }

  private notifyListeners = new Set<(n: Notification) => void>();
  /** Called for every new notification (desktop alerts, live feed). Returns an unsubscribe function. */
  onNotify(fn: (n: Notification) => void): () => void {
    this.notifyListeners.add(fn);
    return () => this.notifyListeners.delete(fn);
  }

  notifications(limit = 50): Notification[] {
    return (this.db.prepare('SELECT * FROM notifications ORDER BY at DESC, rowid DESC LIMIT ?').all(limit) as Row[]).map((r) => ({
      id: String(r.id),
      at: String(r.at),
      appId: (r.app_id as string) ?? null,
      source: String(r.source),
      text: String(r.text),
      read: Number(r.read) === 1,
      link: (r.link as string) ?? (r.app_id ? `/apps/${r.app_id}` : null),
    }));
  }

  markAllRead(): void {
    this.db.prepare('UPDATE notifications SET read = 1 WHERE read = 0').run();
  }

  markRead(id: string): void {
    this.db.prepare('UPDATE notifications SET read = 1 WHERE id = ?').run(id);
  }
}
