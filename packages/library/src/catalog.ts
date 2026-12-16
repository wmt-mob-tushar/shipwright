/**
 * The marketplace catalogue: every agent and skill Shipwright can give a crew, wherever it lives.
 *
 * - `built-in`: Shipwright's own sw-* helpers.
 * - `team`: the company library (read-only clone).
 * - `shared`: what people made in Shipwright, under <SHIPWRIGHT_HOME>/shared/{agents,skills} (drafts and published).
 * - `claude`: a person's own ~/.claude/skills, read only: listed and searchable, never written.
 *
 * Installing an item copies it into an app's .claude/ folder and tracks it in .shipwright-managed, so only files
 * Shipwright wrote are ever replaced or removed. Extras (items added to a crew by hand) are applied on top of the
 * role's rule-based crew at session start.
 */
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { agentMarkdown, SHIPWRIGHT_AGENTS } from './agents';
import { type Crew, type LibEntry, type LibIndex, parseFrontmatter } from './index';

export type ItemSource = 'built-in' | 'team' | 'shared' | 'claude';

export interface CatalogItem {
  kind: 'agent' | 'skill';
  name: string;
  description: string;
  /** Library team folder, or the Shipwright team (product, mobile…) a shared item was made for. */
  team: string;
  source: ItemSource;
  /** Agent .md or SKILL.md. Empty for built-in agents. */
  path: string;
  dir: string | null;
  model: string | null;
  tools: string | null;
  version: string | null;
  status: 'published' | 'draft';
  /** Role a shared agent replaces as lead, from its front matter. */
  role: string | null;
  lines: number;
}

const fromLib = (e: LibEntry): CatalogItem => ({
  kind: e.kind,
  name: e.name,
  description: e.description,
  team: e.team,
  source: e.builtIn ? 'built-in' : 'team',
  path: e.path,
  dir: e.dir,
  model: e.model,
  tools: e.tools,
  version: null,
  status: 'published',
  role: null,
  lines: e.lines,
});

const read = (p: string) => {
  try {
    return readFileSync(p, 'utf8');
  } catch {
    return null;
  }
};

function item(kind: 'agent' | 'skill', path: string, dir: string | null, source: ItemSource): CatalogItem | null {
  const text = read(path);
  if (text === null) return null;
  const { data } = parseFrontmatter(text);
  return {
    kind,
    name: data.name || (dir ? basename(dir) : basename(path, '.md')),
    description: data.description ?? '',
    team: data.team || (source === 'claude' ? 'personal' : 'rivet'),
    source,
    path,
    dir,
    model: data.model ?? null,
    tools: data.tools ?? data.allowedTools ?? null,
    version: data.version ?? null,
    status: data.status === 'draft' ? 'draft' : 'published',
    role: data.replaces || data.role || null,
    lines: text.split('\n').length,
  };
}

function skillsUnder(dir: string | null | undefined, source: ItemSource): CatalogItem[] {
  if (!dir || !existsSync(dir)) return [];
  const out: CatalogItem[] = [];
  for (const name of readdirSync(dir).sort()) {
    const d = join(dir, name);
    const it = existsSync(join(d, 'SKILL.md')) ? item('skill', join(d, 'SKILL.md'), d, source) : null;
    if (it) out.push(it);
  }
  return out;
}

function agentsUnder(dir: string, source: ItemSource): CatalogItem[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((f) => f.endsWith('.md'))
    .sort()
    .map((f) => item('agent', join(dir, f), null, source))
    .filter((x): x is CatalogItem => !!x);
}

/** Every agent and skill: built-in, team library, shared (made in Shipwright) and a person's own skills. */
export function catalog(input: { index: LibIndex; sharedRoot: string; claudeSkillsDir?: string | null }): CatalogItem[] {
  return [
    ...input.index.entries.map(fromLib),
    ...agentsUnder(join(input.sharedRoot, 'agents'), 'shared'),
    ...skillsUnder(join(input.sharedRoot, 'skills'), 'shared'),
    ...skillsUnder(input.claudeSkillsDir, 'claude'),
  ];
}

const words = (s: string) =>
  s
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((w) => w.length > 2);

/**
 * Existing items that match a description, best first. A word in the name counts 3, in the description 1.
 * Look here before generating anything: reuse beats writing a near-copy.
 */
