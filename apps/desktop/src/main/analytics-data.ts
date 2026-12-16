/**
 * App analytics and admin config: the SQL Shipwright sends (read-only, schema-qualified, identifiers checked), the
 * config write guard, and small read-only clients for RevenueCat and Microsoft Clarity. Pure or fetch-injected, so the
 * tests run against fakes. The tRPC procedures are in ./analyticsapi.
 */
import type { ConfigKey, ConfigType } from './admin';
import { coerce } from './admin';
import { assertConfigUpsert, type Panel, type SupabaseApi, settle } from './backend-supabase';

export const ENVS = ['development', 'production'] as const;
export type Env = (typeof ENVS)[number];

const IDENT = /^[a-z_][a-z0-9_]{0,62}$/;
const EVENT = /^[a-z][a-z0-9_]{0,63}$/;
/** `public."name"`, or a throw for anything that isn't a plain lowercase identifier. */
export function tableRef(name: string): string {
  if (!IDENT.test(name)) throw new Error(`Not a table name: ${name}`);
  return `public."${name}"`;
}
const lit = (s: string) => `'${s.replace(/'/g, "''")}'`;

/** Tables Shipwright adds for the admin module: not "entities" of the app. */
export const INTERNAL_TABLES = new Set(['app_config', 'admin_audit_log', 'analytics_events', 'schema_migrations']);

export const ANALYTICS_SQL = {
  /** Totals, active users from last sign-in, and a D1/D7 return rate (came back at least N days after signing up). */
  users: `select count(*)::int as total,
 count(*) filter (where created_at > pg_catalog.now() - interval '30 days')::int as new30,
 count(*) filter (where last_sign_in_at > pg_catalog.now() - interval '1 day')::int as dau,
 count(*) filter (where last_sign_in_at > pg_catalog.now() - interval '7 days')::int as wau,
 count(*) filter (where last_sign_in_at > pg_catalog.now() - interval '30 days')::int as mau,
 count(*) filter (where created_at < pg_catalog.now() - interval '1 day')::int as d1_base,
 count(*) filter (where created_at < pg_catalog.now() - interval '1 day' and last_sign_in_at >= created_at + interval '1 day')::int as d1_kept,
 count(*) filter (where created_at < pg_catalog.now() - interval '7 days')::int as d7_base,
 count(*) filter (where created_at < pg_catalog.now() - interval '7 days' and last_sign_in_at >= created_at + interval '7 days')::int as d7_kept
 from auth.users`,
  /** Public tables on the remote, and whether each has created_at (for growth). */
  tables: `select c.relname as name, exists (select 1 from pg_catalog.pg_attribute a where a.attrelid = c.oid and a.attname = 'created_at' and not a.attisdropped) as created_at
 from pg_catalog.pg_class c join pg_catalog.pg_namespace n on n.oid = c.relnamespace
 where n.nspname = 'public' and c.relkind in ('r', 'p') order by 1`,
  config: 'select key, env, value, updated_at, updated_by from public.app_config order by key, env',
};

/** Row count, and rows added in 30 days when the table has created_at; one query for every entity. */
export function entitySql(entities: { name: string; createdAt: boolean }[]): string | null {
  if (!entities.length) return null;
  return entities
    .map(
      (e) =>
        `select ${lit(e.name)} as name, count(*)::int as rows, ${
          e.createdAt ? `count(*) filter (where created_at > pg_catalog.now() - interval '30 days')::int` : 'null::int'
        } as new30 from ${tableRef(e.name)}`,
    )
    .join(' union all ');
}

/** Rows added per day over 30 days, per entity with created_at. */
export function growthSql(entities: string[]): string | null {
  if (!entities.length) return null;
  return `select name, day, n from (${entities
    .map(
      (e) =>
        `select ${lit(e)} as name, pg_catalog.date_trunc('day', created_at)::date as day, count(*)::int as n from ${tableRef(e)} where created_at > pg_catalog.now() - interval '30 days' group by 2`,
    )
    .join(' union all ')}) g order by day, name`;
}

