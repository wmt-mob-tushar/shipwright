import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { _electron as electron, expect, test } from '@playwright/test';

/** ChatGPT sign-in with a code: the real `codex login --device-auth` prints a link and a code the dialog shows. */
test('ChatGPT code sign-in shows the link and the one-time code', async () => {
  test.skip(!process.env.SHIPWRIGHT_LIVE, 'asks OpenAI for a real code; set SHIPWRIGHT_LIVE=1');
  const app = await electron.launch({
    args: [join(import.meta.dirname, '..', 'out', 'main', 'index.js')],
    env: { ...process.env, SHIPWRIGHT_HOME: mkdtempSync(join(tmpdir(), 'sw-e2e-')) },
  });
  const page = await app.firstWindow();
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.evaluate(() => {
    window.location.hash = '#/settings/harnesses';
  });
  await page
    .getByRole('navigation', { name: 'Harnesses' })
    .getByRole('button', { name: /^Codex/ })
    .click({ timeout: 30_000 });
  await page.getByRole('button', { name: 'Add account' }).click();
  await expect(page.getByText('Sign in with a code (any PC or phone)')).toBeVisible();
  await page.getByRole('button', { name: 'Get a sign-in code' }).click();
  await expect(page.getByText(/^[A-Z0-9]{4}-[A-Z0-9]{4,6}$/).first()).toBeVisible({ timeout: 30_000 });
  await expect(page.getByText('auth.openai.com/codex/device').first()).toBeVisible();
  await page.screenshot({ path: join(import.meta.dirname, '__screenshots__', 'actual', 'login-code.png') });
  await page.getByRole('button', { name: 'Cancel' }).click();
  await app.close();
});
