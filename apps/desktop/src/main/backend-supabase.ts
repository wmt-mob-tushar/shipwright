/**
 * Read-only client for the Supabase Management API (https://api.supabase.com/api/v1), used by Workspace › Supabase.
 * Endpoints checked against the published OpenAPI spec (api.supabase.com/api/v1-json):
 *   GET  /v1/projects/{ref}                                  project (status, region, database host and version)
 *   GET  /v1/projects/{ref}/health?services=…                service health
 *   GET  /v1/projects/{ref}/advisors/{security|performance}  lints
 *   GET  /v1/projects/{ref}/analytics/endpoints/usage.api-counts?interval=…
 *   GET  /v1/projects/{ref}/analytics/endpoints/logs?sql=…&iso_timestamp_start=…&iso_timestamp_end=…
 *   GET  /v1/projects/{ref}/storage/buckets, /functions
 *   POST /v1/projects/{ref}/database/query/read-only         SQL as supabase_read_only_user
 *   POST /v1/projects/{ref}/database/query                   only `configUpsert`: one row of public.app_config
 * Nothing else writes: SQL goes to the read-only endpoint, and only SELECT/WITH statements are sent. The one write is
 * the Admin & config panel's upsert, sent only after an explicit confirm and only in the exact shape below.
 */
import type { Schema } from './backend-schema';

export const SUPABASE_API = 'https://api.supabase.com';
export const PROJECT_REF = /^[a-z]{20}$/;

type Fetch = (
  url: string,
  init?: { method?: string; headers?: Record<string, string>; body?: string; signal?: AbortSignal },
) => Promise<{
  ok: boolean;
  status: number;
  json(): Promise<unknown>;
  text(): Promise<string>;
}>;

export class SupabaseApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

/** Refuses anything but a single SELECT / WITH … SELECT (defence in depth on top of the read-only role). */
export function assertReadOnly(sql: string): void {
  const s = sql.trim().replace(/;\s*$/, '');
  if (!/^(select|with)\b/i.test(s) || s.includes(';'))
    throw new Error('Only a single SELECT query can be sent to the read-only endpoint');
  if (
    /\b(insert|update|delete|drop|alter|truncate|grant|revoke|create|comment\s+on|copy|vacuum)\b/i.test(
      s.replace(/'[^']*'/g, ''),
    )
  )
    throw new Error('The query contains a write keyword');
}

/** The only write SQL Shipwright sends: one upsert of one public.app_config row (see ./analytics-data configWriteSql). */
export const CONFIG_UPSERT =
  /^insert into public\.app_config \(key, env, value, updated_by, updated_at\) values \('[a-z][a-z0-9_.]{0,63}', '(development|production)', '(?:[^']|'')*'::jsonb, 'shipwright', pg_catalog\.now\(\)\) on conflict \(key, env\) do update set value = excluded\.value, updated_by = excluded\.updated_by, updated_at = excluded\.updated_at returning key, env, value$/;
export function assertConfigUpsert(sql: string): void {
  if (!CONFIG_UPSERT.test(sql)) throw new Error('Only a single app_config upsert can be written');
}

