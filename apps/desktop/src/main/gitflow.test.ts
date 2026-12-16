import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  branchKind,
  bumpFor,
  changelogSection,
  conventionalMessage,
  DEFAULT_BRANCHES,
  ensureEnvIgnored,
  environments,
  INITIAL_VERSION,
  nextVersion,
  parseConventional,
  prependChangelog,
  pushGuard,
  readVersionFiles,
  remoteBranchOf,
  repoNameFor,
  secretsInDiff,
  stepCommitMessage,
  writeEnvironmentsDoc,
  writeVersionFiles,
} from './gitflow';

const tmp = () => mkdtempSync(join(tmpdir(), 'sw-gitflow-'));

describe('branch model', () => {
  it('badges branches by environment and maps module branches to feature/<module>', () => {
    expect(branchKind('main')).toBe('production');
    expect(branchKind('develop')).toBe('development');
    expect(branchKind('feature/auth')).toBe('feature');
    expect(branchKind('module/auth')).toBe('feature');
    expect(branchKind('release/1.2.0')).toBe('release');
    expect(branchKind('hotfix/crash')).toBe('hotfix');
    expect(branchKind('master')).toBe('other');
    expect(remoteBranchOf('module/auth')).toBe('feature/auth');
    expect(remoteBranchOf('develop')).toBe('develop');
    const custom = { ...DEFAULT_BRANCHES, production: 'prod', development: 'dev', feature: 'feat/' };
    expect(branchKind('prod', custom)).toBe('production');
    expect(remoteBranchOf('module/feed', custom)).toBe('feat/feed');
  });

  it('names repos from the pattern', () => {
    const app = { id: 'app_ab12', name: 'Split Nest!', path: '/apps/splitnest' };
    expect(repoNameFor('{slug}', app)).toBe('splitnest');
    expect(repoNameFor('{name}-mobile', app)).toBe('split-nest-mobile');
    expect(repoNameFor('acme-{slug}-{id}', app)).toBe('acme-splitnest-ab12');
  });
});

describe('conventional commits', () => {
  it('builds type(scope): subject with the Shipwright co-author trailer', () => {
    const m = conventionalMessage({ type: 'feat', scope: 'Auth Flow', subject: 'Add sign in.', role: 'mobile-dev' });
    expect(m).toBe(
      'feat(auth-flow): add sign in\n\nCo-Authored-By: Shipwright mobile-dev <shipwright+mobile-dev@localhost>',
    );
    expect(conventionalMessage({ type: 'fix', subject: 'crash', breaking: true })).toBe('fix!: crash');
  });

  it('parses subjects and maps pipeline steps to commit types', () => {
    expect(parseConventional('feat(auth)!: sign in')).toEqual({
      type: 'feat',
      scope: 'auth',
      breaking: true,
      subject: 'sign in',
    });
    expect(parseConventional('Merge module auth')).toBeNull();
    const head = (s: Parameters<typeof stepCommitMessage>[0]) => stepCommitMessage(s).split('\n')[0];
    expect(head({ id: 'dev:auth', title: 'Build · Develop · auth', role: 'mobile-dev', module: 'auth' })).toBe(
      'feat(auth): build the auth module',
    );
    expect(head({ id: 'dev:auth', title: 'Build · Debug · auth', role: 'debugger', module: 'auth' })).toBe(
      'fix(auth): fix the bugs found in auth',
    );
    expect(head({ id: 'tests:feed', title: 'Build · Tests · feed', role: 'qa', module: 'feed' })).toBe(
      'test(feed): add tests for feed',
    );
    expect(stepCommitMessage({ id: 'review:feed', title: 'x', role: 'reviewer', module: 'feed' })).toContain(
      'Co-Authored-By: Shipwright reviewer',
    );
  });
});

