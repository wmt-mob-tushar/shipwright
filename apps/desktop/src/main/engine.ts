import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { createCache, type TieredCache } from '@shipwright/cache';
import {
  type AppStack,
  type Crew,
  catalog,
  crewFor,
  DEFAULT_STACK,
  indexLibrary,
  installCrew,
  type LibIndex,
  syncLibrary,
} from '@shipwright/library';
import { findBin, loginShellPath, mergePath } from '@shipwright/machine';
import { writeBuiltInSkills } from '@shipwright/qa-kit';
import { Router } from '@shipwright/router';
import { keychainBackend, Secrets } from '@shipwright/secrets';
import { SessionManager } from '@shipwright/sessions';
import { harnessOfProvider } from '@shipwright/shared';
import { Store } from '@shipwright/store';
import { changesBrief } from './changes';
import { type ConnectorDeps, connectorBrief, connectorServers } from './connectors';
import { rivetServers } from './controlbridge';
import { ensureCrewBuilderRole, readExtras } from './crewbuilder';
import { deviceControl, deviceLauncher, startAskBridge } from './devicelab';
import { createDoctor, type Doctor } from './doctor';
import { createKnowledge, type Knowledge } from './knowledge';
import { adjustCrew } from './learned';
import { createMemory, type Memory } from './memory';
import { type NetworkWatch, watchNetwork } from './network';
import { createPencilGuard, type PencilGuard } from './pencilguard';
import { promptRules, TOKEN_DEFAULTS, type TokenSetting, tokenLaunch, tokenOptions } from './tokens';
import { reportToolProblem } from './toolhealth';
import { ASK_RULE, codexPluginOverride, mcpLaunch, pencilServer, TOOL_DEFAULTS, toolsFor, usesTool } from './tools';

/**
 * Web search and page reading for every agent (research, UX and UI research, docs lookups, Ask Rivet): Claude
 * needs WebSearch/WebFetch allowed up front (`claude -p` denies them otherwise: "don't ask mode"), Codex needs
 * `web_search = "live"` (its default is not a live search). Setting `tools.webSearch` false turns both off.
 */
const webOn = (store: { getSetting<T>(k: string, f: T): T }) =>
  store.getSetting<boolean>('tools.webSearch', true) !== false;

/** Commands every agent may run in its own folder without asking (RTK-prefixed forms included). */
/** Roles that may start sub-agents for independent parts of their task (screens, test groups). */
export const SUBAGENT_ROLES = new Set(['mobile-dev', 'web-dev', 'debugger', 'qa-tests']);

export const AGENT_BASE_TOOLS = [
  'Read',
  'Edit',
  'Write',
  'Glob',
  'Grep',
  ...[
    'rtk',
    'ls',
    'cat',
    'head',
    'tail',
    'wc',
    'find',
    'grep',
    'rg',
    'mkdir',
    'cp',
    'mv',
    'touch',
    'pwd',
    'git',
    'flutter',
    'dart',
    'python3',
    'node',
    'bun',
    'bunx',
    'npm',
    'npx',
    'adb',
    './gradlew',
    'jq',
    'sed',
    'awk',
    'sort',
    'diff',
  ].map((c) => `Bash(${c}:*)`),
];
export const SHIPWRIGHT_HOME = process.env.SHIPWRIGHT_HOME || join(homedir(), '.shipwright');

