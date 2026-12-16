import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Store } from '@shipwright/store';
import { beforeEach, describe, expect, it } from 'vitest';
import { checksOf, commandLine, createGitHub, type Runner, spawnRunner } from './github';
import { commitAll, ensureRepo, forgetIdentities } from './worktrees';

/**
 * Source control with a fake `gh` (recorded commands, fixtures from e2e/fixtures/gh) and real git against a local
 * bare repo standing in for GitHub. Nothing here talks to GitHub.
 */
const FX = join(import.meta.dirname, '..', '..', 'e2e', 'fixtures', 'gh');
const fx = (f: string) => readFileSync(join(FX, f), 'utf8');
const sh = (cwd: string, ...args: string[]) =>
  execFileSync('git', ['-c', 'user.name=T', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', ...args], {
    cwd,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();

interface World {
  store: Store;
  appId: string;
  dir: string;
  bare: string;
  calls: string[];
  inputs: string[];
  gates: Record<string, string>;
  prState: string;
  gh: ReturnType<typeof createGitHub>;
}

function world(opts: { signedIn?: boolean; installed?: boolean } = {}): World {
  const root = mkdtempSync(join(tmpdir(), 'sw-gh-'));
  const store = new Store(join(root, 'db.sqlite'));
  const dir = join(root, 'leafcheck');
  mkdirSync(join(dir, 'docs'), { recursive: true });
  writeFileSync(join(dir, 'docs', '04-architecture.md'), '# Architecture\n\n## Data\nTables.\n');
  writeFileSync(join(dir, 'pubspec.yaml'), 'name: leafcheck\ndescription: Leaf\nversion: 1.0.0+1\n');
  writeFileSync(join(dir, '.gitignore'), '.shipwright/\n.env\n.env.*\n');
  execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: dir });
  ensureRepo(dir);
  const bare = join(root, 'remote.git');
  execFileSync('git', ['init', '-q', '--bare', bare]);
  const app = store.registerApp({ name: 'LeafCheck', path: dir });
  const w = {
    store,
    appId: app.id,
    dir,
    bare,
    calls: [] as string[],
    inputs: [] as string[],
    gates: {} as Record<string, string>,
    prState: 'OPEN',
  } as World;
  const ok = (stdout = '') => ({ code: 0, stdout, stderr: '' });
  const ghFake = (args: string[], o: { cwd?: string; input?: string }) => {
    const a = args.join(' ');
    if (opts.installed === false) return { code: 127, stdout: '', stderr: 'spawn gh ENOENT' };
    if (a.startsWith('auth status'))
      return opts.signedIn === false
        ? { code: 1, stdout: '', stderr: 'You are not logged into any GitHub hosts.' }
        : { code: 0, stdout: '', stderr: fx('auth-status.txt') };
    if (a === 'api user') return ok(fx('api-user.json'));
    if (a === 'api user/orgs') return ok(fx('api-orgs.json'));
    if (a.startsWith('repo create')) {
      execFileSync('git', ['remote', 'add', 'origin', bare], { cwd: o.cwd });
      return ok(fx('repo-create.txt').replaceAll('{{repo}}', args[2]!));
    }
    if (a.includes('/protection')) {
      w.inputs.push(o.input ?? '');
      return a.includes('branches/main/')
        ? {
            code: 1,
            stdout: '{"message":"Upgrade to GitHub Pro or make this repository public to enable this feature."}',
            stderr: 'gh: Upgrade to GitHub Pro or make this repository public to enable this feature. (HTTP 403)',
          }
        : ok('{}');
    }
    if (a.startsWith('pr create')) return ok('https://github.com/acme-mobile/leafcheck/pull/7\n');
    if (a.startsWith('pr view')) return ok(JSON.stringify({ state: w.prState }));
    if (a.startsWith('pr merge')) {
      // GitHub merges the release branch into main (a fast-forward here).
      const head = execFileSync('git', ['--git-dir', bare, 'rev-parse', 'refs/heads/release/0.1.0'], {
        encoding: 'utf8',
      }).trim();
      execFileSync('git', ['--git-dir', bare, 'update-ref', 'refs/heads/main', head]);
      w.prState = 'MERGED';
      return ok('✓ Merged pull request #7');
    }
    if (a.startsWith('pr list')) return ok(fx('pr-list.json'));
    if (a.startsWith('release create')) return ok(`https://github.com/acme-mobile/leafcheck/releases/tag/${args[2]}\n`);
    if (a.includes('/environments/')) return ok('{}');
    if (a.startsWith('secret set')) {
      w.inputs.push(o.input ?? '');
      return ok('');
    }
    return { code: 1, stdout: '', stderr: `fake gh: unexpected ${a}` };
  };
  const run: Runner = async (bin, args, o = {}) => {
    w.calls.push(commandLine(bin, args));
    if (bin === 'gh') return ghFake(args, o);
    if (bin === 'gitleaks') return { code: 127, stdout: '', stderr: 'not installed' };
    if (bin === 'git' && args[0] === 'config' && args[1] === '--global')
      return ok(args[3] === 'user.name' ? 'Test Person' : 'test@example.com');
    return spawnRunner(bin, args, o);
  };
  w.gh = createGitHub({
    store,
    run,
    gateStatus: (_id, phase) => w.gates[phase] ?? null,
    backendOf: () => 'supabase',
    secrets: {
      has: (n) => n === 'SUPABASE_SERVICE_KEY',
      inject: (m) => Object.fromEntries(Object.keys(m).map((k) => [k, 'super-secret-value'])),
    },
  });
  w.gh.setSettings({ owner: 'acme-mobile', ownerConfirmed: true });
  return w;
}

