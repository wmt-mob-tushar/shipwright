import { type ChildProcessWithoutNullStreams, execFileSync, spawn } from 'node:child_process';
import { on } from 'node:events';
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { basename, join, relative, resolve, sep } from 'node:path';
import { answerAsk, latestApk } from '@shipwright/device';
import {
  type AppStack,
  crewFor,
  DEFAULT_LIBRARY,
  DEFAULT_STACK,
  installAppCrew,
  rolesForStack,
  ruleFor,
} from '@shipwright/library';
import { runChecks } from '@shipwright/machine';
import { MODELS, model, type Preset, ROUTING_ROLES, type Toggles, type Weights } from '@shipwright/router';
import { detectFormat } from '@shipwright/secrets';
import { HANDOFF_LOG, type HandoffRecord, NoCapacityError } from '@shipwright/sessions';
import {
  Effort,
  harnessOfProvider,
  lane,
  loginKindOf,
  type Notification,
  newId,
  newLoginDir,
  nowIso,
  Provider,
  providerOf,
  RoleConfig,
  type SessionRow,
} from '@shipwright/shared';
import { frontMatter, sessionTouches } from '@shipwright/vault';
import { TRPCError } from '@trpc/server';
import { BrowserWindow, dialog, shell } from 'electron';
import { z } from 'zod';
import { activityPage } from './activity';
import { activityRouters } from './activityapi';
import { adminDecisionOf, decideAdmin } from './admin';
import { analyticsRouters } from './analyticsapi';
import { backendRouters } from './backend';
import { budgetState, checkBudgetAlerts } from './budgets';
import { chatRouters } from './chatapi';
import { readChecklist, writeChecklist } from './checklist';
import { ciRouters } from './ciapi';
import { createCi } from './cicd';
import { connectionsRouters } from './connections';
import { connectorsRouters } from './connectors';
import type { ControlApi } from './control';
import { crewRouters } from './crewapi';
import { readDesign, resolveDesignFile, watchDesign } from './design';
import { devRouters } from './devapi';
import {
  askNeeds,
  deviceControl,
  labOverview,
  localDevice,
  packageOf,
  runSavedFlows,
  syncAsks,
  thumbnail,
} from './devicelab';
import { type Engine, SHIPWRIGHT_HOME } from './engine';
import { freeRouters } from './freeapi';
import { createGitHub, spawnRunner } from './github';
import { githubRouters } from './githubapi';
import { credentialStamp, isSignedIn, loginEnvVar, machineDirOf } from './harness';
import { harnessRouters } from './harnessapi';
import {
  claudeIdentity,
  codexIdentity,
  DEFAULT_LOGIN_LABELS,
  fetchChatgptWorkspaces,
  identityKey,
  identityOf,
  identityText,
  parseChatgptWorkspaces,
  planName,
  type Workspace,
} from './identity';
import { guideOf, type KeyTest, testKey } from './keyguide';
import { learnedRouters } from './learnedapi';
import { callbackUrl, parseLoginOutput } from './login-output';
import { madeBy, readUiResearch } from './madeby';
import { PREWARM_TASK } from './memory';
import { namingRouters } from './namingapi';
import { MONEY, SIGN_IN, scaffoldApp } from './newapp';
import { notifyPrefs } from './notifyprefs';
import * as ops from './ops';
import { guardSteps } from './pencilguard';
import { type AppInstruction, createPipeline, instructionsKey, type PhaseId } from './pipeline';
import { hasMac, iosStateOf, platformsFor } from './platforms';
import { providerRouters } from './providersapi';
import * as pub from './publish';
import { isAppSecretName } from './readiness';
import { readinessRouter } from './readinessapi';
import { optionalServicesNoteFor, requirementsRouters } from './requirements';
import { safeOpenPath } from './safeopen';
import { describeRole, setupRouters } from './setupapi';
import { TOKEN_DEFAULTS, type TokenSetting } from './tokens';
import { t } from './trpc';
import * as ws from './workspace';

const LIVE_STATES = ['queued', 'starting', 'running', 'pausing'];

/** Keychain names Shipwright itself reads, so Settings › Keychain can show them before they are saved. */
const KNOWN_SECRETS: [string, string][] = [
  ['FIREBASE_TOKEN', 'Firebase App Distribution (Release)'],
  ['REVENUECAT_API_KEY', 'Analytics › RevenueCat'],
  ['YOUTUBE_API_KEY', 'Ideas radar › YouTube'],
  ['CONTEXT7_API_KEY', 'Library docs for agents (Context7)'],
  ['CLARITY_API_TOKEN', 'Analytics › Clarity'],
];

