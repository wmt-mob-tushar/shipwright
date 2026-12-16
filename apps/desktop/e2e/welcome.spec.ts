import { mkdirSync, mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type ElectronApplication, _electron as electron, expect, type Page, test } from '@playwright/test';
import { defaultRoles } from '../../../packages/router/src/index';
import type { Account } from '../../../packages/shared/src/index';
import { Store } from '../../../packages/store/src/index';

/**
 * Welcome wizard (Stage 1 · Set up the crew: frames c70Pfe/B7r6b0 … EKQA6/Y0Zo7) and auto assignment.
 * Setup is NOT done, so the app opens on /setup. A temp SHIPWRIGHT_HOME and HOME hold one Claude login (no real
 * credentials), one app and a role edited by hand. Mid-way a Codex login is added to the database, and the roles
 * and the app's crew.md move with it. No agent or paid CLI ever runs.
 */
let app: ElectronApplication;
let page: Page;
const shots = join(import.meta.dirname, '__screenshots__', 'actual');
const home = mkdtempSync(join(tmpdir(), 'sw-e2e-'));
const userHome = mkdtempSync(join(tmpdir(), 'sw-home-'));
const appsDir = mkdtempSync(join(tmpdir(), 'sw-apps-'));
const appPath = join(appsDir, 'pantrypal');

const login = (id: string, kind: Account['kind'], label: string): Account => ({
  id,
  kind,
  label,
  owner: 'you',
  configDir: join(home, 'accounts', id),
  keyName: null,
  plan: null,
  health: 'healthy',
  coolingUntil: null,
  reservePct: 0,
  slotsMax: 2,
  monthCapUsd: null,
});

test.beforeAll(async () => {
  mkdirSync(appPath, { recursive: true });
  const store = new Store(join(home, 'shipwright.db'));
  store.setSetting('accounts.unlinked.acc_claude_default', true);
  store.setSetting('accounts.unlinked.acc_codex_default', true);
  store.setSetting('apps.parentDir', appsDir);
  store.setSetting('startup.check', false);
  const a = store.registerApp({ name: 'PantryPal', path: appPath, color: '#D23B2E' });
  store.setSetting(`app.${a.id}.discovery`, true);
  store.upsertAccount(login('acc_claude_e2e', 'claude_login', 'Claude Max'));
  // A role the user tuned by hand: auto assignment keeps it.
  for (const r of defaultRoles('balanced')) store.setRole(r.role === 'release' ? { ...r, models: ['sonnet'] } : r);
  store.setSetting('role.release.userEdited', true);
  store.close();

  app = await electron.launch({
    args: [join(import.meta.dirname, '..', 'out', 'main', 'index.js'), `--user-data-dir=${join(home, 'chromium')}`],
    env: {
      ...process.env,
      HOME: userHome,
      CODEX_HOME: join(userHome, '.codex'),
      SHIPWRIGHT_HOME: home,
      SHIPWRIGHT_APPS_DIR: appsDir,
      SHIPWRIGHT_NO_OS_NOTIFY: '1',
    },
  });
  page = await app.firstWindow();
  await page.setViewportSize({ width: 1440, height: 1500 });
});
test.afterAll(async () => app?.close());

const main = () => page.locator('main');
/** Lets colour transitions finish before a screenshot. */
const settle = () => page.waitForTimeout(400);
const crewMd = () => readFileSync(join(appPath, '.shipwright', 'crew.md'), 'utf8');
const theme = async (t: 'dark' | 'light') => {
  await page.evaluate((v) => document.documentElement.setAttribute('data-theme', v), t);
  await page.waitForTimeout(300);
};

