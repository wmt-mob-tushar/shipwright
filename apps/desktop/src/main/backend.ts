/**
 * Workspace › Database and Services (tRPC `backend.*`, merged into ./api): the app's schema as an ER diagram with
 * RLS per table, where the code uses each table, and the backend's own tooling by stack: Supabase (local stack via
 * the CLI, remote project via the Management API, read-only), Docker Compose (node, laravel, python), Firebase
 * (project, rules, emulators). Local start/stop runs only on a click and streams its output. The exported
 * functions (`backendSummary`, `schemaOf`) are read-only and safe for Rivet to call.
 */
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { TRPCError } from '@trpc/server';
import { z } from 'zod';
import {
  composeServices,
  findCompose,
  firstJson,
  hint,
  parseComposeFile,
  parseComposePs,
  parseDockerInfo,
  parseSupabaseStatus,
  probe,
  readEnvExample,
  readFirebase,
  run,
  withHealth,
} from './backend-cli';
import { readSchema, SCHEMA_PATH, type Schema, tableUsage } from './backend-schema';
import {
  createProjectCall,
  diffSchema,
  PROJECT_REF,
  REGIONS,
  type RemoteTable,
  remoteOverview,
  SQL,
  supabaseApi,
  toStats,
} from './backend-supabase';
import { ptyCommand } from './cli-login';
import { SUPABASE_TOKEN, secretStore, supabaseAccount, supabaseBase, supabaseToken } from './connect-secrets';
import type { Engine } from './engine';
import { t } from './trpc';
import { watchRoot } from './workspace';

export { SUPABASE_TOKEN } from './connect-secrets';

const ACTIONS = [
  'supabase.start',
  'supabase.stop',
  'supabase.link',
  'compose.up',
  'compose.stop',
  'install.supabase',
] as const;
type Action = (typeof ACTIONS)[number];
const MAX_LINES = 600;
const ANSI = new RegExp(`${String.fromCharCode(27)}\\[[0-9;]*m`, 'g');

export interface Job {
  id: string;
  appId: string;
  action: Action;
  command: string;
  lines: string[];
  running: boolean;
  code: number | null;
  startedAt: string;
  endedAt: string | null;
}

/** The schema of an app folder, for any caller (Rivet included). */
export function schemaOf(engine: Engine, appId: string): Schema & { path: string } {
  const app = engine.store.apps().find((a) => a.id === appId);
  if (!app) throw new Error('Unknown app');
  return { ...readSchema(app.path, { backend: engine.stackOf(appId).backend }), path: app.path };
}

/** One-paragraph facts about an app's backend: stack, tables, RLS gaps, local tooling. Read-only. */
export function backendSummary(engine: Engine, appId: string) {
  const app = engine.store.apps().find((a) => a.id === appId);
  if (!app) throw new Error('Unknown app');
  const stack = engine.stackOf(appId);
  const schema = readSchema(app.path, { backend: stack.backend });
  return {
    backend: stack.backend,
    tables: schema.tables.length,
    planned: schema.tables.filter((x) => x.planned).length,
    noRls: schema.tables.filter((x) => x.rls === 'off').map((x) => x.name),
    noPolicies: schema.tables.filter((x) => x.rls === 'no-policies').map((x) => x.name),
    relations: schema.relations.length,
    sources: schema.sources.map((s) => `${s.file} (${s.kind})`),
    compose: findCompose(app.path)?.rel ?? null,
    supabaseInitialized: existsSync(join(app.path, 'supabase', 'config.toml')),
    supabaseProjectRef: engine.store.getSetting<string | null>(`app.${appId}.supabase.projectRef`, null),
  };
}

