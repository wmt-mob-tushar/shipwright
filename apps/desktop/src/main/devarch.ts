/**
 * Shipwright's own architecture as data, for the Developer view (temporary): processes, packages, main modules,
 * external CLIs, MCP servers, SQLite tables and SHIPWRIGHT_HOME folders. Edges come from real sources, never a
 * hand-drawn list: package.json dependencies, a static import scan of every source file, spawn/MCP/table/folder
 * references found in the code. Runs live against the repo (found from the app path); a packaged build falls back to
 * out/main/architecture.json, written by the same scan at build time (electron.vite.config.ts). No electron imports.
 */
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { basename, dirname, join, relative } from 'node:path';

export type ArchKind = 'process' | 'package' | 'module' | 'cli' | 'mcp' | 'table' | 'folder';
export type EdgeKind = 'contains' | 'dep' | 'import' | 'ipc' | 'spawns' | 'mcp' | 'table' | 'folder';

export interface ArchNode {
  id: string;
  kind: ArchKind;
  label: string;
  /** Repo-relative folder or file. */
  path: string | null;
  /** The header doc comment of its main file (its purpose). */
  doc: string;
  /** Repo-relative source files (not tests). */
  files: string[];
  /** Repo-relative test files. */
  tests: string[];
  /** Setting keys (or key prefixes) its code reads. */
  settings: string[];
}

export interface ArchEdge {
  from: string;
  to: string;
  kind: EdgeKind;
}

export interface Architecture {
  root: string | null;
  source: 'live' | 'build';
  generatedAt: string;
  nodes: ArchNode[];
  edges: ArchEdge[];
}

export const CLIS = ['claude', 'codex', 'copilot', 'opencode', 'kimi', 'gemini', 'ollama'] as const;
export const MCPS = ['codegraph', 'pencil', 'device', 'context7'] as const;

/** The Shipwright repo root at or above `start` (package.json named "shipwright" with workspaces), or null. */
export function findRepoRoot(start: string): string | null {
  let dir = start;
  for (let i = 0; i < 10; i++) {
    const pkg = join(dir, 'package.json');
    if (existsSync(pkg))
      try {
        const j = JSON.parse(readFileSync(pkg, 'utf8')) as { name?: string; workspaces?: unknown };
        if (j.name === 'shipwright' && j.workspaces) return dir;
      } catch {
        /* keep looking */
      }
    const up = dirname(dir);
    if (up === dir) break;
    dir = up;
  }
  return null;
}

/** The first block comment of a file (before code), as plain text. */
export function headerDoc(text: string): string {
  const m = /^\s*(?:\/\/[^\n]*\n\s*)*\/\*\*?([\s\S]*?)\*\//.exec(text);
  if (!m?.[1]) return '';
  // Reflow wrapped comment lines into paragraphs; keep blank lines and list items ("- …") as breaks.
  const lines = m[1].split('\n').map((l) => l.replace(/^\s*\* ?/, '').trimEnd());
  let out = '';
  for (const l of lines) {
    const t = l.trim();
    if (!t) out += '\n\n';
    else if (/^([-*•]|\d+[.)])\s/.test(t)) out += `${out && !out.endsWith('\n') ? '\n' : ''}${t}`;
    else out += out && !out.endsWith('\n') ? ` ${t}` : t;
  }
  return out.replace(/\n{3,}/g, '\n\n').trim();
}

const read = (p: string) => {
  try {
    return readFileSync(p, 'utf8');
  } catch {
    return '';
  }
};
const isTest = (f: string) => /\.(test|spec)\.tsx?$/.test(f);
const ls = (dir: string, re: RegExp): string[] => {
  try {
    return readdirSync(dir)
      .filter((f) => re.test(f))
      .sort();
  } catch {
    return [];
  }
};
/** Every .ts/.tsx under dir (recursive, no node_modules / out). */
const walk = (dir: string, out: string[] = []): string[] => {
  for (const e of ls(dir, /./)) {
    if (e === 'node_modules' || e === 'out' || e.startsWith('.') || e === '__fixtures__' || e === '__screenshots__')
      continue;
    const p = join(dir, e);
    try {
      if (statSync(p).isDirectory()) walk(p, out);
      else if (/\.tsx?$/.test(e) && !e.endsWith('.d.ts')) out.push(p);
    } catch {
      /* vanished */
    }
  }
  return out;
};