/** Distinct users and event counts per event name over `days` (from public.analytics_events). */
export function eventsSql(names: string[] | null, days = 30): string {
  const d = Math.max(1, Math.min(365, Math.round(days)));
  const only = names?.filter((n) => EVENT.test(n)) ?? null;
  return `select name, count(distinct user_id)::int as users, count(*)::int as events from public.analytics_events
 where created_at > pg_catalog.now() - interval '${d} days'${only ? ` and name in (${only.map(lit).join(', ') || "''"})` : ''}
 group by name order by events desc limit 200`;
}

export interface UserStats {
  total: number;
  new30: number;
  dau: number;
  wau: number;
  mau: number;
  /** Share of users who came back at least a day (a week) after signing up; null when nobody is old enough. */
  d1: number | null;
  d7: number | null;
}
const num = (v: unknown) => (v == null ? 0 : Number(v));
export function toUserStats(r: Record<string, unknown> | undefined): UserStats {
  const rate = (kept: unknown, base: unknown) => (num(base) > 0 ? num(kept) / num(base) : null);
  return {
    total: num(r?.total),
    new30: num(r?.new30),
    dau: num(r?.dau),
    wau: num(r?.wau),
    mau: num(r?.mau),
    d1: rate(r?.d1_kept, r?.d1_base),
    d7: rate(r?.d7_kept, r?.d7_base),
  };
}

export interface FunnelStep {
  name: string;
  users: number;
  /** Of the previous step (null for the first). */
  rate: number | null;
}
/** A funnel from per-event distinct users; a step without data counts 0. */
export function funnelOf(steps: string[], byEvent: Map<string, number>): FunnelStep[] {
  return steps.map((name, i) => {
    const users = byEvent.get(name) ?? 0;
    const prev = i ? (byEvent.get(steps[i - 1]!) ?? 0) : 0;
    return { name, users, rate: i ? (prev ? users / prev : null) : null };
  });
}

/**
 * Everything the Analytics tab shows from a Supabase project, each panel on its own. Entities are the app's main
 * tables (from the admin plan or the schema), checked against the remote first so a missing table never fails the
 * whole query.
 */
export async function supabaseAnalytics(
  api: SupabaseApi,
  ref: string,
  input: { entities: string[]; events: string[] },
) {
  const tables = await settle(api.query<{ name: string; created_at: boolean }>(ref, ANALYTICS_SQL.tables));
  const remote = new Map((tables.ok ? tables.data : []).map((t) => [t.name, !!t.created_at]));
  const wanted = (input.entities.length ? input.entities : [...remote.keys()].filter((n) => !INTERNAL_TABLES.has(n)))
    .filter((n) => remote.has(n) && IDENT.test(n))
    .slice(0, 12);
  const ent = entitySql(wanted.map((name) => ({ name, createdAt: !!remote.get(name) })));
  const grow = growthSql(wanted.filter((n) => remote.get(n)).slice(0, 4));
  const hasEvents = remote.has('analytics_events');
  const none = <T>(why: string): Promise<Panel<T>> => Promise.resolve({ ok: false, error: why });
  const [users, entities, growth, events, apiCounts] = await Promise.all([
    settle(api.query(ref, ANALYTICS_SQL.users).then((r) => toUserStats(r[0]))),
    ent
      ? settle(api.query<{ name: string; rows: number; new30: number | null }>(ref, ent))
      : none<{ name: string; rows: number; new30: number | null }[]>(
          tables.ok ? 'None of the app’s tables are on the project yet' : tables.error,
        ),
    grow
      ? settle(api.query<{ name: string; day: string; n: number }>(ref, grow))
      : none<{ name: string; day: string; n: number }[]>('No table with created_at yet'),
    hasEvents
      ? settle(api.query<{ name: string; users: number; events: number }>(ref, eventsSql(null)))
      : none<{ name: string; users: number; events: number }[]>(
          tables.ok
            ? 'No public.analytics_events table yet: the admin module creates it and P5 logs the events'
            : tables.error,
        ),
    settle(api.apiCounts(ref, '7day')),
  ]);
  return {
    users,
    entities: entities.ok
      ? {
          ok: true as const,
          data: entities.data.map((e) => ({
            name: e.name,
            rows: num(e.rows),
            new30: e.new30 == null ? null : num(e.new30),
          })),
        }
      : entities,
    growth: growth.ok
      ? {
          ok: true as const,
          data: growth.data.map((g) => ({ name: g.name, day: String(g.day).slice(0, 10), n: num(g.n) })),
        }
      : growth,
    events: events.ok
      ? {
          ok: true as const,
          data: events.data.map((e) => ({ name: e.name, users: num(e.users), events: num(e.events) })),
        }
      : events,
    requests: apiCounts.ok
      ? {
          ok: true as const,
          data: (apiCounts.data.result ?? []).reduce(
            (a, c) =>
              a +
              num(c.total_rest_requests) +
              num(c.total_auth_requests) +
              num(c.total_storage_requests) +
              num(c.total_realtime_requests),
            0,
          ),
        }
      : apiCounts,
  };
}
export type SupabaseAnalytics = Awaited<ReturnType<typeof supabaseAnalytics>>;

