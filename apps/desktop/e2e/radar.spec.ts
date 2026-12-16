import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type ElectronApplication, _electron as electron, expect, type Page, test } from '@playwright/test';

/** 11 Ideas radar: a seeded Scout run (scores, source links, Start research) and the schedule editor persisting. */
let app: ElectronApplication;
let page: Page;
const shots = join(import.meta.dirname, '__screenshots__', 'actual');
const home = mkdtempSync(join(tmpdir(), 'sw-e2e-radar-'));
const today = new Date();
const date = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`;

const ideas = Array.from({ length: 6 }, (_, n) => ({
  title: `Idea ${n + 1}: ${['Receipt splitter', 'Pet meds tracker', 'Plant doctor', 'Shift swap', 'Visa timer', 'Gym buddy'][n]}`,
  summary: 'People keep asking for this in threads and reviews; current apps are clunky or paywalled.',
  score: 8.4 - n * 0.7,
  signals: [
    { source: 'reddit', text: `${400 - n * 40} posts`, url: `https://www.reddit.com/r/apps/comments/${n}` },
    { source: 'producthunt', text: '3 launches' },
  ],
  links: [{ label: 'r/apps thread', url: `https://www.reddit.com/r/apps/comments/${n}` }],
  scores: { pain: 9 - n, frequency: 7, willPay: 6, competition: 5, buildSize: 8 },
  estimate: '6 modules · ~9 h',
  note: null,
}));

test.beforeAll(async () => {
  // A finished Scout run for today (the screen only shows what a run wrote).
  mkdirSync(join(home, 'radar', date), { recursive: true });
  writeFileSync(
    join(home, 'radar', date, 'ideas.json'),
    JSON.stringify({
      stats: { postsRead: 4812, painClusters: 37, breakoutApps: 4 },
      daily: Array.from({ length: 14 }, (_, d) => ({
        day: `2026-11-${String(d + 10).padStart(2, '0')}`,
        bySource: { reddit: 20 + d * 3, producthunt: 8 + (d % 4) * 2, hackernews: 5 + (d % 3) },
      })),
      ideas,
      themes: [
        { name: 'Receipts', changePct: 212 },
        { name: 'Pet health', changePct: -12 },
      ],
      breakout: [
        {
          name: 'Tally Trip',
          category: 'Travel',
          launched: '3 weeks ago',
          rating: '4.7',
          rank: '#12',
          working: 'split',
          gap: 'no offline',
        },
      ],
    }),
  );
  app = await electron.launch({
    args: [join(import.meta.dirname, '..', 'out', 'main', 'index.js')],
    env: { ...process.env, SHIPWRIGHT_HOME: home, SHIPWRIGHT_APPS_DIR: mkdtempSync(join(tmpdir(), 'sw-apps-')) },
  });
  page = await app.firstWindow();
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.getByTestId('setup-later').click({ timeout: 30_000 });
});
test.afterAll(async () => app?.close());

const go = (h: string) =>
  page.evaluate((x) => {
    window.location.hash = x;
  }, h);
const theme = async (t: 'dark' | 'light') => {
  await page.evaluate((v) => document.documentElement.setAttribute('data-theme', v), t);
  await page.waitForTimeout(250);
};

test('Ideas radar shows scored ideas with source links and starts research prefilled', async () => {
  await go('#/radar');
  await expect(page.getByTestId('radar-idea')).toHaveCount(6, { timeout: 15_000 });
  const first = page.getByTestId('radar-idea').first();
  await expect(first.getByText('8.4')).toBeVisible();
  await expect(first.getByText('Pain')).toBeVisible();
  await expect(first.getByRole('link', { name: /r\/apps thread/ })).toHaveAttribute(
    'href',
    'https://www.reddit.com/r/apps/comments/0',
  );
  await expect(first.getByRole('link', { name: /Reddit · 400 posts/ })).toHaveAttribute('target', '_blank');
  await expect(page.getByTestId('radar-chart')).toBeVisible();

  // The header stays at the top while the page scrolls; the rail stays in view beside the ideas.
  await page.locator('main').evaluate((m) => m.scrollTo({ top: 900 }));
  await page.waitForTimeout(300);
  const gap = await page.evaluate(() => {
    const main = document.querySelector('main')!.getBoundingClientRect().top;
    const h = document.querySelector('main [class*="sticky"]')!.getBoundingClientRect().top;
    return Math.round(h - main);
  });
  expect(gap).toBe(0);
  await expect(page.getByTestId('radar-schedule')).toBeInViewport();
  for (const t of ['dark', 'light'] as const) {
    await theme(t);
    await page.screenshot({ path: join(shots, `radar-scrolled-${t}.png`) });
  }
  await theme('dark');
  await page.locator('main').evaluate((m) => m.scrollTo({ top: 0 }));

  await first.getByRole('link', { name: 'Start research' }).click();
  await expect(page).toHaveURL(/#\/apps\/new/);
  await expect(page.locator('textarea').first()).toHaveValue(/Receipt splitter[\s\S]*reddit\.com\/r\/apps/);
});

test('The schedule editor saves days, time, zone and on/off', async () => {
  await go('#/radar');
  const panel = page.getByTestId('radar-schedule');
  await expect(panel).toBeVisible({ timeout: 15_000 });
  await expect(page.getByTestId('radar-next-run')).toContainText('off');

  await panel.getByRole('switch', { name: 'Scheduled Scout run' }).click();
  await panel.getByRole('button', { name: 'Weekdays' }).click();
  await expect(panel.getByRole('button', { name: 'Sa', exact: true })).toHaveAttribute('aria-pressed', 'false');
  await panel.getByRole('button', { name: 'Sa', exact: true }).click();
  await expect(panel.getByRole('button', { name: 'Sa', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await panel.getByLabel('Run time').fill('09:30');
  await panel.getByLabel('Time zone').selectOption('Asia/Kolkata');
  await expect(page.getByTestId('radar-schedule-chip')).toContainText(
    'Mon, Tue, Wed, Thu, Fri, Sat · 09:30 · Asia/Kolkata',
  );
  await expect(page.getByTestId('radar-next-run')).toContainText('Next run');
  // Turning it on never starts a run right away (no surprise spend): the next run is a future slot.
  await expect(page.getByTestId('radar-next-run')).not.toContainText('(now)');

  // Persisted in settings: a reload shows the same schedule.
  await page.reload();
  await go('#/radar');
  const again = page.getByTestId('radar-schedule');
  await expect(again.getByRole('switch', { name: 'Scheduled Scout run' })).toHaveAttribute('aria-checked', 'true', {
    timeout: 15_000,
  });
  await expect(again.getByLabel('Run time')).toHaveValue('09:30');
  await expect(again.getByLabel('Time zone')).toHaveValue('Asia/Kolkata');
  await expect(again.getByRole('button', { name: 'Su', exact: true })).toHaveAttribute('aria-pressed', 'false');
  await expect(again.getByRole('button', { name: 'Sa', exact: true })).toHaveAttribute('aria-pressed', 'true');

  for (const t of ['dark', 'light'] as const) {
    await theme(t);
    await page.screenshot({ path: join(shots, `radar-${t}.png`) });
  }
  await theme('dark');
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.waitForTimeout(300);
  await page.screenshot({ path: join(shots, 'radar-1280.png') });
});
