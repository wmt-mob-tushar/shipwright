/**
 * The team library: WebMobTech's agentic-coding-guidelines repo (one folder per team, each with
 * agents/*.md and skills/<name>/SKILL.md), plus Shipwright's own agents.
 *
 * Shipwright keeps a read-only clone in ~/.shipwright/library/agentic-coding-guidelines, indexes it,
 * and gives each session only what its role and the app's stack need: the team agent's instructions
 * in the system prompt, a few matching skills copied into <cwd>/.claude/skills, and the helper agents
 * in <cwd>/.claude/agents. A session never loads the whole 38k-line library.
 */
import { execFile } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, relative } from 'node:path';
import { promisify } from 'node:util';
import { agentMarkdown, type BuiltInAgent, SHIPWRIGHT_AGENTS } from './agents';
import { heldBack } from './share';

export { agentMarkdown, type BuiltInAgent, SHIPWRIGHT_AGENTS } from './agents';

export const DEFAULT_LIBRARY = {
  url: 'git@gitlab.webmobtech.biz:poc1/web-poc/agentic-coding-guidelines.git',
  branch: 'development',
  folder: 'agentic-coding-guidelines',
};

export type LibTeam =
  | 'flutter'
  | 'node'
  | 'react'
  | 'nextjs'
  | 'laravel'
  | 'python'
  | 'devops'
  | 'qa'
  | 'tokens'
  | 'shipwright';

export interface LibEntry {
  kind: 'agent' | 'skill';
  name: string;
  description: string;
  team: LibTeam;
  model: string | null;
  tools: string | null;
  /** Absolute path of the .md file (agent) or SKILL.md (skill). Empty for built-in agents. */
  path: string;
  /** Skill folder (skills carry references next to SKILL.md). */
  dir: string | null;
  lines: number;
  builtIn: boolean;
}

export interface LibIndex {
  root: string | null;
  commit: string | null;
  entries: LibEntry[];
}

const TEAM_BY_FOLDER: [RegExp, LibTeam][] = [
  [/^Flutter_/, 'flutter'],
  [/^MERN_[^/]*\/backend-/, 'node'],
  [/^MERN_[^/]*\/frontend-/, 'react'],
  [/^MERN_[^/]*\/nextjs-/, 'nextjs'],
  [/^Laravel_/, 'laravel'],
  [/^AI_ML_Python_/, 'python'],
  [/^DevOps_/, 'devops'],
  [/^QA_/, 'qa'],
  [/^Claude_Code_Token_/, 'tokens'],
];

export function teamOf(relPath: string): LibTeam | null {
  for (const [re, team] of TEAM_BY_FOLDER) if (re.test(relPath)) return team;
  return null;
}

