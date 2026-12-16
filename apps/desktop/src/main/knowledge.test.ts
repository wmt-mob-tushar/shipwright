import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { createKnowledge, intakeCategory, kindsIn, normaliseKind } from './knowledge';
import { docPathsIn, expandPaths, hashInputs, hashOutputs, sameOutputs, treeKey } from './stepcache';

const tmp = (p = 'kn-') => mkdtempSync(join(tmpdir(), p));
const write = (root: string, rel: string, text: string) => {
  mkdirSync(join(root, rel, '..'), { recursive: true });
  writeFileSync(join(root, rel), text);
};

function appWith(contract: string, id = 'login') {
  const dir = tmp('app-');
  write(dir, `docs/05-modules/${id}.md`, contract);
  write(dir, 'docs/00-intake.md', '---\ncategory: Habit tracker\n---\n# x\n');
  return dir;
}

describe('module kinds', () => {
  it('normalises synonyms to one kind, else keeps the id', () => {
    expect(normaliseKind('login')).toBe('auth');
    expect(normaliseKind('sign-in')).toBe('auth');
    expect(normaliseKind('auth')).toBe('auth');
    expect(normaliseKind('subscription')).toBe('paywall');
    expect(normaliseKind('billing')).toBe('paywall');
    expect(normaliseKind('onboarding')).toBe('onboarding');
    expect(normaliseKind('push-reminders')).toBe('notifications');
    expect(normaliseKind('garden', 'Plant search')).toBe('search');
    expect(normaliseKind('Garden_Beds')).toBe('garden-beds');
    expect(kindsIn('Modules: login, paywall, settings, garden')).toEqual(['auth', 'paywall', 'settings']);
  });

  it('reads the intake category from front matter or a Category line', () => {
    expect(intakeCategory(appWith('# x'))).toBe('Habit tracker');
    const d = tmp();
    write(d, 'docs/00-intake.md', '# App\n\n**Idea.** x\n\n**Category.** Expense splitting\n');
    expect(intakeCategory(d)).toBe('Expense splitting');
    expect(intakeCategory(tmp())).toBeNull();
  });
});

describe('shared knowledge', () => {
  const contract = `---\nid: login\nfiles: [lib/features/login/]\n---\n# Login\n\n## Scope\nEmail and Google sign-in.\n\n## Acceptance criteria\n- AC-login-01 sign in shows home\n- AC-login-02 wrong password shows error\n\n## Tables and endpoints used\n- supabase auth\n`;

  it('writes a blueprint and offers it (as a pointer and summary) to another app’s developer and tests', () => {
    const home = tmp('home-');
    const k = createKnowledge({ home, claudeSkillsDir: null });
    const a = appWith(contract);
    const file = k.writeBlueprint({
      appId: 'app_a',
      appName: 'Habitly',
      appPath: a,
      module: { id: 'login', file: 'docs/05-modules/login.md' },
      commit: 'abc1234def',
      stack: 'flutter · riverpod · supabase',
      failures: ['$ flutter test\nExpected: true\nActual: false\nerror: AuthState not found'],
      files: ['lib/features/login/login.dart', 'test/features/login/login_test.dart', '.shipwright/x'],
    });
    expect(file).toBe(join(home, 'shared', 'blueprints', 'auth', 'app_a.md'));
    const text = readFileSync(file, 'utf8');
    expect(text).toContain('AC-login-02');
    expect(text).toContain('- lib/features/login/login.dart');
    expect(text).toContain('## Tests\n- test/features/login/login_test.dart');
    expect(text).toMatch(/Strike 1: .*AuthState not found/);
    expect(text).not.toContain('.shipwright/x');

    const b = appWith(contract.replace(/login/g, 'sign-in'), 'sign-in');
    const dev = k.sharedFor({
      role: 'mobile-dev',
      task: 'P5 Build · Develop · sign-in',
      appId: 'app_b',
      appPath: b,
      researchTtlDays: 30,
    });
    expect(dev.items.map((i) => i.type)).toEqual(['blueprint']);
    expect(dev.text).toMatch(/Adapt, do not copy blindly/);
    expect(dev.text).toContain(`pointer: ${file}`);
    expect(dev.text).toContain(`source: ${a}`);
    expect(dev.text).not.toContain('## Contract'); // a summary, never the whole file
    expect(dev.text.length).toBeLessThan(1500);
    const tests = k.sharedFor({
      role: 'qa-tests',
      task: 'P5 Build · Tests · sign-in',
      appId: 'app_b',
      appPath: b,
      researchTtlDays: 30,
    });
    expect(tests.text).toContain('test/features/login/login_test.dart');
    // The app's own blueprint is never offered back to it.
    expect(
      k.sharedFor({
        role: 'mobile-dev',
        task: 'P5 Build · Develop · login',
        appId: 'app_a',
        appPath: a,
        researchTtlDays: 30,
      }).items,
    ).toEqual([]);
  });

  it('keeps research per category for researchTtlDays', () => {
    const home = tmp('home-');
    let now = Date.parse('2026-12-01T10:00:00Z');
    const k = createKnowledge({ home, claudeSkillsDir: null, now: () => now });
    const a = appWith('# x');
    write(
      a,
      'docs/02-research/verdict.json',
      JSON.stringify({ verdict: 'go', score: 8, summary: 'ok', competitors: [{ app: 'Streaks' }] }),
    );
    expect(k.writeResearch({ appId: 'app_a', appName: 'A', appPath: a })?.category).toBe('Habit tracker');
    expect(k.research('habit tracker', 30, 'app_b')?.competitors).toEqual(['Streaks']);
    expect(k.research('habit tracker', 30, 'app_a')).toBeNull();
    now += 31 * 86_400_000;
    expect(k.research('habit tracker', 30, 'app_b')).toBeNull();
  });

  it('finds existing skills across the team library, the shared folder and a person’s skills', () => {
    const home = tmp('home-');
    const mine = tmp('skills-');
    write(
      mine,
      'flutter-testing/SKILL.md',
      '---\nname: flutter-testing\ndescription: Widget and golden tests for Flutter\n---\n',
    );
    write(
      home,
      'shared/skills/supabase-auth/SKILL.md',
      '---\nname: supabase-auth\ndescription: Supabase auth flows\n---\n',
    );
    const k = createKnowledge({
      home,
      claudeSkillsDir: mine,
      librarySkills: () => [{ name: 'bloc-state', description: 'BLoC per screen', path: '/lib/bloc/SKILL.md' }],
    });
    expect(k.findSkills('flutter widget tests').map((s) => [s.name, s.source])).toEqual([
      ['flutter-testing', 'claude'],
    ]);
    expect(k.findSkills('supabase auth login')[0]?.name).toBe('supabase-auth');
    expect(k.findSkills('bloc')[0]).toMatchObject({ name: 'bloc-state', source: 'library' });
    expect(k.findSkills('zzz')).toEqual([]);
  });
});