describe('versions', () => {
  it('bumps from conventional commits (0.x stays below 1.0 on breaking changes)', () => {
    expect(bumpFor(['fix: a', 'chore: b'], '0.1.0')).toBe('patch');
    expect(bumpFor(['feat(auth): a', 'fix: b'], '0.1.0')).toBe('minor');
    expect(bumpFor(['feat!: a'], '0.3.0')).toBe('minor');
    expect(bumpFor(['feat!: a'], '1.3.0')).toBe('major');
    // The first release ships 0.1.0 as it is; after a release the commits decide and the build goes up.
    expect(nextVersion(INITIAL_VERSION, ['feat: x'])).toEqual({ version: '0.1.0', build: 1 });
    expect(nextVersion({ version: '0.1.0', build: 1, released: '2026-01-01' }, ['feat: x'])).toEqual({
      version: '0.2.0',
      build: 2,
    });
    expect(nextVersion({ version: '0.2.0', build: 4, released: '2026-01-01' }, ['fix: x'])).toEqual({
      version: '0.2.1',
      build: 5,
    });
    expect(nextVersion({ version: '0.2.0', build: 4, released: '2026-01-01' }, [], 'major')).toEqual({
      version: '1.0.0',
      build: 5,
    });
  });

  it('writes pubspec.yaml, Expo app.json and backend package.json', () => {
    const d = tmp();
    writeFileSync(
      join(d, 'pubspec.yaml'),
      'name: leaf\ndescription: Leaf app\nversion: 1.0.0+1\n\nenvironment:\n  sdk: ">=3.0.0"\n',
    );
    writeFileSync(
      join(d, 'app.json'),
      JSON.stringify({ expo: { name: 'Leaf', version: '1.0.0', ios: { bundleIdentifier: 'x' } } }, null, 2),
    );
    mkdirSync(join(d, 'backend'));
    writeFileSync(
      join(d, 'backend', 'package.json'),
      JSON.stringify({ name: 'leaf-api', private: true, scripts: {} }, null, 2),
    );
    mkdirSync(join(d, 'node_modules', 'x'), { recursive: true });
    writeFileSync(join(d, 'node_modules', 'x', 'package.json'), '{"name":"x","version":"9.9.9"}');
    const changed = writeVersionFiles(d, '0.2.0', 7);
    expect(changed.sort()).toEqual(['app.json', 'backend/package.json', 'pubspec.yaml']);
    expect(readFileSync(join(d, 'pubspec.yaml'), 'utf8')).toContain('version: 0.2.0+7\n');
    const app = JSON.parse(readFileSync(join(d, 'app.json'), 'utf8'));
    expect(app.expo).toMatchObject({
      version: '0.2.0',
      ios: { buildNumber: '7', bundleIdentifier: 'x' },
      android: { versionCode: 7 },
    });
    const pkg = JSON.parse(readFileSync(join(d, 'backend', 'package.json'), 'utf8'));
    expect(Object.keys(pkg)).toEqual(['name', 'version', 'private', 'scripts']);
    expect(pkg.version).toBe('0.2.0');
    expect(readFileSync(join(d, 'node_modules', 'x', 'package.json'), 'utf8')).toContain('9.9.9');
    expect(readVersionFiles(d)).toContainEqual({ file: 'pubspec.yaml', version: '0.2.0+7' });
    // A pubspec without a version line gets one under the description.
    const e = tmp();
    writeFileSync(join(e, 'pubspec.yaml'), 'name: a\ndescription: b\n');
    writeVersionFiles(e, '0.1.0', 1);
    expect(readFileSync(join(e, 'pubspec.yaml'), 'utf8')).toBe('name: a\ndescription: b\nversion: 0.1.0+1\n');
  });

  it('writes CHANGELOG.md from conventional commits, newest first', () => {
    const d = tmp();
    const s1 = changelogSection('0.1.0', '2026-12-01', [
      'feat(auth): sign in',
      'fix(auth): crash on logout',
      'Merge module auth',
      'chore(release): v0.1.0',
    ]);
    expect(s1).toContain('## v0.1.0 (2026-12-01)');
    expect(s1).toContain('### Features\n- **auth:** sign in');
    expect(s1).toContain('### Fixes\n- **auth:** crash on logout');
    expect(s1).not.toContain('release');
    prependChangelog(d, s1);
    prependChangelog(d, changelogSection('0.2.0', '2026-12-09', ['feat(feed)!: new feed']));
    const text = readFileSync(join(d, 'CHANGELOG.md'), 'utf8');
    expect(text.startsWith('# Changelog')).toBe(true);
    expect(text.indexOf('v0.2.0')).toBeLessThan(text.indexOf('v0.1.0'));
    expect(text).toContain('### Breaking changes\n- new feed');
  });
});

