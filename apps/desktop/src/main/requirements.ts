/**
 * Requirements: what an app's next phases need on this machine before they start, walked as a dependency chain.
 *
 *   role → model → harness CLI installed → login connected → MCP tools the role uses → outside services the stack uses
 *
 * For every role a phase wakes (from the pipeline's own step list, for the app's stack) it checks that at least one of
 * the role's models has its CLI installed and a usable login (the router skips the rest: see Router.setHarnessCheck),
 * that the role's MCP servers can launch (Pencil for design, the device server for device QA, Context7 for developer
 * roles, CodeGraph for all), and that the services the stack needs are there (Supabase, Docker, GitHub, Firebase,
 * adb). Each missing thing is one item, deduped across roles and phases, with the exact fix and a deep link
 * (Harnesses, Providers, Settings › Connections, Crew setup, Device lab). `syncRequirementNeeds` turns them into one
 * Needs-you item each and resolves those items once the thing is there.
 *
 * `resolveRequirements` is pure; `appRequirements` gathers its input from the engine.
 */
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { type AppStack, DEFAULT_STACK } from '@shipwright/library';
import { MODELS } from '@shipwright/router';
import { type Account, harnessOfProvider, isFreeKind, type Provider, providerOf } from '@shipwright/shared';
import type { Store } from '@shipwright/store';
import { z } from 'zod';
import { hint } from './backend-cli';
import { SUPABASE_TOKEN, secretStore } from './connect-secrets';
import { deviceLauncher } from './devicelab';
import { type Engine, SHIPWRIGHT_HOME } from './engine';
import { PHASES, type PhaseId } from './pipeline';
import { TOOL_DEFAULTS, type ToolPlanRow, type ToolSetting, toolPlan } from './tools';
import { t } from './trpc';

export type RequirementKind = 'install' | 'sign-in' | 'connect';

export interface Requirement {
  /** Dedupe key: harness:<provider>, login:<provider>, mcp:<server>, service:<id>, bin:<name>. */
  id: string;
  kind: RequirementKind;
  /** What is missing, e.g. "Codex CLI". */
  what: string;
  /** One line for a strip or a Needs-you title, e.g. "Install the Codex CLI". */
  title: string;
  /** The exact fix, in words. */
  fix: string;
  /** A command to copy, when there is one. */
  command: string | null;
  /** Deep link in the app. */
  link: string;
  linkLabel: string;
  /** Roles that need it (empty for stack services). */
  roles: string[];
  phases: PhaseId[];
  /**
   * Required: a step can't run without it (a role with no runnable model; Pencil for design; the device server for
   * device QA). Required items become Needs-you items. Optional ones (outside services, CodeGraph, Context7) never
   * hold a phase: the step runs without them and agents are told to use local or mock alternatives.
   */
  required: boolean;
}

export const LINKS = {
  harnesses: { link: '/settings/harnesses', linkLabel: 'Harnesses' },
  providers: { link: '/settings/providers', linkLabel: 'Providers' },
  connections: { link: '/settings/connections', linkLabel: 'Settings › Connections' },
  crew: { link: '/settings/crew', linkLabel: 'Crew setup' },
  devices: { link: '/devices', linkLabel: 'Device lab' },
} as const;

export interface RoleNeed {
  role: string;
  label: string;
  models: string[];
  phases: PhaseId[];
}

export interface ServiceNeed {
  id: 'supabase' | 'docker' | 'github' | 'firebase' | 'adb';
  phases: PhaseId[];
}

export interface ResolveInput {
  roles: RoleNeed[];
  /** A provider's CLI is on PATH. */
  installed: (provider: Provider) => boolean;
  /** Lane 1 logins, any health. */
  logins: Account[];
  /** The role's MCP tool plan (./tools toolPlan). */
  tools: (role: string) => ToolPlanRow[];
  services: ServiceNeed[];
  bin: (name: string) => boolean;
  secret: (name: string) => boolean;
}

