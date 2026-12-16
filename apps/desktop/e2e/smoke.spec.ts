import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type ElectronApplication, _electron as electron, expect, type Page, test } from '@playwright/test';

/** Launches the built app with a throwaway SHIPWRIGHT_HOME and screenshots every Milestone 1 screen. */
let app: ElectronApplication;
let page: Page;
const shots = join(import.meta.dirname, '__screenshots__', 'actual');

test.beforeAll(async () => {
  app = await electron.launch({
    args: [join(import.meta.dirname, '..', 'out', 'main', 'index.js')],
    env: { ...process.env, SHIPWRIGHT_HOME: mkdtempSync(join(tmpdir(), 'sw-e2e-')) },
  });
  page = await app.firstWindow();
  await page.setViewportSize({ width: 1440, height: 900 });
});

test.afterAll(async () => {
  await app?.close();
});

const go = async (path: string) => {
  await page.evaluate((p) => {
    window.location.hash = `#${p}`;
  }, path);
  await page.waitForTimeout(900);
};

test('first run shows the real machine check', async () => {
  await expect(page.getByText('Shipwright runs the CLIs already on this machine')).toBeVisible({ timeout: 20_000 });
  await expect(page.getByText('Claude Code', { exact: true })).toBeVisible({ timeout: 20_000 });
  await page.waitForTimeout(1500);
  await page.screenshot({ path: join(shots, '01-first-run.png') });
  // Leave the welcome wizard (marks setup done), then the accounts screen it used to continue to.
  await page.getByTestId('setup-later').click();
  await go('/settings/accounts');
  await expect(page.getByRole('heading', { name: 'Harnesses', level: 1 })).toBeVisible();
});

for (const [path, file, text] of [
  ['/settings/accounts', '02-accounts.png', 'Each harness is a CLI Shipwright starts as a session'],
  ['/settings/models', '03-models.png', 'Rules the router enforces'],
  ['/settings/routing', '04-auto-routing.png', 'Try the router'],
  ['/about/rivet', '06-meet-rivet.png', 'Meet Rivet, the crew behind every agent'],
  ['/', '13-home.png', 'Needs you'],
  ['/agents', '15-agents-board.png', "Rivet's run plan across every app"],
  ['/agents/sessions', '16-sessions.png', 'Running now'],
  ['/agents/usage', '19-model-usage.png', 'Router decisions'],
] as const) {
  test(`screen ${file}`, async () => {
    await go(path);
    await expect(page.getByText(text).first()).toBeVisible({ timeout: 15_000 });
    await page.screenshot({ path: join(shots, file) });
  });
}

test("new session dialog previews Rivet's pick and the command", async () => {
  await go('/agents/sessions?new=1');
  await expect(page.getByText('What should it do?')).toBeVisible();
  await page.getByPlaceholder('Fix RLS policy on households').fill('Say pong');
  await page.waitForTimeout(800);
  await page.screenshot({ path: join(shots, '17-new-session.png') });
});

test.skip('pause or stop dialog', async () => {
  await go('/agents');
  await page.keyboard.press('Escape');
  await go('/');
  await page.getByRole('button', { name: 'New session' }).first().isVisible();
});
