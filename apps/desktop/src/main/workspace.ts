/**
 * The Workspace tab: a read-only view of an app's code. A "root" is the app folder (`main`) or one module worktree
 * (`<app>/.shipwright/worktrees/<module>`, branch `module/<module>`). Every path a caller passes is resolved inside
 * its root and refused if it leaves it, through `..` or through a symlink. Git runs read-only (no optional locks, so
 * `git status` never rewrites the index an agent is using) with a timeout, because this runs in the UI process.
 */
import { execFileSync } from 'node:child_process';
import {
  closeSync,
  existsSync,
  type FSWatcher,
  lstatSync,
  openSync,
  readdirSync,
  readSync,
  realpathSync,
  statSync,
  watch,
} from 'node:fs';
import { basename, dirname, extname, isAbsolute, join, relative, resolve, sep } from 'node:path';

/** Folders never shown: git internals and build output / dependency caches. */
export const HIDDEN_DIRS = new Set(['.git', 'build', '.dart_tool', 'node_modules', '.gradle', 'Pods']);
const MODULE = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
const MAX_ENTRIES = 2000;
export const MAX_TEXT = 1_000_000;
export const MAX_LINES = 2000;
const MAX_IMAGE = 8_000_000;
const MAX_DIFF = 1_500_000;
const IMAGES: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.avif': 'image/avif',
  '.bmp': 'image/bmp',
  '.ico': 'image/x-icon',
  '.svg': 'image/svg+xml',
};

export class WorkspaceError extends Error {}

const toPosix = (p: string) => p.split(sep).join('/');
const within = (root: string, p: string) => p === root || p.startsWith(root.endsWith(sep) ? root : root + sep);

function gitOut(cwd: string, args: string[], okCodes: number[] = [0]): string | null {
  try {
    return execFileSync('git', ['-c', 'core.quotePath=false', ...args], {
      cwd,
      encoding: 'utf8',
      timeout: 20_000,
      maxBuffer: 64 * 1024 * 1024,
      stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_OPTIONAL_LOCKS: '0', LC_ALL: 'C' },
    });
  } catch (e) {
    const err = e as { status?: number | null; stdout?: string };
    if (typeof err.status === 'number' && okCodes.includes(err.status) && typeof err.stdout === 'string')
      return err.stdout;
    return null;
  }
}
const gitLine = (cwd: string, args: string[]) => gitOut(cwd, args)?.trim() || null;

/**
 * Whether a root-relative path is hidden: anything inside .git or one of HIDDEN_DIRS, and the worktrees folder
 * inside .shipwright (each worktree is a root of its own). `dir` says the last segment is a folder.
 */
export function isHidden(rel: string, dir = false): boolean {
  const parts = toPosix(rel).split('/').filter(Boolean);
  if (parts[0] === '.shipwright' && parts[1] === 'worktrees') return true;
  return parts.some((p, i) => p === '.git' || ((dir || i < parts.length - 1) && HIDDEN_DIRS.has(p)));
}

// ---------- roots ----------

export interface WorktreeEntry {
  path: string;
  head: string | null;
  branch: string | null;
  detached: boolean;
  prunable: boolean;
}