export interface Engine {
  /** Whether the model providers are reachable now (./network); true when unknown. */
  online?: () => boolean;
  /** Called with true/false when the network comes back or drops. */
  onNetwork?: (fn: (online: boolean) => void) => void;
  store: Store;
  router: Router;
  secrets: Secrets;
  sessions: SessionManager;
  fixPath(): Promise<string>;
  /** The team library (company agents and skills) as last indexed. */
  library(): LibIndex;
  /** Pulls the library from GitLab (or re-reads a local folder) and re-indexes it. */
  syncLibrary(): Promise<{ ok: boolean; message: string }>;
  /** Re-indexes the library and the extra skill folders (after a skill is installed or generated). */
  reindexLibrary(): void;
  stackOf(appId: string | null): AppStack;
  /**
   * A role's rule-based crew plus approved shared items that fit it (learned in earlier apps; at most two skills, an
   * agent that replaces the role as lead) and the extras added by hand (setting `crew.extras`). See ./learned.
   */
  adjustCrew(role: string, appId: string | null, crew: Crew, stack?: AppStack): ReturnType<typeof adjustCrew>;
  /** Absolute path of a CLI on the merged PATH, or null. */
  resolveBin(name: string): string | null;
  /** Links the Claude Code / Codex CLIs signed in on this machine (runs at start and every minute). */
  linkLocalLogins(): number;
  /** Vault graph, context packs, prompt-cache stats and session rules. */
  memory: Memory;
  /** Step results and shared items (SQLite, plus Redis when `cache.redisUrl` is set). */
  cache: TieredCache;
  /** Shared knowledge across apps under ~/.shipwright/shared (blueprints, research, skills). */
  knowledge: Knowledge;
  /** Re-reads `cache.redisUrl` and reconnects (after the setting changes). */
  reconnectCache(): Promise<void>;
  /** Live session doctor (./doctor): fixes permission, path and PATH errors as they happen. */
  doctor?: Doctor;
  /** Checks Pencil's active document before a design step starts (./pencilguard). */
  pencilGuard?: PencilGuard;
  close(): void;
}

/** Shipwright's built-in skills (the QA skills ported from MobPilot, @shipwright/qa-kit), indexed as built-in. */
const BUILT_IN_SKILLS_DIR = join(SHIPWRIGHT_HOME, 'skills');

/** Writes the built-in skills to ~/.shipwright/skills (only files that changed). */
function installBuiltInSkills(): void {
  writeBuiltInSkills(BUILT_IN_SKILLS_DIR);
}

