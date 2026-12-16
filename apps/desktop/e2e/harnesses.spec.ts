import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type ElectronApplication, _electron as electron, expect, type Page, test } from '@playwright/test';
import { type Account, newId } from '../../../packages/shared/src/index';
import { Store } from '../../../packages/store/src/index';

/**
 * Settings › Harnesses (frames IFwLU dark / A0UrZv light, PNGs in __screenshots__/design). Two Claude logins with
 * limit windows and sessions are seeded into a temp SHIPWRIGHT_HOME; HOME is a temp folder too, so the "machine
 * login" is a fake ~/.claude made here and the person's real logins are never read or linked. Installed CLIs are
 * detected for real (`--version` only); no session, sign-in or install ever runs.
 */
let app: ElectronApplication;
let page: Page;
const shots = join(import.meta.dirname, '__screenshots__', 'actual');
const sw = mkdtempSync(join(tmpdir(), 'sw-e2e-'));
const home = mkdtempSync(join(tmpdir(), 'sw-home-'));

const ago = (min: number) => new Date(Date.now() - min * 60_000).toISOString();
const ahead = (min: number) => new Date(Date.now() + min * 60_000).toISOString();

const account = (id: string, label: string, configDir: string): Account => ({
  id,
  kind: 'claude_login',
  label,
  owner: 'you',
  configDir,
  keyName: null,
  plan: null,
  health: 'healthy',
  coolingUntil: null,
  reservePct: 0,
  slotsMax: 4,
  monthCapUsd: null,
});

/** A fake Claude login folder: the email file the identity reader uses, and an empty credential marker. */
function claudeFolder(dir: string, jsonAt: string, email: string, tier: string) {
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, '.credentials.json'), '{}');
  writeFileSync(jsonAt, JSON.stringify({ oauthAccount: { emailAddress: email, userRateLimitTier: tier } }));
}

test.beforeAll(async () => {
  const machine = join(home, '.claude');
  const ci = join(home, '.claude-ci');
  claudeFolder(machine, join(home, '.claude.json'), 'mobile@webmobtech.com', 'default_claude_max_20x');
  claudeFolder(ci, join(ci, '.claude.json'), 'ci-runner@webmobtech.com', 'team');

  const store = new Store(join(sw, 'shipwright.db'));
  store.setSetting('firstRun.done', true);
  store.setSetting('startup.check', false);
  for (const p of ['codex', 'gemini', 'opencode', 'kimi', 'ollama'])
    store.setSetting(`accounts.unlinked.acc_${p}_default`, true);
  store.upsertAccount(account('acc_claude_default', 'Claude Max', machine));
  store.upsertAccount(account('acc_ci', 'CI runner', ci));
  const usage = (accountId: string, window: '5h' | '7d' | '7d_opus', usedPct: number, resetsAt: string) =>
    store.setUsage({ accountId, window, usedPct, resetsAt, source: 'seed', readAt: ago(2) });
  usage('acc_claude_default', '5h', 45, ahead(150));
  usage('acc_claude_default', '7d', 13, ahead(6 * 1440));
  usage('acc_claude_default', '7d_opus', 22, ahead(6 * 1440));
  usage('acc_ci', '5h', 12, ahead(185));
  usage('acc_ci', '7d', 21, ahead(8 * 1440));
  for (const [role, model] of [
    ['plan', 'opus'],
    ['build', 'sonnet'],
    ['cheap', 'haiku'],
    ['vision', 'sonnet'],
  ])
    store.setChain(role, [
      { accountId: 'acc_claude_default', model },
      { accountId: 'acc_ci', model },
    ]);
  for (const [accountId, fresh, cached] of [
    ['acc_claude_default', 82_000, 300_200],
    ['acc_ci', 9_000, 31_000],
  ] as const)
    store.insertSession({
      id: newId('ses_'),
      appId: null,
      role: 'mobile-dev',
      task: 'seeded',
      cli: 'claude',
      accountId,
      model: 'sonnet',
      effort: 'medium',
      cwd: sw,
      pid: null,
      state: 'ended',
      parentId: null,
      lineage: 'new',
      cliSessionId: null,
      turns: 6,
      freshTokens: fresh,
      cacheReadTokens: cached,
      outputTokens: 4000,
      costUsd: 0.4,
      startedAt: ago(1440),
      lastEventAt: ago(1400),
      transcriptPath: null,
      summary: null,
      command: '',
    });
  store.close();

  app = await electron.launch({
    args: [join(import.meta.dirname, '..', 'out', 'main', 'index.js'), `--user-data-dir=${join(sw, 'chromium')}`],
    env: {
      ...process.env,
      HOME: home,
      SHIPWRIGHT_HOME: sw,
      SHIPWRIGHT_NO_OS_NOTIFY: '1',
      SHIPWRIGHT_NO_CLI_LOGOUT: '1',
      // ChatGPT's workspace list for the seeded Codex login (no test reaches ChatGPT).
      SHIPWRIGHT_WORKSPACES_FIXTURE: JSON.stringify({
        accounts: {
          'ws-biz-0001': {
            account: { account_id: 'ws-biz-0001', name: 'Acme', plan_type: 'team', structure: 'workspace' },
          },
          'ws-per-0002': { account: { account_id: 'ws-per-0002', plan_type: 'plus', structure: 'personal' } },
          default: { account: { account_id: 'ws-per-0002', plan_type: 'plus', structure: 'personal' } },
        },
      }),
    },
  });
  page = await app.firstWindow();
  await page.setViewportSize({ width: 1440, height: 916 });
});