export function supabaseApi(opts: { token: string; base?: string; fetch?: Fetch; timeoutMs?: number }) {
  const base = (opts.base ?? SUPABASE_API).replace(/\/$/, '');
  const f: Fetch = opts.fetch ?? (globalThis.fetch as unknown as Fetch);
  const call = async <T>(path: string, init: { method?: string; body?: unknown } = {}): Promise<T> => {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), opts.timeoutMs ?? 20_000);
    try {
      const res = await f(`${base}${path}`, {
        method: init.method ?? 'GET',
        headers: {
          Authorization: `Bearer ${opts.token}`,
          Accept: 'application/json',
          ...(init.body ? { 'Content-Type': 'application/json' } : {}),
        },
        body: init.body ? JSON.stringify(init.body) : undefined,
        signal: ctrl.signal,
      });
      if (!res.ok) {
        let detail = '';
        try {
          detail = (await res.text()).slice(0, 300);
        } catch {
          /* no body */
        }
        const why =
          res.status === 401
            ? 'The access token was rejected'
            : res.status === 403
              ? 'The token has no access to this project'
              : res.status === 404
                ? 'Not found (check the project ref)'
                : res.status === 429
                  ? 'Rate limited by Supabase; try again in a minute'
                  : `Supabase answered ${res.status}`;
        throw new SupabaseApiError(`${why}${detail && res.status >= 500 ? `: ${detail}` : ''}`, res.status);
      }
      return (await res.json()) as T;
    } catch (e) {
      if (e instanceof SupabaseApiError) throw e;
      throw new SupabaseApiError(
        (e as Error).name === 'AbortError' ? 'Supabase did not answer in time' : (e as Error).message,
        0,
      );
    } finally {
      clearTimeout(timer);
    }
  };
  const ref = (r: string) => {
    if (!PROJECT_REF.test(r)) throw new SupabaseApiError('A project ref is 20 lowercase letters', 400);
    return encodeURIComponent(r);
  };
  const api = {
    project: async (r: string) =>
      call<{
        id: string;
        ref: string;
        name: string;
        region: string;
        status: string;
        created_at: string;
        database?: { host?: string; version?: string; postgres_engine?: string };
      }>(`/v1/projects/${ref(r)}`),
    health: async (r: string) =>
      call<{ name: string; status: string; healthy?: boolean; error?: string }[]>(
        `/v1/projects/${ref(r)}/health?services=auth,db,rest,realtime,storage`,
      ),
    advisors: async (r: string, kind: 'security' | 'performance') =>
      call<{ lints: Lint[] }>(`/v1/projects/${ref(r)}/advisors/${kind}`),
    apiCounts: async (r: string, interval: '1hr' | '1day' | '7day' = '7day') =>
      call<{ result?: ApiCount[]; error?: unknown }>(
        `/v1/projects/${ref(r)}/analytics/endpoints/usage.api-counts?interval=${interval}`,
      ),
    buckets: async (r: string) =>
      call<{ id: string; name: string; public: boolean; created_at: string }[]>(
        `/v1/projects/${ref(r)}/storage/buckets`,
      ),
    functions: async (r: string) =>
      call<
        {
          id: string;
          slug: string;
          name: string;
          status: string;
          version: number;
          updated_at: number | string;
          verify_jwt?: boolean;
        }[]
      >(`/v1/projects/${ref(r)}/functions`),
    /** Recent edge (API gateway) logs; the range must be at most 24 hours. */
    logs: async (r: string, minutes = 60) => {
      const end = new Date();
      const start = new Date(end.getTime() - Math.min(minutes, 24 * 60) * 60_000);
      const sql = 'select timestamp, event_message from edge_logs order by timestamp desc limit 40';
      const q = new URLSearchParams({
        sql,
        iso_timestamp_start: start.toISOString(),
        iso_timestamp_end: end.toISOString(),
      });
      return call<{ result?: { timestamp: number | string; event_message: string }[]; error?: unknown }>(
        `/v1/projects/${ref(r)}/analytics/endpoints/logs?${q}`,
      );
    },
    /** Every project the token can see (GET /v1/projects). */
    projects: async () => call<ProjectSummary[]>('/v1/projects'),
    organizations: async () => call<{ id: string; slug?: string; name: string }[]>('/v1/organizations'),
    /** POST /v1/projects. Creates (and may bill for) a project: only ever called after an explicit confirm. */
    createProject: async (input: CreateProjectInput, dbPass: string) => {
      const c = createProjectCall(input, base, dbPass);
      return call<ProjectSummary>(c.path, { method: 'POST', body: c.body });
    },
    /** Writes one config row (Admin & config, after the confirm). Anything but the exact upsert is refused. */
    configUpsert: async (r: string, sql: string) => {
      assertConfigUpsert(sql);
      return call<Record<string, unknown>[]>(`/v1/projects/${ref(r)}/database/query`, {
        method: 'POST',
        body: { query: sql },
      });
    },
    query: async <T = Record<string, unknown>>(r: string, sql: string) => {
      assertReadOnly(sql);
      return call<T[]>(`/v1/projects/${ref(r)}/database/query/read-only`, { method: 'POST', body: { query: sql } });
    },
  };
  return api;
}
export type SupabaseApi = ReturnType<typeof supabaseApi>;

export interface ProjectSummary {
  id: string;
  ref: string;
  name: string;
  region: string;
  status: string;
  organization_id?: string;
  organization_slug?: string;
  created_at?: string;
}
export interface CreateProjectInput {
  name: string;
  organizationSlug: string;
  region: string;
}
/** Region codes POST /v1/projects accepts (region_selection.type = specific), from the OpenAPI spec. */
export const REGIONS = [
  'us-east-1',
  'us-east-2',
  'us-west-1',
  'us-west-2',
  'ca-central-1',
  'sa-east-1',
  'eu-west-1',
  'eu-west-2',
  'eu-west-3',
  'eu-north-1',
  'eu-central-1',
  'eu-central-2',
  'ap-south-1',
  'ap-east-1',
  'ap-southeast-1',
  'ap-southeast-2',
  'ap-northeast-1',
  'ap-northeast-2',
] as const;

