/**
 * Step result cache keys (docs/build/12-tokens-and-cache.md). A step whose inputs did not change since it last
 * finished is not run again:
 *
 * - agent steps: key = hash(role, prompt text, model tier, content hashes of the files it reads: the docs its prompt
 *   names plus its `after` steps' outputs; for worktree steps also the worktree's tree without the step's own
 *   outputs). A hit needs the step's `writes` to still exist with the hashes they had when it finished.
 * - script steps: key = hash(git tree of the folder incl. uncommitted work, commands) → the earlier pass.
 */
import { execFileSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { copyFileSync, existsSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { isAbsolute, join } from 'node:path';

export const sha = (s: string | Buffer): string => createHash('sha256').update(s).digest('hex');

/** Files and folders Shipwright and the CLIs keep in a session folder; never part of a key. */
const NOT_CODE = ['.shipwright', '.claude', '.codegraph', '.codex'];

/** Every file under a folder (relative paths, sorted), skipping dot-folders; capped. */
function filesUnder(root: string, rel: string, max = 400): string[] {
  const out: string[] = [];
  const walk = (r: string) => {
    if (out.length >= max) return;
    let names: string[];
    try {
      names = readdirSync(join(root, r)).sort();
    } catch {
      return;
    }
    for (const n of names) {
      if (n.startsWith('.')) continue;
      const p = r ? `${r}/${n}` : n;
      try {
        if (statSync(join(root, p)).isDirectory()) walk(p);
        else out.push(p);
      } catch {
        /* vanished */
      }
      if (out.length >= max) return;
    }
  };
  walk(rel.replace(/\/+$/, ''));
  return out;
}

/** Content hash of a file, '-' when missing. */
export function hashFile(abs: string): string {
  try {
    return sha(readFileSync(abs)).slice(0, 32);
  } catch {
    return '-';
  }
}

/** The doc paths a prompt names (`docs/03-prd.md`, `docs/05-modules/*.md`, `docs/02-research/`). */
export function docPathsIn(prompt: string): string[] {
  const out = new Set<string>();
  for (const m of prompt.matchAll(/\bdocs\/[\w./*-]*[\w*/]/g)) {
    const p = m[0].replace(/[.,;:]+$/, '');
    // A placeholder path (`docs/08-bugs/<module>-….md`) names files the step may write, not ones it reads.
    const next = prompt[(m.index ?? 0) + m[0].length];
    if (next === '<' || next === '…' || next === '{') continue;
    out.add(p);
  }
  return [...out].sort();
}

/** Expands paths (a `*` in the last segment, a folder ending in `/`) to files, relative to `dir`. */
export function expandPaths(dir: string, paths: string[]): string[] {
  const out = new Set<string>();
  for (const p of paths) {
    if (p.endsWith('/')) {
      for (const f of filesUnder(dir, p)) out.add(f);
      continue;
    }
    const star = p.lastIndexOf('*');
    if (star >= 0) {
      const slash = p.lastIndexOf('/', star);
      const folder = p.slice(0, slash);
      const re = new RegExp(
        `^${p
          .slice(slash + 1)
          .replace(/[.+?^${}()|[\]\\]/g, '\\$&')
          .replace(/\*/g, '[^/]*')}$`,
      );
      try {
        for (const n of readdirSync(join(dir, folder)).sort()) if (re.test(n)) out.add(`${folder}/${n}`);
      } catch {
        /* folder missing */
      }
      continue;
    }
    try {
      if (existsSync(join(dir, p)) && statSync(join(dir, p)).isDirectory()) {
        for (const f of filesUnder(dir, p)) out.add(f);
        continue;
      }
    } catch {
      /* fall through */
    }
    out.add(p);
  }
  return [...out].sort();
}

/** `[path, hash]` for each input file, without the step's own outputs. */
export function hashInputs(dir: string, paths: string[], own: string[]): [string, string][] {
  const mine = expandPaths(dir, own);
  const ownDirs = own.filter((w) => w.endsWith('/'));
  return expandPaths(dir, paths)
    .filter((p) => !mine.includes(p) && !own.includes(p) && !ownDirs.some((d) => p.startsWith(d)))
    .map((p) => [p, hashFile(join(dir, p))]);
}

/** Hashes of a step's outputs (a folder output hashes every file in it). */
export function hashOutputs(dir: string, writes: string[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (const f of expandPaths(dir, writes)) out[f] = hashFile(join(dir, f));
  return out;
}

export const sameOutputs = (a: Record<string, string>, b: Record<string, string>): boolean => {
  const ka = Object.keys(a).sort();
  const kb = Object.keys(b).sort();
  return ka.length > 0 && ka.length === kb.length && ka.every((k, i) => k === kb[i] && a[k] === b[k] && a[k] !== '-');
};

const ID = ['-c', 'user.name=Shipwright', '-c', 'user.email=shipwright@localhost'];

/**
 * The git tree of a folder as it is on disk (committed plus uncommitted and untracked work, honouring .gitignore),
 * without touching the real index: a copy of the index takes `git add -A`, then `git write-tree`. Shipwright's and
 * the CLIs' folders and `exclude` paths are left out. Null when the folder is not a git checkout.
 */
export function treeKey(dir: string, exclude: string[] = []): string | null {
  if (!existsSync(join(dir, '.git'))) return null;
  const run = (args: string[], env?: NodeJS.ProcessEnv) =>
    execFileSync('git', [...ID, ...args], {
      cwd: dir,
      encoding: 'utf8',
      timeout: 60_000,
      stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_OPTIONAL_LOCKS: '0', ...env },
    }).trim();
  const tmp = join(tmpdir(), `shipwright-index-${randomUUID()}`);
  try {
    const idx = run(['rev-parse', '--git-path', 'index']);
    const real = isAbsolute(idx) ? idx : join(dir, idx);
    if (existsSync(real)) copyFileSync(real, tmp);
    // `git add -A -- .` skips ignored files quietly (an exclude pathspec naming an ignored folder is an error),
    // then Shipwright's folders and the excluded paths are dropped from the copied index.
    run(['add', '-A', '--', '.'], { GIT_INDEX_FILE: tmp });
    const drop = [...NOT_CODE, ...exclude].map((e) => e.replace(/\/+$/, ''));
    run(['rm', '-r', '-q', '--cached', '--ignore-unmatch', '--', ...drop], { GIT_INDEX_FILE: tmp });
    return run(['write-tree'], { GIT_INDEX_FILE: tmp });
  } catch {
    return null;
  } finally {
    rmSync(tmp, { force: true });
  }
}

export interface AgentKeyInput {
  role: string;
  /** `<first model>:<effort>` of the role. */
  tier: string;
  prompt: string;
  inputs: [string, string][];
  tree?: string | null;
}

export const agentKey = (k: AgentKeyInput): string => `step:${sha(JSON.stringify({ v: 1, ...k }))}`;

export const scriptKey = (
  tree: string,
  commands: { bin: string; args: string[]; needs?: string; needsText?: string }[],
) =>
  `script:${sha(JSON.stringify({ v: 1, tree, commands: commands.map((c) => [c.bin, c.args, c.needs ?? '', c.needsText ?? '']) }))}`;

/** What a finished agent step left, stored under its key. */
export interface StepRecord {
  sessionId: string;
  role: string;
  outputs: Record<string, string>;
  /** Tokens and cost of the original run (fresh + cache reads + output), the estimate of what a hit saves. */
  tokens: number;
  usd: number;
  at: string;
}

/** A passed script run, stored under its key. */
export interface ScriptRecord {
  status: 'passed';
  log: string | null;
  ms: number;
  at: string;
}