test.afterAll(async () => app?.close());

const go = async (hash: string) => {
  await page.evaluate((h) => {
    window.location.hash = h;
  }, hash);
};
const theme = async (t: 'dark' | 'light') => {
  await page.evaluate((v) => document.documentElement.setAttribute('data-theme', v), t);
  await page.waitForTimeout(300);
};
const panel = () => page.getByTestId('harnesses');
const card = (email: string) => panel().getByTestId('harness-account').filter({ hasText: email });

test('Settings › Accounts opens the Harnesses screen with every harness and real install state', async () => {
  await go('#/settings/accounts');
  await expect(page.getByRole('heading', { name: 'Harnesses', level: 1 })).toBeVisible({ timeout: 30_000 });
  await expect(panel().getByText('Each harness is a CLI Shipwright starts as a session.')).toBeVisible();
  const list = panel().getByRole('navigation', { name: 'Harnesses' });
  for (const name of [
    'Claude Code',
    'Codex',
    'Gemini CLI',
    'GitHub Copilot',
    'OpenCode',
    'Cursor CLI',
    'Aider',
    'Kimi',
    'Amp',
    'Droid',
    'Ollama',
  ])
    await expect(list.getByRole('button', { name: new RegExp(`^${name}`) })).toBeVisible({ timeout: 30_000 });
  // Cloud is honest: not set up, so it can't be picked.
  await expect(panel().getByRole('button', { name: 'Cloud' })).toBeDisabled();
  // The same screen also lives at /settings/harnesses.
  await go('#/settings/harnesses');
  await expect(page.getByRole('heading', { name: 'Harnesses', level: 1 })).toBeVisible();
});