export interface Resolved {
  /** Missing things, required first. */
  items: Requirement[];
  /** Ids that were checked and are fine (their old Needs-you items can be resolved). */
  ok: string[];
}

const providerOfModel = (id: string): Provider | null =>
  id.startsWith('ollama:') ? 'ollama' : (MODELS.find((m) => m.id === id)?.provider ?? null);

const usable = (a: Account) => !isFreeKind(a.kind) && a.health !== 'expired' && a.health !== 'paused';

/** Every missing link in the chain for these roles and services. Pure. */
export function resolveRequirements(input: ResolveInput): Resolved {
  const items = new Map<string, Requirement>();
  const ok = new Set<string>();
  const add = (r: Omit<Requirement, 'roles' | 'phases'>, role: string | null, phases: PhaseId[]) => {
    const cur = items.get(r.id) ?? { ...r, roles: [], phases: [] };
    if (role && !cur.roles.includes(role)) cur.roles.push(role);
    for (const p of phases) if (!cur.phases.includes(p)) cur.phases.push(p);
    cur.required ||= r.required;
    items.set(r.id, cur);
  };
  const loginOk = (p: Provider) => input.logins.some((a) => providerOf(a.kind) === p && usable(a));

  for (const r of input.roles) {
    // 1. model → harness → login: one runnable model is enough (the router picks among them).
    const providers = [...new Set(r.models.map(providerOfModel).filter((p): p is Provider => !!p))];
    for (const p of providers) {
      if (input.installed(p)) ok.add(`harness:${p}`);
      if (loginOk(p)) ok.add(`login:${p}`);
    }
    const runnable = providers.some((p) => input.installed(p) && loginOk(p));
    const home = providers[0];
    if (!runnable && home) {
      const h = harnessOfProvider(home);
      const name = h?.name ?? home;
      if (!input.installed(home))
        add(
          {
            id: `harness:${home}`,
            kind: 'install',
            what: `${name} CLI`,
            title: `Install ${name}`,
            fix: `Install the ${name} CLI: no installed CLI can run these roles' models. Harnesses has the install button.`,
            command: h?.install ?? null,
            ...LINKS.harnesses,
            required: true,
          },
          r.role,
          r.phases,
        );
      if (!loginOk(home)) {
        const stale = input.logins.find((a) => providerOf(a.kind) === home && !isFreeKind(a.kind));
        add(
          {
            id: `login:${home}`,
            kind: 'sign-in',
            what: `${name} login`,
            title: stale ? `Sign in to ${name} again` : `Sign in to ${name}`,
            fix: stale
              ? `${stale.label} is ${stale.health}: sign in again (or resume it); no other login can run these roles' models.`
              : `Add a ${name} login: no signed-in provider can run these roles' models.`,
            command: h?.signIn?.login ? [h.bins[0], ...h.signIn.login].join(' ') : null,
            ...LINKS.providers,
            required: true,
          },
          r.role,
          r.phases,
        );
      }
    }
    // 2. MCP tools the role is set to get but can't launch here.
    for (const t of input.tools(r.role)) {
      if (!t.wanted) continue;
      if (t.on) {
        ok.add(`mcp:${t.name}`);
        continue;
      }
      add({ ...MCP_FIX[t.name], required: t.name === 'pencil' || t.name === 'device' }, r.role, r.phases);
    }
  }

  // 3. Outside services the stack and the app's setup use.
  for (const s of input.services) {
    for (const r of serviceChecks(s.id, input)) {
      if (r.ok) ok.add(r.req.id);
      else add(r.req, null, s.phases);
    }
  }
  const order = (p: PhaseId) => PHASES.findIndex((x) => x.id === p);
  for (const i of items.values()) i.phases.sort((a, b) => order(a) - order(b));
  return {
    items: [...items.values()].sort((a, b) => Number(b.required) - Number(a.required) || a.id.localeCompare(b.id)),
    ok: [...ok].filter((id) => !items.has(id)),
  };
}