/** Minimal YAML front matter: `key: value` lines, values may be quoted. */
export function parseFrontmatter(text: string): { data: Record<string, string>; body: string } {
  const m = text.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?/);
  if (!m) return { data: {}, body: text };
  const data: Record<string, string> = {};
  let key: string | null = null;
  for (const line of m[1]!.split(/\r?\n/)) {
    const kv = line.match(/^([A-Za-z][\w-]*):\s*(.*)$/);
    if (kv) {
      key = kv[1]!;
      data[key] = kv[2]!.replace(/^["']|["']$/g, '').trim();
    } else if (key && /^\s+\S/.test(line)) {
      data[key] = `${data[key]} ${line.trim()}`.trim();
    }
  }
  return { data, body: text.slice(m[0].length) };
}

function walk(dir: string, out: string[], depth = 0): void {
  if (depth > 6) return;
  for (const name of readdirSync(dir)) {
    if (name === '.git' || name === 'node_modules') continue;
    const p = join(dir, name);
    const st = statSync(p);
    if (st.isDirectory()) walk(p, out, depth + 1);
    else if (name.endsWith('.md')) out.push(p);
  }
}

function builtInEntries(): LibEntry[] {
  return SHIPWRIGHT_AGENTS.map((a) => ({
    kind: 'agent' as const,
    name: a.name,
    description: a.description,
    team: 'shipwright' as const,
    model: a.model,
    tools: a.tools,
    path: '',
    dir: null,
    lines: a.body.split('\n').length,
    builtIn: true,
  }));
}

/** Indexes agents/*.md and skills/<name>/SKILL.md under `root`. Missing root → built-ins only. */
/**
 * Skills outside the team library that roles may use when the library has none for a stack (e.g. Riverpod,
 * Supabase): each `<root>/<name>/SKILL.md`, read only and copied into the app like any other skill. The team
 * library wins when both have the same name.
 */
function extraSkills(roots: string[]): LibEntry[] {
  const out: LibEntry[] = [];
  for (const root of roots) {
    if (!existsSync(root)) continue;
    for (const name of readdirSync(root)) {
      const file = join(root, name, 'SKILL.md');
      if (!existsSync(file)) continue;
      const text = readFileSync(file, 'utf8');
      const { data } = parseFrontmatter(text);
      // Drafts and retired items (learned, generated) wait for approval in the Marketplace.
      if (heldBack(join(root, name), data.status)) continue;
      out.push({
        kind: 'skill',
        name: data.name || name,
        description: data.description ?? '',
        team: 'shipwright',
        model: null,
        tools: null,
        path: file,
        dir: dirname(file),
        lines: text.split('\n').length,
        builtIn: false,
      });
    }
  }
  return out;
}

/**
 * `builtInSkillRoots`: folders of Shipwright's own skills (the QA skills from @shipwright/qa-kit, written to
 * ~/.shipwright/skills at start). They are listed as built-in, next to the built-in agents.
 */
export function indexLibrary(
  root: string | null,
  extraSkillRoots: string[] = [],
  builtInSkillRoots: string[] = [],
): LibIndex {
  const extra = extraSkills(extraSkillRoots);
  const entries = [...builtInEntries(), ...extraSkills(builtInSkillRoots).map((e) => ({ ...e, builtIn: true }))];
  if (!root || !existsSync(root)) return { root: null, commit: null, entries: [...entries, ...extra] };
  const files: string[] = [];
  walk(root, files);
  for (const file of files) {
    const rel = relative(root, file);
    const team = teamOf(rel);
    if (!team) continue;
    const isAgent = /(^|\/)agents\/[^/]+\.md$/.test(rel);
    const isSkill = /(^|\/)skills\/[^/]+\/SKILL\.md$/.test(rel);
    const isTokenScout = team === 'tokens' && basename(rel) === 'scout.md';
    if (!isAgent && !isSkill && !isTokenScout) continue;
    const text = readFileSync(file, 'utf8');
    const { data } = parseFrontmatter(text);
    const name = data.name || basename(isSkill ? dirname(file) : file, '.md');
    entries.push({
      kind: isSkill ? 'skill' : 'agent',
      name,
      description: data.description ?? '',
      team,
      model: data.model ?? null,
      tools: data.tools ?? null,
      path: file,
      dir: isSkill ? dirname(file) : null,
      lines: text.split('\n').length,
      builtIn: false,
    });
  }
  for (const e of extra) if (!entries.some((x) => x.kind === 'skill' && x.name === e.name)) entries.push(e);
  let commit: string | null = null;
  try {
    const head = readFileSync(join(root, '.git', 'HEAD'), 'utf8').trim();
    const ref = head.startsWith('ref: ') ? head.slice(5) : null;
    commit = ref
      ? readFileSync(join(root, '.git', ref), 'utf8')
          .trim()
          .slice(0, 8)
      : head.slice(0, 8);
  } catch {
    /* not a git checkout */
  }
  return { root, commit, entries };
}

type Exec = (
  bin: string,
  args: string[],
  opts: { cwd?: string; timeout?: number },
) => Promise<{ stdout: string; stderr: string }>;
const realExec: Exec = (bin, args, opts) =>
  promisify(execFile)(bin, args, { ...opts, encoding: 'utf8' }) as Promise<{ stdout: string; stderr: string }>;

/** Clones the library on first use, then fast-forwards it. Never writes anything else into it. */
export async function syncLibrary(input: {
  home: string;
  url?: string;
  branch?: string;
  exec?: Exec;
}): Promise<{ ok: boolean; root: string; message: string }> {
  const exec = input.exec ?? realExec;
  const url = input.url ?? DEFAULT_LIBRARY.url;
  const branch = input.branch ?? DEFAULT_LIBRARY.branch;
  const base = join(input.home, 'library');
  const root = join(base, DEFAULT_LIBRARY.folder);
  mkdirSync(base, { recursive: true });
  try {
    if (!existsSync(join(root, '.git'))) {
      await exec('git', ['clone', '--depth', '50', '--branch', branch, url, root], { timeout: 120_000 });
      return { ok: true, root, message: `Cloned ${branch}` };
    }
    await exec('git', ['fetch', '--depth', '50', 'origin', branch], { cwd: root, timeout: 120_000 });
    await exec('git', ['checkout', '-q', branch], { cwd: root });
    const { stdout } = await exec('git', ['merge', '--ff-only', `origin/${branch}`], { cwd: root, timeout: 60_000 });
    return { ok: true, root, message: stdout.trim().split('\n').pop() || 'Up to date' };
  } catch (e) {
    return { ok: existsSync(join(root, '.git')), root, message: (e as Error).message.split('\n')[0] ?? 'git failed' };
  }
}

// ---------------------------------------------------------------- crew per role and stack

export interface AppStack {
  mobile: 'flutter' | 'react-native' | 'native' | null;
  backend: 'node' | 'supabase' | 'firebase' | 'laravel' | 'python' | 'existing' | null;
  web: 'nextjs' | 'react' | null;
  /**
   * Flutter state management. 'riverpod' (Shipwright's default) leaves out the team's BLoC/Redux
   * skills; 'wmt-bloc' uses the team's Redux + BLoC stack and its skills.
   */
  flutterState: 'riverpod' | 'wmt-bloc';
}

export const DEFAULT_STACK: AppStack = { mobile: 'flutter', backend: 'supabase', web: null, flutterState: 'riverpod' };

export interface Crew {
  /** Team agent whose instructions become the session's role instructions. */
  lead: LibEntry | null;
  /** Skills copied into the session folder (kept few: each one costs its description on every request). */
  skills: LibEntry[];
  /** Helper agents the session can delegate to. */
  helpers: LibEntry[];
  /** Guideline docs the session may open on demand (paths relative to the library root). */
  docs: string[];
}

interface Rule {
  lead?: string;
  skills?: string[];
  helpers?: string[];
  docs?: string[];
}

/** The team's UI skills assume BLoC streams or Redux (StreamBuilder on bloc subjects, no providers). */
const BLOC_ONLY = new Set(['bloc-state', 'redux-store', 'screen-ui-guidelines', 'reusable-ui-components']);

/** Which team files each Shipwright role gets, per stack. Names are the library's agent/skill names. */
function rulesFor(role: string, s: AppStack): Rule {
  const flutter = s.mobile === 'flutter';
  const be = s.backend;
  const beLead =
    be === 'node'
      ? 'senior-node-backend'
      : be === 'laravel'
        ? 'senior-laravel-backend'
        : be === 'python'
          ? 'senior-python-backend'
          : undefined;
  const beSkills =
    be === 'node'
      ? ['nodejs-backend-developer', 'sequelize-db-generator']
      : be === 'laravel'
        ? ['laravel-api-developer']
        : be === 'python'
          ? ['python-api-developer']
          : [];
  switch (role) {
    case 'architect':
      return {
        lead: flutter ? undefined : beLead,
        skills: flutter
          ? [
              'flutter-architecture',
              'flutter-best-practices',
              ...(s.flutterState === 'riverpod' ? ['flutter-riverpod-expert'] : []),
              ...(be === 'supabase' ? ['supabase'] : []),
            ]
          : s.mobile === 'react-native'
            ? ['react-native-best-practices', ...(be === 'supabase' ? ['supabase'] : beSkills.slice(0, 1))]
            : beSkills.slice(0, 1),
        helpers: ['sw-scout', 'sw-spec-writer'],
      };
    case 'tech-lead':
      // System design, interface freeze and consistency audits (P3/P5); reads like the architect, writes no code.
      return {
        skills: flutter ? ['flutter-architecture', ...(be === 'supabase' ? ['supabase'] : [])] : beSkills.slice(0, 1),
        helpers: ['sw-scout', 'sw-spec-writer'],
      };
    case 'design-system':
    case 'screens':
      // Designers work only in Pencil and follow Pencil's own skills (its MCP `read_skill`); no team skills.
      return { helpers: ['sw-scout'] };
    // The native platform engineer works in the same codebase: the mobile developer's skills for the stack.
    case 'native-dev':
    case 'mobile-dev':
      return flutter
        ? {
            lead: 'flutter-developer',
            skills: [
              'flutter-architecture',
              ...(s.flutterState === 'riverpod' ? ['flutter-riverpod-expert', 'flutter-best-practices'] : []),
              'screen-ui-guidelines',
              'reusable-ui-components',
              'adaptive-responsive-layout',
              ...(be === 'supabase' ? ['supabase'] : ['rest-api-integration']),
              'form-validation',
              'bloc-state',
              'app-localization',
            ],
            helpers: ['sw-scout', 'sw-gatekeeper', 'flutter-code-reviewer', 'sw-handoff'],
          }
        : s.mobile === 'react-native'
          ? {
              // Ignite CLI on Expo (see stateNote in the pipeline); Expo's own skills where installed.
              skills: [
                'react-native-best-practices',
                'building-native-ui',
                'expo-ui',
                ...(be === 'supabase' ? ['supabase'] : []),
              ],
              helpers: ['sw-scout', 'sw-gatekeeper', 'sw-handoff'],
            }
          : { helpers: ['sw-scout', 'sw-gatekeeper', 'sw-handoff'] };
    case 'backend-dev':
      return { lead: beLead, skills: beSkills, helpers: ['sw-scout', 'sw-gatekeeper', 'sw-handoff'] };
    case 'web-dev':
      // The admin panel (P5 module `admin`): a web app on the app's backend, with admin routes / RLS-aware policies.
      return {
        lead: beLead,
        skills: [
          ...(be === 'supabase' ? ['supabase', 'supabase-postgres-best-practices'] : beSkills.slice(0, 1)),
          'frontend-design',
        ],
        helpers: ['sw-scout', 'sw-gatekeeper', 'sw-handoff'],
      };
    case 'supabase':
      return { skills: ['supabase', 'supabase-postgres-best-practices'], helpers: ['sw-scout', 'sw-gatekeeper'] };
    case 'reviewer':
      return {
        lead: flutter
          ? 'flutter-code-reviewer'
          : s.web === 'nextjs'
            ? 'nextjs-code-reviewer'
            : be === 'python'
              ? 'python-code-reviewer'
              : undefined,
        helpers: ['sw-scout'],
      };
    case 'debugger':
      return { lead: flutter ? 'flutter-debugger' : beLead, helpers: ['sw-scout', 'sw-gatekeeper'] };
    case 'qa-flow':
      // Built-in QA skills (sw-*, qa-playbook) come from @shipwright/qa-kit (MobPilot's QA guides).
      return {
        lead: 'qa-engineer',
        skills: ['sw-test-case-writer', 'qa-playbook', 'qa-test-case-designer', 'qa-negative-tester'],
        helpers: ['sw-scout'],
      };
    case 'qa-tests':
      return flutter
        ? {
            lead: 'flutter-test-engineer',
            skills: ['flutter-add-widget-test', 'qa-test-case-designer'],
            helpers: ['sw-scout', 'sw-gatekeeper', 'qa-test-reviewer'],
          }
        : {
            lead: 'qa-automation-engineer',
            skills: [
              ...(s.web ? ['sw-playwright-scripts'] : []),
              ...(s.mobile === 'react-native' || s.mobile === 'native' ? ['sw-appium-scripts'] : []),
              'qa-playwright-automation',
              'qa-api-tester',
            ],
            helpers: ['sw-scout', 'sw-gatekeeper', 'qa-test-reviewer'],
          };
    case 'qa-device':
      // Drives the device through the built-in `device` MCP server; saved flows run before it wakes.
      return {
        lead: 'qa-engineer',
        skills: ['sw-device-qa', 'sw-bug-reporter', 'sw-locator-healer', 'qa-playbook'],
        helpers: ['sw-scout', 'sw-flow-author'],
      };
    case 'db-designer':
      // Schema, RLS, migrations and indexes (P3). Supabase apps get the Supabase skills when they are present.
      return {
        skills: [
          'database-schema-designer',
          ...(be === 'supabase'
            ? ['supabase', 'supabase-postgres-best-practices']
            : be === 'node'
              ? ['sequelize-db-generator']
              : beSkills.slice(0, 1)),
        ],
        helpers: ['sw-scout', 'sw-spec-writer'],
      };
    case 'security':
      // Threat model at P3, secrets/deps scans and the review after the build; RLS checks on Supabase.
      return {
        lead: 'qa-security-tester',
        skills: [
          'sw-security-tester',
          'qa-security-tester',
          'security-threat-model',
          ...(be === 'supabase' ? ['supabase-postgres-best-practices'] : []),
        ],
        helpers: ['sw-scout', 'sw-build-auditor'],
      };
    case 'devops':
      return {
        lead: 'devops-engineer',
        skills: ['wmt-devops', ...(flutter ? ['firebase-app-distribution'] : [])],
        helpers: ['sw-scout', 'sw-gatekeeper'],
      };
    case 'pm':
      return { skills: ['qa-test-planner'], helpers: ['sw-scout', 'sw-spec-writer'] };
    case 'feature-scout':
      // Competitor features and user reviews (stores, Reddit, forums) → a scored backlog the PM builds from.
      return { helpers: ['sw-scout'] };
    case 'marketing':
      return { helpers: ['sw-scout', 'sw-store-checker'] };
    case 'brand-namer':
      // App name candidates from docs/02-research (P3); store and domain checks are a script, not the agent.
      return { helpers: ['sw-scout'] };
    case 'legal':
      // Terms, privacy and policy drafts from what the code really does (SDKs, data, payments).
      return { helpers: ['sw-scout', 'sw-store-checker'] };
    case 'store':
      return { skills: ['sw-store-readiness'], helpers: ['sw-scout', 'sw-store-checker', 'sw-build-auditor'] };
    default:
      return { helpers: ['sw-scout'] };
  }
}

/** What a role's rule asks for on this stack, by name (whether or not any index has it). */
export function ruleFor(
  role: string,
  stack: AppStack = DEFAULT_STACK,
): { lead: string | null; skills: string[]; helpers: string[]; leftOut: string[] } {
  const r = rulesFor(role, stack);
  const all = r.skills ?? [];
  const leftOut = stack.flutterState === 'riverpod' ? all.filter((n) => BLOC_ONLY.has(n)) : [];
  return {
    lead: r.lead ?? null,
    skills: all.filter((n) => !leftOut.includes(n)),
    helpers: r.helpers ?? [],
    leftOut,
  };
}

export interface CrewGap {
  kind: 'agent' | 'skill';
  name: string;
  /** Roles whose rule names it. */
  roles: string[];
}

/** Skills and agents the rules of these roles name that no index has (team library, shared, personal, built-in). */
export function crewGaps(index: LibIndex, roles: string[], stack: AppStack = DEFAULT_STACK): CrewGap[] {
  const have = (kind: 'agent' | 'skill', name: string) => index.entries.some((e) => e.kind === kind && e.name === name);
  const gaps = new Map<string, CrewGap>();
  const add = (kind: 'agent' | 'skill', name: string, role: string) => {
    if (have(kind, name)) return;
    const key = `${kind}:${name}`;
    const g = gaps.get(key) ?? { kind, name, roles: [] };
    if (!g.roles.includes(role)) g.roles.push(role);
    gaps.set(key, g);
  };
  for (const role of roles) {
    const r = ruleFor(role, stack);
    if (r.lead) add('agent', r.lead, role);
    for (const n of r.skills) add('skill', n, role);
    for (const n of r.helpers) add('agent', n, role);
  }
  return [...gaps.values()].sort((a, b) => a.kind.localeCompare(b.kind) || a.name.localeCompare(b.name));
}

/** Picks the team agent, skills and helpers for one session. Unknown names are skipped. */
export function crewFor(index: LibIndex, role: string, stack: AppStack = DEFAULT_STACK): Crew {
  const r = rulesFor(role, stack);
  const find = (kind: 'agent' | 'skill', name: string, prefer?: LibTeam[]) => {
    const xs = index.entries.filter((e) => e.kind === kind && e.name === name);
    return xs.find((e) => prefer?.includes(e.team)) ?? xs[0] ?? null;
  };
  const prefer: LibTeam[] = [
    ...(stack.mobile === 'flutter' ? (['flutter'] as LibTeam[]) : []),
    ...(stack.backend === 'node'
      ? (['node'] as LibTeam[])
      : stack.backend === 'laravel'
        ? (['laravel'] as LibTeam[])
        : stack.backend === 'python'
          ? (['python'] as LibTeam[])
          : []),
    'qa',
    'shipwright',
  ];
  const skillNames = (r.skills ?? []).filter((n) => !(stack.flutterState === 'riverpod' && BLOC_ONLY.has(n)));
  return {
    lead: r.lead ? find('agent', r.lead, prefer) : null,
    skills: skillNames.map((n) => find('skill', n, prefer)).filter((e): e is LibEntry => !!e),
    helpers: (r.helpers ?? []).map((n) => find('agent', n, prefer)).filter((e): e is LibEntry => !!e),
    docs: r.docs ?? [],
  };
}

// ---------------------------------------------------------------- installing into a session folder

/** Lines from the team's token study that keep lower effort from cutting corners. */
export const QUALITY_RULES = [
  'Before saying a task is done, run the relevant checks (types, lint, the tests for what you changed) and report their result. If you could not run them, say so.',
  "Don't add features, tests, files, docs or refactors that weren't asked for.",
  'Use the sw-scout helper for searching code and reading logs or test output; it returns a summary instead of raw output.',
];

const MANAGED = '.shipwright-managed';

function readManaged(dir: string): Set<string> {
  try {
    return new Set(readFileSync(join(dir, MANAGED), 'utf8').split('\n').filter(Boolean));
  } catch {
    return new Set();
  }
}

function excludeFromGit(cwd: string, patterns: string[]): void {
  const info = join(cwd, '.git', 'info');
  if (!existsSync(info)) return;
  const file = join(info, 'exclude');
  const text = existsSync(file) ? readFileSync(file, 'utf8') : '';
  const have = new Set(text.split('\n'));
  const add = patterns.filter((p) => !have.has(p));
  if (add.length) writeFileSync(file, `${text.replace(/\n?$/, '\n')}${add.join('\n')}\n`);
}

export interface Installed {
  /** Role instructions (the team agent's body) for the system prompt. */
  instructions: string | null;
  /** Short index for the system prompt: skills and helpers available, and where the guidelines are. */
  index: string;
  skills: string[];
  helpers: string[];
}

/**
 * Copies the crew's skills to <cwd>/.claude/skills/<name> and its helper agents to <cwd>/.claude/agents/<name>.md.
 * Only files Shipwright wrote before are replaced (tracked in .shipwright-managed); the app's own skills and
 * agents are never touched. Everything Shipwright writes is added to .git/info/exclude.
 */
export function installCrew(input: { cwd: string; crew: Crew; libraryRoot: string | null }): Installed {
  const { cwd, crew } = input;
  const skillsDir = join(cwd, '.claude', 'skills');
  const agentsDir = join(cwd, '.claude', 'agents');
  const skills: string[] = [];
  const helpers: string[] = [];
  const excluded: string[] = [];

  if (crew.skills.length) {
    mkdirSync(skillsDir, { recursive: true });
    const managed = readManaged(skillsDir);
    for (const s of crew.skills) {
      if (!s.dir) continue;
      const dest = join(skillsDir, s.name);
      if (existsSync(dest) && !managed.has(s.name)) continue; // the app's own skill wins
      rmSync(dest, { recursive: true, force: true });
      cpSync(s.dir, dest, { recursive: true });
      managed.add(s.name);
      skills.push(s.name);
      excluded.push(`.claude/skills/${s.name}/`);
    }
    writeFileSync(join(skillsDir, MANAGED), [...managed].join('\n'));
    excluded.push(`.claude/skills/${MANAGED}`);
  }

  if (crew.helpers.length) {
    mkdirSync(agentsDir, { recursive: true });
    const managed = readManaged(agentsDir);
    for (const h of crew.helpers) {
      const dest = join(agentsDir, `${h.name}.md`);
      if (existsSync(dest) && !managed.has(h.name)) continue;
      const builtIn = SHIPWRIGHT_AGENTS.find((a: BuiltInAgent) => a.name === h.name);
      writeFileSync(dest, builtIn ? agentMarkdown(builtIn) : readFileSync(h.path, 'utf8'));
      managed.add(h.name);
      helpers.push(h.name);
      excluded.push(`.claude/agents/${h.name}.md`);
    }
    writeFileSync(join(agentsDir, MANAGED), [...managed].join('\n'));
    excluded.push(`.claude/agents/${MANAGED}`);
  }
  excludeFromGit(cwd, excluded);

  const instructions = crew.lead?.path ? parseFrontmatter(readFileSync(crew.lead.path, 'utf8')).body.trim() : null;
  const lines: string[] = [];
  if (crew.lead) lines.push(`Team role: ${crew.lead.name} (from the company guidelines).`);
  if (skills.length)
    lines.push(
      `Skills installed for this task (each in .claude/skills/<name>/SKILL.md): ${skills.join(', ')}. Use a skill when the task matches its description.`,
    );
  if (helpers.length) lines.push(`Helper agents: ${helpers.join(', ')}.`);
  if (input.libraryRoot)
    lines.push(
      `Company guidelines: ${input.libraryRoot}. For standards, read its README.md index first and open only the files it lists for the topic; grep for a heading and read that section with offset and limit. Read only; never edit it.`,
    );
  lines.push(...QUALITY_RULES);
  return { instructions, index: lines.join('\n'), skills, helpers };
}

/** Removes files Shipwright installed earlier that no role of the app uses any more; the app's own files stay. */
function pruneManaged(dir: string, keep: Set<string>, file: (name: string) => string): string[] {
  if (!existsSync(dir)) return [];
  const managed = readManaged(dir);
  const removed: string[] = [];
  for (const name of managed) {
    if (keep.has(name)) continue;
    rmSync(join(dir, file(name)), { recursive: true, force: true });
    managed.delete(name);
    removed.push(name);
  }
  if (removed.length) writeFileSync(join(dir, MANAGED), [...managed].join('\n'));
  return removed;
}

// ---------------------------------------------------------------- the whole crew for one app

/** Routing roles grouped the way the Intake screen shows "Agents this app will wake". */
const DISCOVERY_ROLES = ['analyst-a', 'analyst-b', 'reconcile', 'feature-scout'];
const ALWAYS_ROLES = [
  'pm',
  'architect',
  'tech-lead',
  'design-system',
  'screens',
  'qa-flow',
  'qa-tests',
  'qa-device',
  'reviewer',
  'debugger',
  'security',
  'native-dev',
  'devops',
  'marketing',
  'release',
  'legal',
  'store',
  'triage',
];

/** Backends with a database Shipwright designs at P3 (schema, access rules, migrations, indexes). */
export const DB_BACKENDS = ['supabase', 'node', 'laravel', 'python'];

/** The roles an app wakes for its stack. Scout roles belong to the Ideas radar, not to an app. */
export function rolesForStack(
  stack: AppStack,
  opts: { discovery?: boolean; admin?: boolean } = {},
): { woken: string[]; notWoken: string[] } {
  const woken = [...(opts.discovery === false ? [] : DISCOVERY_ROLES), ...ALWAYS_ROLES];
  if (stack.mobile) woken.push('mobile-dev');
  if (stack.backend === 'supabase') woken.push('supabase');
  else if (stack.backend && stack.backend !== 'existing') woken.push('backend-dev');
  if (DB_BACKENDS.includes(stack.backend as string)) woken.push('db-designer');
  // A web stack, or an admin panel (decided at intake / P3), wakes the web developer for the admin module.
  if (stack.web || opts.admin) woken.push('web-dev');
  // The brand namer names the app from the research verdict, so it wakes only with discovery.
  if (opts.discovery !== false) woken.push('brand-namer');
  const all = [
    'scout-sort',
    'scout-shortlist',
    ...DISCOVERY_ROLES,
    ...ALWAYS_ROLES,
    'mobile-dev',
    'backend-dev',
    'web-dev',
    'supabase',
    'db-designer',
    'brand-namer',
  ];
  return { woken, notWoken: all.filter((r) => !woken.includes(r)) };
}

export interface AppCrewRole {
  role: string;
  lead: string | null;
  skills: string[];
  helpers: string[];
}

/**
 * Installs every woken role's crew into the app folder at once (skills in .claude/skills, helper agents in
 * .claude/agents), and writes .shipwright/crew.md: who does what, with which team agent, skills and model.
 * Safe to run again: only Shipwright-managed files are replaced.
 */
export function installAppCrew(input: {
  cwd: string;
  index: LibIndex;
  stack: AppStack;
  roles: string[];
  describe?: (role: string) => { label: string; model: string; effort: string } | null;
  /** Adds what the rules don't name (approved shared items, extras); see ./learned withShared. */
  adjust?: (role: string, crew: Crew) => Crew;
}): { roles: AppCrewRole[]; skills: string[]; helpers: string[] } {
  const crewOf = (role: string) => {
    const c = crewFor(input.index, role, input.stack);
    return input.adjust ? input.adjust(role, c) : c;
  };
  const out: AppCrewRole[] = [];
  const skills = new Set<string>();
  const helpers = new Set<string>();
  const want = { skills: new Set<string>(), helpers: new Set<string>() };
  for (const role of input.roles) {
    const c = crewOf(role);
    for (const x of c.skills) want.skills.add(x.name);
    for (const x of c.helpers) want.helpers.add(x.name);
  }
  pruneManaged(join(input.cwd, '.claude', 'skills'), want.skills, (n) => n);
  pruneManaged(join(input.cwd, '.claude', 'agents'), want.helpers, (n) => `${n}.md`);
  for (const role of input.roles) {
    const crew = crewOf(role);
    installCrew({ cwd: input.cwd, crew, libraryRoot: input.index.root });
    for (const s of crew.skills) skills.add(s.name);
    for (const h of crew.helpers) helpers.add(h.name);
    out.push({
      role,
      lead: crew.lead?.name ?? null,
      skills: crew.skills.map((s) => s.name),
      helpers: crew.helpers.map((h) => h.name),
    });
  }
  const rows = out.map((r) => {
    const d = input.describe?.(r.role);
    return `| ${d?.label ?? r.role} (\`${r.role}\`) | ${d ? `${d.model} · ${d.effort}` : '—'} | ${r.lead ?? 'Shipwright role prompt'} | ${r.skills.join(', ') || '—'} | ${r.helpers.join(', ') || '—'} |`;
  });
  const s = input.stack;
  const doc = [
    '# Crew for this app',
    '',
    `Stack: mobile ${s.mobile ?? 'none'} · backend ${s.backend ?? 'none'} · web ${s.web ?? 'none'}${s.mobile === 'flutter' ? ` · Flutter state ${s.flutterState}` : ''}.`,
    `Team library: ${input.index.root ?? 'not synced'}${input.index.commit ? ` @ ${input.index.commit.slice(0, 8)}` : ''}.`,
    '',
    '| Role | Model | Team agent | Skills | Helpers |',
    '|---|---|---|---|---|',
    ...rows,
    '',
    'Skills live in `.claude/skills/<name>/SKILL.md`, helper agents in `.claude/agents/<name>.md`. Shipwright refreshes them when the library or the stack changes; your own files with the same name always win.',
    '',
  ].join('\n');
  mkdirSync(join(input.cwd, '.shipwright'), { recursive: true });
  writeFileSync(join(input.cwd, '.shipwright', 'crew.md'), doc);
  return { roles: out, skills: [...skills], helpers: [...helpers] };
}

export * from './catalog';
export * from './learned';
export * from './share';
