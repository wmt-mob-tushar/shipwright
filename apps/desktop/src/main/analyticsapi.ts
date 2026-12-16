/**
 * Analytics (per app and all apps) and Admin & config: tRPC `analytics.*` and `adminConfig.*`, merged into ./api.
 * Dynamic by what each app has connected: Supabase (users, entities, events through the read-only query endpoint),
 * RevenueCat, Microsoft Clarity, and the Firebase / store rows from Settings › Connections. Every source can be
 * missing; a missing one is a "Connect" row, never an error. The only write is one app_config row after a confirm.
 */
import { existsSync, readFileSync } from 'node:fs';
import { connect } from 'node:net';
import { join } from 'node:path';
import { TRPCError } from '@trpc/server';
import { z } from 'zod';
import {
  ADMIN_MD,
  ANALYTICS_JSON,
  type AnalyticsPlan,
  adminDecisionOf,
  aggregateAdmin,
  aggregateAnalytics,
  type ConfigKey,
  readContracts,
} from './admin';
import { adminBuilt, createAdminRunner } from './adminrun';
import {
  ANALYTICS_SQL,
  assertConfigWrite,
  CLARITY_API,
  type ClaritySignals,
  clarityInsights,
  configWriteSql,
  ENVS,
  funnelOf,
  INTERNAL_TABLES,
  REVENUECAT_API,
  type Revenue,
  revenueCatOverview,
  supabaseAnalytics,
  toConfigRows,
  toUserStats,
} from './analytics-data';
import { schemaOf } from './backend';
import { settle } from './backend-supabase';
import { supabaseAccount } from './connect-secrets';
import { CONNECTIONS, type ConnectionState, checkConnection, connectionCtx, registerConnection } from './connections';
import type { Engine } from './engine';
import { t } from './trpc';

export const REVENUECAT_KEY = 'REVENUECAT_API_KEY';
export const CLARITY_TOKEN = 'CLARITY_API_TOKEN';
const revenueCatBase = () => process.env.SHIPWRIGHT_REVENUECAT_API || REVENUECAT_API;
const clarityBase = () => process.env.SHIPWRIGHT_CLARITY_API || CLARITY_API;
const doFetch = (u: string, i?: { headers?: Record<string, string>; signal?: AbortSignal }) =>
  globalThis.fetch(u, i) as unknown as Promise<{ ok: boolean; status: number; json(): Promise<unknown> }>;

/** Optional rows in Settings › Connections: never blocking, "Optional · skipped" until a key is added. */
export function registerAnalyticsConnections(): void {
  if (!CONNECTIONS.some((c) => c.id === 'revenuecat'))
    registerConnection({
      id: 'revenuecat',
      label: 'RevenueCat',
      description: 'Revenue for Analytics: MRR, subscribers, trials. A read-only v2 secret key, kept in the keychain.',
      check: async (ctx) =>
        ctx.secret.has(REVENUECAT_KEY)
          ? { state: 'connected', who: 'API key saved', detail: 'Set each app’s project id in its Analytics tab' }
          : { state: 'skipped', who: null, detail: 'No API key' },
      optional: true,
      token: {
        secret: REVENUECAT_KEY,
        placeholder: 'sk_… (v2, charts_metrics:overview:read)',
        url: 'https://app.revenuecat.com/projects',
      },
    });
  if (!CONNECTIONS.some((c) => c.id === 'clarity'))
    registerConnection({
      id: 'clarity',
      label: 'Microsoft Clarity',
      description: 'Behaviour for Analytics: rage taps, dead clicks, quick backs, scroll depth (Data Export API).',
      check: async (ctx) =>
        ctx.secret.has(CLARITY_TOKEN)
          ? { state: 'connected', who: 'API token saved', detail: 'Data Export API, 10 calls a day' }
          : { state: 'skipped', who: null, detail: 'No API token' },
      optional: true,
      token: {
        secret: CLARITY_TOKEN,
        placeholder: 'Clarity Data Export token',
        url: 'https://clarity.microsoft.com/projects',
      },
    });
}

