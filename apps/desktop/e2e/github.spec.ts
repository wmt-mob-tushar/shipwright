import { execFileSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type ElectronApplication, _electron as electron, expect, type Page, test } from '@playwright/test';
import { Store } from '../../../packages/store/src/index';

/**
 * Source control & releases with a fake `gh` on PATH (answers from e2e/fixtures/gh, every call recorded) and real
 * git pushing to a local bare repo that stands in for GitHub. Temp SHIPWRIGHT_HOME, HOME and --user-data-dir:
 * nothing touches the real GitHub, ~/.shipwright or ~/.gitconfig.
 */
let app: ElectronApplication;
let page: Page;
const shots = join(import.meta.dirname, '__screenshots__', 'actual');
const fx = join(import.meta.dirname, 'fixtures', 'gh');
const root = mkdtempSync(join(tmpdir(), 'sw-gh-e2e-'));
const home = join(root, 'shipwright');
const userHome = join(root, 'home');
const appsDir = join(root, 'apps');
const bin = join(root, 'bin');
const remotes = join(root, 'remotes');
const ghLog = join(root, 'gh.log');
const dir = join(appsDir, 'leafcheck');
let appId = '';
let heldId = '';

const git = (cwd: string, ...args: string[]) =>
  execFileSync(
    'git',
    ['-c', 'user.name=Seed', '-c', 'user.email=seed@localhost', '-c', 'commit.gpgsign=false', ...args],
    {
      cwd,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...process.env, HOME: userHome },
    },
  ).trim();
const bare = (...args: string[]) =>
  execFileSync('git', ['--git-dir', join(remotes, 'leafcheck.git'), ...args], { encoding: 'utf8' }).trim();

test.beforeAll(async () => {
  for (const d of [home, userHome, appsDir, bin, remotes, join(dir, 'docs')]) mkdirSync(d, { recursive: true });
  writeFileSync(
    join(bin, 'gh'),
    `#!/usr/bin/env bash
# Fake GitHub CLI for the e2e: fixtures, a local bare repo as "GitHub", every call recorded.
echo "gh $*" >> "${ghLog}"
FX="${fx}"
case "$*" in
  "auth status"*) cat "$FX/auth-status.txt" >&2 ;;
  "api user") cat "$FX/api-user.json" ;;
  "api user/orgs") cat "$FX/api-orgs.json" ;;
  "repo create"*)
    repo="$3"; name="\${repo#*/}"; src=""
    while [ $# -gt 0 ]; do [ "$1" = "--source" ] && src="$2"; shift; done
    git init -q --bare "${remotes}/$name.git"
    git -C "$src" remote add origin "${remotes}/$name.git"
    sed "s#{{repo}}#$repo#g" "$FX/repo-create.txt" ;;
  *"/protection"*)
    cat > /dev/null
    case "$*" in
      *"branches/main/"*) echo "gh: Upgrade to GitHub Pro or make this repository public to enable this feature. (HTTP 403)" >&2; exit 1 ;;
      *) echo "{}" ;;
    esac ;;
  "pr list"*) cat "$FX/pr-list.json" ;;
  "pr create"*) echo "https://github.com/acme-mobile/leafcheck/pull/7" ;;
  "pr view"*) echo '{"state":"OPEN"}' ;;
  "auth git-credential"*) exit 0 ;;
  *) echo "fake gh: unexpected $*" >&2; exit 1 ;;
esac
`,
  );
  chmodSync(join(bin, 'gh'), 0o755);

  // An app with a git history on main, and a second one on hold.
  writeFileSync(join(dir, 'docs', '04-architecture.md'), '# LeafCheck: architecture\n\n## Data\nPlants, scans.\n');
  writeFileSync(join(dir, 'pubspec.yaml'), 'name: leafcheck\ndescription: Snap a plant\nversion: 1.0.0+1\n');
  writeFileSync(join(dir, '.gitignore'), '.shipwright/\n.codegraph/\n.env\n.env.*\n');
  writeFileSync(join(dir, 'README.md'), '# LeafCheck\n');
  git(dir, 'init', '-q', '-b', 'main');
  git(dir, 'add', '-A');
  git(dir, 'commit', '-qm', 'docs: intake for LeafCheck');
  const heldDir = join(appsDir, 'leafdoc');
  mkdirSync(heldDir, { recursive: true });
  git(heldDir, 'init', '-q', '-b', 'main');
  git(heldDir, 'commit', '-q', '--allow-empty', '-m', 'chore: initial commit');

  const store = new Store(join(home, 'shipwright.db'));
  store.setSetting('firstRun.done', true);
  store.setSetting('startup.check', false);
  store.setSetting('accounts.unlinked.acc_claude_default', true);
  store.setSetting('accounts.unlinked.acc_codex_default', true);
  store.setSetting('apps.parentDir', appsDir);
  const a = store.registerApp({ name: 'LeafCheck', path: dir, color: '#2F8F5B' });
  const h = store.registerApp({ name: 'LeafDoc', path: heldDir, color: '#8A6D3B' });
  appId = a.id;
  heldId = h.id;
  for (const x of [a, h]) store.setSetting(`app.${x.id}.discovery`, false);
  store.setSetting(`app.${h.id}.hold`, true);
  store.close();

  const env: Record<string, string> = { ...(process.env as Record<string, string>) };
  app = await electron.launch({
    args: [join(import.meta.dirname, '..', 'out', 'main', 'index.js'), `--user-data-dir=${join(home, 'chromium')}`],
    env: {
      ...env,
      HOME: userHome,
      PATH: `${bin}:${env.PATH ?? ''}`,
      SHIPWRIGHT_HOME: home,
      SHIPWRIGHT_APPS_DIR: appsDir,
      SHIPWRIGHT_NO_OS_NOTIFY: '1',
    },
  });
  page = await app.firstWindow();
  await page.setViewportSize({ width: 1440, height: 980 });
});