// ---------- config ----------

export interface ConfigWrite {
  key: string;
  env: Env;
  /** As typed in the panel; coerced to the key's type. */
  value: string;
  /** Must be literally true: the panel's confirm. */
  confirm: boolean;
}

/** The value as JSON for the key's type, or a throw saying why it can't be written. */
export function assertConfigWrite(
  declared: ConfigKey[],
  input: ConfigWrite,
): { key: string; env: Env; json: string; type: ConfigType } {
  if (input.confirm !== true) throw new Error('Confirm the change first: config is read-only until you do');
  if (!ENVS.includes(input.env)) throw new Error('Pick development or production');
  const k = declared.find((x) => x.key === input.key);
  if (!k) throw new Error(`${input.key} is not declared by any module contract`);
  if (input.value.length > 4000 || input.value.includes('\u0000')) throw new Error('That value is too long');
  const v = coerce(k.type, input.value);
  if (v === null && input.value.trim() !== 'null')
    throw new Error(
      `${k.key} takes ${{ bool: 'true or false', int: 'a whole number', number: 'a number', json: 'valid JSON', string: 'text' }[k.type]}`,
    );
  const json = k.type === 'json' ? JSON.stringify(JSON.parse(String(v ?? 'null'))) : JSON.stringify(v);
  return { key: k.key, env: input.env, json, type: k.type };
}

/** The upsert for one config row: exactly the shape ./backend-supabase CONFIG_UPSERT allows. */
export function configWriteSql(w: { key: string; env: Env; json: string }): string {
  const sql = `insert into public.app_config (key, env, value, updated_by, updated_at) values (${lit(w.key)}, ${lit(w.env)}, ${lit(w.json)}::jsonb, 'shipwright', pg_catalog.now()) on conflict (key, env) do update set value = excluded.value, updated_by = excluded.updated_by, updated_at = excluded.updated_at returning key, env, value`;
  assertConfigUpsert(sql);
  return sql;
}

export interface ConfigRow {
  key: string;
  env: Env;
  value: unknown;
  updatedAt: string | null;
  updatedBy: string | null;
}
export const toConfigRows = (rows: Record<string, unknown>[]): ConfigRow[] =>
  rows
    .filter((r) => ENVS.includes(r.env as Env))
    .map((r) => ({
      key: String(r.key),
      env: r.env as Env,
      value: r.value ?? null,
      updatedAt: r.updated_at ? String(r.updated_at) : null,
      updatedBy: r.updated_by ? String(r.updated_by) : null,
    }));

