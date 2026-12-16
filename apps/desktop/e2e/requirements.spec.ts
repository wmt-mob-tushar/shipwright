import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type ElectronApplication, _electron as electron, expect, type Page, test } from '@playwright/test';
import { Store } from '../../../packages/store/src/index';

/**
 * Requirements strip (main/requirements.ts) on the Pipeline (the next phase) and the Build plan (every phase ahead).
 * The only login is an expired Claude sign-in, so the Plan roles have no runnable model: "Sign in to Claude Code
 * again" is required (and becomes a Needs-you item). The Supabase stack adds optional services that aren't
 * connected here. Temp SHIPWRIGHT_HOME, temp HOME, own --user-data-dir; nothing runs. Screenshots dark and light.
 */
let app: ElectronApplication;
let page: Page;
const shots = join(import.meta.dirname, '__screenshots__', 'actual');
const home = mkdtempSync(join(tmpdir(), 'sw-e2e-'));
const userHome = mkdtempSync(join(tmpdir(), 'sw-home-'));
const appsDir = mkdtempSync(join(tmpdir(), 'sw-apps-'));
let appId = '';

test.beforeAll(async () => {
  const dir = join(appsDir, 'leafcheck');
  mkdirSync(join(dir, 'docs'), { recursive: true });
  writeFileSync(
    join(dir, 'docs', '00-intake.md'),
    '---\nstatus: approved\nowner: you\nplatforms: [android, ios]\ndiscovery: no\n---\n# LeafCheck · intake\n\n**Idea.** Remind busy people to water their plants.\n',
  );
  const store = new Store(join(home, 'shipwright.db'));
  store.setSetting('firstRun.done', true);
  store.setSetting('startup.check', false);
  store.setSetting('accounts.unlinked.acc_claude_default', true);
  store.setSetting('accounts.unlinked.acc_codex_default', true);
  store.setSetting('apps.parentDir', appsDir);
  store.upsertAccount({
    id: 'acc_max',
    kind: 'claude_login',
    label: 'Claude Max',
    owner: 'you',
    configDir: join(userHome, '.claude-max'),
    keyName: null,
    plan: null,
    health: 'expired',
    coolingUntil: null,
    reservePct: 0,
    slotsMax: 2,
    monthCapUsd: null,
  });
  appId = store.registerApp({ name: 'LeafCheck', path: dir, color: '#2F9E6B' }).id;
  store.setSetting(`app.${appId}.discovery`, false);
  store.setSetting(`app.${appId}.stack`, {
    mobile: 'flutter',
    backend: 'supabase',
    web: null,
    flutterState: 'riverpod',
  });
  store.close();
  app = await electron.launch({
    args: [join(import.meta.dirname, '..', 'out', 'main', 'index.js'), `--user-data-dir=${join(home, 'chromium')}`],
    env: {
      ...process.env,
      HOME: userHome,
      SHIPWRIGHT_HOME: home,
      SHIPWRIGHT_APPS_DIR: appsDir,
      SHIPWRIGHT_NO_OS_NOTIFY: '1',
    },
  });
  page = await app.firstWindow();
  await page.setViewportSize({ width: 1440, height: 1000 });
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

test('Pipeline shows what the next phase needs, required first', async () => {
  await go(`#/apps/${appId}`);
  const strip = page.getByTestId('requirements-strip');
  await expect(strip).toBeVisible({ timeout: 20_000 });
  await expect(strip).toContainText('P3');
  const login = page.locator('[data-req="login:claude"]');
  await expect(login).toContainText('Sign in to Claude Code again');
  await expect(login).toContainText('required');
  await expect(login.getByRole('button', { name: /Sign in · Providers/ })).toBeVisible();
  for (const t of ['dark', 'light'] as const) {
    await theme(t);
    await strip.scrollIntoViewIfNeeded();
    await page.screenshot({ path: join(shots, `requirements-pipeline-${t}.png`) });
  }
});

test('Build plan lists every phase ahead, with optional services marked not connected', async () => {
  await go(`#/apps/${appId}/plan`);
  const strip = page.getByTestId('requirements-strip');
  await expect(strip).toBeVisible({ timeout: 20_000 });
  await expect(page.locator('[data-req="login:claude"]')).toContainText('required');
  const supa = page.locator('[data-req="service:supabase"]');
  await expect(supa).toContainText('optional · not connected');
  await expect(supa.getByRole('button', { name: /Connect · Settings › Connections/ })).toBeVisible();
  for (const t of ['dark', 'light'] as const) {
    await theme(t);
    await strip.scrollIntoViewIfNeeded();
    await page.screenshot({ path: join(shots, `requirements-buildplan-${t}.png`) });
  }
  // Clicking an optional item's link opens Settings › Connections.
  await supa.getByRole('button', { name: /Connect/ }).click();
  await expect(page).toHaveURL(/#\/settings\/connections/);
});

test('the required item is one Needs-you item, not one per role or phase', async () => {
  const store = new Store(join(home, 'shipwright.db'));
  const open = store.needs().filter((n) => n.status === 'open' && n.title.startsWith('Sign in to Claude Code'));
  store.close();
  expect(open).toHaveLength(1);
});
