import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  commitDetail,
  diffFile,
  hasCode,
  isHidden,
  listDir,
  listRoots,
  log,
  parseNameStatus,
  parsePorcelain,
  parseWorktreeList,
  readFile,
  resolveIn,
  rootPath,
  searchFiles,
  status,
  watchRoot,
} from './workspace';
import { commitAll, ensureRepo, ensureWorktree, git } from './worktrees';

/** A small Flutter-looking app in a real git repo. */
const app = () => {
  const dir = mkdtempSync(join(tmpdir(), 'ws-'));
  mkdirSync(join(dir, 'lib', 'src'), { recursive: true });
  mkdirSync(join(dir, 'build', 'app'), { recursive: true });
  mkdirSync(join(dir, '.dart_tool'), { recursive: true });
  mkdirSync(join(dir, 'docs'), { recursive: true });
  writeFileSync(join(dir, 'pubspec.yaml'), 'name: leaf\n');
  writeFileSync(join(dir, 'lib', 'main.dart'), 'void main() {}\n');
  writeFileSync(join(dir, 'lib', 'src', 'app.dart'), 'class App {}\n');
  writeFileSync(join(dir, 'build', 'app', 'out.txt'), 'x');
  writeFileSync(join(dir, '.dart_tool', 'cache'), 'x');
  writeFileSync(join(dir, 'docs', '03-prd.md'), '# PRD\n');
  writeFileSync(join(dir, '.gitignore'), 'build/\n.dart_tool/\n');
  ensureRepo(dir);
  return dir;
};

describe('workspace parsing', () => {
  it('parses git worktree list --porcelain', () => {
    const list = parseWorktreeList(
      [
        'worktree /a/app',
        'HEAD 1111111111111111111111111111111111111111',
        'branch refs/heads/main',
        '',
        'worktree /a/app/.shipwright/worktrees/auth',
        'HEAD 2222222222222222222222222222222222222222',
        'branch refs/heads/module/auth',
        '',
        'worktree /a/app/.shipwright/worktrees/old',
        'HEAD 3333333333333333333333333333333333333333',
        'detached',
        'prunable gitdir file points to non-existent location',
        '',
      ].join('\n'),
    );
    expect(list).toEqual([
      { path: '/a/app', head: '1'.repeat(40), branch: 'main', detached: false, prunable: false },
      {
        path: '/a/app/.shipwright/worktrees/auth',
        head: '2'.repeat(40),
        branch: 'module/auth',
        detached: false,
        prunable: false,
      },
      { path: '/a/app/.shipwright/worktrees/old', head: '3'.repeat(40), branch: null, detached: true, prunable: true },
    ]);
  });

  it('parses git status --porcelain -z, renames included', () => {
    const z = [
      ' M lib/main.dart',
      'A  lib/new.dart',
      ' D lib/gone.dart',
      '?? notes.txt',
      'R  lib/b.dart',
      'lib/a.dart',
      'MM pubspec.yaml',
      'AD lib/tmp.dart',
      '',
    ].join('\0');
    expect(parsePorcelain(z)).toEqual([
      { path: 'lib/main.dart', status: 'M' },
      { path: 'lib/new.dart', status: 'A' },
      { path: 'lib/gone.dart', status: 'D' },
      { path: 'notes.txt', status: '?' },
      { path: 'lib/b.dart', status: 'A', from: 'lib/a.dart' },
      { path: 'pubspec.yaml', status: 'M' },
      { path: 'lib/tmp.dart', status: 'A' },
    ]);
  });

  it('parses --name-status', () => {
    expect(parseNameStatus('M\tlib/a.dart\nR087\tlib/old.dart\tlib/new.dart\nD\tx\n')).toEqual([
      { status: 'M', path: 'lib/a.dart' },
      { status: 'R', path: 'lib/new.dart', from: 'lib/old.dart' },
      { status: 'D', path: 'x' },
    ]);
  });

  it('hides git internals, build output and the worktrees folder', () => {
    expect(isHidden('.git/config')).toBe(true);
    expect(isHidden('.git')).toBe(true);
    expect(isHidden('build/app/out.txt')).toBe(true);
    expect(isHidden('build', true)).toBe(true);
    expect(isHidden('android/app/build/x.apk')).toBe(true);
    expect(isHidden('ios/Pods/x.h')).toBe(true);
    expect(isHidden('node_modules', true)).toBe(true);
    expect(isHidden('.shipwright/worktrees/auth/lib/a.dart')).toBe(true);
    expect(isHidden('.shipwright/logs/x.log')).toBe(false);
    expect(isHidden('lib/build.dart')).toBe(false);
    expect(isHidden('lib/main.dart')).toBe(false);
  });
});