export async function createEngine(): Promise<Engine> {
  mkdirSync(SHIPWRIGHT_HOME, { recursive: true });
  const store = new Store(join(SHIPWRIGHT_HOME, 'shipwright.db'));
  const secrets = new Secrets(await keychainBackend(), {
    get: () => store.getSetting<string[]>('secrets.names', []) ?? [],
    set: (names) => store.setSetting('secrets.names', names),
  });

  // Desktop launches miss nvm and ~/.local/bin; merge the login shell's PATH (and any saved fix).
  const saved = store.getSetting<string | null>('machine.extraPath', null);
  process.env.PATH = mergePath(process.env.PATH, saved ?? undefined);
  const fixPath = async (): Promise<string> => {
    const shellPath = await loginShellPath();
    process.env.PATH = mergePath(process.env.PATH, shellPath);
    store.setSetting('machine.extraPath', shellPath ?? '');
    return process.env.PATH ?? '';
  };
  void fixPath();

  const router = new Router(store);
  // The router skips logins whose CLI is not installed (checked on PATH, at most every 30 s per provider).
  const harnessSeen = new Map<string, { at: number; ok: boolean }>();
  router.setHarnessCheck((p) => {
    const h = harnessOfProvider(p);
    if (!h) return true;
    const hit = harnessSeen.get(p);
    if (hit && Date.now() - hit.at < 30_000) return hit.ok;
    const ok = h.bins.some((b) => !!findBin(b));
    harnessSeen.set(p, { at: Date.now(), ok });
    return ok;
  });
  router.ensureDefaults();
  ensureCrewBuilderRole(store);
  // Like Pencil and MobPilot: use the Claude Code and Codex CLIs already signed in on this machine, no keys.
  const linkLocalLogins = (): number => {
    let added = 0;
    const local = [
      {
        kind: 'claude_login' as const,
        id: 'acc_claude_default',
        label: 'Claude Code (this machine)',
        dir: join(homedir(), '.claude'),
        cred: '.credentials.json',
        slots: 4,
      },
      {
        kind: 'codex_login' as const,
        id: 'acc_codex_default',
        label: 'Codex CLI (this machine)',
        dir: process.env.CODEX_HOME || join(homedir(), '.codex'),
        cred: 'auth.json',
        slots: 2,
      },
    ];
    for (const l of local) {
      if (!existsSync(join(l.dir, l.cred))) continue;
      if (store.accounts().some((a) => a.configDir === l.dir || a.id === l.id)) continue;
      if (store.getSetting<boolean>(`accounts.unlinked.${l.id}`, false)) continue; // the user removed it on purpose
      store.upsertAccount(
        router.account({
          id: l.id,
          kind: l.kind,
          label: l.label,
          owner: 'you',
          configDir: l.dir,
          slotsMax: l.slots,
          health: 'healthy',
        }),
      );
      added++;
    }
    if (added) {
      router.ensureChains();
      store.notify({
        source: 'Rivet',
        link: '/settings/harnesses',
        text: `Linked ${added === 2 ? 'Claude Code and Codex' : 'a CLI'} signed in on this machine. Add more accounts with browser sign-in in Settings › Accounts.`,
      });
    }
    return added;
  };
  linkLocalLogins();
  router.ensureChains();
  router.refreshUsage();
  installBuiltInSkills();

  // Team library: a read-only clone of the company's agentic-coding-guidelines, or a local folder you point at.
  const libraryRoot = () =>
    store.getSetting<string | null>('library.path', null) ||
    join(SHIPWRIGHT_HOME, 'library', 'agentic-coding-guidelines');
  // Skills the team library lacks for a stack (Riverpod, Supabase…) come from these folders, read only.
  const extraSkillRoots = () =>
    store.getSetting<string[]>('library.extraSkillRoots', [
      join(SHIPWRIGHT_HOME, 'shared', 'skills'),
      join(homedir(), '.claude', 'skills'),
    ]);
  let library = indexLibrary(libraryRoot(), extraSkillRoots(), [BUILT_IN_SKILLS_DIR]);
  const doSync = async () => {
    const custom = store.getSetting<string | null>('library.path', null);
    const r = custom
      ? { ok: true, message: 'Local folder re-read' }
      : await syncLibrary({
          home: SHIPWRIGHT_HOME,
          url: store.getSetting<string | undefined>('library.url', undefined),
          branch: store.getSetting<string | undefined>('library.branch', undefined),
        });
    library = indexLibrary(libraryRoot(), extraSkillRoots(), [BUILT_IN_SKILLS_DIR]);
    store.setSetting('library.lastSync', {
      at: new Date().toISOString(),
      ok: r.ok,
      message: r.message,
      commit: library.commit,
    });
    return { ok: r.ok, message: r.message };
  };
  void doSync();
  const stackOf = (appId: string | null): AppStack => ({
    ...DEFAULT_STACK,
    ...(appId ? store.getSetting<Partial<AppStack>>(`app.${appId}.stack`, {}) : {}),
  });
  /** Connectors (Marketplace › Connectors): installed state, keys by name, and each app's folder and stack. */
  const connectorDeps: ConnectorDeps = {
    setting: (k, f) => store.getSetting(k, f),
    setSetting: (k, v) => store.setSetting(k, v),
    hasSecret: (n) => secrets.has(n),
    app: (appId) => {
      const a = store.apps().find((x) => x.id === appId);
      return a ? { path: a.path, stack: stackOf(appId) } : null;
    },
  };
  const sharedRoot = join(SHIPWRIGHT_HOME, 'shared');
  const adjust = (role: string, appId: string | null, crew: Crew, stack?: AppStack) =>
    adjustCrew(crew, {
      sharedRoot,
      role,
      appId,
      stack: stack ?? stackOf(appId),
      extras: readExtras(store.getSetting<unknown>('crew.extras', [])),
      items: () => catalog({ index: library, sharedRoot, claudeSkillsDir: join(homedir(), '.claude', 'skills') }),
    });

  // Cache: SQLite in shipwright.db, Redis as a shared second tier when `cache.redisUrl` is set.
  const tokenSetting = <K extends TokenSetting>(k: K) => store.getSetting(k, TOKEN_DEFAULTS[k]);
  const warnCache = (text: string) => store.notify({ source: 'Rivet', link: '/settings/routing', text });
  let cacheBox = createCache({ store, redisUrl: tokenSetting('cache.redisUrl'), warn: warnCache });
  const cache = cacheBox.cache;
  const stopPrune = cache.startPruning();
  const reconnectCache = async () => {
    await cache.close();
    const url = tokenSetting('cache.redisUrl');
    cache.remoteError = null;
    if (!url) return;
    cacheBox = createCache({ store, redisUrl: url, warn: warnCache });
    await cacheBox.ready;
    cache.remote = cacheBox.cache.remote;
    cache.remoteError = cacheBox.cache.remoteError;
  };
  const knowledge = createKnowledge({
    home: SHIPWRIGHT_HOME,
    librarySkills: () =>
      library.entries
        .filter((e) => e.kind === 'skill' && e.path)
        .map((e) => ({ name: e.name, description: e.description, path: e.path })),
    // Read only: a person's own skills are searched (findSkills), never written.
    claudeSkillsDir: join(homedir(), '.claude', 'skills'),
  });
  const tokens = () => tokenOptions(tokenSetting, (name) => findBin(name) ?? null);

  const memory = createMemory({
    store,
    home: SHIPWRIGHT_HOME,
    resolveBin: (name) => findBin(name) ?? null,
    knowledge,
  });
  let net: NetworkWatch | null = null;
  const netListeners = new Set<(online: boolean) => void>();
  const sessions = new SessionManager({
    online: () => net?.online() ?? true,
    // A paused or stopped app (Pipeline › Pause / Stop): nothing of it starts again by itself until Resume.
    held: (appId) => store.getSetting<boolean>(`app.${appId}.hold`, false) === true,
    crew: ({ role, appId, cwd }) => {
      if (store.getSetting<boolean>('library.enabled', true) === false) return null;
      const crew = adjust(role, appId, crewFor(library, role, stackOf(appId))).crew;
      // No caveman (terse) skill in crews: it lowered the quality of what agents made (user, 2026-12-14).
      crew.skills = crew.skills.filter((x) => x.name !== 'caveman');
      const installed = installCrew({ cwd, crew, libraryRoot: library.root });
      return { instructions: installed.instructions, index: installed.index };
    },
    // Agents ask through the ask tool (notification + Pipeline) instead of stopping with a question.
    promptRules: ({ cli, role }) => [
      ...promptRules(cli, tokens()),
      ...(role !== 'rivet' && usesTool('ask', role, { setting: (k) => store.getSetting(k, TOOL_DEFAULTS[k]) })
        ? [ASK_RULE]
        : []),
    ],
    contextHandoffTokens: () => memory.handoffTokens(),
    capAutoExtend: () => store.getSetting<number>('caps.autoExtend', 1),
    // An agent's MCP tool is not working: one Needs-you card saying what it needs (./toolhealth).
    onToolProblem: (p) => reportToolProblem(store, (n) => secrets.has(n), p),
    // Starts on one login are spaced out (setting `sessions.staggerMs`, ms; 0 = off) so parallel lanes don't burst it.
    staggerMs: store.getSetting<number>('sessions.staggerMs', 1500),
    // The project memory, then what the app's connectors give this session (Marketplace › Connectors).
    contextPack: (input) =>
      [
        memory.contextPack(input),
        // Changes the owner asked for (docs/changes): every agent follows them, newest first.
        (() => {
          const a = input.appId ? store.apps().find((x) => x.id === input.appId) : null;
          return a ? changesBrief(a.path) : null;
        })(),
        connectorBrief(input.appId, input.role, connectorDeps),
      ]
        .filter(Boolean)
        .join('\n\n') || null,
    launchExtras: (s) => {
      // Per-role MCP tools (CodeGraph for all, Pencil for designers, the built-in device server for QA); see ./tools.
      const toolDeps = {
        codegraph: memory.codegraphServer(s.cwd),
        setting: <K extends keyof typeof TOOL_DEFAULTS>(k: K) => store.getSetting(k, TOOL_DEFAULTS[k]),
        resolveBin: (name: string) => findBin(name) ?? null,
        deviceMcp: deviceLauncher(SHIPWRIGHT_HOME),
        hasSecret: (name: string) => secrets.has(name),
        session: { id: s.id, task: s.task },
      };
      const attached = toolsFor(s.role, toolDeps);
      // A tool this role should have but could not be attached (its program is missing): tell the owner once.
      for (const name of ['pencil', 'context7', 'device'] as const)
        if (usesTool(name, s.role, toolDeps) && !attached.some((x) => x.name === name))
          reportToolProblem(store, (n) => secrets.has(n), {
            appId: s.appId,
            server: name,
            kind: 'missing',
            task: s.task,
            detail: `${s.task} started without it: its program was not found on this computer.`,
          });
      const servers = [
        ...attached,
        // Installed connectors this role works with, for an app that uses them (./connectors).
        ...connectorServers(s.role, s.appId, connectorDeps),
        // Ask Rivet: the Shipwright control server (./controlbridge), for Rivet's own sessions only.
        ...(s.role === 'rivet' ? rivetServers(s.id) : []),
      ];
      const mcp = mcpLaunch(servers, s.cli, join(SHIPWRIGHT_HOME, 'mcp'));
      if (s.cli === 'codex')
        mcp.codexConfig = [...(mcp.codexConfig ?? []), `web_search=${webOn(store) ? '"live"' : '"disabled"'}`];
      // A Codex plugin that duplicates one of these servers (the hosted Context7 plugin, which fails without its
      // own sign-in) is turned off for this run; the login's other plugins stay as they are.
      if (s.cli === 'codex') {
        const home = store.account(s.accountId)?.configDir;
        let toml: string | null = null;
        try {
          toml = home ? readFileSync(join(home, 'config.toml'), 'utf8') : null;
        } catch {
          toml = null;
        }
        const off = codexPluginOverride(
          toml,
          servers.map((x) => x.name),
        );
        if (off) mcp.codexConfig = [...(mcp.codexConfig ?? []), off];
      }
      // Research, scouting and marketing need the web; `claude -p` denies WebSearch/WebFetch unless allowed.
      const allowed = [
        ...(webOn(store) ? ['WebSearch', 'WebFetch'] : []),
        ...(mcp.allowedTools ?? []),
        // Agent sessions don't load the user's settings (token savers), so they get their own baseline: the tools of
        // their trade inside their own folder. The auto permission mode judges everything else.
        ...AGENT_BASE_TOOLS,
        // Build roles may split independent work across sub-agents (setting agents.subagents, on by default).
        ...(SUBAGENT_ROLES.has(s.role ?? '') && store.getSetting<boolean>('agents.subagents', true) !== false
          ? ['Agent', 'Task']
          : []),
        // Rules the session doctor added for this session after a safe denial (./doctor).
        ...store.getSetting<string[]>(`session.${s.id}.allow`, []),
      ];
      // Token savers: RTK hook (--settings), only Shipwright's MCP servers, no user-level setup; see ./tokens.
      const t = tokenLaunch({
        cli: s.cli,
        configDir: store.account(s.accountId)?.configDir ?? null,
        dir: join(SHIPWRIGHT_HOME, 'claude'),
        options: tokens(),
      });
      // Keys a server reads from the session env (e.g. the optional Context7 key): from the keychain, never a file.
      // Passed by name: the session manager injects the value at spawn, and the recorded command shows only
      // $(keychain NAME). A key removed meanwhile is left out (the server runs without it).
      const passEnv = [...new Set(servers.flatMap((x) => x.passEnv ?? []))].filter((v) => secrets.has(v));
      const base = memory.launchExtras(s);
      return {
        ...base,
        ...(passEnv.length ? { secretEnv: Object.fromEntries(passEnv.map((v) => [v, v])) } : {}),
        mcpConfigPath: mcp.mcpConfigPath ?? null,
        codexConfig: mcp.codexConfig,
        ...(allowed.length ? { allowedTools: allowed } : {}),
        permissionMode: store.getSetting<'acceptEdits' | 'auto' | 'dontAsk' | 'plan'>('agents.permissionMode', 'auto'),
        ...t,
      };
    },
    resumeWarm: (s) => memory.resumeWarm(s),
    onUsage: (s, u) => memory.onUsage(s, u),
    onSettled: (s) => memory.onSettled(s),
    store,
    router,
    secrets,
    resolveBin: (name) => findBin(name) ?? name,
    baseEnv: () => process.env,
  });
  // Live session doctor: watches session lines and fixes what it can within seconds (setting doctor.enabled).
  const doctor = createDoctor({
    store,
    sessions,
    resolveBin: (name) => findBin(name) ?? null,
    fixPath,
  });
  // Agents' questions (ask_user / request_approval, from the ask and device servers) → Needs you, a notification
  // and the app's Pipeline; your answer goes back to the waiting agent, whose minutes cap pauses meanwhile.
  startAskBridge(store, deviceControl(SHIPWRIGHT_HOME), { hold: (id, on) => sessions.holdClock(id, on) });
  const pencilGuard = createPencilGuard({
    store,
    server: () =>
      pencilServer({ setting: (k) => store.getSetting(k, TOOL_DEFAULTS[k]), resolveBin: (n) => findBin(n) ?? null }),
  });
  const interrupted = sessions.reconcile();
  if (interrupted)
    store.notify({
      source: 'Rivet',
      link: '/agents/sessions',
      text: `${interrupted} session${interrupted === 1 ? ' was' : 's were'} running when Shipwright closed. App work resumes by itself; others resume from Sessions.`,
    });
  // The supervisor: due retries, sessions waiting for an account, app work interrupted by a restart.
  const recheck = () => {
    try {
      sessions.recheck();
    } catch {
      /* next minute */
    }
  };
  setTimeout(recheck, 5_000).unref?.();
  // Network watch: offline, failed sessions wait instead of burning retries; back online, they resume by themselves.
  if (!process.env.SHIPWRIGHT_NO_NETWORK_WATCH)
    net = watchNetwork({
      onChange: (online) => {
        if (online) {
          const n = sessions.networkBack();
          store.notify({
            source: 'Rivet',
            link: '/agents/sessions',
            text: `The network is back.${n ? ` ${n} session${n === 1 ? '' : 's'} resumed by ${n === 1 ? 'itself' : 'themselves'}.` : ''} App work carries on.`,
          });
          recheck();
        } else
          store.notify({
            source: 'Rivet',
            link: '/agents/sessions',
            text: 'The network is down. Agents that lose their connection wait and resume by themselves when it is back; no new steps start until then.',
          });
        for (const fn of netListeners) {
          try {
            fn(online);
          } catch {
            /* a listener must not stop the others */
          }
        }
      },
    });

  memory.prune();
  for (const app of store.apps()) memory.ensureIndexed(app.id);
  const timer = setInterval(() => {
    // A file that vanishes mid-read or a busy database must not crash the main process.
    try {
      linkLocalLogins();
    } catch {
      /* next minute */
    }
    try {
      router.refreshUsage();
    } catch {
      /* next minute */
    }
    recheck();
  }, 60_000);
  return {
    online: () => net?.online() ?? true,
    onNetwork: (fn) => {
      netListeners.add(fn);
    },
    store,
    router,
    secrets,
    sessions,
    fixPath,
    resolveBin: (name) => findBin(name) ?? null,
    library: () => library,
    syncLibrary: doSync,
    reindexLibrary: () => {
      library = indexLibrary(libraryRoot(), extraSkillRoots(), [BUILT_IN_SKILLS_DIR]);
    },
    stackOf,
    adjustCrew: adjust,
    memory,
    cache,
    knowledge,
    reconnectCache,
    linkLocalLogins,
    doctor,
    pencilGuard,
    close: () => {
      clearInterval(timer);
      doctor.close();
      pencilGuard.close();
      stopPrune();
      void cache.close();
      store.close();
    },
  };
}