export function createApi(engine: Engine) {
  const { store, router, secrets, sessions } = engine;

  const StackInput = z.object({
    mobile: z.enum(['flutter', 'react-native', 'native']).nullable(),
    backend: z.enum(['node', 'supabase', 'firebase', 'laravel', 'python', 'existing']).nullable(),
    web: z.enum(['nextjs', 'react']).nullable().default(null),
    flutterState: z.enum(['riverpod', 'wmt-bloc']).default('riverpod'),
  });

  const fail = (e: unknown): never => {
    if (e instanceof NoCapacityError)
      throw new TRPCError({ code: 'PRECONDITION_FAILED', message: e.message, cause: e });
    throw new TRPCError({ code: 'BAD_REQUEST', message: (e as Error).message });
  };

  /** Browser sign-ins in progress, by account id. */
  const logins = new Map<string, ChildProcessWithoutNullStreams>();
  const loginOut = new Map<string, string>();
  const loginDevice = new Map<string, boolean>();
  /** Credential mtime when a sign-in started: "Sign in again" finishes when it changes. */
  const loginStamp = new Map<string, number>();

  /** Installs the whole crew for an app's stack into its folder and writes .shipwright/crew.md. */
  const configureCrew = (appId: string) => {
    const app = store.apps().find((a) => a.id === appId);
    if (!app || !existsSync(app.path)) return { roles: [], skills: [], helpers: [], reused: [] as string[] };
    const stack = engine.stackOf(appId);
    // Approved shared items learned in earlier apps (and hand-added extras) join the rule-based crews.
    const reused = new Set<string>();
    const { woken } = rolesForStack(stack, {
      discovery: store.getSetting<boolean>(`app.${appId}.discovery`, true),
      admin: adminDecisionOf(app.path).needed,
    });
    // The model column follows auto assignment: model, the harness that runs it, and why it differs from the preset.
    const assigned = new Map(router.assignment().map((a) => [a.role, describeRole(engine, a)]));
    const result = installAppCrew({
      cwd: app.path,
      index: engine.library(),
      stack,
      roles: woken,
      adjust: (role, crew) => {
        const r = engine.adjustCrew(role, appId, crew);
        for (const x of r.reused) reused.add(x.name);
        return r.crew;
      },
      describe: (role) => {
        const r = router.role(role);
        const a = assigned.get(role);
        const m = r.models[0] ?? '';
        const why = a?.status === 'kept' ? 'your choice' : a?.notes.join('; ');
        return {
          label: r.label,
          model: `${MODELS.some((x) => x.id === m) ? model(m).label : m}${a?.harness ? ` on ${a.harness}` : ''}${why ? ` (${why})` : ''}`,
          effort: r.effort,
        };
      },
    });
    return { ...result, reused: [...reused] };
  };

  // Optional services that aren't connected never hold a step: its agent is told to use local or mock alternatives.
  const pipeline = createPipeline(engine, {
    servicesNote: (appId, phase) => optionalServicesNoteFor(engine, appId, phase),
    prewarmBatch: () => engine.memory.rules().prewarmBatch,
    machineCheck: true,
  });
  // Back online: every app's pipeline picks up the steps it held.
  engine.onNetwork?.((online) => {
    if (online) for (const a of store.apps()) if (a.status === 'active') pipeline.advance(a.id);
  });
  // Source control & releases (./github): gh login, repos per app, pushes after merges, the release PR at G6.
  const github = createGitHub({
    store,
    secrets,
    gateStatus: (appId, phase) => {
      try {
        return pipeline.view(appId).phases.find((p) => p.id === phase)?.status ?? null;
      } catch {
        return null;
      }
    },
    backendOf: (appId) => engine.stackOf(appId).backend ?? null,
  });
  github.attach();
  // Releases › CI/CD: Fastlane + GitHub Actions per app; gh reads are read-only, writes are confirmed clicks (./cicd).
  const ci = createCi({ store, run: spawnRunner });
  /** App Store rules wait while iOS is targeted but nothing can build it (no Mac, iOS off in CI): ./platforms. */
  const storeOpts = (app: { id: string; path: string }): pub.StoreOpts => ({
    appleLater: iosStateOf(store, app.id, pub.platformsOf(app.path).includes('apple'), hasMac()).later,
  });
  const appById = (appId: string) => {
    const app = store.apps().find((a) => a.id === appId);
    if (!app) throw new TRPCError({ code: 'NOT_FOUND', message: 'Unknown app' });
    return app;
  };
  const customRules = () => store.getSetting<pub.Rule[]>('store.rules.custom', []);

  /**
   * The other login of the same provider signed in to the same account, if any: the same email (case-insensitive)
   * in the same organisation or workspace. The same email in another workspace (ChatGPT Pro and Business, two
   * Claude orgs) is a different account with its own limits, so it can be added.
   */
  const sameAccount = (a: { id: string; kind: string; configDir: string | null }) => {
    const key = identityKey(identityOf(a.kind, a.configDir));
    if (!key) return null;
    return (
      store
        .accounts()
        .find((b) => b.id !== a.id && b.kind === a.kind && identityKey(identityOf(b.kind, b.configDir)) === key) ?? null
    );
  };
  /**
   * The ChatGPT workspaces a Codex login's email belongs to (Personal, Business workspaces…), asked from ChatGPT
   * with that login's own token and kept for 30 minutes. SHIPWRIGHT_WORKSPACES_FIXTURE (tests) stands in for the
   * answer, so no test reaches ChatGPT.
   */
  type WsCache = { at: string; list: Workspace[]; error: string | null };
  const wsLoading = new Map<string, Promise<WsCache>>();
  const cachedWorkspaces = (id: string) => store.getSetting<WsCache | null>(`accounts.workspaces.${id}`, null);
  const loadWorkspaces = (a: { id: string; kind: string; configDir: string | null }, force = false) => {
    const cur = cachedWorkspaces(a.id);
    if (a.kind !== 'codex_login' || !a.configDir) return Promise.resolve(cur);
    if (!force && cur && !cur.error && Date.now() - Date.parse(cur.at) < 30 * 60_000) return Promise.resolve(cur);
    const running = wsLoading.get(a.id);
    if (running) return running;
    const fixture = process.env.SHIPWRIGHT_WORKSPACES_FIXTURE;
    const p = (
      fixture ? Promise.resolve(parseChatgptWorkspaces(JSON.parse(fixture))) : fetchChatgptWorkspaces(a.configDir)
    )
      .then(
        (list): WsCache => ({ at: nowIso(), list, error: null }),
        (e): WsCache => ({ at: nowIso(), list: cur?.list ?? [], error: (e as Error).message }),
      )
      .then((c) => {
        store.setSetting(`accounts.workspaces.${a.id}`, c);
        wsLoading.delete(a.id);
        return c;
      });
    wsLoading.set(a.id, p);
    return p;
  };
  /** The name of the workspace or organisation a login is in now ("Webmobtech", "Personal"), when known. */
  const workspaceName = (a: { id: string; kind: string; configDir: string | null }): string | null => {
    const me = identityOf(a.kind, a.configDir);
    if (a.kind === 'codex_login') return cachedWorkspaces(a.id)?.list.find((w) => w.id === me?.orgId)?.name ?? null;
    if (a.kind === 'claude_login' && me?.org) return /'s Organi[sz]ation$/i.test(me.org) ? 'Personal' : me.org;
    return null;
  };
  const ownFolder = (dir: string | null) =>
    !!dir && resolve(dir).startsWith(resolve(SHIPWRIGHT_HOME, 'accounts') + sep);
  /**
   * One account per email: a second login to the same account adds no capacity and shares its limits, so only
   * one of them is used. Nothing is deleted: the other is set aside (paused, `accounts.duplicateOf.<id>`) until
   * it is signed in to a different account. Shipwright's own sign-in folders are kept in preference to the
   * machine login (~/.claude, ~/.codex), because the user switches that one with /login in their own CLI.
   * A login that changed account also drops its old usage readings: they belonged to the previous account.
   * Runs at start, on every accounts list and every 30 s.
   */
  const syncLoginIdentities = (): void => {
    const logins = store.accounts().filter((a) => a.kind === 'claude_login' || a.kind === 'codex_login');
    // email#workspace: two workspaces of one email are two accounts.
    const emailOf = (a: (typeof logins)[number]) => identityKey(identityOf(a.kind, a.configDir));
    const textOf = (a: (typeof logins)[number]) => identityText(identityOf(a.kind, a.configDir));
    let changed = false;
    // A login still named by the add dialog ("ChatGPT Pro") takes the name of what it signed in to ("ChatGPT
    // Business"). A name the owner typed is kept: only a default, or the name Shipwright gave last time, changes.
    for (const a of logins) {
      const plan = planName(a.kind, identityOf(a.kind, a.configDir));
      // Two workspaces on one plan ("ChatGPT Business · Webmobtech", "ChatGPT Business · Acme") stay apart.
      const ws = workspaceName(a);
      const name = plan && ws && ws !== 'Personal' ? `${plan} · ${ws}` : plan;
      const auto = `accounts.autoLabel.${a.id}`;
      const given = store.getSetting<string | null>(auto, null);
      if (!name || name === a.label) continue;
      if (!DEFAULT_LOGIN_LABELS.includes(a.label) && a.label !== given) continue;
      store.upsertAccount({ ...a, label: name });
      store.setSetting(auto, name);
      changed = true;
    }
    for (const a of logins) {
      const email = emailOf(a);
      const key = `accounts.identity.${a.id}`;
      const before = store.getSetting<string | null>(key, null);
      if (!email || email === before) continue;
      store.setSetting(key, email);
      // Recorded by an older version as the email alone: the same account, nothing changed.
      const legacy = !!before && !before.includes('#') && before === email.split('#')[0];
      if (before && !legacy) {
        store.clearUsage(a.id);
        if (a.health === 'cooling' || a.health === 'retrying') store.setAccountHealth(a.id, 'healthy', null, 0);
        changed = true;
        store.notify({
          source: 'Rivet',
          link: '/settings/harnesses',
          text: `"${a.label}" is now signed in as ${textOf(a)} (was ${before.split('#')[0]}${before.includes('#') && before.split('#')[0] === email.split('#')[0] ? ', another workspace' : ''}). Its old usage was cleared; limits are re-read on its next run.`,
        });
      }
    }
    const rank = (a: (typeof logins)[number]) => (ownFolder(a.configDir) ? 0 : 1);
    for (const a of logins) {
      const email = emailOf(a);
      const twins = email ? logins.filter((b) => b.kind === a.kind && emailOf(b) === email) : [a];
      // The kept one: Shipwright's own folder first, then the oldest.
      const keep = [...twins].sort((x, y) => rank(x) - rank(y) || logins.indexOf(x) - logins.indexOf(y))[0] ?? a;
      const key = `accounts.duplicateOf.${a.id}`;
      const was = store.getSetting<string | null>(key, null);
      if (keep.id !== a.id) {
        if (was === keep.id && a.health === 'paused') continue;
        store.setSetting(key, keep.id);
        store.setAccountHealth(a.id, 'paused', null, 0);
        changed = true;
        store.notify({
          source: 'Rivet',
          link: '/settings/harnesses',
          text: `"${a.label}" and "${keep.label}" are the same account and workspace (${textOf(a)}), so they share one set of limits. "${a.label}" is set aside; sign it in to a different account or workspace to add capacity.`,
        });
      } else if (was) {
        store.setSetting(key, null);
        if (a.health === 'paused') store.setAccountHealth(a.id, 'healthy', null, 0);
        changed = true;
      }
    }
    if (changed) router.ensureChains();
  };
  syncLoginIdentities();
  setInterval(syncLoginIdentities, 30_000).unref?.();
  // A session that settles may unlock the next step of its phase; the timer catches anything missed.
  sessions.on('change', (s?: SessionRow) => {
    if (s?.appId && ['ended', 'failed', 'stopped'].includes(s.state))
      setTimeout(() => pipeline.advance(s.appId as string), 1500);
    // A batch leader's first turn has put the shared prefix in the cache: the rest of its batch can start.
    else if (s?.appId && s.state === 'running' && s.turns > 0 && pipeline.warmed(s.id))
      setTimeout(() => pipeline.advance(s.appId as string), 200);
  });
  setInterval(() => pipeline.tick(), 30_000).unref?.();
  // Settings › Budgets: alert once a month at the alert line and at the cap.
  setInterval(() => checkBudgetAlerts(store), 60_000).unref?.();

  /** Resolves a path inside an app's docs/ folder; anything outside it is refused. */
  const docPath = (appId: string, rel: string) => {
    const app = store.apps().find((a) => a.id === appId);
    if (!app) throw new TRPCError({ code: 'NOT_FOUND', message: 'Unknown app' });
    const root = resolve(app.path, 'docs');
    const abs = resolve(app.path, rel);
    if (abs !== root && !abs.startsWith(root + sep))
      throw new TRPCError({ code: 'BAD_REQUEST', message: 'Only files under docs/ can be opened here' });
    return { app, root, abs };
  };
  const git = (cwd: string, args: string[]) => {
    try {
      return execFileSync('git', args, { cwd, encoding: 'utf8', maxBuffer: 8 * 1024 * 1024 });
    } catch {
      return null;
    }
  };

  // Apps registered before crews existed get theirs on first start.
  for (const a of store.apps())
    if (existsSync(a.path) && !existsSync(join(a.path, '.shipwright', 'crew.md')))
      try {
        configureCrew(a.id);
      } catch {
        /* a read-only folder keeps working without a crew file */
      }

  const APPS_DIR = process.env.SHIPWRIGHT_APPS_DIR || join(homedir(), 'shipwright-apps');

  const monthStart = () => `${nowIso().slice(0, 7)}-01`;

  /**
   * addLogin for Gemini CLI, OpenCode, Kimi and Ollama. Each new login gets its own folder under
   * ~/.shipwright/accounts (never a copy of another person's credentials); "current" links this machine's own
   * login, and Ollama links the local server. Interactive sign-ins (Gemini, OpenCode) are run in a terminal.
   */
  const addHarnessLogin = (input: {
    provider: Provider;
    label: string;
    owner: string;
    mode: 'current' | 'browser' | 'device' | 'terminal';
  }) => {
    const p = input.provider;
    const h = harnessOfProvider(p);
    if (!h?.kind || !h.signIn)
      throw new TRPCError({ code: 'BAD_REQUEST', message: `Shipwright can't drive ${h?.name ?? p} yet` });
    const kind = h.kind;
    if (p === 'ollama' || input.mode === 'current') {
      const dir = p === 'ollama' ? null : machineDirOf(p);
      const ready = p === 'ollama' ? !!engine.resolveBin('ollama') : isSignedIn(kind, dir);
      if (!ready)
        throw new TRPCError({
          code: 'PRECONDITION_FAILED',
          message:
            p === 'ollama'
              ? 'Ollama is not installed on this machine.'
              : `No ${h.name} sign-in on this machine yet. Sign in with a new folder instead.`,
        });
      const existing = store.accounts().find((a) => (p === 'ollama' ? a.kind === kind : a.configDir === dir));
      const id = existing?.id ?? `acc_${p}_default`;
      store.setSetting(`accounts.unlinked.${id}`, false);
      store.upsertAccount(
        router.account({
          ...(existing ?? {}),
          id,
          kind,
          label: input.label,
          owner: input.owner,
          configDir: dir,
          slotsMax: existing?.slotsMax ?? (p === 'ollama' ? 1 : 2),
          health: 'healthy',
        }),
      );
      router.ensureChains();
      return { id, dir: dir ?? '', mode: 'current' as const, ok: true, command: '', url: null as string | null };
    }
    const id = newId('acc_');
    const dir = newLoginDir(p, join(SHIPWRIGHT_HOME, 'accounts', id));
    mkdirSync(dir, { recursive: true });
    store.upsertAccount(
      router.account({
        id,
        kind,
        label: input.label,
        owner: input.owner,
        configDir: dir,
        slotsMax: 2,
        health: 'paused',
      }),
    );
    const [k, v] = loginEnvVar(p, dir)!;
    const args = h.signIn.login ?? [];
    const bin = h.bins[0]!;
    const command = `${k}="${v}" ${[bin, ...args].join(' ')}`;
    if (input.mode === 'terminal' || h.signIn.mode === 'terminal')
      return { id, dir, mode: 'terminal' as const, ok: false, command, url: null as string | null };
    const path = engine.resolveBin(bin);
    if (!path) throw new TRPCError({ code: 'PRECONDITION_FAILED', message: `${bin} is not installed or not on PATH.` });
    logins.get(id)?.kill();
    const device = input.mode === 'device' || h.signIn.mode === 'device';
    const env: NodeJS.ProcessEnv = { ...process.env, [k]: v };
    if (device) env.BROWSER = process.platform === 'win32' ? 'cmd /c rem' : 'true';
    const child = spawn(path, args, { env, stdio: ['pipe', 'pipe', 'pipe'] });
    logins.set(id, child);
    loginOut.set(id, '');
    loginDevice.set(id, device);
    const collect = (b: Buffer) => loginOut.set(id, ((loginOut.get(id) ?? '') + b.toString()).slice(-8000));
    child.stdout.on('data', collect);
    child.stderr.on('data', collect);
    child.on('exit', () => logins.delete(id));
    return {
      id,
      dir,
      mode: device ? ('device' as const) : ('browser' as const),
      ok: false,
      command,
      url: null as string | null,
    };
  };

  // Ask Rivet's control tools call these same procedures through a server-side caller (set below).
  let control: ControlApi | null = null;
  /** Pause or stop the live sessions of one app or all; apps with sessions (or the one asked) go on hold. */
  async function holdAll(appId: string | null | undefined, action: 'pause' | 'stop'): Promise<number> {
    const live = store.sessions({ states: LIVE_STATES }).filter((s) => appId === undefined || s.appId === appId);
    const apps = new Set(live.map((s) => s.appId).filter((x): x is string => !!x));
    if (appId) apps.add(appId);
    let n = 0;
    for (const id of apps) n += (await pipeline.control(id, action)).sessions;
    // Sessions outside any app (ad-hoc): pause or stop them directly.
    for (const s of live.filter((x) => !x.appId)) {
      action === 'pause' ? sessions.pause(s.id) : sessions.stop(s.id);
      n++;
    }
    return n;
  }

  const api = t.router({
    // Ask Rivet: chats, Rivet's session and the control tools' proposals (./chatapi).
    ...chatRouters(engine, pipeline, () => {
      if (!control) throw new Error('Shipwright is still starting');
      return control;
    }),
    // Crew setup gaps and tools, Marketplace and Ideas radar (./crewapi).
    ...crewRouters(engine, configureCrew),
    ...learnedRouters(engine, configureCrew),
    // Welcome wizard and auto assignment of roles to the providers signed in (./setupapi).
    ...setupRouters(engine, configureCrew),
    ...providerRouters(engine),
    // Settings › Harnesses: installs, updates and per-harness tabs (./harnessapi).
    ...harnessRouters(engine),
    ...freeRouters(engine),
    // Marketing › Name and brand: ranked name candidates, checks, shortlist, pick (./namingapi).
    ...namingRouters(engine, pipeline, {}, (id) => join(SHIPWRIGHT_HOME, 'chats', id)),
    // Session doctor events and the temporary Developer view (./devapi).
    ...devRouters(engine),
    // The Activity dashboard: every event, readable, filterable, live (./activityapi).
    ...activityRouters(engine),
    // Workspace › Database and Services: schema, ER diagram, Supabase / Compose / Firebase (./backend).
    ...backendRouters(engine),
    // Settings › Source control and each app's GitHub repo, branches, versions and releases (./githubapi).
    ...githubRouters(github),
    // New-app platform default (Android only without a Mac) and Releases › CI/CD (./ciapi).
    ...ciRouters(store, ci),
    // Settings › Connections: Supabase, GitHub, Firebase, Docker, Expo, Codemagic, the stores (./connections).
    ...connectionsRouters(engine),
    ...connectorsRouters(engine),
    // Per-app and all-app Analytics, and each app's Admin & config (./analyticsapi).
    ...analyticsRouters(engine),
    ...requirementsRouters(engine),
    // ---------- machine (01 First run) ----------
    machine: t.router({
      check: t.procedure.query(async () => {
        const acc = store.accounts();
        return runChecks({
          accounts: {
            logins: acc.filter((a) => lane(a.kind) === 1).length,
            keys: acc.filter((a) => lane(a.kind) === 2).length,
          },
        });
      }),
      fix: t.procedure.input(z.object({ id: z.string() })).mutation(async ({ input }) => {
        if (input.id === 'fix-path') return { path: await engine.fixPath() };
        return { path: null };
      }),
      firstRunDone: t.procedure.query(() => store.getSetting('firstRun.done', false)),
      completeFirstRun: t.procedure.mutation(() => store.setSetting('firstRun.done', true)),
    }),

    // ---------- accounts and limits (02) ----------
    accounts: t.router({
      list: t.procedure.query(() => {
        syncLoginIdentities();
        const usage = store.usage();
        const live = store.sessions({ states: LIVE_STATES });
        return store.accounts().map((a) => ({
          ...a,
          lane: lane(a.kind),
          provider: providerOf(a.kind),
          usage: usage.filter((u) => u.accountId === a.id),
          running: live.filter((s) => s.accountId === a.id).length,
          spentThisMonth: router.keySpend(a.id, monthStart()),
          keyStored: a.keyName ? secrets.has(a.keyName) : null,
          identity: identityOf(a.kind, a.configDir),
          /** The workspace or organisation this login is in ("Webmobtech", "Personal"), when known. */
          workspace: workspaceName(a),
          /** The last Test of this login (one tiny real request). */
          lastTest: store.getSetting<{ ok: boolean; ms: number; text: string; at: string } | null>(
            `accounts.test.${a.id}`,
            null,
          ),
          duplicateOf: (() => {
            const id = store.getSetting<string | null>(`accounts.duplicateOf.${a.id}`, null);
            const other = id ? store.account(id) : undefined;
            return other ? { id: other.id, label: other.label } : null;
          })(),
        }));
      }),
      refresh: t.procedure.mutation(() => {
        router.refreshUsage();
        return true;
      }),
      /** Creates a folder for an extra plan login and returns the command to sign in with. */
      /** Current login on this machine (~/.claude or ~/.codex), as found right now. */
      currentLogins: t.procedure.query(() => {
        const accs = store.accounts();
        const one = (p: Provider) => {
          const dir = machineDirOf(p) ?? '';
          const kind = loginKindOf(p);
          return {
            dir,
            // Ollama has no sign-in: "signed in" means the CLI is installed here.
            signedIn: p === 'ollama' ? !!engine.resolveBin('ollama') : isSignedIn(kind, dir),
            linked: p === 'ollama' ? accs.some((a) => a.kind === kind) : accs.some((a) => a.configDir === dir),
            identity: p === 'claude' ? claudeIdentity(dir) : p === 'codex' ? codexIdentity(dir) : identityOf(kind, dir),
          };
        };
        return {
          claude: one('claude'),
          codex: one('codex'),
          gemini: one('gemini'),
          opencode: one('opencode'),
          kimi: one('kimi'),
          ollama: one('ollama'),
        };
      }),
      /**
       * Adds a plan login. Three ways:
       * - current:  link the sign-in this machine already has (~/.claude, ~/.codex). Nothing is copied.
       * - browser:  new folder, Shipwright runs the CLI's own login, which opens the browser.
       * - terminal: new folder, you run the printed command yourself.
       */
      addLogin: t.procedure
        .input(
          z.object({
            provider: Provider,
            label: z.string().min(1),
            owner: z.string().default('you'),
            /** device: sign in on any PC or phone with a link and a one-time code (no localhost callback). */
            mode: z.enum(['current', 'browser', 'device', 'terminal']).default('browser'),
            /** ChatGPT: sign in to this workspace only (Codex's forced_chatgpt_workspace_id). */
            workspaceId: z
              .string()
              .regex(/^[\w-]{4,80}$/)
              .optional(),
          }),
        )
        .mutation(({ input }) => {
          if (input.provider !== 'claude' && input.provider !== 'codex') return addHarnessLogin(input);
          const claude = input.provider === 'claude';
          const kind = claude ? 'claude_login' : 'codex_login';
          if (input.mode === 'current') {
            const dir = claude ? join(homedir(), '.claude') : process.env.CODEX_HOME || join(homedir(), '.codex');
            const cred = join(dir, claude ? '.credentials.json' : 'auth.json');
            if (!existsSync(cred))
              throw new TRPCError({
                code: 'PRECONDITION_FAILED',
                message: `No ${claude ? 'Claude' : 'Codex'} sign-in on this machine yet. Use "Sign in with browser" instead.`,
              });
            const existing = store.accounts().find((a) => a.configDir === dir);
            const id = existing?.id ?? (claude ? 'acc_claude_default' : 'acc_codex_default');
            const dup = sameAccount({ id, kind, configDir: dir });
            if (dup)
              throw new TRPCError({
                code: 'CONFLICT',
                message: `This machine is signed in as ${identityText(identityOf(kind, dir))}, which is already added as "${dup.label}". Sign in with a different account or workspace instead.`,
              });
            store.setSetting(`accounts.unlinked.${id}`, false);
            store.upsertAccount(
              router.account({
                ...(existing ?? {}),
                id,
                kind,
                label: input.label,
                owner: input.owner,
                configDir: dir,
                slotsMax: existing?.slotsMax ?? (claude ? 4 : 2),
                health: 'healthy',
              }),
            );
            router.ensureChains();
            router.refreshUsage();
            return { id, dir, mode: 'current' as const, ok: true, command: '', url: null as string | null };
          }
          const id = newId('acc_');
          const dir = join(SHIPWRIGHT_HOME, 'accounts', id);
          mkdirSync(dir, { recursive: true });
          // The sign-in page then offers only this workspace, and this login's runs stay in it.
          if (!claude && input.workspaceId)
            writeFileSync(join(dir, 'config.toml'), `forced_chatgpt_workspace_id = "${input.workspaceId}"\n`);
          store.upsertAccount(
            router.account({
              id,
              kind,
              label: input.label,
              owner: input.owner,
              configDir: dir,
              slotsMax: claude ? 4 : 2,
              health: 'paused',
            }),
          );
          const device = input.mode === 'device';
          const command = claude
            ? `CLAUDE_CONFIG_DIR="${dir}" claude auth login --claudeai`
            : `CODEX_HOME="${dir}" codex login${device ? ' --device-auth' : ''}`;
          if (input.mode === 'terminal') return { id, dir, mode: 'terminal' as const, ok: false, command, url: null };
          const bin = engine.resolveBin(claude ? 'claude' : 'codex');
          if (!bin)
            throw new TRPCError({
              code: 'PRECONDITION_FAILED',
              message: `${claude ? 'claude' : 'codex'} is not installed or not on PATH.`,
            });
          logins.get(id)?.kill();
          const env = { ...process.env, [claude ? 'CLAUDE_CONFIG_DIR' : 'CODEX_HOME']: dir };
          delete env.ANTHROPIC_API_KEY;
          delete env.OPENAI_API_KEY;
          // On another device: don't open a browser here. Claude prints a link whose page shows a code to paste
          // back; Codex's device flow prints a link and a one-time code to enter there.
          if (device) env.BROWSER = process.platform === 'win32' ? 'cmd /c rem' : 'true';
          const args = claude ? ['auth', 'login', '--claudeai'] : ['login', ...(device ? ['--device-auth'] : [])];
          const child = spawn(bin, args, {
            env,
            stdio: ['pipe', 'pipe', 'pipe'],
          });
          logins.set(id, child);
          loginOut.set(id, '');
          loginDevice.set(id, device);
          const collect = (b: Buffer) => loginOut.set(id, ((loginOut.get(id) ?? '') + b.toString()).slice(-8000));
          child.stdout.on('data', collect);
          child.stderr.on('data', collect);
          child.on('exit', () => logins.delete(id));
          return { id, dir, mode: device ? ('device' as const) : ('browser' as const), ok: false, command, url: null };
        }),
      /** Status of a browser sign-in in progress: the sign-in link the CLI printed, whether it finished. */
      loginStatus: t.procedure.input(z.object({ id: z.string() })).query(({ input }) => {
        const a = store.account(input.id);
        const parsed = parseLoginOutput(loginOut.get(input.id) ?? '', loginDevice.get(input.id) ?? false);
        const { url, code } = parsed;
        // Signed in once the credential exists, and for "Sign in again" once it was written anew.
        const ok = !!a?.configDir && credentialStamp(a.kind, a.configDir) > (loginStamp.get(input.id) ?? 0);
        let duplicate: { email: string; label: string } | null = null;
        if (ok && a) {
          const dup = sameAccount(a);
          if (dup && loginStamp.has(input.id)) {
            // Signed in again as an account that is already added: report it, keep this login as it is.
            duplicate = { email: identityText(identityOf(a.kind, a.configDir)), label: dup.label };
            loginStamp.delete(input.id);
          } else if (dup && ownFolder(a.configDir)) {
            duplicate = { email: identityText(identityOf(a.kind, a.configDir)), label: dup.label };
            logins.get(a.id)?.kill();
            logins.delete(a.id);
            store.removeAccount(a.id);
            if (a.configDir) rmSync(a.configDir, { recursive: true, force: true });
            router.ensureChains();
          } else if (a.health === 'paused') {
            store.setAccountHealth(a.id, 'healthy', null, 0);
            router.ensureChains();
          }
        }
        return {
          ok: ok && !duplicate,
          duplicate,
          email: a && !duplicate ? (identityOf(a.kind, a.configDir)?.email ?? null) : null,
          running: logins.has(input.id),
          url,
          code,
          deviceUnavailable: parsed.deviceUnavailable,
          canPasteCallback: !!parsed.callbackPort && logins.has(input.id),
          output: parsed.text.slice(-1200),
        };
      }),
      /**
       * Finishes a browser sign-in done on another device: the browser there ends on a page that won't load
       * (http://localhost:1455/auth/callback?code=…). Its address is pasted here and delivered to the CLI's local
       * callback server on this machine.
       */
      loginCallback: t.procedure
        .input(z.object({ id: z.string(), url: z.string().min(1).max(4000) }))
        .mutation(async ({ input }) => {
          if (!logins.has(input.id))
            throw new TRPCError({ code: 'PRECONDITION_FAILED', message: 'This sign-in has ended. Start it again.' });
          const port = parseLoginOutput(loginOut.get(input.id) ?? '').callbackPort;
          const r = callbackUrl(input.url, port);
          if ('error' in r) throw new TRPCError({ code: 'BAD_REQUEST', message: r.error });
          const res = await fetch(r.url, { redirect: 'manual', signal: AbortSignal.timeout(20_000) }).catch(
            (e: Error) => {
              throw new TRPCError({ code: 'BAD_GATEWAY', message: `The sign-in did not accept it: ${e.message}` });
            },
          );
          if (res.status >= 400)
            throw new TRPCError({
              code: 'BAD_REQUEST',
              message: 'The sign-in rejected that address (it may be used or expired). Start again.',
            });
          return { ok: true };
        }),
      /** Sends a pasted code to a sign-in that asks for one. */
      loginCode: t.procedure.input(z.object({ id: z.string(), code: z.string().min(1) })).mutation(({ input }) => {
        logins.get(input.id)?.stdin.write(`${input.code.trim()}\n`);
      }),
      openLoginUrl: t.procedure
        // Sign-in pages only: https, never file:, custom schemes or anything the OS would run.
        .input(z.object({ url: z.string().url().startsWith('https://') }))
        .mutation(({ input }) => shell.openExternal(input.url)),
      cancelLogin: t.procedure.input(z.object({ id: z.string() })).mutation(({ input }) => {
        logins.get(input.id)?.kill();
        logins.delete(input.id);
        loginStamp.delete(input.id);
        const a = store.account(input.id);
        if (a && a.health === 'paused' && a.configDir?.startsWith(SHIPWRIGHT_HOME) && !isSignedIn(a.kind, a.configDir))
          store.removeAccount(a.id);
      }),
      /**
       * "Sign in again" (Settings › Harnesses): runs the harness's own sign-in for an existing login folder. The
       * dialog polls loginStatus like a new sign-in; it finishes when the credential file is written anew.
       */
      reLogin: t.procedure
        .input(z.object({ id: z.string(), mode: z.enum(['browser', 'device', 'terminal']).default('browser') }))
        .mutation(({ input }) => {
          const a = store.account(input.id);
          if (!a?.configDir) throw new TRPCError({ code: 'NOT_FOUND', message: 'This login has no sign-in folder' });
          const p = providerOf(a.kind);
          const h = harnessOfProvider(p);
          if (!h?.signIn?.login)
            throw new TRPCError({ code: 'BAD_REQUEST', message: `${h?.name ?? p} has no sign-in` });
          const ev = loginEnvVar(p, a.configDir);
          const isMachine = a.configDir === machineDirOf(p);
          const env: NodeJS.ProcessEnv = { ...process.env };
          if (ev && !(isMachine && p !== 'codex')) env[ev[0]] = ev[1];
          const device = input.mode === 'device';
          const args =
            p === 'claude'
              ? ['auth', 'login', '--claudeai']
              : p === 'codex'
                ? ['login', ...(device ? ['--device-auth'] : [])]
                : h.signIn.login;
          const bin = h.bins[0]!;
          const command = [...(ev && !(isMachine && p !== 'codex') ? [`${ev[0]}="${ev[1]}"`] : []), bin, ...args].join(
            ' ',
          );
          loginStamp.set(a.id, credentialStamp(a.kind, a.configDir));
          if (input.mode === 'terminal' || h.signIn.mode === 'terminal')
            return { id: a.id, mode: 'terminal' as const, command };
          const path = engine.resolveBin(bin);
          if (!path)
            throw new TRPCError({ code: 'PRECONDITION_FAILED', message: `${bin} is not installed or not on PATH.` });
          delete env.ANTHROPIC_API_KEY;
          delete env.OPENAI_API_KEY;
          if (device) env.BROWSER = process.platform === 'win32' ? 'cmd /c rem' : 'true';
          logins.get(a.id)?.kill();
          const child = spawn(path, args, { env, stdio: ['pipe', 'pipe', 'pipe'] });
          logins.set(a.id, child);
          loginOut.set(a.id, '');
          loginDevice.set(a.id, device);
          const collect = (b: Buffer) => loginOut.set(a.id, ((loginOut.get(a.id) ?? '') + b.toString()).slice(-8000));
          child.stdout.on('data', collect);
          child.stderr.on('data', collect);
          child.on('exit', () => logins.delete(a.id));
          return { id: a.id, mode: device ? ('device' as const) : ('browser' as const), command };
        }),
      update: t.procedure
        .input(
          z.object({
            id: z.string(),
            label: z.string().optional(),
            reservePct: z.number().min(0).max(90).optional(),
            slotsMax: z.number().int().min(1).max(8).optional(),
            monthCapUsd: z.number().nullable().optional(),
            owner: z.string().optional(),
          }),
        )
        .mutation(({ input }) => {
          const a = store.account(input.id);
          if (!a) throw new TRPCError({ code: 'NOT_FOUND' });
          store.upsertAccount({
            ...a,
            ...Object.fromEntries(Object.entries(input).filter(([, v]) => v !== undefined)),
          });
        }),
      setPaused: t.procedure.input(z.object({ id: z.string(), paused: z.boolean() })).mutation(({ input }) => {
        store.setAccountHealth(input.id, input.paused ? 'paused' : 'healthy', null, 0);
      }),
      /**
       * Log out: the account leaves Shipwright. A Claude or Codex login Shipwright made (its own folder) is signed
       * out with the CLI's own logout and its folder is deleted. The machine login (~/.claude, ~/.codex) stays
       * signed in for your terminal unless signOut is set. Refused while a run uses the account.
       */
      remove: t.procedure
        .input(z.object({ id: z.string(), signOut: z.boolean().default(false) }))
        .mutation(({ input }) => {
          const a = store.account(input.id);
          const busy = store.sessions({ states: LIVE_STATES }).filter((x) => x.accountId === input.id);
          if (busy.length)
            throw new TRPCError({
              code: 'CONFLICT',
              message: `${busy.length} run${busy.length === 1 ? ' is' : 's are'} using "${a?.label ?? input.id}" right now (${busy
                .slice(0, 2)
                .map((x) => x.task)
                .join('; ')}). Stop ${busy.length === 1 ? 'it' : 'them'} or wait, then log out.`,
            });
          const cli = a?.kind === 'claude_login' ? 'claude' : a?.kind === 'codex_login' ? 'codex' : null;
          const own = ownFolder(a?.configDir ?? null);
          if (cli && a?.configDir && (own || input.signOut)) {
            const env = { ...process.env, [cli === 'claude' ? 'CLAUDE_CONFIG_DIR' : 'CODEX_HOME']: a.configDir };
            delete env.ANTHROPIC_API_KEY;
            delete env.OPENAI_API_KEY;
            // Tests set SHIPWRIGHT_NO_CLI_LOGOUT: no real CLI runs; Shipwright's own folder is still deleted.
            const bin = process.env.SHIPWRIGHT_NO_CLI_LOGOUT ? null : engine.resolveBin(cli);
            let signedOut = false;
            if (bin)
              try {
                execFileSync(bin, cli === 'claude' ? ['auth', 'logout'] : ['logout'], {
                  env,
                  timeout: 20_000,
                  stdio: 'ignore',
                });
                signedOut = true;
              } catch {
                /* falls back below for Shipwright's own folder */
              }
            if (!signedOut && !own)
              throw new TRPCError({
                code: 'INTERNAL_SERVER_ERROR',
                message: `Could not sign the ${cli} CLI out on this machine. Run "${cli === 'claude' ? 'claude auth logout' : 'codex logout'}" in a terminal.`,
              });
          }
          // Shipwright's own sign-in folder holds only this login: delete it, so no credential is left behind.
          if (own && a?.configDir) rmSync(a.configDir, { recursive: true, force: true });
          if (a?.keyName) secrets.delete(a.keyName);
          // A removed machine login stays removed; Shipwright would otherwise link it again within a minute.
          if (/^acc_[a-z]+_default$/.test(input.id)) store.setSetting(`accounts.unlinked.${input.id}`, true);
          store.removeAccount(input.id);
          router.ensureChains(); // drop its fallback steps now, not at the next start
        }),
      /**
       * Test one plan login for real: one tiny request through its own CLI and sign-in folder ("Reply with OK"),
       * outside any app. Says whether it works, is signed out, or is at its limit, and fixes the account's health to
       * match. Uses a few tokens of that plan.
       */
      /**
       * The workspaces (ChatGPT) or organisations (Claude) this login's email has, each with its plan and the login
       * that already uses it. ChatGPT lists them all; Claude reports only the organisation a login is in, so for
       * Claude these are the organisations already added (another is picked on Claude's sign-in page).
       */
      workspaces: t.procedure
        .input(z.object({ id: z.string(), refresh: z.boolean().default(false) }))
        .query(async ({ input }) => {
          const a = store.account(input.id);
          if (!a) throw new TRPCError({ code: 'NOT_FOUND', message: 'No such account' });
          const me = identityOf(a.kind, a.configDir);
          const email = me?.email?.toLowerCase() ?? null;
          const same = store
            .accounts()
            .filter(
              (b) => b.kind === a.kind && email && identityOf(b.kind, b.configDir)?.email?.toLowerCase() === email,
            );
          const addedAs = (orgId: string) => {
            const b = same.find((x) => identityOf(x.kind, x.configDir)?.orgId === orgId);
            return b ? { id: b.id, label: b.label } : null;
          };
          if (a.kind === 'claude_login') {
            const list = same.flatMap((b) => {
              const id = identityOf(b.kind, b.configDir);
              return id?.orgId
                ? [
                    {
                      id: id.orgId,
                      name: workspaceName(b) ?? 'Organisation',
                      plan: id.plan ? id.plan.charAt(0).toUpperCase() + id.plan.slice(1) : null,
                      personal: workspaceName(b) === 'Personal',
                    },
                  ]
                : [];
            });
            return {
              provider: 'claude' as const,
              email: me?.email ?? null,
              listsAll: false,
              at: null as string | null,
              error: null as string | null,
              list: list
                .filter((w, i) => list.findIndex((x) => x.id === w.id) === i)
                .map((w) => ({ ...w, current: w.id === me?.orgId, addedAs: addedAs(w.id) })),
            };
          }
          if (a.kind !== 'codex_login')
            return { provider: 'other' as const, email: null, listsAll: false, at: null, error: null, list: [] };
          const c = await loadWorkspaces(a, input.refresh);
          return {
            provider: 'codex' as const,
            email: me?.email ?? null,
            listsAll: true,
            at: c?.at ?? null,
            error: c?.error ?? null,
            list: (c?.list ?? []).map((w) => ({ ...w, current: w.id === me?.orgId, addedAs: addedAs(w.id) })),
          };
        }),
      test: t.procedure.input(z.object({ id: z.string() })).mutation(async ({ input }) => {
        const a = store.account(input.id);
        if (!a) throw new TRPCError({ code: 'NOT_FOUND', message: 'Unknown account' });
        const cli = a.kind === 'claude_login' ? 'claude' : a.kind === 'codex_login' ? 'codex' : null;
        if (!cli || !a.configDir)
          throw new TRPCError({
            code: 'BAD_REQUEST',
            message: 'Only Claude and Codex plan logins can be tested here.',
          });
        const bin = engine.resolveBin(cli);
        if (!bin)
          return { ok: false, ms: 0, text: `${cli} is not installed or not on PATH.`, at: new Date().toISOString() };
        const env = { ...process.env, [cli === 'claude' ? 'CLAUDE_CONFIG_DIR' : 'CODEX_HOME']: a.configDir };
        delete env.ANTHROPIC_API_KEY;
        delete env.OPENAI_API_KEY;
        const prompt = 'Reply with the single word OK. Do not use any tools.';
        const args =
          cli === 'claude'
            ? ['-p', prompt, '--model', 'haiku', '--max-turns', '1', '--output-format', 'json']
            : ['exec', '--skip-git-repo-check', '--sandbox', 'read-only', prompt];
        const t0 = Date.now();
        const { code, out } = await new Promise<{ code: number | null; out: string }>((done) => {
          const child = spawn(bin, args, { env, cwd: tmpdir(), stdio: ['ignore', 'pipe', 'pipe'] });
          let buf = '';
          const add = (b: Buffer) => {
            buf = (buf + b.toString()).slice(-20_000);
          };
          child.stdout.on('data', add);
          child.stderr.on('data', add);
          const timer = setTimeout(() => {
            child.kill('SIGTERM');
            buf += '\nTimed out after 90 s';
          }, 90_000);
          child.on('error', (e) => {
            clearTimeout(timer);
            done({ code: -1, out: e.message });
          });
          child.on('close', (c) => {
            clearTimeout(timer);
            done({ code: c, out: buf });
          });
        });
        const ms = Date.now() - t0;
        let reply = out;
        let isError = code !== 0;
        if (cli === 'claude') {
          try {
            const j = JSON.parse(out.slice(out.indexOf('{')));
            reply = String(j.result ?? '');
            isError = isError || !!j.is_error;
          } catch {
            /* not JSON: an error message */
          }
        }
        const authFail =
          /\b(401|403)\b|unauthori[sz]ed|not logged in|log ?in again|invalid.*token|expired|please run .*login/i.test(
            out,
          );
        const limited =
          /\b429\b|rate.?limit|usage limit|quota|limit (reached|exceeded)|hit your .*limit|limit\b.*\bresets|out of credits|refill/i.test(
            out,
          );
        const works = !isError && /\bOK\b/i.test(reply);
        if (works && (a.health === 'expired' || a.health === 'cooling'))
          store.setAccountHealth(a.id, 'healthy', null, 0);
        if (!works && authFail) store.setAccountHealth(a.id, 'expired', null, 0);
        const last = (s: string) =>
          s
            .split('\n')
            .map((l) => l.trim())
            .filter((l) => l && !/^[{[]/.test(l))
            .slice(-2)
            .join(' · ')
            .slice(0, 240);
        const text = works
          ? `Works · replied in ${(ms / 1000).toFixed(1)} s`
          : authFail
            ? 'Signed out: this login needs to sign in again'
            : limited
              ? `Signed in, but at its limit${/resets/i.test(reply) ? `: ${reply.trim().slice(0, 160)}` : ' right now'}`
              : `Did not answer: ${last(out) || `exit code ${code}`}`;
        const result = { ok: works, ms, text, at: new Date().toISOString() };
        store.setSetting(`accounts.test.${a.id}`, result);
        return result;
      }),
      toggles: t.procedure.query(() => router.toggles()),
      setToggles: t.procedure
        .input(
          z
            .object({
              pauseLane1AtPct: z.number().min(50).max(100),
              overflowToLane2: z.boolean(),
              sameFamilyFirst: z.boolean(),
              resetWaitMinutes: z.number().min(0).max(120),
            })
            .partial(),
        )
        .mutation(({ input }) =>
          store.setSetting('router.toggles', { ...router.toggles(), ...input } satisfies Toggles),
        ),
      chains: t.procedure.query(() => {
        const accs = store.accounts();
        const chains = store.chains();
        return ROUTING_ROLES.map((r) => ({
          role: r,
          steps: (chains[r] ?? []).map((s) => {
            const a = accs.find((x) => x.id === s.accountId);
            return {
              ...s,
              label: a?.label ?? s.accountId,
              health: a?.health ?? 'expired',
              modelLabel: model(s.model).label,
            };
          }),
        }));
      }),
      /**
       * Sets one provider's fallback order (screen 02). Every routing role's chain gets that provider's accounts in
       * this order, in the slot where the provider's first step was; the other provider's steps stay where they are.
       * An account a chain didn't have yet joins it with the role's usual model.
       */
      setOrder: t.procedure.input(z.object({ provider: Provider, ids: z.array(z.string()) })).mutation(({ input }) => {
        const accs = store.accounts().filter((a) => providerOf(a.kind) === input.provider);
        const ids = input.ids.filter((id, i) => input.ids.indexOf(id) === i && accs.some((a) => a.id === id));
        const byTier = MODELS.filter((m) => m.provider === input.provider).sort((x, y) => y.tier - x.tier);
        const known: Record<string, Record<string, string>> = {
          claude: { plan: 'opus', build: 'sonnet', cheap: 'haiku', vision: 'sonnet' },
          codex: { plan: 'gpt-6.2-astra', build: 'gpt-6.2-sol', cheap: 'gpt-6-luna', vision: 'gpt-6.1-terra' },
        };
        // Other harnesses: their best model plans and sees, the middle one builds, the smallest is cheap.
        const fallbackModel: Record<string, string | undefined> = known[input.provider] ?? {
          plan: byTier[0]?.id,
          build: byTier[Math.floor(byTier.length / 2)]?.id,
          cheap: byTier.at(-1)?.id,
          vision: byTier[0]?.id,
        };
        // Accounts left out of the order are excluded on purpose, so ensureChains won't add them back.
        const excluded = new Set(store.getSetting<string[]>('chains.excluded', []));
        for (const a of accs) {
          if (ids.includes(a.id)) excluded.delete(a.id);
          else excluded.add(a.id);
        }
        store.setSetting('chains.excluded', [...excluded]);
        const chains = store.chains();
        for (const r of ROUTING_ROLES) {
          const steps = chains[r] ?? [];
          const mine = (s: { accountId: string }) => accs.some((a) => a.id === s.accountId);
          const ordered = ids
            .map((id) => steps.find((s) => s.accountId === id) ?? { accountId: id, model: fallbackModel[r] })
            .filter((s): s is { accountId: string; model: string } => !!s.model);
          const at = steps.findIndex(mine);
          const others = steps.filter((s) => !mine(s));
          const insertAt = at < 0 ? others.length : steps.slice(0, at).filter((s) => !mine(s)).length;
          store.setChain(r, [...others.slice(0, insertAt), ...ordered, ...others.slice(insertAt)]);
        }
      }),
    }),

    // ---------- models and routing (03, 04, 19) ----------
    routing: t.router({
      models: t.procedure.query(() => MODELS),
      roles: t.procedure.query(() => store.roles()),
      preset: t.procedure.query(() => store.getSetting<Preset>('router.preset', 'balanced')),
      /** How many times a capped session continues by itself before it asks you (0 = always ask). */
      capAutoExtend: t.procedure.query(() => store.getSetting<number>('caps.autoExtend', 1)),
      setCapAutoExtend: t.procedure
        .input(z.object({ times: z.number().int().min(0).max(3) }))
        .mutation(({ input }) => store.setSetting('caps.autoExtend', input.times)),
      providerMode: t.procedure.query(() => router.providerMode()),
      setProviderMode: t.procedure
        .input(z.object({ mode: z.enum(['all', 'claude', 'codex']) }))
        .mutation(({ input }) => router.setProviderMode(input.mode)),
      applyPreset: t.procedure
        .input(z.object({ preset: z.enum(['thrifty', 'balanced', 'quality']) }))
        // Picking a preset on the screen applies it to every role ("applied to every role"): earlier hand edits
        // are reset, otherwise roles saved once never followed a preset again.
        .mutation(({ input }) => router.applyPreset(input.preset, { resetEdits: true })),
      // A role saved here is the user's choice: auto assignment keeps it ("kept your choice") until reset.
      setRole: t.procedure.input(RoleConfig).mutation(({ input }) => {
        store.setRole(input);
        router.setUserEdited(input.role, true);
      }),
      weights: t.procedure.query(() => router.weights()),
      setWeights: t.procedure
        .input(
          z.object({
            quality: z.number(),
            cost: z.number(),
            cache: z.number(),
            headroom: z.number(),
            speed: z.number(),
          }),
        )
        .mutation(({ input }) => {
          const sum = Object.values(input).reduce((a, b) => a + b, 0) || 1;
          store.setSetting(
            'router.weights',
            Object.fromEntries(Object.entries(input).map(([k, v]) => [k, v / sum])) as unknown as Weights,
          );
        }),
      preview: t.procedure
        .input(
          z.object({
            role: z.string(),
            task: z.string(),
            appId: z.string().nullable(),
            failedLoops: z.number().optional(),
          }),
        )
        .query(({ input }) => router.preview(input)),
      decisions: t.procedure
        .input(z.object({ limit: z.number().default(100) }))
        .query(({ input }) => store.decisions(input.limit)),
      usage: t.procedure.input(z.object({ days: z.number().default(30) })).query(({ input }) => {
        const since = new Date(Date.now() - input.days * 86_400_000).toISOString().slice(0, 10);
        const byModel = store
          .spendByModel(since)
          .map((m) => ({ ...m, label: MODELS.find((x) => x.id === m.model)?.label ?? m.model }));
        const all = store.sessions({ limit: 5000 }).filter((s) => s.startedAt.slice(0, 10) >= since);
        const decisions = store.decisions(1000).filter((d) => d.at.slice(0, 10) >= since);
        const flows = new Map<string, number>();
        for (const s of all)
          flows.set(
            `${s.role}→${s.model}`,
            (flows.get(`${s.role}→${s.model}`) ?? 0) + s.freshTokens + s.cacheReadTokens,
          );
        const opusCost = all.reduce(
          (a, s) =>
            a +
            ((s.freshTokens + s.cacheReadTokens) / 1e6) *
              (0.88 * model('opus').price.cacheRead +
                0.08 * model('opus').price.input +
                0.04 * model('opus').price.output),
          0,
        );
        const actual = byModel.reduce((a, m) => a + m.costUsd, 0);
        return {
          byModel,
          flows: [...flows.entries()].map(([k, v]) => ({ from: k.split('→')[0]!, to: k.split('→')[1]!, tokens: v })),
          autoPicks: decisions.filter((d) => d.kind === 'pick').length,
          overflow: decisions.filter(
            (d) =>
              d.kind !== 'wait' &&
              d.picked &&
              store.account(d.picked.accountId) &&
              lane(store.account(d.picked.accountId)!.kind) === 2,
          ).length,
          savedVsOpus: Math.max(0, opusCost - actual),
          cachePct: (() => {
            const f = byModel.reduce((a, m) => a + m.freshTokens, 0);
            const c = byModel.reduce((a, m) => a + m.cacheTokens, 0);
            return f + c ? (c / (f + c)) * 100 : 0;
          })(),
        };
      }),
    }),

    // ---------- sessions (15, 16, 17, 21) ----------
    sessions: t.router({
      list: t.procedure
        .input(z.object({ states: z.array(z.string()).optional(), appId: z.string().optional() }).default({}))
        .query(({ input }) =>
          store
            .sessions({ states: input.states, appId: input.appId, limit: 500 })
            .map((s) => ({ ...s, live: sessions.isLive(s.id) })),
        ),
      get: t.procedure.input(z.object({ id: z.string() })).query(({ input }) => {
        const s = store.session(input.id);
        if (!s) throw new TRPCError({ code: 'NOT_FOUND' });
        const lineage: SessionRow[] = [];
        let p = s.parentId ? store.session(s.parentId) : undefined;
        while (p && lineage.length < 10) {
          lineage.unshift(p);
          p = p.parentId ? store.session(p.parentId) : undefined;
        }
        const children = store.sessions({ limit: 500 }).filter((x) => x.parentId === s.id);
        return {
          session: s,
          account: store.account(s.accountId) ?? null,
          lineage,
          children,
          live: sessions.isLive(s.id),
        };
      }),
      lines: t.procedure
        .input(z.object({ id: z.string(), after: z.number().default(0) }))
        .query(({ input }) => store.lines(input.id, input.after, 2000)),
      /** Slim rows of every session started in the last `days` (19 Model usage: agent → model flows, per-app filter). */
      usage: t.procedure
        .input(z.object({ days: z.number().default(30), appId: z.string().optional() }))
        .query(({ input }) => {
          const since = new Date(Date.now() - input.days * 86_400_000).toISOString();
          return store
            .sessions({ appId: input.appId, limit: 20_000 })
            .filter((s) => s.startedAt >= since)
            .map((s) => ({
              id: s.id,
              appId: s.appId,
              role: s.role,
              task: s.task,
              cli: s.cli,
              accountId: s.accountId,
              model: s.model,
              freshTokens: s.freshTokens,
              cacheReadTokens: s.cacheReadTokens,
              outputTokens: s.outputTokens,
              costUsd: s.costUsd,
              startedAt: s.startedAt,
            }));
        }),
      /**
       * Handoffs in the last `days` and which way each went (19 Model usage: "kept context on <login>"): same-cli =
       * the same conversation resumed on another login of the CLI; the rest started fresh from the handoff note.
       */
      handoffs: t.procedure
        .input(z.object({ days: z.number().default(30), appId: z.string().optional() }))
        .query(({ input }) => {
          const since = new Date(Date.now() - input.days * 86_400_000).toISOString();
          const records = store
            .getSetting<HandoffRecord[]>(HANDOFF_LOG, [])
            .filter((r) => r.at >= since && (!input.appId || r.appId === input.appId));
          const kept = records.filter((r) => r.path === 'same-cli');
          const byLogin = new Map<string, { label: string; count: number; tokensSaved: number }>();
          for (const r of kept) {
            const x = byLogin.get(r.toAccount) ?? { label: r.toLabel, count: 0, tokensSaved: 0 };
            x.count += 1;
            x.tokensSaved += r.tokensSaved;
            byLogin.set(r.toAccount, x);
          }
          return {
            records: records.slice(0, 50),
            kept: kept.length,
            fresh: records.filter((r) => r.path === 'fresh-same-cli').length,
            crossed: records.filter((r) => r.path === 'cross-provider').length,
            tokensSaved: kept.reduce((n, r) => n + r.tokensSaved, 0),
            logins: [...byLogin.values()].sort((a, b) => b.count - a.count),
          };
        }),
      start: t.procedure
        .input(
          z.object({
            appId: z.string().nullable(),
            role: z.string(),
            task: z.string().min(1),
            cwd: z.string().min(1),
            prompt: z.string().min(1),
            accountId: z.string().optional(),
            modelId: z.string().optional(),
            effort: Effort.optional(),
          }),
        )
        .mutation(({ input }) => {
          try {
            return sessions.start(input);
          } catch (e) {
            return fail(e);
          }
        }),
      pause: t.procedure.input(z.object({ id: z.string() })).mutation(({ input }) => sessions.pause(input.id)),
      resume: t.procedure.input(z.object({ id: z.string(), prompt: z.string().optional() })).mutation(({ input }) => {
        try {
          return sessions.resume(input.id, input.prompt);
        } catch (e) {
          return fail(e);
        }
      }),
      /** Same session, new model: pauses after the current step if running, then resumes on the new model. */
      switchModel: t.procedure.input(z.object({ id: z.string(), modelId: z.string() })).mutation(({ input }) => {
        try {
          const s = store.session(input.id);
          const m = MODELS.find((x) => x.id === input.modelId);
          if (s && m && m.provider !== s.cli)
            throw new Error(
              `A ${s.cli === 'claude' ? 'Claude' : 'Codex'} session can only switch to its own CLI's models`,
            );
          return sessions.switchModel(input.id, input.modelId);
        } catch (e) {
          return fail(e);
        }
      }),
      fork: t.procedure
        .input(z.object({ id: z.string(), modelId: z.string().optional(), prompt: z.string().optional() }))
        .mutation(({ input }) => {
          try {
            return sessions.fork(input.id, input);
          } catch (e) {
            return fail(e);
          }
        }),
      stop: t.procedure.input(z.object({ id: z.string() })).mutation(({ input }) => sessions.stop(input.id)),
      /**
       * Chat: a message to a session. A stopped one resumes with it (or hands off when its account can't run); a
       * running one gets it when the step ends, or right after it with `interrupt`. `queue` holds it until an account
       * can take it. A pipeline step's session also keeps it in the step's notes, for redos and handoffs.
       */
      send: t.procedure
        .input(
          z.object({
            id: z.string(),
            text: z.string().min(1).max(20_000),
            interrupt: z.boolean().optional(),
            queue: z.boolean().optional(),
          }),
        )
        .mutation(({ input }) => {
          try {
            const r = sessions.send(input.id, input.text, { interrupt: input.interrupt, queue: input.queue });
            try {
              pipeline.noteMessage(input.id, input.text.trim());
            } catch {
              /* the note is a convenience; the message itself went out */
            }
            return r;
          } catch (e) {
            return fail(e);
          }
        }),
      /** Messages waiting for a session, and whether (and how) it can take one now. */
      inbox: t.procedure
        .input(z.object({ id: z.string() }))
        .query(({ input }) => ({ items: sessions.inbox(input.id), input: sessions.inputState(input.id) })),
      /** Takes back a queued message before it goes out. */
      cancelQueued: t.procedure
        .input(z.object({ id: z.string(), messageId: z.string() }))
        .mutation(({ input }) => sessions.cancelQueued(input.id, input.messageId)),
      /**
       * Pause or stop every live session (of one app, or of all). Apps are also put on hold, so their pipelines don't
       * start the next step or re-run the stopped one; Resume all (or the app's Resume) continues them.
       */
      pauseAll: t.procedure
        .input(z.object({ appId: z.string().nullable().optional() }))
        .mutation(async ({ input }) => holdAll(input.appId, 'pause')),
      stopAll: t.procedure
        .input(z.object({ appId: z.string().nullable().optional() }))
        .mutation(async ({ input }) => holdAll(input.appId, 'stop')),
      /** Releases the hold of every held app (or one) and continues its paused or stopped sessions in place. */
      resumeAll: t.procedure
        .input(z.object({ appId: z.string().nullable().optional() }))
        .mutation(async ({ input }) => {
          let n = 0;
          for (const a of store.apps())
            if ((input.appId == null || a.id === input.appId) && store.getSetting<boolean>(`app.${a.id}.hold`, false))
              n += (await pipeline.control(a.id, 'resume')).sessions;
          return n;
        }),
      /** Live session changes (state, tokens, cost). */
      onChange: t.procedure.subscription(async function* (opts) {
        for await (const [row] of on(sessions, 'change', { signal: opts.signal })) yield row as SessionRow;
      }),
      /** Live log lines for one session. */
      onLine: t.procedure.input(z.object({ id: z.string() })).subscription(async function* (opts) {
        for await (const [ev] of on(sessions, 'line', { signal: opts.signal })) {
          const e = ev as { sessionId: string; seq: number; kind: string; text: string; at: string };
          if (e.sessionId === opts.input.id) yield e;
        }
      }),
    }),

    // ---------- apps ----------
    apps: t.router({
      list: t.procedure.query(() => {
        const month = monthStart();
        return store.apps().map((a) => ({
          ...a,
          spend: store.spend({ since: month, appId: a.id }),
          running: store.sessions({ states: LIVE_STATES, appId: a.id }).length,
        }));
      }),
      pickFolder: t.procedure.mutation(async () => {
        const win = BrowserWindow.getFocusedWindow();
        const r = win
          ? await dialog.showOpenDialog(win, { properties: ['openDirectory'] })
          : await dialog.showOpenDialog({ properties: ['openDirectory'] });
        return r.canceled ? null : (r.filePaths[0] ?? null);
      }),
      register: t.procedure
        .input(
          z.object({
            path: z.string(),
            name: z.string().optional(),
            budgetUsd: z.number().optional(),
            color: z.string().optional(),
          }),
        )
        .mutation(({ input }) => {
          const app = store.registerApp({
            name: input.name || basename(input.path),
            path: input.path,
            budgetUsd: input.budgetUsd,
            color: input.color,
          });
          // An existing folder gets its crew and code index too.
          configureCrew(app.id);
          engine.memory.ensureIndexed(app.id);
          return app;
        }),
      /** Screen 11: which roles an app with this stack wakes, with each role's team agent, skills and model. */
      plan: t.procedure
        .input(
          z.object({
            stack: StackInput,
            discovery: z.boolean().default(true),
            admin: z.enum(['auto', 'yes', 'no']).default('auto'),
            idea: z.string().max(4000).default(''),
          }),
        )
        .query(({ input }) => {
          const stack = { ...DEFAULT_STACK, ...input.stack } as AppStack;
          // "Needs an admin panel?": the intake answer, or the rule on the idea (the PM confirms at P3).
          const admin = decideAdmin({ answer: input.admin, text: input.idea });
          const { woken, notWoken } = rolesForStack(stack, { discovery: input.discovery, admin: admin.needed });
          const lib = engine.library();
          const assigned = new Map(router.assignment().map((a) => [a.role, describeRole(engine, a)]));
          const describe = (role: string) => {
            const r = router.role(role);
            const { crew: c, reused } = engine.adjustCrew(role, null, crewFor(lib, role, stack), stack);
            const a = assigned.get(role);
            return {
              harness: a?.harness ?? null,
              account: a?.account?.label ?? null,
              status: a?.status ?? 'auto',
              notes: a?.notes ?? [],
              role,
              label: r.label,
              team: r.team,
              model: r.models[0] ?? '',
              effort: r.effort,
              lead: c.lead?.name ?? null,
              skills: c.skills.map((x) => x.name),
              helpers: c.helpers.map((x) => x.name),
              reused: reused.map((x) => x.name),
            };
          };
          return {
            woken: woken.map(describe),
            notWoken: notWoken.map((r) => ({ role: r, label: router.role(r).label })),
            libraryRoot: lib.root,
            parentDir: store.getSetting<string>('apps.parentDir', APPS_DIR),
            admin,
          };
        }),
      /** Screen 11: creates the folder and contract skeleton, registers the app, installs its whole crew, indexes it. */
      create: t.procedure
        .input(
          z.object({
            name: z.string().min(2).max(60),
            idea: z.string().min(10),
            references: z.string().default(''),
            category: z.string().max(60).optional(),
            discovery: z.boolean().default(true),
            admin: z.enum(['auto', 'yes', 'no']).default('auto'),
            stack: StackInput,
            database: z.enum(['mongodb', 'postgres']).nullable().default(null),
            /** Left out: the default (Settings › Source control › Platforms; Android only without a Mac). */
            platforms: z.object({ android: z.boolean(), ios: z.boolean() }).optional(),
            parentDir: z.string().optional(),
            color: z.string().optional(),
            /** Step 3 · Login & money (left out: the PM decides). */
            signIn: z.array(z.enum(SIGN_IN)).max(6).default([]),
            money: z
              .object({
                model: z.enum(MONEY),
                monthly: z.string().trim().max(20).optional(),
                yearly: z.string().trim().max(20).optional(),
                trialDays: z.number().int().min(0).max(90).optional(),
              })
              .optional(),
            /** Step 4 · Brand & testers. */
            brand: z
              .object({ tone: z.string().max(200).optional(), colors: z.string().max(200).optional() })
              .optional(),
            /** The naming agent suggests names and logos in Research (off: you keep the name you typed). */
            nameByAgent: z.boolean().default(true),
            /** Firebase App Distribution tester groups (aliases) for the Release phase. */
            testerGroups: z.array(z.string().trim().min(1).max(60)).max(20).default([]),
          }),
        )
        .mutation(({ input }) => {
          const parentDir = input.parentDir || store.getSetting<string>('apps.parentDir', APPS_DIR);
          const stack = { ...DEFAULT_STACK, ...input.stack } as AppStack;
          let dir: string;
          try {
            mkdirSync(parentDir, { recursive: true });
            dir = scaffoldApp({ ...input, stack, parentDir, platforms: platformsFor(store, input.platforms) });
          } catch (e) {
            return fail(e);
          }
          store.setSetting('apps.parentDir', parentDir);
          const app = store.registerApp({ name: input.name, path: dir, color: input.color });
          store.setSetting(`app.${app.id}.stack`, stack);
          store.setSetting(`app.${app.id}.discovery`, input.discovery);
          if (!input.nameByAgent) store.setSetting(`app.${app.id}.naming`, false);
          if (input.testerGroups.length) store.setSetting(`app.${app.id}.firebase`, { groups: input.testerGroups });
          let crew: ReturnType<typeof configureCrew> = { roles: [], skills: [], helpers: [], reused: [] };
          let crewError: string | null = null;
          try {
            crew = configureCrew(app.id);
          } catch (e) {
            crewError = (e as Error).message; // the app exists; the crew is retried on the next start
          }
          engine.memory.ensureIndexed(app.id);
          store.notify({
            appId: app.id,
            source: 'Rivet',
            text: crewError
              ? `${input.name} is created, but its crew could not be installed (${crewError}). Sync the library in Settings › Crew; it is retried on the next start.`
              : `${input.name} is ready: ${crew.roles.length} agents configured with ${crew.skills.length} team skills.${crew.reused.length ? ` Reused from earlier apps: ${crew.reused.join(', ')}.` : ''} Nothing runs until you start a session.`,
          });
          // Settings › Source control: a repo for every new app (when on and the owner is confirmed; held apps never).
          github.onAppCreated(app.id);
          return { app, dir, crew };
        }),
      /** Installs (or refreshes) every woken role's team agent, skills and helpers into the app folder. */
      configureCrew: t.procedure
        .input(z.object({ appId: z.string() }))
        .mutation(({ input }) => configureCrew(input.appId)),
      /** The crew file written for an app (.shipwright/crew.md), if any. */
      crew: t.procedure.input(z.object({ appId: z.string() })).query(({ input }) => {
        const app = store.apps().find((a) => a.id === input.appId);
        const file = app ? join(app.path, '.shipwright', 'crew.md') : null;
        return file && existsSync(file) ? readFileSync(file, 'utf8') : null;
      }),
      /**
       * Removes an app from Shipwright: stops its sessions, closes its Needs-you items and forgets its settings.
       * Spend and session history stay; the folder on disk is not touched.
       */
      remove: t.procedure.input(z.object({ id: z.string() })).mutation(({ input }) => {
        const app = store.apps().find((a) => a.id === input.id);
        if (!app) throw new TRPCError({ code: 'NOT_FOUND', message: 'Unknown app' });
        let stopped = 0;
        for (const x of store.sessions({ states: LIVE_STATES }).filter((x) => x.appId === app.id)) {
          try {
            sessions.stop(x.id);
            stopped++;
          } catch {
            /* already settled */
          }
        }
        let closed = 0;
        for (const n of store.needs().filter((n) => n.appId === app.id && n.status === 'open')) {
          store.resolveNeed(n.id, `${app.name} was removed from Shipwright`);
          closed++;
        }
        store.removeApp(app.id);
        store.notify({
          appId: null,
          source: 'You',
          text: `${app.name} removed from Shipwright (${stopped} session(s) stopped, ${closed} item(s) closed). Its folder stays at ${app.path}.`,
        });
        return { stopped, closed, path: app.path };
      }),
      /** Pause · Stop · Resume · Restart (the current phase from scratch) for a whole app. */
      run: t.procedure
        .input(z.object({ appId: z.string(), action: z.enum(['pause', 'stop', 'resume', 'restart']) }))
        .mutation(async ({ input }) => {
          try {
            return await pipeline.control(input.appId, input.action);
          } catch (e) {
            throw new TRPCError({ code: 'PRECONDITION_FAILED', message: (e as Error).message });
          }
        }),
      setStatus: t.procedure
        .input(z.object({ id: z.string(), status: z.enum(['active', 'paused', 'stopped']) }))
        .mutation(({ input }) => store.setAppStatus(input.id, input.status)),
      /** Markdown documents of an app (13 Home, expanded row): *.md under docs/ and .shipwright/context/, at most 12. */
      docs: t.procedure.input(z.object({ id: z.string() })).query(({ input }) => {
        const app = store.apps().find((a) => a.id === input.id);
        if (!app) return [];
        const out: { root: string; path: string; abs: string }[] = [];
        const walk = (root: string, dir: string, depth: number) => {
          if (out.length >= 12 || depth > 4) return;
          if (!existsSync(dir)) return;
          const entries = readdirSync(dir, { withFileTypes: true });
          for (const e of entries.sort((a, b) => a.name.localeCompare(b.name))) {
            if (out.length >= 12) return;
            if (e.name.startsWith('.') || e.name === 'node_modules') continue;
            const abs = join(dir, e.name);
            if (e.isDirectory()) walk(root, abs, depth + 1);
            else if (e.isFile() && e.name.toLowerCase().endsWith('.md'))
              out.push({ root: relative(app.path, root), path: relative(root, abs), abs });
          }
        };
        for (const sub of ['docs', join('.shipwright', 'context')]) {
          try {
            walk(join(app.path, sub), join(app.path, sub), 0);
          } catch {
            // Unreadable folder: list what was found so far.
          }
        }
        return out;
      }),
    }),

    // ---------- needs you, secrets, notifications (13, 14) ----------
    // ---------- Chat tab: the owner's instructions to one app's agents, while they work ----------
    readiness: readinessRouter(engine, (id) => pipeline.advance(id)),
    instructions: t.router({
      list: t.procedure
        .input(z.object({ appId: z.string() }))
        .query(({ input }) => store.getSetting<AppInstruction[]>(instructionsKey(input.appId), [])),
      /**
       * Sends an instruction to every agent working on the app now (`now`: each pauses after its current step to read
       * it; otherwise it gets it when its current run ends) and keeps it for every later step.
       */
      send: t.procedure
        .input(
          z.object({ appId: z.string(), text: z.string().trim().min(1).max(4000), now: z.boolean().default(true) }),
        )
        .mutation(({ input }) => {
          if (!store.apps().some((a) => a.id === input.appId))
            throw new TRPCError({ code: 'NOT_FOUND', message: 'Unknown app' });
          const delivered: AppInstruction['delivered'] = [];
          for (const s of store.sessions({ appId: input.appId, states: LIVE_STATES, limit: 50 })) {
            try {
              const r = sessions.send(
                s.id,
                `Instruction from the owner (it applies from now on, to this task and the rest of the app): ${input.text}`,
                { interrupt: input.now },
              );
              try {
                pipeline.noteMessage(s.id, input.text);
              } catch {
                /* the note is a convenience */
              }
              delivered.push({ sessionId: s.id, task: s.task, how: r.status });
            } catch {
              /* a session that ended meanwhile gets it as a standing instruction */
            }
          }
          const item: AppInstruction = {
            id: newId('ins_'),
            text: input.text,
            at: new Date().toISOString(),
            active: true,
            delivered,
          };
          const key = instructionsKey(input.appId);
          store.setSetting(key, [...store.getSetting<AppInstruction[]>(key, []), item].slice(-100));
          return item;
        }),
      /** Stops (or starts again) giving an instruction to later steps. */
      setActive: t.procedure
        .input(z.object({ appId: z.string(), id: z.string(), active: z.boolean() }))
        .mutation(({ input }) => {
          const key = instructionsKey(input.appId);
          store.setSetting(
            key,
            store
              .getSetting<AppInstruction[]>(key, [])
              .map((x) => (x.id === input.id ? { ...x, active: input.active } : x)),
          );
        }),
    }),
    needs: t.router({
      list: t.procedure.query(() => store.needs()),
      saveSecret: t.procedure
        .input(z.object({ id: z.string(), name: z.string(), value: z.string().min(1) }))
        .mutation(({ input }) => {
          const n = store.need(input.id);
          const { format } = secrets.set(input.name, input.value);
          store.resolveNeed(input.id, `Saved ${input.name} to the keychain`);
          store.notify({
            appId: n?.appId ?? null,
            source: 'Keychain',
            text: `${input.name} saved${format ? ` (${format})` : ''}`,
          });
          const resumed = n?.blocksSession ? sessions.unblock(n.blocksSession) : undefined;
          return { format, resumed: resumed?.state ?? null };
        }),
      resolve: t.procedure
        .input(z.object({ id: z.string(), note: z.string().default('Done') }))
        .mutation(({ input }) => store.resolveNeed(input.id, input.note)),
      snooze: t.procedure
        .input(z.object({ id: z.string(), minutes: z.number().default(60) }))
        .mutation(({ input }) =>
          store.snoozeNeed(input.id, new Date(Date.now() + input.minutes * 60_000).toISOString()),
        ),
    }),
    secrets: t.router({
      status: t.procedure
        .input(z.object({ names: z.array(z.string()) }))
        .query(({ input }) => secrets.status(input.names)),
      detect: t.procedure.input(z.object({ value: z.string() })).query(({ input }) => detectFormat(input.value)),
      save: t.procedure
        .input(z.object({ name: z.string(), value: z.string() }))
        .mutation(({ input }) => secrets.set(input.name, input.value)),
    }),
    notifications: t.router({
      list: t.procedure.query(() => store.notifications(50)),
      /** Every new notification as it happens (toasts in the app). */
      onNew: t.procedure.subscription(async function* (opts) {
        const queue: Notification[] = [];
        let wake: (() => void) | null = null;
        const off = store.onNotify((n) => {
          queue.push(n);
          wake?.();
        });
        try {
          while (!opts.signal?.aborted) {
            if (!queue.length)
              await new Promise<void>((r) => {
                wake = r;
                opts.signal?.addEventListener('abort', () => r(), { once: true });
              });
            wake = null;
            while (queue.length) yield queue.shift()!;
          }
        } finally {
          off();
        }
      }),
      /** Settings › Notifications: which ones also pop up on the desktop. */
      prefs: t.procedure.query(() => notifyPrefs(store)),
      setPrefs: t.procedure
        .input(
          z.object({
            desktop: z.enum(['all', 'important', 'off']),
            quiet: z
              .object({ from: z.string().regex(/^\d{2}:\d{2}$/), to: z.string().regex(/^\d{2}:\d{2}$/) })
              .nullable(),
            silent: z.boolean(),
          }),
        )
        .mutation(({ input }) => {
          store.setSetting('notify.prefs', input);
          store.setSetting('notify.desktop', input.desktop !== 'off');
          return notifyPrefs(store);
        }),
      /** Sends a test notification (and a desktop alert, if the settings allow one now). */
      test: t.procedure.mutation(() => {
        store.notify({ appId: null, source: 'Rivet', text: 'Test notification: this is how alerts look.' });
        return true;
      }),
      markAllRead: t.procedure.mutation(() => store.markAllRead()),
      markRead: t.procedure.input(z.object({ id: z.string() })).mutation(({ input }) => store.markRead(input.id)),
    }),

    // ---------- spend ----------
    spend: t.router({
      summary: t.procedure.query(() => {
        const today = nowIso().slice(0, 10);
        const t0 = store.spend({ since: today });
        const m = store.spend({ since: monthStart() });
        const cap = store.getSetting('budget.monthUsd', 150);
        return {
          todayTokens: t0.freshTokens + t0.cacheTokens,
          todayCachePct:
            t0.freshTokens + t0.cacheTokens ? (t0.cacheTokens / (t0.freshTokens + t0.cacheTokens)) * 100 : 0,
          monthUsd: m.costUsd,
          monthCapUsd: cap,
        };
      }),
      setMonthCap: t.procedure
        .input(z.object({ usd: z.number().positive() }))
        .mutation(({ input }) => store.setSetting('budget.monthUsd', input.usd)),
    }),

    // ---------- Settings › Budgets ----------
    budgets: t.router({
      state: t.procedure.query(() => budgetState(store)),
      setRules: t.procedure
        .input(
          z.object({
            monthUsd: z.number().min(1).max(100_000).optional(),
            alertPct: z.number().int().min(10).max(99).optional(),
            stopAtCap: z.boolean().optional(),
          }),
        )
        .mutation(({ input }) => {
          if (input.monthUsd !== undefined) store.setSetting('budget.monthUsd', input.monthUsd);
          if (input.alertPct !== undefined) store.setSetting('budget.alertPct', input.alertPct);
          if (input.stopAtCap !== undefined) store.setSetting('budget.stopAtCap', input.stopAtCap);
          checkBudgetAlerts(store);
          for (const a of store.apps()) pipeline.advance(a.id); // a higher cap lets held steps start
          return budgetState(store);
        }),
      setAppBudget: t.procedure
        .input(z.object({ appId: z.string(), usd: z.number().min(0).max(100_000) }))
        .mutation(({ input }) => {
          if (!store.apps().some((a) => a.id === input.appId))
            throw new TRPCError({ code: 'NOT_FOUND', message: 'Unknown app' });
          store.setAppBudget(input.appId, input.usd);
          checkBudgetAlerts(store);
          pipeline.advance(input.appId);
          return budgetState(store);
        }),
    }),

    // ---------- Settings › Keychain: names and where they are used; values never leave the keychain ----------
    keychain: t.router({
      list: t.procedure.query(() => {
        const used = new Map<string, Set<string>>();
        const use = (name: string | null | undefined, by: string) => {
          if (!name) return;
          used.set(name, (used.get(name) ?? new Set()).add(by));
        };
        // An app's own keys live in that app's Workspace › Keys and secrets.
        for (const n of secrets.names()) if (!isAppSecretName(n)) use(n, '');
        for (const a of store.accounts()) use(a.keyName, `API key for ${a.label}`);
        for (const n of store.needs())
          if (n.type === 'SECRET') {
            const name = /`?([A-Z][A-Z0-9_]{2,})`?/.exec(n.title)?.[1];
            if (name) use(name, n.status === 'open' ? 'asked for in Needs you' : 'asked for earlier');
          }
        for (const [name, by] of KNOWN_SECRETS) use(name, by);
        const names = [...used.keys()].sort();
        const stored = new Map(secrets.status(names).map((x) => [x.name, x.stored]));
        return names.map((name) => ({
          name,
          stored: !!stored.get(name),
          usedBy: [...(used.get(name) ?? [])].filter(Boolean),
          guide: guideOf(name),
          lastTest: store.getSetting<(KeyTest & { at: string }) | null>(`keychain.test.${name}`, null),
        }));
      }),
      /** One read-only call to the key's own service with the stored value; the value never leaves the main process. */
      test: t.procedure
        .input(z.object({ name: z.string().regex(/^[A-Z][A-Z0-9_]{1,63}$/) }))
        .mutation(async ({ input }) => {
          const read = (n: string): string | null => {
            try {
              return secrets.inject({ V: n }).V ?? null;
            } catch {
              return null;
            }
          };
          const value = read(input.name);
          if (!value) throw new TRPCError({ code: 'PRECONDITION_FAILED', message: `${input.name} is not stored` });
          const r = await testKey(input.name, value, {
            secret: read,
            resolveBin: (n) => engine.resolveBin(n),
          });
          const saved = { ...r, at: new Date().toISOString() };
          store.setSetting(`keychain.test.${input.name}`, saved);
          return saved;
        }),
      save: t.procedure
        .input(
          z.object({
            name: z.string().regex(/^[A-Z][A-Z0-9_]{1,63}$/, 'Use UPPER_SNAKE_CASE'),
            value: z.string().min(1).max(20_000),
          }),
        )
        .mutation(({ input }) => {
          const { format } = secrets.set(input.name, input.value);
          store.notify({ appId: null, source: 'Keychain', text: `${input.name} saved${format ? ` (${format})` : ''}` });
          return { format };
        }),
      remove: t.procedure
        .input(z.object({ name: z.string().regex(/^[A-Z][A-Z0-9_]{1,63}$/) }))
        .mutation(({ input }) => {
          secrets.delete(input.name);
          store.notify({ appId: null, source: 'Keychain', text: `${input.name} removed from the keychain` });
          return true;
        }),
    }),

    shell: t.router({
      openPath: t.procedure.input(z.object({ path: z.string() })).mutation(async ({ input }) => {
        const err = await safeOpenPath(input.path, (p) => shell.openPath(p));
        if (err) throw new TRPCError({ code: 'FORBIDDEN', message: err });
        return '';
      }),
    }),

    // ---------- team library (company agents and skills, Shipwright's own agents) ----------
    // ---------- app pipeline (12, 22, 23) ----------
    pipeline: t.router({
      view: t.procedure.input(z.object({ appId: z.string() })).query(({ input }) => pipeline.view(input.appId)),
      /** The module plan and checklist (Plan tab): saved audit, or a fresh one when asked or none exists yet. */
      checklist: t.procedure
        .input(z.object({ appId: z.string(), refresh: z.boolean().optional() }))
        .query(({ input }) => {
          const app = store.apps().find((a) => a.id === input.appId);
          if (!app) throw new Error('No such app');
          return (!input.refresh && readChecklist(app.path)) || writeChecklist(app.path);
        }),
      start: t.procedure
        .input(
          z.object({
            appId: z.string(),
            phase: z.enum(['P2', 'P3', 'P4', 'P5', 'P6', 'P7']),
            force: z.boolean().optional(),
          }),
        )
        .mutation(({ input }) => {
          try {
            // `force` re-runs every step without the step cache.
            return pipeline.start(input.appId, input.phase as PhaseId, null, { force: input.force });
          } catch (e) {
            return fail(e);
          }
        }),
      /**
       * The orchestrator at a glance (screen Orchestrator): what each app's pipeline is doing, which sessions run on
       * which login, how full each login is, and the orchestration events (picks, handoffs, retries, gates).
       */
      orchestrator: t.procedure.query(() => {
        const live = store.sessions({
          states: ['queued', 'starting', 'running', 'pausing', 'waiting', 'interrupted', 'paused'],
        });
        const apps = store
          .apps()
          .filter((a) => a.status !== 'stopped')
          .map((a) => {
            let v: ReturnType<typeof pipeline.view> | null = null;
            try {
              v = pipeline.view(a.id);
            } catch {
              v = null;
            }
            const phases = (v?.phases ?? []).filter((p) => p.id !== 'P0');
            const cur =
              phases.find((p) => ['running', 'blocked', 'gate'].includes(p.status)) ??
              phases.find((p) => p.status === 'rejected') ??
              null;
            return {
              id: a.id,
              name: a.name,
              color: a.color,
              status: a.status,
              mode: v?.mode ?? null,
              hold: v?.hold ?? false,
              phases: phases.map((p) => ({ id: p.id, name: p.name, gate: p.gate, status: p.status })),
              needs: store
                .needs()
                .filter((n) => n.appId === a.id && n.status === 'open')
                .map((n) => ({
                  id: n.id,
                  type: n.type,
                  title: n.title,
                  detail: n.detail,
                  secretName: n.secretName ?? null,
                  blocksSession: n.blocksSession ?? null,
                  link: n.link ?? null,
                  createdAt: n.createdAt,
                })),
              current: cur
                ? {
                    id: cur.id,
                    name: cur.name,
                    gate: cur.gate,
                    status: cur.status,
                    attempt: cur.attempt,
                    steps: cur.steps.map((x) => ({
                      id: x.role,
                      label: x.label,
                      title: x.title,
                      team: x.team,
                      kind: x.kind,
                      after: x.after,
                      cached: x.cached,
                      handoffs: x.handoffs,
                      run: x.run ? { status: x.run.status, reason: x.run.reason } : null,
                      module: x.module,
                      blocked: x.blocked,
                      /** Progress proxy for a running agent: fresh tokens so far against the step's estimate. */
                      fresh: x.usage.fresh,
                      estimateFresh: x.estimate.freshTokens,
                      usd: x.usage.usd,
                      session: x.session
                        ? {
                            id: x.session.id,
                            state: x.session.state,
                            model: x.session.model,
                            cli: x.session.cli,
                            startedAt: x.session.startedAt,
                            lastEventAt: x.session.lastEventAt,
                          }
                        : null,
                    })),
                  }
                : null,
            };
          });
        const accounts = store.accounts().map((a) => ({
          id: a.id,
          label: a.label,
          kind: a.kind,
          health: a.health,
          slotsMax: a.slotsMax,
          busy: live.filter((x) => x.accountId === a.id && ['starting', 'running', 'pausing'].includes(x.state)).length,
        }));
        return {
          apps,
          accounts,
          sessions: live.map((x) => ({
            id: x.id,
            appId: x.appId,
            role: x.role,
            task: x.task,
            state: x.state,
            model: x.model,
            cli: x.cli,
            accountId: x.accountId,
            turns: x.turns,
            lineage: x.lineage,
          })),
          /** Agent work finished today (newest first), for the board's Done column. */
          doneToday: store
            .sessions({ states: ['ended'], limit: 200 })
            .filter(
              (x) =>
                !!x.appId &&
                (x.lastEventAt ?? x.startedAt ?? '').slice(0, 10) === new Date().toISOString().slice(0, 10),
            )
            .map((x) => ({
              id: x.id,
              appId: x.appId,
              role: x.role,
              task: x.task,
              model: x.model,
              startedAt: x.startedAt,
              lastEventAt: x.lastEventAt,
              usd: x.costUsd,
            })),
          decisions: store.decisions(12),
          events: activityPage(store, { categories: ['sessions', 'routing', 'needs', 'apps'], limit: 40 }),
        };
      }),
      /**
       * A change after work exists (Ask Rivet › propose_app_change, Pipeline › Changes): the plan documents are
       * updated in place, then only the modules it touches amend their code. Not a re-run of everything.
       */
      change: t.procedure
        .input(
          z.object({
            appId: z.string(),
            title: z.string().min(3).max(80),
            instruction: z.string().min(3).max(4000),
            modules: z.array(z.string().max(60)).max(20).default([]),
            docs: z.boolean().default(true),
          }),
        )
        .mutation(({ input }) => {
          const c = pipeline.change(input.appId, { ...input, from: 'You' });
          setTimeout(() => pipeline.advance(input.appId), 0);
          return c;
        }),
      changes: t.procedure
        .input(z.object({ appId: z.string() }))
        .query(({ input }) => [...pipeline.changes(input.appId)].reverse()),
      revertChange: t.procedure.input(z.object({ appId: z.string(), id: z.string() })).mutation(({ input }) => {
        try {
          return pipeline.revertChange(input.appId, input.id);
        } catch (e) {
          throw new TRPCError({ code: 'BAD_REQUEST', message: (e as Error).message });
        }
      }),
      /** Runs a step again (and the steps after it in its phase) when you are not happy with its result. */
      rerun: t.procedure
        .input(
          z.object({
            appId: z.string(),
            phase: z.enum(['P2', 'P3', 'P4', 'P5', 'P6', 'P7']),
            step: z.string().min(1).max(120),
            note: z.string().max(4000).nullable().default(null),
          }),
        )
        .mutation(({ input }) => {
          try {
            return pipeline.rerun(input.appId, input.phase as PhaseId, input.step, input.note);
          } catch (e) {
            throw new TRPCError({ code: 'PRECONDITION_FAILED', message: (e as Error).message });
          }
        }),
      decide: t.procedure
        .input(
          z.object({
            appId: z.string(),
            phase: z.enum(['P2', 'P3', 'P4', 'P5', 'P6', 'P7']),
            decision: z.enum(['approved', 'rejected']),
            comment: z.string().max(4000).nullable().default(null),
          }),
        )
        .mutation(({ input }) => {
          try {
            return pipeline.decide(input.appId, input.phase as PhaseId, input.decision, input.comment);
          } catch (e) {
            return fail(e);
          }
        }),
      /**
       * A script step's log, read only from the app's .shipwright/logs/ or a module worktree's
       * .shipwright/worktrees/<module>/.shipwright/logs/ (the last 256 kB). `text` is null when the file is gone
       * (a merged module's worktree is removed with its logs).
       */
      log: t.procedure
        .input(z.object({ appId: z.string(), phase: z.enum(['P4', 'P5', 'P6', 'P7']), step: z.string().max(200) }))
        .mutation(({ input }) => {
          const app = store.apps().find((a) => a.id === input.appId);
          if (!app) throw new TRPCError({ code: 'NOT_FOUND', message: 'Unknown app' });
          type Run = { log?: string | null; dir?: string };
          const state = store.getSetting<Record<string, { runs?: Record<string, Run> } | undefined>>(
            `app.${app.id}.pipeline`,
            {},
          );
          const run = state[input.phase]?.runs?.[input.step];
          if (!run?.log) throw new TRPCError({ code: 'BAD_REQUEST', message: 'This step has no log yet' });
          const root = resolve(app.path, '.shipwright');
          const abs = resolve(run.dir ?? app.path, run.log);
          const allowed = (base: string, file: string) => {
            const parts = relative(base, file).split(sep);
            return (
              /\.log$/.test(file) &&
              ((parts.length === 2 && parts[0] === 'logs') ||
                (parts.length === 5 &&
                  parts[0] === 'worktrees' &&
                  !!parts[1] &&
                  parts[1] !== '..' &&
                  parts[2] === '.shipwright' &&
                  parts[3] === 'logs'))
            );
          };
          if (!allowed(root, abs))
            throw new TRPCError({ code: 'BAD_REQUEST', message: 'Only logs in .shipwright/logs can be read here' });
          const path = relative(app.path, abs);
          if (!existsSync(abs)) return { path, text: null, size: 0, truncated: false };
          // Follow links: the real file must still be inside the app's .shipwright.
          if (!allowed(realpathSync(root), realpathSync(abs)) || !statSync(abs).isFile())
            throw new TRPCError({ code: 'BAD_REQUEST', message: 'Only logs in .shipwright/logs can be read here' });
          const size = statSync(abs).size;
          const max = 256_000;
          const buf = readFileSync(abs);
          const text = (size > max ? buf.subarray(size - max) : buf).toString('utf8');
          return { path, text, size, truncated: size > max };
        }),
      /** Turns Discovery (two analysts + reconcile) on or off before Research starts. */
      setDiscovery: t.procedure
        .input(z.object({ appId: z.string(), on: z.boolean() }))
        .mutation(({ input }) => store.setSetting(`app.${input.appId}.discovery`, input.on)),
      /** Guided (stop at every gate) or autopilot (approve G2–G5 when every check passes); runs autopilot at once. */
      setMode: t.procedure
        .input(z.object({ appId: z.string(), mode: z.enum(['guided', 'autopilot']) }))
        .mutation(({ input }) => {
          store.setSetting(`app.${input.appId}.mode`, input.mode);
          return { approved: input.mode === 'autopilot' ? pipeline.autopilot(input.appId) : [] };
        }),
    }),

    // ---------- publishing: Release (P6), Store (P7), Marketing, Bugs, Security, Assets ----------
    publish: t.router({
      /** The store pre-check: catalogue + script checks + the store agent's precheck.json + what you resolved. */
      precheck: t.procedure.input(z.object({ appId: z.string() })).query(({ input }) => {
        const app = appById(input.appId);
        const cat = pub.catalogue(customRules());
        const needs = store.needs().filter((n) => n.appId === app.id && n.title.startsWith('Store · '));
        const ruleOf = (title: string) => title.slice('Store · '.length).split(' · ')[0] ?? '';
        const resolved = Object.fromEntries(
          needs
            .filter((n) => n.status === 'resolved')
            .map((n) => [
              ruleOf(n.title),
              new Date(n.createdAt).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' }),
            ]),
        );
        const p = pub.precheckOf(app.path, cat, resolved, storeOpts(app));
        const sent = store.getSetting<Record<string, string>>(`app.${app.id}.store.sent`, {});
        const live = new Set(store.sessions({ appId: app.id, states: LIVE_STATES }).map((x) => x.id));
        return {
          ...p,
          /** Rule id → the session its fix was sent to (and whether it still runs). */
          sent: Object.fromEntries(
            Object.entries(sent).map(([id, ses]) => [id, { session: ses, live: live.has(ses) }]),
          ),
          /** Manual rules already waiting in Needs you. */
          inNeeds: needs.filter((n) => n.status !== 'resolved').map((n) => ruleOf(n.title)),
        };
      }),
      /** Re-runs the zero-token script checks now (the store agent's checks run with P7). */
      rerun: t.procedure.input(z.object({ appId: z.string() })).mutation(({ input }) => {
        const app = appById(input.appId);
        return { summary: pub.writeStoreScan(app.path, pub.catalogue(customRules()), storeOpts(app)).summary };
      }),
      exportReport: t.procedure.input(z.object({ appId: z.string() })).mutation(({ input }) => {
        const app = appById(input.appId);
        const p = pub.precheckOf(app.path, pub.catalogue(customRules()), {}, storeOpts(app));
        return { path: pub.writeReport(app.path, app.name, p) };
      }),
      /** Failing and warning rules go to the agent each is routed to: one session per agent, through the router. */
      sendFixes: t.procedure.input(z.object({ appId: z.string() })).mutation(({ input }) => {
        const app = appById(input.appId);
        const p = pub.precheckOf(app.path, pub.catalogue(customRules()), {}, storeOpts(app));
        const sent = store.getSetting<Record<string, string>>(`app.${app.id}.store.sent`, {});
        const live = new Set(store.sessions({ appId: app.id, states: LIVE_STATES }).map((x) => x.id));
        const todo = p.checks.filter(
          (c) =>
            (c.result === 'fail' || c.result === 'warning') &&
            c.route &&
            c.route !== 'you' &&
            !(sent[c.id] && live.has(sent[c.id] as string)),
        );
        if (!todo.length) throw new TRPCError({ code: 'BAD_REQUEST', message: 'No fixes to send' });
        const roleOk = (r: string) => {
          try {
            router.role(r);
            return true;
          } catch {
            return false;
          }
        };
        const byRole = new Map<string, typeof todo>();
        for (const c of todo) {
          const role = roleOk(c.route as string) ? (c.route as string) : 'store';
          byRole.set(role, [...(byRole.get(role) ?? []), c]);
        }
        const started: { role: string; ids: string[]; session: string }[] = [];
        for (const [role, list] of byRole) {
          try {
            const { session } = sessions.start({
              appId: app.id,
              role,
              task: `P7 Store · Fix ${list.map((c) => c.id).join(', ')}`,
              cwd: app.path,
              prompt: `The store pre-check for ${app.name} (docs/11-store/precheck.md) found these problems in your area. Fix each one in the code or files you own, run the project checks, then reply with what you changed.\n\n${list
                .map(
                  (c) =>
                    `- ${c.id} (${c.platform === 'apple' ? 'App Store' : 'Google Play'}) ${c.title}: ${c.result}. ${c.evidence}${c.fix ? `\n  Fix: ${c.fix}` : ''}`,
                )
                .join('\n')}\n\nDo not edit docs/11-store/; the next pre-check re-reads your changes.`,
            });
            for (const c of list) sent[c.id] = session.id;
            started.push({ role, ids: list.map((c) => c.id), session: session.id });
          } catch (e) {
            if (!started.length) fail(e);
          }
        }
        store.setSetting(`app.${app.id}.store.sent`, sent);
        store.notify({
          appId: app.id,
          source: 'Rivet',
          text: `${app.name}: ${started.reduce((n, s) => n + s.ids.length, 0)} store fixes sent to ${started.map((s) => s.role).join(', ')}.`,
          link: `/apps/${app.id}/store`,
        });
        return { started };
      }),
      /** Manual rules (demo account, content rating) become Needs-you items; resolving one marks the rule done. */
      manualToNeeds: t.procedure.input(z.object({ appId: z.string() })).mutation(({ input }) => {
        const app = appById(input.appId);
        const p = pub.precheckOf(app.path, pub.catalogue(customRules()), {}, storeOpts(app));
        const open = new Set(
          store
            .needs()
            .filter((n) => n.appId === app.id && n.status !== 'resolved')
            .map((n) => n.title),
        );
        let added = 0;
        for (const c of p.checks.filter((x) => x.result === 'manual')) {
          const title = `Store · ${c.id} · ${c.title}`;
          if (open.has(title)) continue;
          store.openNeed({
            appId: app.id,
            type: 'HUMAN_ONLY',
            title,
            link: `/apps/${app.id}/store`,
            detail: `${app.name}, ${c.platform === 'apple' ? 'App Store Connect' : 'Play Console'}: ${c.fix ?? c.evidence}`,
          });
          added++;
        }
        return { added };
      }),
      addRule: t.procedure
        .input(
          z.object({
            platform: z.enum(['apple', 'google']),
            section: z.string().min(1).max(40),
            id: z.string().min(1).max(40),
            title: z.string().min(3).max(200),
            check: z.enum(['agent', 'manual']).default('agent'),
          }),
        )
        .mutation(({ input }) => {
          const list = customRules().filter((r) => r.id !== input.id);
          list.push({ ...input, route: input.check === 'manual' ? 'you' : 'store' });
          store.setSetting('store.rules.custom', list);
          return list.length;
        }),
      /** Store connect: off by default; turning it on needs its keys in the OS keychain. */
      connect: t.procedure.query(
        () =>
          Object.fromEntries(
            (['apple', 'google'] as const).map((p) => [
              p,
              {
                on: store.getSetting<boolean>(`store.connect.${p}`, false) === true,
                needs: pub.CONNECT_NEEDS[p].map((n) => ({ ...n, stored: secrets.has(n.name) })),
              },
            ]),
          ) as Record<'apple' | 'google', { on: boolean; needs: { name: string; what: string; stored: boolean }[] }>,
      ),
      setConnect: t.procedure
        .input(z.object({ platform: z.enum(['apple', 'google']), on: z.boolean() }))
        .mutation(({ input }) => {
          const missing = pub.CONNECT_NEEDS[input.platform].filter((n) => !secrets.has(n.name)).map((n) => n.name);
          if (input.on && missing.length)
            throw new TRPCError({
              code: 'BAD_REQUEST',
              message: `Store connect needs ${missing.join(', ')} in the keychain first`,
            });
          store.setSetting(`store.connect.${input.platform}`, input.on);
          return input.on;
        }),
      release: t.procedure.input(z.object({ appId: z.string() })).query(({ input }) => {
        const app = appById(input.appId);
        return {
          ...pub.releaseOf(app.path),
          firebase: pub.firebaseState(
            store.getSetting<{ appId?: string; groups?: string[] } | null>(`app.${app.id}.firebase`, null),
            !!engine.resolveBin('firebase'),
            secrets.has('FIREBASE_TOKEN'),
          ),
        };
      }),
      setFirebase: t.procedure
        .input(
          z.object({
            appId: z.string(),
            firebaseAppId: z
              .string()
              .trim()
              .regex(
                /^\d+:\d+:(android|ios|web):[0-9a-f]+$/,
                'A Firebase app id looks like 1:1234567890:android:abc123',
              ),
            groups: z.array(z.string().trim().min(1).max(60)).max(20),
          }),
        )
        .mutation(({ input }) => {
          const app = appById(input.appId);
          store.setSetting(`app.${app.id}.firebase`, { appId: input.firebaseAppId, groups: input.groups });
          return true;
        }),
      /** Shows a release artifact (under build/) in the file manager. */
      showArtifact: t.procedure.input(z.object({ appId: z.string(), path: z.string() })).mutation(({ input }) => {
        const app = appById(input.appId);
        const abs = resolve(app.path, input.path);
        if (!abs.startsWith(resolve(app.path, 'build') + sep) || !existsSync(abs))
          throw new TRPCError({ code: 'BAD_REQUEST', message: 'No such artifact' });
        shell.showItemInFolder(abs);
        return true;
      }),
      marketing: t.procedure.input(z.object({ appId: z.string() })).query(({ input }) => {
        const app = appById(input.appId);
        const team = store.roles().filter((r) => r.team === 'marketing');
        const all = store.sessions({ appId: app.id, limit: 500 });
        return {
          ...pub.marketingOf(app.path),
          agents: team.map((r) => {
            const last = all.find((x) => x.role === r.role) ?? null;
            return {
              role: r.role,
              label: r.label,
              why: r.why,
              model: r.models[0] ?? null,
              effort: r.effort,
              last: last
                ? { id: last.id, state: last.state, task: last.task, at: last.lastEventAt, usd: last.costUsd }
                : null,
            };
          }),
          sessions: all
            .filter((x) => team.some((r) => r.role === x.role))
            .slice(0, 12)
            .map((x) => ({
              id: x.id,
              role: x.role,
              task: x.task,
              state: x.state,
              at: x.lastEventAt,
              summary: x.summary,
            })),
        };
      }),
      bugs: t.procedure
        .input(z.object({ appId: z.string() }))
        .query(({ input }) => pub.bugsOf(appById(input.appId).path)),
      assets: t.procedure
        .input(z.object({ appId: z.string() }))
        .query(({ input }) => pub.assetsOf(appById(input.appId).path)),
    }),

    // ---------- documents (24) ----------
    docs: t.router({
      /** Every file under docs/, with front matter status/owner and whether you changed it since the last commit. */
      tree: t.procedure.input(z.object({ appId: z.string() })).query(({ input }) => {
        const { app, root } = docPath(input.appId, 'docs');
        if (!existsSync(root)) return { root: relative(app.path, root), files: [], signed: null };
        const dirty = new Set(
          (git(app.path, ['status', '--porcelain', '--', 'docs']) ?? '')
            .split('\n')
            .filter(Boolean)
            .map((l) => l.slice(3).trim().replace(/^"|"$/g, '')),
        );
        const files: {
          path: string;
          dir: boolean;
          depth: number;
          status: string | null;
          owner: string | null;
          edited: boolean;
          size: number;
        }[] = [];
        const walk = (dir: string, depth: number) => {
          if (depth > 5 || files.length > 600) return;
          for (const e of readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
            if (e.name.startsWith('.')) continue;
            const abs = join(dir, e.name);
            const rel = relative(app.path, abs);
            if (e.isDirectory()) {
              files.push({ path: rel, dir: true, depth, status: null, owner: null, edited: false, size: 0 });
              walk(abs, depth + 1);
            } else {
              let props: Record<string, string | string[]> = {};
              const size = statSync(abs).size;
              if (/\.md$/i.test(e.name) && size < 512_000) props = frontMatter(readFileSync(abs, 'utf8')).props;
              const one = (v: unknown) => (typeof v === 'string' ? v : null);
              files.push({
                path: rel,
                dir: false,
                depth,
                status: one(props.status),
                owner: one(props.owner),
                edited: [...dirty].some((d) => d === rel || (d.endsWith('/') && rel.startsWith(d))),
                size,
              });
            }
          }
        };
        walk(root, 0);
        const g3 = pipeline.view(input.appId).phases.find((p) => p.id === 'P3')?.decision;
        return { root: relative(app.path, root), files, signed: g3?.decision === 'approved' ? g3 : null };
      }),
      /** One document: text, front matter, the diff of uncommitted edits and the commit history of the file. */
      read: t.procedure.input(z.object({ appId: z.string(), path: z.string() })).query(({ input }) => {
        const { app, abs } = docPath(input.appId, input.path);
        if (!existsSync(abs) || statSync(abs).isDirectory()) return null;
        const size = statSync(abs).size;
        const text =
          size > 1_000_000
            ? `${readFileSync(abs, 'utf8').slice(0, 1_000_000)}\n\n… (truncated)`
            : readFileSync(abs, 'utf8');
        const rel = relative(app.path, abs);
        const diff = git(app.path, ['diff', '--no-color', '-U3', 'HEAD', '--', rel]);
        const tracked = git(app.path, ['ls-files', '--error-unmatch', '--', rel]) !== null;
        const history = (git(app.path, ['log', '--format=%H%x09%an%x09%aI%x09%s', '-n', '20', '--', rel]) ?? '')
          .split('\n')
          .filter(Boolean)
          .map((l) => {
            const [hash = '', author = '', at = '', subject = ''] = l.split('\t');
            return { hash, author, at, subject };
          });
        const parsed = /\.md$/i.test(rel) ? frontMatter(text) : { props: {}, body: text };
        return {
          path: rel,
          abs,
          text,
          props: parsed.props,
          body: parsed.body,
          tracked,
          diff: diff ?? '',
          history,
          tokens: Math.round(text.length / 4),
        };
      }),
      /** Saves your edit. Agents read the new text from their next session. */
      write: t.procedure
        .input(z.object({ appId: z.string(), path: z.string(), text: z.string().max(2_000_000) }))
        .mutation(({ input }) => {
          const { abs } = docPath(input.appId, input.path);
          if (!/\.(md|json|txt)$/i.test(abs))
            throw new TRPCError({ code: 'BAD_REQUEST', message: 'Only .md, .json and .txt files can be edited here' });
          mkdirSync(join(abs, '..'), { recursive: true });
          writeFileSync(abs, input.text);
          // An edited document changes what agents read: drop the app's cached step results.
          engine.cache?.invalidateTagNow(`app:${input.appId}`);
          return true;
        }),
      /** Opens the docs folder (or one file) in the system editor. */
      open: t.procedure
        .input(z.object({ appId: z.string(), path: z.string().optional() }))
        .mutation(async ({ input }) => {
          const { abs } = docPath(input.appId, input.path ?? 'docs');
          return (await safeOpenPath(abs, (p) => shell.openPath(p))) === '';
        }),
    }),

    vault: t.router({
      /**
       * Live activity for the graph: every time an agent of this app reads or writes a file (a tool line), and
       * every session state change. Files are vault-relative paths; `known` is false for files outside the index.
       */
      onActivity: t.procedure.input(z.object({ appId: z.string() })).subscription(async function* (opts) {
        type Ev =
          | {
              type: 'touch';
              sessionId: string;
              role: string;
              path: string;
              kind: 'read' | 'wrote';
              known: boolean;
              at: string;
            }
          | { type: 'session'; sessionId: string; role: string; state: string; at: string };
        const app = store.apps().find((a) => a.id === opts.input.appId);
        if (!app) return;
        const queue: Ev[] = [];
        let wake: (() => void) | null = null;
        const push = (e: Ev) => {
          queue.push(e);
          wake?.();
        };
        const appOfSession = new Map<string, string | null>();
        const onLine = (ev: { sessionId: string; kind: string; text: string; at: string }) => {
          if (ev.kind !== 'tool') return;
          if (!appOfSession.has(ev.sessionId))
            appOfSession.set(ev.sessionId, store.session(ev.sessionId)?.appId ?? null);
          if (appOfSession.get(ev.sessionId) !== app.id) return;
          const index = engine.memory.vault(app.id, false);
          const known = new Set(index?.notes.map((n) => n.id) ?? []);
          const role = store.session(ev.sessionId)?.role ?? '';
          // Match against every file path, so code files outside the note index still light up.
          const all = new Proxy(known, { get: (t, k) => (k === 'has' ? () => true : Reflect.get(t, k)) });
          for (const t of sessionTouches([{ sessionId: ev.sessionId, text: ev.text }], app.path, all))
            push({
              type: 'touch',
              sessionId: ev.sessionId,
              role,
              path: t.path,
              kind: t.kind,
              known: known.has(t.path),
              at: ev.at,
            });
        };
        const onChange = (s?: SessionRow) => {
          if (s?.appId === app.id)
            push({ type: 'session', sessionId: s.id, role: s.role, state: s.state, at: nowIso() });
        };
        sessions.on('line', onLine);
        sessions.on('change', onChange);
        try {
          while (!opts.signal?.aborted) {
            if (!queue.length)
              await new Promise<void>((r) => {
                wake = r;
                opts.signal?.addEventListener('abort', () => r(), { once: true });
              });
            wake = null;
            while (queue.length) yield queue.shift()!;
          }
        } finally {
          sessions.off('line', onLine);
          sessions.off('change', onChange);
        }
      }),
      /** The app folder as an Obsidian-like graph: notes, links, and sessions with what they read or wrote. */
      graph: t.procedure
        .input(z.object({ appId: z.string(), fresh: z.boolean().default(false) }))
        .query(({ input }) => {
          const app = store.apps().find((a) => a.id === input.appId);
          if (!app) return fail(new Error('Unknown app'));
          const index = engine.memory.vault(input.appId, input.fresh);
          if (!index) return { app, missing: true as const };
          const degree = new Map<string, number>();
          for (const l of index.links) {
            degree.set(l.from, (degree.get(l.from) ?? 0) + 1);
            degree.set(l.to, (degree.get(l.to) ?? 0) + 1);
          }
          const recent = store.sessions({ appId: input.appId, limit: 60 });
          const known = new Set(index.notes.map((n) => n.id));
          const touches = sessionTouches(store.toolLines(recent.map((s) => s.id)), app.path, known);
          return {
            app,
            missing: false as const,
            root: index.root,
            builtAt: index.builtAt,
            codegraph: index.codegraph,
            indexing: engine.memory.indexing(input.appId),
            truncated: index.truncated,
            notes: index.notes.map((n) => ({ ...n, degree: degree.get(n.id) ?? 0 })),
            links: index.links,
            sessions: recent
              .filter(
                (s) =>
                  touches.some((t) => t.sessionId === s.id) ||
                  ['running', 'paused', 'waiting', 'blocked'].includes(s.state),
              )
              .map((s) => ({
                id: s.id,
                role: s.role,
                task: s.task,
                state: s.state,
                model: s.model,
                cli: s.cli,
                lastEventAt: s.lastEventAt,
                warmUntil: engine.memory.warmUntil(s),
              })),
            touches,
          };
        }),
      /** One note: properties, a preview, links out, backlinks and the sessions that read or wrote it. */
      note: t.procedure.input(z.object({ appId: z.string(), id: z.string() })).query(({ input }) => {
        const app = store.apps().find((a) => a.id === input.appId);
        const index = engine.memory.vault(input.appId);
        if (!app || !index) return fail(new Error('Unknown app'));
        const byId = new Map(index.notes.map((n) => [n.id, n]));
        const note = byId.get(input.id);
        if (!note) return fail(new Error('Note not found'));
        let preview = '';
        try {
          preview = readFileSync(join(app.path, note.id), 'utf8').slice(0, 6000);
        } catch {
          preview = '';
        }
        const brief = (id: string, kind: string) => {
          const n = byId.get(id);
          return { id, title: n?.title ?? id, group: n?.group ?? 'docs', kind };
        };
        const recent = store.sessions({ appId: input.appId, limit: 200 });
        const touches = sessionTouches(store.toolLines(recent.map((s) => s.id)), app.path, new Set([note.id]));
        const handoffs = index.notes.filter((n) => n.group === 'sessions');
        return {
          note,
          abs: join(app.path, note.id),
          preview,
          linksOut: index.links.filter((l) => l.from === note.id).map((l) => brief(l.to, l.kind)),
          backlinks: index.links.filter((l) => l.to === note.id).map((l) => brief(l.from, l.kind)),
          readBy: touches.flatMap((t) => {
            const s = recent.find((x) => x.id === t.sessionId);
            if (!s) return [];
            return [
              {
                id: s.id,
                role: s.role,
                state: s.state,
                model: s.model,
                kind: t.kind,
                lastEventAt: s.lastEventAt,
                warmUntil: engine.memory.warmUntil(s),
                handoffNote: handoffs.find((h) => h.id.endsWith(`-${s.id.slice(-6)}.md`))?.id ?? null,
              },
            ];
          }),
        };
      }),
      reindex: t.procedure.input(z.object({ appId: z.string() })).mutation(({ input }) => {
        engine.memory.ensureIndexed(input.appId);
        const v = engine.memory.vault(input.appId, true);
        return { notes: v?.notes.length ?? 0, links: v?.links.length ?? 0, codegraph: v?.codegraph ?? false };
      }),
      openNote: t.procedure.input(z.object({ appId: z.string(), id: z.string() })).mutation(({ input }) => {
        const app = store.apps().find((a) => a.id === input.appId);
        if (!app) return fail(new Error('Unknown app'));
        // Only notes the vault indexed (paths inside the app folder) can be opened.
        if (!engine.memory.vault(app.id, false)?.notes.some((n) => n.id === input.id))
          return fail(new Error('Not a note of this app'));
        const abs = resolve(app.path, input.id);
        if (!abs.startsWith(resolve(app.path) + sep)) return fail(new Error('Not a note of this app'));
        return safeOpenPath(abs, (p) => shell.openPath(p));
      }),
      /** Opens the app folder as a vault in Obsidian (obsidian:// URL); returns false if nothing handles it. */
      openInObsidian: t.procedure.input(z.object({ appId: z.string() })).mutation(async ({ input }) => {
        const app = store.apps().find((a) => a.id === input.appId);
        if (!app) return fail(new Error('Unknown app'));
        try {
          await shell.openExternal(`obsidian://open?path=${encodeURIComponent(app.path)}`);
          return true;
        } catch {
          return false;
        }
      }),
    }),

    // ---------- design viewer (P4 screens in docs/06-design) ----------
    design: t.router({
      /**
       * Is Pencil ready for this app's designers? Pencil's tools act only on its active document, so design steps
       * wait until it is this app's docs/06-design/app.pen; `steps` says exactly what to do when it is not.
       */
      pencil: t.procedure
        .input(z.object({ appId: z.string(), fresh: z.boolean().optional() }))
        .query(async ({ input }) => {
          const app = store.apps().find((a) => a.id === input.appId);
          if (!app) throw new TRPCError({ code: 'NOT_FOUND', message: 'Unknown app' });
          const guard = engine.pencilGuard;
          if (!guard) return null;
          const st = input.fresh ? await guard.probe(app.id, app.path) : guard.check(app.id, app.path);
          return { ...st, steps: guardSteps(st) };
        }),
      /** "Use this file": design this app in the document Pencil has open (one that already has designs). */
      usePencilFile: t.procedure.input(z.object({ appId: z.string() })).mutation(async ({ input }) => {
        const app = store.apps().find((a) => a.id === input.appId);
        if (!app) throw new TRPCError({ code: 'NOT_FOUND', message: 'Unknown app' });
        if (!engine.pencilGuard) throw new TRPCError({ code: 'PRECONDITION_FAILED', message: 'Pencil is not set up' });
        try {
          const st = await engine.pencilGuard.use(app.id, app.path);
          return { ...st, steps: guardSteps(st) };
        } catch (e) {
          throw new TRPCError({ code: 'BAD_REQUEST', message: (e as Error).message });
        }
      }),

      get: t.procedure.input(z.object({ appId: z.string() })).query(({ input }) => {
        const app = store.apps().find((a) => a.id === input.appId);
        if (!app) throw new TRPCError({ code: 'NOT_FOUND', message: 'Unknown app' });
        // Who drew it: the design-system and screen sessions of P4 ("Created with …" under the canvas).
        return {
          ...readDesign(app.path),
          research: readUiResearch(app.path, (p) => {
            try {
              return readFileSync(p);
            } catch {
              return null;
            }
          }),
          researchBy: madeBy(store, app.id, 'P4', 'design:research').at(-1) ?? null,
          madeBy: [...madeBy(store, app.id, 'P4', 'design-system'), ...madeBy(store, app.id, 'P4', 'screens:')].filter(
            (m, i, all) => all.findIndex((x) => x.model === m.model) === i,
          ),
        };
      }),
      /** Opens a file from docs/06-design (an image, the .pen file) with the system's default app. */
      open: t.procedure.input(z.object({ appId: z.string(), file: z.string() })).mutation(async ({ input }) => {
        const app = store.apps().find((a) => a.id === input.appId);
        const abs = app ? resolveDesignFile(app.path, input.file) : null;
        if (!abs || !existsSync(abs))
          throw new TRPCError({ code: 'BAD_REQUEST', message: 'Only files in docs/06-design can be opened here' });
        const err = await shell.openPath(abs);
        if (err) throw new TRPCError({ code: 'INTERNAL_SERVER_ERROR', message: err });
        return true;
      }),
      /** Fires (debounced) whenever something under docs/06-design changes, including the folder appearing. */
      onChange: t.procedure.input(z.object({ appId: z.string() })).subscription(async function* (opts) {
        const app = store.apps().find((a) => a.id === opts.input.appId);
        if (!app) return;
        let pending = 0;
        let wake: (() => void) | null = null;
        const stop = watchDesign(app.path, () => {
          pending++;
          wake?.();
        });
        try {
          while (!opts.signal?.aborted) {
            if (!pending)
              await new Promise<void>((r) => {
                wake = r;
                opts.signal?.addEventListener('abort', () => r(), { once: true });
              });
            wake = null;
            if (pending) {
              pending = 0;
              yield { at: nowIso() };
            }
          }
        } finally {
          stop();
        }
      }),
    }),

    // ---------- workspace: the app's code in the app folder and every module worktree (read-only) ----------
    workspace: (() => {
      const appOf = (appId: string) => {
        const app = store.apps().find((a) => a.id === appId);
        if (!app) throw new TRPCError({ code: 'NOT_FOUND', message: 'Unknown app' });
        return app;
      };
      const safe = <T>(f: () => T): T => {
        try {
          return f();
        } catch (e) {
          if (e instanceof TRPCError) throw e;
          return fail(e);
        }
      };
      const At = z.object({ appId: z.string(), root: z.string().default('main') });
      return t.router({
        /**
         * Agents › Workspace: every app's folder and module worktrees, with the agent working in each right now.
         * Reads git only (no tokens); an app whose folder is gone shows as missing.
         */
        overview: t.procedure.query(() => {
          const live = store.sessions({ states: ['queued', 'starting', 'running', 'pausing', 'waiting', 'paused'] });
          return store
            .apps()
            .filter((a) => a.status !== 'stopped')
            .map((a) => {
              const exists = existsSync(a.path);
              let roots: ReturnType<typeof ws.listRoots> = [];
              if (exists)
                try {
                  roots = ws.listRoots(a.path);
                } catch {
                  roots = [];
                }
              return {
                id: a.id,
                name: a.name,
                color: a.color,
                path: a.path,
                exists,
                roots: roots.map((r) => ({
                  id: r.id,
                  module: r.module,
                  rel: r.rel,
                  branch: r.branch,
                  ahead: r.ahead,
                  changed: r.changed,
                  agents: live
                    .filter((x) => x.appId === a.id && (x.cwd === r.path || x.cwd.startsWith(`${r.path}/`)))
                    .filter((x) => r.id !== 'main' || !x.cwd.includes('/.shipwright/worktrees/'))
                    .map((x) => ({ id: x.id, role: x.role, state: x.state, model: x.model })),
                })),
              };
            });
        }),
        /** `main` and every module worktree, with branch, commits ahead of main and uncommitted files. */
        roots: t.procedure.input(z.object({ appId: z.string() })).query(({ input }) => {
          const app = appOf(input.appId);
          if (!existsSync(app.path)) return { path: app.path, exists: false, hasCode: false, roots: [] };
          const roots = safe(() => ws.listRoots(app.path));
          return { path: app.path, exists: true, hasCode: ws.hasCode(app.path, roots), roots };
        }),
        /** One folder of a root (lazy tree). */
        list: t.procedure.input(At.extend({ dir: z.string().default('') })).query(({ input }) => {
          const app = appOf(input.appId);
          return safe(() => ws.listDir(ws.rootPath(app.path, input.root), input.dir));
        }),
        /** Uncommitted changes of a root (git status badges). */
        status: t.procedure.input(At).query(({ input }) => {
          const app = appOf(input.appId);
          return safe(() => ws.status(ws.rootPath(app.path, input.root)));
        }),
        /** Files whose name contains the query. */
        search: t.procedure.input(At.extend({ q: z.string().max(200) })).query(({ input }) => {
          const app = appOf(input.appId);
          return safe(() => ws.searchFiles(ws.rootPath(app.path, input.root), input.q));
        }),
        read: t.procedure.input(At.extend({ path: z.string() })).query(({ input }) => {
          const app = appOf(input.appId);
          return safe(() => ws.readFile(ws.rootPath(app.path, input.root), input.path));
        }),
        /** A file's diff: vs HEAD in the app folder, vs main in a worktree. */
        diff: t.procedure.input(At.extend({ path: z.string() })).query(({ input }) => {
          const app = appOf(input.appId);
          return safe(() => ws.diffFile(app.path, input.root, input.path));
        }),
        log: t.procedure.input(At.extend({ n: z.number().int().min(1).max(200).default(15) })).query(({ input }) => {
          const app = appOf(input.appId);
          return safe(() => ws.log(app.path, input.root, input.n));
        }),
        commit: t.procedure.input(At.extend({ hash: z.string() })).query(({ input }) => {
          const app = appOf(input.appId);
          return safe(() => ws.commitDetail(app.path, input.root, input.hash));
        }),
        /** Sessions of this app that read or wrote the file (in this root), newest first. */
        touches: t.procedure.input(At.extend({ path: z.string() })).query(({ input }) => {
          const app = appOf(input.appId);
          const rel = input.path.replace(/^\.\/+/, '');
          const known = new Set([rel, input.root === 'main' ? rel : `.shipwright/worktrees/${input.root}/${rel}`]);
          const recent = store.sessions({ appId: input.appId, limit: 200 });
          const byId = new Map<string, { kind: 'read' | 'wrote' }>();
          for (const hit of sessionTouches(store.toolLines(recent.map((s) => s.id)), app.path, known)) {
            const prev = byId.get(hit.sessionId);
            if (!prev || hit.kind === 'wrote') byId.set(hit.sessionId, { kind: hit.kind });
          }
          return recent
            .filter((s) => byId.has(s.id))
            .sort((a, b) => (a.lastEventAt < b.lastEventAt ? 1 : -1))
            .slice(0, 20)
            .map((s) => ({
              id: s.id,
              role: s.role,
              task: s.task,
              state: s.state,
              lastEventAt: s.lastEventAt,
              kind: byId.get(s.id)?.kind ?? 'read',
            }));
        }),
        /** Opens a file (or the root folder) with the system's default app. */
        open: t.procedure.input(At.extend({ path: z.string().optional() })).mutation(async ({ input }) => {
          const app = appOf(input.appId);
          const abs = safe(() => {
            const root = ws.rootPath(app.path, input.root);
            return input.path ? ws.resolveIn(root, input.path) : root;
          });
          const err = await shell.openPath(abs);
          if (err) throw new TRPCError({ code: 'INTERNAL_SERVER_ERROR', message: err });
          return true;
        }),
        /** Fires (debounced 500 ms) with the changed paths whenever a visible file of the root changes. */
        onChange: t.procedure.input(At).subscription(async function* (opts) {
          const app = store.apps().find((a) => a.id === opts.input.appId);
          if (!app) return;
          let root: string;
          try {
            root = ws.rootPath(app.path, opts.input.root);
          } catch {
            return;
          }
          const changed = new Set<string>();
          let wake: (() => void) | null = null;
          const stop = ws.watchRoot(root, (paths) => {
            for (const p of paths) changed.add(p);
            wake?.();
          });
          try {
            while (!opts.signal?.aborted) {
              if (!changed.size)
                await new Promise<void>((r) => {
                  wake = r;
                  opts.signal?.addEventListener('abort', () => r(), { once: true });
                });
              wake = null;
              if (changed.size) {
                const paths = [...changed].slice(0, 200);
                changed.clear();
                yield { at: nowIso(), paths };
              }
            }
          } finally {
            stop();
          }
        }),
      });
    })(),

    // ---------- ops screens: 37 Tokens and cost, 30 Security review, 28 Asset studio, 31 Device lab (ops.ts) ----------
    ops: (() => {
      const appOf = (appId: string) => {
        const app = store.apps().find((a) => a.id === appId);
        if (!app) throw new TRPCError({ code: 'NOT_FOUND', message: 'Unknown app' });
        return app;
      };
      /** A pipeline step's status for the ops screens (P5 scans, security review, device QA). */
      const stepsOf = (appId: string, ids: string[]) => {
        try {
          const p5 = pipeline.view(appId).phases.find((p) => p.id === 'P5');
          return Object.fromEntries(
            ids.map((id) => {
              const s = p5?.steps.find((x) => x.id === id);
              return [
                id,
                s
                  ? {
                      title: s.title,
                      run: s.run,
                      session: s.session ? { id: s.session.id, state: s.session.state, model: s.session.model } : null,
                      cached: s.cached,
                    }
                  : null,
              ];
            }),
          );
        } catch {
          return Object.fromEntries(ids.map((id) => [id, null]));
        }
      };
      const labBusy = new Set<string>();
      return t.router({
        tokens: t.procedure
          .input(z.object({ appId: z.string().nullable(), days: z.number().int().min(1).max(90).default(10) }))
          .query(({ input }) => {
            const report = ops.tokenReport(store, input);
            const apps = store.apps();
            return {
              ...report,
              monthCapUsd: store.getSetting('budget.monthUsd', 150),
              monthUsd: store.spend({ since: monthStart(), appId: input.appId ?? undefined }).costUsd,
              apps: apps.map((a) => ({ id: a.id, name: a.name, color: a.color, budgetUsd: a.budgetUsd })),
            };
          }),
        security: t.procedure.input(z.object({ appId: z.string() })).query(({ input }) => {
          const app = appOf(input.appId);
          return {
            ...ops.securityReport(app.path),
            steps: stepsOf(app.id, ['scan:secrets', 'scan:deps', 'security']),
          };
        }),
        assets: t.procedure.input(z.object({ appId: z.string() })).query(({ input }) => {
          const app = appOf(input.appId);
          return ops.listAssets(app.path);
        }),
        /** Connected devices, one `adb devices -l` (the sidebar count polls this). */
        devices: t.procedure.query(async () => {
          const lab = localDevice();
          const rows = lab ? await lab.device.list().catch(() => []) : [];
          return { adb: lab?.adb ?? null, devices: rows };
        }),
        /** The Device lab: devices with details, agents driving now, open questions, runs per app. */
        lab: t.procedure.query(async () => {
          const o = await labOverview(store, deviceControl(SHIPWRIGHT_HOME));
          return {
            ...o,
            runs: o.runs.map((r) => ({ ...r, step: stepsOf(r.appId, ['qa-device'])['qa-device'] ?? null })),
          };
        }),
        /** A small screenshot of a device (polled only while the Device lab is open). */
        thumb: t.procedure
          .input(
            z.object({
              serial: z.string().regex(/^[A-Za-z0-9._:-]{1,128}$/),
              size: z.number().int().min(120).max(720).default(360),
            }),
          )
          .query(({ input }) => thumbnail(input.serial, input.size)),
        logcat: t.procedure
          .input(
            z.object({
              serial: z.string().regex(/^[A-Za-z0-9._:-]{1,128}$/),
              level: z.enum(['V', 'D', 'I', 'W', 'E', 'F']).default('W'),
              contains: z.string().max(100).optional(),
            }),
          )
          .query(async ({ input }) => {
            const lab = localDevice();
            if (!lab) throw new TRPCError({ code: 'PRECONDITION_FAILED', message: 'adb not found' });
            const lines = await lab.device.logcat(input.serial, 600, {
              level: input.level,
              ...(input.contains ? { contains: input.contains } : {}),
            });
            return lines.slice(-200);
          }),
        /** Installs the newest build of an app (Flutter/Gradle outputs) on a device. */
        installLatest: t.procedure
          .input(z.object({ appId: z.string(), serial: z.string().regex(/^[A-Za-z0-9._:-]{1,128}$/) }))
          .mutation(async ({ input }) => {
            const app = appOf(input.appId);
            const lab = localDevice();
            if (!lab) throw new TRPCError({ code: 'PRECONDITION_FAILED', message: 'adb not found' });
            const apk = latestApk(app.path);
            if (!apk) throw new TRPCError({ code: 'NOT_FOUND', message: `${app.name} has no APK build yet` });
            const out = await lab.device.install(input.serial, apk);
            store.event('device.install', { appId: app.id, serial: input.serial, apk: relative(app.path, apk) });
            return { apk: relative(app.path, apk), out: out.split('\n').at(-1) ?? '' };
          }),
        /** Runs an app's saved flows on a device, in-process (no agent, no tokens). */
        runFlows: t.procedure
          .input(z.object({ appId: z.string(), serial: z.string().regex(/^[A-Za-z0-9._:-]{1,128}$/) }))
          .mutation(async ({ input }) => {
            const app = appOf(input.appId);
            if (labBusy.has(input.serial))
              throw new TRPCError({ code: 'CONFLICT', message: 'Flows are already running on this device' });
            labBusy.add(input.serial);
            try {
              const r = await runSavedFlows(app.path, {
                serial: input.serial,
                source: 'lab',
                appId: packageOf(app.path),
              });
              store.event(
                'device.flows',
                { appId: app.id, serial: input.serial, passed: r.summary.passed, flows: r.summary.flows },
                { appId: app.id },
              );
              return r.summary;
            } finally {
              labBusy.delete(input.serial);
            }
          }),
        /** Answers an agent's question (ask_user / request_approval); the waiting agent continues. */
        answer: t.procedure
          .input(z.object({ askId: z.string().regex(/^ask_\w+$/), text: z.string().min(1).max(4000) }))
          .mutation(({ input }) => {
            answerAsk(deviceControl(SHIPWRIGHT_HOME), input.askId, input.text);
            syncAsks(store, deviceControl(SHIPWRIGHT_HOME), { hold: (id, on) => sessions.holdClock(id, on) });
            return true;
          }),
        /** Agents' open questions by Needs-you item: the Pipeline answers them in place. */
        asks: t.procedure.query(() => askNeeds(store, deviceControl(SHIPWRIGHT_HOME))),
      });
    })(),

    // ---------- cache and token savers (docs/build/12-tokens-and-cache.md) ----------
    cache: t.router({
      /** Settings for the step cache, shared knowledge, terse output, RTK, strict MCP and Redis. */
      settings: t.procedure.query(() => {
        const get = (k: TokenSetting) => store.getSetting<unknown>(k, TOKEN_DEFAULTS[k]);
        return {
          steps: get('cache.steps') !== false,
          shared: get('cache.shared') !== false,
          researchTtlDays: Number(get('cache.researchTtlDays')) || 30,
          redisUrl: String(get('cache.redisUrl') ?? ''),
          terse: get('tokens.terse') === true,
          rtk: get('tokens.rtk') as boolean | null,
          rtkBin: engine.resolveBin('rtk'),
          strictMcp: get('tokens.strictMcp') !== false,
          isolateUser: get('tokens.isolateUser') !== false,
        };
      }),
      setSettings: t.procedure
        .input(
          z.object({
            steps: z.boolean().optional(),
            shared: z.boolean().optional(),
            researchTtlDays: z.number().int().min(1).max(365).optional(),
            redisUrl: z.string().max(500).optional(),
            terse: z.boolean().optional(),
            rtk: z.boolean().nullable().optional(),
            strictMcp: z.boolean().optional(),
            isolateUser: z.boolean().optional(),
          }),
        )
        .mutation(async ({ input }) => {
          const map: Record<string, TokenSetting> = {
            steps: 'cache.steps',
            shared: 'cache.shared',
            researchTtlDays: 'cache.researchTtlDays',
            redisUrl: 'cache.redisUrl',
            terse: 'tokens.terse',
            rtk: 'tokens.rtk',
            strictMcp: 'tokens.strictMcp',
            isolateUser: 'tokens.isolateUser',
          };
          for (const [k, v] of Object.entries(input)) {
            const key = map[k];
            if (key && v !== undefined) store.setSetting(key, k === 'redisUrl' ? String(v).trim() : v);
          }
          if (input.redisUrl !== undefined) await engine.reconnectCache();
          return true;
        }),
      /** Saved by cache: steps and checks reused, shared items injected, estimated tokens and $ not spent again. */
      stats: t.procedure
        .input(z.object({ days: z.number().default(30), appId: z.string().optional() }))
        .query(async ({ input }) => {
          const since = new Date(Date.now() - input.days * 86_400_000).toISOString().slice(0, 10);
          const s = store.cacheSavings({ since, appId: input.appId ?? null });
          const zero = { hits: 0, tokens: 0, usd: 0 };
          const c = await engine.cache.stats();
          return {
            steps: s.step ?? zero,
            scripts: s.script ?? zero,
            shared: s.shared ?? zero,
            tokensSaved: (s.step?.tokens ?? 0) + (s.script?.tokens ?? 0),
            usdSaved: (s.step?.usd ?? 0) + (s.script?.usd ?? 0),
            entries: c.entries,
            backend: c.backend,
            remoteError: c.remoteError ?? null,
          };
        }),
      clear: t.procedure.mutation(async () => {
        await engine.cache.clear();
        store.event('cache.cleared', {});
        return true;
      }),
      /** Existing skills that match a query (team library, shared folder, ~/.claude/skills): look before writing one. */
      findSkills: t.procedure
        .input(z.object({ query: z.string().min(1).max(200), limit: z.number().int().min(1).max(20).default(5) }))
        .query(({ input }) => engine.knowledge.findSkills(input.query, input.limit)),
    }),

    memory: t.router({
      /** Context packs, prompt cache today (by hour and by role), live warm caches and the session rules. */
      overview: t.procedure.input(z.object({ appId: z.string().nullable() })).query(({ input }) => {
        const rules = engine.memory.rules();
        const dayStart = new Date();
        dayStart.setHours(0, 0, 0, 0);
        const rows = store.usageHourly({ since: dayStart.toISOString().slice(0, 13), appId: input.appId });
        const hours = new Map<string, { cacheRead: number; fresh: number; saved: number }>();
        const roles = new Map<
          string,
          { cacheRead: number; fresh: number; write: number; write1h: number; saved: number; models: Set<string> }
        >();
        for (const r of rows) {
          const fresh = r.input + r.cacheWrite;
          const h = hours.get(r.hour) ?? { cacheRead: 0, fresh: 0, saved: 0 };
          h.cacheRead += r.cacheRead;
          h.fresh += fresh;
          h.saved += r.savedUsd;
          hours.set(r.hour, h);
          const g = roles.get(r.role) ?? {
            cacheRead: 0,
            fresh: 0,
            write: 0,
            write1h: 0,
            saved: 0,
            models: new Set<string>(),
          };
          g.cacheRead += r.cacheRead;
          g.fresh += fresh;
          g.write += r.cacheWrite;
          g.write1h += r.cacheWrite1h;
          g.saved += r.savedUsd;
          g.models.add(r.model);
          roles.set(r.role, g);
        }
        const totalRead = rows.reduce((a, r) => a + r.cacheRead, 0);
        const totalFresh = rows.reduce((a, r) => a + r.input + r.cacheWrite, 0);
        const live = store.sessions({ appId: input.appId ?? undefined, limit: 100 });
        const now = Date.now();
        const warm = live
          .map((s) => ({ s, until: engine.memory.warmUntil(s) }))
          .filter((x) => x.until && x.until > now)
          .map(({ s, until }) => ({
            id: s.id,
            role: s.role,
            model: s.model,
            state: s.state,
            accountId: s.accountId,
            until: until as number,
          }));
        const packs = store.packs(input.appId, 12).map((p) => {
          const s = store.session(p.sessionId);
          return { ...p, role: s?.role ?? null, task: s?.task ?? p.title, state: s?.state ?? null };
        });
        return {
          rules,
          handoffTokens: engine.memory.handoffTokens(),
          codegraphBin: engine.resolveBin('codegraph'),
          packs,
          today: {
            hitRate: totalRead + totalFresh ? totalRead / (totalRead + totalFresh) : null,
            cachedReads: totalRead,
            freshInput: totalFresh,
            savedUsd: rows.reduce((a, r) => a + r.savedUsd, 0),
            hours: [...hours.entries()].map(([hour, h]) => ({
              hour,
              ...h,
              hitRate: h.cacheRead + h.fresh ? h.cacheRead / (h.cacheRead + h.fresh) : null,
            })),
          },
          byRole: [...roles.entries()]
            .map(([role, g]) => ({
              role,
              ttl: rules.longCacheRoles.includes(role) ? '1h' : '5m',
              cacheRead: g.cacheRead,
              fresh: g.fresh,
              cacheWrite: g.write,
              cacheWrite1h: g.write1h,
              hitRate: g.cacheRead + g.fresh ? g.cacheRead / (g.cacheRead + g.fresh) : null,
              savedUsd: g.saved,
              models: [...g.models],
              warmOn: warm
                .filter((w) => w.role === role)
                .map((w) => ({ sessionId: w.id, model: w.model, until: w.until })),
            }))
            .sort((a, b) => b.cacheRead - a.cacheRead),
          warm,
        };
      }),
      setRules: t.procedure
        .input(
          z.object({
            resumeWarmOnly: z.boolean().optional(),
            compactPct: z.number().int().min(30).max(95).nullable().optional(),
            contextWindow: z.number().int().min(50_000).max(2_000_000).optional(),
            forkNotRetry: z.boolean().optional(),
            longCacheRoles: z.array(z.string()).optional(),
            prewarmBatch: z.boolean().optional(),
            transcriptDays: z.number().int().min(1).max(3650).nullable().optional(),
            codegraph: z.boolean().optional(),
            // The pack travels in one argv string (--append-system-prompt); Linux caps one argument at 128 KiB.
            packBudget: z.number().int().min(1000).max(20_000).optional(),
          }),
        )
        .mutation(({ input }) => engine.memory.setRules(input)),
      /** Rebuilds the context packs of the app's paused, waiting and blocked sessions from the current vault. */
      rebuildPacks: t.procedure.input(z.object({ appId: z.string() })).mutation(({ input }) => {
        const open = store.sessions({
          appId: input.appId,
          states: ['paused', 'waiting', 'blocked', 'queued'],
          limit: 50,
        });
        let n = 0;
        for (const s of open)
          if (engine.memory.contextPack({ sessionId: s.id, appId: s.appId, role: s.role, task: s.task, cwd: s.cwd }))
            n++;
        return { rebuilt: n, sessions: open.length };
      }),
      /** Warms the shared prompt prefix (system prompt and tools) for a role with one tiny session. */
      prewarm: t.procedure.input(z.object({ appId: z.string(), role: z.string() })).mutation(({ input }) => {
        const app = store.apps().find((a) => a.id === input.appId);
        if (!app) return fail(new Error('Unknown app'));
        try {
          return sessions.start({
            appId: app.id,
            role: input.role,
            task: `${PREWARM_TASK} for ${input.role}`,
            cwd: app.path,
            prompt: 'Reply with the single word OK. Do not use any tools.',
          }).session;
        } catch (e) {
          return fail(e);
        }
      }),
    }),

    library: t.router({
      status: t.procedure.query(() => {
        const lib = engine.library();
        const by = (kind: 'agent' | 'skill') => lib.entries.filter((e) => e.kind === kind);
        return {
          root: lib.root,
          commit: lib.commit,
          url: store.getSetting<string>('library.url', DEFAULT_LIBRARY.url),
          branch: store.getSetting<string>('library.branch', DEFAULT_LIBRARY.branch),
          localPath: store.getSetting<string | null>('library.path', null),
          enabled: store.getSetting<boolean>('library.enabled', true),
          lastSync: store.getSetting<{ at: string; ok: boolean; message: string } | null>('library.lastSync', null),
          contextHandoffTokens: store.getSetting<number>('sessions.contextHandoffTokens', 300_000),
          agents: by('agent').map(({ name, description, team, model, builtIn }) => ({
            name,
            description,
            team,
            model,
            builtIn,
          })),
          skills: by('skill').map(({ name, description, team, lines }) => ({ name, description, team, lines })),
        };
      }),
      sync: t.procedure.mutation(() => engine.syncLibrary()),
      configure: t.procedure
        .input(
          z.object({
            localPath: z.string().nullable().optional(),
            url: z.string().optional(),
            branch: z.string().optional(),
            enabled: z.boolean().optional(),
            contextHandoffTokens: z.number().int().min(0).optional(),
          }),
        )
        .mutation(async ({ input }) => {
          if (input.localPath !== undefined) store.setSetting('library.path', input.localPath);
          if (input.url) store.setSetting('library.url', input.url);
          if (input.branch) store.setSetting('library.branch', input.branch);
          if (input.enabled !== undefined) store.setSetting('library.enabled', input.enabled);
          if (input.contextHandoffTokens !== undefined)
            store.setSetting('sessions.contextHandoffTokens', input.contextHandoffTokens);
          return engine.syncLibrary();
        }),
      stack: t.procedure
        .input(z.object({ appId: z.string().nullable() }))
        .query(({ input }) => engine.stackOf(input.appId)),
      setStack: t.procedure
        .input(
          z.object({
            appId: z.string(),
            stack: z
              .object({
                mobile: z.enum(['flutter', 'react-native', 'native']).nullable(),
                backend: z.enum(['node', 'supabase', 'firebase', 'laravel', 'python', 'existing']).nullable(),
                web: z.enum(['nextjs', 'react']).nullable(),
                flutterState: z.enum(['riverpod', 'wmt-bloc']),
              })
              .partial(),
          }),
        )
        .mutation(({ input }) =>
          store.setSetting(`app.${input.appId}.stack`, { ...engine.stackOf(input.appId), ...input.stack }),
        ),
      /** What a session for this role would get: team agent, skills, helpers. */
      crew: t.procedure.input(z.object({ role: z.string(), appId: z.string().nullable() })).query(({ input }) => {
        const c = engine.adjustCrew(
          input.role,
          input.appId,
          crewFor(engine.library(), input.role, engine.stackOf(input.appId)),
        ).crew;
        const pick = (e: { name: string; team: string; description: string }) => ({
          name: e.name,
          team: e.team,
          description: e.description,
        });
        return {
          lead: c.lead ? pick(c.lead) : null,
          skills: c.skills.map(pick),
          helpers: c.helpers.map(pick),
          // What the rule names (found or not), so Crew setup can show what is missing or left out.
          want: ruleFor(input.role, engine.stackOf(input.appId)),
        };
      }),
    }),
  });
  control = t.createCallerFactory(api)({});
  return api;
}

export type AppRouter = ReturnType<typeof createApi>;
