import { execFileSync } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type ElectronApplication, _electron as electron, expect, type Page, test } from '@playwright/test';

/**
 * Real end-to-end run: starts a Claude Haiku session from the UI in a scratch git repo, waits for it to finish,
 * then forks it. Costs about one cent. Only runs with SW_LIVE=1.
 */
test.skip(!process.env.SW_LIVE, 'set SW_LIVE=1 to run against the real Claude CLI');

let app: ElectronApplication;
let page: Page;
const shots = join(import.meta.dirname, '__screenshots__', 'actual');

test.beforeAll(async () => {
  const home = mkdtempSync(join(tmpdir(), 'sw-live-'));
  app = await electron.launch({
    args: [join(import.meta.dirname, '..', 'out', 'main', 'index.js')],
    env: { ...process.env, SHIPWRIGHT_HOME: home },
  });
  page = await app.firstWindow();
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.getByRole('button', { name: 'Continue to accounts' }).click({ timeout: 30_000 });
});
test.afterAll(async () => app?.close());

test('start, stream, finish and fork a real Claude session from the UI', async () => {
  test.setTimeout(240_000);
  const repo = mkdtempSync(join(tmpdir(), 'sw-repo-'));
  execFileSync('git', ['init', '-q', repo]);
  await page.evaluate(() => {
    window.location.hash = '#/agents/sessions?new=1';
  });
  await page.getByLabel('Agent').selectOption({ label: 'Triage, board, notes' });
  await page.getByPlaceholder('/path/to/repo').fill(repo);
  await page.getByPlaceholder('Fix RLS policy on households').fill('Live check');
  await page.getByPlaceholder(/Describe the task/).fill('Reply with exactly: pong');
  await expect(page.getByText("Rivet's pick:")).toBeVisible();
  await page.getByRole('button', { name: 'Start session' }).click();
  await expect(page.getByText('Result:')).toBeVisible({ timeout: 150_000 });
  await expect(page.locator('text=pong').first()).toBeVisible();
  await page.screenshot({ path: join(shots, 'live-session-done.png') });
  await page.getByRole('button', { name: 'Fork' }).click();
  await expect(page.getByText(/Forked into/)).toBeVisible({ timeout: 10_000 });
  await page.evaluate(() => {
    window.location.hash = '#/agents/usage';
  });
  await expect(page.getByText('Router decisions')).toBeVisible();
  await page.waitForTimeout(1500);
  await page.screenshot({ path: join(shots, 'live-model-usage.png') });
});