test.afterAll(async () => {
  await app?.close();
});

const main = () => page.locator('main');
const go = async (hash: string) => {
  await page.evaluate((h) => {
    window.location.hash = h;
  }, hash);
};
const theme = async (t: 'dark' | 'light') => {
  await page.evaluate((v) => document.documentElement.setAttribute('data-theme', v), t);
  await page.waitForTimeout(400);
};
const shoot = async (name: string) => {
  await theme('dark');
  await page.screenshot({ path: join(shots, `${name}-dark.png`) });
  await theme('light');
  await page.screenshot({ path: join(shots, `${name}-light.png`) });
  await theme('dark');
};

test('Settings › Source control: the gh login, owner confirmation and repo defaults', async () => {
  await go('#/settings/source-control');
  const sc = main().getByTestId('source-control');
  await expect(sc).toBeVisible({ timeout: 30_000 });
  await expect(sc.getByTestId('gh-account')).toContainText('Signed in as tester', { timeout: 20_000 });
  await expect(sc.getByTestId('gh-account')).toContainText('acme-mobile');
  // Automatic repos wait for the owner to be confirmed once; pick the organisation, then confirm.
  await sc.getByTestId('gh-owner').selectOption('acme-mobile');
  await expect(sc.getByTestId('gh-confirm')).toContainText('acme-mobile');
  await sc.getByTestId('gh-confirm').getByRole('button', { name: 'Use acme-mobile' }).click();
  await expect(sc.getByTestId('gh-confirm')).toHaveCount(0);
  await expect(sc.getByRole('switch', { name: 'Create a repo for every new app automatically' })).toHaveAttribute(
    'aria-checked',
    'true',
  );
  await shoot('source-control');
});