const MCP_FIX: Record<ToolPlanRow['name'], Omit<Requirement, 'roles' | 'phases' | 'required'>> = {
  codegraph: {
    id: 'mcp:codegraph',
    kind: 'install',
    what: 'CodeGraph',
    title: 'Install CodeGraph',
    fix: 'Install the codegraph CLI so agents get the code map (they work without it, with more file reads).',
    command: 'bun add -g @colbymchenry/codegraph',
    ...LINKS.crew,
  },
  context7: {
    id: 'mcp:context7',
    kind: 'install',
    what: 'Context7 (needs npx)',
    title: 'Install Node.js for Context7',
    fix: 'Context7 (current library docs for developer roles) runs with npx: install Node.js so npx is on PATH.',
    command: null,
    ...LINKS.crew,
  },
  pencil: {
    id: 'mcp:pencil',
    kind: 'install',
    what: 'Pencil',
    title: 'Install Pencil',
    fix: 'The design roles draw in Pencil: install the Pencil desktop app (pencil.dev), or set its MCP command in Crew setup.',
    command: null,
    ...LINKS.crew,
  },
  ask: {
    id: 'mcp:ask',
    kind: 'install',
    what: 'Ask you (device server)',
    title: 'Build the device server',
    fix: 'Agents ask you questions through the built-in device server (out/main/device-mcp.js), missing from this build: rebuild Shipwright.',
    command: 'cd apps/desktop && bun run build',
    ...LINKS.crew,
  },
  device: {
    id: 'mcp:device',
    kind: 'install',
    what: 'Device server',
    title: 'Build the device server',
    fix: 'The device QA tools (out/main/device-mcp.js) are missing from this build: rebuild Shipwright, or set a device MCP command in Crew setup.',
    command: 'cd apps/desktop && bun run build',
    ...LINKS.crew,
  },
};

function serviceChecks(
  id: ServiceNeed['id'],
  i: Pick<ResolveInput, 'bin' | 'secret'>,
): { ok: boolean; req: Omit<Requirement, 'roles' | 'phases'> }[] {
  switch (id) {
    case 'supabase': {
      const h = hint('supabase');
      return [
        {
          ok: i.bin('supabase'),
          req: {
            id: 'bin:supabase',
            kind: 'install',
            what: 'Supabase CLI',
            title: 'Install the Supabase CLI',
            fix: 'The Supabase specialist writes and runs migrations with the Supabase CLI.',
            command: h.command,
            ...LINKS.connections,
            required: false,
          },
        },
        {
          ok: i.secret(SUPABASE_TOKEN),
          req: {
            id: 'service:supabase',
            kind: 'connect',
            what: 'Supabase account',
            title: 'Connect Supabase',
            fix: 'Connect your Supabase account (a personal access token, kept in the keychain) to pick or create the app’s project.',
            command: null,
            ...LINKS.connections,
            required: false,
          },
        },
      ];
    }
    case 'docker': {
      const h = hint('docker');
      return [
        {
          ok: i.bin('docker'),
          req: {
            id: 'bin:docker',
            kind: 'install',
            what: 'Docker',
            title: 'Install Docker',
            fix: 'Docker runs the local Supabase stack (and Compose backends) the build tests against.',
            command: h.command,
            ...LINKS.connections,
            required: false,
          },
        },
      ];
    }
    case 'github':
      return [
        {
          ok: i.bin('gh'),
          req: {
            id: 'bin:gh',
            kind: 'install',
            what: 'GitHub CLI',
            title: 'Install the GitHub CLI',
            fix: 'Pushes, pull requests and releases go through the gh CLI; install it, then sign in with `gh auth login`.',
            command:
              process.platform === 'darwin'
                ? 'brew install gh'
                : process.platform === 'win32'
                  ? 'winget install GitHub.cli'
                  : 'sudo apt install gh',
            ...LINKS.connections,
            required: false,
          },
        },
      ];
    case 'firebase': {
      const h = hint('firebase');
      return [
        {
          ok: i.bin('firebase'),
          req: {
            id: 'bin:firebase',
            kind: 'install',
            what: 'Firebase CLI',
            title: 'Install firebase-tools',
            fix: 'Firebase (backend or App Distribution) runs through firebase-tools.',
            command: h.command,
            ...LINKS.connections,
            required: false,
          },
        },
        {
          ok: i.secret('FIREBASE_TOKEN'),
          req: {
            id: 'service:firebase',
            kind: 'connect',
            what: 'Firebase login',
            title: 'Connect Firebase',
            fix: 'Sign in to Firebase (`firebase login:ci`) and save FIREBASE_TOKEN so builds can go to testers.',
            command: 'firebase login:ci',
            ...LINKS.connections,
            required: false,
          },
        },
      ];
    }
    case 'adb':
      return [
        {
          ok: i.bin('adb'),
          req: {
            id: 'bin:adb',
            kind: 'install',
            what: 'Android platform tools (adb)',
            title: 'Install adb for device QA',
            fix: 'Device QA drives an Android phone or emulator through adb: install the Android platform tools.',
            command: null,
            ...LINKS.devices,
            required: false,
          },
        },
      ];
  }
}