const settingKeys = (text: string): string[] => {
  const keys = new Set<string>();
  for (const m of text.matchAll(/(?:getSetting|setting)\s*(?:<[^>()]*>)?\(\s*['"`]([\w.${}-]+)['"`]/g)) {
    const k = (m[1] as string).split('${')[0] as string;
    if (k?.includes('.')) keys.add(k);
  }
  return [...keys].sort();
};

/** Scans the repo. Pure function of the files on disk. */
export function scanArchitecture(root: string): Architecture {
  const nodes = new Map<string, ArchNode>();
  const edges: ArchEdge[] = [];
  const edgeKeys = new Set<string>();
  const rel = (p: string) => relative(root, p);
  const add = (n: Omit<ArchNode, 'settings'> & { settings?: string[] }) => {
    nodes.set(n.id, { settings: [], ...n });
  };
  const link = (from: string, to: string, kind: EdgeKind) => {
    const k = `${from}>${to}>${kind}`;
    if (from === to || edgeKeys.has(k)) return;
    edgeKeys.add(k);
    edges.push({ from, to, kind });
  };
  /** file (abs) → owning node id, for reference edges. */
  const owner = new Map<string, string>();

  // Processes.
  const desktop = join(root, 'apps', 'desktop', 'src');
  const procs: [string, string, string][] = [
    ['main', 'Main process', join(desktop, 'main', 'index.ts')],
    ['preload', 'Preload', join(desktop, 'preload', 'index.ts')],
    ['renderer', 'Renderer (React)', join(desktop, 'renderer', 'src', 'main.tsx')],
  ];
  for (const [id, label, file] of procs) {
    const dir = dirname(file);
    const all = walk(dir);
    const files = id === 'main' ? [rel(file)] : all.filter((f) => !isTest(f)).map(rel);
    add({
      id: `process:${id}`,
      kind: 'process',
      label,
      path: rel(dir),
      doc: headerDoc(read(file)) || `${label} of the Electron app (${rel(dir)}).`,
      files,
      tests:
        id === 'renderer'
          ? ls(join(root, 'apps', 'desktop', 'e2e'), /\.spec\.ts$/).map((f) => `apps/desktop/e2e/${f}`)
          : [],
      settings: id === 'main' ? [] : [...new Set(all.flatMap((f) => settingKeys(read(f))))],
    });
    if (id !== 'main') for (const f of all) owner.set(f, `process:${id}`);
  }
  link('process:main', 'process:preload', 'contains');
  link('process:main', 'process:renderer', 'contains');

  // Packages.
  const pkgDir = join(root, 'packages');
  const pkgName = new Map<string, string>(); // @shipwright/x → package:x
  for (const p of ls(pkgDir, /^[\w-]+$/)) {
    const dir = join(pkgDir, p);
    if (!existsSync(join(dir, 'package.json'))) continue;
    const all = walk(join(dir, 'src'));
    const index = join(dir, 'src', 'index.ts');
    add({
      id: `package:${p}`,
      kind: 'package',
      label: `@shipwright/${p}`,
      path: rel(dir),
      doc: headerDoc(read(index)) || headerDoc(read(all.find((f) => !isTest(f)) ?? '')),
      files: all.filter((f) => !isTest(f)).map(rel),
      tests: all.filter(isTest).map(rel),
      settings: [...new Set(all.filter((f) => !isTest(f)).flatMap((f) => settingKeys(read(f))))],
    });
    pkgName.set(`@shipwright/${p}`, `package:${p}`);
    for (const f of all) owner.set(f, `package:${p}`);
  }
  for (const p of ls(pkgDir, /^[\w-]+$/)) {
    try {
      const j = JSON.parse(read(join(pkgDir, p, 'package.json'))) as Record<string, Record<string, string>>;
      for (const d of Object.keys({ ...(j.dependencies ?? {}), ...(j.devDependencies ?? {}) }))
        if (pkgName.has(d)) link(`package:${p}`, pkgName.get(d) as string, 'dep');
    } catch {
      /* no package.json */
    }
  }

  // Main modules.
  const mainDir = join(desktop, 'main');
  const mainFiles = ls(mainDir, /\.ts$/).filter((f) => !isTest(f));
  const testsOf = ls(mainDir, /\.test\.ts$/);
  for (const f of mainFiles) {
    const name = f.replace(/\.ts$/, '');
    const abs = join(mainDir, f);
    const text = read(abs);
    const tests = testsOf.filter(
      (t) => t === `${name}.test.ts` || new RegExp(`(?:from |import\\()'\\./${name}'`).test(read(join(mainDir, t))),
    );
    add({
      id: `module:${name}`,
      kind: 'module',
      label: `main/${name}.ts`,
      path: rel(abs),
      doc: headerDoc(text),
      files: [rel(abs)],
      tests: tests.map((t) => rel(join(mainDir, t))),
      settings: settingKeys(text),
    });
    owner.set(abs, `module:${name}`);
    link('process:main', `module:${name}`, 'contains');
  }

  // Imports: main modules → modules/packages; renderer/preload → main (IPC types) and packages.
  for (const [abs, from] of owner) {
    if (isTest(abs)) continue;
    const text = read(abs);
    for (const m of text.matchAll(/(?:from|import\()\s*['"]([^'"]+)['"]/g)) {
      const spec = m[1] as string;
      if (pkgName.has(spec)) link(from, pkgName.get(spec) as string, 'import');
      else if (spec.startsWith('.')) {
        const target = join(dirname(abs), spec);
        const mod = /apps\/desktop\/src\/main\/([\w-]+)$/.exec(target.replace(/\\/g, '/'));
        if (mod && nodes.has(`module:${mod[1]}`))
          link(from, `module:${mod[1]}`, from.startsWith('process:') ? 'ipc' : 'import');
      }
    }
  }

  // External CLIs, MCP servers, tables, folders: referenced from code.
  for (const c of CLIS)
    add({ id: `cli:${c}`, kind: 'cli', label: c, path: null, doc: `External CLI \`${c}\`.`, files: [], tests: [] });
  for (const s of MCPS)
    add({ id: `mcp:${s}`, kind: 'mcp', label: s, path: null, doc: `MCP server \`${s}\`.`, files: [], tests: [] });
  const tables = new Map<string, string>(); // table → file that creates it
  const folders = new Set<string>();
  for (const [abs, from] of owner) {
    if (isTest(abs)) continue;
    const text = read(abs);
    for (const c of CLIS)
      if (
        new RegExp(
          `(?:bin:\\s*|findBin\\(|resolveBin\\(|resolveBin\\?\\.\\(|spawn\\(|execFile(?:Sync)?\\(|exec\\()\\s*['"]${c}['"]|\\bid:\\s*['"]${c}['"]`,
        ).test(text)
      )
        link(from, `cli:${c}`, 'spawns');
    for (const s of MCPS)
      if (new RegExp(`tools\\.${s}\\.|\\b${s}Server\\b|mcp__${s}__|name:\\s*['"]${s}['"]`).test(text))
        link(from, `mcp:${s}`, 'mcp');
    for (const m of text.matchAll(/CREATE TABLE (?:IF NOT EXISTS )?(\w+)/g)) {
      const t = m[1] as string;
      if (t !== 'schema_migrations' && !tables.has(t)) tables.set(t, from);
    }
    // SHIPWRIGHT_HOME directly, or a `home` handed down from it (deps.home, opts.home); not the user's home.
    for (const m of text.matchAll(/(?:SHIPWRIGHT_HOME|(?:deps|opts|input|o)\.home),\s*'([\w-][\w.-]*)'/g)) {
      folders.add(m[1] as string);
      link(from, `folder:${m[1]}`, 'folder');
    }
  }
  for (const [t, from] of tables) {
    add({
      id: `table:${t}`,
      kind: 'table',
      label: t,
      path: null,
      doc: `SQLite table \`${t}\` in shipwright.db.`,
      files: [],
      tests: [],
    });
    link(from, `table:${t}`, 'table');
  }
  for (const f of [...folders].sort())
    add({
      id: `folder:${f}`,
      kind: 'folder',
      label: `~/.shipwright/${f}`,
      path: null,
      doc: `Folder \`${f}\` under SHIPWRIGHT_HOME.`,
      files: [],
      tests: [],
    });

  return {
    root,
    source: 'live',
    generatedAt: new Date().toISOString(),
    nodes: [...nodes.values()],
    edges: edges.filter((e) => nodes.has(e.from) && nodes.has(e.to)),
  };
}

/** Reads a repo file for the read-only code viewer; refuses anything outside the repo or not a text source. */
export function readRepoFile(root: string, file: string): { path: string; text: string; lines: number } {
  const abs = join(root, file);
  const r = relative(root, abs);
  if (r.startsWith('..') || r.includes(`node_modules`) || /\.pen$/.test(r)) throw new Error('Outside the repo');
  if (!/\.(tsx?|json|md|css|mjs|cjs|js)$/.test(r)) throw new Error('Not a source file');
  const text = readFileSync(abs, 'utf8').slice(0, 400_000);
  return { path: r, text, lines: text.split('\n').length };
}

export const fileLabel = (p: string) => basename(p);