test('Workspace: connect to GitHub, branches, push now; held apps never connect', async () => {
  test.setTimeout(120_000);
  await go(`#/apps/${heldId}/workspace`);
  await expect(main().getByTestId('ws-github')).toContainText('On hold', { timeout: 30_000 });
  await expect(main().getByTestId('gh-connect')).toHaveCount(0);

  await go(`#/apps/${appId}/workspace`);
  const rail = main().getByTestId('ws-github');
  await expect(rail.getByTestId('gh-connect')).toBeVisible({ timeout: 30_000 });
  await rail.getByTestId('gh-connect').click();
  await expect(rail.getByTestId('gh-repo')).toContainText('acme-mobile/leafcheck', { timeout: 30_000 });
  await expect(rail.getByTestId('gh-current')).toContainText('Development');
  await expect(rail.getByTestId('gh-current')).toContainText('develop');
  await expect(rail.getByTestId('gh-prs')).toContainText('Release v0.1.0');
  // "GitHub" (the bare repo) has production and development; the app folder works on develop.
  expect(bare('rev-parse', 'refs/heads/main')).toBe(git(dir, 'rev-parse', 'main'));
  expect(bare('rev-parse', 'refs/heads/develop')).toBe(git(dir, 'rev-parse', 'develop'));
  expect(git(dir, 'symbolic-ref', '--short', 'HEAD')).toBe('develop');
  const calls = readFileSync(ghLog, 'utf8');
  expect(calls).toContain(`gh repo create acme-mobile/leafcheck --private --source ${dir} --remote origin`);
  expect(calls).toContain('repos/acme-mobile/leafcheck/branches/main/protection');
  expect(calls).not.toContain('gh repo create acme-mobile/leafdoc');
  // Commits are the person's (gh name, noreply email: this HOME has no git identity) with the Shipwright trailer.
  expect(git(dir, 'log', '-1', '--format=%an|%ae|%s')).toBe(
    'Test Person|4242+tester@users.noreply.github.com|chore: set up branches and environments',
  );
  await shoot('workspace-github');

  // A new commit on develop: Push now sends it.
  writeFileSync(join(dir, 'CONTRIBUTING.md'), '# Contributing\n');
  git(dir, 'add', '-A');
  git(dir, 'commit', '-qm', 'docs: contributing');
  await page.getByRole('button', { name: 'Fetch and refresh' }).first().click();
  await expect(rail.getByTestId('gh-current')).toContainText('1 ahead', { timeout: 20_000 });
  await rail.getByTestId('gh-push').click();
  await expect(page.getByText('Pushed develop', { exact: true })).toBeVisible({ timeout: 20_000 });
  expect(bare('rev-parse', 'refs/heads/develop')).toBe(git(dir, 'rev-parse', 'develop'));
});

test('Releases: version, branches with environments, PRs with checks, release behind G6', async () => {
  await go(`#/apps/${appId}/releases`);
  const card = main().getByTestId('gh-card');
  await expect(card).toBeVisible({ timeout: 30_000 });
  await expect(card.getByTestId('gh-version')).toContainText('v0.1.0');
  await expect(card.getByTestId('gh-branches')).toContainText('Production');
  await expect(card.getByTestId('gh-branches')).toContainText('Development');
  await expect(card.getByTestId('gh-pr-list')).toContainText('#7');
  await expect(card.getByTestId('gh-pr-list')).toContainText('feature/feed → develop');
  await expect(card.getByTestId('gh-envs')).toContainText('.env.production');
  // No release before G6 and the release pull request.
  await expect(card.getByTestId('gh-release')).toBeDisabled();
  await card.scrollIntoViewIfNeeded();
  await shoot('releases-github');

  // Everything that left the machine is in the command log, exactly as it ran.
  await go('#/settings/source-control');
  const log = main().getByTestId('gh-log');
  await expect(log).toContainText(`gh repo create acme-mobile/leafcheck --private --source ${dir} --remote origin`, {
    timeout: 20_000,
  });
  await expect(log).toContainText('git push --no-verify -u origin refs/heads/develop:refs/heads/develop');
});