test('Claude Code: logins with limits, tokens, default and the sign-in dialog', async () => {
  await expect(card('mobile@webmobtech.com')).toContainText('Default for new tasks', { timeout: 20_000 });
  await expect(card('mobile@webmobtech.com')).toContainText('Session (5h)');
  await expect(card('mobile@webmobtech.com')).toContainText('45% used');
  await expect(card('mobile@webmobtech.com')).toContainText('Weekly · Opus');
  await expect(card('mobile@webmobtech.com')).toContainText('382.2K tokens in Shipwright, last 30 days');
  await expect(card('ci-runner@webmobtech.com')).toContainText('CLAUDE_CONFIG_DIR=');
  await expect(card('ci-runner@webmobtech.com')).not.toContainText('Default for new tasks');

  // Make default = first in Claude's fallback order.
  await card('ci-runner@webmobtech.com').getByRole('button', { name: 'Make default' }).click();
  await expect(card('ci-runner@webmobtech.com')).toContainText('Default for new tasks');
  await card('mobile@webmobtech.com').getByRole('button', { name: 'Make default' }).click();
  await expect(card('mobile@webmobtech.com')).toContainText('Default for new tasks');

  // + opens the add-login dialog with this machine's login and the browser / device flows.
  await panel().getByRole('button', { name: 'Add account' }).click();
  await expect(page.getByText('Add a Claude account')).toBeVisible();
  await expect(page.getByRole('button', { name: /Sign in with the browser/ })).toBeVisible();
  await expect(page.getByRole('button', { name: /Sign in on another device/ })).toBeVisible();
  await page.getByRole('button', { name: 'Cancel' }).click();
  await expect(page.getByText('Add a Claude account')).toBeHidden();

  // Sign in again offers the CLI's own sign-in for that folder, without starting it.
  await card('ci-runner@webmobtech.com').getByRole('button', { name: 'Sign in again' }).click();
  await expect(page.getByText('Sign in again · ci-runner@webmobtech.com')).toBeVisible();
  await page.getByRole('button', { name: 'Cancel' }).click();
});

test('screenshots match the frames (dark and light)', async () => {
  await page.mouse.move(0, 0);
  await theme('dark');
  await page.screenshot({ path: join(shots, 'harnesses-dark.png') });
  await theme('light');
  await page.screenshot({ path: join(shots, 'harnesses-light.png') });
  await theme('dark');
});

test('Models, Health, Routing and Import tabs show stored data', async () => {
  const tab = (name: string) => panel().getByRole('tab', { name });
  await tab('Models').click();
  await expect(panel().getByText('Opus 5.5')).toBeVisible();
  await expect(panel().getByText('Haiku 5.5')).toBeVisible();
  await tab('Health').click();
  await expect(panel().getByText('Sessions, 30 days')).toBeVisible();
  await expect(panel().getByText(/No errors from Claude Code sessions/)).toBeVisible();
  await tab('Routing').click();
  await expect(panel().getByText('Fallback order')).toBeVisible();
  await expect(panel().getByText('When a limit is close')).toBeVisible();
  await tab('Import').click();
  await expect(panel().getByText('History on this machine')).toBeVisible();
  await expect(panel().getByText('Claude Code transcripts').first()).toBeVisible();
  await tab('Account').click();
});

test('a harness without an adapter says so, and an install shows the exact command', async () => {
  const list = panel().getByRole('navigation', { name: 'Harnesses' });
  await list.getByRole('button', { name: /^Aider/ }).click();
  await expect(panel().getByText("Shipwright can't drive Aider yet")).toBeVisible();
  await expect(panel().getByText('No adapter yet: Aider has no JSON or stream output mode.')).toBeVisible();
  const install = panel().getByRole('button', { name: 'Install', exact: true });
  if (await install.isVisible()) {
    await install.click();
    await expect(
      page.locator('pre', { hasText: 'python -m pip install aider-install && aider-install' }),
    ).toBeVisible();
    await page.getByRole('button', { name: 'Cancel' }).click();
  }
  // Ollama is driven locally: its card offers linking this machine's server, never a sign-in.
  await list.getByRole('button', { name: /^Ollama/ }).click();
  await expect(panel().getByText('Lane 1 · local')).toBeVisible();
  await list.getByRole('button', { name: /^Claude Code/ }).click();
});

test('Log out removes a Shipwright login after confirming', async () => {
  // The confirmation is inside the card (no browser dialog); Cancel keeps the login.
  await card('ci-runner@webmobtech.com').getByRole('button', { name: 'Log out' }).click();
  const confirm = card('ci-runner@webmobtech.com').getByTestId('logout-confirm');
  await expect(confirm).toBeVisible();
  await confirm.getByRole('button', { name: 'Cancel' }).click();
  await expect(confirm).toHaveCount(0);
  await card('ci-runner@webmobtech.com').getByRole('button', { name: 'Log out' }).click();
  await card('ci-runner@webmobtech.com').getByTestId('logout-confirm').getByRole('button', { name: 'Log out' }).click();
  await expect(card('ci-runner@webmobtech.com')).toHaveCount(0);
  await expect(card('mobile@webmobtech.com')).toContainText('Default for new tasks');
});