/**
 * The exact request that creates a project. The preview shows it with the database password masked; the real call
 * sends a generated one, which is kept in the OS keychain.
 */
export function createProjectCall(input: CreateProjectInput, base = SUPABASE_API, dbPass = '••••••••') {
  const body = {
    name: input.name,
    organization_slug: input.organizationSlug,
    db_pass: dbPass,
    region_selection: { type: 'specific', code: input.region },
  };
  return { method: 'POST' as const, path: '/v1/projects', url: `${base.replace(/\/$/, '')}/v1/projects`, body };
}

export interface Lint {
  name: string;
  title: string;
  level: 'ERROR' | 'WARN' | 'INFO';
  categories?: string[];
  description?: string;
  detail?: string;
  remediation?: string;
  metadata?: { schema?: string; name?: string; type?: string; entity?: string } | null;
  cache_key?: string;
}
export interface ApiCount {
  timestamp: string;
  total_auth_requests: number;
  total_realtime_requests: number;
  total_rest_requests: number;
  total_storage_requests: number;
}

// Every entity schema-qualified: the read-only endpoint requires it.
export const SQL = {
  stats: `select pg_catalog.pg_database_size(pg_catalog.current_database())::bigint as db_bytes,
 (select count(*)::int from auth.users) as users,
 (select count(*)::int from auth.users where last_sign_in_at > pg_catalog.now() - interval '30 days') as mau,
 (select coalesce(sum((metadata->>'size')::bigint), 0)::bigint from storage.objects) as storage_bytes,
 (select count(*)::int from storage.objects) as objects`,
  signups: `select pg_catalog.date_trunc('day', created_at)::date as day, count(*)::int as n from auth.users
 where created_at > pg_catalog.now() - interval '30 days' group by 1 order by 1`,
  tableSizes: `select c.relname as name, pg_catalog.pg_total_relation_size(c.oid)::bigint as bytes, c.reltuples::bigint as rows
 from pg_catalog.pg_class c join pg_catalog.pg_namespace n on n.oid = c.relnamespace
 where n.nspname = 'public' and c.relkind in ('r', 'p') order by 2 desc limit 12`,
  schema: `select c.relname as name, c.relrowsecurity as rls,
 (select pg_catalog.json_agg(pg_catalog.json_build_object('name', a.attname, 'type', pg_catalog.format_type(a.atttypid, a.atttypmod)) order by a.attnum)
   from pg_catalog.pg_attribute a where a.attrelid = c.oid and a.attnum > 0 and not a.attisdropped) as columns,
 (select pg_catalog.json_agg(p.polname order by p.polname) from pg_catalog.pg_policy p where p.polrelid = c.oid) as policies
 from pg_catalog.pg_class c join pg_catalog.pg_namespace n on n.oid = c.relnamespace
 where n.nspname = 'public' and c.relkind in ('r', 'p') order by 1`,
};

export interface RemoteTable {
  name: string;
  rls: boolean;
  columns: { name: string; type: string }[] | null;
  policies: string[] | null;
}
const num = (v: unknown) => (v == null ? 0 : Number(v));

export interface Stats {
  dbBytes: number;
  users: number;
  mau: number;
  storageBytes: number;
  objects: number;
}
export const toStats = (row: Record<string, unknown> | undefined): Stats => ({
  dbBytes: num(row?.db_bytes),
  users: num(row?.users),
  mau: num(row?.mau),
  storageBytes: num(row?.storage_bytes),
  objects: num(row?.objects),
});

export type Panel<T> = { ok: true; data: T } | { ok: false; error: string };
export async function settle<T>(p: Promise<T>): Promise<Panel<T>> {
  try {
    return { ok: true, data: await p };
  } catch (e) {
    return { ok: false, error: (e as Error).message };
  }
}