const remoteSha = (w: World, ref: string) =>
  execFileSync('git', ['--git-dir', w.bare, 'rev-parse', ref], { encoding: 'utf8' }).trim();
const tick = () => new Promise((r) => setTimeout(r, 30));

describe('GitHub sign-in', () => {
  it('reads the gh login, user and orgs', async () => {
    const w = world();
    const a = await w.gh.auth(true);
    expect(a).toMatchObject({
      installed: true,
      signedIn: true,
      login: 'tester',
      name: 'Test Person',
      id: 4242,
      orgs: ['acme-mobile'],
    });
    expect(w.calls).toEqual(['gh auth status --hostname github.com', 'gh api user', 'gh api user/orgs']);
  });
  it('says when gh is missing or signed out', async () => {
    expect(await world({ installed: false }).gh.auth(true)).toMatchObject({ installed: false, signedIn: false });
    expect(await world({ signedIn: false }).gh.auth(true)).toMatchObject({
      installed: true,
      signedIn: false,
      login: null,
    });
  });
});

describe('connect an app', () => {
  let w: World;
  beforeEach(() => {
    forgetIdentities();
    w = world();
  });

  it('creates the repo, pushes main and develop, protects them and records the environments', async () => {
    const repo = await w.gh.connect(w.appId);
    expect(repo).toMatchObject({
      fullName: 'acme-mobile/leafcheck',
      url: 'https://github.com/acme-mobile/leafcheck',
      created: true,
    });
    expect(w.calls).toContain(`gh repo create acme-mobile/leafcheck --private --source ${w.dir} --remote origin`);
    expect(w.calls).toContain('git push --no-verify -u origin refs/heads/main:refs/heads/main');
    expect(w.calls).toContain('git push --no-verify -u origin refs/heads/develop:refs/heads/develop');
    expect(w.calls.some((c) => c.includes('--force') || c.includes(' -f '))).toBe(false);
    // The app folder now works on develop; both branches are on "GitHub".
    expect(sh(w.dir, 'symbolic-ref', '--short', 'HEAD')).toBe('develop');
    expect(remoteSha(w, 'refs/heads/develop')).toBe(sh(w.dir, 'rev-parse', 'develop'));
    expect(remoteSha(w, 'refs/heads/main')).toBe(sh(w.dir, 'rev-parse', 'main'));
    // Free private repo: protection on main answers 403 and is recorded, not an error.
    expect(w.gh.repoOf(w.appId)?.protection).toEqual({ main: 'unavailable', develop: 'on' });
    expect(JSON.parse(w.inputs[0]!)).toMatchObject({
      allow_force_pushes: false,
      required_pull_request_reviews: { required_approving_review_count: 0 },
    });
    // Environments: .env.development (ignored), the mapping in the architecture doc and the app settings.
    expect(readFileSync(join(w.dir, '.env.development'), 'utf8')).toContain('SUPABASE_URL=http://127.0.0.1:54321');
    expect(readFileSync(join(w.dir, 'docs', '04-architecture.md'), 'utf8')).toContain('## Environments and branches');
    expect(sh(w.dir, 'ls-files')).not.toContain('.env.development');
    // Commits are the person's, with a Shipwright co-author trailer.
    expect(sh(w.dir, 'log', '-1', '--format=%an <%ae>%n%B')).toMatch(
      /^Test Person <test@example.com>\nchore: set up branches and environments\n\nCo-Authored-By: Shipwright rivet/,
    );
    // Every command that left the machine is logged as typed.
    const log = w.gh
      .log(w.appId)
      .filter((e) => e.type === 'command')
      .map((e) => e.data.command);
    expect(log).toContain(`gh repo create acme-mobile/leafcheck --private --source ${w.dir} --remote origin`);
    expect(w.gh.log(w.appId).some((e) => e.type === 'connected')).toBe(true);
  });

  it('never creates a repo for a held app (and skips it on creation)', async () => {
    w.store.setSetting(`app.${w.appId}.hold`, true);
    await expect(w.gh.connect(w.appId)).rejects.toThrow(/on hold/);
    expect(w.gh.onAppCreated(w.appId)).toBe(false);
    expect(w.calls.some((c) => c.startsWith('gh repo create') || c.startsWith('git push'))).toBe(false);
    expect(w.gh.log(w.appId)[0]).toMatchObject({ type: 'skipped' });
  });

  it('creates repos automatically only once the owner is confirmed', () => {
    w.gh.setSettings({ ownerConfirmed: false });
    expect(w.gh.onAppCreated(w.appId)).toBe(false);
    w.gh.setSettings({ ownerConfirmed: true, autoCreate: false });
    expect(w.gh.onAppCreated(w.appId)).toBe(false);
  });

  it('blocks a first push that would send a key', async () => {
    writeFileSync(join(w.dir, 'config.dart'), "const stripe = 'sk_live_51HxYzAbCdEfGhIjKlMnOpQrStUv';\n");
    commitAll(w.dir, 'feat: payments');
    await expect(w.gh.connect(w.appId)).rejects.toThrow(/Secrets scan blocked/);
    expect(w.calls.some((c) => c.startsWith('gh repo create'))).toBe(false);
  });
});

