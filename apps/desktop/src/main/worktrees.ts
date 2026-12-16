/**
 * Git for the Build phase: every module is developed in its own worktree on its own branch
 * (`<app>/.shipwright/worktrees/<module>`, branch `module/<module>`) and merged back into the app's main branch
 * one at a time once its review passes. Every git call runs as Shipwright, unsigned, without hooks and with a
 * timeout, because it runs in the UI process and must never wait on a person.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const ID = ['-c', 'user.name=Shipwright', '-c', 'user.email=shipwright@localhost', '-c', 'commit.gpgsign=false'];
/** Files Shipwright and the CLIs put in a session folder; never part of a module's commits. */
const NOT_CODE = ['.shipwright', '.claude', '.codegraph', '.codex', '.agents'];

/** Commit identity per folder: Shipwright, or the person's own once the app is connected to GitHub. */
const authors = new Map<string, string[]>();

/**
 * The `-c user.*` arguments commits in this folder use. An app connected to GitHub stores the person's git identity
 * in its repo config (`shipwright.authorname` / `shipwright.authoremail`, set by ./github); its commits are theirs,
 * with a `Co-Authored-By: Shipwright <role>` trailer. Every other app commits as Shipwright.
 */
export function identityArgs(cwd: string): string[] {
  const hit = authors.get(cwd);
  if (hit) return hit;
  let id = ID;
  try {
    const out = execFileSync('git', ['config', '--get-regexp', '^shipwright\\.author'], {
      cwd,
      timeout: 5_000,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    const kv = Object.fromEntries(
      out
        .split('\n')
        .map((l) => /^shipwright\.(\w+) (.+)$/.exec(l.trim()))
        .filter((m): m is RegExpExecArray => !!m)
        .map((m) => [m[1]!.toLowerCase(), m[2]!]),
    );
    if (kv.authorname && kv.authoremail)
      id = ['-c', `user.name=${kv.authorname}`, '-c', `user.email=${kv.authoremail}`, '-c', 'commit.gpgsign=false'];
  } catch {
    /* not a repo yet, or no identity stored: Shipwright */
  }
  authors.set(cwd, id);
  return id;
}

/** Forgets the cached identities (after ./github stores or clears one). */
export const forgetIdentities = () => authors.clear();

export function git(cwd: string, args: string[], timeout = 60_000): string {
  return execFileSync('git', [...identityArgs(cwd), ...args], {
    cwd,
    timeout,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_EDITOR: 'true', GIT_MERGE_AUTOEDIT: 'no' },
  }).trim();
}

const tryGit = (cwd: string, args: string[]): string | null => {
  try {
    return git(cwd, args);
  } catch {
    return null;
  }
};

/** Stages every change except Shipwright's and the CLIs' own folders (new files there are unstaged again). */
function stage(cwd: string): void {
  git(cwd, ['add', '-A', '--', '.']);
  if (tryGit(cwd, ['rev-parse', '--verify', '-q', 'HEAD'])) tryGit(cwd, ['reset', '-q', '--', ...NOT_CODE]);
  else tryGit(cwd, ['rm', '-r', '-q', '--cached', '--ignore-unmatch', '--', ...NOT_CODE]);
}

export const worktreePath = (appPath: string, module: string) => join(appPath, '.shipwright', 'worktrees', module);
export const branchOf = (module: string) => `module/${module}`;

/** Makes the app folder a repo with at least one commit, and keeps Shipwright's own folders out of it. */
export function ensureRepo(appPath: string): void {
  if (!existsSync(join(appPath, '.git'))) git(appPath, ['init', '-q', '-b', 'main']);
  const ignore = join(appPath, '.gitignore');
  const text = existsSync(ignore) ? readFileSync(ignore, 'utf8') : '';
  const lines = new Set(text.split('\n').map((l) => l.trim()));
  const add = ['.shipwright/', '.codegraph/'].filter((l) => !lines.has(l) && !lines.has(l.slice(0, -1)));
  if (add.length) writeFileSync(ignore, `${text.replace(/\n?$/, text ? '\n' : '')}${add.join('\n')}\n`);
  if (!tryGit(appPath, ['rev-parse', '--verify', '-q', 'HEAD'])) {
    stage(appPath);
    git(appPath, ['commit', '--no-verify', '--allow-empty', '-qm', 'chore: initial commit']);
  }
}

/** The branch the app folder is on (main, master, …). */
export const mainBranch = (appPath: string): string =>
  tryGit(appPath, ['symbolic-ref', '--short', 'HEAD']) ??
  tryGit(appPath, ['rev-parse', '--abbrev-ref', 'HEAD']) ??
  'main';

/** Commits everything in a folder except Shipwright's files. Returns the new commit, or null if nothing changed. */
export function commitAll(cwd: string, message: string): string | null {
  stage(cwd);
  if (!tryGit(cwd, ['diff', '--cached', '--name-only'])) return null;
  git(cwd, ['commit', '--no-verify', '-qm', message]);
  return git(cwd, ['rev-parse', 'HEAD']);
}

/**
 * The module's worktree, created from the main branch if it isn't there. `fresh` resets the branch to main
 * first (a later round of fixes starts from what was merged). Uncommitted work in the app folder is committed
 * first, so the worktree starts from the app as it is.
 */
export function ensureWorktree(appPath: string, module: string, fresh = false): string {
  const path = worktreePath(appPath, module);
  if (existsSync(join(path, '.git')) && !fresh) return path;
  ensureRepo(appPath);
  // Branch from what is in the app folder now (the foundation, docs, designs), not the last commit.
  commitAll(appPath, 'chore: checkpoint');
  if (existsSync(path)) removeWorktree(appPath, module);
  mkdirSync(join(appPath, '.shipwright', 'worktrees'), { recursive: true });
  tryGit(appPath, ['worktree', 'prune']);
  git(appPath, ['worktree', 'add', '-q', '-B', branchOf(module), path, mainBranch(appPath)]);
  return path;
}

export function removeWorktree(appPath: string, module: string): void {
  const path = worktreePath(appPath, module);
  tryGit(appPath, ['worktree', 'remove', '--force', path]);
  tryGit(appPath, ['worktree', 'prune']);
}

export type MergeResult = { ok: true; commit: string } | { ok: false; conflicts: string[]; message: string };

/**
 * Merges the module branch into the main branch in the app folder. Uncommitted work in the app folder
 * (docs written by agents) is committed first. A conflict is aborted, so main is never left half-merged.
 */
export function mergeModule(appPath: string, module: string): MergeResult {
  ensureRepo(appPath);
  const wt = worktreePath(appPath, module);
  if (existsSync(join(wt, '.git'))) commitAll(wt, `chore(${module}): work in progress`);
  commitAll(appPath, 'chore: checkpoint before merging');
  try {
    git(appPath, ['merge', '--no-ff', '--no-verify', '-m', `Merge module ${module}`, branchOf(module)]);
    return { ok: true, commit: git(appPath, ['rev-parse', 'HEAD']) };
  } catch (e) {
    const conflicts = (tryGit(appPath, ['diff', '--name-only', '--diff-filter=U']) ?? '').split('\n').filter(Boolean);
    tryGit(appPath, ['merge', '--abort']);
    const err = e as { stdout?: string; stderr?: string; message: string };
    return { ok: false, conflicts, message: `${err.stdout ?? ''}${err.stderr ?? ''}`.trim() || err.message };
  }
}

/**
 * Merges the main branch into a module's branch, in its worktree (parallel lanes: the modules it uses merged after it
 * branched). A conflict is left in place for the developer to resolve, and reported with its files.
 */
export function syncWithMain(appPath: string, module: string): MergeResult {
  const wt = worktreePath(appPath, module);
  if (!existsSync(join(wt, '.git'))) return { ok: true, commit: '' };
  if ((tryGit(wt, ['diff', '--name-only', '--diff-filter=U']) ?? '').trim())
    return {
      ok: false,
      conflicts: (tryGit(wt, ['diff', '--name-only', '--diff-filter=U']) ?? '').split('\n').filter(Boolean),
      message: 'unresolved conflicts',
    };
  commitAll(wt, `chore(${module}): work in progress`);
  try {
    git(wt, [
      'merge',
      '--no-ff',
      '--no-verify',
      '-m',
      `Sync ${mainBranch(appPath)} into ${branchOf(module)}`,
      mainBranch(appPath),
    ]);
    return { ok: true, commit: git(wt, ['rev-parse', 'HEAD']) };
  } catch (e) {
    const conflicts = (tryGit(wt, ['diff', '--name-only', '--diff-filter=U']) ?? '').split('\n').filter(Boolean);
    const err = e as { stdout?: string; stderr?: string; message: string };
    return { ok: false, conflicts, message: `${err.stdout ?? ''}${err.stderr ?? ''}`.trim() || err.message };
  }
}
