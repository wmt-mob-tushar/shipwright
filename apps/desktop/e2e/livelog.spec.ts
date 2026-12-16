import { execFileSync } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { _electron as electron, expect, test } from '@playwright/test';

/** The session log streams while the agent works (no reload). Real Claude Haiku run, about a cent. SW_LIVE=1. */
test('the live log streams while a real session runs', async () => {
  test.skip(!process.env.SW_LIVE, 'set SW_LIVE=1 to run against the real Claude CLI');
  test.setTimeout(240_000);
  const app = await electron.launch({
    args: [join(import.meta.dirname, '..', 'out', 'main', 'index.js')],
    env: { ...process.env, SHIPWRIGHT_HOME: mkdtempSync(join(tmpdir(), 'sw-live-')) },
  });
  const page = await app.firstWindow();
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.getByRole('button', { name: 'Continue to accounts' }).click({ timeout: 30_000 });
  const repo = mkdtempSync(join(tmpdir(), 'sw-repo-'));
  execFileSync('git', ['init', '-q', repo]);
  await page.evaluate(() => {
    window.location.hash = '#/agents/sessions?new=1';
  });
  await page.getByLabel('Agent').selectOption({ label: 'Triage, board, notes' });
  await page.getByPlaceholder('/path/to/repo').fill(repo);
  await page.getByPlaceholder('Fix RLS policy on households').fill('Log check');
  await page
    .getByPlaceholder(/Describe the task/)
    .fill('Create notes.txt with three lines about plants, then read it back, then list the folder, then say done.');
  await expect(page.getByText("Rivet's pick:")).toBeVisible();
  await page.getByRole('button', { name: 'Start session' }).click();
  const shots = join(import.meta.dirname, '__screenshots__', 'actual');
  const counts: number[] = [];
  for (let i = 0; i < 8; i++) {
    await page.waitForTimeout(4000);
    counts.push(await page.locator('[data-log-line]').count());
    if (i === 2) await page.screenshot({ path: join(shots, 'livelog-running.png') });
  }
  await page.screenshot({ path: join(shots, 'livelog-later.png') });
  console.log('log lines over time', counts);
  expect(Math.max(...counts)).toBeGreaterThan(counts[0] ?? 0);
  await app.close();
});