export function backendRouters(engine: Engine) {
  const { store } = engine;
  const events = new EventEmitter();
  events.setMaxListeners(100);
  const jobs = new Map<string, Job>();
  const sec = secretStore(engine);

  const appOf = (id: string) => {
    const a = store.apps().find((x) => x.id === id);
    if (!a) throw new TRPCError({ code: 'NOT_FOUND', message: 'Unknown app' });
    return a;
  };
  const bin = (name: string) => engine.resolveBin(name);

  const hasToken = () => !!supabaseToken(engine);
  /** `supabase <args> -o json` with the CLI's own sign-in, or null when the CLI isn't signed in or fails. */
  const cliJson = async <T>(args: string[]): Promise<T | null> => {
    const b = bin('supabase');
    if (!b || supabaseToken(engine)?.source !== 'cli') return null;
    const r = await run(b, [...args, '-o', 'json'], { timeoutMs: 30_000 });
    return r.code === 0 ? (firstJson(r.stdout) as T) : null;
  };
  const refKey = (appId: string) => `app.${appId}.supabase.projectRef`;
  const localKey = (appId: string) => `app.${appId}.supabase.localOnly`;
  const apiFor = () => {
    const api = supabaseAccount(engine);
    if (!api) throw new TRPCError({ code: 'PRECONDITION_FAILED', message: 'Connect your Supabase account first' });
    return api;
  };
  const bad = (e: unknown): never => {
    throw new TRPCError({ code: 'BAD_REQUEST', message: (e as Error).message });
  };
  // The account summary costs two API calls: keep it a minute.
  let accountCache: { at: number; value: Awaited<ReturnType<typeof readAccount>> } | null = null;
  const readAccount = async () => {
    const api = supabaseAccount(engine);
    if (!api)
      return { connected: false as const, organizations: [] as string[], projects: 0, error: null as string | null };
    try {
      const [projects, orgs] = await Promise.all([api.projects(), api.organizations()]);
      return {
        connected: true as const,
        organizations: orgs.map((o) => o.name),
        projects: projects.length,
        error: null,
      };
    } catch (e) {
      return { connected: true as const, organizations: [], projects: 0, error: (e as Error).message };
    }
  };
  const account = async (fresh = false) => {
    // A token saved or removed from Settings › Connections shows at once.
    const stale = !accountCache || accountCache.value.connected !== hasToken() || Date.now() - accountCache.at > 60_000;
    if (!fresh && !stale && accountCache) return accountCache.value;
    accountCache = { at: Date.now(), value: await readAccount() };
    return accountCache.value;
  };

  // Docker answers slowly when it's down; one probe per few seconds is plenty.
  let dockerCache: { at: number; value: ReturnType<typeof parseDockerInfo> } | null = null;
  const docker = async () => {
    if (dockerCache && Date.now() - dockerCache.at < 5000) return dockerCache.value;
    const b = bin('docker');
    const value = b
      ? parseDockerInfo(await run(b, ['info', '--format', '{{json .}}'], { timeoutMs: 8000 }))
      : parseDockerInfo({ code: null, stdout: '', stderr: '', timedOut: false, error: 'missing' });
    dockerCache = { at: Date.now(), value };
    return value;
  };
  const cliVersion = async (name: string) => {
    const b = bin(name);
    if (!b) return { installed: false, version: null as string | null };
    const r = await run(b, ['--version'], { timeoutMs: 8000 });
    return { installed: !r.error, version: /\d+\.\d+\.\d+/.exec(`${r.stdout} ${r.stderr}`)?.[0] ?? null };
  };

  const supabaseHint = () => hint('supabase', { hasBrew: !!bin('brew') });
  const emit = (job: Job) => events.emit(`job:${job.appId}`, job);
  const startJob = (appId: string, action: Action, projectRef?: string) => {
    const app = appOf(appId);
    const running = jobs.get(appId);
    if (running?.running) throw new TRPCError({ code: 'CONFLICT', message: `${running.command} is still running` });
    let cmd: string | null;
    let args: string[];
    let cwd = app.path;
    let timeoutMs = 15 * 60_000;
    if (action === 'install.supabase') {
      // Runs the shown install command (only ones that need no sudo or password), in the home folder.
      const h = supabaseHint();
      if (!h.runnable) throw new TRPCError({ code: 'PRECONDITION_FAILED', message: `Run it yourself: ${h.command}` });
      cmd = '/bin/sh';
      args = ['-c', h.command];
      cwd = homedir();
      timeoutMs = 5 * 60_000;
    } else if (action.startsWith('supabase.')) {
      cmd = bin('supabase');
      if (!cmd) throw new TRPCError({ code: 'PRECONDITION_FAILED', message: 'The Supabase CLI is not installed' });
      if (!existsSync(join(app.path, 'supabase', 'config.toml')))
        throw new TRPCError({ code: 'PRECONDITION_FAILED', message: 'No supabase/config.toml in the app folder' });
      if (action === 'supabase.link') {
        if (!projectRef || !PROJECT_REF.test(projectRef))
          throw new TRPCError({ code: 'BAD_REQUEST', message: 'Pick a project first' });
        args = ['link', '--project-ref', projectRef];
      } else args = [action === 'supabase.start' ? 'start' : 'stop'];
    } else {
      cmd = bin('docker');
      if (!cmd) throw new TRPCError({ code: 'PRECONDITION_FAILED', message: 'Docker is not installed' });
      const c = findCompose(app.path);
      if (!c) throw new TRPCError({ code: 'PRECONDITION_FAILED', message: 'No compose file in the app folder' });
      cwd = c.dir;
      args = action === 'compose.up' ? ['compose', 'up', '-d'] : ['compose', 'stop'];
    }
    if (action.endsWith('.stop')) timeoutMs = 3 * 60_000;
    const job: Job = {
      id: `job_${Date.now().toString(36)}`,
      appId,
      action,
      command:
        action === 'install.supabase' ? 'Install the Supabase CLI' : `${cmd.split(/[\\/]/).pop()} ${args.join(' ')}`,
      lines: [],
      running: true,
      code: null,
      startedAt: new Date().toISOString(),
      endedAt: null,
    };
    jobs.set(appId, job);
    const push = (chunk: string) => {
      for (const l of chunk.replace(/\r/g, '\n').split('\n')) if (l.trim()) job.lines.push(l.replace(ANSI, ''));
      if (job.lines.length > MAX_LINES) job.lines.splice(0, job.lines.length - MAX_LINES);
      emit(job);
    };
    const finish = (code: number | null, why?: string) => {
      if (!job.running) return;
      if (why) job.lines.push(why);
      job.running = false;
      job.code = code;
      job.endedAt = new Date().toISOString();
      dockerCache = null;
      emit(job);
    };
    // `supabase link` asks for the database password on a terminal: run it on one and skip the question (Enter).
    const tty = action === 'supabase.link' ? ptyCommand(cmd, args, process.platform, bin('script')) : { cmd, args };
    const child = spawn(tty.cmd, tty.args, {
      cwd,
      env: { ...process.env, TERM: 'dumb', NO_COLOR: '1' },
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    let answered = false;
    const timer = setTimeout(() => {
      child.kill('SIGTERM');
      finish(null, `Stopped after ${Math.round(timeoutMs / 60_000)} min without finishing.`);
    }, timeoutMs);
    const onOut = (d: Buffer) => {
      const text = String(d);
      if (action === 'supabase.link' && !answered && /database password/i.test(text)) {
        answered = true;
        child.stdin.write('\n');
      }
      push(text);
    };
    child.stdout.on('data', onOut);
    child.stderr.on('data', onOut);
    child.on('error', (e) => {
      clearTimeout(timer);
      finish(null, e.message);
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      finish(code);
    });
    emit(job);
    return job;
  };

  /** Yields each value pushed through `subscribe` until the client goes away. */
  async function* stream<T>(signal: AbortSignal | undefined, subscribe: (push: (v: T) => void) => () => void) {
    const queue: T[] = [];
    let wake: (() => void) | null = null;
    const stop = subscribe((v) => {
      queue.push(v);
      wake?.();
    });
    try {
      while (!signal?.aborted) {
        if (!queue.length)
          await new Promise<void>((r) => {
            wake = r;
            signal?.addEventListener('abort', () => r(), { once: true });
          });
        wake = null;
        // Only the newest matters (job state, a refresh tick).
        if (queue.length) yield queue.splice(0).at(-1)!;
      }
    } finally {
      stop();
    }
  }

  const At = z.object({ appId: z.string() });

  return {
    backend: t.router({
      /** Stack and what the app folder has: drives the Workspace switcher and the empty states. */
      overview: t.procedure.input(At).query(({ input }) => {
        const app = appOf(input.appId);
        const stack = engine.stackOf(input.appId);
        return {
          backend: stack.backend,
          path: app.path,
          exists: existsSync(app.path),
          hasDbDoc: existsSync(join(app.path, 'docs', '04-database.md')),
          supabaseInitialized: existsSync(join(app.path, 'supabase', 'config.toml')),
          compose: findCompose(app.path)?.rel ?? null,
          firebase: existsSync(join(app.path, 'firebase.json')) || existsSync(join(app.path, '.firebaserc')),
        };
      }),
      summary: t.procedure.input(At).query(({ input }) => backendSummary(engine, input.appId)),
      /**
       * What a Supabase app is missing to show everything: the account, the app's project, Docker, the CLI. For Home
       * (no appId: every Supabase app) and the app's Pipeline and Database view.
       */
      nudges: t.procedure.input(z.object({ appId: z.string().optional() })).query(async ({ input }) => {
        const apps = store
          .apps()
          .filter((a) => (!input.appId || a.id === input.appId) && engine.stackOf(a.id).backend === 'supabase')
          .filter((a) => store.getSetting<boolean>(localKey(a.id), false) !== true || input.appId);
        if (!apps.length) return [];
        const out: {
          kind: 'supabase-account' | 'supabase-link' | 'docker' | 'supabase-cli';
          appId: string | null;
          title: string;
          body: string;
          fix: { command: string; docs: string } | null;
        }[] = [];
        const names = apps.map((a) => a.name).join(', ');
        const local = apps.every((a) => store.getSetting<boolean>(localKey(a.id), false) === true);
        if (!hasToken() && !local)
          out.push({
            kind: 'supabase-account',
            appId: null,
            title: 'Connect Supabase',
            body: `Connect your Supabase account to pick ${apps.length === 1 ? `${names}'s project` : 'each app’s project'} and see its analytics and advisors.`,
            fix: null,
          });
        else if (input.appId && !local && !store.getSetting<string | null>(refKey(input.appId), null))
          out.push({
            kind: 'supabase-link',
            appId: input.appId,
            title: 'Pick a Supabase project',
            body: `${names} has no remote project yet. Pick one of your projects, create one, or keep it local only.`,
            fix: null,
          });
        const d = await docker();
        if (!d.running)
          out.push({
            kind: 'docker',
            appId: input.appId ?? null,
            title: d.installed ? 'Start Docker' : 'Install Docker',
            body: `${d.problem ?? 'Docker is not available'}: the local Supabase stack runs in it.`,
            fix: d.installed
              ? {
                  command:
                    process.platform === 'darwin'
                      ? 'open -a Docker'
                      : process.platform === 'win32'
                        ? 'start "" "Docker Desktop"'
                        : 'sudo systemctl start docker',
                  docs: hint('docker').docs,
                }
              : hint('docker'),
          });
        if (!bin('supabase'))
          out.push({
            kind: 'supabase-cli',
            appId: input.appId ?? null,
            title: 'Install the Supabase CLI',
            body: 'It runs migrations and the local stack for Supabase apps.',
            fix: hint('supabase'),
          });
        return out;
      }),
      schema: t.procedure.input(At).query(({ input }) => schemaOf(engine, input.appId)),
      /** Where the code uses a table (quoted name: `.from('t')`, `collection('t')`, `table('t')`). */
      usage: t.procedure
        .input(At.extend({ table: z.string().min(1).max(200) }))
        .query(({ input }) => tableUsage(appOf(input.appId).path, input.table)),
      /** Fires when a schema source changes (migrations, Prisma, Drift, rules, docs/04-database.md, compose). */
      onChange: t.procedure.input(At).subscription(async function* (opts) {
        const app = store.apps().find((a) => a.id === opts.input.appId);
        if (!app || !existsSync(app.path)) return;
        yield* stream<{ at: string; paths: string[] }>(opts.signal, (push) =>
          watchRoot(app.path, (paths) => {
            const hit = paths.filter(
              (p) =>
                SCHEMA_PATH.test(p) ||
                /(compose\.ya?ml|firebase\.json|\.firebaserc|config\.toml|\.env\.example)$/.test(p),
            );
            if (hit.length) push({ at: new Date().toISOString(), paths: hit.slice(0, 50) });
          }),
        );
      }),

      tools: t.procedure.query(async () => {
        const [d, supabase, firebase] = await Promise.all([docker(), cliVersion('supabase'), cliVersion('firebase')]);
        return {
          docker: d,
          supabase,
          firebase,
          hints: { docker: hint('docker'), supabase: supabaseHint(), firebase: hint('firebase') },
        };
      }),

      supabaseLocal: t.procedure.input(At).query(async ({ input }) => {
        const app = appOf(input.appId);
        const initialized = existsSync(join(app.path, 'supabase', 'config.toml'));
        const b = bin('supabase');
        const d = await docker();
        if (!b || !initialized || !d.running)
          return parseSupabaseStatus(
            {
              code: 1,
              stdout: '',
              stderr: d.running ? '' : 'Cannot connect to the Docker daemon',
              timedOut: false,
              error: b ? null : 'missing',
            },
            initialized,
          );
        const local = parseSupabaseStatus(
          await run(b, ['status', '-o', 'json'], { cwd: app.path, timeoutMs: 20_000 }),
          initialized,
        );
        return { ...local, services: await withHealth(local.services) };
      }),

      compose: t.procedure.input(At).query(async ({ input }) => {
        const app = appOf(input.appId);
        const c = findCompose(app.path);
        const env = readEnvExample(app.path);
        if (!c) return { file: null, services: [], env, problem: null as string | null };
        const declared = parseComposeFile(readFileSync(c.file, 'utf8'));
        const d = await docker();
        const b = bin('docker');
        if (!b || !d.running) return { file: c.rel, services: composeServices(declared, []), env, problem: d.problem };
        const r = await run(b, ['compose', 'ps', '-a', '--format', 'json'], { cwd: c.dir, timeoutMs: 15_000 });
        return {
          file: c.rel,
          services: composeServices(declared, r.code === 0 ? parseComposePs(r.stdout) : []),
          env,
          problem: r.code === 0 ? null : (r.stderr.trim().split('\n').at(-1) ?? 'docker compose ps failed'),
        };
      }),
      composeLogs: t.procedure
        .input(
          At.extend({
            service: z
              .string()
              .regex(/^[\w.-]+$/)
              .optional(),
            tail: z.number().int().min(10).max(500).default(80),
          }),
        )
        .query(async ({ input }) => {
          const app = appOf(input.appId);
          const c = findCompose(app.path);
          const b = bin('docker');
          if (!c || !b) return { lines: [] as string[] };
          const r = await run(
            b,
            ['compose', 'logs', '--no-color', '--tail', String(input.tail), ...(input.service ? [input.service] : [])],
            {
              cwd: c.dir,
              timeoutMs: 15_000,
            },
          );
          return { lines: `${r.stdout}${r.stderr}`.split('\n').filter(Boolean).slice(-input.tail) };
        }),

      firebase: t.procedure.input(At).query(async ({ input }) => {
        const info = readFirebase(appOf(input.appId).path);
        const emulators = await Promise.all(info.emulators.map(async (e) => ({ ...e, running: await probe(e.port) })));
        return { ...info, emulators };
      }),

      /** Runs a local start/stop in the app folder. Only ever called from a button. */
      run: t.procedure
        .input(At.extend({ action: z.enum(ACTIONS) }))
        .mutation(({ input }) => startJob(input.appId, input.action)),
      job: t.procedure.input(At).query(({ input }) => jobs.get(input.appId) ?? null),
      onJob: t.procedure.input(At).subscription(async function* (opts) {
        yield* stream<Job>(opts.signal, (push) => {
          const fn = (j: Job) => push({ ...j, lines: [...j.lines] });
          events.on(`job:${opts.input.appId}`, fn);
          return () => events.off(`job:${opts.input.appId}`, fn);
        });
      }),

      supabase: t.router({
        status: t.procedure.input(At).query(({ input }) => ({
          projectRef: store.getSetting<string | null>(refKey(input.appId), null),
          hasToken: hasToken(),
          source: supabaseToken(engine)?.source ?? null,
          localOnly: store.getSetting<boolean>(localKey(input.appId), false) === true,
        })),
        /** The account behind the saved token: organizations and how many projects it can see. */
        account: t.procedure.query(() => account()),
        /** Saves one personal access token for the whole Supabase account, after checking it lists projects. */
        connectAccount: t.procedure
          .input(z.object({ token: z.string().trim().min(10, 'Paste a personal access token (sbp_…)') }))
          .mutation(async ({ input }) => {
            const api = supabaseApi({ token: input.token, base: supabaseBase() });
            const projects = await api.projects().catch(bad);
            sec.set(SUPABASE_TOKEN, input.token);
            accountCache = null;
            return { projects: projects.length };
          }),
        disconnectAccount: t.procedure.mutation(() => {
          sec.delete(SUPABASE_TOKEN);
          accountCache = null;
          return true;
        }),
        projects: t.procedure.query(async () => {
          type P = {
            id?: string;
            ref?: string;
            name: string;
            region: string;
            status?: string;
            organization_id?: string;
            organization_slug?: string;
            created_at?: string;
          };
          const viaCli = await cliJson<P[]>(['projects', 'list']);
          const list =
            (Array.isArray(viaCli)
              ? viaCli.map((p) => ({ ...p, ref: p.ref ?? p.id ?? '', status: p.status ?? 'UNKNOWN' }))
              : null) ?? (await apiFor().projects().catch(bad));
          return list
            .map((p) => ({
              ref: p.ref,
              name: p.name,
              region: p.region,
              status: p.status,
              organization: p.organization_slug ?? p.organization_id ?? null,
              createdAt: p.created_at ?? null,
            }))
            .sort((a, b) => a.name.localeCompare(b.name));
        }),
        organizations: t.procedure.query(async () => {
          const viaCli = await cliJson<{ id: string; slug?: string; name: string }[]>(['orgs', 'list']);
          const orgs = Array.isArray(viaCli) ? viaCli : await apiFor().organizations().catch(bad);
          return orgs.map((o) => ({ slug: o.slug ?? o.id, name: o.name }));
        }),
        regions: t.procedure.query(() => [...REGIONS]),
        /** The exact request "Create a new project" will send (database password masked). Sends nothing. */
        createPreview: t.procedure
          .input(
            z.object({
              name: z.string().trim().min(1).max(64),
              organizationSlug: z.string().min(1),
              region: z.enum(REGIONS),
            }),
          )
          .query(({ input }) => createProjectCall(input, supabaseBase())),
        /** Creates a project on the account (it may be billed) and links it to the app. Needs `confirm: true`. */
        createProject: t.procedure
          .input(
            At.extend({
              name: z.string().trim().min(1).max(64),
              organizationSlug: z.string().min(1),
              region: z.enum(REGIONS),
              confirm: z.literal(true),
            }),
          )
          .mutation(async ({ input }) => {
            appOf(input.appId);
            const dbPass = randomBytes(24).toString('base64url');
            const project = await apiFor().createProject(input, dbPass).catch(bad);
            if (PROJECT_REF.test(project.ref)) sec.set(`SUPABASE_DB_PASSWORD_${project.ref.toUpperCase()}`, dbPass);
            store.setSetting(refKey(input.appId), project.ref);
            store.setSetting(localKey(input.appId), false);
            accountCache = null;
            return { ref: project.ref, name: project.name, status: project.status, region: project.region };
          }),
        /** Links one of the account's projects to the app (checked first). */
        link: t.procedure
          .input(
            At.extend({ projectRef: z.string().trim().regex(PROJECT_REF, 'A project ref is 20 lowercase letters') }),
          )
          .mutation(async ({ input }) => {
            appOf(input.appId);
            const app = appOf(input.appId);
            const project = await apiFor().project(input.projectRef).catch(bad);
            store.setSetting(refKey(input.appId), input.projectRef);
            store.setSetting(localKey(input.appId), false);
            // The app folder's CLI link too (supabase/.temp), when the folder is a Supabase project.
            const cliLinked = !!bin('supabase') && existsSync(join(app.path, 'supabase', 'config.toml'));
            if (cliLinked) startJob(input.appId, 'supabase.link', input.projectRef);
            return { name: project.name, region: project.region, status: project.status, cliLinked };
          }),
        unlink: t.procedure.input(At).mutation(({ input }) => {
          store.setSetting(refKey(input.appId), null);
          return true;
        }),
        /** "Use local only": no remote project; the not-connected prompts stay quiet for this app. */
        localOnly: t.procedure.input(At.extend({ on: z.boolean() })).mutation(({ input }) => {
          store.setSetting(localKey(input.appId), input.on);
          if (input.on) store.setSetting(refKey(input.appId), null);
          return input.on;
        }),
        /** Health, analytics, advisors, buckets, functions and logs; each panel can fail alone. */
        remote: t.procedure
          .input(At.extend({ interval: z.enum(['1hr', '1day', '7day']).default('7day') }))
          .query(async ({ input }) => {
            const ref = store.getSetting<string | null>(refKey(input.appId), null);
            if (!ref) throw new TRPCError({ code: 'PRECONDITION_FAILED', message: 'No Supabase project connected' });
            const overview = await remoteOverview(apiFor(), ref, input.interval);
            // Size and users over time: the API has no history for these, so each look adds a point (one per hour).
            const key = `app.${input.appId}.supabase.history`;
            let history = store.getSetting<
              { at: string; dbBytes: number; storageBytes: number; users: number; mau: number }[]
            >(key, []);
            if (overview.stats.ok) {
              const point = { at: new Date().toISOString(), ...overview.stats.data };
              const last = history.at(-1);
              if (last && Date.now() - Date.parse(last.at) < 3_600_000) history = [...history.slice(0, -1), point];
              else history = [...history, point].slice(-120);
              store.setSetting(key, history);
            }
            return { ref, ...overview, history };
          }),
        /** Migrations vs the remote public schema. */
        diff: t.procedure.input(At).query(async ({ input }) => {
          const ref = store.getSetting<string | null>(refKey(input.appId), null);
          if (!ref) throw new TRPCError({ code: 'PRECONDITION_FAILED', message: 'No Supabase project connected' });
          const rows = await apiFor().query<RemoteTable>(ref, SQL.schema);
          return diffSchema(schemaOf(engine, input.appId), rows);
        }),
        stats: t.procedure.input(At).query(async ({ input }) => {
          const ref = store.getSetting<string | null>(refKey(input.appId), null);
          if (!ref) return null;
          return toStats((await apiFor().query(ref, SQL.stats))[0]);
        }),
      }),
    }),
  };
}