// ---------- what an app's phases need ----------

const SAMPLE_MODULE = { id: 'module', title: 'Module', depends: [], file: 'docs/05-modules/module.md' };

/** The router roles each phase's agent steps use, for this stack (per-module steps from a sample module). */
export function phaseRoles(stack: AppStack, opts: { discovery?: boolean } = {}): Partial<Record<PhaseId, string[]>> {
  const out: Partial<Record<PhaseId, string[]>> = {};
  for (const p of PHASES) {
    if (p.id === 'P2' && opts.discovery === false) continue;
    const steps = p.build
      ? p.build({ modules: [SAMPLE_MODULE], stack, lanes: {} })
      : p.steps.filter((s) => !s.when || s.when(stack));
    const roles = [...new Set(steps.filter((s) => (s.kind ?? 'agent') === 'agent').map((s) => s.role))];
    // The debugger takes over a module after three failed fix loops.
    if (p.id === 'P5' && !roles.includes('debugger')) roles.push('debugger');
    if (roles.length) out[p.id] = roles;
  }
  return out;
}

/** Outside services the app needs, by phase. */
export function servicesFor(stack: AppStack, app: { github: boolean; firebase: boolean }): ServiceNeed[] {
  const out: ServiceNeed[] = [];
  if (stack.backend === 'supabase') out.push({ id: 'supabase', phases: ['P5'] }, { id: 'docker', phases: ['P5'] });
  if (stack.backend === 'firebase') out.push({ id: 'firebase', phases: ['P5', 'P6'] });
  else if (app.firebase) out.push({ id: 'firebase', phases: ['P6'] });
  if (app.github) out.push({ id: 'github', phases: ['P5', 'P6'] });
  if (stack.mobile === 'flutter' || stack.mobile === 'react-native' || stack.mobile === 'native')
    out.push({ id: 'adb', phases: ['P5'] });
  return out;
}

export interface RequirementsView {
  appId: string;
  /** Phases checked: the one asked for, or every phase not yet approved. */
  phases: PhaseId[];
  items: Requirement[];
  /** Required items missing: the phase's steps can't all run. */
  required: number;
  /** Optional items missing: steps run without them. */
  optional: number;
  /** Ids checked and fine. */
  ok: string[];
  checkedAt: string;
}

type PipelineState = Partial<Record<PhaseId, { status?: string }>>;