test('Log out of a login Shipwright made deletes its sign-in folder, so no credential is left', async () => {
  const dir = join(sw, 'accounts', 'acc_own');
  claudeFolder(dir, join(dir, '.claude.json'), 'own-login@example.com', 'pro');
  const store = new Store(join(sw, 'shipwright.db'));
  store.upsertAccount(account('acc_own', 'Own login', dir));
  store.close();
  await page.reload();
  await go('#/settings/harnesses');
  await card('own-login@example.com').getByRole('button', { name: 'Log out' }).click();
  const confirm = card('own-login@example.com').getByTestId('logout-confirm');
  await expect(confirm).toContainText('signs it out and deletes its sign-in folder');
  await confirm.getByRole('button', { name: 'Log out' }).click();
  await expect(card('own-login@example.com')).toHaveCount(0);
  expect(existsSync(dir)).toBe(false);
});

test('Codex: one email in two ChatGPT workspaces shows both with their plans, and adds the other pinned to it', async () => {
  const dir = join(sw, 'accounts', 'acc_cx_biz');
  mkdirSync(dir, { recursive: true });
  const claims = {
    email: 'team@example.com',
    'https://api.openai.com/auth': { chatgpt_plan_type: 'team', chatgpt_account_id: 'ws-biz-0001', organizations: [] },
  };
  const jwt = `e30.${Buffer.from(JSON.stringify(claims)).toString('base64url')}.sig`;
  writeFileSync(
    join(dir, 'auth.json'),
    JSON.stringify({ tokens: { id_token: jwt, access_token: 'fake', account_id: 'ws-biz-0001' } }),
  );
  const store = new Store(join(sw, 'shipwright.db'));
  store.upsertAccount({ ...account('acc_cx_biz', 'ChatGPT login', dir), kind: 'codex_login', slotsMax: 2 });
  store.close();
  await page.reload();
  await go('#/settings/harnesses');
  await panel()
    .getByRole('navigation', { name: 'Harnesses' })
    .getByRole('button', { name: /^Codex/ })
    .click();
  const c = card('team@example.com');
  const ws = c.getByTestId('account-workspaces');
  await expect(ws).toContainText('ChatGPT workspaces of team@example.com', { timeout: 20_000 });
  await expect(ws.getByTestId('workspace-row')).toHaveCount(2);
  await expect(ws.getByTestId('workspace-row').filter({ hasText: 'Acme' })).toContainText('Business');
  await expect(ws.getByTestId('workspace-row').filter({ hasText: 'Acme' })).toContainText('This login');
  await expect(ws.getByTestId('workspace-row').filter({ hasText: 'Personal' })).toContainText('Plus');
  // The card names the workspace and plan once, and the login took the name of what it signed in to.
  await expect(c).toContainText('Acme · Business');
  await expect(c).not.toContainText('Business · ChatGPT Business');

  await ws.getByRole('button', { name: 'Add as its own login' }).click();
  await expect(page.getByText('Add the Personal workspace (Plus)')).toBeVisible();
  await expect(page.getByText('the ChatGPT sign-in offers only this workspace')).toBeVisible();
  await page.getByRole('button', { name: /Run it in a terminal instead/ }).click();
  const before = new Set(readdirSync(join(sw, 'accounts')));
  await page.getByRole('button', { name: 'Show the command' }).click();
  await expect(page.getByText('Run this in a terminal and sign in.')).toBeVisible();
  const made = readdirSync(join(sw, 'accounts')).filter((d) => !before.has(d));
  expect(made).toHaveLength(1);
  expect(readFileSync(join(sw, 'accounts', made[0]!, 'config.toml'), 'utf8')).toBe(
    'forced_chatgpt_workspace_id = "ws-per-0002"\n',
  );
  await page.getByRole('button', { name: 'Cancel' }).click();
});