describe('step cache keys', () => {
  it('finds the docs a prompt reads and expands globs and folders', () => {
    const d = tmp();
    write(d, 'docs/05-modules/a.md', 'a');
    write(d, 'docs/05-modules/b.md', 'b');
    write(d, 'docs/03-prd.md', 'p');
    const paths = docPathsIn('Read docs/03-prd.md, docs/05-modules/*.md and docs/06-design/screens/<module>/.');
    expect(paths).toEqual(['docs/03-prd.md', 'docs/05-modules/*.md']);
    expect(expandPaths(d, paths)).toEqual(['docs/03-prd.md', 'docs/05-modules/a.md', 'docs/05-modules/b.md']);
    expect(expandPaths(d, ['docs/05-modules/'])).toEqual(['docs/05-modules/a.md', 'docs/05-modules/b.md']);
    // The step's own outputs are not inputs.
    expect(hashInputs(d, paths, ['docs/05-modules/']).map(([p]) => p)).toEqual(['docs/03-prd.md']);
    const out = hashOutputs(d, ['docs/03-prd.md']);
    expect(sameOutputs(out, hashOutputs(d, ['docs/03-prd.md']))).toBe(true);
    write(d, 'docs/03-prd.md', 'changed');
    expect(sameOutputs(out, hashOutputs(d, ['docs/03-prd.md']))).toBe(false);
    expect(sameOutputs(hashOutputs(d, ['nope.md']), hashOutputs(d, ['nope.md']))).toBe(false);
  });

  it('hashes the tree on disk (uncommitted and untracked too) without touching the index', () => {
    const d = tmp();
    execFileSync('git', ['init', '-q'], { cwd: d });
    write(d, '.gitignore', '.shipwright/\n');
    write(d, 'lib/a.dart', 'a');
    const t1 = treeKey(d);
    expect(t1).toMatch(/^[0-9a-f]{40}$/);
    write(d, '.shipwright/logs/x.log', 'log'); // Shipwright's own files never change the key
    write(d, '.claude/skills/x/SKILL.md', 'x');
    expect(treeKey(d)).toBe(t1);
    write(d, 'docs/notes.md', 'n');
    expect(treeKey(d)).not.toBe(t1);
    expect(treeKey(d, ['docs'])).toBe(t1);
    write(d, 'lib/a.dart', 'b');
    expect(treeKey(d)).not.toBe(t1);
    expect(execFileSync('git', ['status', '--porcelain'], { cwd: d, encoding: 'utf8' })).toContain('?? lib/');
    expect(treeKey(tmp())).toBeNull();
  });
});