/** What an app's phase (or every phase still ahead) needs on this machine. */
export function appRequirements(
  engine: Engine,
  appId: string,
  opts: { phase?: PhaseId | null } = {},
): RequirementsView {
  const { store, router } = engine;
  const app = store.apps().find((a) => a.id === appId);
  const stack = (() => {
    try {
      return engine.stackOf(appId);
    } catch {
      return { ...DEFAULT_STACK };
    }
  })();
  const discovery = store.getSetting<boolean>(`app.${appId}.discovery`, true);
  const byPhase = phaseRoles(stack, { discovery });
  const state = store.getSetting<PipelineState>(`app.${appId}.pipeline`, {});
  const phases = (Object.keys(byPhase) as PhaseId[]).filter((p) =>
    opts.phase ? p === opts.phase : !['approved', 'skipped'].includes(state[p]?.status ?? 'idle'),
  );
  const roleIds = new Map<string, PhaseId[]>();
  for (const p of phases) for (const r of byPhase[p] ?? []) roleIds.set(r, [...(roleIds.get(r) ?? []), p]);
  const roles: RoleNeed[] = [];
  for (const [role, ps] of roleIds) {
    try {
      const cfg = router.role(role);
      roles.push({ role, label: cfg.label, models: cfg.models, phases: ps });
    } catch {
      /* a role this database doesn't have yet */
    }
  }
  const bin = (n: string) => !!engine.resolveBin(n);
  const secrets = secretStore(engine);
  const deps = {
    setting: <K extends ToolSetting>(k: K) => store.getSetting(k, TOOL_DEFAULTS[k]),
    resolveBin: engine.resolveBin,
    codegraphBin: engine.resolveBin('codegraph'),
    deviceMcp: deviceLauncher(SHIPWRIGHT_HOME),
  };
  const github =
    !!store.getSetting(`app.${appId}.github`, null) ||
    (() => {
      const g = store.getSetting<{ ownerConfirmed?: boolean; autoCreate?: boolean }>('github.settings', {});
      return !!g.ownerConfirmed && g.autoCreate !== false;
    })();
  const firebase =
    !!store.getSetting(`app.${appId}.firebase`, null) || (!!app && existsSync(join(app.path, 'firebase.json')));
  const services = servicesFor(stack, { github, firebase }).filter((s) => s.phases.some((p) => phases.includes(p)));
  const r = resolveRequirements({
    roles,
    installed: (p) => !!harnessOfProvider(p)?.bins.some(bin),
    logins: store.accounts().filter((a) => !isFreeKind(a.kind)),
    tools: (role) => toolPlan(role, deps),
    services: services.map((s) => ({ ...s, phases: s.phases.filter((p) => phases.includes(p)) })),
    bin,
    secret: (n) => {
      try {
        return secrets.has(n);
      } catch {
        return false;
      }
    },
  });
  return {
    appId,
    phases,
    items: r.items,
    required: r.items.filter((i) => i.required).length,
    optional: r.items.filter((i) => !i.required).length,
    ok: r.ok,
    checkedAt: new Date().toISOString(),
  };
}

/** Setting that maps a requirement id to its open Needs-you item (one item per missing thing, across apps). */
const NEEDS_KEY = 'requirements.needs';

/**
 * One Needs-you item per missing REQUIRED requirement (deduped by id, across apps and phases; a snoozed one stays
 * snoozed), and resolves the items of requirements that are fine now. Optional items never become Needs-you items.
 */