export function searchCatalog(
  items: CatalogItem[],
  query: string,
  opts: { kind?: 'agent' | 'skill'; limit?: number } = {},
): (CatalogItem & { score: number })[] {
  const q = new Set(words(query));
  if (!q.size) return [];
  return items
    .filter((i) => !opts.kind || i.kind === opts.kind)
    .map((i) => {
      const n = words(i.name);
      const d = new Set(words(i.description));
      const score = [...q].reduce((a, w) => a + (n.includes(w) ? 3 : 0) + (d.has(w) ? 1 : 0), 0);
      return { ...i, score };
    })
    .filter((i) => i.score > 0)
    .sort((a, b) => b.score - a.score || a.name.localeCompare(b.name))
    .slice(0, opts.limit ?? 8);
}

// ---------------------------------------------------------------- installing one item into an app folder

const MANAGED = '.shipwright-managed';
const managed = (dir: string) => new Set((read(join(dir, MANAGED)) ?? '').split('\n').filter(Boolean));

const SAFE = /^[a-z0-9][a-z0-9._-]{0,80}$/i;
export const safeName = (name: string) => SAFE.test(name) && !name.includes('..');

/**
 * Copies one agent or skill into <cwd>/.claude. Refuses to replace a file the app owns (not Shipwright-managed).
 */
export function installItem(cwd: string, it: CatalogItem): { ok: boolean; message: string } {
  if (!safeName(it.name)) return { ok: false, message: `Bad name ${it.name}` };
  const dir = join(cwd, '.claude', it.kind === 'skill' ? 'skills' : 'agents');
  mkdirSync(dir, { recursive: true });
  const m = managed(dir);
  const dest = it.kind === 'skill' ? join(dir, it.name) : join(dir, `${it.name}.md`);
  if (existsSync(dest) && !m.has(it.name))
    return { ok: false, message: `${it.name} already exists in the app and is the app's own: left as it is` };
  if (it.kind === 'skill') {
    if (!it.dir) return { ok: false, message: 'Skill has no folder' };
    rmSync(dest, { recursive: true, force: true });
    cpSync(it.dir, dest, { recursive: true });
  } else {
    const builtIn = SHIPWRIGHT_AGENTS.find((a) => a.name === it.name);
    const text = builtIn ? agentMarkdown(builtIn) : read(it.path);
    if (text === null) return { ok: false, message: `Can't read ${it.path}` };
    writeFileSync(dest, text);
  }
  m.add(it.name);
  writeFileSync(join(dir, MANAGED), [...m].join('\n'));
  return { ok: true, message: `Installed ${it.name}` };
}

/** Removes an item Shipwright installed. The app's own files are never removed. */
export function removeItem(cwd: string, kind: 'agent' | 'skill', name: string): { ok: boolean; message: string } {
  if (!safeName(name)) return { ok: false, message: `Bad name ${name}` };
  const dir = join(cwd, '.claude', kind === 'skill' ? 'skills' : 'agents');
  const m = managed(dir);
  if (!m.has(name)) return { ok: false, message: `${name} was not installed by Shipwright` };
  rmSync(kind === 'skill' ? join(dir, name) : join(dir, `${name}.md`), { recursive: true, force: true });
  m.delete(name);
  writeFileSync(join(dir, MANAGED), [...m].join('\n'));
  return { ok: true, message: `Removed ${name}` };
}

/** Names of the skills and agents present in <cwd>/.claude, with whether Shipwright manages them. */
export function installedIn(cwd: string): { kind: 'agent' | 'skill'; name: string; managed: boolean }[] {
  const out: { kind: 'agent' | 'skill'; name: string; managed: boolean }[] = [];
  for (const kind of ['skill', 'agent'] as const) {
    const dir = join(cwd, '.claude', kind === 'skill' ? 'skills' : 'agents');
    if (!existsSync(dir)) continue;
    const m = managed(dir);
    for (const f of readdirSync(dir)) {
      if (f === MANAGED) continue;
      const p = join(dir, f);
      if (kind === 'skill' && !(statSync(p).isDirectory() && existsSync(join(p, 'SKILL.md')))) continue;
      if (kind === 'agent' && !f.endsWith('.md')) continue;
      const name = kind === 'agent' ? f.slice(0, -3) : f;
      out.push({ kind, name, managed: m.has(name) });
    }
  }
  return out;
}

// ---------------------------------------------------------------- extras: items added to a crew by hand

export interface CrewExtra {
  kind: 'agent' | 'skill';
  name: string;
  source: ItemSource;
  /** null: every app. */
  appId: string | null;
  /** An agent with a role leads that role's sessions instead of the rule's team agent. */
  role: string | null;
}

