/**
 * Source control & releases on GitHub, through the GitHub CLI signed in on this machine (`gh auth status`): Shipwright
 * stores no token. Per app: the repo (created automatically when Settings › Source control says so), the branch
 * model (main = production, develop = development, feature/<module>, release/x.y.z), pushes after each module merge,
 * the release pull request at G6, tags and GitHub releases, environments and Actions secrets on an explicit click.
 *
 * Everything that leaves the machine (repo create, push, pull request, merge, release, environment secrets) runs
 * through `remote()`, which logs the exact command as a `github.command` event. The push guard (./gitflow) blocks
 * held apps, production pushes after the first one, and anything the secrets scan flags. There is no force push.
 */
import { type ChildProcessWithoutNullStreams, spawn } from 'node:child_process';
import { chmodSync, existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Store } from '@shipwright/store';
import * as gf from './gitflow';
import { commitAll, ensureRepo, forgetIdentities, git, mainBranch, removeWorktree, worktreePath } from './worktrees';

// ---------- running gh and git ----------

export interface RunResult {
  code: number;
  stdout: string;
  stderr: string;
}
export type Runner = (
  bin: string,
  args: string[],
  opts?: { cwd?: string; input?: string; timeout?: number },
) => Promise<RunResult>;

/** Never waits on a person: no prompts, no pager, no update notices, a timeout. */
export const CLI_ENV = {
  GH_PROMPT_DISABLED: '1',
  GH_NO_UPDATE_NOTIFIER: '1',
  GH_PAGER: 'cat',
  NO_COLOR: '1',
  GIT_TERMINAL_PROMPT: '0',
  GIT_EDITOR: 'true',
  GIT_MERGE_AUTOEDIT: 'no',
};

export const spawnRunner: Runner = (bin, args, opts = {}) =>
  new Promise((resolve) => {
    let child: ChildProcessWithoutNullStreams;
    try {
      child = spawn(bin, args, { cwd: opts.cwd, env: { ...process.env, ...CLI_ENV } });
    } catch (e) {
      resolve({ code: 127, stdout: '', stderr: (e as Error).message });
      return;
    }
    let out = '';
    let err = '';
    const timer = setTimeout(() => child.kill('SIGTERM'), opts.timeout ?? 120_000);
    child.stdout.on('data', (d) => {
      out += d;
    });
    child.stderr.on('data', (d) => {
      err += d;
    });
    child.on('error', (e) => {
      clearTimeout(timer);
      resolve({
        code: (e as NodeJS.ErrnoException).code === 'ENOENT' ? 127 : 1,
        stdout: out,
        stderr: `${err}${e.message}`,
      });
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      resolve({ code: code ?? 1, stdout: out, stderr: err });
    });
    child.stdin.on('error', () => undefined);
    child.stdin.end(opts.input ?? '');
  });

/** git pushes authenticate with the gh login (no credential is stored by Shipwright or written to ~/.gitconfig). */
const CRED = ['-c', 'credential.helper=', '-c', 'credential.helper=!gh auth git-credential'];