describe('environments', () => {
  it('records the mapping in docs/04-architecture.md once and keeps .env files out of git', () => {
    const d = tmp();
    mkdirSync(join(d, 'docs'));
    writeFileSync(join(d, 'docs', '04-architecture.md'), '# Architecture\n\n## Data\nTables.\n');
    const envs = environments(DEFAULT_BRANCHES, 'supabase');
    expect(envs.map((e) => [e.name, e.branch, e.envFile])).toEqual([
      ['development', 'develop', '.env.development'],
      ['production', 'main', '.env.production'],
    ]);
    expect(writeEnvironmentsDoc(d, DEFAULT_BRANCHES, envs)).toBe(true);
    expect(writeEnvironmentsDoc(d, DEFAULT_BRANCHES, envs)).toBe(false);
    const doc = readFileSync(join(d, 'docs', '04-architecture.md'), 'utf8');
    expect(doc.match(/## Environments and branches/g)).toHaveLength(1);
    expect(doc).toContain('| production | `main` | `.env.production` (not committed)');
    writeFileSync(join(d, '.gitignore'), 'build/\n.env\n');
    expect(ensureEnvIgnored(d)).toBe(true);
    expect(readFileSync(join(d, '.gitignore'), 'utf8')).toBe('build/\n.env\n.env.*\n!.env.example\n');
    expect(ensureEnvIgnored(d)).toBe(false);
  });
});

describe('push guard', () => {
  const base = { appId: 'app_x', held: false, model: DEFAULT_BRANCHES, remoteHas: true };
  it('pushes develop and feature branches, never production after the first push', () => {
    expect(pushGuard({ ...base, branch: 'develop' })).toEqual({ ok: true });
    expect(pushGuard({ ...base, branch: 'feature/auth' })).toEqual({ ok: true });
    expect(pushGuard({ ...base, branch: 'main' })).toMatchObject({
      ok: false,
      reason: expect.stringContaining('production'),
    });
    expect(pushGuard({ ...base, branch: 'main', remoteHas: false })).toEqual({ ok: true });
  });
  it('skips held apps (and LeafDoc always)', () => {
    expect(pushGuard({ ...base, branch: 'develop', held: true })).toMatchObject({
      ok: false,
      reason: expect.stringContaining('hold'),
    });
    expect(pushGuard({ ...base, appId: 'app_9f2bf87b2bd1', branch: 'develop' })).toMatchObject({ ok: false });
  });
  it('flags secrets in what a push would send', () => {
    const diff = [
      'diff --git a/lib/config.dart b/lib/config.dart',
      'new file mode 100644',
      '+++ b/lib/config.dart',
      "+const apiKey = 'sk_live_51HxYzAbCdEfGhIjKlMnOpQrStUv';",
      'diff --git a/android/app/upload.jks b/android/app/upload.jks',
      'Binary files /dev/null and b/android/app/upload.jks differ',
      'diff --git a/.env.example b/.env.example',
      '+SUPABASE_URL=',
      'diff --git a/lib/old.dart b/lib/old.dart',
      'deleted file mode 100644',
      "-const token = 'sk_live_51HxYzAbCdEfGhIjKlMnOpQrStUv';",
      'diff --git a/lib/main.dart b/lib/main.dart',
      '+void main() => runApp(const App());',
    ].join('\n');
    expect(secretsInDiff(diff)).toEqual([
      { file: 'lib/config.dart', kind: expect.any(String) },
      { file: 'android/app/upload.jks', kind: 'key file' },
    ]);
  });
});
