/**
 * Shipwright control: the tools Rivet (Ask Rivet) uses to see and steer the whole app. Read tools answer from live
 * data (apps, pipeline, sessions, needs, accounts, routing, crew, devices, store pre-check, docs, settings, doctor,
 * cache). Action tools never act by themselves: they record a proposal and put a button in the chat; the change runs
 * when you click it (chat.confirm → applyProposal). Only clearly safe, reversible actions run at once (pausing a
 * session, putting an app on hold, switching a chat back to guided).
 *
 * Every handler goes through `ControlApi`, a typed slice of the app's own tRPC procedures (a server-side caller), so
 * nothing here duplicates their logic. Tests pass a fake.
 */
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { RoleConfig } from '@shipwright/shared';
import type { Store } from '@shipwright/store';
import { z } from 'zod';
import { type Brief, type ChangeRow, type ChatStore, fileDestinations, type Part, scopeApp } from './chat';
import { CHECKS_JSON, NAMES_JSON, namesDigest, namesView, runNameChecks } from './naming';
import { platformDefault } from './platforms';

// ---------- the slice of the API Rivet uses ----------

type PhaseRow = {
  id: string;
  name: string;
  gate: string | null;
  soon: string | null;
  status: string;
  steps: {
    id: string;
    agentRole: string;
    title: string;
    kind: string;
    run: { status: string; reason: string | null } | null;
    session: { id: string; state: string; model: string } | null;
    estimate: { usd: number };
  }[];
  lanes: { module: string; blocked: string | null; strikes: number }[];
};
type View = {
  app: { id: string; name: string; path: string; status: string };
  mode?: string;
  hold?: boolean;
  phases: PhaseRow[];
  current: string | null;
  next: string | null;
  done: boolean;
  totals: { freshTokens: number; usd: number };
};
type AppRow = {
  id: string;
  name: string;
  path: string;
  status: string;
  color: string;
  budgetUsd: number;
  running: number;
  spend: { costUsd: number };
};
type SessionLite = {
  id: string;
  appId: string | null;
  role: string;
  task: string;
  state: string;
  model: string;
  freshTokens: number;
  cacheReadTokens: number;
  costUsd: number;
  startedAt: string;
  lastEventAt: string;
  summary: string | null;
};
type Need = { id: string; appId: string | null; type: string; title: string; detail: string; status: string };
type Phase = 'P2' | 'P3' | 'P4' | 'P5' | 'P6' | 'P7';
type Stack = {
  mobile: 'flutter' | 'react-native' | 'native' | null;
  backend: 'node' | 'supabase' | 'firebase' | 'laravel' | 'python' | 'existing' | null;
  web: 'nextjs' | 'react' | null;
  flutterState: 'riverpod' | 'wmt-bloc';
};
export type CreateAppInput = {
  name: string;
  idea: string;
  references: string;
  category?: string;
  discovery: boolean;
  stack: Stack;
  database: 'mongodb' | 'postgres' | null;
  platforms: { android: boolean; ios: boolean };
};

/** Methods (not function properties) so the real tRPC caller fits structurally. */
export interface ControlApi {
  apps: {
    list(): Promise<AppRow[]>;
    create(i: CreateAppInput): Promise<{ app: { id: string; name: string; path: string } }>;
    configureCrew(i: { appId: string }): Promise<unknown>;
    /** Pause, stop, resume or restart everything running for one app (./pipeline control). */
    run?(i: { appId: string; action: 'pause' | 'stop' | 'resume' | 'restart' }): Promise<unknown>;
  };
  pipeline: {
    view(i: { appId: string }): Promise<View>;
    start(i: { appId: string; phase: Phase; force?: boolean }): Promise<unknown>;
    decide(i: {
      appId: string;
      phase: Phase;
      decision: 'approved' | 'rejected';
      comment: string | null;
    }): Promise<unknown>;
    log(i: { appId: string; phase: 'P4' | 'P5' | 'P6' | 'P7'; step: string }): Promise<{ text: string | null }>;
    /** Runs a step again (and the steps after it in its phase). */
    rerun?(i: { appId: string; phase: Phase; step: string; note: string | null }): Promise<unknown>;
    /** A change after work exists: documents updated in place, then only the affected modules amend (./changes). */
    change?(i: {
      appId: string;
      title: string;
      instruction: string;
      modules?: string[];
      docs?: boolean;
    }): Promise<{ id: string; result: string[]; docsSession: string | null }>;
    revertChange?(i: { appId: string; id: string }): Promise<{ result: string[] }>;
    changes?(i: {
      appId: string;
    }): Promise<{ id: string; title: string; status: string; at: string; modules: string[]; result: string[] }[]>;
  };
  sessions: {
    list(i: { states?: string[]; appId?: string }): Promise<SessionLite[]>;
    lines(i: { id: string; after: number }): Promise<{ kind: string; text: string }[]>;
    pause(i: { id: string }): Promise<unknown>;
    resume(i: { id: string; prompt?: string }): Promise<unknown>;
    stop(i: { id: string }): Promise<unknown>;
    send(i: { id: string; text: string }): Promise<unknown>;
  };
  needs: { list(): Promise<Need[]>; resolve(i: { id: string; note: string }): Promise<unknown> };
  notifications: { list(): Promise<{ at: string; appId: string | null; source: string; text: string }[]> };
  spend: { summary(): Promise<{ monthUsd: number; monthCapUsd: number; todayTokens: number }> };
  accounts: { list(): Promise<unknown> };
  providers: { overview(i: { windowMin: number }): Promise<unknown>; test(): Promise<unknown> };
  harnesses: { list(i: { fresh: boolean }): Promise<unknown> };
  routing: {
    roles(): Promise<RoleConfig[]>;
    setRole(i: RoleConfig): Promise<unknown>;
    preset(): Promise<string>;
    decisions(i: { limit: number }): Promise<unknown[]>;
    applyPreset(i: { preset: 'thrifty' | 'balanced' | 'quality' }): Promise<unknown>;
  };
  crew: {
    overview(i: { appId: string | null }): Promise<{ gaps: unknown[] }>;
    find(i: { kind: 'agent' | 'skill'; name: string }): Promise<unknown>;
    install(i: {
      item:
        | { from: 'skills.sh'; source: string; skillId: string; installs: number | null; url: string }
        | { from: 'catalog'; kind: 'agent' | 'skill'; name: string; source: 'built-in' | 'team' | 'shared' | 'claude' };
      target: string;
    }): Promise<unknown>;
    generate(i: {
      kind: 'agent' | 'skill';
      name: string;
      description: string;
      team: string;
      role?: string | null;
    }): Promise<unknown>;
  };
  ops: { devices(): Promise<unknown> };
  /** Source control (./githubapi). Optional so older fakes still fit. */
  github?: {
    status(i: { appId: string }): Promise<unknown>;
    push(i: { appId: string; branch?: string }): Promise<unknown>;
    openPr(i: { appId: string }): Promise<unknown>;
  };
  publish: { precheck(i: { appId: string }): Promise<unknown> };
  /** Marketing › Name and brand (./namingapi); optional so partial callers still fit. */
  naming?: {
    generate(i: {
      appId: string | null;
      chatId: string | null;
      note: string | null;
      brief: Pick<Brief, 'name' | 'idea' | 'audience' | 'mustHave' | 'money'> | null;
    }): Promise<{ session: string }>;
    check(i: { appId: string }): Promise<{ started: boolean }>;
    pick(i: { appId: string; name: string }): Promise<{ name: string; prev: string }>;
  };
  docs: {
    tree(i: { appId: string }): Promise<{ files: { path: string }[] } | unknown>;
    read(i: { appId: string; path: string }): Promise<{ text: string } | null>;
    write?(i: { appId: string; path: string; text: string }): Promise<unknown>;
  };
  doctor: { events(i: { limit: number }): Promise<unknown[]> };
  cache: { stats(i: { days: number; appId?: string }): Promise<unknown> };
  /** What an app's phases need on this machine (./requirements); optional so partial callers still fit. */
  requirements?: { forApp(i: { appId: string; phase?: Phase | null }): Promise<unknown> };
  /** Per-app analytics (./analyticsapi); optional so partial callers still fit. */
  analytics?: { app(i: { appId: string; fresh: boolean }): Promise<unknown> };
  /** Admin & config: declared keys and their values per environment, read-only (./analyticsapi). */
  adminConfig?: { view(i: { appId: string }): Promise<unknown> };
  /** The owner's standing instructions to an app's agents (Ask Rivet relays them). */
  instructions?: {
    list(i: { appId: string }): Promise<{ id: string; text: string; at: string; active: boolean }[]>;
    send(i: { appId: string; text: string; now: boolean }): Promise<unknown>;
    setActive(i: { appId: string; id: string; active: boolean }): Promise<unknown>;
  };
  /** Before Build: decisions, keys (names and stored or not, never values) and accounts (./readinessapi). */
  readiness?: {
    state(i: { appId: string }): Promise<unknown>;
    answer(i: { appId: string; id: string; option: string | null; note?: string | null }): Promise<unknown>;
  };
  /** Releases › CI/CD (./ciapi); optional so partial callers still fit. */
  ci?: {
    status(i: { appId: string; fresh: boolean }): Promise<unknown>;
    run(i: { appId: string; workflow: 'android' | 'ios'; confirm: true }): Promise<unknown>;
  };
}

export interface ControlDeps {
  store: Store;
  chats: ChatStore;
  api: ControlApi;
  /** The pipeline's per-role estimate (the same numbers the Build plan shows). */
  estimate(role: string): { usd: number; freshTokens: number };
  /** Runs autopilot on an app now (after its mode changed). */
  autopilot(appId: string): string[];
  /** Roles a stack wakes (the New app plan). */
  woken(stack: Stack, discovery: boolean): string[];
  /** A role's team (avatar colour). */
  teamOf(role: string): string;
}

export interface ToolCtx {
  /** The chat whose Rivet called the tool (null in a bare test). */
  chatId: string | null;
}

export interface ToolResult {
  text: string;
  isError?: boolean;
}

// ---------- helpers ----------

const MAX = 14_000;
const out = (v: unknown): ToolResult => {
  const s = typeof v === 'string' ? v : JSON.stringify(v, null, 1);
  return { text: s.length > MAX ? `${s.slice(0, MAX)}\n… (cut; ask for less)` : s };
};
const LIVE = ['queued', 'starting', 'running', 'pausing'];

/** Setting prefixes Rivet may read (never secrets, tokens or session internals). */
export const READABLE_SETTINGS = [
  'app.',
  'apps.',
  'budget.',
  'defaults.',
  'router.preset',
  'router.toggles',
  'tools.',
  'tokens.',
  'cache.',
  'notify.',
  'startup.',
  'agents.',
  'library.',
];
const SECRETISH = /token|secret|password|apikey|api_key|credential|\.key$/i;

