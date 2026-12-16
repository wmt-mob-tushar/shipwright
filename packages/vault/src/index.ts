/**
 * The project vault: every markdown contract, module, test, bug, handoff note and code file in an app folder,
 * linked like an Obsidian vault. Agents never share a chat; they remember through these files.
 *
 * - `indexVault` walks the folder and finds links: [[wikilinks]], markdown links, `depends:`/`files:` front
 *   matter, code paths mentioned in docs, and file imports (from CodeGraph's index when the folder has one).
 * - `sessionTouches` turns session tool lines into read/wrote edges.
 * - `buildPack` assembles the context pack a fresh session starts from (8k tokens by default) and says what
 *   it left out and why.
 */
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { basename, dirname, extname, isAbsolute, join, normalize, relative, sep } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

export const VAULT_GROUPS = ['docs', 'modules', 'design', 'tests', 'bugs', 'code', 'marketing', 'sessions'] as const;
export type VaultGroup = (typeof VAULT_GROUPS)[number];

export interface VaultNote {
  /** Path relative to the app folder, with forward slashes. */
  id: string;
  title: string;
  group: VaultGroup;
  kind: 'md' | 'code';
  /** Rough token count (bytes / 4). */
  tokens: number;
  props: Record<string, string | string[]>;
  mtimeMs: number;
}

export type LinkKind = 'wiki' | 'md' | 'depends' | 'mention' | 'import';
export interface VaultLink {
  from: string;
  to: string;
  kind: LinkKind;
}

export interface VaultIndex {
  root: string;
  notes: VaultNote[];
  links: VaultLink[];
  /** File imports came from `.codegraph/codegraph.db`. */
  codegraph: boolean;
  /** More files existed than the caps allowed. */
  truncated: boolean;
  builtAt: string;
}

export interface IndexOptions {
  maxNotes?: number;
  maxCode?: number;
  /** File-level import pairs (relative paths) from CodeGraph; null when the folder is not indexed. */
  codegraphImports?: (root: string) => [string, string][] | null;
}

const SKIP_DIRS = new Set([
  'node_modules',
  '.git',
  'build',
  'dist',
  'out',
  '.dart_tool',
  '.next',
  'Pods',
  '.gradle',
  '.idea',
  '.vscode',
  'coverage',
  '.codegraph',
  '.expo',
  '.turbo',
  'DerivedData',
  '.symlinks',
  'ephemeral',
  '.fvm',
  'vendor',
  '__pycache__',
]);
const CODE_EXT = new Set(['.dart', '.ts', '.tsx', '.js', '.jsx', '.kt', '.swift', '.py', '.go', '.sql']);
const GENERATED = /\.(g|freezed|gr|config|mocks)\.dart$|\.d\.ts$|\.min\.js$/;

const toPosix = (p: string) => p.split(sep).join('/');