/** Parses `git worktree list --porcelain`. */
export function parseWorktreeList(text: string): WorktreeEntry[] {
  const out: WorktreeEntry[] = [];
  let cur: WorktreeEntry | null = null;
  for (const line of text.split('\n')) {
    if (line.startsWith('worktree ')) {
      cur = { path: line.slice(9), head: null, branch: null, detached: false, prunable: false };
      out.push(cur);
      continue;
    }
    if (!cur) continue;
    if (line.startsWith('HEAD ')) cur.head = line.slice(5);
    else if (line.startsWith('branch ')) cur.branch = line.slice(7).replace(/^refs\/heads\//, '');
    else if (line === 'detached') cur.detached = true;
    else if (line.startsWith('prunable')) cur.prunable = true;
  }
  return out;
}

export interface Root {
  /** `main` or the module name. */
  id: string;
  module: string | null;
  /** Absolute folder. */
  path: string;
  /** Folder relative to the app ('' for main). */
  rel: string;
  branch: string | null;
  head: string | null;
  /** Commits on this branch that main doesn't have (worktrees only). */
  ahead: number;
  /** Files with uncommitted changes. */
  changed: number;
}

const realOr = (p: string) => {
  try {
    return realpathSync(p);
  } catch {
    return resolve(p);
  }
};

/** `main` plus every module worktree under .shipwright/worktrees (listed by git, or found on disk). */
export function listRoots(appPath: string): Root[] {
  const app = resolve(appPath);
  const realApp = realOr(app);
  const wtDir = join(app, '.shipwright', 'worktrees');
  const isRepo = gitLine(app, ['rev-parse', '--is-inside-work-tree']) === 'true';
  const mainBranch = isRepo ? gitLine(app, ['rev-parse', '--abbrev-ref', 'HEAD']) : null;
  const roots: Root[] = [
    {
      id: 'main',
      module: null,
      path: app,
      rel: '',
      branch: mainBranch,
      head: isRepo ? gitLine(app, ['rev-parse', 'HEAD']) : null,
      ahead: 0,
      changed: isRepo ? status(app).length : 0,
    },
  ];
  const listed = isRepo ? parseWorktreeList(gitOut(app, ['worktree', 'list', '--porcelain']) ?? '') : [];
  const modules = new Map<string, WorktreeEntry | null>();
  for (const e of listed) {
    const real = realOr(e.path);
    const parent = realOr(wtDir);
    if (dirname(real) === parent && MODULE.test(basename(real))) modules.set(basename(real), e);
  }
  if (existsSync(wtDir))
    for (const d of readdirSync(wtDir, { withFileTypes: true }))
      if (d.isDirectory() && MODULE.test(d.name) && existsSync(join(wtDir, d.name, '.git')) && !modules.has(d.name))
        modules.set(d.name, null);
  for (const [module, e] of [...modules].sort(([a], [b]) => a.localeCompare(b))) {
    const path = join(wtDir, module);
    if (!existsSync(path) || !within(realApp, realOr(path))) continue;
    const branch = e?.branch ?? gitLine(path, ['rev-parse', '--abbrev-ref', 'HEAD']);
    const ahead = mainBranch ? Number(gitLine(path, ['rev-list', '--count', `${mainBranch}..HEAD`]) ?? 0) || 0 : 0;
    roots.push({
      id: module,
      module,
      path,
      rel: toPosix(relative(app, path)),
      branch,
      head: e?.head ?? gitLine(path, ['rev-parse', 'HEAD']),
      ahead,
      changed: status(path).length,
    });
  }
  return roots;
}

/** The folder of a root: the app for `main`, else the module's worktree (which must exist and stay in the app). */
export function rootPath(appPath: string, rootId: string): string {
  const app = resolve(appPath);
  if (rootId === 'main') return app;
  if (!MODULE.test(rootId)) throw new WorkspaceError(`Unknown root ${rootId}`);
  const p = join(app, '.shipwright', 'worktrees', rootId);
  if (!existsSync(join(p, '.git'))) throw new WorkspaceError(`No worktree for module ${rootId}`);
  if (!within(realOr(app), realOr(p))) throw new WorkspaceError('That worktree is outside the app folder');
  return p;
}

const exists = (p: string) => {
  try {
    lstatSync(p);
    return true;
  } catch {
    return false;
  }
};

/**
 * Resolves a root-relative path and refuses anything outside the root: absolute paths, `..`, and symlinks (at any
 * depth) whose target leaves it. The path itself may not exist (a deleted file).
 */
export function resolveIn(root: string, rel: string): string {
  if (rel.includes('\0') || isAbsolute(rel) || /^[A-Za-z]:/.test(rel))
    throw new WorkspaceError('Path must be relative');
  const base = resolve(root);
  const abs = resolve(base, rel || '.');
  if (!within(base, abs)) throw new WorkspaceError('Path is outside the workspace');
  let probe = abs;
  while (!exists(probe) && probe !== base) probe = dirname(probe);
  let real: string;
  try {
    real = realpathSync(probe);
  } catch {
    // A dangling link: its target can't be checked, so it can't be read.
    throw new WorkspaceError('Broken link');
  }
  if (!within(realOr(base), real)) throw new WorkspaceError('Link points outside the workspace');
  return abs;
}

// ---------- listing ----------

export interface Entry {
  name: string;
  /** Root-relative, forward slashes. */
  path: string;
  dir: boolean;
  size: number;
  link: boolean;
  /** A link whose target is outside the root (shown, never opened). */
  outside: boolean;
}

/** One folder of a root, folders first, with hidden folders left out and .shipwright last. */
export function listDir(root: string, dir: string): Entry[] {
  const abs = resolveIn(root, dir);
  const relDir = toPosix(relative(resolve(root), abs));
  if (relDir && isHidden(relDir, true)) return [];
  if (!existsSync(abs) || !statSync(abs).isDirectory()) return [];
  const realRoot = realOr(root);
  const out: Entry[] = [];
  for (const d of readdirSync(abs, { withFileTypes: true })) {
    if (out.length >= MAX_ENTRIES) break;
    const path = relDir ? `${relDir}/${d.name}` : d.name;
    const full = join(abs, d.name);
    let isDir = d.isDirectory();
    let size = 0;
    let outside = false;
    const link = d.isSymbolicLink();
    if (link) {
      try {
        const st = statSync(full);
        isDir = st.isDirectory();
        size = st.size;
        outside = !within(realRoot, realpathSync(full));
      } catch {
        outside = true;
      }
    } else if (!isDir) {
      try {
        size = lstatSync(full).size;
      } catch {
        continue;
      }
    }
    if (isHidden(path, isDir)) continue;
    out.push({ name: d.name, path, dir: isDir, size, link, outside });
  }
  const rank = (e: Entry) => (e.path === '.shipwright' ? 2 : e.dir ? 0 : 1);
  return out.sort(
    (a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name, undefined, { sensitivity: 'base', numeric: true }),
  );
}

/** Files whose name (or path, when the query has a slash) contains the query; .shipwright and hidden folders skipped. */
export function searchFiles(root: string, query: string, limit = 200): string[] {
  const q = query.trim().toLowerCase();
  if (!q) return [];
  const base = resolve(root);
  const hits: { path: string; score: number }[] = [];
  const queue = [''];
  let seen = 0;
  while (queue.length && seen < 30_000) {
    const rel = queue.shift()!;
    let list: import('node:fs').Dirent[];
    try {
      list = readdirSync(join(base, rel), { withFileTypes: true });
    } catch {
      continue;
    }
    for (const d of list) {
      seen++;
      const path = rel ? `${rel}/${d.name}` : d.name;
      if (d.isSymbolicLink()) continue;
      if (d.isDirectory()) {
        if (!isHidden(path, true) && path !== '.shipwright') queue.push(path);
        continue;
      }
      if (isHidden(path)) continue;
      const name = d.name.toLowerCase();
      const hay = q.includes('/') ? path.toLowerCase() : name;
      const at = hay.indexOf(q);
      if (at < 0) continue;
      hits.push({ path, score: (name === q ? 0 : name.startsWith(q) ? 1 : 2) * 1000 + path.length });
    }
  }
  return hits
    .sort((a, b) => a.score - b.score || a.path.localeCompare(b.path))
    .slice(0, limit)
    .map((h) => h.path);
}

// ---------- git status ----------

export type ChangeKind = 'M' | 'A' | 'D' | '?';
export interface Change {
  path: string;
  status: ChangeKind;
  /** The old path of a rename. */
  from?: string;
}

/** Parses `git status --porcelain=v1 -z`: renames carry the old path as the next NUL-separated field. */
export function parsePorcelain(z: string): Change[] {
  const parts = z.split('\0');
  const out: Change[] = [];
  for (let i = 0; i < parts.length; i++) {
    const entry = parts[i];
    if (!entry || entry.length < 4) continue;
    const xy = entry.slice(0, 2);
    const path = entry.slice(3);
    if (xy === '!!') continue;
    let from: string | undefined;
    if (xy[0] === 'R' || xy[0] === 'C') from = parts[++i];
    const kind: ChangeKind =
      xy === '??'
        ? '?'
        : xy.includes('D') && !xy.includes('A')
          ? 'D'
          : xy[0] === 'A' || xy[0] === 'R' || xy[0] === 'C'
            ? 'A'
            : 'M';
    out.push(from ? { path, status: kind, from } : { path, status: kind });
  }
  return out;
}

/** Uncommitted changes of a root, root-relative, hidden folders left out. */
export function status(root: string): Change[] {
  const text = gitOut(root, ['status', '--porcelain=v1', '-z', '--untracked-files=all', '--', '.']);
  if (text === null) return [];
  // Paths are relative to the repository top; the root may be a folder inside it.
  const prefix = gitLine(root, ['rev-parse', '--show-prefix']) ?? '';
  return parsePorcelain(text)
    .filter((c) => c.path.startsWith(prefix))
    .map((c) => ({ ...c, path: c.path.slice(prefix.length) }))
    .filter((c) => c.path && !c.path.endsWith('/') && !isHidden(c.path))
    .slice(0, 5000);
}

// ---------- reading ----------

export type FileView =
  | { kind: 'text'; path: string; size: number; text: string; lines: number; truncated: boolean; mtime: number }
  | { kind: 'image'; path: string; size: number; mime: string; dataUrl: string | null; mtime: number }
  | { kind: 'binary'; path: string; size: number; mtime: number }
  | { kind: 'missing'; path: string }
  | { kind: 'outside'; path: string; reason: string };

const head = (abs: string, bytes: number): Buffer => {
  const fd = openSync(abs, 'r');
  try {
    const buf = Buffer.alloc(bytes);
    const n = readSync(fd, buf, 0, bytes, 0);
    return buf.subarray(0, n);
  } finally {
    closeSync(fd);
  }
};

/** One file: text (the first 2000 lines when it is over 1 MB), an image as a data URL, or binary with its size. */
export function readFile(root: string, rel: string): FileView {
  let abs: string;
  try {
    abs = resolveIn(root, rel);
  } catch (e) {
    return { kind: 'outside', path: rel, reason: (e as Error).message };
  }
  const path = toPosix(relative(resolve(root), abs));
  if (isHidden(path)) return { kind: 'outside', path, reason: 'This folder is hidden in the Workspace' };
  if (!existsSync(abs)) return { kind: 'missing', path };
  const st = statSync(abs);
  if (st.isDirectory()) return { kind: 'outside', path, reason: 'This is a folder' };
  const mtime = st.mtimeMs;
  const mime = IMAGES[extname(abs).toLowerCase()];
  if (mime) {
    const dataUrl = st.size <= MAX_IMAGE ? `data:${mime};base64,${head(abs, st.size).toString('base64')}` : null;
    return { kind: 'image', path, size: st.size, mime, dataUrl, mtime };
  }
  const big = st.size > MAX_TEXT;
  const buf = head(abs, big ? MAX_TEXT : st.size);
  if (buf.subarray(0, 8000).includes(0)) return { kind: 'binary', path, size: st.size, mtime };
  let text = buf.toString('utf8');
  let truncated = false;
  if (big) {
    const lines = text.split('\n');
    // The last line read may be cut in the middle: drop it.
    text = lines.slice(0, Math.min(MAX_LINES, lines.length - 1)).join('\n');
    truncated = true;
  }
  return { kind: 'text', path, size: st.size, text, lines: text.split('\n').length, truncated, mtime };
}

// ---------- diff and history ----------

const cap = (s: string) =>
  s.length > MAX_DIFF ? { text: s.slice(0, MAX_DIFF), truncated: true } : { text: s, truncated: false };

/**
 * One file's diff. In the app folder: against HEAD (uncommitted work). In a worktree: against where its branch left
 * main, so it shows everything the module changed, committed or not. New files diff against nothing.
 */
export function diffFile(
  appPath: string,
  rootId: string,
  rel: string,
): { base: string; ref: string | null; text: string; truncated: boolean } {
  const root = rootPath(appPath, rootId);
  resolveIn(root, rel);
  const isMain = rootId === 'main';
  const mainBranch = gitLine(resolve(appPath), ['rev-parse', '--abbrev-ref', 'HEAD']) ?? 'main';
  const hasHead = !!gitLine(root, ['rev-parse', '--verify', '-q', 'HEAD']);
  const ref = !hasHead ? null : isMain ? 'HEAD' : (gitLine(root, ['merge-base', 'HEAD', mainBranch]) ?? 'HEAD');
  const base = isMain ? 'HEAD' : mainBranch;
  let text = ref ? (gitOut(root, ['diff', '--no-color', '--no-ext-diff', '-M', ref, '--', rel]) ?? '') : '';
  if (!text) {
    const tracked = hasHead && gitOut(root, ['ls-files', '--error-unmatch', '--', rel]) !== null;
    if (!tracked && existsSync(join(root, rel)))
      text = gitOut(root, ['diff', '--no-color', '--no-ext-diff', '--no-index', '--', '/dev/null', rel], [0, 1]) ?? '';
  }
  return { base, ref: ref && ref !== 'HEAD' ? ref.slice(0, 7) : ref, ...cap(text) };
}

export interface Commit {
  hash: string;
  short: string;
  subject: string;
  author: string;
  at: string;
  parents: string[];
  /** On this worktree's branch and not yet in main. */
  branchOnly: boolean;
}

const SEP = '\x1f';
const parseCommit = (line: string): Omit<Commit, 'branchOnly'> => {
  const [hash = '', short = '', subject = '', author = '', at = '', parents = ''] = line.split(SEP);
  return { hash, short, subject, author, at, parents: parents.split(' ').filter(Boolean) };
};

/** The last commits of a root's branch. */
export function log(appPath: string, rootId: string, n = 15): { branch: string | null; commits: Commit[] } {
  const root = rootPath(appPath, rootId);
  const branch = gitLine(root, ['rev-parse', '--abbrev-ref', 'HEAD']);
  const text = gitOut(root, [
    'log',
    `-n${Math.min(Math.max(n, 1), 200)}`,
    `--format=%H${SEP}%h${SEP}%s${SEP}%an${SEP}%aI${SEP}%P`,
  ]);
  const mainBranch = gitLine(resolve(appPath), ['rev-parse', '--abbrev-ref', 'HEAD']);
  const own =
    rootId !== 'main' && mainBranch
      ? new Set((gitOut(root, ['rev-list', `${mainBranch}..HEAD`]) ?? '').split('\n').filter(Boolean))
      : new Set<string>();
  const commits = (text ?? '')
    .split('\n')
    .filter(Boolean)
    .map((l) => {
      const c = parseCommit(l);
      return { ...c, branchOnly: own.has(c.hash) };
    });
  return { branch, commits };
}

export interface CommitFile {
  status: string;
  path: string;
  from?: string;
}

/** Parses `--name-status` lines (`M\tpath`, `R100\told\tnew`). */
export function parseNameStatus(text: string): CommitFile[] {
  return text
    .split('\n')
    .filter(Boolean)
    .map((l) => {
      const [code = '', a = '', b] = l.split('\t');
      const status = code[0] ?? 'M';
      return b !== undefined ? { status, path: b, from: a } : { status, path: a };
    });
}

/** One commit: its message, changed files and patch (merges compare with their first parent). */
export function commitDetail(appPath: string, rootId: string, hash: string) {
  if (!/^[0-9a-f]{4,64}$/i.test(hash)) throw new WorkspaceError('Not a commit hash');
  const root = rootPath(appPath, rootId);
  const meta = gitOut(root, ['show', '-s', `--format=%H${SEP}%h${SEP}%s${SEP}%an${SEP}%aI${SEP}%P${SEP}%b`, hash]);
  if (!meta) throw new WorkspaceError(`Unknown commit ${hash}`);
  const c = parseCommit(meta);
  const body = meta.split(SEP).slice(6).join(SEP).trim();
  const parent = c.parents[0];
  const files = parseNameStatus(
    (parent
      ? gitOut(root, ['diff', '--no-color', '-M', '--name-status', parent, c.hash])
      : gitOut(root, ['show', '--format=', '--no-color', '-M', '--name-status', c.hash])) ?? '',
  );
  const patch =
    (parent
      ? gitOut(root, ['diff', '--no-color', '--no-ext-diff', '-M', parent, c.hash])
      : gitOut(root, ['show', '--format=', '--no-color', '--no-ext-diff', '-M', c.hash])) ?? '';
  return { ...c, body, files, ...cap(patch) };
}

// ---------- live ----------

/**
 * Calls `onChange` (debounced) with the root-relative paths that changed. Watches every visible folder of the root
 * one by one (hidden folders and .shipwright are skipped, so build output and logs don't wake it), and starts
 * watching new folders as they appear.
 */
export function watchRoot(root: string, onChange: (paths: string[]) => void, debounceMs = 500): () => void {
  const base = resolve(root);
  const watchers = new Map<string, FSWatcher>();
  const changed = new Set<string>();
  let timer: ReturnType<typeof setTimeout> | null = null;
  let stopped = false;
  const skip = (rel: string, isDir: boolean) => rel === '.shipwright' || isHidden(rel, isDir);
  const fire = (rel: string) => {
    changed.add(rel);
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => {
      timer = null;
      const paths = [...changed];
      changed.clear();
      if (!stopped) onChange(paths);
    }, debounceMs);
  };
  const add = (dirAbs: string) => {
    if (stopped || watchers.has(dirAbs) || watchers.size >= 4000) return;
    const relDir = toPosix(relative(base, dirAbs));
    let w: FSWatcher;
    try {
      w = watch(dirAbs, (_ev, name) => {
        const n = name ? String(name) : '';
        const rel = relDir ? (n ? `${relDir}/${n}` : relDir) : n;
        if (!existsSync(dirAbs)) {
          w.close();
          watchers.delete(dirAbs);
          fire(rel);
          return;
        }
        if (n && skip(rel, false)) return;
        if (n) {
          const abs = join(dirAbs, n);
          try {
            const st = lstatSync(abs);
            if (st.isDirectory()) {
              if (skip(rel, true)) return;
              scan(abs);
            }
          } catch {
            // Gone: the parent's event is enough.
          }
        }
        fire(rel);
      });
    } catch {
      return;
    }
    w.on('error', () => {
      w.close();
      watchers.delete(dirAbs);
    });
    watchers.set(dirAbs, w);
  };
  const scan = (dirAbs: string) => {
    add(dirAbs);
    let list: import('node:fs').Dirent[];
    try {
      list = readdirSync(dirAbs, { withFileTypes: true });
    } catch {
      return;
    }
    for (const d of list) {
      if (!d.isDirectory() || d.isSymbolicLink()) continue;
      const abs = join(dirAbs, d.name);
      if (!skip(toPosix(relative(base, abs)), true)) scan(abs);
    }
  };
  scan(base);
  return () => {
    stopped = true;
    if (timer) clearTimeout(timer);
    for (const w of watchers.values()) w.close();
    watchers.clear();
  };
}

/** Project files that mean the Build phase has written code (any worktree counts too). */
const CODE_MARKERS = [
  'pubspec.yaml',
  'package.json',
  'build.gradle',
  'build.gradle.kts',
  'settings.gradle',
  'Podfile',
  'Package.swift',
  'go.mod',
  'Cargo.toml',
  'pyproject.toml',
  'requirements.txt',
  'composer.json',
  'lib',
  'src',
  'app',
  'android',
  'ios',
];
export const hasCode = (appPath: string, roots: Root[]) =>
  roots.length > 1 || CODE_MARKERS.some((m) => existsSync(join(appPath, m)));
