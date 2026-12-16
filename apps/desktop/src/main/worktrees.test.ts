import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { commitAll, ensureRepo, ensureWorktree, git, mainBranch, mergeModule, removeWorktree } from './worktrees';

const app = () => {
  const dir = mkdtempSync(join(tmpdir(), 'wt-'));
  mkdirSync(join(dir, 'lib'), { recursive: true });
  writeFileSync(join(dir, 'lib', 'main.dart'), 'void main() {}\n');
  return dir;
};

describe('module worktrees (real git)', () => {
  it('turns a plain folder into a repo with an initial commit and keeps .shipwright out', () => {
    const dir = app();
    mkdirSync(join(dir, '.shipwright'), { recursive: true });
    writeFileSync(join(dir, '.shipwright', 'progress.md'), 'x');
    ensureRepo(dir);
    expect(git(dir, ['log', '--oneline'])).toMatch(/initial commit/i);
    expect(readFileSync(join(dir, '.gitignore'), 'utf8')).toContain('.shipwright/');
    expect(git(dir, ['ls-files'])).not.toContain('.shipwright');
    ensureRepo(dir); // idempotent
    expect(git(dir, ['log', '--oneline']).split('\n')).toHaveLength(1);
  });

  it('develops a module on its own branch and merges it back, then removes the worktree', () => {
    const dir = app();
    const wt = ensureWorktree(dir, 'auth');
    expect(wt).toBe(join(dir, '.shipwright', 'worktrees', 'auth'));
    expect(git(wt, ['rev-parse', '--abbrev-ref', 'HEAD'])).toBe('module/auth');
    writeFileSync(join(wt, 'lib', 'auth.dart'), 'class Auth {}\n');
    const r = mergeModule(dir, 'auth'); // commits the worktree's work first
    expect(r.ok).toBe(true);
    expect(existsSync(join(dir, 'lib', 'auth.dart'))).toBe(true);
    expect(git(dir, ['log', '-1', '--format=%s'])).toBe('Merge module auth');
    removeWorktree(dir, 'auth');
    expect(existsSync(wt)).toBe(false);
  });

  it('aborts a conflicting merge, leaving main clean, and reports the files', () => {
    const dir = app();
    const a = ensureWorktree(dir, 'a');
    const b = ensureWorktree(dir, 'b');
    writeFileSync(join(a, 'lib', 'main.dart'), 'void main() { a(); }\n');
    writeFileSync(join(b, 'lib', 'main.dart'), 'void main() { b(); }\n');
    expect(mergeModule(dir, 'a').ok).toBe(true);
    const r = mergeModule(dir, 'b');
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.conflicts).toEqual(['lib/main.dart']);
    expect(git(dir, ['status', '--porcelain'])).toBe('');
    expect(readFileSync(join(dir, 'lib', 'main.dart'), 'utf8')).toContain('a();');
    // A merge-fix in the worktree (here: keep b's side) lets it merge.
    git(b, ['merge', '-s', 'ours', '-m', 'merge main', mainBranch(dir)]);
    expect(mergeModule(dir, 'b').ok).toBe(true);
  });

  it('starts a fresh worktree from main for a later round, and commits only code', () => {
    const dir = app();
    const wt = ensureWorktree(dir, 'feed');
    writeFileSync(join(wt, 'lib', 'feed.dart'), 'x\n');
    mkdirSync(join(wt, '.claude'), { recursive: true });
    writeFileSync(join(wt, '.claude', 'skill.md'), 'x');
    expect(commitAll(wt, 'feed')).toMatch(/^[0-9a-f]{40}$/);
    expect(git(wt, ['ls-files'])).not.toContain('.claude');
    expect(commitAll(wt, 'nothing')).toBeNull();
    mergeModule(dir, 'feed');
    writeFileSync(join(dir, 'lib', 'later.dart'), 'y\n');
    const again = ensureWorktree(dir, 'feed', true); // main's uncommitted work is checkpointed first
    expect(existsSync(join(again, 'lib', 'later.dart'))).toBe(true);
  });
});