/** Choice rows Rivet can offer, with labels as on the New app screen and the stack values they mean. */
export const CHOICES: Record<string, { label: string; options: [string, Partial<Stack> | Record<string, unknown>][] }> =
  {
    stack: {
      label: 'Stack',
      options: [
        ['Flutter', { mobile: 'flutter' }],
        ['React Native', { mobile: 'react-native' }],
        ['Native', { mobile: 'native' }],
      ],
    },
    backend: {
      label: 'Backend',
      options: [
        ['Supabase', { backend: 'supabase' }],
        ['Node + MongoDB', { backend: 'node', database: 'mongodb' }],
        ['Node + PostgreSQL', { backend: 'node', database: 'postgres' }],
        ['Firebase', { backend: 'firebase' }],
        ['Existing API', { backend: 'existing' }],
      ],
    },
    platforms: {
      label: 'Platforms',
      options: [
        ['Android + iOS', { android: true, ios: true }],
        ['Android', { android: true, ios: false }],
        ['iOS', { android: false, ios: true }],
      ],
    },
    state: {
      label: 'State',
      options: [
        ['Riverpod', { flutterState: 'riverpod' }],
        ['WMT BLoC', { flutterState: 'wmt-bloc' }],
      ],
    },
  };

/** The stack, database and platforms picked in a chat's choice chips (defaults: Flutter, Supabase, both). */
export function picked(
  parts: Part[],
  platforms: { android: boolean; ios: boolean } = { android: true, ios: true },
): {
  stack: Stack;
  database: 'mongodb' | 'postgres' | null;
  platforms: { android: boolean; ios: boolean };
} {
  const r: Record<string, unknown> = {
    mobile: 'flutter',
    backend: 'supabase',
    web: null,
    flutterState: 'riverpod',
    database: null,
    android: platforms.android,
    ios: platforms.ios,
  };
  for (const p of parts)
    if (p.type === 'choices')
      for (const row of p.rows) {
        const opt = CHOICES[row.key]?.options.find(([l]) => l === row.selected);
        if (opt) Object.assign(r, opt[1]);
      }
  return {
    stack: {
      mobile: r.mobile as Stack['mobile'],
      backend: r.backend as Stack['backend'],
      web: null,
      flutterState: r.flutterState as Stack['flutterState'],
    },
    database: (r.database as 'mongodb' | 'postgres' | null) ?? null,
    platforms: { android: !!r.android, ios: !!r.ios },
  };
}

const slug = (s: string) =>
  s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 40) || 'change';

/** The intake document Rivet drafts from the brief (docs/00-intake.md). */
export function intakeMarkdown(b: Brief, defaults: Record<string, unknown> = {}): string {
  const lines = [
    '---',
    'status: draft',
    'owner: rivet',
    '---',
    `# ${b.name ?? 'New app'}: intake`,
    '',
    '## Idea',
    b.idea ?? '',
    '',
    '## Audience',
    b.audience ?? '',
    '',
    '## Must-have',
    ...(b.mustHave ?? []).map((x) => `- ${x}`),
    '',
    '## Money',
    b.money ?? '',
  ];
  if (b.brand?.length) lines.push('', `## Brand${b.brandFrom ? ` (from ${b.brandFrom})` : ''}`, b.brand.join(' · '));
  if (Object.keys(defaults).length)
    lines.push('', '## Team defaults', ...Object.entries(defaults).map(([k, v]) => `- ${k}: ${String(v)}`));
  if (b.question) lines.push('', '## Open question', b.question);
  return `${lines.join('\n')}\n`;
}

/** Global defaults (setting `defaults.*`), without the bookkeeping keys. */
export function globalDefaults(store: Store): Record<string, unknown> {
  return Object.fromEntries(
    store
      .settingsList('defaults.')
      .filter((s) => s.key !== 'defaults.applyToNewApps')
      .map((s) => [s.key.slice('defaults.'.length), s.value]),
  );
}

// ---------- tool definitions ----------

const Id = z.string().min(1).max(200);
const AppId = z.object({ appId: Id });
const PhaseE = z.enum(['P2', 'P3', 'P4', 'P5', 'P6', 'P7']);

interface ToolDef {
  name: string;
  description: string;
  input: z.ZodType;
  /** What the "looked at" chip says for a read tool. */
  looked?: (args: Record<string, unknown>, deps: ControlDeps) => Promise<string> | string;
  run(args: never, deps: ControlDeps, ctx: ToolCtx): Promise<ToolResult>;
}

const appName = async (deps: ControlDeps, appId: unknown) =>
  (await deps.api.apps.list()).find((a) => a.id === appId)?.name ?? String(appId);

/** Chat folders whose name checks run now (suggest_names for a new app). */
const namingChecks = new Set<string>();
const namesDigestOf = (v: ReturnType<typeof namesView>, top: number) => ({
  candidates: v.ranked.length,
  checkedAt: v.checkedAt,
  top: v.ranked.slice(0, top).map((r) => ({
    name: r.candidate.name,
    score: r.final,
    tagline: r.candidate.tagline,
    appStore: r.checks?.appStore.status ?? 'not-checked',
    play: r.checks?.play.status ?? 'not-checked',
    domains: (r.checks?.domains ?? []).map((d) => `${d.domain} ${d.status}`),
    capped: r.capped,
  })),
});

/** Records a proposal and puts its button in the chat. The tool result tells Rivet to wait for the click. */
function proposeAction(
  deps: ControlDeps,
  ctx: ToolCtx,
  kind: string,
  label: string,
  summary: string,
  input: Record<string, unknown>,
): ToolResult {
  if (!ctx.chatId) return { text: 'No chat to propose in.', isError: true };
  const p = deps.chats.propose(ctx.chatId, kind, { label, summary, input });
  deps.chats.reply(ctx.chatId, { parts: [{ type: 'action', proposalId: p.id, label, summary }] });
  return out({
    proposal: p.id,
    status: 'waiting for the person to click',
    note: `Shown as a "${label}" button. Nothing changes until they click it; do not claim it is done.`,
  });
}

const tool = <S extends z.ZodType>(
  name: string,
  description: string,
  input: S,
  run: (args: z.infer<S>, deps: ControlDeps, ctx: ToolCtx) => Promise<ToolResult>,
  looked?: (args: z.infer<S>, deps: ControlDeps) => Promise<string> | string,
): ToolDef => ({
  name,
  description,
  input,
  run: run as ToolDef['run'],
  looked: looked as ToolDef['looked'],
});