export function syncRequirementNeeds(
  store: Pick<Store, 'getSetting' | 'setSetting' | 'openNeed' | 'resolveNeed' | 'need'>,
  r: { items: Requirement[]; ok?: string[] },
  /** The app that asked first: the item shows on its Pipeline too (one item still serves every app). */
  appId: string | null = null,
): { opened: string[]; resolved: string[] } {
  const map = { ...store.getSetting<Record<string, string>>(NEEDS_KEY, {}) };
  const opened: string[] = [];
  const resolved: string[] = [];
  for (const item of r.items) {
    if (!item.required) continue;
    const cur = map[item.id] ? store.need(map[item.id]!) : undefined;
    if (cur && cur.status !== 'resolved') continue;
    const need = store.openNeed({
      appId,
      type: 'HUMAN_ONLY',
      title: item.title,
      link: item.link?.startsWith('/') ? item.link : null,
      detail: `${item.fix}${item.command ? ` Command: ${item.command}` : ''} Open ${item.linkLabel} (${item.link}).${item.roles.length ? ` Needed by: ${item.roles.join(', ')}.` : ''}${item.phases.length ? ` Phases: ${item.phases.join(', ')}.` : ''}`,
    });
    map[item.id] = need.id;
    opened.push(item.id);
  }
  // Fine now, or no longer required (e.g. another model of the role became runnable).
  const required = new Set(r.items.filter((i) => i.required).map((i) => i.id));
  for (const id of [
    ...(r.ok ?? []),
    ...Object.keys(map).filter((k) => !required.has(k) && r.items.some((i) => i.id === k)),
  ]) {
    const needId = map[id];
    if (!needId) continue;
    const cur = store.need(needId);
    if (cur && cur.status !== 'resolved') store.resolveNeed(needId, 'Requirement met');
    delete map[id];
    resolved.push(id);
  }
  if (opened.length || resolved.length) store.setSetting(NEEDS_KEY, map);
  return { opened, resolved };
}

/**
 * One prompt line for agents about the optional services this app uses that aren't connected here, or '' when
 * there are none: the step runs anyway with local or mock alternatives instead of waiting.
 */
export function optionalServicesNote(items: Requirement[]): string {
  const missing = items.filter((i) => !i.required && (i.id.startsWith('service:') || i.id.startsWith('bin:')));
  if (!missing.length) return '';
  return `Not connected on this machine (optional, do not wait for them): ${missing.map((i) => i.what).join(', ')}. Use local or mock alternatives (env placeholders, local emulators, fakes in tests), never invent keys, and list what the real service needs under "Required before release".`;
}

/** The optional-services line for an app's phase (./pipeline appends it to agent prompts). */
export function optionalServicesNoteFor(engine: Engine, appId: string, phase?: PhaseId | null): string {
  try {
    return optionalServicesNote(appRequirements(engine, appId, { phase: phase ?? null }).items);
  } catch {
    return '';
  }
}

const PHASE_IDS = ['P2', 'P3', 'P4', 'P5', 'P6', 'P7'] as const;

/** tRPC `requirements.*`, merged into ./api. Reading an app's requirements also syncs their Needs-you items. */
export function requirementsRouters(engine: Engine) {
  return {
    requirements: t.router({
      forApp: t.procedure
        .input(z.object({ appId: z.string(), phase: z.enum(PHASE_IDS).nullable().optional() }))
        .query(({ input }) => {
          const view = appRequirements(engine, input.appId, { phase: input.phase ?? null });
          try {
            syncRequirementNeeds(engine.store, view, input.appId);
          } catch {
            /* Needs you is best effort; the strip still shows what's missing */
          }
          return view;
        }),
      /** Every app's requirements merged by item (Home dashboard): required first, each with the apps needing it. */
      all: t.procedure.query(() => {
        const apps = engine.store.apps();
        const merged = new Map<string, Requirement & { apps: { id: string; name: string; held: boolean }[] }>();
        for (const app of apps) {
          let view: ReturnType<typeof appRequirements>;
          try {
            view = appRequirements(engine, app.id, { phase: null });
          } catch {
            continue;
          }
          const held = engine.store.getSetting<boolean>(`app.${app.id}.hold`, false) === true;
          for (const i of view.items) {
            const m = merged.get(i.id);
            const entry = { id: app.id, name: app.name, held };
            if (!m) merged.set(i.id, { ...i, roles: [...i.roles], phases: [...i.phases], apps: [entry] });
            else {
              m.apps.push(entry);
              m.required ||= i.required;
              for (const r of i.roles) if (!m.roles.includes(r)) m.roles.push(r);
              for (const ph of i.phases) if (!m.phases.includes(ph)) m.phases.push(ph);
            }
          }
        }
        const items = [...merged.values()].sort(
          (a, b) => Number(b.required) - Number(a.required) || b.apps.length - a.apps.length,
        );
        return { apps: apps.length, items };
      }),
    }),
  };
}