/** The analytics plan P3 wrote, else one computed from the contracts. */
export function analyticsPlanOf(appPath: string): AnalyticsPlan {
  try {
    const p = JSON.parse(readFileSync(join(appPath, ANALYTICS_JSON), 'utf8')) as AnalyticsPlan;
    if (Array.isArray(p.events) && Array.isArray(p.funnels)) return { ...p, duplicates: p.duplicates ?? [] };
  } catch {
    /* not written yet */
  }
  return aggregateAnalytics(readContracts(appPath).filter((c) => c.id !== 'admin'));
}

/** Every config key the module contracts declare (the admin module's own included). */
export const declaredConfig = (appPath: string): ConfigKey[] => aggregateAdmin(readContracts(appPath)).config;

/** `next dev -p 3001` / `vite --port 5174` in admin/package.json, else the framework default. */
export function adminDevPort(appPath: string): number | null {
  const file = join(appPath, 'admin', 'package.json');
  if (!existsSync(file)) return null;
  try {
    const pkg = JSON.parse(readFileSync(file, 'utf8')) as { scripts?: Record<string, string>; dependencies?: object };
    const dev = pkg.scripts?.dev ?? '';
    const m = /(?:-p|--port)[\s=]+(\d{2,5})/.exec(dev);
    if (m) return Number(m[1]);
    return /vite/.test(dev) ? 5173 : 3000;
  } catch {
    return null;
  }
}

const listening = (port: number) =>
  new Promise<boolean>((resolve) => {
    const s = connect({ port, host: '127.0.0.1' });
    const done = (ok: boolean) => {
      s.destroy();
      resolve(ok);
    };
    s.setTimeout(400, () => done(false));
    s.once('connect', () => done(true));
    s.once('error', () => done(false));
  });

type SourceId = 'supabase' | 'firebase' | 'revenuecat' | 'app-store-connect' | 'google-play' | 'clarity';
export interface Source {
  id: SourceId;
  label: string;
  state: ConnectionState | 'no-project';
  /** What it gives (or why it gives nothing yet). Never a secret. */
  detail: string;
  /** Numbers come from it now. */
  live: boolean;
  optional: boolean;
}

let adminRunner: ReturnType<typeof createAdminRunner> | null = null;
/** Stops every admin dev server Shipwright started (on quit). */
export const stopAdminServers = () => adminRunner?.stopAll();

