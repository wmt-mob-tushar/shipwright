import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type ElectronApplication, _electron as electron, expect, type Page, test } from '@playwright/test';
import { Store } from '../../../packages/store/src/index';

/**
 * Marketplace › Connectors: the app's own documents say which services it needs (Supabase from its stack and
 * dependencies, Stripe from its PRD); connecting one stores its key (in-memory test keychain here) and never shows
 * the value again. Pipeline › Changes: a change asked after work exists is recorded and shown with its progress.
 * Temp SHIPWRIGHT_HOME and HOME; the app is on hold, so nothing runs.
 */
let app: ElectronApplication;
let page: Page;
let appId = '';
const home = mkdtempSync(join(tmpdir(), 'sw-e2e-cx-'));
const fakeHome = mkdtempSync(join(tmpdir(), 'sw-e2e-home-'));
const appsDir = mkdtempSync(join(tmpdir(), 'sw-apps-'));
const leaf = join(appsDir, 'leafcheck');

const put = (root: string, rel: string, text: string) => {
  mkdirSync(join(root, rel, '..'), { recursive: true });
  writeFileSync(join(root, rel), text);
};

test.beforeAll(async () => {
  put(leaf, 'docs/03-prd.md', '# PRD\n\nPremium plans are paid on the web with Stripe checkout.\n');
  put(leaf, 'pubspec.yaml', 'name: leafcheck\ndependencies:\n  supabase_flutter: ^2.0.0\n');
  execFileSync('git', ['init', '-q', '-b', 'main', leaf]);
  const store = new Store(join(home, 'shipwright.db'));
  store.setSetting('firstRun.done', true);
  store.setSetting('accounts.unlinked.acc_claude_default', true);
  store.setSetting('accounts.unlinked.acc_codex_default', true);
  store.setSetting('apps.parentDir', appsDir);
  const a = store.registerApp({ name: 'LeafCheck', path: leaf, color: '#178A4C' });
  appId = a.id;
  store.setSetting(`app.${a.id}.discovery`, false);
  store.setSetting(`app.${a.id}.hold`, true);
  store.close();

  app = await electron.launch({
    args: [join(import.meta.dirname, '..', 'out', 'main', 'index.js'), `--user-data-dir=${join(home, 'chromium')}`],
    env: {
      ...process.env,
      HOME: fakeHome,
      SHIPWRIGHT_HOME: home,
      SHIPWRIGHT_APPS_DIR: appsDir,
      SHIPWRIGHT_NO_OS_NOTIFY: '1',
      SHIPWRIGHT_TEST_SECRETS: '1',
    },
  });
  page = await app.firstWindow();
  await page.setViewportSize({ width: 1440, height: 1000 });
});
test.afterAll(async () => app?.close());

test('Connectors: what the app needs, connecting one, and the key never shown again', async () => {
  await page.evaluate(() => {
    window.location.hash = '#/marketplace?tab=connectors';
  });
  const cx = page.getByTestId('connectors');
  await expect(cx).toBeVisible();
  const supa = page.getByTestId('rec-supabase');
  await expect(supa).toContainText('Needed');
  await expect(supa).toContainText('the app’s stack uses it');
  const stripe = page.getByTestId('rec-stripe');
  await expect(stripe).toContainText('Suggested');
  await expect(stripe).toContainText('docs/03-prd.md');
  await expect(cx).toContainText('Built in');

  await stripe.getByRole('button', { name: 'Connect' }).click();
  await page.locator('input[type="password"]').fill('sk_test_e2e_secret_value');
  await page.getByRole('button', { name: 'Connect', exact: true }).last().click();
  await expect(stripe).toContainText('Connected');
  await expect(stripe.getByRole('switch')).toHaveAttribute('aria-checked', 'true');
  await expect(page.locator('body')).not.toContainText('sk_test_e2e_secret_value');
});

test('Pipeline › Changes: ask for a change and see it recorded', async () => {
  await page.evaluate((id) => {
    window.location.hash = `#/apps/${id}`;
  }, appId);
  const card = page.getByTestId('changes-card');
  await expect(card).toBeVisible();
  await card.getByRole('button', { name: 'Ask for a change' }).click();
  await card.getByLabel('Change title').fill('Stripe instead of in-app purchase');
  await card.getByLabel('What to change').fill('Use the Stripe SDK for payments instead of Google Play billing.');
  await card.getByRole('button', { name: 'Apply change' }).click();
  await expect(card).toContainText('Stripe instead of in-app purchase');
  await expect(card.getByRole('button', { name: 'Revert' })).toBeVisible();
});