const quote = (a: string) => (/^[\w@%+=:,./-]+$/.test(a) ? a : `'${a.replace(/'/g, `'\\''`)}'`);
/** The command as logged: credential plumbing left out, long bodies cut. */
export const commandLine = (bin: string, args: string[]) =>
  [
    bin,
    ...args.filter(
      (a, i) => !(a.startsWith('credential.helper') || (a === '-c' && args[i + 1]?.startsWith('credential.helper'))),
    ),
  ]
    .map((a) => (a.length > 160 ? `${quote(a.slice(0, 157))}…` : quote(a)))
    .join(' ');

// ---------- settings and per-app records ----------

export type Visibility = 'private' | 'public' | 'internal';

export interface GhSettings {
  /** The user or organisation repos are created under (null: the signed-in user). */
  owner: string | null;
  /** Automatic repos start only after you confirm the owner once. */
  ownerConfirmed: boolean;
  visibility: Visibility;
  /** Create a repo for every new app automatically (on once the owner is confirmed). */
  autoCreate: boolean;
  /** Repo name from {slug}, {name}, {id}. */
  namePattern: string;
  branches: gf.BranchModel;
  /** Protect production and development with branch protection where the plan allows it. */
  protect: boolean;
  /** Push develop after each module merge. */
  autoPush: boolean;
  /** Also push feature/<module> and open a pull request into develop for each module. */
  modulePrs: boolean;
}

export const DEFAULT_SETTINGS: GhSettings = {
  owner: null,
  ownerConfirmed: false,
  visibility: 'private',
  autoCreate: true,
  namePattern: '{slug}',
  branches: gf.DEFAULT_BRANCHES,
  protect: true,
  autoPush: true,
  modulePrs: false,
};

export interface AppRepo {
  owner: string;
  name: string;
  fullName: string;
  url: string;
  /** True once the repo exists on GitHub and origin points at it. */
  created: boolean;
  connectedAt: string;
  protection: Record<string, 'on' | 'unavailable' | 'failed'>;
  lastPush: { at: string; branch: string; commit: string } | null;
  releasePr: { number: number; url: string; version: string; build: number; notes: string } | null;
  /** Releases made (newest first). */
  releases: { tag: string; url: string | null; at: string; prerelease: boolean }[];
}

export interface GhAuth {
  installed: boolean;
  signedIn: boolean;
  login: string | null;
  name: string | null;
  id: number | null;
  orgs: string[];
  error: string | null;
  checkedAt: string;
}

export interface PrRow {
  number: number;
  title: string;
  url: string;
  head: string;
  base: string;
  draft: boolean;
  checks: 'pass' | 'fail' | 'pending' | 'none';
}

/** The checks summary of a pull request's `statusCheckRollup`. */
export function checksOf(rollup: unknown): PrRow['checks'] {
  const xs = Array.isArray(rollup) ? (rollup as Record<string, unknown>[]) : [];
  if (!xs.length) return 'none';
  const res = xs.map((x) => String(x.conclusion || x.state || x.status || '').toUpperCase());
  if (res.some((r) => ['FAILURE', 'ERROR', 'TIMED_OUT', 'CANCELLED', 'ACTION_REQUIRED', 'STARTUP_FAILURE'].includes(r)))
    return 'fail';
  if (res.every((r) => ['SUCCESS', 'NEUTRAL', 'SKIPPED', 'COMPLETED'].includes(r))) return 'pass';
  return 'pending';
}

export interface GitHubDeps {
  store: Store;
  run?: Runner;
  /** Values from the keychain (environment secrets, .env.production). */
  secrets?: { has(name: string): boolean; inject(map: Record<string, string>): Record<string, string> };
  /** A phase's status from the pipeline (P6 = G6 Release, P7 = G7 Store). */
  gateStatus?: (appId: string, phase: 'P6' | 'P7') => string | null;
  /** The app's backend (for the environment mapping). */
  backendOf?: (appId: string) => string | null;
  /** Spawns `gh auth login` (tests pass a fake). */
  spawnLogin?: () => ChildProcessWithoutNullStreams;
}

type Ev = { type: string; appId: string | null; data: string };

export function createGitHub(deps: GitHubDeps) {
  const { store } = deps;
  const run = deps.run ?? spawnRunner;
  const settings = (): GhSettings => {
    const s = store.getSetting<Partial<GhSettings>>('github.settings', {});
    return { ...DEFAULT_SETTINGS, ...s, branches: { ...gf.DEFAULT_BRANCHES, ...(s.branches ?? {}) } };
  };
  const setSettings = (
    patch: Partial<Omit<GhSettings, 'branches'>> & { branches?: Partial<gf.BranchModel> },
  ): GhSettings => {
    const cur = settings();
    const next = { ...cur, ...patch, branches: { ...cur.branches, ...(patch.branches ?? {}) } };
    for (const b of Object.values(next.branches))
      if (!gf.validBranch(b.replace(/\/$/, ''))) throw new Error(`"${b}" is not a valid branch name`);
    if (next.branches.production === next.branches.development)
      throw new Error('Production and development must be different branches');
    store.setSetting('github.settings', next);
    return next;
  };
  const repoKey = (id: string) => `app.${id}.github`;
  const repoOf = (appId: string) => store.getSetting<AppRepo | null>(repoKey(appId), null);
  const saveRepo = (appId: string, r: AppRepo) => store.setSetting(repoKey(appId), r);
  const versionOf = (appId: string) =>
    store.getSetting<gf.AppVersion>(`app.${appId}.version`, { ...gf.INITIAL_VERSION });
  const held = (appId: string) =>
    gf.NEVER_PUBLISH.has(appId) || store.getSetting<boolean>(`app.${appId}.hold`, false) === true;
  const appOf = (appId: string) => {
    const a = store.apps().find((x) => x.id === appId);
    if (!a) throw new Error('Unknown app');
    return a;
  };
  const tryGit = (cwd: string, args: string[]) => {
    try {
      return git(cwd, args);
    } catch {
      return null;
    }
  };
  const event = (type: string, data: Record<string, unknown>, appId: string | null) =>
    store.event(`github.${type}`, data, { appId });

  /** Runs a command that changes something on GitHub and logs it with the exact command line. */
  const remote = async (
    appId: string | null,
    bin: string,
    args: string[],
    opts: { cwd?: string; input?: string } = {},
  ) => {
    const r = await run(bin, args, { ...opts, timeout: 180_000 });
    const output = `${r.stdout}${r.stderr}`.trim();
    event(
      'command',
      { command: commandLine(bin, args), ok: r.code === 0, code: r.code, output: output.slice(-800) },
      appId,
    );
    return r;
  };

  /** One GitHub operation per app at a time (a push never races a release). */
  const chains = new Map<string, Promise<unknown>>();
  const serial = <T>(appId: string, fn: () => Promise<T>): Promise<T> => {
    const prev = chains.get(appId) ?? Promise.resolve();
    const next = prev.catch(() => undefined).then(fn);
    chains.set(
      appId,
      next.catch(() => undefined),
    );
    return next;
  };

  // ---------- auth ----------

  let authCache: GhAuth | null = null;
  const auth = async (fresh = false): Promise<GhAuth> => {
    if (!fresh && authCache && Date.now() - Date.parse(authCache.checkedAt) < 60_000) return authCache;
    const at = new Date().toISOString();
    const st = await run('gh', ['auth', 'status', '--hostname', 'github.com'], { timeout: 20_000 });
    if (st.code === 127) {
      authCache = {
        installed: false,
        signedIn: false,
        login: null,
        name: null,
        id: null,
        orgs: [],
        error: 'The GitHub CLI (gh) is not installed',
        checkedAt: at,
      };
      return authCache;
    }
    if (st.code !== 0) {
      authCache = {
        installed: true,
        signedIn: false,
        login: null,
        name: null,
        id: null,
        orgs: [],
        error: null,
        checkedAt: at,
      };
      return authCache;
    }
    let login: string | null = /Logged in to \S+ (?:account|as) (\S+)/.exec(`${st.stdout}${st.stderr}`)?.[1] ?? null;
    let name: string | null = null;
    let id: number | null = null;
    let orgs: string[] = [];
    const u = await run('gh', ['api', 'user'], { timeout: 20_000 });
    try {
      const j = JSON.parse(u.stdout) as { login?: string; name?: string | null; id?: number };
      login = j.login ?? login;
      name = j.name ?? null;
      id = j.id ?? null;
    } catch {
      /* keep what auth status said */
    }
    const o = await run('gh', ['api', 'user/orgs'], { timeout: 20_000 });
    try {
      orgs = (JSON.parse(o.stdout) as { login: string }[]).map((x) => x.login).filter(Boolean);
    } catch {
      /* no orgs scope: the user only */
    }
    authCache = { installed: true, signedIn: true, login, name, id, orgs, error: null, checkedAt: at };
    return authCache;
  };

  // ---------- sign in (gh auth login --web) ----------

  let login: {
    proc: ChildProcessWithoutNullStreams;
    output: string;
    code: string | null;
    url: string | null;
    state: 'running' | 'done' | 'failed';
  } | null = null;
  const startLogin = () => {
    if (login?.state === 'running') return loginState();
    const proc =
      deps.spawnLogin?.() ??
      spawn('gh', ['auth', 'login', '--web', '--hostname', 'github.com', '--git-protocol', 'https'], {
        env: { ...process.env, GH_NO_UPDATE_NOTIFIER: '1', NO_COLOR: '1' },
      });
    const l: NonNullable<typeof login> = { proc, output: '', code: null, url: null, state: 'running' };
    login = l;
    let entered = false;
    const onData = (d: Buffer | string) => {
      l.output = `${l.output}${d}`.slice(-4000);
      l.code ??= /code:\s*([A-Z0-9]{4}-[A-Z0-9]{4})/.exec(l.output)?.[1] ?? null;
      l.url ??= /(https:\/\/github\.com\/login\/device)/.exec(l.output)?.[1] ?? null;
      // "Press Enter to open github.com in your browser": Shipwright opens it from the dialog instead.
      if (!entered && /Press Enter/i.test(l.output)) {
        entered = true;
        try {
          proc.stdin.write('\n');
        } catch {
          /* closed */
        }
      }
    };
    proc.stdout.on('data', onData);
    proc.stderr.on('data', onData);
    proc.stdin.on('error', () => undefined);
    proc.on('error', (e) => {
      l.state = 'failed';
      l.output += `\n${e.message}`;
    });
    proc.on('close', (code) => {
      l.state = code === 0 ? 'done' : 'failed';
      authCache = null;
      if (code === 0) {
        void auth(true).then((a) =>
          store.notify({
            source: 'GitHub',
            text: `Signed in to GitHub as ${a.login ?? 'you'}.`,
            link: '/settings/source-control',
          }),
        );
      }
    });
    return loginState();
  };
  const loginState = () =>
    login
      ? {
          state: login.state,
          code: login.code,
          url: login.url ?? 'https://github.com/login/device',
          output: login.output.slice(-1200),
        }
      : { state: 'idle' as const, code: null, url: null, output: '' };
  const cancelLogin = () => {
    if (login?.state === 'running') login.proc.kill('SIGTERM');
    login = null;
  };

  // ---------- local repo preparation ----------

  /** Stores your git identity in the app's repo config so its commits are yours (./worktrees reads it). */
  const setIdentity = async (path: string, a: GhAuth) => {
    const read = async (k: string) => (await run('git', ['config', '--global', '--get', k])).stdout.trim();
    const name = (await read('user.name')) || a.name || a.login || '';
    const email = (await read('user.email')) || (a.id && a.login ? `${a.id}+${a.login}@users.noreply.github.com` : '');
    if (!name || !email) return;
    git(path, ['config', 'shipwright.authorname', name]);
    git(path, ['config', 'shipwright.authoremail', email]);
    forgetIdentities();
  };

  /**
   * production and development exist and the app folder is on development, so module merges land there. Creating
   * develop at HEAD and switching to it never touches a file. A leftover `master` is renamed to production.
   */
  const prepareBranches = (path: string, m: gf.BranchModel): string[] => {
    const notes: string[] = [];
    const has = (b: string) => !!tryGit(path, ['rev-parse', '--verify', '-q', `refs/heads/${b}`]);
    const cur = mainBranch(path);
    if (!has(m.production)) {
      if (cur !== m.development && gf.branchKind(cur, m) === 'other') {
        git(path, ['branch', '-m', cur, m.production]);
        notes.push(`renamed ${cur} to ${m.production}`);
      } else git(path, ['branch', m.production, 'HEAD']);
    }
    if (!has(m.development)) {
      git(path, ['switch', '-q', '-c', m.development]);
      notes.push(`created ${m.development}`);
    } else if (mainBranch(path) !== m.development) {
      const same = tryGit(path, ['rev-parse', m.development]) === tryGit(path, ['rev-parse', 'HEAD']);
      if (same) git(path, ['switch', '-q', m.development]);
      else notes.push(`the app folder stays on ${mainBranch(path)} (switch to ${m.development} when you are ready)`);
    }
    return notes;
  };

  /** .env files kept out of git, .env.development written, the mapping recorded in the architecture doc. */
  const writeEnvironments = (appId: string, path: string) => {
    const m = settings().branches;
    const backend = deps.backendOf?.(appId) ?? null;
    gf.ensureEnvIgnored(path);
    const dev = join(path, '.env.development');
    if (!existsSync(dev)) writeFileSync(dev, gf.devEnvText(backend));
    const envs = gf.environments(m, backend);
    gf.writeEnvironmentsDoc(path, m, envs);
    store.setSetting(`app.${appId}.environments`, envs);
    return envs;
  };

  // ---------- secrets scan ----------

  let gitleaks: boolean | null = null;
  /** Secrets in what a push would send: base (remote tip, or nothing) to the local branch. */
  const scan = async (path: string, base: string | null, local: string): Promise<gf.SecretHit[]> => {
    // Every commit that would leave (not just the end state): a key added and removed again is still in history.
    const d = await run(
      'git',
      ['log', '-p', '--no-color', '--no-ext-diff', '--format=', base ? `${base}..${local}` : local],
      {
        cwd: path,
      },
    );
    const hits = d.code === 0 ? gf.secretsInDiff(d.stdout) : [];
    gitleaks ??= (await run('gitleaks', ['version'], { timeout: 10_000 })).code === 0;
    if (gitleaks) {
      const g = await run(
        'gitleaks',
        ['detect', '--no-banner', '--redact', '--source', path, '--log-opts', base ? `${base}..${local}` : local],
        { cwd: path, timeout: 120_000 },
      );
      if (g.code === 1) hits.push({ file: '(git history)', kind: 'gitleaks found a leak' });
    }
    return hits;
  };

  // ---------- push ----------

  const pushBranch = async (appId: string, local: string): Promise<{ branch: string; commit: string }> => {
    const app = appOf(appId);
    const m = settings().branches;
    const remoteName = gf.remoteBranchOf(local, m);
    const tracking = `refs/remotes/origin/${remoteName}`;
    const remoteHas = !!tryGit(app.path, ['rev-parse', '--verify', '-q', tracking]);
    const guard = gf.pushGuard({ appId, held: held(appId), branch: remoteName, model: m, remoteHas });
    if (!guard.ok) throw new Error(guard.reason);
    const commit = tryGit(app.path, ['rev-parse', `refs/heads/${local}`]);
    if (!commit) throw new Error(`There is no local branch ${local}`);
    if (remoteHas && tryGit(app.path, ['rev-parse', tracking]) === commit) return { branch: remoteName, commit };
    const hits = await scan(app.path, remoteHas ? tracking : null, local);
    if (hits.length) {
      const list = hits.map((h) => `${h.file} (${h.kind})`).join(', ');
      event('blocked', { branch: remoteName, hits }, appId);
      store.notify({
        appId,
        source: 'GitHub',
        text: `${app.name}: push of ${remoteName} blocked by the secrets scan: ${list}. Move the key to the keychain / env and commit again.`,
        link: `/apps/${appId}/workspace`,
      });
      throw new Error(`Secrets scan blocked the push: ${list}`);
    }
    const r = await remote(
      appId,
      'git',
      [...CRED, 'push', '--no-verify', '-u', 'origin', `refs/heads/${local}:refs/heads/${remoteName}`],
      {
        cwd: app.path,
      },
    );
    if (r.code !== 0) {
      const why = `${r.stderr}${r.stdout}`.trim().split('\n').slice(-3).join(' ');
      throw new Error(
        /non-fast-forward|rejected|fetch first/i.test(why)
          ? `GitHub has commits on ${remoteName} that are not here. Refresh, merge them into ${local}, then push again.`
          : `git push failed: ${why}`,
      );
    }
    const repo = repoOf(appId);
    if (repo) saveRepo(appId, { ...repo, lastPush: { at: new Date().toISOString(), branch: remoteName, commit } });
    event('push', { branch: remoteName, local, commit }, appId);
    return { branch: remoteName, commit };
  };

  const prUrl = (out: string) => /(https:\/\/\S+\/pull\/(\d+))/.exec(out);

  // ---------- connect ----------

  const connect = (appId: string, opts: { auto?: boolean } = {}) =>
    serial(appId, async (): Promise<AppRepo> => {
      const app = appOf(appId);
      if (held(appId)) throw new Error(`${app.name} is on hold: no repo is created and nothing is pushed.`);
      const a = await auth();
      if (!a.installed) throw new Error('Install the GitHub CLI (gh) first');
      if (!a.signedIn) throw new Error('Sign in with GitHub first (Settings › Source control)');
      const s = settings();
      const m = s.branches;
      const owner = s.owner || a.login;
      if (!owner) throw new Error('Pick the owner for new repos in Settings › Source control');
      if (!existsSync(app.path)) throw new Error(`${app.path} does not exist`);
      ensureRepo(app.path);
      await setIdentity(app.path, a);
      const notes = prepareBranches(app.path, m);
      writeEnvironments(appId, app.path);
      if (store.getSetting<gf.AppVersion | null>(`app.${appId}.version`, null) === null)
        store.setSetting(`app.${appId}.version`, { ...gf.INITIAL_VERSION });
      // The env mapping in docs/ and .gitignore are part of the first push.
      commitAll(
        app.path,
        gf.conventionalMessage({ type: 'chore', subject: 'set up branches and environments', role: 'rivet' }),
      );

      let repo = repoOf(appId);
      const origin = tryGit(app.path, ['remote', 'get-url', 'origin']);
      if (!repo?.created) {
        const name = gf.repoNameFor(s.namePattern, app);
        if (origin) {
          // An app that already has a GitHub remote: adopt it, never create a second repo.
          const mm = /github\.com[:/]([^/]+)\/(.+?)(?:\.git)?$/.exec(origin);
          if (!mm) throw new Error(`${app.name} already has a remote origin (${origin}) that is not on GitHub`);
          repo = newRepo(mm[1]!, mm[2]!);
        } else {
          // Nothing leaves the machine before the scan passes.
          const hits = await scan(app.path, null, m.development);
          if (hits.length)
            throw new Error(
              `Secrets scan blocked the first push: ${hits.map((h) => `${h.file} (${h.kind})`).join(', ')}`,
            );
          const r = await remote(
            appId,
            'gh',
            ['repo', 'create', `${owner}/${name}`, `--${s.visibility}`, '--source', app.path, '--remote', 'origin'],
            {
              cwd: app.path,
            },
          );
          if (r.code !== 0)
            throw new Error(
              `gh repo create failed: ${`${r.stderr}${r.stdout}`.trim().split('\n').slice(-2).join(' ')}`,
            );
          repo = newRepo(owner, name, /(https:\/\/github\.com\/\S+?)(?:\.git)?\s*$/m.exec(r.stdout)?.[1]);
        }
        saveRepo(appId, repo);
      }
      // First push: production (allowed once, when GitHub has no copy yet) and development.
      for (const b of [m.production, m.development]) {
        try {
          await pushBranch(appId, b);
        } catch (e) {
          if (b === m.production && /production/.test((e as Error).message)) continue;
          throw e;
        }
      }
      if (s.protect) await protect(appId);
      repo = repoOf(appId) ?? repo;
      event('connected', { repo: repo.fullName, auto: !!opts.auto, notes }, appId);
      store.notify({
        appId,
        source: 'GitHub',
        text: `${app.name} is on GitHub: ${repo.fullName} (${m.production} = production, ${m.development} = development).${notes.length ? ` ${notes.join('; ')}.` : ''}`,
        link: `/apps/${appId}/workspace`,
      });
      return repo;
    });

  const newRepo = (owner: string, name: string, url?: string): AppRepo => ({
    owner,
    name,
    fullName: `${owner}/${name}`,
    url: url ?? `https://github.com/${owner}/${name}`,
    created: true,
    connectedAt: new Date().toISOString(),
    protection: {},
    lastPush: null,
    releasePr: null,
    releases: [],
  });

  /** Branch protection on production and development; a free private repo answers 403 (recorded, not an error). */
  const protect = async (appId: string) => {
    const repo = repoOf(appId);
    if (!repo) return;
    const m = settings().branches;
    const protection: AppRepo['protection'] = { ...repo.protection };
    for (const b of [m.production, m.development]) {
      const body = {
        required_status_checks: null,
        enforce_admins: false,
        required_pull_request_reviews: b === m.production ? { required_approving_review_count: 0 } : null,
        restrictions: null,
        allow_force_pushes: false,
        allow_deletions: false,
      };
      const r = await remote(
        appId,
        'gh',
        ['api', '-X', 'PUT', `repos/${repo.fullName}/branches/${b}/protection`, '--input', '-'],
        {
          input: JSON.stringify(body),
        },
      );
      const text = `${r.stdout}${r.stderr}`;
      protection[b] =
        r.code === 0
          ? 'on'
          : /403|Upgrade to GitHub Pro|make this repository public/i.test(text)
            ? 'unavailable'
            : 'failed';
    }
    saveRepo(appId, { ...(repoOf(appId) ?? repo), protection });
  };

  // ---------- push now, module merges ----------

  const push = (appId: string, branch?: string) =>
    serial(appId, async () => {
      const repo = repoOf(appId);
      if (!repo?.created) throw new Error('Connect this app to GitHub first');
      const b = branch ?? settings().branches.development;
      const r = await pushBranch(appId, b);
      const app = appOf(appId);
      store.notify({
        appId,
        source: 'GitHub',
        text: `${app.name}: pushed ${r.branch} to ${repo.fullName}.`,
        link: `/apps/${appId}/workspace`,
      });
      return r;
    });

  /** After a module merges into develop: push develop (and, with module PRs on, feature/<module> + its PR). */
  const onModuleMerged = (appId: string, module: string) =>
    serial(appId, async () => {
      const s = settings();
      const repo = repoOf(appId);
      if (!repo?.created || !s.autoPush || held(appId)) return;
      const app = appOf(appId);
      const m = s.branches;
      if (s.modulePrs && tryGit(app.path, ['rev-parse', '--verify', '-q', `refs/heads/module/${module}`])) {
        const f = await pushBranch(appId, `module/${module}`);
        const r = await remote(appId, 'gh', [
          'pr',
          'create',
          '--repo',
          repo.fullName,
          '--base',
          m.development,
          '--head',
          f.branch,
          '--title',
          `feat(${module}): build the ${module} module`,
          '--body',
          `Module **${module}** passed its review and checks in Shipwright and is merged into \`${m.development}\`.\n\nThis pull request records the module's history; it closes as merged when ${m.development} is pushed.`,
        ]);
        const u = prUrl(r.stdout);
        if (u) event('pr', { number: Number(u[2]), url: u[1], head: f.branch, base: m.development }, appId);
      }
      await pushBranch(appId, m.development);
      prCache.delete(appId);
      store.notify({
        appId,
        source: 'GitHub',
        text: `${app.name}: module ${module} merged into ${m.development} and pushed.`,
        link: `/apps/${appId}/workspace`,
      });
    });

  // ---------- versions and releases ----------

  const lastTag = (path: string, ref: string) =>
    tryGit(path, ['describe', '--tags', '--abbrev=0', '--match', 'v*', ref]);
  const subjectsSince = (path: string, ref: string): string[] => {
    const tag = lastTag(path, ref);
    const out = tryGit(path, ['log', '--no-merges', '--format=%s', '-n', '500', tag ? `${tag}..${ref}` : ref]);
    return (out ?? '').split('\n').filter(Boolean);
  };

  /** Opens the release pull request (release/x.y.z → main) with the version bump and the changelog. */
  const openReleasePr = (appId: string, bump?: gf.Bump) =>
    serial(appId, async () => {
      const app = appOf(appId);
      const repo = repoOf(appId);
      if (!repo?.created) throw new Error('Connect this app to GitHub first');
      if (held(appId)) throw new Error(`${app.name} is on hold`);
      const m = settings().branches;
      if (repo.releasePr) {
        const v = await run('gh', [
          'pr',
          'view',
          String(repo.releasePr.number),
          '--repo',
          repo.fullName,
          '--json',
          'state',
        ]);
        const state = (() => {
          try {
            return (JSON.parse(v.stdout) as { state: string }).state;
          } catch {
            return 'UNKNOWN';
          }
        })();
        if (state === 'OPEN' || state === 'UNKNOWN') return repo.releasePr;
      }
      const cur = versionOf(appId);
      const subjects = subjectsSince(app.path, m.development);
      const next = gf.nextVersion(cur, subjects, bump);
      const branch = gf.releaseBranchOf(next.version, m);
      const wt = worktreePath(app.path, '_release');
      removeWorktree(app.path, '_release');
      git(app.path, ['worktree', 'add', '-q', '-B', branch, wt, m.development]);
      let notes: string;
      try {
        gf.writeVersionFiles(wt, next.version, next.build);
        notes = gf.changelogSection(next.version, new Date().toISOString().slice(0, 10), subjects);
        gf.prependChangelog(wt, notes);
        commitAll(
          wt,
          gf.conventionalMessage({
            type: 'chore',
            scope: 'release',
            subject: `v${next.version} (build ${next.build})`,
            role: 'rivet',
          }),
        );
      } finally {
        removeWorktree(app.path, '_release');
      }
      await pushBranch(appId, branch);
      const r = await remote(appId, 'gh', [
        'pr',
        'create',
        '--repo',
        repo.fullName,
        '--base',
        m.production,
        '--head',
        branch,
        '--title',
        `Release v${next.version}`,
        '--body',
        `${notes}\n\nBuild ${next.build}. Merging this releases v${next.version} to production; Shipwright tags it and merges ${m.production} back into ${m.development} when you click Create release.`,
      ]);
      const u = prUrl(`${r.stdout}${r.stderr}`);
      if (r.code !== 0 || !u)
        throw new Error(`gh pr create failed: ${`${r.stderr}${r.stdout}`.trim().split('\n').slice(-2).join(' ')}`);
      const pr = { number: Number(u[2]), url: u[1]!, version: next.version, build: next.build, notes };
      saveRepo(appId, { ...(repoOf(appId) ?? repo), releasePr: pr });
      prCache.delete(appId);
      event('pr', { number: pr.number, url: pr.url, head: branch, base: m.production, release: next.version }, appId);
      store.notify({
        appId,
        source: 'GitHub',
        text: `${app.name}: release pull request v${next.version} is open.`,
        link: pr.url,
      });
      return pr;
    });

  /**
   * After G6: merges the release pull request on GitHub (never a push to production), tags vX.Y.Z on production,
   * creates the GitHub release (a pre-release until G7 is approved) and merges production back into development.
   */
  const createRelease = (appId: string) =>
    serial(appId, async () => {
      const app = appOf(appId);
      const repo = repoOf(appId);
      if (!repo?.created) throw new Error('Connect this app to GitHub first');
      if (held(appId)) throw new Error(`${app.name} is on hold`);
      if (deps.gateStatus && deps.gateStatus(appId, 'P6') !== 'approved')
        throw new Error('Approve G6 (Release) first: a release is created after the release gate.');
      const pr = repo.releasePr;
      if (!pr) throw new Error('Open the release pull request first');
      const m = settings().branches;
      const v = await run('gh', ['pr', 'view', String(pr.number), '--repo', repo.fullName, '--json', 'state']);
      const state = (() => {
        try {
          return (JSON.parse(v.stdout) as { state: string }).state;
        } catch {
          return 'UNKNOWN';
        }
      })();
      if (state === 'CLOSED') throw new Error(`Pull request #${pr.number} was closed without merging`);
      if (state !== 'MERGED') {
        const mr = await remote(appId, 'gh', ['pr', 'merge', String(pr.number), '--repo', repo.fullName, '--merge']);
        if (mr.code !== 0)
          throw new Error(
            `GitHub did not merge #${pr.number}: ${`${mr.stderr}${mr.stdout}`.trim().split('\n').slice(-2).join(' ')}. Approve or fix it on GitHub, then try again.`,
          );
      }
      const f = await run('git', [...CRED, 'fetch', '--no-tags', 'origin', m.production], { cwd: app.path });
      if (f.code !== 0) throw new Error(`git fetch failed: ${f.stderr.trim()}`);
      const sha = git(app.path, ['rev-parse', `refs/remotes/origin/${m.production}`]);
      const tag = `v${pr.version}`;
      if (!tryGit(app.path, ['rev-parse', '--verify', '-q', `refs/tags/${tag}`]))
        git(app.path, ['tag', '-a', tag, '-m', `Release ${tag} (build ${pr.build})`, sha]);
      const tp = await remote(appId, 'git', [...CRED, 'push', '--no-verify', 'origin', `refs/tags/${tag}`], {
        cwd: app.path,
      });
      if (tp.code !== 0) throw new Error(`Pushing ${tag} failed: ${tp.stderr.trim()}`);
      const prerelease = deps.gateStatus ? deps.gateStatus(appId, 'P7') !== 'approved' : false;
      const rr = await remote(appId, 'gh', [
        'release',
        'create',
        tag,
        '--repo',
        repo.fullName,
        '--title',
        `${app.name} ${tag}`,
        '--notes',
        pr.notes,
        ...(prerelease ? ['--prerelease'] : []),
      ]);
      const url = /(https:\/\/\S+\/releases\/\S+)/.exec(rr.stdout)?.[1] ?? null;
      // Back-merge: development gets the release commit (version files, changelog). Only on a clean folder.
      const notes: string[] = [];
      const dirty = (tryGit(app.path, ['status', '--porcelain', '--untracked-files=no']) ?? '').trim();
      if (mainBranch(app.path) === m.development && !dirty) {
        try {
          git(app.path, [
            'merge',
            '--no-ff',
            '--no-verify',
            '-m',
            `chore(release): merge ${tag} into ${m.development}`,
            sha,
          ]);
        } catch {
          tryGit(app.path, ['merge', '--abort']);
          notes.push(`merge ${m.production} into ${m.development} by hand (conflicts)`);
        }
      } else notes.push(`merge ${m.production} into ${m.development} when the app folder is clean`);
      store.setSetting(`app.${appId}.version`, {
        version: pr.version,
        build: pr.build,
        released: new Date().toISOString(),
      });
      const after = repoOf(appId) ?? repo;
      saveRepo(appId, {
        ...after,
        releasePr: null,
        releases: [{ tag, url, at: new Date().toISOString(), prerelease }, ...(after.releases ?? [])].slice(0, 20),
      });
      prCache.delete(appId);
      event('release', { tag, url, prerelease, sha }, appId);
      if (!notes.length) {
        try {
          await pushBranch(appId, m.development);
        } catch (e) {
          notes.push((e as Error).message);
        }
      }
      store.notify({
        appId,
        source: 'GitHub',
        text: `${app.name} ${tag} is released${prerelease ? ' (pre-release until G7)' : ''}.${notes.length ? ` Note: ${notes.join('; ')}.` : ''}`,
        link: url ?? repo.url,
      });
      return { tag, url, prerelease, notes };
    });

  // ---------- environments ----------

  const envKeys = (appId: string, path: string) => [
    ...new Set([...gf.envKeysOf(path), ...store.getSetting<string[]>(`app.${appId}.envKeys`, [])]),
  ];

  /** GitHub Environments (development, production); with `copySecrets`, Actions secrets from the keychain. */
  const setupEnvironments = (appId: string, copySecrets: boolean) =>
    serial(appId, async () => {
      const app = appOf(appId);
      const repo = repoOf(appId);
      if (!repo?.created) throw new Error('Connect this app to GitHub first');
      if (held(appId)) throw new Error(`${app.name} is on hold`);
      const done: string[] = [];
      for (const env of ['development', 'production']) {
        const r = await remote(appId, 'gh', ['api', '-X', 'PUT', `repos/${repo.fullName}/environments/${env}`]);
        if (r.code === 0) done.push(env);
      }
      const set: string[] = [];
      const missing: string[] = [];
      if (copySecrets) {
        for (const k of envKeys(appId, app.path)) {
          if (!deps.secrets?.has(k)) {
            missing.push(k);
            continue;
          }
          const value = deps.secrets.inject({ [k]: k })[k]!;
          // The value goes in on stdin: it is never on a command line or in the log.
          const r = await remote(appId, 'gh', ['secret', 'set', k, '--env', 'production', '--repo', repo.fullName], {
            input: value,
          });
          if (r.code === 0) set.push(k);
        }
      }
      store.notify({
        appId,
        source: 'GitHub',
        text: `${app.name}: environments ${done.join(', ') || 'not created'}${copySecrets ? `; ${set.length} production secret${set.length === 1 ? '' : 's'} set${missing.length ? `, ${missing.length} not in the keychain (${missing.join(', ')})` : ''}` : ''}.`,
        link: `/apps/${appId}/releases`,
      });
      return { environments: done, secrets: set, missing };
    });

  /** .env.production from the keychain (mode 600, never committed). */
  const writeEnvProduction = (appId: string) => {
    const app = appOf(appId);
    gf.ensureEnvIgnored(app.path);
    const keys = envKeys(appId, app.path);
    const have = keys.filter((k) => deps.secrets?.has(k));
    const values = have.length && deps.secrets ? deps.secrets.inject(Object.fromEntries(have.map((k) => [k, k]))) : {};
    const file = join(app.path, '.env.production');
    writeFileSync(
      file,
      `# Production environment (main branch). Written from the keychain by Shipwright. Never commit this file.\nAPP_ENV=production\n${have.map((k) => `${k}=${values[k]}`).join('\n')}\n`,
    );
    chmodSync(file, 0o600);
    event('env', { file: '.env.production', keys: have }, appId);
    return { written: have, missing: keys.filter((k) => !have.includes(k)) };
  };

  // ---------- status ----------

  const prCache = new Map<string, { at: number; prs: PrRow[]; error: string | null }>();
  const prs = async (appId: string, fresh = false) => {
    const repo = repoOf(appId);
    if (!repo?.created) return { prs: [] as PrRow[], error: null as string | null };
    const hit = prCache.get(appId);
    if (!fresh && hit && Date.now() - hit.at < 60_000) return hit;
    const r = await run('gh', [
      'pr',
      'list',
      '--repo',
      repo.fullName,
      '--state',
      'open',
      '--json',
      'number,title,url,headRefName,baseRefName,isDraft,statusCheckRollup',
    ]);
    let list: PrRow[] = [];
    let error: string | null = null;
    try {
      list = (JSON.parse(r.stdout) as Record<string, unknown>[]).map((p) => ({
        number: Number(p.number),
        title: String(p.title ?? ''),
        url: String(p.url ?? ''),
        head: String(p.headRefName ?? ''),
        base: String(p.baseRefName ?? ''),
        draft: !!p.isDraft,
        checks: checksOf(p.statusCheckRollup),
      }));
    } catch {
      error = `${r.stderr}`.trim().split('\n').pop() || 'gh pr list failed';
    }
    const v = { at: Date.now(), prs: list, error };
    prCache.set(appId, v);
    return v;
  };

  const status = async (appId: string, opts: { refresh?: boolean } = {}) => {
    const app = appOf(appId);
    const s = settings();
    const m = s.branches;
    const repo = repoOf(appId);
    const isRepo = existsSync(app.path) && !!tryGit(app.path, ['rev-parse', '--git-dir']);
    let fetchError: string | null = null;
    if (opts.refresh && repo?.created && isRepo) {
      const f = await run('git', [...CRED, 'fetch', '--prune', '--no-tags', 'origin'], { cwd: app.path });
      if (f.code !== 0) fetchError = f.stderr.trim().split('\n').pop() ?? 'fetch failed';
    }
    const branches = isRepo
      ? (
          tryGit(app.path, [
            'for-each-ref',
            'refs/heads',
            '--format=%(refname:short)%09%(objectname:short)%09%(committerdate:iso-strict)',
          ]) ?? ''
        )
          .split('\n')
          .filter(Boolean)
          .map((l) => {
            const [name = '', commit = '', at = ''] = l.split('\t');
            const remoteName = gf.remoteBranchOf(name, m);
            const tracked = !!tryGit(app.path, ['rev-parse', '--verify', '-q', `refs/remotes/origin/${remoteName}`]);
            const [behind, ahead] = tracked
              ? (
                  tryGit(app.path, [
                    'rev-list',
                    '--left-right',
                    '--count',
                    `refs/remotes/origin/${remoteName}...refs/heads/${name}`,
                  ]) ?? '0\t0'
                )
                  .split(/\s+/)
                  .map(Number)
              : [0, 0];
            return {
              name,
              remote: remoteName,
              kind: gf.branchKind(name, m),
              commit,
              at,
              tracked,
              ahead: ahead ?? 0,
              behind: behind ?? 0,
            };
          })
          .sort((a, b) => order(a.kind) - order(b.kind) || a.name.localeCompare(b.name))
      : [];
    const cur = versionOf(appId);
    const subjects =
      isRepo && branches.some((b) => b.name === m.development) ? subjectsSince(app.path, m.development) : [];
    const pr = repo?.created ? await prs(appId, !!opts.refresh) : { prs: [], error: null };
    const g6 = deps.gateStatus?.(appId, 'P6') ?? null;
    const g7 = deps.gateStatus?.(appId, 'P7') ?? null;
    return {
      appId,
      held: held(appId),
      isRepo,
      connected: !!repo?.created,
      repo,
      current: isRepo ? mainBranch(app.path) : null,
      model: m,
      branches,
      version: cur,
      next: gf.nextVersion(cur, subjects),
      unreleased: subjects.length,
      files: existsSync(app.path) ? gf.readVersionFiles(app.path) : [],
      environments: store.getSetting<gf.EnvMapping[]>(
        `app.${appId}.environments`,
        gf.environments(m, deps.backendOf?.(appId) ?? null),
      ),
      envKeys: existsSync(app.path) ? envKeys(appId, app.path) : [],
      prs: pr.prs,
      prError: pr.error,
      fetchError,
      gates: { g6, g7 },
      canRelease: g6 === 'approved' && !!repo?.releasePr,
      autoCreate: s.autoCreate && s.ownerConfirmed,
    };
  };

  /** New app (Screen 11): creates its repo when the setting is on and the owner is confirmed; held apps are skipped. */
  const onAppCreated = (appId: string) => {
    const s = settings();
    if (!s.autoCreate || !s.ownerConfirmed) return false;
    if (held(appId)) {
      event('skipped', { reason: 'on hold' }, appId);
      return false;
    }
    void connect(appId, { auto: true }).catch((e) =>
      store.notify({
        appId,
        source: 'GitHub',
        text: `${appOf(appId).name}: the GitHub repo was not created (${(e as Error).message}). Connect it from the Workspace.`,
        link: `/apps/${appId}/workspace`,
      }),
    );
    return true;
  };

  /** Module merges push develop; G6 approved opens the release pull request. */
  const attach = () =>
    store.onEvent((e: Ev) => {
      if (!e.appId) return;
      const appId = e.appId;
      const fail = (what: string) => (err: unknown) =>
        store.notify({
          appId,
          source: 'GitHub',
          text: `${appOf(appId).name}: ${what} failed: ${(err as Error).message}`,
          link: `/apps/${appId}/workspace`,
        });
      if (e.type === 'module.merged') {
        const d = JSON.parse(e.data) as { module: string };
        void onModuleMerged(appId, d.module).catch(fail('the push after the merge'));
      } else if (e.type === 'gate.decided') {
        const d = JSON.parse(e.data) as { phase: string; decision: string };
        if (d.phase === 'P6' && d.decision === 'approved' && repoOf(appId)?.created && !held(appId))
          void openReleasePr(appId).catch(fail('the release pull request'));
      }
    });

  /** github.* events, newest first (the command log and activity). */
  const log = (appId: string | null, limit = 50) =>
    store
      .events({ limit: 1000 })
      .filter((r) => String(r.type).startsWith('github.') && (!appId || r.app_id === appId))
      .slice(0, limit)
      .map((r) => {
        let data: Record<string, unknown> = {};
        try {
          data = JSON.parse(String(r.data ?? '{}'));
        } catch {
          /* keep empty */
        }
        return {
          seq: Number(r.seq),
          at: String(r.at),
          type: String(r.type).slice('github.'.length),
          appId: (r.app_id as string) ?? null,
          data,
        };
      });

  return {
    settings,
    setSettings,
    auth,
    startLogin,
    loginState,
    cancelLogin,
    repoOf,
    versionOf,
    status,
    connect,
    push,
    onModuleMerged,
    openReleasePr,
    createRelease,
    setupEnvironments,
    writeEnvProduction,
    onAppCreated,
    attach,
    log,
  };
}

const order = (k: gf.BranchKind) => ['production', 'development', 'release', 'hotfix', 'feature', 'other'].indexOf(k);

export type GitHub = ReturnType<typeof createGitHub>;