describe('workspace (real git)', () => {
  it('lists main and every module worktree with branch, ahead count and changes', () => {
    const dir = app();
    const wt = ensureWorktree(dir, 'auth');
    writeFileSync(join(wt, 'lib', 'auth.dart'), 'class Auth {}\n');
    commitAll(wt, 'auth: sign in');
    writeFileSync(join(wt, 'lib', 'main.dart'), 'void main() { auth(); }\n');
    const roots = listRoots(dir);
    expect(roots.map((r) => r.id)).toEqual(['main', 'auth']);
    expect(roots[0]).toMatchObject({ module: null, branch: 'main', rel: '', ahead: 0, changed: 0 });
    expect(roots[1]).toMatchObject({
      module: 'auth',
      branch: 'module/auth',
      rel: '.shipwright/worktrees/auth',
      ahead: 1,
      changed: 1,
    });
    expect(rootPath(dir, 'auth')).toBe(wt);
    expect(() => rootPath(dir, '../etc')).toThrow();
    expect(() => rootPath(dir, 'nope')).toThrow();
    expect(hasCode(dir, roots)).toBe(true);
  });

  it('works on a folder that is not a repo yet', () => {
    const dir = mkdtempSync(join(tmpdir(), 'ws-plain-'));
    mkdirSync(join(dir, 'docs'));
    const roots = listRoots(dir);
    expect(roots).toHaveLength(1);
    expect(roots[0]).toMatchObject({ id: 'main', branch: null, changed: 0 });
    expect(hasCode(dir, roots)).toBe(false);
    expect(log(dir, 'main').commits).toEqual([]);
  });

  it('refuses paths that leave the root, through .. or a symlink', () => {
    const dir = app();
    const outside = mkdtempSync(join(tmpdir(), 'ws-out-'));
    writeFileSync(join(outside, 'secret.txt'), 'secret');
    symlinkSync(outside, join(dir, 'escape'));
    symlinkSync(join(outside, 'secret.txt'), join(dir, 'lib', 'secret.txt'));
    symlinkSync(join(dir, 'lib', 'main.dart'), join(dir, 'inside.dart'));
    expect(() => resolveIn(dir, '../x')).toThrow(/outside/);
    expect(() => resolveIn(dir, 'lib/../../x')).toThrow(/outside/);
    expect(() => resolveIn(dir, '/etc/passwd')).toThrow(/relative/);
    expect(() => resolveIn(dir, 'escape/secret.txt')).toThrow(/outside/);
    expect(() => resolveIn(dir, 'lib/secret.txt')).toThrow(/outside/);
    expect(() => listDir(dir, 'escape')).toThrow(/outside/);
    expect(readFile(dir, 'escape/secret.txt').kind).toBe('outside');
    expect(readFile(dir, '../../etc/passwd').kind).toBe('outside');
    expect(readFile(dir, 'inside.dart')).toMatchObject({ kind: 'text', text: 'void main() {}\n' });
    // A link that stays inside is fine; one that leaves is listed but marked.
    const top = listDir(dir, '');
    expect(top.find((e) => e.name === 'escape')).toMatchObject({ link: true, outside: true, dir: true });
    expect(top.find((e) => e.name === 'inside.dart')).toMatchObject({ link: true, outside: false });
    // A worktree root can't reach the app folder above it.
    const wt = ensureWorktree(dir, 'auth');
    expect(() => resolveIn(wt, '../../../pubspec.yaml')).toThrow(/outside/);
  });

  it('lists one folder at a time, hiding build output, with .shipwright last', () => {
    const dir = app();
    mkdirSync(join(dir, '.shipwright', 'logs'), { recursive: true });
    ensureWorktree(dir, 'auth');
    const top = listDir(dir, '');
    const names = top.map((e) => e.name);
    expect(names).toEqual(['docs', 'lib', '.gitignore', 'pubspec.yaml', '.shipwright']);
    expect(listDir(dir, 'lib').map((e) => [e.name, e.dir])).toEqual([
      ['src', true],
      ['main.dart', false],
    ]);
    expect(listDir(dir, '.shipwright').map((e) => e.name)).not.toContain('worktrees');
    expect(listDir(dir, 'build')).toEqual([]);
    expect(searchFiles(dir, 'app')).toEqual(['lib/src/app.dart']);
    expect(searchFiles(dir, 'lib/src')).toEqual(['lib/src/app.dart']);
    expect(searchFiles(dir, 'out.txt')).toEqual([]);
  });

  it('reports status and diffs: against HEAD in main, against the branch point in a worktree', () => {
    const dir = app();
    writeFileSync(join(dir, 'lib', 'main.dart'), 'void main() { run(); }\n');
    writeFileSync(join(dir, 'lib', 'new.dart'), 'class New {}\n');
    rmSync(join(dir, 'lib', 'src', 'app.dart'));
    writeFileSync(join(dir, 'build', 'app', 'out.txt'), 'changed');
    expect(status(dir).sort((a, b) => a.path.localeCompare(b.path))).toEqual([
      { path: 'lib/main.dart', status: 'M' },
      { path: 'lib/new.dart', status: '?' },
      { path: 'lib/src/app.dart', status: 'D' },
    ]);
    const d = diffFile(dir, 'main', 'lib/main.dart');
    expect(d.base).toBe('HEAD');
    expect(d.text).toContain('-void main() {}');
    expect(d.text).toContain('+void main() { run(); }');
    expect(diffFile(dir, 'main', 'lib/new.dart').text).toContain('+class New {}');
    expect(diffFile(dir, 'main', 'lib/src/app.dart').text).toContain('-class App {}');
    expect(readFile(dir, 'lib/src/app.dart').kind).toBe('missing');
    commitAll(dir, 'main work');

    const wt = ensureWorktree(dir, 'auth');
    writeFileSync(join(wt, 'lib', 'main.dart'), 'void main() { auth(); }\n');
    commitAll(wt, 'auth: wire');
    writeFileSync(join(wt, 'lib', 'auth.dart'), 'class Auth {}\n');
    const wd = diffFile(dir, 'auth', 'lib/main.dart');
    expect(wd.base).toBe('main');
    expect(wd.text).toContain('+void main() { auth(); }');
    expect(diffFile(dir, 'auth', 'lib/auth.dart').text).toContain('+class Auth {}');
    expect(() => diffFile(dir, 'auth', '../../../../etc/passwd')).toThrow();
  });

  it('reads text, large text, images and binaries', () => {
    const dir = app();
    const big = Array.from({ length: 60_000 }, (_, i) => `line ${i} ${'x'.repeat(20)}`).join('\n');
    writeFileSync(join(dir, 'big.txt'), big);
    writeFileSync(join(dir, 'logo.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 0, 0, 0]));
    writeFileSync(join(dir, 'app.so'), Buffer.from([1, 2, 0, 3]));
    const t = readFile(dir, 'big.txt');
    expect(t.kind).toBe('text');
    if (t.kind === 'text') {
      expect(t.truncated).toBe(true);
      expect(t.lines).toBe(2000);
      expect(t.text.startsWith('line 0 ')).toBe(true);
    }
    const img = readFile(dir, 'logo.png');
    expect(img).toMatchObject({ kind: 'image', mime: 'image/png', size: 8 });
    if (img.kind === 'image') expect(img.dataUrl).toMatch(/^data:image\/png;base64,/);
    expect(readFile(dir, 'app.so')).toMatchObject({ kind: 'binary', size: 4 });
    expect(readFile(dir, 'lib').kind).toBe('outside');
    expect(readFile(dir, '.git/config').kind).toBe('outside');
  });

  it('lists commits and shows one commit with its files and patch', () => {
    const dir = app();
    const wt = ensureWorktree(dir, 'auth');
    writeFileSync(join(wt, 'lib', 'auth.dart'), 'class Auth {}\n');
    writeFileSync(join(wt, 'lib', 'main.dart'), 'void main() { auth(); }\n');
    const hash = commitAll(wt, 'auth: sign in')!;
    const l = log(dir, 'auth');
    expect(l.branch).toBe('module/auth');
    expect(l.commits[0]).toMatchObject({ hash, subject: 'auth: sign in', author: 'Shipwright', branchOnly: true });
    expect(l.commits.at(-1)?.branchOnly).toBe(false);
    expect(log(dir, 'main').commits.every((c) => !c.branchOnly)).toBe(true);
    const c = commitDetail(dir, 'auth', hash.slice(0, 7));
    expect(c.files).toEqual([
      { status: 'A', path: 'lib/auth.dart' },
      { status: 'M', path: 'lib/main.dart' },
    ]);
    expect(c.text).toContain('+class Auth {}');
    // The first commit has no parent.
    const first = l.commits.at(-1)!;
    expect(commitDetail(dir, 'main', first.hash).files.length).toBeGreaterThan(0);
    expect(() => commitDetail(dir, 'main', 'HEAD; rm -rf /')).toThrow(/hash/);
    expect(git(dir, ['rev-parse', '--abbrev-ref', 'HEAD'])).toBe('main');
  });

  it('watches the root and reports changed files, debounced, skipping build output', async () => {
    const dir = app();
    const seen: string[][] = [];
    const stop = watchRoot(dir, (p) => seen.push(p), 80);
    try {
      writeFileSync(join(dir, 'build', 'app', 'out.txt'), 'y');
      await new Promise((r) => setTimeout(r, 200));
      expect(seen).toEqual([]);
      writeFileSync(join(dir, 'lib', 'main.dart'), 'void main() { 1; }\n');
      writeFileSync(join(dir, 'lib', 'src', 'app.dart'), 'class App { }\n');
      await new Promise((r) => setTimeout(r, 300));
      expect(seen).toHaveLength(1);
      expect(seen[0]).toEqual(expect.arrayContaining(['lib/main.dart', 'lib/src/app.dart']));
      // New folders are watched as they appear.
      mkdirSync(join(dir, 'lib', 'features'));
      await new Promise((r) => setTimeout(r, 200));
      writeFileSync(join(dir, 'lib', 'features', 'home.dart'), 'class Home {}\n');
      await new Promise((r) => setTimeout(r, 300));
      expect(seen.flat()).toContain('lib/features/home.dart');
    } finally {
      stop();
    }
  });
});