describe('push, merges and releases', () => {
  let w: World;
  beforeEach(async () => {
    forgetIdentities();
    w = world();
    await w.gh.connect(w.appId);
    w.calls.length = 0;
  });

  it('pushes develop, never main, and blocks secrets even when removed again', async () => {
    writeFileSync(join(w.dir, 'feed.dart'), 'class Feed {}\n');
    commitAll(w.dir, 'feat(feed): feed');
    await w.gh.push(w.appId);
    expect(remoteSha(w, 'refs/heads/develop')).toBe(sh(w.dir, 'rev-parse', 'develop'));
    await expect(w.gh.push(w.appId, 'main')).rejects.toThrow(/production/);
    writeFileSync(join(w.dir, 'keys.dart'), "const k = 'sk_live_51HxYzAbCdEfGhIjKlMnOpQrStUv';\n");
    commitAll(w.dir, 'feat: keys');
    writeFileSync(join(w.dir, 'keys.dart'), 'const k = String.fromEnvironment("K");\n');
    commitAll(w.dir, 'fix: read the key from env');
    const before = remoteSha(w, 'refs/heads/develop');
    await expect(w.gh.push(w.appId)).rejects.toThrow(/keys.dart/);
    expect(remoteSha(w, 'refs/heads/develop')).toBe(before);
    expect(w.gh.log(w.appId).some((e) => e.type === 'blocked')).toBe(true);
    // Held: nothing leaves.
    w.store.setSetting(`app.${w.appId}.hold`, true);
    await expect(w.gh.push(w.appId)).rejects.toThrow(/hold/);
  });

  it('pushes develop after a module merge (and feature/<module> with its PR when module PRs are on)', async () => {
    w.gh.setSettings({ modulePrs: true });
    const off = w.gh.attach();
    sh(w.dir, 'branch', 'module/feed');
    writeFileSync(join(w.dir, 'feed.dart'), 'class Feed {}\n');
    commitAll(w.dir, 'feat(feed): build the feed module');
    w.store.event('module.merged', { module: 'feed', commit: 'x' }, { appId: w.appId });
    for (let i = 0; i < 100 && !w.calls.some((c) => c.includes('refs/heads/develop:refs/heads/develop')); i++)
      await tick();
    for (let i = 0; i < 20; i++) await tick();
    off();
    expect(w.calls).toContain('git push --no-verify -u origin refs/heads/module/feed:refs/heads/feature/feed');
    expect(w.calls.find((c) => c.startsWith('gh pr create'))).toContain('--base develop --head feature/feed');
    expect(remoteSha(w, 'refs/heads/develop')).toBe(sh(w.dir, 'rev-parse', 'develop'));
  });

  it('opens the release PR with the version and changelog, then releases after G6', async () => {
    writeFileSync(join(w.dir, 'feed.dart'), 'class Feed {}\n');
    commitAll(w.dir, 'feat(feed): build the feed module');
    const pr = await w.gh.openReleasePr(w.appId);
    expect(pr).toMatchObject({ number: 7, version: '0.1.0', build: 1 });
    expect(w.calls.find((c) => c.startsWith('gh pr create'))).toContain('--base main --head release/0.1.0 --title');
    const show = (f: string) =>
      execFileSync('git', ['--git-dir', w.bare, 'show', `refs/heads/release/0.1.0:${f}`], { encoding: 'utf8' });
    expect(show('pubspec.yaml')).toContain('version: 0.1.0+1');
    expect(show('CHANGELOG.md')).toContain('- **feed:** build the feed module');
    expect(existsSync(join(w.dir, '.shipwright', 'worktrees', '_release'))).toBe(false);
    // Asking again returns the open one.
    expect((await w.gh.openReleasePr(w.appId)).number).toBe(7);

    await expect(w.gh.createRelease(w.appId)).rejects.toThrow(/Approve G6/);
    w.gates.P6 = 'approved';
    const r = await w.gh.createRelease(w.appId);
    expect(r).toMatchObject({ tag: 'v0.1.0', prerelease: true });
    expect(w.calls).toContain('gh pr merge 7 --repo acme-mobile/leafcheck --merge');
    expect(w.calls).toContain('git push --no-verify origin refs/tags/v0.1.0');
    expect(w.calls.find((c) => c.startsWith('gh release create'))).toContain('--prerelease');
    // main only ever moved through the merged PR: no push of main after the first one.
    expect(w.calls.some((c) => c.includes('refs/heads/main:refs/heads/main'))).toBe(false);
    expect(remoteSha(w, 'refs/tags/v0.1.0^{commit}')).toBe(remoteSha(w, 'refs/heads/main'));
    // develop got the release commit back and was pushed; the version is released and the next one is computed.
    expect(readFileSync(join(w.dir, 'pubspec.yaml'), 'utf8')).toContain('version: 0.1.0+1');
    expect(remoteSha(w, 'refs/heads/develop')).toBe(sh(w.dir, 'rev-parse', 'develop'));
    const st = await w.gh.status(w.appId);
    expect(st.version).toMatchObject({ version: '0.1.0', build: 1, released: expect.any(String) });
    expect(st.repo?.releases[0]).toMatchObject({ tag: 'v0.1.0', prerelease: true });
  });

  it('reports branches with environments, ahead/behind and PRs with checks', async () => {
    sh(w.dir, 'branch', 'module/auth');
    writeFileSync(join(w.dir, 'a.dart'), 'class A {}\n');
    commitAll(w.dir, 'feat(auth): a');
    const st = await w.gh.status(w.appId, { refresh: true });
    expect(st.connected).toBe(true);
    expect(st.current).toBe('develop');
    const dev = st.branches.find((b) => b.name === 'develop');
    expect(dev).toMatchObject({ kind: 'development', remote: 'develop', tracked: true, ahead: 1, behind: 0 });
    expect(st.branches.find((b) => b.name === 'main')).toMatchObject({ kind: 'production' });
    expect(st.branches.find((b) => b.name === 'module/auth')).toMatchObject({
      kind: 'feature',
      remote: 'feature/auth',
      tracked: false,
    });
    expect(st.branches.map((b) => b.kind)).toEqual(['production', 'development', 'feature']);
    expect(st.prs.map((p) => [p.number, p.checks])).toEqual([
      [7, 'pass'],
      [5, 'pending'],
    ]);
    expect(st.next).toEqual({ version: '0.1.0', build: 1 });
  });

  it('sets environments and copies production secrets from the keychain without logging values', async () => {
    writeFileSync(join(w.dir, '.env.example'), 'SUPABASE_URL=\nSUPABASE_SERVICE_KEY=\n');
    const r = await w.gh.setupEnvironments(w.appId, true);
    expect(r).toEqual({
      environments: ['development', 'production'],
      secrets: ['SUPABASE_SERVICE_KEY'],
      missing: ['SUPABASE_URL'],
    });
    expect(w.calls).toContain('gh secret set SUPABASE_SERVICE_KEY --env production --repo acme-mobile/leafcheck');
    expect(w.inputs).toContain('super-secret-value');
    expect(JSON.stringify(w.gh.log(w.appId))).not.toContain('super-secret-value');
    const env = w.gh.writeEnvProduction(w.appId);
    expect(env.written).toEqual(['SUPABASE_SERVICE_KEY']);
    expect(readFileSync(join(w.dir, '.env.production'), 'utf8')).toContain('SUPABASE_SERVICE_KEY=super-secret-value');
    expect(sh(w.dir, 'check-ignore', '.env.production')).toBe('.env.production');
  });
});

describe('helpers', () => {
  it('summarises checks and logs commands without credential plumbing', () => {
    expect(checksOf([])).toBe('none');
    expect(checksOf([{ conclusion: 'SUCCESS' }, { state: 'SUCCESS' }])).toBe('pass');
    expect(checksOf([{ conclusion: 'FAILURE' }, { conclusion: 'SUCCESS' }])).toBe('fail');
    expect(checksOf([{ status: 'QUEUED', conclusion: '' }])).toBe('pending');
    expect(
      commandLine('git', [
        '-c',
        'credential.helper=',
        '-c',
        'credential.helper=!gh auth git-credential',
        'push',
        'origin',
        'a b',
      ]),
    ).toBe("git push origin 'a b'");
  });
});
