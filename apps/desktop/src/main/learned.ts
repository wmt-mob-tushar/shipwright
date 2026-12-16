/**
 * Learned skills and agents: what sessions create at run time in an app's .claude/ folder becomes reusable.
 *
 * Harvest (after a session ends, and at start for every app): each `.claude/skills/<name>/SKILL.md` and
 * `.claude/agents/<name>.md` that Shipwright did not install (not in .shipwright-managed, no .source.json) and that
 * the shared folder does not have yet (same name and content hash) is COPIED to <SHIPWRIGHT_HOME>/shared as a draft,
 * with a .source.json saying where it was learned (app, session, role) and what it is for (roles, stack tags). The
 * app's own file is never moved or changed. Items that fail front-matter checks, look like they hold a secret, or
 * ship an install-time script are skipped; other scripts are listed in .source.json, never run.
 *
 * Reuse: approved shared items are added to matching crews (packages/library withShared), shared agents with
 * `replaces: <role>` lead that role, and hand-added extras (setting `crew.extras`) apply on top.
 */
import { cpSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { basename, join, relative } from 'node:path';
import {
  type AppStack,
  applyExtras,
  type CatalogItem,
  type Crew,
  type CrewExtra,
  hashItem,
  listShared,
  parseFrontmatter,
  readMeta,
  SHARE_META,
  type SharedItem,
  type ShareMeta,
  type ShareStatus,
  safeName,
  setFrontmatter,
  shareMetaPath,
  stackTags,
  withShared,
  writeMeta,
} from '@shipwright/library';
import { detectFormat } from '@shipwright/secrets';
import { validateSkill } from './marketplace';

const MANAGED = '.shipwright-managed';
const SLUG = /^[a-z0-9][a-z0-9._-]{0,63}$/i;

// ---------------------------------------------------------------- checks

/** Token formats that are secrets on their own; prose that merely mentions a key format is fine. */
const SECRET_PATTERNS: [string, RegExp][] = [
  ['Anthropic API key', /sk-ant-[A-Za-z0-9_-]{20,}/],
  ['OpenAI API key', /\bsk-(?:proj-)?[A-Za-z0-9_-]{32,}/],
  ['AWS access key', /\bAKIA[0-9A-Z]{16}\b/],
  ['GitHub token', /\bgh[pousr]_[A-Za-z0-9]{36,}\b/],
  ['GitLab token', /\bglpat-[A-Za-z0-9_-]{20,}\b/],
  ['Slack token', /\bxox[abprs]-[A-Za-z0-9-]{10,}\b/],
  ['Google API key', /\bAIza[0-9A-Za-z_-]{35}\b/],
  ['Stripe key', /\b[sr]k_live_[A-Za-z0-9]{20,}\b/],
  ['Private key', /-----BEGIN (?:[A-Z]+ )?PRIVATE KEY-----/],
];
const ASSIGNED =
  /\b(?:password|passwd|secret|api[_-]?key|access[_-]?token|auth[_-]?token)\s*[:=]\s*["']([^"'\s]{12,})["']/gi;
const PLACEHOLDER = /your|example|xxx|placeholder|changeme|<|\$\{|process\.env|env\(/i;

/** The kind of secret a text seems to hold, or null. Uses the keychain's format detector for bare tokens too. */
export function secretIn(text: string): string | null {
  for (const [label, re] of SECRET_PATTERNS) if (re.test(text)) return label;
  for (const m of text.matchAll(ASSIGNED)) if (!PLACEHOLDER.test(m[1]!)) return 'Hard-coded credential';
  for (const tok of text.split(/[\s"'`=:,()<>[\]{}]+/)) {
    if (tok.length < 24) continue;
    const f = detectFormat(tok);
    if (f && /key|JWT|PEM/.test(f) && !/public|URL/.test(f)) return f;
  }
  return null;
}

const INSTALL_SCRIPT = /^(install|setup|preinstall|postinstall|bootstrap)\.(sh|bash|zsh|ps1|bat|cmd|py|js|mjs|cjs)$/i;

function filesIn(dir: string, depth = 0, out: string[] = []): string[] {
  if (depth > 6 || !existsSync(dir)) return out;
  for (const n of readdirSync(dir)) {
    if (n === '.git' || n === 'node_modules') continue;
    const p = join(dir, n);
    const st = lstatSync(p);
    if (st.isSymbolicLink()) continue;
    if (st.isDirectory()) filesIn(p, depth + 1, out);
    else out.push(p);
  }
  return out;
}

/** Why an item must not be shared (a secret, an install-time script), or null. Reads text files up to 512 KB. */
export function refuseReason(kind: 'agent' | 'skill', path: string): string | null {
  const files = kind === 'agent' ? [path] : filesIn(path);
  for (const f of files) {
    const rel = kind === 'agent' ? basename(f) : relative(path, f);
    if (kind === 'skill' && INSTALL_SCRIPT.test(basename(f))) return `install script ${rel}`;
    let text: string;
    try {
      if (lstatSync(f).size > 512 * 1024) continue;
      text = readFileSync(f, 'utf8');
    } catch {
      continue;
    }
    if (basename(f) === 'package.json') {
      try {
        const s = (JSON.parse(text) as { scripts?: Record<string, unknown> }).scripts ?? {};
        const hook = ['preinstall', 'install', 'postinstall', 'prepare'].find((k) => k in s);
        if (hook) return `${rel} runs a ${hook} script`;
      } catch {
        /* not JSON: scanned as text below */
      }
    }
    const secret = secretIn(text);
    if (secret) return `secret-looking content in ${rel} (${secret})`;
  }
  return null;
}

/** Front matter checks, as the skills.sh install does (skills: ./marketplace validateSkill). */
function checkAgent(path: string): { ok: boolean; name: string; errors: string[] } {
  const text = readFileSync(path, 'utf8');
  const errors: string[] = [];
  if (!/^---\r?\n[\s\S]*?\r?\n---/.test(text)) errors.push('no front matter');
  const { data } = parseFrontmatter(text);
  const name = data.name || basename(path, '.md');
  if (!SLUG.test(name) || name.includes('..')) errors.push(`name "${name}" is not a safe slug`);
  if (!data.description) errors.push('front matter has no description');
  else if (data.description.length > 1024) errors.push('description is longer than 1024 characters');
  return { ok: errors.length === 0, name, errors };
}

// ---------------------------------------------------------------- harvest

export interface HarvestInput {
  sharedRoot: string;
  app: { id: string; name: string; path: string };
  /** Folders to scan (the app folder, plus a session's worktree). Defaults to the app folder. */
  dirs?: string[];
  stack: AppStack;
  /** The session that just ended (session-end harvest). */
  session?: { id: string; role: string } | null;
  /** For a start-up scan: the session whose tool lines touched this item, if one did. */
  author?: (kind: 'agent' | 'skill', name: string) => { id: string; role: string } | null;
  /** True for names the team library or Shipwright already has (never copied). */
  known: (kind: 'agent' | 'skill', name: string) => boolean;
  /** Roles whose crew rule names this item on the app's stack. */
  ruleRoles: (kind: 'agent' | 'skill', name: string) => string[];
  now?: () => string;
}

export interface Harvested {
  kind: 'agent' | 'skill';
  name: string;
  scripts: string[];
}

export interface HarvestResult {
  added: Harvested[];
  updated: Harvested[];
  skipped: { kind: 'agent' | 'skill'; name: string; reason: string }[];
}

const managedIn = (dir: string) => {
  try {
    return new Set(readFileSync(join(dir, MANAGED), 'utf8').split('\n').filter(Boolean));
  } catch {
    return new Set<string>();
  }
};

/** The skills and agents in one .claude folder that the app (or a session in it) made. */
function unmanaged(root: string): { kind: 'agent' | 'skill'; name: string; path: string }[] {
  const out: { kind: 'agent' | 'skill'; name: string; path: string }[] = [];
  const skills = join(root, '.claude', 'skills');
  if (existsSync(skills)) {
    const m = managedIn(skills);
    for (const n of readdirSync(skills).sort()) {
      const d = join(skills, n);
      if (m.has(n) || n.startsWith('.')) continue;
      try {
        if (!lstatSync(d).isDirectory() || !existsSync(join(d, 'SKILL.md'))) continue;
      } catch {
        continue;
      }
      if (existsSync(join(d, SHARE_META))) continue; // installed into this app from the Marketplace
      out.push({ kind: 'skill', name: n, path: d });
    }
  }
  const agents = join(root, '.claude', 'agents');
  if (existsSync(agents)) {
    const m = managedIn(agents);
    for (const f of readdirSync(agents).sort()) {
      if (!f.endsWith('.md') || m.has(f.slice(0, -3))) continue;
      try {
        if (!lstatSync(join(agents, f)).isFile()) continue;
      } catch {
        continue;
      }
      out.push({ kind: 'agent', name: f.slice(0, -3), path: join(agents, f) });
    }
  }
  return out;
}

const copyFilter = (p: string) => {
  const b = basename(p);
  if (b === '.git' || b === 'node_modules' || b === SHARE_META || b === MANAGED) return false;
  try {
    return !lstatSync(p).isSymbolicLink();
  } catch {
    return false;
  }
};

/**
 * The app's stack tags the item itself mentions (a Riverpod forms skill gets `riverpod`, not the app's backend), so
 * it is reused wherever that part of the stack matches. None mentioned: any stack.
 */
function stackFor(kind: 'agent' | 'skill', path: string, stack: AppStack): string[] {
  let text = '';
  try {
    text = readFileSync(kind === 'skill' ? join(path, 'SKILL.md') : path, 'utf8').toLowerCase();
  } catch {
    return [];
  }
  return stackTags(stack).filter((t) => new RegExp(`\\b${t.replace(/[^a-z0-9]/g, '.')}\\b`).test(text));
}

/** Copies what sessions created in an app into the shared folder as drafts. Never changes the app's files. */
export function harvestApp(input: HarvestInput): HarvestResult {
  const res: HarvestResult = { added: [], updated: [], skipped: [] };
  const now = input.now ?? (() => new Date().toISOString());
  const shared = listShared(input.sharedRoot);
  // Shared items by content hash (as learned, and as they are now): the same content is never copied twice.
  const byHash = new Map<string, string>();
  for (const s of shared)
    for (const h of [s.meta?.hash, hashItem(s.kind, s.dir ?? s.path)]) if (h) byHash.set(`${s.kind}:${h}`, s.name);
  const seen = new Set<string>();
  for (const root of [...new Set(input.dirs?.length ? input.dirs : [input.app.path])]) {
    for (const found of unmanaged(root)) {
      const skip = (reason: string) => res.skipped.push({ kind: found.kind, name: found.name, reason });
      // Validate the front matter first; the shared name is the front-matter name.
      let name = found.name;
      let scripts: string[] = [];
      if (found.kind === 'skill') {
        const c = validateSkill(found.path);
        if (!c.ok) {
          skip(`invalid: ${c.errors.join('; ')}`);
          continue;
        }
        name = c.name;
        scripts = c.scripts;
      } else {
        const c = checkAgent(found.path);
        if (!c.ok) {
          skip(`invalid: ${c.errors.join('; ')}`);
          continue;
        }
        name = c.name;
      }
      const key = `${found.kind}:${name}`;
      if (seen.has(key)) continue;
      seen.add(key);
      if (!safeName(name)) {
        skip('unsafe name');
        continue;
      }
      if (input.known(found.kind, name)) {
        skip('the team library or Shipwright already has this name');
        continue;
      }
      const hash = hashItem(found.kind, found.path);
      const same = hash ? byHash.get(`${found.kind}:${hash}`) : undefined;
      if (same) {
        skip(same === name ? 'already shared' : `same content as shared ${same}`);
        continue;
      }
      const why = refuseReason(found.kind, found.path);
      if (why) {
        skip(why);
        continue;
      }
      const existing = shared.find((s) => s.kind === found.kind && s.name === name);
      // A changed copy of an item learned from this app replaces the shared draft; anything else keeps its name.
      if (
        existing &&
        !(existing.origin === 'learned' && existing.meta?.app === input.app.id && existing.status === 'draft')
      ) {
        skip(`a shared ${found.kind} named ${name} already exists`);
        continue;
      }
      const who = input.session ?? input.author?.(found.kind, name) ?? null;
      const roles = [...new Set([...(who?.role ? [who.role] : []), ...input.ruleRoles(found.kind, name)])];
      const meta: ShareMeta = {
        from: 'learned',
        origin: 'learned',
        status: 'draft',
        app: input.app.id,
        appName: input.app.name,
        sessionId: who?.id ?? null,
        role: who?.role ?? null,
        roles,
        stack: stackFor(found.kind, found.path, input.stack),
        createdAt: existing?.meta?.createdAt ?? now(),
        ...(existing ? { updatedAt: now() } : {}),
        hash,
        scripts,
      };
      if (found.kind === 'skill') {
        const dest = join(input.sharedRoot, 'skills', name);
        rmSync(dest, { recursive: true, force: true });
        mkdirSync(join(input.sharedRoot, 'skills'), { recursive: true });
        cpSync(found.path, dest, { recursive: true, filter: copyFilter });
        writeMeta(join(dest, SHARE_META), meta);
      } else {
        const dir = join(input.sharedRoot, 'agents');
        mkdirSync(dir, { recursive: true });
        writeFileSync(join(dir, `${name}.md`), readFileSync(found.path));
        writeMeta(shareMetaPath('agent', input.sharedRoot, name), meta);
      }
      if (hash) byHash.set(`${found.kind}:${hash}`, name);
      (existing ? res.updated : res.added).push({ kind: found.kind, name, scripts });
    }
  }
  return res;
}

// ---------------------------------------------------------------- status

/** Sets a shared item's review status (and keeps a `status:` front-matter line in step when there is one). */
export function setShareStatus(
  sharedRoot: string,
  kind: 'agent' | 'skill',
  name: string,
  status: ShareStatus,
  now = new Date().toISOString(),
): SharedItem | null {
  const it = listShared(sharedRoot).find((s) => s.kind === kind && s.name === name);
  if (!it) return null;
  const file = shareMetaPath(kind, sharedRoot, name);
  const meta: ShareMeta = {
    ...(it.meta ?? { origin: it.origin }),
    origin: it.origin,
    status,
    ...(status === 'approved' ? { approvedAt: now } : {}),
    ...(status === 'retired' ? { retiredAt: now } : {}),
  };
  writeMeta(file, meta);
  const text = readFileSync(it.path, 'utf8');
  if (parseFrontmatter(text).data.status !== undefined)
    writeFileSync(
      it.path,
      setFrontmatter(text, 'status', status === 'approved' ? 'published' : status === 'retired' ? 'retired' : 'draft'),
    );
  return { ...it, status, meta };
}

/** Adds roles or stack tags to an item's metadata (generated items learn which roles wanted them). */
export function tagShared(sharedRoot: string, kind: 'agent' | 'skill', name: string, patch: Partial<ShareMeta>): void {
  if (!safeName(name)) return;
  const file = shareMetaPath(kind, sharedRoot, name);
  if (!existsSync(join(file, '..'))) return;
  const cur = readMeta(file) ?? {};
  writeMeta(file, {
    ...cur,
    ...patch,
    roles: [...new Set([...(cur.roles ?? []), ...(patch.roles ?? [])])],
    stack: patch.stack ?? cur.stack ?? [],
  });
}

// ---------------------------------------------------------------- usage (shared/learned.json)

interface UsageFile {
  /** "<kind>:<name>" → session ids (newest last, capped). */
  sessions: Record<string, string[]>;
}

const usageFile = (sharedRoot: string) => join(sharedRoot, 'learned.json');

export function readUsage(sharedRoot: string): UsageFile {
  try {
    const v = JSON.parse(readFileSync(usageFile(sharedRoot), 'utf8')) as UsageFile;
    return { sessions: v?.sessions && typeof v.sessions === 'object' ? v.sessions : {} };
  } catch {
    return { sessions: {} };
  }
}

/** True when a session tool line (`<tool> <detail>`) loaded or read this item. */
export function toolLineUses(line: string, kind: 'agent' | 'skill', name: string): boolean {
  if (kind === 'skill')
    return line.includes(`skills/${name}/`) || (/^Skill\b/.test(line) && line.includes(`"${name}"`));
  return line.includes(`agents/${name}.md`) || (/^(Task|Agent)\b/.test(line) && line.includes(`"${name}"`));
}

/** Records which shared items one session used, from its tool lines. Returns the keys it added. */
export function recordUsage(
  sharedRoot: string,
  sessionId: string,
  lines: string[],
  items: Pick<SharedItem, 'kind' | 'name'>[],
): string[] {
  if (!lines.length || !items.length) return [];
  const u = readUsage(sharedRoot);
  const added: string[] = [];
  for (const it of items) {
    if (!lines.some((l) => toolLineUses(l, it.kind, it.name))) continue;
    const key = `${it.kind}:${it.name}`;
    const xs = u.sessions[key] ?? [];
    if (xs.includes(sessionId)) continue;
    u.sessions[key] = [...xs, sessionId].slice(-500);
    added.push(key);
  }
  if (added.length) {
    mkdirSync(sharedRoot, { recursive: true });
    writeFileSync(usageFile(sharedRoot), `${JSON.stringify(u, null, 2)}\n`);
  }
  return added;
}

// ---------------------------------------------------------------- crews

/**
 * A role's crew with what the rules don't name: approved shared items that fit the role and stack (at most two
 * skills, and an agent that replaces the role as lead), then the extras added by hand. `reused` lists the shared
 * items that were added, for "Reused from earlier apps".
 */
export function adjustCrew(
  crew: Crew,
  input: {
    sharedRoot: string;
    role: string;
    appId: string | null;
    stack: AppStack;
    extras?: CrewExtra[];
    items?: () => CatalogItem[];
    shared?: SharedItem[];
  },
): { crew: Crew; reused: SharedItem[] } {
  const shared = input.shared ?? listShared(input.sharedRoot);
  const usage = readUsage(input.sharedRoot).sessions;
  const r = withShared(crew, {
    shared,
    role: input.role,
    stack: input.stack,
    usage: (it) => usage[`${it.kind}:${it.name}`]?.length ?? 0,
  });
  const extras = input.extras ?? [];
  if (!extras.length || !input.items) return r;
  // A held-back shared item is not given to a crew even when added by hand.
  const held = new Set(shared.filter((s) => s.status !== 'approved').map((s) => `${s.kind}:${s.name}`));
  const items = input.items().filter((i) => i.source !== 'shared' || !held.has(`${i.kind}:${i.name}`));
  return {
    crew: applyExtras(r.crew, { extras, items, appId: input.appId, role: input.role }),
    reused: r.reused,
  };
}
