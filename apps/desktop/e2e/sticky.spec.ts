import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type ElectronApplication, _electron as electron, expect, type Page, test } from '@playwright/test';

/**
 * Sticky everywhere: on every screen, at 1440×900 and 1280×800, the top bar never moves and the page header (with its
 * tabs) stays flush under it while <main> scrolls to the bottom, blurred and ruled once scrolled. Screens that keep a
 * fixed height (Chat, a session) must not scroll the page at all.
 */
let app: ElectronApplication;
let page: Page;
let appId = '';
const shots = join(import.meta.dirname, '__screenshots__', 'actual');
const appsDir = mkdtempSync(join(tmpdir(), 'sw-apps-'));

test.beforeAll(async () => {
  app = await electron.launch({
    args: [join(import.meta.dirname, '..', 'out', 'main', 'index.js')],
    env: {
      ...process.env,
      SHIPWRIGHT_HOME: mkdtempSync(join(tmpdir(), 'sw-e2e-')),
      SHIPWRIGHT_APPS_DIR: appsDir,
      SHIPWRIGHT_NO_OS_NOTIFY: '1',
    },
  });
  page = await app.firstWindow();
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.getByTestId('setup-later').click({ timeout: 30_000 });
  // One app, so the per-app screens have something to show (creating it starts nothing).
  await page.getByRole('button', { name: 'New app' }).first().click();
  await page.getByPlaceholder('SplitNest').fill('LeafCheck');
  await page.getByPlaceholder(/Flatmates split rent/).fill('Snap a plant to identify it and get a treatment plan.');
  await page.getByRole('button', { name: 'Continue to stack & backend' }).click();
  await page.getByRole('button', { name: 'Continue to login & money' }).click();
  await page.getByRole('button', { name: 'Continue to brand & testers' }).click();
  await page.getByRole('button', { name: 'Review & create', exact: true }).click();
  await page.getByRole('button', { name: 'Create app and configure agents' }).click();
  await expect(page).toHaveURL(/#\/apps\/app_[^/]+\/plan/, { timeout: 30_000 });
  appId = /apps\/(app_[^/]+)/.exec(page.url())?.[1] ?? '';
});
test.afterAll(async () => app?.close());

const go = async (path: string) => {
  await page.evaluate((p) => {
    window.location.hash = `#${p}`;
  }, path);
  await page.waitForTimeout(800);
};

type Probe = {
  scrollable: boolean;
  scrolled: number;
  bar: number;
  headers: { top: number; position: string; scrolled: boolean }[];
};

/** Scrolls <main> to the bottom and measures the top bar and every page header against main's top edge. */
const probe = () =>
  page.locator('main').evaluate(async (m): Promise<Probe> => {
    const scrollable = m.scrollHeight - m.clientHeight > 4;
    m.scrollTo({ top: m.scrollHeight });
    await new Promise((r) => setTimeout(r, 350));
    const mt = m.getBoundingClientRect().top;
    const bar = (m.previousElementSibling as HTMLElement | null)?.getBoundingClientRect().top ?? -1;
    const headers = [...m.querySelectorAll<HTMLElement>('[data-sticky-header]')].map((h) => ({
      top: Math.round(h.getBoundingClientRect().top - mt),
      position: getComputedStyle(h).position,
      scrolled: h.dataset.scrolled !== undefined,
    }));
    const scrolled = m.scrollTop;
    m.scrollTo({ top: 0 });
    return { scrollable, scrolled, bar: Math.round(bar), headers };
  });

const ROUTES = [
  '/',
  '/agents',
  '/agents/sessions',
  '/agents/usage',
  '/activity',
  '/settings/harnesses',
  '/settings/models',
  '/settings/routing',
  '/settings/crew',
  '/settings/providers',
  '/radar',
  '/devices',
  '/marketplace',
  '/marketplace/new-skill',
  '/marketplace/new-agent',
  '/dev',
  '/apps/new',
  '/chat',
];
const APP_ROUTES = [
  '',
  '/docs',
  '/plan',
  '/gate/g2',
  '/graph',
  '/workspace',
  '/memory',
  '/store',
  '/releases',
  '/marketing',
  '/marketing/aso',
  '/bugs',
  '/assets',
  '/agents',
  '/agents/sessions',
  '/agents/usage',
];
/** Screens whose title lives in the top bar (a dashboard, a wizard, settings with a summary card): no page header. */
const NO_HEADER = new Set(['/', '/apps/new', '/settings/crew', '/chat']);

for (const [w, h] of [
  [1440, 900],
  [1280, 800],
] as const) {
  test(`every screen keeps its header pinned at ${w}×${h}`, async () => {
    test.setTimeout(240_000);
    await page.setViewportSize({ width: w, height: h });
    const misses: string[] = [];
    for (const path of [...ROUTES, ...APP_ROUTES.map((p) => `/apps/${appId}${p}`)]) {
      await go(path);
      const r = await probe();
      const key = path.replace(appId, ':app');
      if (r.bar !== 0) misses.push(`${key}: top bar moved to ${r.bar}`);
      const sticky = r.headers.filter((x) => x.position === 'sticky');
      if (r.scrollable && r.scrolled > 0) {
        if (!sticky.length && !NO_HEADER.has(path)) misses.push(`${key}: scrolls but has no sticky header`);
        for (const s of sticky) {
          if (s.top !== 0) misses.push(`${key}: header sits ${s.top}px below the top bar`);
          if (!s.scrolled) misses.push(`${key}: header did not switch to its scrolled look`);
        }
      }
    }
    expect(misses).toEqual([]);
  });
}

test('screenshots of the pinned headers in dark and light', async () => {
  test.setTimeout(180_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  const shoot = async (theme: string) => {
    for (const [path, name] of [
      ['/', 'home'],
      ['/settings/harnesses', 'settings-harnesses'],
      ['/settings/models', 'settings-models'],
      ['/dev', 'developer'],
      ['/marketplace', 'marketplace'],
      ['/devices', 'device-lab'],
      [`/apps/${appId}`, 'app-pipeline'],
      [`/apps/${appId}/gate/g2`, 'app-gate'],
    ] as const) {
      await go(path);
      await page.locator('main').evaluate((m) => m.scrollTo({ top: 420 }));
      await page.waitForTimeout(350);
      await page.screenshot({ path: join(shots, `sticky-${name}-${theme}.png`) });
    }
  };
  await shoot(await page.evaluate(() => document.documentElement.dataset.theme ?? 'dark'));
  await page.getByRole('button', { name: /Switch to (light|dark) theme/ }).click();
  await page.waitForTimeout(300);
  await shoot(await page.evaluate(() => document.documentElement.dataset.theme ?? 'light'));
  // A native dropdown takes the page's colour scheme and themed options in both themes.
  await go('/settings/models');
  const sel = await page
    .locator('main select')
    .first()
    .evaluate((s) => {
      const o = s.querySelector('option')!;
      return {
        scheme: getComputedStyle(s).colorScheme,
        page: getComputedStyle(document.documentElement).colorScheme,
        bg: getComputedStyle(o).backgroundColor,
        surface: getComputedStyle(document.documentElement).getPropertyValue('--color-surface').trim(),
      };
    });
  expect(sel.scheme).toBe(sel.page);
  expect(sel.bg).not.toBe('rgba(0, 0, 0, 0)');
});