test('first run opens the wizard on the machine check', async () => {
  await expect(page).toHaveURL(/#\/setup$/, { timeout: 30_000 });
  await expect(main().getByTestId('setup-step-machine')).toBeVisible();
  await expect(main().getByText('Step 1 of 5 · Machine check')).toBeVisible();
  await expect(main().getByTestId('machine-tools')).toBeVisible();
  await expect(main().getByText('What happens after you add an app')).toBeVisible();
  await page.waitForTimeout(800);
  await settle();
  await page.screenshot({ path: join(shots, 'welcome-1-machine.png') });
});

test('providers: Claude only, so every role is assigned to Claude and the crew file says why', async () => {
  await main().getByTestId('setup-next').click();
  await expect(main().getByTestId('setup-step-providers')).toBeVisible();
  await expect(main().getByTestId('provider-claude')).toContainText('Claude Max');
  await expect(main().getByTestId('provider-codex')).toContainText('Not signed in');
  await expect(main().getByTestId('harnesses')).toBeVisible();
  await expect(main().getByText(/Only Claude Code is signed in/)).toBeVisible();
  await settle();
  await page.screenshot({ path: join(shots, 'welcome-2-providers-claude-only.png') });
  // The app's crew was installed for what can run now.
  await expect.poll(crewMd, { timeout: 15_000 }).toMatch(/analyst-b`\) \| Sonnet 5\.5 on Claude Code/);
});

test('models: preview per preset from signed-in providers, kept choices, then a Codex login moves roles', async () => {
  await main().getByTestId('setup-next').click();
  await expect(main().getByTestId('setup-step-models')).toBeVisible();
  const b = main().getByTestId('assign-analyst-b');
  await expect(b).toContainText('Sonnet 5.5');
  await expect(b).toContainText('Adjusted');
  await expect(b).toContainText(/different provider from Market analyst A/);
  await expect(main().getByTestId('assign-release')).toContainText('Kept your choice');

  // Resumable: a reload comes back to this step.
  await page.reload();
  await expect(main().getByTestId('setup-step-models')).toBeVisible({ timeout: 20_000 });

  // A Codex sign-in appears (written straight to the database, as a CLI sign-in in a terminal would be).
  const store = new Store(join(home, 'shipwright.db'));
  store.upsertAccount(login('acc_codex_e2e', 'codex_login', 'ChatGPT Pro'));
  store.close();
  await main().getByTestId('setup-back').click();
  await expect(main().getByTestId('provider-codex')).toContainText('ChatGPT Pro', { timeout: 15_000 });
  await expect(main().getByText(/Roles are assigned across Claude Code and Codex/)).toBeVisible({ timeout: 15_000 });
  await settle();
  await page.screenshot({ path: join(shots, 'welcome-2-providers-both.png') });
  await main().getByTestId('setup-next').click();
  await expect(b).toContainText('GPT-6.2-Sol', { timeout: 15_000 });
  await expect(b).toContainText('Auto');
  await expect(main().getByTestId('assign-release')).toContainText('Kept your choice');
  await expect.poll(crewMd, { timeout: 15_000 }).toMatch(/analyst-b`\) \| GPT-6\.2-Sol on Codex/);

  // Quality preview: the developer steps up to Opus.
  await main().getByTestId('preset-quality').click();
  await expect(main().getByTestId('assign-mobile-dev')).toContainText('Opus 5.5');
  await settle();
  await page.screenshot({ path: join(shots, 'welcome-3-models-dark.png'), fullPage: true });
  await theme('light');
  await settle();
  await page.screenshot({ path: join(shots, 'welcome-3-models-light.png'), fullPage: true });
  await theme('dark');
});

test('crew: roles with harness, model, team agent and skills; gaps highlighted', async () => {
  await main().getByTestId('setup-next').click();
  await expect(main().getByTestId('setup-step-crew')).toBeVisible();
  const dev = main().getByTestId('crew-mobile-dev');
  await expect(dev).toContainText('Opus 5.5'); // the Quality preset was applied on Continue
  await expect(dev).toContainText('Claude Code');
  await expect(main().getByTestId('crew-analyst-b')).toContainText('Codex');
  // Without a synced library, the skills rules name are gaps to find or generate.
  await expect(main().locator('[data-testid^="missing-"]').first()).toBeVisible();
  await settle();
  await page.screenshot({ path: join(shots, 'welcome-4-crew.png'), fullPage: true });
});

test('meet Rivet, then start the first app with the same crew', async () => {
  await main().getByTestId('setup-next').click();
  await expect(main().getByTestId('setup-step-rivet')).toBeVisible();
  await expect(main().getByTestId('meet-rivet')).toContainText('Claude Code, Codex');
  await expect(main().getByTestId('meet-rivet')).toContainText('Quality');
  await settle();
  await page.screenshot({ path: join(shots, 'welcome-5-rivet-dark.png') });
  await theme('light');
  await settle();
  await page.screenshot({ path: join(shots, 'welcome-5-rivet-light.png') });
  await theme('dark');

  await main().getByTestId('setup-start').click();
  await expect(page).toHaveURL(/#\/apps\/new/, { timeout: 15_000 });
  await expect(main().getByText('Crew for this app')).toBeVisible();
  await expect(main().getByTestId('newapp-crew-mobile-dev')).toContainText('Claude Code');
  await settle();
  await page.screenshot({ path: join(shots, 'welcome-6-newapp-crew.png') });
});

test('settings can run setup again', async () => {
  await page.evaluate(() => {
    window.location.hash = '/settings/models';
  });
  await page.getByTestId('run-setup-again').click();
  await expect(page).toHaveURL(/#\/setup$/);
  await expect(main().getByTestId('setup-step-machine')).toBeVisible();
});
