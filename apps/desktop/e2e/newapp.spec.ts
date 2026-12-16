import { existsSync, mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type ElectronApplication, _electron as electron, expect, type Page, test } from '@playwright/test';

/** 11 New app: creates an app from an idea and checks that its folder, documents and whole crew were set up. */
let app: ElectronApplication;
let page: Page;
const shots = join(import.meta.dirname, '__screenshots__', 'actual');
const appsDir = mkdtempSync(join(tmpdir(), 'sw-apps-'));

test.beforeAll(async () => {
  app = await electron.launch({
    args: [join(import.meta.dirname, '..', 'out', 'main', 'index.js')],
    env: { ...process.env, SHIPWRIGHT_HOME: mkdtempSync(join(tmpdir(), 'sw-e2e-')), SHIPWRIGHT_APPS_DIR: appsDir },
  });
  page = await app.firstWindow();
  await page.setViewportSize({ width: 1440, height: 1000 });
  // Leave the welcome wizard right away (marks setup done).
  await page.getByTestId('setup-later').click({ timeout: 30_000 });
});
test.afterAll(async () => app?.close());

test('New app creates the folder, documents and every agent', async () => {
  test.setTimeout(90_000);
  await page.getByRole('button', { name: 'New app' }).first().click();
  await expect(page.getByText('What do you want to build?')).toBeVisible();
  await page.getByPlaceholder('SplitNest').fill('LeafCheck');
  await page
    .getByPlaceholder(/Flatmates split rent/)
    .fill('Snap a plant to identify it, spot disease and get a treatment plan.');
  await page
    .getByPlaceholder(/play.google.com/)
    .fill('PlantApp by HubX · https://play.google.com/store/apps/details?id=com.scaleup.plantid');
  await page.getByRole('button', { name: 'Continue to stack & backend' }).click();
  await expect(page.getByText('How should LeafCheck be built?')).toBeVisible();
  await expect(page.getByText('Agents this app will wake')).toBeVisible();
  await page.screenshot({ path: join(shots, 'hLSym.png'), fullPage: true });
  await page.getByRole('button', { name: 'Continue to login & money' }).click();
  // Step 3: your sign-in and money choices become decisions in the intake.
  await page.getByTestId('intake-signin').getByRole('button', { name: 'Google' }).click();
  await page.getByTestId('intake-money').getByText('Freemium + subscription').click();
  await page.getByPlaceholder('$4.99').fill('$3.99');
  await page.screenshot({ path: join(shots, 'newapp-login-money.png'), fullPage: true });
  await page.getByRole('button', { name: 'Continue to brand & testers' }).click();
  // Step 4: brand feel and tester groups.
  await page.getByPlaceholder('calm, minimal, warm').fill('fresh, friendly');
  await page.getByPlaceholder('qa-team, friends').fill('qa-team');
  await page.screenshot({ path: join(shots, 'newapp-brand-testers.png'), fullPage: true });
  await page.getByRole('button', { name: 'Review & create', exact: true }).click();
  await expect(page.getByText('Freemium + subscription · $3.99/mo')).toBeVisible();
  await expect(page.getByText('qa-team', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Create app and configure agents' }).click();
  await expect(page).toHaveURL(/#\/apps\/app_[^/]+\/plan/, { timeout: 30_000 });
  await expect(page.getByText('Recommended build plan for LeafCheck')).toBeVisible();
  await page.screenshot({ path: join(shots, 'rAQpE.png'), fullPage: true });
  const appId = /apps\/(app_[^/]+)/.exec(page.url())?.[1];
  for (const [path, shot, text] of [
    ['', 'B048r', 'Phases'],
    ['/docs?file=docs/00-intake.md', 'a0mbqB', 'Freemium with a subscription: $3.99 a month'],
    ['/gate/g2', 'wwreR', 'Research has not started for LeafCheck'],
    ['/graph', 'newapp-graph', 'notes'],
  ] as const) {
    await page.evaluate((h) => {
      window.location.hash = h;
    }, `#/apps/${appId}${path}`);
    await expect(page.getByText(text).first()).toBeVisible({ timeout: 15_000 });
    await page.waitForTimeout(600);
    await page.screenshot({ path: join(shots, `${shot}.png`), fullPage: true });
    if (shot === 'B048r' || shot === 'a0mbqB') {
      // The page header stays at the very top while the page scrolls: nothing shows above it.
      await page.locator('main').evaluate((m) => m.scrollTo({ top: 600 }));
      await page.waitForTimeout(300);
      const gap = await page.evaluate(() => {
        const main = document.querySelector('main')!.getBoundingClientRect().top;
        const h = document.querySelector('main [class*="sticky"]')!.getBoundingClientRect().top;
        return Math.round(h - main);
      });
      expect(gap).toBe(0);
      // It covers main's full width, so nothing scrolls past beside it.
      const edges = await page.evaluate(() => {
        const m = document.querySelector('main')!;
        const h = m.querySelector('[class*="sticky"]')!.getBoundingClientRect();
        const mr = m.getBoundingClientRect();
        return [Math.round(h.left - mr.left), Math.round(mr.left + m.clientWidth - h.right)];
      });
      expect(edges).toEqual([0, 0]);
      await page.screenshot({ path: join(shots, `${shot}-scrolled.png`) });
    }
  }

  const dir = join(appsDir, 'leafcheck');
  for (const f of [
    'docs/00-intake.md',
    'docs/02-research/README.md',
    'docs/03-prd.md',
    'AGENTS.md',
    'CLAUDE.md',
    '.shipwright/crew.md',
    '.git',
  ])
    expect(existsSync(join(dir, f)), f).toBe(true);
  expect(readFileSync(join(dir, 'docs/00-intake.md'), 'utf8')).toContain('com.scaleup.plantid');
  const crew = readFileSync(join(dir, '.shipwright/crew.md'), 'utf8');
  for (const role of [
    'analyst-a',
    'pm',
    'architect',
    'mobile-dev',
    'supabase',
    'qa-tests',
    'reviewer',
    'devops',
    'marketing',
  ])
    expect(crew, role).toContain(`(\`${role}\`)`);
  expect(crew).not.toContain('(`backend-dev`)');
});