/** Everything the Supabase view shows for a remote project, each panel on its own so one failure doesn't blank the rest. */
export async function remoteOverview(api: SupabaseApi, ref: string, interval: '1hr' | '1day' | '7day' = '7day') {
  const [project, health, security, performance, counts, stats, signups, tableSizes, buckets, functions, logs] =
    await Promise.all([
      settle(api.project(ref)),
      settle(api.health(ref)),
      settle(api.advisors(ref, 'security')),
      settle(api.advisors(ref, 'performance')),
      settle(api.apiCounts(ref, interval)),
      settle(api.query(ref, SQL.stats).then((r) => toStats(r[0]))),
      settle(api.query<{ day: string; n: number }>(ref, SQL.signups)),
      settle(api.query<{ name: string; bytes: number; rows: number }>(ref, SQL.tableSizes)),
      settle(api.buckets(ref)),
      settle(api.functions(ref)),
      settle(api.logs(ref)),
    ]);
  return {
    project,
    health,
    advisors: {
      security: security.ok ? { ok: true as const, data: security.data.lints ?? [] } : security,
      performance: performance.ok ? { ok: true as const, data: performance.data.lints ?? [] } : performance,
    },
    apiCounts: counts.ok ? { ok: true as const, data: (counts.data.result ?? []).map(normCount) } : counts,
    stats,
    signups: signups.ok
      ? { ok: true as const, data: signups.data.map((r) => ({ day: String(r.day).slice(0, 10), n: num(r.n) })) }
      : signups,
    tableSizes: tableSizes.ok
      ? {
          ok: true as const,
          data: tableSizes.data.map((r) => ({ name: r.name, bytes: num(r.bytes), rows: Math.max(0, num(r.rows)) })),
        }
      : tableSizes,
    buckets,
    functions,
    logs: logs.ok
      ? {
          ok: true as const,
          data: (logs.data.result ?? []).map((l) => ({
            at: typeof l.timestamp === 'number' ? new Date(l.timestamp / 1000).toISOString() : String(l.timestamp),
            message: String(l.event_message ?? '').slice(0, 400),
          })),
        }
      : logs,
  };
}
export type RemoteOverview = Awaited<ReturnType<typeof remoteOverview>>;

const normCount = (c: ApiCount) => ({
  at: c.timestamp,
  rest: num(c.total_rest_requests),
  auth: num(c.total_auth_requests),
  storage: num(c.total_storage_requests),
  realtime: num(c.total_realtime_requests),
});

// ---------- diff ----------

export interface SchemaDiff {
  onlyLocal: string[];
  onlyRemote: string[];
  columns: { table: string; onlyLocal: string[]; onlyRemote: string[] }[];
  policies: { table: string; onlyLocal: string[]; onlyRemote: string[] }[];
  rls: { table: string; local: boolean; remote: boolean }[];
  same: boolean;
}

/** Tables, columns, policies and RLS that differ between the migrations and the remote public schema. */
export function diffSchema(local: Schema, remote: RemoteTable[]): SchemaDiff {
  const loc = local.tables.filter((t) => t.schema === 'public' && !t.planned);
  const l = new Map(loc.map((t) => [t.name, t]));
  const r = new Map(remote.map((t) => [t.name, t]));
  const out: SchemaDiff = {
    onlyLocal: [...l.keys()].filter((n) => !r.has(n)).sort(),
    onlyRemote: [...r.keys()].filter((n) => !l.has(n)).sort(),
    columns: [],
    policies: [],
    rls: [],
    same: true,
  };
  for (const [name, lt] of l) {
    const rt = r.get(name);
    if (!rt) continue;
    const lc = new Set(lt.columns.map((c) => c.name));
    const rc = new Set((rt.columns ?? []).map((c) => c.name));
    const cl = [...lc].filter((c) => !rc.has(c));
    const cr = [...rc].filter((c) => !lc.has(c));
    if (cl.length || cr.length) out.columns.push({ table: name, onlyLocal: cl, onlyRemote: cr });
    const lp = new Set(lt.policies.map((p) => p.name));
    const rp = new Set(rt.policies ?? []);
    const pl = [...lp].filter((p) => !rp.has(p));
    const pr = [...rp].filter((p) => !lp.has(p));
    if (pl.length || pr.length) out.policies.push({ table: name, onlyLocal: pl, onlyRemote: pr });
    if (!!lt.rlsEnabled !== !!rt.rls) out.rls.push({ table: name, local: !!lt.rlsEnabled, remote: !!rt.rls });
  }
  out.same =
    !out.onlyLocal.length && !out.onlyRemote.length && !out.columns.length && !out.policies.length && !out.rls.length;
  return out;
}