// ---------- RevenueCat and Clarity (read-only) ----------

type Fetch = (
  url: string,
  init?: { headers?: Record<string, string>; signal?: AbortSignal },
) => Promise<{ ok: boolean; status: number; json(): Promise<unknown> }>;

const get = async (f: Fetch, url: string, token: string): Promise<unknown> => {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 15_000);
  try {
    const res = await f(url, {
      headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
      signal: ctrl.signal,
    });
    if (!res.ok)
      throw new Error(
        res.status === 401 || res.status === 403
          ? 'The key was rejected'
          : res.status === 429
            ? 'Rate limited; try again later'
            : `Answered ${res.status}`,
      );
    return await res.json();
  } finally {
    clearTimeout(timer);
  }
};

export const REVENUECAT_API = 'https://api.revenuecat.com';
export interface Revenue {
  mrr: number | null;
  revenue28d: number | null;
  activeSubscriptions: number | null;
  activeTrials: number | null;
  newCustomers28d: number | null;
  activeUsers28d: number | null;
}
/** GET /v2/projects/{id}/metrics/overview (a v2 secret key with charts_metrics:overview:read). */
export async function revenueCatOverview(
  f: Fetch,
  token: string,
  projectId: string,
  base = REVENUECAT_API,
): Promise<Revenue> {
  if (!/^[\w-]{3,64}$/.test(projectId)) throw new Error('A RevenueCat project id looks like proj1a2b3c4d');
  const body = (await get(
    f,
    `${base.replace(/\/$/, '')}/v2/projects/${encodeURIComponent(projectId)}/metrics/overview`,
    token,
  )) as {
    metrics?: { id: string; value: number }[];
  };
  const m = new Map((body.metrics ?? []).map((x) => [x.id, Number(x.value)]));
  const v = (id: string) => (m.has(id) && Number.isFinite(m.get(id)) ? (m.get(id) as number) : null);
  return {
    mrr: v('mrr'),
    revenue28d: v('revenue'),
    activeSubscriptions: v('active_subscriptions'),
    activeTrials: v('active_trials'),
    newCustomers28d: v('new_customers'),
    activeUsers28d: v('active_users'),
  };
}

export const CLARITY_API = 'https://www.clarity.ms';
export interface ClaritySignals {
  sessions: number | null;
  users: number | null;
  rageClicks: number | null;
  deadClicks: number | null;
  quickBacks: number | null;
  scrollDepth: number | null;
}
/** GET /export-data/api/v1/project-live-insights (last 1–3 days; Clarity allows 10 calls a day per project). */
export async function clarityInsights(f: Fetch, token: string, days = 3, base = CLARITY_API): Promise<ClaritySignals> {
  const body = (await get(
    f,
    `${base.replace(/\/$/, '')}/export-data/api/v1/project-live-insights?numOfDays=${Math.max(1, Math.min(3, days))}`,
    token,
  )) as { metricName?: string; information?: Record<string, unknown>[] }[];
  const metric = (name: string) =>
    Array.isArray(body) ? body.find((x) => x.metricName === name)?.information : undefined;
  const sum = (name: string, field: string) => {
    const info = metric(name);
    if (!info?.length) return null;
    return info.reduce((a, r) => a + (Number(r[field]) || 0), 0);
  };
  const avg = (name: string, field: string) => {
    const info = metric(name)?.filter((r) => r[field] != null);
    if (!info?.length) return null;
    return info.reduce((a, r) => a + (Number(r[field]) || 0), 0) / info.length;
  };
  return {
    sessions: sum('Traffic', 'totalSessionCount'),
    users: sum('Traffic', 'distinctUserCount'),
    rageClicks: sum('RageClickCount', 'subTotal'),
    deadClicks: sum('DeadClickCount', 'subTotal'),
    quickBacks: sum('QuickbackClick', 'subTotal'),
    scrollDepth: avg('ScrollDepth', 'averageScrollDepth'),
  };
}