export const TOOLS: ToolDef[] = [
  // ----- read: the whole app -----
  tool(
    'read_status',
    'Overview of everything: apps (phase, gate waiting, mode, hold, running agents, spend vs budget), Needs you, month budget, accounts health. Start here.',
    z.object({}),
    async (_a, deps) => {
      const [apps, needs, spend, accounts] = await Promise.all([
        deps.api.apps.list(),
        deps.api.needs.list(),
        deps.api.spend.summary(),
        deps.api.accounts.list(),
      ]);
      const rows = await Promise.all(
        apps.map(async (a) => {
          const v = await deps.api.pipeline.view({ appId: a.id }).catch(() => null);
          const gate = v?.phases.find((p) => p.status === 'gate');
          return {
            id: a.id,
            name: a.name,
            status: a.status,
            mode: deps.store.getSetting(`app.${a.id}.mode`, 'guided'),
            hold: deps.store.getSetting(`app.${a.id}.hold`, false),
            current: v?.current ?? null,
            next: v?.next ?? null,
            waitingGate: gate ? `${gate.gate} ${gate.name}` : null,
            done: v?.done ?? false,
            running: a.running,
            spentThisMonthUsd: Number(a.spend.costUsd.toFixed(2)),
            budgetUsd: a.budgetUsd,
          };
        }),
      );
      const acc = accounts as { accounts?: { label: string; health: string; kind: string }[] } | unknown[];
      const list = Array.isArray(acc) ? acc : (acc.accounts ?? []);
      return out({
        apps: rows,
        needsYou: needs
          .filter((n) => n.status === 'open')
          .map((n) => ({ id: n.id, appId: n.appId, type: n.type, title: n.title })),
        budget: spend,
        accounts: (list as { label: string; health: string; kind: string }[]).map((x) => ({
          label: x.label,
          kind: x.kind,
          health: x.health,
        })),
      });
    },
    () => 'Apps, Needs you, budget, accounts',
  ),
  tool(
    'read_app',
    "One app's pipeline: phases, gates, steps (status, session), module lanes, mode, hold, totals.",
    AppId,
    async ({ appId }, deps) => {
      const v = await deps.api.pipeline.view({ appId });
      return out({
        app: v.app,
        mode: v.mode,
        hold: v.hold,
        current: v.current,
        next: v.next,
        done: v.done,
        totals: v.totals,
        phases: v.phases.map((p) => ({
          id: p.id,
          name: p.name,
          gate: p.gate,
          status: p.status,
          soon: p.soon,
          steps: p.steps.map((s) => ({
            id: s.id,
            role: s.agentRole,
            title: s.title,
            run: s.run?.status ?? null,
            reason: s.run?.reason ?? null,
            session: s.session ? `${s.session.id} ${s.session.state}` : null,
          })),
          lanes: p.lanes.filter((l) => l.blocked || l.strikes),
        })),
      });
    },
    async (a, deps) => `${await appName(deps, a.appId)} pipeline`,
  ),
  tool(
    'read_step_log',
    "A script step's log (checks, scans, merges) from P4–P7.",
    z.object({ appId: Id, phase: z.enum(['P4', 'P5', 'P6', 'P7']), step: z.string().max(200) }),
    async (a, deps) => out((await deps.api.pipeline.log(a)).text?.slice(-6000) ?? 'No log'),
    (a) => `${a.phase} ${a.step} log`,
  ),
  tool(
    'list_sessions',
    'Agent sessions (CLI runs): id, app, role, task, state, model, tokens, cost. live=true for running ones only.',
    z.object({
      appId: Id.optional(),
      live: z.boolean().optional(),
      limit: z.number().int().min(1).max(100).default(30),
    }),
    async (a, deps) => {
      const rows = await deps.api.sessions.list({ appId: a.appId, states: a.live ? LIVE : undefined });
      return out(
        rows.slice(0, a.limit).map((s) => ({
          id: s.id,
          appId: s.appId,
          role: s.role,
          task: s.task,
          state: s.state,
          model: s.model,
          tokens: s.freshTokens + s.cacheReadTokens,
          usd: Number(s.costUsd.toFixed(3)),
          lastEventAt: s.lastEventAt,
          summary: s.summary,
        })),
      );
    },
    (a) => (a.live ? 'Live sessions' : 'Sessions'),
  ),
  tool(
    'read_session',
    "One session's state, tokens and its last log lines.",
    z.object({ id: Id, lines: z.number().int().min(1).max(200).default(40) }),
    async (a, deps) => {
      const s = (await deps.api.sessions.list({})).find((x) => x.id === a.id);
      if (!s) return { text: 'Unknown session', isError: true };
      const lines = await deps.api.sessions.lines({ id: a.id, after: 0 });
      return out({ session: s, last: lines.slice(-a.lines).map((l) => `${l.kind}: ${l.text.slice(0, 400)}`) });
    },
    (a) => `Session ${a.id.slice(4, 10)}`,
  ),
  tool(
    'read_needs',
    'Open Needs you items (keys to add, gates to approve, decisions, human-only tasks).',
    z.object({ appId: Id.optional() }),
    async (a, deps) =>
      out((await deps.api.needs.list()).filter((n) => n.status === 'open' && (!a.appId || n.appId === a.appId))),
    () => 'Needs you',
  ),
  tool(
    'read_notifications',
    'Recent notifications (what happened lately across apps).',
    z.object({ limit: z.number().int().min(1).max(50).default(20) }),
    async (a, deps) => out((await deps.api.notifications.list()).slice(0, a.limit)),
    () => 'Notifications',
  ),
  tool(
    'read_accounts',
    'Accounts and logins: health, cooling, plan usage windows, month spend.',
    z.object({}),
    async (_a, deps) => out(await deps.api.accounts.list()),
    () => 'Accounts',
  ),
  tool(
    'read_providers',
    'Providers overview: each provider, its harness, health, traffic and usage in the last hour.',
    z.object({}),
    async (_a, deps) => out(await deps.api.providers.overview({ windowMin: 60 })),
    () => 'Providers',
  ),
  tool(
    'read_harnesses',
    'Installed agent CLIs (harnesses): versions, updates, sign-in.',
    z.object({}),
    async (_a, deps) => out(await deps.api.harnesses.list({ fresh: false })),
    () => 'Harnesses',
  ),
  tool(
    'read_routing',
    'Routing: preset, every role with its models and effort, and the latest routing decisions.',
    z.object({ decisions: z.number().int().min(0).max(50).default(10) }),
    async (a, deps) =>
      out({
        preset: await deps.api.routing.preset(),
        roles: (await deps.api.routing.roles()).map((r) => ({
          role: r.role,
          label: r.label,
          models: r.models,
          effort: r.effort,
        })),
        decisions: (await deps.api.routing.decisions({ limit: a.decisions })).slice(0, a.decisions),
      }),
    () => 'Routing',
  ),
  tool(
    'read_crew',
    "Crew setup: missing skills and agents for an app's roles (or every role), essentials and MCP servers.",
    z.object({ appId: Id.nullable().default(null) }),
    async (a, deps) => {
      const o = await deps.api.crew.overview({ appId: a.appId });
      return out({ gaps: o.gaps });
    },
    () => 'Crew setup',
  ),
  tool(
    'find_skill',
    'Search the team library, shared skills and skills.sh for an agent or skill by name.',
    z.object({ kind: z.enum(['agent', 'skill']), name: z.string().min(1).max(100) }),
    async (a, deps) => out(await deps.api.crew.find(a)),
    (a) => `Marketplace: ${a.name}`,
  ),
  tool(
    'read_devices',
    'Device lab: connected phones, emulators and simulators.',
    z.object({}),
    async (_a, deps) => out(await deps.api.ops.devices()),
    () => 'Device lab',
  ),
  tool(
    'read_app_names',
    "An app's suggested names (Marketing › Name and brand): the top ranked with final score 0-100, tagline, App Store / Google Play collisions and domains.",
    z.object({ appId: Id, top: z.number().int().min(1).max(15).default(3) }),
    async (a, deps) => {
      const [names, checks] = await Promise.all([
        deps.api.docs.read({ appId: a.appId, path: NAMES_JSON }),
        deps.api.docs.read({ appId: a.appId, path: CHECKS_JSON }),
      ]);
      const d = namesDigest(names?.text ?? null, checks?.text ?? null, a.top);
      return d ? out(d) : { text: `No names yet (${NAMES_JSON}): the brand namer runs in P3 after G2.` };
    },
    async (a, deps) => `${await appName(deps, a.appId)} names`,
  ),
  tool(
    'suggest_names',
    'Generate or show app names. Ranked candidates (final score 0-100 from the brand namer\'s scores plus zero-token App Store, Google Play, domain and keyword checks) shown as cards with a "Pick this name" button each. For an app: its docs/10-marketing/names.json. With no app yet: names from this chat\'s brief. generate=true (or no names yet) starts the brand namer (a few minutes); call again with generate=false to show its names.',
    z.object({
      appId: Id.nullable().default(null),
      generate: z.boolean().default(false),
      note: z.string().max(1000).nullable().default(null),
      top: z.number().int().min(1).max(8).default(5),
    }),
    async (a, deps, ctx) => {
      const chat = ctx.chatId ? deps.chats.get(ctx.chatId) : undefined;
      const appId = a.appId ?? (chat ? scopeApp(chat.scope) : null);
      const app = appId ? (await deps.api.apps.list()).find((x) => x.id === appId) : undefined;
      if (appId && !app) return { text: 'Unknown app', isError: true };
      if (!app && !ctx.chatId) return { text: 'Name an app (appId) or ask from a chat.', isError: true };
      const dir = app ? app.path : deps.chats.folder(ctx.chatId as string);
      const v = namesView(dir);
      if (!v.exists || a.generate) {
        if (!deps.api.naming) return { text: 'Naming is not available here.', isError: true };
        try {
          const r = await deps.api.naming.generate({
            appId: app?.id ?? null,
            chatId: app ? null : (ctx.chatId as string),
            note: a.note,
            brief: app ? null : (chat?.brief ?? {}),
          });
          return out({
            session: r.session,
            status: 'the brand namer is writing names',
            note: 'It takes a few minutes. Tell the person, then call suggest_names again (generate=false) to show the ranked cards.',
          });
        } catch (e) {
          return { text: (e as Error).message, isError: true };
        }
      }
      // Collisions and domains: checked in the background, no tokens; the cards show "not checked" until then.
      let checking = false;
      if (v.unchecked > 0) {
        checking = true;
        if (app) await deps.api.naming?.check({ appId: app.id }).catch(() => undefined);
        else if (!namingChecks.has(dir)) {
          namingChecks.add(dir);
          void runNameChecks(dir)
            .catch(() => undefined)
            .finally(() => namingChecks.delete(dir));
        }
      }
      if (!ctx.chatId) return out(namesDigestOf(v, a.top));
      const items = v.ranked.slice(0, a.top).map((r) => {
        const p = deps.chats.propose(ctx.chatId as string, 'name_pick', {
          label: 'Pick this name',
          summary: app ? `Name ${app.name} ${r.candidate.name}` : `Call the new app ${r.candidate.name}`,
          input: { appId: app?.id ?? null, chatId: ctx.chatId, name: r.candidate.name },
        });
        return {
          proposalId: p.id,
          name: r.candidate.name,
          tagline: r.candidate.tagline,
          positioning: r.candidate.positioning,
          style: r.candidate.style,
          score: r.final,
          capped: r.capped,
          appStore: r.checks?.appStore.status ?? 'not-checked',
          play: r.checks?.play.status ?? 'not-checked',
          domains: (r.checks?.domains ?? []).map((d) => ({ tld: d.tld, status: d.status })),
          competitor: r.checks?.competitor ?? null,
        };
      });
      deps.chats.reply(ctx.chatId, { parts: [{ type: 'names', appId: app?.id ?? null, checking, items }] });
      return out({
        ...namesDigestOf(v, a.top),
        shown: 'as name cards, each with a "Pick this name" button',
        checking: checking ? 'store and domain checks are running; call again in a minute for their results' : null,
        note: 'Nothing is renamed until the person clicks a button.',
      });
    },
    async (a, deps) => (a.appId ? `${await appName(deps, a.appId)} names` : 'Name ideas'),
  ),
  tool(
    'read_store_precheck',
    "An app's App Store / Google Play pre-check: rules failing, warnings, manual items.",
    AppId,
    async (a, deps) => out(await deps.api.publish.precheck(a)),
    async (a, deps) => `${await appName(deps, a.appId)} store pre-check`,
  ),
  tool(
    'list_docs',
    "Files under an app's docs/ folder.",
    AppId,
    async (a, deps) => out(await deps.api.docs.tree(a)),
    async (a, deps) => `${await appName(deps, a.appId)} docs`,
  ),
  tool(
    'read_doc',
    "Read one document under an app's docs/ (path relative to the app, e.g. docs/03-prd.md).",
    z.object({ appId: Id, path: z.string().min(1).max(400) }),
    async (a, deps) => {
      const d = await deps.api.docs.read(a);
      return d ? out(d.text) : { text: 'No such document', isError: true };
    },
    (a) => a.path.replace(/^docs\//, ''),
  ),
  tool(
    'read_settings',
    `Settings whose key starts with a prefix (allowed: ${READABLE_SETTINGS.join(', ')}). Secrets are never shown.`,
    z.object({ prefix: z.string().min(1).max(100) }),
    async (a, deps) => {
      if (!READABLE_SETTINGS.some((p) => a.prefix.startsWith(p) || p.startsWith(a.prefix)))
        return { text: `Not readable here. Allowed prefixes: ${READABLE_SETTINGS.join(', ')}`, isError: true };
      return out(
        deps.store
          .settingsList(a.prefix, 300)
          .filter((s) => READABLE_SETTINGS.some((p) => s.key.startsWith(p)) && !SECRETISH.test(s.key))
          .map((s) => ({ key: s.key, value: s.value })),
      );
    },
    (a) => `Settings ${a.prefix}`,
  ),
  tool(
    'read_doctor',
    'What the session doctor fixed or flagged lately (permission, path and PATH errors).',
    z.object({ limit: z.number().int().min(1).max(100).default(20) }),
    async (a, deps) => out((await deps.api.doctor.events({ limit: a.limit })).slice(0, a.limit)),
    () => 'Session doctor',
  ),
  tool(
    'read_cache',
    'Prompt-cache and step-cache savings (tokens and dollars) for the last days, all apps or one.',
    z.object({ days: z.number().int().min(1).max(90).default(30), appId: Id.optional() }),
    async (a, deps) => out(await deps.api.cache.stats(a)),
    () => 'Cache savings',
  ),
  tool(
    'read_requirements',
    "What an app's next phases need on this machine: for every role, model → harness CLI installed → login → MCP tools (Pencil, device, Context7, CodeGraph), then outside services (Supabase, Docker, GitHub, Firebase, adb). Each missing item has kind (install, sign-in, connect), required or optional, the exact fix and a deep link. Required items block a step; optional ones don't (the step runs with local or mock alternatives). Leave phase out for every phase not yet approved.",
    z.object({ appId: Id, phase: z.enum(['P2', 'P3', 'P4', 'P5', 'P6', 'P7']).nullable().default(null) }),
    async (a, deps) => {
      if (!deps.api.requirements) return { text: 'Requirements are not available here.', isError: true };
      return out(await deps.api.requirements.forApp({ appId: a.appId, phase: a.phase }));
    },
    (a) => `Requirements${a.phase ? ` ${a.phase}` : ''}`,
  ),
  tool(
    'read_app_readiness',
    'What an app needs from the person before development starts (Workspace › Keys and secrets): the open decisions (the backend stack first) with options and the recommended one, every key the app reads with where it goes (client, server, ci), whether it is stored per environment or skipped, and the accounts to create. Build waits until every decision is answered and every required development key is stored or skipped. Key values are never shown: the person pastes them in that panel (link /apps/<id>/workspace?view=keys), never in this chat.',
    AppId,
    async (a, deps) => {
      if (!deps.api.readiness) return { text: 'Keys and decisions are not available here.', isError: true };
      return out({ ...((await deps.api.readiness.state(a)) as object), link: `/apps/${a.appId}/workspace?view=keys` });
    },
    async (a, deps) => `${await appName(deps, a.appId)} keys and decisions`,
  ),
  tool(
    'answer_decision',
    'Propose answering one before-Build decision for an app: an option id from read_app_readiness, or option "other" with the person\'s own words in note. Answering "backend" changes the app\'s backend stack and the intake. Always a button.',
    z.object({
      appId: Id,
      id: z.string().min(1),
      option: z.string().min(1),
      note: z.string().max(4000).nullable().default(null),
    }),
    async (a, deps, ctx) =>
      proposeAction(
        deps,
        ctx,
        'readiness_answer',
        'Save answer',
        `${a.id}: ${a.option === 'other' ? a.note : a.option}`,
        a,
      ),
  ),
  tool(
    'read_app_instructions',
    "The person's standing instructions for an app's agents (each active one is added to every later step's prompt).",
    AppId,
    async (a, deps) => {
      if (!deps.api.instructions) return { text: 'Instructions are not available here.', isError: true };
      return out(await deps.api.instructions.list(a));
    },
    async (a, deps) => `${await appName(deps, a.appId)} instructions`,
  ),
  tool(
    'instruct_app',
    "Relay the person's instruction to an app's agents (runs at once, when the person asks you to tell the agents something or to change how the app is built). Every agent working on the app now gets it (now: true pauses each after its current step to read it; false gives it when its run ends), and it is added to every later step's prompt until stopped. Pass the person's words, made clear and complete; don't add your own requirements.",
    z.object({ appId: Id, text: z.string().min(1).max(4000), now: z.boolean().default(true) }),
    async (a, deps) => {
      if (!deps.api.instructions) return { text: 'Instructions are not available here.', isError: true };
      return out({
        sent: await deps.api.instructions.send(a),
        note: 'Sent. It applies to every later step until stopped.',
      });
    },
    async (a, deps) => `Told ${await appName(deps, a.appId)}'s agents`,
  ),
  tool(
    'stop_instruction',
    'Stop applying one standing instruction to an app (runs at once; reversible with active: true).',
    z.object({ appId: Id, id: z.string().min(1), active: z.boolean().default(false) }),
    async (a, deps) => {
      if (!deps.api.instructions) return { text: 'Instructions are not available here.', isError: true };
      await deps.api.instructions.setActive(a);
      return out({ id: a.id, active: a.active });
    },
  ),
  tool(
    'read_app_analytics',
    "An app's analytics, read-only: which sources are connected (Supabase, Firebase, RevenueCat, the stores, Clarity) and, from those that are, users (total, new in 30 days, DAU/WAU/MAU, D1/D7 return), the main tables' rows and growth, event funnels from docs/04-architecture/analytics.md, per-module usage, revenue and behaviour signals. Missing sources are listed as not connected, never guessed.",
    z.object({ appId: Id, fresh: z.boolean().default(false) }),
    async (a, deps) => {
      if (!deps.api.analytics) return { text: 'Analytics is not available here.', isError: true };
      return out(await deps.api.analytics.app({ appId: a.appId, fresh: a.fresh }));
    },
    async (a, deps) => `${await appName(deps, a.appId)} analytics`,
  ),
  tool(
    'read_admin_config',
    "An app's admin panel and config, read-only: whether it needs an admin panel and why, the config keys and feature flags each module declares with their values per environment (development, production), where they are stored, the admin panel's local and deployed URLs, and recent config changes. Changing a value is done by the person in the app's Analytics › Admin & config panel, after a confirm; you cannot change it.",
    AppId,
    async (a, deps) => {
      if (!deps.api.adminConfig) return { text: 'Admin config is not available here.', isError: true };
      return out(await deps.api.adminConfig.view(a));
    },
    async (a, deps) => `${await appName(deps, a.appId)} admin config`,
  ),

  // ----- chat: brief, choices, plan -----
  tool(
    'ask_choices',
    `Show quick-choice chip rows in the chat. Known keys with built-in options: ${Object.keys(CHOICES).join(', ')} (leave options empty for those). Set selected to your recommendation.`,
    z.object({
      rows: z
        .array(
          z.object({
            key: z.string().min(1).max(40),
            label: z.string().max(40).optional(),
            options: z.array(z.string().max(60)).max(8).default([]),
            selected: z.string().max(60).nullable().default(null),
          }),
        )
        .min(1)
        .max(6),
    }),
    async (a, deps, ctx) => {
      if (!ctx.chatId) return { text: 'No chat', isError: true };
      const rows = a.rows.map((r) => {
        const known = CHOICES[r.key];
        const options = r.options.length ? r.options : (known?.options.map(([l]) => l) ?? []);
        return {
          key: r.key,
          label: r.label ?? known?.label ?? r.key,
          options,
          selected: r.selected && options.includes(r.selected) ? r.selected : (options[0] ?? null),
        };
      });
      deps.chats.reply(ctx.chatId, { parts: [{ type: 'choices', rows }] });
      return out({
        shown: rows.map((r) => r.key),
        note: 'The person can click a chip; read the selection from their next message.',
      });
    },
  ),
  tool(
    'draft_intake',
    'Update the brief you are building (right rail) and write 00-intake.md in the chat folder. Pass only what you know; brand is hex colours you read from an attached image. For an existing app it offers a button to save the intake into its docs/.',
    z.object({
      name: z.string().max(60).optional(),
      idea: z.string().max(1000).optional(),
      audience: z.string().max(500).optional(),
      mustHave: z.array(z.string().max(120)).max(12).optional(),
      money: z.string().max(500).optional(),
      brand: z
        .array(z.string().regex(/^#[0-9a-fA-F]{6}$/))
        .max(6)
        .optional(),
      brandFrom: z.string().max(100).optional(),
      question: z.string().max(500).optional(),
    }),
    async (a, deps, ctx) => {
      if (!ctx.chatId) return { text: 'No chat', isError: true };
      deps.chats.update(ctx.chatId, { status: 'Rivet is drafting 00-intake.md from your answers…' });
      const brief = deps.chats.mergeBrief(ctx.chatId, a);
      const md = intakeMarkdown(brief, globalDefaults(deps.store));
      writeFileSync(join(deps.chats.folder(ctx.chatId), '00-intake.md'), md);
      const chat = deps.chats.get(ctx.chatId);
      if (a.name && chat?.scope === 'new' && chat.title === 'New chat')
        deps.chats.update(ctx.chatId, { title: `${a.name} — new app` });
      const appId = chat ? scopeApp(chat.scope) : null;
      if (appId)
        proposeAction(
          deps,
          ctx,
          'intake_save',
          'Save intake to docs',
          `Writes docs/00-intake.md in ${await appName(deps, appId)}`,
          {
            appId,
          },
        );
      return out({ brief, file: '00-intake.md', markdown: md });
    },
    () => '00-intake.md',
  ),
  tool(
    'propose_plan',
    'Show the build plan card (modules, cost range, agent time, gates) with Start building / Review full plan / Change something. Start building creates the app if needed (from the brief and the chosen chips), files the attached docs, sets guided or autopilot and starts the pipeline. Call it once the stack is settled.',
    z.object({
      appId: Id.optional(),
      name: z.string().min(2).max(60).optional(),
      category: z.string().max(60).optional(),
      modules: z.array(z.string().max(60)).min(1).max(30),
      modulesNote: z.string().max(60).default('foundation first'),
      skipDiscovery: z.boolean().default(false),
      researchLight: z.boolean().default(false),
      mode: z.enum(['guided', 'autopilot']).optional(),
    }),
    async (a, deps, ctx) => {
      if (!ctx.chatId) return { text: 'No chat', isError: true };
      const chat = deps.chats.get(ctx.chatId)!;
      const appId = a.appId ?? scopeApp(chat.scope) ?? undefined;
      const parts = deps.chats.messages(ctx.chatId).flatMap((m) => m.parts);
      // No chip picked for platforms: the default (Android only without a Mac; ./platforms).
      const sel = picked(parts, platformDefault(deps.store).value);
      const woken = deps.woken(sel.stack, !a.skipDiscovery || a.researchLight);
      // Per role once, then the build roles per module (developer, reviewer, tests), as the pipeline runs them.
      const perModule = ['mobile-dev', 'reviewer', 'qa-tests'].filter((r) => woken.includes(r) || r === 'mobile-dev');
      const once = woken.filter((r) => !perModule.includes(r));
      const usd =
        once.reduce((n, r) => n + deps.estimate(r).usd, 0) +
        a.modules.length * perModule.reduce((n, r) => n + deps.estimate(r).usd, 0);
      const steps = once.length + a.modules.length * perModule.length;
      const hours = Math.round(steps * 0.5 * 2) / 2;
      const mode = a.mode ?? chat.mode;
      // Research runs unless discovery is skipped without a light research pass (then Plan starts first).
      const research = !a.skipDiscovery || a.researchLight;
      const gates = ['G2', 'G3', 'G4', 'G5', 'G6', 'G7'].filter((g) => research || g !== 'G2');
      const autoGates = mode === 'autopilot' ? gates.filter((g) => ['G2', 'G3', 'G4', 'G5'].includes(g)).length : 0;
      const phases: Extract<Part, { type: 'plan' }>['phases'] = [
        { id: 'P0', label: 'Intake', state: 'run' },
        { id: 'P1', label: a.skipDiscovery ? 'Skip P1' : 'Discovery', state: a.skipDiscovery ? 'skip' : 'run' },
        {
          id: 'P2',
          label: !research ? 'Skip P2' : a.researchLight ? 'P2 light' : 'Research',
          state: !research ? 'skip' : a.researchLight ? 'light' : 'run',
        },
        { id: 'P3', label: 'Plan', state: 'run' },
        { id: 'P4', label: 'Design', state: 'run' },
        { id: 'P5', label: 'Build', state: 'run' },
        { id: 'P6', label: 'Testers · you', state: 'you' },
      ];
      const brief = chat.brief;
      const name = a.name ?? brief.name ?? chat.title.replace(/ — new app$/, '');
      const create: CreateAppInput | null = appId
        ? null
        : {
            name,
            idea: [brief.idea, brief.audience && `Audience: ${brief.audience}`, brief.money && `Money: ${brief.money}`]
              .filter(Boolean)
              .join('\n')
              .padEnd(10, '.'),
            references: '',
            category: a.category,
            discovery: research,
            stack: sel.stack,
            database: sel.database,
            platforms: sel.platforms,
          };
      const p = deps.chats.propose(ctx.chatId, 'plan', {
        label: 'Start building',
        summary: appId ? `Start the pipeline for ${await appName(deps, appId)}` : `Create ${name} and start building`,
        input: {
          appId: appId ?? null,
          create,
          mode,
          startPhase: research ? 'P2' : 'P3',
          modules: a.modules,
          researchLight: a.researchLight,
        },
      });
      deps.chats.reply(ctx.chatId, {
        parts: [
          {
            type: 'plan',
            proposalId: p.id,
            modules: a.modules.length,
            modulesNote: a.modulesNote,
            usd: Math.round(usd),
            usdLow: Math.round(usd * 0.82),
            usdHigh: Math.round(usd * 1.23),
            hours,
            gates: gates.length,
            autoGates,
            phases,
          },
        ],
      });
      deps.chats.update(ctx.chatId, { mode });
      return out({
        proposal: p.id,
        usd: Math.round(usd),
        hours,
        note: 'Shown as a plan card. Nothing starts until the person clicks Start building.',
      });
    },
  ),
  tool(
    'create_app',
    'Propose creating an app now (same as New app): name, idea, category, stack, state management, platforms. Leave platforms out to use the default (Android only while there is no Mac; iOS builds later through CI/CD). Shown as a button.',
    z.object({
      name: z.string().min(2).max(60),
      idea: z.string().min(10).max(4000),
      category: z.string().max(60).optional(),
      discovery: z.boolean().default(true),
      stack: z
        .object({
          mobile: z.enum(['flutter', 'react-native', 'native']).nullable().default('flutter'),
          backend: z
            .enum(['node', 'supabase', 'firebase', 'laravel', 'python', 'existing'])
            .nullable()
            .default('supabase'),
          flutterState: z.enum(['riverpod', 'wmt-bloc']).default('riverpod'),
        })
        .default({ mobile: 'flutter', backend: 'supabase', flutterState: 'riverpod' }),
      database: z.enum(['mongodb', 'postgres']).nullable().default(null),
      platforms: z.object({ android: z.boolean(), ios: z.boolean() }).optional(),
    }),
    async (a, deps, ctx) =>
      proposeAction(
        deps,
        ctx,
        'create_app',
        `Create ${a.name}`,
        `New app ${a.name} (${a.stack.mobile ?? 'no mobile'} + ${a.stack.backend ?? 'no backend'})`,
        {
          create: {
            ...a,
            platforms: a.platforms ?? platformDefault(deps.store).value,
            references: '',
            stack: { ...a.stack, web: null },
          },
        },
      ),
  ),
  tool(
    'start_pipeline',
    'Propose starting (or re-running) a phase of an app. Respects hold. Shown as a button.',
    z.object({ appId: Id, phase: PhaseE, force: z.boolean().default(false), why: z.string().max(200).default('') }),
    async (a, deps, ctx) =>
      proposeAction(
        deps,
        ctx,
        'phase_start',
        `${a.force ? 'Re-run' : 'Start'} ${a.phase}`,
        `${await appName(deps, a.appId)}: ${a.force ? 're-run' : 'start'} ${a.phase}${a.why ? ` · ${a.why}` : ''}`,
        a,
      ),
  ),
  tool(
    'set_mode',
    'Guided (stop at every gate) or autopilot (approve G2–G5 when every check passes; always stops for keys, accounts, budget ≥80%, G6 send, G7 submit). Guided applies at once; autopilot needs a click.',
    z.object({ appId: Id.optional(), mode: z.enum(['guided', 'autopilot']) }),
    async (a, deps, ctx) => {
      const chat = ctx.chatId ? deps.chats.get(ctx.chatId) : undefined;
      const appId = a.appId ?? (chat ? scopeApp(chat.scope) : null);
      if (a.mode === 'guided') {
        if (appId) deps.store.setSetting(`app.${appId}.mode`, 'guided');
        if (chat) deps.chats.update(chat.id, { mode: 'guided' });
        return out({ mode: 'guided', applied: true });
      }
      if (!appId) {
        if (chat) deps.chats.update(chat.id, { mode: 'autopilot' });
        return out({ mode: 'autopilot', applied: 'for the app this chat creates' });
      }
      return proposeAction(
        deps,
        ctx,
        'set_mode',
        'Turn on autopilot',
        `${await appName(deps, appId)} approves G2–G5 itself when every check passes`,
        {
          appId,
          mode: 'autopilot',
        },
      );
    },
  ),
  tool(
    'propose_change_set',
    'Propose one change across several apps: per app what changes, which roles do it, the phase to re-run (if any) and a note for the agents; plus global defaults for new apps. Shown as a table with Apply to all / Pick apps / Preview diffs.',
    z.object({
      title: z.string().max(80),
      apps: z
        .array(
          z.object({
            appId: Id,
            what: z.string().max(200),
            roles: z.array(z.string().max(40)).max(6).default([]),
            phase: PhaseE.nullable().default(null),
            note: z.string().max(4000),
          }),
        )
        .min(1)
        .max(30),
      defaults: z
        .array(
          z.object({
            key: z
              .string()
              .regex(/^[a-zA-Z][\w.-]*$/)
              .max(60),
            label: z.string().max(60),
            value: z.string().max(200),
          }),
        )
        .max(10)
        .default([]),
      callout: z.string().max(400).nullable().default(null),
    }),
    async (a, deps, ctx) => {
      if (!ctx.chatId) return { text: 'No chat', isError: true };
      const apps = await deps.api.apps.list();
      const rows: (ChangeRow & { note: string })[] = [];
      for (const r of a.apps) {
        const app = apps.find((x) => x.id === r.appId);
        if (!app) return { text: `Unknown app ${r.appId}`, isError: true };
        const usd = r.roles.reduce((n, role) => n + deps.estimate(role).usd, 0) || 0.1;
        rows.push({
          appId: app.id,
          app: app.name,
          color: app.color,
          what: r.what,
          roles: r.roles,
          teams: [...new Set(r.roles.map((x) => deps.teamOf(x)))],
          usd: Math.round(usd * 100) / 100,
          phase: r.phase,
          note: r.note,
        });
      }
      const total = rows.reduce((n, r) => n + r.usd, 0);
      const p = deps.chats.propose(ctx.chatId, 'change_set', {
        label: `Apply to all ${rows.length}`,
        summary: a.title,
        input: { title: a.title, rows, defaults: a.defaults, alsoNewApps: true },
      });
      deps.chats.reply(ctx.chatId, {
        parts: [
          {
            type: 'changeset',
            proposalId: p.id,
            rows: rows.map(({ note: _n, ...r }) => r),
            callout: a.callout,
            usd: Math.round(total * 100) / 100,
          },
        ],
      });
      const chat = deps.chats.get(ctx.chatId);
      if (chat?.title === 'New chat') deps.chats.update(ctx.chatId, { title: a.title });
      return out({ proposal: p.id, apps: rows.length, usd: total, note: 'Nothing runs until the person applies it.' });
    },
  ),
  tool(
    'apply_change_set',
    'Ask the person to apply a change set you proposed (shows its Apply button again). You cannot apply it yourself.',
    z.object({ proposalId: Id }),
    async (a, deps, ctx) => {
      const p = deps.chats.proposal(a.proposalId);
      if (p?.kind !== 'change_set') return { text: 'Unknown change set', isError: true };
      if (p.status === 'applied') return out({ status: 'applied', result: p.result });
      return proposeAction(
        deps,
        ctx,
        'change_set_ref',
        String((p.payload as { label?: string }).label ?? 'Apply'),
        String((p.payload as { summary?: string }).summary ?? ''),
        {
          proposalId: p.id,
        },
      );
    },
  ),
  tool(
    'undo_change_set',
    'Offer to undo an applied change set (restores the defaults, removes the notes, stops the runs it started).',
    z.object({ proposalId: Id }),
    async (a, deps, ctx) => {
      const p = deps.chats.proposal(a.proposalId);
      if (p?.kind !== 'change_set' || p.status !== 'applied') return { text: 'Nothing applied to undo', isError: true };
      return proposeAction(
        deps,
        ctx,
        'change_set_undo',
        'Undo all changes',
        String((p.payload as { summary?: string }).summary ?? ''),
        {
          proposalId: p.id,
        },
      );
    },
  ),

  // ----- actions across the app -----
  tool(
    'pause_session',
    'Pause a running session after its current step (safe and reversible: runs at once).',
    z.object({ id: Id }),
    async (a, deps) => {
      await deps.api.sessions.pause(a);
      return out({ paused: a.id, note: 'Paused. Resume is a button you can offer with resume_session.' });
    },
  ),
  tool(
    'resume_session',
    'Propose resuming a paused or stopped session, optionally with a message.',
    z.object({ id: Id, prompt: z.string().max(4000).optional() }),
    async (a, deps, ctx) =>
      proposeAction(deps, ctx, 'session_resume', 'Resume session', `Resume ${a.id.slice(0, 10)}`, a),
  ),
  tool('stop_session', 'Propose stopping a session.', z.object({ id: Id }), async (a, deps, ctx) =>
    proposeAction(deps, ctx, 'session_stop', 'Stop session', `Stop ${a.id.slice(0, 10)}`, a),
  ),
  tool(
    'message_session',
    "Propose sending a message to an agent's session (it gets it after its current step).",
    z.object({ id: Id, text: z.string().min(1).max(8000) }),
    async (a, deps, ctx) =>
      proposeAction(deps, ctx, 'session_send', 'Send message', `To ${a.id.slice(0, 10)}: ${a.text.slice(0, 120)}`, a),
  ),
  tool(
    'decide_gate',
    'Propose approving or rejecting a waiting gate (rejecting needs a comment; the phase re-runs from it). Always a button.',
    z.object({
      appId: Id,
      phase: PhaseE,
      decision: z.enum(['approved', 'rejected']),
      comment: z.string().max(4000).nullable().default(null),
    }),
    async (a, deps, ctx) =>
      proposeAction(
        deps,
        ctx,
        'gate_decide',
        a.decision === 'approved' ? `Approve ${a.phase} gate` : `Reject ${a.phase} gate`,
        `${await appName(deps, a.appId)}: ${a.decision === 'approved' ? 'approve' : 'reject'} ${a.phase}${a.comment ? ` · ${a.comment.slice(0, 120)}` : ''}`,
        a,
      ),
  ),
  tool(
    'resolve_need',
    'Propose marking a Needs you item done.',
    z.object({ id: Id, note: z.string().max(400).default('Done') }),
    async (a, deps, ctx) =>
      proposeAction(deps, ctx, 'need_resolve', 'Mark done', `Resolve ${a.id.slice(0, 12)}: ${a.note}`, a),
  ),
  tool(
    'install_skill',
    'Propose installing a skill or agent found with find_skill into an app (target = app id) or shared.',
    z.object({
      item: z.union([
        z.object({
          from: z.literal('skills.sh'),
          source: z.string(),
          skillId: z.string(),
          installs: z.number().nullable(),
          url: z.string(),
        }),
        z.object({
          from: z.literal('catalog'),
          kind: z.enum(['agent', 'skill']),
          name: z.string(),
          source: z.enum(['built-in', 'team', 'shared', 'claude']),
        }),
      ]),
      target: z.string(),
    }),
    async (a, deps, ctx) =>
      proposeAction(
        deps,
        ctx,
        'skill_install',
        'Install',
        `Install ${'skillId' in a.item ? a.item.skillId : a.item.name} into ${a.target}`,
        a,
      ),
  ),
  tool(
    'generate_skill',
    'Propose generating a missing agent or skill with the crew builder (a session; costs tokens).',
    z.object({
      kind: z.enum(['agent', 'skill']),
      name: z.string().min(2).max(80),
      description: z.string().min(10).max(2000),
      role: z.string().nullable().optional(),
    }),
    async (a, deps, ctx) =>
      proposeAction(deps, ctx, 'skill_generate', `Generate ${a.name}`, `Crew builder writes the ${a.kind} ${a.name}`, {
        ...a,
        team: 'rivet',
      }),
  ),
  tool(
    'configure_crew',
    "Propose re-installing an app's crew (agents, skills, helpers) for its stack.",
    AppId,
    async (a, deps, ctx) =>
      proposeAction(
        deps,
        ctx,
        'crew_configure',
        'Re-run crew setup',
        `Re-install the crew of ${await appName(deps, a.appId)}`,
        a,
      ),
  ),
  tool(
    'run_startup_check',
    'Propose running the startup check of every CLI and login now.',
    z.object({}),
    async (_a, deps, ctx) =>
      proposeAction(deps, ctx, 'startup_check', 'Run startup check', 'Check every CLI and login now', {}),
  ),
  tool(
    'set_hold',
    'Put an app on hold (nothing new starts; runs at once) or propose releasing the hold.',
    z.object({ appId: Id, on: z.boolean() }),
    async (a, deps, ctx) => {
      if (a.on) {
        deps.store.setSetting(`app.${a.appId}.hold`, true);
        return out({ hold: true, note: 'On hold now. Releasing it is a button.' });
      }
      return proposeAction(
        deps,
        ctx,
        'hold_release',
        'Release hold',
        `${await appName(deps, a.appId)} goes on from where it stopped`,
        a,
      );
    },
  ),
  tool(
    'run_app',
    "Control everything running for one app: pause (each agent stops after its current step; runs at once), or propose stop (ends its sessions), resume (picks up paused or stopped sessions and the pipeline), restart (stops, then starts the current phase's unfinished steps again). Use read_app first to say what is running.",
    z.object({ appId: Id, action: z.enum(['pause', 'stop', 'resume', 'restart']) }),
    async (a, deps, ctx) => {
      if (!deps.api.apps.run) return { text: 'App controls are not available here.', isError: true };
      if (a.action === 'pause')
        return out({ paused: await deps.api.apps.run(a), note: 'Paused. Resume is a button you can offer.' });
      const verb = { stop: 'Stop', resume: 'Resume', restart: 'Restart' }[a.action];
      return proposeAction(deps, ctx, 'app_run', `${verb} app`, `${verb} ${await appName(deps, a.appId)}`, a);
    },
  ),
  tool(
    'propose_app_change',
    'Propose a change the person asks for in an app that is already planned, designed or built ("use the Stripe SDK instead of in-app purchase", "add offline mode", "this screen looks dated", "drop the admin panel"). Applied where it lands, not by re-running everything: one documents agent updates the PRD, architecture, module specs, keys and dependencies in place, then only the modules it touches amend their code and tests (their dev, check, review and merge run again); modules not built yet follow the updated plan when they start; every agent sees the change note. Name the modules you expect from read_app (the documents agent adds any it finds). docs false only when no document changes (a pure code or look fix in named modules). It can be reverted. Always a button.',
    z.object({
      appId: Id,
      title: z.string().min(3).max(80),
      instruction: z
        .string()
        .min(3)
        .max(4000)
        .describe("The person's request in full, in their words plus what it means for this app"),
      modules: z.array(z.string().max(60)).max(20).default([]),
      docs: z.boolean().default(true),
    }),
    async (a, deps, ctx) =>
      proposeAction(
        deps,
        ctx,
        'app_change',
        'Apply change',
        `${await appName(deps, a.appId)}: ${a.title}${a.modules.length ? ` · modules ${a.modules.join(', ')}` : ''}${a.docs ? ' · plan documents first' : ''}`,
        a,
      ),
  ),
  tool(
    'read_app_changes',
    "An app's change requests, newest first: id, title, status (docs = its documents are being updated, applied, failed, reverted), modules and what happened.",
    AppId,
    async ({ appId }, deps) => {
      if (!deps.api.pipeline.changes) return { text: 'Not available here.', isError: true };
      const list = await deps.api.pipeline.changes({ appId });
      return out(
        list
          .slice(0, 15)
          .map((c) => ({ id: c.id, title: c.title, status: c.status, at: c.at, modules: c.modules, result: c.result })),
      );
    },
  ),
  tool(
    'revert_app_change',
    'Propose reverting a change made with propose_app_change: its documents are restored from before it, modules that have not started amending drop it. Change ids come from read_app_changes. Always a button.',
    z.object({ appId: Id, id: z.string().min(3).max(60) }),
    async (a, deps, ctx) =>
      proposeAction(
        deps,
        ctx,
        'app_change_revert',
        'Revert change',
        `${await appName(deps, a.appId)}: revert ${a.id}`,
        a,
      ),
  ),
  tool(
    'rerun_step',
    'Propose running one pipeline step again (regenerate its output) and the steps after it in its phase, with an optional note telling the agent what to change. Step ids come from read_app. Always a button.',
    z.object({
      appId: Id,
      phase: PhaseE,
      step: z.string().min(1).max(120),
      note: z.string().max(4000).nullable().default(null),
    }),
    async (a, deps, ctx) =>
      proposeAction(
        deps,
        ctx,
        'step_rerun',
        'Run again',
        `${a.phase} · ${a.step}${a.note ? `: ${a.note.slice(0, 120)}` : ''}`,
        a,
      ),
  ),
  tool(
    'edit_doc',
    "Propose writing one document of an app (a path under docs/, .md/.json/.txt) with its complete new text. Read it first with read_doc and keep everything you don't mean to change. Agents read the new text from their next step. Always a button.",
    z.object({ appId: Id, path: z.string().min(1).max(300), text: z.string().min(1).max(400_000) }),
    async (a, deps, ctx) =>
      proposeAction(deps, ctx, 'doc_write', 'Save document', `${a.path} (${a.text.split('\n').length} lines)`, a),
  ),
  // ----- source control (GitHub) -----
  tool(
    'read_repo_status',
    "An app's GitHub repo: connected or not, branches with their environment (production = main, development = develop, feature/<module>, release/x.y.z), ahead/behind origin, last push, open pull requests with checks, version and next version, whether a release can be created (G6 approved).",
    AppId,
    async (a, deps) => {
      if (!deps.api.github) return { text: 'Source control is not available here.', isError: true };
      const s = (await deps.api.github.status(a)) as Record<string, unknown> & {
        files?: unknown;
        environments?: unknown;
      };
      const { files: _f, environments: _e, ...rest } = s;
      return out(rest);
    },
    async (a, deps) => `repo of ${await appName(deps, a.appId)}`,
  ),
  tool(
    'propose_push',
    'Propose pushing a branch of an app to GitHub (default: develop). Production (main) is never pushed: it changes through the release pull request. The push runs the secrets scan first; held apps never push. Shown as a button.',
    z.object({ appId: Id, branch: z.string().max(80).optional() }),
    async (a, deps, ctx) =>
      proposeAction(
        deps,
        ctx,
        'github_push',
        `Push ${a.branch ?? 'develop'}`,
        `${await appName(deps, a.appId)}: push ${a.branch ?? 'develop'} to GitHub`,
        a,
      ),
  ),
  tool(
    'propose_open_pr',
    'Propose opening the release pull request (release/x.y.z → main) with the version bump and the changelog from conventional commits. Shown as a button.',
    z.object({ appId: Id, why: z.string().max(200).default('') }),
    async (a, deps, ctx) =>
      proposeAction(
        deps,
        ctx,
        'github_open_pr',
        'Open release PR',
        `${await appName(deps, a.appId)}: open the release pull request${a.why ? ` · ${a.why}` : ''}`,
        { appId: a.appId },
      ),
  ),
  // ----- CI/CD (Fastlane + GitHub Actions) -----
  tool(
    'read_ci_status',
    "An app's CI/CD: which Fastlane and workflow files exist, whether the GitHub repo is connected, the last GitHub Actions runs (read only), whether iOS is enabled in CI (repo variable IOS_ENABLED) and its schedule. iOS needs a Mac, so it builds later in CI.",
    AppId,
    async (a, deps) => {
      if (!deps.api.ci) return { text: 'CI/CD is not available here.', isError: true };
      const s = (await deps.api.ci.status({ appId: a.appId, fresh: false })) as Record<string, unknown>;
      const { secrets: _s, ...rest } = s;
      return out(rest);
    },
    async (a, deps) => `CI/CD of ${await appName(deps, a.appId)}`,
  ),
  tool(
    'propose_ci_run',
    'Propose running a GitHub Actions workflow of an app (android or ios) on its development branch. iOS runs only after "Enable iOS in CI"; held apps never run. Shown as a button; nothing runs until it is clicked.',
    z.object({
      appId: Id,
      workflow: z.enum(['android', 'ios']).default('android'),
      why: z.string().max(200).default(''),
    }),
    async (a, deps, ctx) =>
      proposeAction(
        deps,
        ctx,
        'ci_run',
        `Run ${a.workflow === 'ios' ? 'iOS' : 'Android'} build in CI`,
        `${await appName(deps, a.appId)}: run the ${a.workflow === 'ios' ? 'iOS' : 'Android'} workflow in GitHub Actions${a.why ? ` · ${a.why}` : ''}`,
        { appId: a.appId, workflow: a.workflow },
      ),
  ),
  tool(
    'set_preset',
    'Propose switching the routing preset (thrifty, balanced, quality) for every role you have not edited.',
    z.object({ preset: z.enum(['thrifty', 'balanced', 'quality']) }),
    async (a, deps, ctx) =>
      proposeAction(deps, ctx, 'preset_set', `Switch to ${a.preset}`, `Routing preset → ${a.preset}`, a),
  ),
  tool(
    'set_role_models',
    "Propose changing one role's models (first = preferred) and effort.",
    z.object({
      role: z.string().min(1).max(60),
      models: z.array(z.string().max(60)).min(1).max(4),
      effort: z.enum(['low', 'medium', 'high', 'xhigh', 'max']).optional(),
    }),
    async (a, deps, ctx) =>
      proposeAction(
        deps,
        ctx,
        'role_set',
        `Update ${a.role}`,
        `${a.role} → ${a.models.join(', ')}${a.effort ? ` · ${a.effort}` : ''}`,
        a,
      ),
  ),
];

/** MCP tool list (JSON Schema inputs). */
export function toolList(): { name: string; description: string; inputSchema: unknown }[] {
  return TOOLS.map((t) => {
    const schema = z.toJSONSchema(t.input, { io: 'input', unrepresentable: 'any' }) as Record<string, unknown>;
    delete schema.$schema;
    return { name: t.name, description: t.description, inputSchema: schema };
  });
}

/** Runs one tool call from Rivet. Read tools add a "looked at" chip to the chat's current reply. */
export async function runTool(deps: ControlDeps, name: string, args: unknown, ctx: ToolCtx): Promise<ToolResult> {
  const t = TOOLS.find((x) => x.name === name);
  if (!t) return { text: `Unknown tool ${name}`, isError: true };
  const parsed = t.input.safeParse(args ?? {});
  if (!parsed.success) return { text: `Bad input: ${parsed.error.message}`, isError: true };
  try {
    const r = await t.run(parsed.data as never, deps, ctx);
    if (t.looked && ctx.chatId && !r.isError) {
      const label = await t.looked(parsed.data as Record<string, unknown>, deps);
      deps.chats.reply(ctx.chatId, { parts: [{ type: 'looked', items: [label] }] });
    }
    return r;
  } catch (e) {
    return { text: (e as Error).message, isError: true };
  }
}

// ---------- applying proposals (your click) ----------

type StatusItem = Extract<Part, { type: 'status' }>['items'][number];

interface ChangeSetUndo {
  settings: { key: string; prev: unknown }[];
  files: string[];
  started: { appId: string; after: string }[];
  /** Change requests made per app (pipeline.change): Undo reverts each. */
  changes?: { appId: string; id: string }[];
}

/** Applies a change set to the picked apps (all by default) and records the undo log. */
async function applyChangeSet(
  deps: ControlDeps,
  input: {
    title: string;
    rows: (ChangeRow & { note: string })[];
    defaults: { key: string; label: string; value: string }[];
    alsoNewApps: boolean;
  },
  only?: string[],
): Promise<{ items: StatusItem[]; undo: ChangeSetUndo }> {
  const { store, api } = deps;
  const undo: ChangeSetUndo = { settings: [], files: [], started: [] };
  const items: StatusItem[] = [];
  const set = (key: string, value: unknown) => {
    undo.settings.push({ key, prev: store.getSetting(key, null) });
    store.setSetting(key, value);
  };
  if (input.defaults.length) {
    for (const d of input.defaults) set(`defaults.${d.key}`, d.value);
    set('defaults.applyToNewApps', input.alsoNewApps);
    items.push({
      text: `Settings › Defaults: ${input.defaults.map((d) => `${d.label.toLowerCase()} set to ${d.value}`).join(', ')}${input.alsoNewApps ? ' for new apps' : ''}`,
      state: 'done',
    });
  }
  const apps = await api.apps.list();
  const live = await api.sessions.list({ states: LIVE });
  const at = new Date().toISOString();
  for (const r of input.rows.filter((x) => !only || only.includes(x.appId))) {
    const app = apps.find((a) => a.id === r.appId);
    if (!app) {
      items.push({ text: `${r.app}: app not found`, state: 'failed' });
      continue;
    }
    // Applied where it lands (documents in place, then only the modules it touches), not a phase re-run.
    if (api.pipeline.change && !store.getSetting<boolean>(`app.${app.id}.hold`, false)) {
      try {
        const c = await api.pipeline.change({
          appId: app.id,
          title: input.title,
          instruction: `${r.what}\n\n${r.note}`.trim(),
          docs: true,
        });
        undo.changes = [...(undo.changes ?? []), { appId: app.id, id: c.id }];
        // Agents of the app working right now hear it at once.
        const mine = live.filter((s) => s.appId === app.id && (!r.roles.length || r.roles.includes(s.role)));
        for (const s of mine) await api.sessions.send({ id: s.id, text: `${input.title}: ${r.what}\n\n${r.note}` });
        items.push({
          text: `${app.name}: ${c.result.at(-1) ?? 'change started'}${mine.length ? ` · told ${mine.map((s) => s.role).join(', ')}` : ''}`,
          state: 'running',
          change: { appId: app.id, id: c.id },
        });
      } catch (e) {
        items.push({ text: `${app.name}: ${(e as Error).message}`, state: 'failed' });
      }
      continue;
    }
    // The note every agent of the app reads: docs/changes/<date>-<title>.md.
    const dir = join(app.path, 'docs', 'changes');
    const file = join(dir, `${at.slice(0, 10)}-${slug(input.title)}.md`);
    try {
      mkdirSync(dir, { recursive: true });
      writeFileSync(
        file,
        `---\nstatus: todo\nowner: ${r.roles.join(', ') || 'team'}\nfrom: Ask Rivet\n---\n# ${input.title}\n\n${r.what}\n\n${r.note}\n`,
      );
      undo.files.push(file);
    } catch (e) {
      items.push({ text: `${app.name}: could not write the note (${(e as Error).message})`, state: 'failed' });
      continue;
    }
    const roleText = r.roles.length ? r.roles.join(', ') : 'the team';
    if (store.getSetting<boolean>(`app.${app.id}.hold`, false)) {
      items.push({ text: `${app.name}: on hold · note filed for ${roleText}`, state: 'waiting' });
      continue;
    }
    try {
      const v = await api.pipeline.view({ appId: app.id });
      const phase = r.phase ? v.phases.find((p) => p.id === r.phase) : undefined;
      const atGate = v.phases.find((p) => p.status === 'gate');
      const mine = live.filter((s) => s.appId === app.id && (!r.roles.length || r.roles.includes(s.role)));
      if (phase && phase.status === 'gate') {
        await api.pipeline.decide({
          appId: app.id,
          phase: phase.id as Phase,
          decision: 'rejected',
          comment: `${r.what}\n\n${r.note}`,
        });
        undo.started.push({ appId: app.id, after: at });
        items.push({ text: `${app.name}: ${phase.id} re-runs with the change · ${roleText}`, state: 'running' });
      } else if (mine.length) {
        for (const s of mine) await api.sessions.send({ id: s.id, text: `${input.title}: ${r.what}\n\n${r.note}` });
        items.push({ text: `${app.name}: told ${mine.map((s) => s.role).join(', ')} (running now)`, state: 'running' });
      } else if (phase && !phase.soon && ['idle', 'blocked', 'approved', 'rejected'].includes(phase.status)) {
        await api.pipeline.start({ appId: app.id, phase: phase.id as Phase, force: phase.status === 'approved' });
        undo.started.push({ appId: app.id, after: at });
        items.push({ text: `${app.name}: ${phase.name} task started · ${roleText}`, state: 'running' });
      } else if (atGate && ['G6', 'G7'].includes(atGate.gate ?? '')) {
        items.push({ text: `${app.name}: waiting for you at ${atGate.gate}`, state: 'waiting' });
      } else items.push({ text: `${app.name}: note filed · picked up by the next run`, state: 'queued' });
    } catch (e) {
      items.push({ text: `${app.name}: ${(e as Error).message}`, state: 'failed' });
    }
  }
  return { items, undo };
}

async function undoChangeSet(deps: ControlDeps, undo: ChangeSetUndo): Promise<StatusItem[]> {
  const items: StatusItem[] = [];
  for (const s of [...undo.settings].reverse()) deps.store.setSetting(s.key, s.prev);
  for (const c of undo.changes ?? []) {
    try {
      await deps.api.pipeline.revertChange?.(c);
      items.push({ text: `${await appName(deps, c.appId)}: change reverted`, state: 'done' });
    } catch (e) {
      items.push({ text: `${await appName(deps, c.appId)}: ${(e as Error).message}`, state: 'failed' });
    }
  }
  if (undo.settings.length) items.push({ text: 'Settings › Defaults restored', state: 'done' });
  for (const f of undo.files) if (existsSync(f)) rmSync(f, { force: true });
  if (undo.files.length)
    items.push({
      text: `${undo.files.length} change note${undo.files.length === 1 ? '' : 's'} removed`,
      state: 'done',
    });
  const live = await deps.api.sessions.list({ states: LIVE });
  for (const st of undo.started) {
    const mine = live.filter((s) => s.appId === st.appId && s.startedAt >= st.after);
    for (const s of mine) await deps.api.sessions.stop({ id: s.id });
    items.push({
      text: `${await appName(deps, st.appId)}: ${mine.length} run${mine.length === 1 ? '' : 's'} stopped`,
      state: 'done',
    });
  }
  return items;
}

/** Copies a chat's attachments into the app (docs/inputs) with a README of where each one goes. */
function fileAttachments(deps: ControlDeps, chatId: string, appPath: string): number {
  const files = deps.chats.attachments(chatId);
  if (!files.length) return 0;
  const dir = join(appPath, 'docs', 'inputs');
  mkdirSync(dir, { recursive: true });
  const rows: string[] = [];
  for (const f of files) {
    try {
      writeFileSync(join(dir, f.name), readFileSync(f.file));
      rows.push(`- ${f.name} → ${fileDestinations(f.name).join(', ')}`);
    } catch {
      /* a file deleted from the chat folder is skipped */
    }
  }
  writeFileSync(
    join(dir, 'README.md'),
    `# Inputs from Ask Rivet\n\nRead these with the intake. Where each one goes:\n\n${rows.join('\n')}\n`,
  );
  return rows.length;
}

/**
 * Runs a proposal because you clicked its button. Returns status lines for the chat. A change set can be limited to
 * some apps (Pick apps).
 */
export async function applyProposal(
  deps: ControlDeps,
  proposalId: string,
  opts: { appIds?: string[]; alsoNewApps?: boolean } = {},
): Promise<{ items: StatusItem[]; appId?: string }> {
  const { chats, api, store } = deps;
  let p = chats.proposal(proposalId);
  if (!p) throw new Error('Unknown proposal');
  if (p.kind === 'change_set_ref') {
    const ref = (p.payload as { input: { proposalId: string } }).input.proposalId;
    chats.setProposal(p.id, { status: 'applied' });
    return applyProposal(deps, ref, opts);
  }
  if (p.kind === 'change_set_undo') {
    const ref = (p.payload as { input: { proposalId: string } }).input.proposalId;
    chats.setProposal(p.id, { status: 'applied' });
    return undoProposal(deps, ref);
  }
  if (p.status === 'applied') throw new Error('Already applied');
  if (p.status === 'undone') throw new Error('This was undone; ask Rivet again');
  const input = (p.payload as { input: Record<string, unknown> }).input;
  const items: StatusItem[] = [];
  let appId: string | undefined;
  try {
    switch (p.kind) {
      case 'change_set': {
        const cs = input as unknown as Parameters<typeof applyChangeSet>[1];
        if (opts.alsoNewApps !== undefined) cs.alsoNewApps = opts.alsoNewApps;
        const r = await applyChangeSet(deps, cs, opts.appIds);
        chats.setProposal(p.id, {
          status: 'applied',
          undo: r.undo,
          result: { items: r.items, appIds: opts.appIds ?? cs.rows.map((x) => x.appId) },
          payload: { ...p.payload, input: cs },
        });
        return { items: r.items };
      }
      case 'plan': {
        const i = input as {
          appId: string | null;
          create: CreateAppInput | null;
          mode: string;
          startPhase: Phase;
          researchLight?: boolean;
        };
        appId = i.appId ?? undefined;
        if (!appId && i.create) {
          const created = await api.apps.create(i.create);
          appId = created.app.id;
          items.push({ text: `${created.app.name} created · crew installed`, state: 'done' });
          const n = fileAttachments(deps, p.chatId, created.app.path);
          if (n) items.push({ text: `${n} file${n === 1 ? '' : 's'} filed into docs/inputs`, state: 'done' });
          const intake = join(chats.folder(p.chatId), '00-intake.md');
          if (existsSync(intake)) {
            const light = i.researchLight
              ? '\n## Research\nKeep it light: the attached deck already covers the market. Check its claims and fill gaps only.\n'
              : '';
            writeFileSync(join(created.app.path, 'docs', '00-intake.md'), `${readFileSync(intake, 'utf8')}${light}`);
            items.push({ text: 'docs/00-intake.md written from the brief', state: 'done' });
          }
          chats.update(p.chatId, { scope: `app:${appId}` });
        }
        if (!appId) throw new Error('No app to build');
        store.setSetting(`app.${appId}.mode`, i.mode === 'autopilot' ? 'autopilot' : 'guided');
        items.push({
          text: `Mode: ${i.mode === 'autopilot' ? 'autopilot (stops for keys, accounts, budget ≥80%, G6, G7)' : 'guided'}`,
          state: 'done',
        });
        if (store.getSetting<boolean>(`app.${appId}.hold`, false))
          items.push({ text: 'On hold: the pipeline starts when you release it', state: 'waiting' });
        else {
          await api.pipeline.start({ appId, phase: i.startPhase });
          items.push({ text: `${i.startPhase === 'P2' ? 'Research' : 'Plan'} started`, state: 'running' });
        }
        break;
      }
      case 'create_app': {
        const created = await api.apps.create((input as { create: CreateAppInput }).create);
        appId = created.app.id;
        const n = fileAttachments(deps, p.chatId, created.app.path);
        items.push({ text: `${created.app.name} created${n ? ` · ${n} files filed` : ''}`, state: 'done' });
        const chat = chats.get(p.chatId);
        if (chat?.scope === 'new') chats.update(p.chatId, { scope: `app:${appId}` });
        break;
      }
      case 'intake_save': {
        const a = (await api.apps.list()).find((x) => x.id === input.appId);
        const src = join(chats.folder(p.chatId), '00-intake.md');
        if (!a || !existsSync(src)) throw new Error('Nothing to save');
        writeFileSync(join(a.path, 'docs', '00-intake.md'), readFileSync(src));
        items.push({ text: `${a.name}: docs/00-intake.md saved`, state: 'done' });
        break;
      }
      case 'phase_start': {
        const i = input as { appId: string; phase: Phase; force: boolean };
        if (store.getSetting<boolean>(`app.${i.appId}.hold`, false)) throw new Error('The app is on hold');
        await api.pipeline.start(i);
        items.push({ text: `${await appName(deps, i.appId)}: ${i.phase} started`, state: 'running' });
        break;
      }
      case 'set_mode': {
        const i = input as { appId: string; mode: 'guided' | 'autopilot' };
        store.setSetting(`app.${i.appId}.mode`, i.mode);
        const approved = i.mode === 'autopilot' ? deps.autopilot(i.appId) : [];
        items.push({
          text: `${await appName(deps, i.appId)}: ${i.mode}${approved.length ? ` · approved ${approved.join(', ')}` : ''}`,
          state: 'done',
        });
        break;
      }
      case 'session_resume':
        await api.sessions.resume(input as { id: string; prompt?: string });
        items.push({ text: 'Session resumed', state: 'running' });
        break;
      case 'session_stop':
        await api.sessions.stop(input as { id: string });
        items.push({ text: 'Session stopped', state: 'done' });
        break;
      case 'session_send':
        await api.sessions.send(input as { id: string; text: string });
        items.push({ text: 'Message sent', state: 'done' });
        break;
      case 'readiness_answer': {
        if (!api.readiness) throw new Error('Keys and decisions are not available here');
        const i = input as { appId: string; id: string; option: string; note: string | null };
        await api.readiness.answer(i);
        items.push({ text: `Answer saved: ${i.id} → ${i.option}`, state: 'done' });
        break;
      }
      case 'name_pick': {
        const i = input as { appId: string | null; chatId: string | null; name: string };
        if (i.appId) {
          if (!api.naming) throw new Error('Naming is not available here');
          const r = await api.naming.pick({ appId: i.appId, name: i.name });
          appId = i.appId;
          items.push({ text: `${r.prev} is now ${r.name} · intake and listing drafts updated`, state: 'done' });
        } else {
          chats.mergeBrief(p.chatId, { name: i.name });
          items.push({ text: `The new app is called ${i.name} (in the brief)`, state: 'done' });
        }
        // One name per card set: the other picks in this chat are spent.
        for (const o of chats.proposals(p.chatId))
          if (o.kind === 'name_pick' && o.id !== p.id && o.status === 'open')
            chats.setProposal(o.id, { status: 'dismissed' });
        break;
      }
      case 'gate_decide': {
        const i = input as { appId: string; phase: Phase; decision: 'approved' | 'rejected'; comment: string | null };
        await api.pipeline.decide(i);
        items.push({ text: `${await appName(deps, i.appId)}: ${i.phase} gate ${i.decision}`, state: 'done' });
        break;
      }
      case 'need_resolve':
        await api.needs.resolve(input as { id: string; note: string });
        items.push({ text: 'Marked done in Needs you', state: 'done' });
        break;
      case 'skill_install':
        await api.crew.install(input as Parameters<ControlApi['crew']['install']>[0]);
        items.push({ text: 'Installed', state: 'done' });
        break;
      case 'skill_generate':
        await api.crew.generate(input as Parameters<ControlApi['crew']['generate']>[0]);
        items.push({ text: 'Crew builder started', state: 'running' });
        break;
      case 'crew_configure':
        await api.apps.configureCrew(input as { appId: string });
        items.push({ text: 'Crew re-installed', state: 'done' });
        break;
      case 'startup_check': {
        const r = (await api.providers.test()) as { label: string; status: string }[];
        for (const x of r)
          items.push({ text: `${x.label}: ${x.status}`, state: x.status === 'fail' ? 'failed' : 'done' });
        break;
      }
      case 'github_push': {
        if (!api.github) throw new Error('Source control is not available');
        const i = input as { appId: string; branch?: string };
        const r = (await api.github.push(i)) as { branch: string; commit: string };
        items.push({ text: `Pushed ${r.branch} (${r.commit.slice(0, 7)})`, state: 'done' });
        appId = i.appId;
        break;
      }
      case 'github_open_pr': {
        if (!api.github) throw new Error('Source control is not available');
        const i = input as { appId: string };
        const r = (await api.github.openPr(i)) as { number: number; version: string; url: string };
        items.push({ text: `Release pull request #${r.number} (v${r.version}) is open: ${r.url}`, state: 'done' });
        appId = i.appId;
        break;
      }
      case 'ci_run': {
        if (!api.ci) throw new Error('CI/CD is not available');
        const i = input as { appId: string; workflow: 'android' | 'ios' };
        const r = (await api.ci.run({ ...i, confirm: true })) as { workflow: string; ref: string };
        items.push({
          text: `${r.workflow === 'ios' ? 'iOS' : 'Android'} workflow started on ${r.ref}`,
          state: 'running',
        });
        appId = i.appId;
        break;
      }
      case 'app_run': {
        const i = input as { appId: string; action: 'pause' | 'stop' | 'resume' | 'restart' };
        if (!api.apps.run) throw new Error('App controls are not available here');
        await api.apps.run(i);
        items.push({ text: `${await appName(deps, i.appId)}: ${i.action} done`, state: 'done' });
        break;
      }
      case 'app_change': {
        const i = input as { appId: string; title: string; instruction: string; modules: string[]; docs: boolean };
        if (!api.pipeline.change) throw new Error('Changes are not available here');
        const c = await api.pipeline.change(i);
        items.push({
          text: `${await appName(deps, i.appId)}: ${i.title} · ${c.result.at(-1) ?? 'started'}`,
          state: 'running',
        });
        break;
      }
      case 'app_change_revert': {
        const i = input as { appId: string; id: string };
        if (!api.pipeline.revertChange) throw new Error('Changes are not available here');
        const c = await api.pipeline.revertChange(i);
        for (const r of c.result.slice(-3)) items.push({ text: r, state: 'done' });
        break;
      }
      case 'step_rerun': {
        const i = input as { appId: string; phase: Phase; step: string; note: string | null };
        if (!api.pipeline.rerun) throw new Error('Re-running a step is not available here');
        await api.pipeline.rerun(i);
        items.push({ text: `${i.phase} · ${i.step} runs again`, state: 'running' });
        break;
      }
      case 'doc_write': {
        const i = input as { appId: string; path: string; text: string };
        if (!api.docs.write) throw new Error('Editing documents is not available here');
        await api.docs.write(i);
        items.push({ text: `${i.path} saved`, state: 'done' });
        break;
      }
      case 'hold_release': {
        const i = input as { appId: string };
        store.setSetting(`app.${i.appId}.hold`, false);
        items.push({ text: `${await appName(deps, i.appId)}: hold released`, state: 'done' });
        break;
      }
      case 'preset_set':
        await api.routing.applyPreset(input as { preset: 'thrifty' | 'balanced' | 'quality' });
        items.push({ text: `Preset: ${String(input.preset)}`, state: 'done' });
        break;
      case 'role_set': {
        const i = input as { role: string; models: string[]; effort?: string };
        const cur = (await api.routing.roles()).find((r) => r.role === i.role);
        if (!cur) throw new Error(`Unknown role ${i.role}`);
        await api.routing.setRole({
          ...cur,
          models: i.models,
          fallback: i.models[1] ?? null,
          effort: (i.effort ?? cur.effort) as RoleConfig['effort'],
        });
        items.push({ text: `${cur.label}: ${i.models.join(', ')}`, state: 'done' });
        break;
      }
      default:
        throw new Error(`Unknown proposal kind ${p.kind}`);
    }
  } catch (e) {
    chats.setProposal(p.id, { status: 'failed', result: { error: (e as Error).message } });
    throw e;
  }
  p = chats.setProposal(p.id, { status: 'applied', result: { items, appId } })!;
  return { items, appId };
}

/** Undoes an applied change set. */
export async function undoProposal(deps: ControlDeps, proposalId: string): Promise<{ items: StatusItem[] }> {
  const p = deps.chats.proposal(proposalId);
  if (p?.kind !== 'change_set') throw new Error('Only a change set can be undone');
  if (p.status !== 'applied') throw new Error('Nothing applied to undo');
  const items = await undoChangeSet(deps, p.undo as ChangeSetUndo);
  deps.chats.setProposal(p.id, { status: 'undone' });
  return { items };
}

/** Diffs a change set would make, per app (Preview diffs). */
export function previewChangeSet(
  deps: ControlDeps,
  proposalId: string,
): { defaults: { key: string; from: unknown; to: string }[]; notes: { app: string; file: string; text: string }[] } {
  const p = deps.chats.proposal(proposalId);
  if (p?.kind !== 'change_set') throw new Error('Unknown change set');
  const i = (
    p.payload as {
      input: { title: string; rows: (ChangeRow & { note: string })[]; defaults: { key: string; value: string }[] };
    }
  ).input;
  const day = new Date().toISOString().slice(0, 10);
  return {
    defaults: i.defaults.map((d) => ({
      key: `defaults.${d.key}`,
      from: deps.store.getSetting(`defaults.${d.key}`, null),
      to: d.value,
    })),
    notes: i.rows.map((r) => ({
      app: r.app,
      file: `docs/changes/${day}-${slug(i.title)}.md`,
      text: `# ${i.title}\n\n${r.what}\n\n${r.note}`,
    })),
  };
}