export function groupOf(rel: string): VaultGroup {
  const p = `/${rel.toLowerCase()}`;
  if (p.startsWith('/.shipwright/handoffs/')) return 'sessions';
  if (/\/(\d+-)?bugs\//.test(p)) return 'bugs';
  if (/\/(\d+-)?(marketing|aso|seo)\//.test(p) || /marketing/.test(basename(p))) return 'marketing';
  if (/\/(\d+-)?modules\//.test(p)) return 'modules';
  if (
    /(_test\.dart|\.test\.[cm]?[tj]sx?|\.spec\.[cm]?[tj]sx?|_test\.(py|go))$/.test(p) ||
    /\/(test|tests|integration_test|__tests__|e2e|\.maestro|maestro|qa)\//.test(p)
  )
    return 'tests';
  if (/\/(\d+-)?(design|screens|wireframes)\//.test(p) || /design/.test(basename(p)))
    return CODE_EXT.has(extname(p)) ? 'code' : 'design';
  if (CODE_EXT.has(extname(p))) return 'code';
  return 'docs';
}

/** Minimal YAML front matter: `key: value`, `key: [a, b]`, and `key:` followed by `- item` lines. */
export function frontMatter(text: string): { props: Record<string, string | string[]>; body: string } {
  const m = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/.exec(text);
  if (!m?.[1]) return { props: {}, body: text };
  const props: Record<string, string | string[]> = {};
  let listKey: string | null = null;
  for (const line of m[1].split(/\r?\n/)) {
    const item = /^\s*-\s+(.*)$/.exec(line);
    if (item && listKey) {
      const cur = props[listKey];
      props[listKey] = [...(Array.isArray(cur) ? cur : []), unquote(item[1] ?? '')];
      continue;
    }
    const kv = /^([\w-]+)\s*:\s*(.*)$/.exec(line);
    if (!kv) continue;
    const k = kv[1] ?? '';
    const v = kv[2] ?? '';
    if (!v.trim()) {
      listKey = k;
      props[k] = [];
    } else if (/^\[.*\]$/.test(v.trim())) {
      listKey = null;
      props[k] = v.trim().slice(1, -1).split(',').map(unquote).filter(Boolean);
    } else {
      listKey = null;
      props[k] = unquote(v);
    }
  }
  return { props, body: text.slice(m[0].length) };
}
const safeDecode = (s: string) => {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
};
const unquote = (s: string) =>
  s
    .trim()
    .replace(/^["']|["']$/g, '')
    .replace(/^\[\[|\]\]$/g, '');

function walk(root: string, cap: number): { files: string[]; truncated: boolean } {
  const files: string[] = [];
  let truncated = false;
  const visit = (dir: string, depth: number) => {
    if (depth > 9 || truncated) return;
    let entries: import('node:fs').Dirent[];
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries.sort((a, b) => a.name.localeCompare(b.name))) {
      const abs = join(dir, e.name);
      const rel = toPosix(relative(root, abs));
      if (e.isDirectory()) {
        if (SKIP_DIRS.has(e.name)) continue;
        if (e.name.startsWith('.') && e.name !== '.shipwright' && e.name !== '.maestro') continue;
        if (rel.startsWith('.shipwright/') && rel !== '.shipwright/handoffs') continue;
        visit(abs, depth + 1);
      } else if (e.isFile()) {
        const ext = extname(e.name).toLowerCase();
        const md = ext === '.md' || ext === '.markdown';
        if (
          rel.startsWith('.shipwright/') &&
          !(rel === '.shipwright/progress.md' || rel.startsWith('.shipwright/handoffs/'))
        )
          continue;
        if (!md && !(CODE_EXT.has(ext) && !GENERATED.test(e.name)) && !(ext === '.yaml' && rel.includes('maestro')))
          continue;
        if (files.length >= cap) {
          truncated = true;
          return;
        }
        files.push(rel);
      }
    }
  };
  visit(root, 0);
  return { files, truncated };
}

const WIKI = /\[\[([^\]|#\n]+)(?:#[^\]|\n]*)?(?:\|[^\]\n]*)?\]\]/g;
const MDLINK = /\]\(([^)\s#]+)(?:#[^)\s]*)?\)/g;
const CODE_MENTION = /[`(\s]((?:[\w@.-]+\/)*[\w@.-]+\.(?:dart|tsx?|jsx?|kt|swift|py|go|sql))\b/g;
const TS_IMPORT = /(?:from|import|require\()\s*['"](\.{1,2}\/[^'"]+)['"]/g;
const DART_IMPORT = /^\s*(?:import|export|part)\s+['"]([^'"]+)['"]/gm;

export function indexVault(root: string, opts: IndexOptions = {}): VaultIndex {
  const { files, truncated: walkTruncated } = walk(root, opts.maxNotes ?? 4000);
  const md = files.filter((f) => /\.(md|markdown)$/i.test(f) || f.endsWith('.yaml'));
  const codeAll = files.filter((f) => !md.includes(f));
  const maxCode = opts.maxCode ?? 600;
  const code = codeAll.slice(0, maxCode);
  const truncated = walkTruncated || codeAll.length > maxCode;
  const ids = new Set([...md, ...code]);
  const byBase = new Map<string, string[]>();
  for (const id of ids) {
    const k = basename(id)
      .replace(/\.(md|markdown)$/i, '')
      .toLowerCase();
    byBase.set(k, [...(byBase.get(k) ?? []), id]);
  }
  const resolve = (target: string, fromId: string): string | null => {
    const t = target.trim().replace(/^\.\//, '');
    if (!t || /^[a-z]+:/i.test(t)) return null;
    const fromDir = dirname(fromId);
    for (const cand of [toPosix(normalize(join(fromDir, t))), toPosix(normalize(t))]) {
      for (const c of [cand, `${cand}.md`]) if (ids.has(c)) return c;
    }
    const hits = byBase.get(
      basename(t)
        .replace(/\.(md|markdown)$/i, '')
        .toLowerCase(),
    );
    if (hits?.length === 1) return hits[0] ?? null;
    if (hits?.length) return hits.find((h) => h.endsWith(t) || h.endsWith(`${t}.md`)) ?? hits[0] ?? null;
    // A code path written relative to some folder (e.g. `scanner/scanner_screen.dart`).
    const tail = [...ids].filter((i) => i.endsWith(`/${t}`));
    return tail.length === 1 ? (tail[0] ?? null) : null;
  };

  const notes: VaultNote[] = [];
  const links: VaultLink[] = [];
  const seen = new Set<string>();
  const add = (from: string, to: string | null, kind: LinkKind) => {
    if (!to || to === from) return;
    const k = `${from}\u0000${to}`;
    if (seen.has(k)) return;
    seen.add(k);
    links.push({ from, to, kind });
  };

  for (const id of md) {
    const abs = join(root, id);
    let text = '';
    let st: import('node:fs').Stats;
    try {
      st = statSync(abs);
      text = st.size > 400_000 ? '' : readFileSync(abs, 'utf8');
    } catch {
      continue;
    }
    const { props, body } = frontMatter(text);
    const h1 = /^#\s+(.+)$/m.exec(body)?.[1]?.trim();
    notes.push({
      id,
      title: (typeof props.title === 'string' && props.title) || h1 || basename(id),
      group: groupOf(id),
      kind: 'md',
      tokens: Math.ceil(st.size / 4),
      props,
      mtimeMs: st.mtimeMs,
    });
    for (const m of body.matchAll(WIKI)) add(id, resolve(m[1] ?? '', id), 'wiki');
    for (const m of body.matchAll(MDLINK)) add(id, resolve(safeDecode(m[1] ?? ''), id), 'md');
    for (const m of body.matchAll(CODE_MENTION)) add(id, resolve(m[1] ?? '', id), 'mention');
    const list = (v: string | string[] | undefined) =>
      v === undefined ? [] : Array.isArray(v) ? v : v.split(',').map((x) => x.trim());
    for (const d of list(props.depends)) add(id, resolve(d, id), 'depends');
    for (const f of list(props.files)) add(id, resolve(f, id), 'mention');
  }

  const graphPairs = opts.codegraphImports?.(root) ?? null;
  for (const id of code) {
    let st: import('node:fs').Stats;
    try {
      st = statSync(join(root, id));
    } catch {
      continue;
    }
    notes.push({
      id,
      title: basename(id),
      group: groupOf(id),
      kind: 'code',
      tokens: Math.ceil(st.size / 4),
      props: {},
      mtimeMs: st.mtimeMs,
    });
    if (graphPairs) continue;
    if (st.size > 300_000) continue;
    let text: string;
    try {
      text = readFileSync(join(root, id), 'utf8');
    } catch {
      continue;
    }
    if (id.endsWith('.dart')) {
      for (const m of text.matchAll(DART_IMPORT)) {
        const spec = m[1] ?? '';
        if (spec.startsWith('dart:')) continue;
        const target = spec.startsWith('package:')
          ? `lib/${spec.split('/').slice(1).join('/')}`
          : toPosix(normalize(join(dirname(id), spec)));
        add(id, ids.has(target) ? target : null, 'import');
      }
    } else {
      for (const m of text.matchAll(TS_IMPORT)) {
        const base = toPosix(normalize(join(dirname(id), m[1] ?? '')));
        const hit = [
          base,
          ...['.ts', '.tsx', '.js', '.jsx', '/index.ts', '/index.tsx', '/index.js'].map((e) => base + e),
        ].find((c) => ids.has(c));
        add(id, hit ?? null, 'import');
      }
    }
  }
  if (graphPairs) for (const [a, b] of graphPairs) if (ids.has(a) && ids.has(b)) add(a, b, 'import');

  return { root, notes, links, codegraph: !!graphPairs, truncated, builtAt: new Date().toISOString() };
}

// ---------- sessions ----------

export interface SessionTouch {
  sessionId: string;
  path: string;
  kind: 'read' | 'wrote';
}

const READ_TOOLS = /^(Read|NotebookRead|view)$/;
const WRITE_TOOLS = /^(Write|Edit|MultiEdit|NotebookEdit|edit|apply_patch)$/;

/** Turns stored tool lines (`<tool> <detail>`) into read/wrote edges between sessions and vault files. */
export function sessionTouches(
  lines: { sessionId: string; text: string }[],
  root: string,
  known: Set<string>,
): SessionTouch[] {
  const out = new Map<string, SessionTouch>();
  const rel = (p: string): string | null => {
    const t = p.trim().replace(/^['"]|['"]$/g, '');
    if (!t) return null;
    const r = toPosix(isAbsolute(t) ? relative(root, t) : normalize(t));
    return !r.startsWith('..') && known.has(r) ? r : null;
  };
  for (const l of lines) {
    const sp = l.text.indexOf(' ');
    if (sp < 0) continue;
    const name = l.text.slice(0, sp);
    const detail = l.text.slice(sp + 1);
    let kind: 'read' | 'wrote' | null = null;
    let paths: string[] = [];
    if (READ_TOOLS.test(name)) {
      kind = 'read';
      paths = [detail];
    } else if (WRITE_TOOLS.test(name)) {
      kind = 'wrote';
      paths = detail.split(/,\s*/);
    } else if (name === 'shell' || name === 'Bash') {
      // Codex wraps commands as `bash -lc '…'`; unwrap it first.
      const cmd = detail
        .trim()
        .replace(/^(?:\/\S*\/)?(?:ba|z)?sh\s+-l?c\s+(['"])([\s\S]*)\1$/, '$2')
        .trim();
      const m = /^(?:cat|head|tail|less|bat|nl -ba|sed -n \S+)\s+(.+)$/.exec(cmd);
      if (m) {
        kind = 'read';
        paths = (m[1] ?? '').split(/\s+/).filter((x) => !x.startsWith('-'));
      }
    }
    if (!kind) continue;
    for (const p of paths) {
      const r = rel(p);
      if (!r) continue;
      const k = `${l.sessionId}\u0000${r}`;
      const prev = out.get(k);
      if (!prev || (prev.kind === 'read' && kind === 'wrote')) out.set(k, { sessionId: l.sessionId, path: r, kind });
    }
  }
  return [...out.values()];
}

// ---------- context packs ----------

export interface PackItem {
  path: string;
  group: VaultGroup;
  reason: string;
  tokens: number;
}
export interface ContextPack {
  title: string;
  budget: number;
  tokens: number;
  items: PackItem[];
  leftOut: { path: string; reason: string }[];
  /** The markdown handed to the session. */
  text: string;
}

const words = (s: string) =>
  new Set(
    s
      .toLowerCase()
      .split(/[^a-z0-9]+/)
      .filter((w) => w.length > 2 && !STOP.has(w)),
  );
const STOP = new Set([
  'the',
  'and',
  'for',
  'with',
  'from',
  'this',
  'that',
  'into',
  'add',
  'fix',
  'make',
  'md',
  'dart',
  'ts',
  'tsx',
  'new',
]);

/** Notes most related to a task: named paths first, then by word overlap with title and path. */
export function focusFor(index: VaultIndex, task: string, max = 2): string[] {
  const named = index.notes.filter(
    (n) =>
      task.includes(n.id) ||
      (n.kind === 'md' &&
        task.toLowerCase().includes(basename(n.id, '.md').toLowerCase()) &&
        basename(n.id, '.md').length > 4),
  );
  if (named.length) return named.slice(0, max).map((n) => n.id);
  const tw = words(task);
  if (!tw.size) return [];
  return index.notes
    .filter((n) => n.kind === 'md' && n.group !== 'sessions' && n.id !== '.shipwright/progress.md')
    .map((n) => {
      const nw = words(`${n.title} ${n.id}`);
      let hit = 0;
      for (const w of tw) if (nw.has(w)) hit++;
      return { n, score: hit + (n.group === 'modules' ? 0.5 : 0) };
    })
    .filter((x) => x.score >= 1)
    .sort((a, b) => b.score - a.score)
    .slice(0, max)
    .map((x) => x.n.id);
}

const sectionCut = (body: string, maxChars: number): string => {
  if (body.length <= maxChars) return body;
  const cut = body.lastIndexOf('\n## ', maxChars);
  return `${body.slice(0, cut > maxChars / 3 ? cut : maxChars).trimEnd()}\n\n… (rest of the note left out; read the file if you need it)`;
};
const summaryOf = (text: string): string => {
  const { props, body } = frontMatter(text);
  const head = Object.entries(props)
    .map(([k, v]) => `${k}: ${Array.isArray(v) ? v.join(', ') : v}`)
    .join('\n');
  const para = body
    .replace(/^#.*$/gm, '')
    .split(/\n\s*\n/)
    .map((p) => p.trim())
    .find((p) => p && !p.startsWith('|') && !p.startsWith('```'));
  return [head, para?.slice(0, 600)].filter(Boolean).join('\n\n');
};

/**
 * The context pack a fresh session starts from: the focus notes (whole, or their first sections), the
 * progress checkpoint and last handoff note, then the property block and first paragraph of each note one
 * link away. Code is never packed: the agent queries CodeGraph instead.
 */
export function buildPack(
  index: VaultIndex,
  opts: {
    title: string;
    focus: string[];
    extra?: { path: string; reason: string; maxChars?: number }[];
    budget?: number;
    read?: (id: string) => string;
  },
): ContextPack {
  const budget = opts.budget ?? 8000;
  const read = opts.read ?? ((id: string) => readFileSync(join(index.root, id), 'utf8'));
  const byId = new Map(index.notes.map((n) => [n.id, n]));
  const items: PackItem[] = [];
  const parts: string[] = [];
  const leftOut: { path: string; reason: string }[] = [];
  const inPack = new Set<string>();
  let used = 0;
  const tok = (s: string) => Math.ceil(s.length / 4);
  const put = (id: string, content: string, reason: string) => {
    const n = byId.get(id);
    const t = tok(content);
    if (used + t > budget) {
      leftOut.push({ path: id, reason: `over the ${Math.round(budget / 1000)}k budget` });
      return false;
    }
    used += t;
    inPack.add(id);
    items.push({ path: id, group: n?.group ?? 'docs', reason, tokens: t });
    parts.push(`### ${id}\n_${reason}_\n\n${content.trim()}`);
    return true;
  };
  const safeRead = (id: string) => {
    try {
      return read(id);
    } catch {
      return '';
    }
  };

  for (const id of opts.focus) {
    const n = byId.get(id);
    if (!n || n.kind !== 'md') continue;
    const text = safeRead(id);
    const whole = tok(text) <= budget * 0.45;
    put(
      id,
      whole ? text : sectionCut(text, Math.floor(budget * 0.45 * 4)),
      whole ? 'focus · whole note' : 'focus · first sections',
    );
  }
  for (const x of opts.extra ?? []) {
    if (inPack.has(x.path)) continue;
    const text = safeRead(x.path);
    if (text) put(x.path, sectionCut(text, x.maxChars ?? 6000), x.reason);
  }

  // One hop: links out first (contracts the focus depends on), then backlinks.
  const focusSet = new Set(opts.focus);
  const rank: Record<LinkKind, number> = { depends: 0, wiki: 1, md: 2, mention: 3, import: 4 };
  const hop1 = new Map<string, string>();
  for (const l of [...index.links].sort((a, b) => rank[a.kind] - rank[b.kind])) {
    if (focusSet.has(l.from) && !hop1.has(l.to))
      hop1.set(l.to, l.kind === 'depends' ? 'depends on · 1 hop' : 'link · 1 hop');
    else if (focusSet.has(l.to) && !hop1.has(l.from)) hop1.set(l.from, 'backlink · 1 hop');
  }
  for (const [id, why] of hop1) {
    if (inPack.has(id)) continue;
    const n = byId.get(id);
    if (!n) continue;
    if (n.kind === 'code') {
      leftOut.push({ path: id, reason: 'code · the agent asks CodeGraph instead' });
      continue;
    }
    if (n.group === 'sessions') {
      leftOut.push({ path: id, reason: 'older handoff note · summary only in the vault' });
      continue;
    }
    const s = summaryOf(safeRead(id));
    if (s) put(id, s, `properties and summary · ${why}`);
  }
  // Two hops are never packed; say so for the nearest ones.
  const hop1Ids = new Set(hop1.keys());
  for (const l of index.links) {
    if (leftOut.length > 40) break;
    const near = hop1Ids.has(l.from) ? l.to : hop1Ids.has(l.to) ? l.from : null;
    if (
      near &&
      !inPack.has(near) &&
      !hop1Ids.has(near) &&
      !focusSet.has(near) &&
      byId.get(near)?.kind === 'md' &&
      !leftOut.some((x) => x.path === near)
    )
      leftOut.push({ path: near, reason: '2 hops away' });
  }

  const header = `## Context pack · ${opts.title}\nStart from these notes. They are the project's memory; this session does not see earlier chats. Open other files only when the task needs them, and query CodeGraph for code instead of reading folders.\n`;
  return { title: opts.title, budget, tokens: used, items, leftOut, text: [header, ...parts].join('\n\n') };
}

/** Returns true when the folder has a CodeGraph index. */
export const hasCodegraph = (root: string): boolean => existsSync(join(root, '.codegraph', 'codegraph.db'));

/** File-to-file imports from the folder's CodeGraph index (`codegraph init`), or null when there is none. */
export function codegraphImports(root: string): [string, string][] | null {
  if (!hasCodegraph(root)) return null;
  let db: DatabaseSync | null = null;
  try {
    db = new DatabaseSync(join(root, '.codegraph', 'codegraph.db'), { readOnly: true });
    const rows = db
      .prepare(
        `SELECT DISTINCT a.file_path AS f, b.file_path AS t FROM edges e JOIN nodes a ON a.id = e.source JOIN nodes b ON b.id = e.target
         WHERE e.kind = 'imports' AND a.file_path <> b.file_path`,
      )
      .all() as { f: string; t: string }[];
    return rows.map((r) => [toPosix(r.f), toPosix(r.t)]);
  } catch {
    return null;
  } finally {
    db?.close();
  }
}