export function analyticsRouters(engine: Engine) {
  const { store } = engine;
  adminRunner ??= createAdminRunner({ resolveBin: (n) => engine.resolveBin(n), listening });
  const runner = adminRunner;
  registerAnalyticsConnections();
  const ctx = connectionCtx(engine);
  const appOf = (id: string) => {
    const a = store.apps().find((x) => x.id === id);
    if (!a) throw new TRPCError({ code: 'NOT_FOUND', message: 'Unknown app' });
    return a;
  };
  const refOf = (appId: string) => store.getSetting<string | null>(`app.${appId}.supabase.projectRef`, null);
  const rcProject = (appId: string) => store.getSetting<string | null>(`app.${appId}.revenuecat.projectId`, null);

  // Firebase and the stores run a CLI or read the keychain: keep their rows a few minutes.
  const rowCache = new Map<string, { at: number; value: Awaited<ReturnType<typeof checkConnection>> }>();
  const row = async (id: string) => {
    const c = rowCache.get(id);
    if (c && Date.now() - c.at < 180_000) return c.value;
    const value = await checkConnection(id, ctx);
    rowCache.set(id, { at: Date.now(), value });
    return value;
  };
  const revenue = async (appId: string): Promise<{ ok: true; data: Revenue } | { ok: false; error: string } | null> => {
    const key = ctx.secret.get(REVENUECAT_KEY);
    const project = rcProject(appId);
    if (!key || !project) return null;
    return settle(revenueCatOverview(doFetch, key, project, revenueCatBase()));
  };
  // Clarity allows 10 calls a day per project: one reading per 6 hours, kept in settings.
  const clarity = async (
    appId: string,
  ): Promise<{ ok: true; data: ClaritySignals; at: string } | { ok: false; error: string } | null> => {
    const token = ctx.secret.get(CLARITY_TOKEN);
    if (!token) return null;
    const k = `app.${appId}.clarity.last`;
    const last = store.getSetting<{ at: string; data: ClaritySignals } | null>(k, null);
    if (last && Date.now() - Date.parse(last.at) < 6 * 3_600_000) return { ok: true, ...last };
    const r = await settle(clarityInsights(doFetch, token, 3, clarityBase()));
    if (!r.ok) return last ? { ok: true, ...last } : r;
    const v = { at: new Date().toISOString(), data: r.data };
    store.setSetting(k, v);
    return { ok: true, ...v };
  };

  /** Each source's row for an app: what's connected and whether its numbers are read. */
  const sources = async (appId: string): Promise<Source[]> => {
    const stack = engine.stackOf(appId);
    const sb = ctx.supabaseToken();
    const ref = refOf(appId);
    const [firebase, apple, google] = await Promise.all([
      row('firebase'),
      row('app-store-connect'),
      row('google-play'),
    ]);
    const out: Source[] = [];
    if (stack.backend === 'supabase' || ref)
      out.push({
        id: 'supabase',
        label: 'Supabase',
        state: !sb ? 'disconnected' : ref ? 'connected' : 'no-project',
        detail: !sb
          ? 'Connect your account: users, active users, tables and events'
          : ref
            ? `Users, tables and events from ${ref} (read-only)`
            : 'Pick this app’s project in Workspace › Services',
        live: !!sb && !!ref,
        optional: false,
      });
    out.push({
      id: 'firebase',
      label: 'Firebase Analytics',
      // Optional: never shown as a failure.
      state: firebase?.state === 'connected' ? 'connected' : 'skipped',
      detail:
        firebase?.state === 'connected'
          ? `Signed in as ${firebase.who}. GA4 numbers need a BigQuery export; funnels here come from the app's own events`
          : 'Optional · skipped: sign in with firebase-tools in Settings › Connections',
      live: false,
      optional: true,
    });
    const key = ctx.secret.has(REVENUECAT_KEY);
    out.push({
      id: 'revenuecat',
      label: 'RevenueCat',
      state: key ? (rcProject(appId) ? 'connected' : 'no-project') : 'skipped',
      detail: key
        ? rcProject(appId)
          ? `MRR, subscribers and trials from ${rcProject(appId)}`
          : 'Add this app’s RevenueCat project id'
        : 'Optional · skipped: add a read-only key in Settings › Connections',
      live: key && !!rcProject(appId),
      optional: true,
    });
    for (const [id, label, s] of [
      ['app-store-connect', 'App Store Connect', apple],
      ['google-play', 'Google Play Console', google],
    ] as const)
      out.push({
        id,
        label,
        state: s?.state ?? 'skipped',
        detail:
          s?.state === 'connected'
            ? 'Connected for uploads. Sales reports are not read yet: revenue comes from RevenueCat'
            : 'Optional · skipped: store keys go in an app’s Store tab',
        live: false,
        optional: true,
      });
    out.push({
      id: 'clarity',
      label: 'Microsoft Clarity',
      state: ctx.secret.has(CLARITY_TOKEN) ? 'connected' : 'skipped',
      detail: ctx.secret.has(CLARITY_TOKEN)
        ? 'Rage taps, dead clicks, quick backs, scroll depth (one reading per 6 h)'
        : 'Optional · skipped: add a Data Export token in Settings › Connections',
      live: ctx.secret.has(CLARITY_TOKEN),
      optional: true,
    });
    return out;
  };

  /** Main entities: the admin plan's, else the schema's public tables. */
  const entitiesOf = (appId: string, path: string) => {
    const plan = aggregateAdmin(readContracts(path).filter((c) => c.id !== 'admin'));
    if (plan.entities.length) return plan.entities.map((e) => e.name);
    try {
      return schemaOf(engine, appId)
        .tables.filter((x) => x.schema === 'public' && !x.planned && !INTERNAL_TABLES.has(x.name))
        .map((x) => x.name)
        .filter((n) => /^[a-z_][a-z0-9_]*$/.test(n))
        .slice(0, 12);
    } catch {
      return [];
    }
  };

  const cache = new Map<string, { at: number; value: unknown }>();
  const cached = async <T>(key: string, ms: number, fresh: boolean, make: () => Promise<T>): Promise<T> => {
    const c = cache.get(key);
    if (!fresh && c && Date.now() - c.at < ms) return c.value as T;
    const value = await make();
    cache.set(key, { at: Date.now(), value });
    return value;
  };

  const appAnalytics = async (appId: string, fresh = false) =>
    cached(`app:${appId}`, 60_000, fresh, async () => {
      const app = appOf(appId);
      const plan = analyticsPlanOf(app.path);
      const ref = refOf(appId);
      const api = supabaseAccount(engine);
      const [src, supabase, money, behaviour] = await Promise.all([
        sources(appId),
        api && ref
          ? supabaseAnalytics(api, ref, {
              entities: entitiesOf(appId, app.path),
              events: plan.events.map((e) => e.name),
            })
          : Promise.resolve(null),
        revenue(appId),
        clarity(appId),
      ]);
      const byEvent = new Map((supabase?.events.ok ? supabase.events.data : []).map((e) => [e.name, e.users]));
      const moduleOf = new Map(plan.events.map((e) => [e.name, e.module]));
      const perModule = new Map<string, { events: number; users: number }>();
      for (const e of supabase?.events.ok ? supabase.events.data : []) {
        const m = moduleOf.get(e.name) ?? 'other';
        const p = perModule.get(m) ?? { events: 0, users: 0 };
        perModule.set(m, { events: p.events + e.events, users: Math.max(p.users, e.users) });
      }
      const spend = store.spend({ since: '1970-01-01T00:00:00.000Z', appId });
      return {
        appId,
        name: app.name,
        stack: engine.stackOf(appId),
        sources: src,
        supabase,
        revenue: money,
        clarity: behaviour,
        plan: {
          events: plan.events,
          funnels: plan.funnels.map((f) => ({
            ...f,
            data: supabase?.events.ok ? funnelOf(f.steps, byEvent) : null,
          })),
        },
        perModule: [...perModule.entries()]
          .map(([module, v]) => ({ module, ...v }))
          .sort((a, b) => b.events - a.events),
        admin: { decision: adminDecisionOf(app.path), contract: existsSync(join(app.path, ADMIN_MD)) },
        buildCostUsd: spend.costUsd,
        at: new Date().toISOString(),
      };
    });

  const adminView = async (appId: string) => {
    const app = appOf(appId);
    const stack = engine.stackOf(appId);
    const keys = declaredConfig(app.path);
    const ref = refOf(appId);
    const api = supabaseAccount(engine);
    let store_: { kind: 'supabase' | 'firebase' | 'none'; state: string; detail: string } = {
      kind: 'none',
      state: 'none',
      detail: 'No backend that keeps config: values are the defaults in the contracts',
    };
    let rows: ReturnType<typeof toConfigRows> = [];
    if (stack.backend === 'supabase') {
      if (!api) store_ = { kind: 'supabase', state: 'disconnected', detail: 'Connect Supabase to read the values' };
      else if (!ref)
        store_ = { kind: 'supabase', state: 'no-project', detail: 'Pick the app’s Supabase project first' };
      else {
        const r = await settle(api.query(ref, ANALYTICS_SQL.config));
        if (r.ok) {
          rows = toConfigRows(r.data);
          store_ = { kind: 'supabase', state: 'connected', detail: `public.app_config on ${ref}` };
        } else
          store_ = {
            kind: 'supabase',
            state: 'no-table',
            detail: /does not exist|relation/i.test(r.error)
              ? 'No public.app_config table yet: the admin module’s migration creates it'
              : r.error,
          };
      }
    } else if (stack.backend === 'firebase') {
      store_ = {
        kind: 'firebase',
        state: 'read-only',
        detail: 'Values live in Firebase Remote Config: edit them in the console (keys and defaults below)',
      };
    }
    const port = adminDevPort(app.path);
    const running = port ? await listening(port) : false;
    return {
      appId,
      backend: stack.backend,
      store: store_,
      envs: ENVS,
      keys: keys.map((k) => ({
        ...k,
        values: Object.fromEntries(
          ENVS.map((env) => {
            const r = rows.find((x) => x.key === k.key && x.env === env);
            return [
              env,
              r
                ? { value: r.value, updatedAt: r.updatedAt, updatedBy: r.updatedBy, set: true }
                : { value: k.default, updatedAt: null, updatedBy: null, set: false },
            ];
          }),
        ) as Record<
          (typeof ENVS)[number],
          { value: unknown; updatedAt: string | null; updatedBy: string | null; set: boolean }
        >,
      })),
      undeclared: rows.filter((r) => !keys.some((k) => k.key === r.key)).map((r) => `${r.key} (${r.env})`),
      writable: store_.kind === 'supabase' && store_.state === 'connected',
      admin: {
        decision: adminDecisionOf(app.path),
        contract: existsSync(join(app.path, ADMIN_MD)),
        folder: existsSync(join(app.path, 'admin')),
        localUrl: port ? `http://localhost:${port}` : null,
        running,
        deployedUrl: store.getSetting<string | null>(`app.${appId}.admin.url`, null),
      },
      audit: store.getSetting<{ at: string; key: string; env: string; from: unknown; to: unknown }[]>(
        `app.${appId}.config.audit`,
        [],
      ),
    };
  };

  const At = z.object({ appId: z.string() });
  return {
    analytics: t.router({
      /** One app: sources, users, entities, funnels, per-module usage, revenue and behaviour when connected. */
      app: t.procedure
        .input(At.extend({ fresh: z.boolean().default(false) }))
        .query(({ input }) => appAnalytics(input.appId, input.fresh)),
      /** Every app side by side ("Users and money"): users, active, new, revenue, build cost. */
      overview: t.procedure
        .input(z.object({ fresh: z.boolean().default(false) }).default({ fresh: false }))
        .query(({ input }) =>
          cached('overview', 60_000, input.fresh, async () => {
            const api = supabaseAccount(engine);
            const rows = await Promise.all(
              store.apps().map(async (a) => {
                const ref = refOf(a.id);
                const [users, money] = await Promise.all([
                  api && ref ? settle(api.query(ref, ANALYTICS_SQL.users).then((r) => toUserStats(r[0]))) : null,
                  revenue(a.id),
                ]);
                return {
                  id: a.id,
                  name: a.name,
                  color: a.color,
                  status: a.status,
                  backend: engine.stackOf(a.id).backend,
                  users: users?.ok ? users.data : null,
                  usersError: users && !users.ok ? users.error : null,
                  supabase: !ref
                    ? engine.stackOf(a.id).backend === 'supabase'
                      ? 'no-project'
                      : 'none'
                    : api
                      ? 'connected'
                      : 'disconnected',
                  revenue: money?.ok ? money.data : null,
                  revenueError: money && !money.ok ? money.error : null,
                  buildCostUsd: store.spend({ since: '1970-01-01T00:00:00.000Z', appId: a.id }).costUsd,
                  admin: adminDecisionOf(a.path).needed,
                };
              }),
            );
            return {
              apps: rows,
              revenueKey: ctx.secret.has(REVENUECAT_KEY),
              clarity: ctx.secret.has(CLARITY_TOKEN),
              at: new Date().toISOString(),
            };
          }),
        ),
      /** The app's RevenueCat project (not a secret: the key stays in the keychain). */
      setRevenueCatProject: t.procedure
        .input(At.extend({ projectId: z.string().trim().max(64) }))
        .mutation(({ input }) => {
          if (input.projectId && !/^[\w-]{3,64}$/.test(input.projectId))
            throw new TRPCError({ code: 'BAD_REQUEST', message: 'A RevenueCat project id looks like proj1a2b3c4d' });
          appOf(input.appId);
          store.setSetting(`app.${input.appId}.revenuecat.projectId`, input.projectId || null);
          cache.delete(`app:${input.appId}`);
          cache.delete('overview');
          return input.projectId || null;
        }),
    }),
    adminConfig: t.router({
      /** Declared keys with their values per environment (read-only), the admin panel's links, the audit trail. */
      view: t.procedure.input(At).query(({ input }) => adminView(input.appId)),
      /** Writes one key for one environment: only with confirm: true, only declared keys, only Supabase app_config. */
      set: t.procedure
        .input(
          At.extend({
            key: z.string().min(1).max(64),
            env: z.enum(ENVS),
            value: z.string().max(4000),
            confirm: z.boolean(),
          }),
        )
        .mutation(async ({ input }) => {
          const app = appOf(input.appId);
          if (engine.stackOf(input.appId).backend !== 'supabase')
            throw new TRPCError({
              code: 'PRECONDITION_FAILED',
              message: 'Only Supabase config can be written from here',
            });
          let w: ReturnType<typeof assertConfigWrite>;
          try {
            w = assertConfigWrite(declaredConfig(app.path), input);
          } catch (e) {
            throw new TRPCError({ code: 'BAD_REQUEST', message: (e as Error).message });
          }
          const api = supabaseAccount(engine);
          const ref = refOf(input.appId);
          if (!api || !ref)
            throw new TRPCError({
              code: 'PRECONDITION_FAILED',
              message: 'Connect Supabase and pick the project first',
            });
          const before = await settle(api.query(ref, ANALYTICS_SQL.config));
          const prev = before.ok
            ? toConfigRows(before.data).find((r) => r.key === w.key && r.env === w.env)
            : undefined;
          try {
            await api.configUpsert(ref, configWriteSql(w));
          } catch (e) {
            throw new TRPCError({ code: 'BAD_REQUEST', message: (e as Error).message });
          }
          const key = `app.${input.appId}.config.audit`;
          const audit = store.getSetting<{ at: string; key: string; env: string; from: unknown; to: unknown }[]>(
            key,
            [],
          );
          store.setSetting(
            key,
            [
              {
                at: new Date().toISOString(),
                key: w.key,
                env: w.env,
                from: prev?.value ?? null,
                to: JSON.parse(w.json),
              },
              ...audit,
            ].slice(0, 100),
          );
          return { key: w.key, env: w.env, value: JSON.parse(w.json) as unknown };
        }),
      /** Whether the app has an admin panel to show: built (admin/package.json) or deployed. Drives the Admin tab. */
      has: t.procedure.input(At).query(({ input }) => {
        const app = appOf(input.appId);
        const deployed = store.getSetting<string | null>(`app.${input.appId}.admin.url`, null);
        const built = adminBuilt(app.path);
        // Shown while it is being built (the steps left), then live once built or deployed.
        const show = built || !!deployed || adminDecisionOf(app.path).needed;
        return { built, deployed: !!deployed, show };
      }),
      /** The Admin tab: where to view it (the local server it starts, or the deployed site) and its run. */
      panel: t.procedure.input(At).query(async ({ input }) => {
        const app = appOf(input.appId);
        const port = adminDevPort(app.path);
        const run = await runner.status(input.appId);
        return {
          appId: input.appId,
          built: adminBuilt(app.path),
          localUrl: port ? `http://localhost:${port}` : null,
          running: port ? await listening(port) : false,
          run,
          deployedUrl: store.getSetting<string | null>(`app.${input.appId}.admin.url`, null),
        };
      }),
      /** Starts the admin panel's dev server (installs dependencies first if needed). */
      start: t.procedure.input(At).mutation(({ input }) => {
        const app = appOf(input.appId);
        const port = adminDevPort(app.path);
        if (!port) throw new TRPCError({ code: 'PRECONDITION_FAILED', message: 'No admin panel built yet' });
        try {
          return runner.start(input.appId, app.path, port);
        } catch (e) {
          throw new TRPCError({ code: 'PRECONDITION_FAILED', message: (e as Error).message });
        }
      }),
      stop: t.procedure.input(At).mutation(({ input }) => runner.stop(input.appId)),
      /** The deployed admin panel's URL (https), shown as "Open admin panel" when the local one isn't running. */
      setUrl: t.procedure.input(At.extend({ url: z.string().trim().max(300) })).mutation(({ input }) => {
        appOf(input.appId);
        if (input.url && !/^https:\/\/[^\s]+$/.test(input.url))
          throw new TRPCError({ code: 'BAD_REQUEST', message: 'Use an https:// address' });
        store.setSetting(`app.${input.appId}.admin.url`, input.url || null);
        return input.url || null;
      }),
    }),
  };
}