const toEntry = (i: CatalogItem): LibEntry => ({
  kind: i.kind,
  name: i.name,
  description: i.description,
  team: (i.source === 'team' ? i.team : 'shipwright') as LibEntry['team'],
  model: i.model,
  tools: i.tools,
  path: i.path,
  dir: i.dir,
  lines: i.lines,
  builtIn: i.source === 'built-in',
});

/**
 * The crew with the extras that apply to this app and role: extra skills are added, an extra agent with this role
 * becomes the lead, other extra agents become helpers. Extras whose item no longer exists are skipped.
 */
export function applyExtras(
  crew: Crew,
  input: { extras: CrewExtra[]; items: CatalogItem[]; appId: string | null; role: string },
): Crew {
  const out: Crew = { ...crew, skills: [...crew.skills], helpers: [...crew.helpers] };
  for (const x of input.extras) {
    if (x.appId && x.appId !== input.appId) continue;
    const it = input.items.find((i) => i.kind === x.kind && i.name === x.name && i.source === x.source);
    if (!it) continue;
    const e = toEntry(it);
    if (x.kind === 'skill') {
      if (!out.skills.some((s) => s.name === e.name)) out.skills.push(e);
    } else if (x.role) {
      if (x.role === input.role) out.lead = e;
    } else if (!out.helpers.some((h) => h.name === e.name)) out.helpers.push(e);
  }
  return out;
}

// ---------------------------------------------------------------- drafts made in Shipwright

/** Where a shared agent or skill lives. */
export function sharedPath(sharedRoot: string, kind: 'agent' | 'skill', name: string): string {
  if (!safeName(name)) throw new Error(`Bad name ${name}`);
  return kind === 'skill' ? join(sharedRoot, 'skills', name, 'SKILL.md') : join(sharedRoot, 'agents', `${name}.md`);
}

/** Writes a draft (front matter + body) unless one already exists. Returns its path. */
export function writeDraft(
  sharedRoot: string,
  input: {
    kind: 'agent' | 'skill';
    name: string;
    description: string;
    team: string;
    role?: string | null;
    skills?: string[];
    model?: string | null;
  },
): string {
  const p = sharedPath(sharedRoot, input.kind, input.name);
  if (existsSync(p)) return p;
  mkdirSync(join(p, '..'), { recursive: true });
  const oneLine = input.description.replace(/\s+/g, ' ').trim();
  const fm = [
    '---',
    `name: ${input.name}`,
    `description: ${JSON.stringify(oneLine)}`,
    `team: ${input.team}`,
    ...(input.role ? [`replaces: ${input.role}`] : []),
    ...(input.model ? [`model: ${input.model}`] : []),
    ...(input.skills?.length ? [`skills: ${input.skills.join(', ')}`] : []),
    'version: 0.1.0',
    'status: draft',
    '---',
    '',
  ];
  writeFileSync(p, `${fm.join('\n')}\n`);
  return p;
}

/** Sets one front-matter key (adds it when missing). */
export function setFrontmatter(text: string, key: string, value: string): string {
  const m = text.match(/^---\r?\n([\s\S]*?)\r?\n---/);
  if (!m) return `---\n${key}: ${value}\n---\n${text}`;
  const lines = m[1]!.split(/\r?\n/);
  const i = lines.findIndex((l) => l.startsWith(`${key}:`));
  if (i >= 0) lines[i] = `${key}: ${value}`;
  else lines.push(`${key}: ${value}`);
  return `---\n${lines.join('\n')}\n---${text.slice(m[0].length)}`;
}

/** The files of a skill folder (relative paths, sorted, folders first), for the editor's tree. */
export function skillFiles(dir: string): { path: string; dir: boolean }[] {
  const out: { path: string; dir: boolean }[] = [];
  const walk = (d: string, rel: string, depth: number) => {
    if (depth > 4 || !existsSync(d)) return;
    const names = readdirSync(d)
      .filter((n) => !n.startsWith('.'))
      .sort();
    const dirs = names.filter((n) => statSync(join(d, n)).isDirectory());
    const files = names.filter((n) => !dirs.includes(n));
    for (const f of files) out.push({ path: rel ? `${rel}/${f}` : f, dir: false });
    for (const sub of dirs) {
      const r = rel ? `${rel}/${sub}` : sub;
      out.push({ path: r, dir: true });
      walk(join(d, sub), r, depth + 1);
    }
  };
  walk(dir, '', 0);
  // SKILL.md first.
  return out.sort((a, b) => (a.path === 'SKILL.md' ? -1 : b.path === 'SKILL.md' ? 1 : 0));
}
