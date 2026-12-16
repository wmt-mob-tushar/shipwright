import { chmodSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { createServer as createHttp, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type ElectronApplication, _electron as electron, expect, type Page, test } from '@playwright/test';
import { DEFAULT_STACK } from '../../../packages/library/src/index';
import { Store } from '../../../packages/store/src/index';
import { writeAdminPlan } from '../src/main/admin';

/**
 * Analytics (per app and all apps) and Admin & config. A marketplace app on Supabase whose module contracts declare
 * admin needs, config keys and events; a Firebase app with nothing connected. The Management API is a local fake
 * that records writes: the one config write happens only after the confirm. Temp SHIPWRIGHT_HOME, HOME and
 * --user-data-dir; fake CLIs on PATH; no network, no keychain.
 */
let app: ElectronApplication;
let page: Page;
const shots = join(import.meta.dirname, '__screenshots__', 'actual');
const home = mkdtempSync(join(tmpdir(), 'sw-analytics-'));
const appsDir = join(home, 'apps');
const bin = join(home, 'bin');
const REF = 'bikeshareprojectrefa';
const writes: string[] = [];
let bikeId = '';
let stepId = '';
let server: Server;

const script = (name: string, body: string) => {
  writeFileSync(join(bin, name), `#!/bin/sh\n${body}\n`);
  chmodSync(join(bin, name), 0o755);
};
const day = (n: number) => new Date(Date.now() - n * 86_400_000).toISOString().slice(0, 10);

const LISTINGS = `---
id: listings
status: todo
owner: mobile-dev
depends: [auth]
admin:
  entities: [listings]
  moderation: [listings]
  config:
    - max_photos: int = 5 # Photos per listing
    - new_checkout: flag # The new checkout flow
analytics:
  events:
    - listing_viewed: listing_id
    - listing_created: listing_id, price
  funnel: [app_open, signup_completed, listing_viewed, listing_created, order_placed]
---
# Listings
`;
const ORDERS = `---
id: orders
depends: [listings]
admin:
  entities: [orders]
  actions: [refunds]
  config:
    - fee_rate: number = 0.05 # Marketplace fee
analytics:
  events:
    - order_placed: order_id, total
---
# Orders
`;

function bikeshare(): string {
  const dir = join(appsDir, 'bikeshare');
  mkdirSync(join(dir, 'docs', '05-modules'), { recursive: true });
  writeFileSync(
    join(dir, 'docs', '00-intake.md'),
    '---\nbackend: supabase\nadmin_panel: auto\n---\n# Bikeshare\n\n**Idea.** A marketplace where neighbours sell used bikes.\n',
  );
  writeFileSync(join(dir, 'docs', '05-modules', 'auth.md'), '---\nid: auth\n---\n# Auth\n');
  writeFileSync(join(dir, 'docs', '05-modules', 'listings.md'), LISTINGS);
  writeFileSync(join(dir, 'docs', '05-modules', 'orders.md'), ORDERS);
  writeAdminPlan(dir, { name: 'Bikeshare', stack: DEFAULT_STACK });
  return dir;
}

function managementApi(): Promise<number> {
  const config: Record<string, { key: string; env: string; value: unknown; updated_at: string; updated_by: string }> = {
    'max_photos/development': {
      key: 'max_photos',
      env: 'development',
      value: 5,
      updated_at: `${day(3)}T10:00:00Z`,
      updated_by: 'migration',
    },
    'max_photos/production': {
      key: 'max_photos',
      env: 'production',
      value: 5,
      updated_at: `${day(3)}T10:00:00Z`,
      updated_by: 'migration',
    },
    'new_checkout/development': {
      key: 'new_checkout',
      env: 'development',
      value: true,
      updated_at: `${day(1)}T10:00:00Z`,
      updated_by: 'admin@bikeshare.app',
    },
  };
  const query = (sql: string) => {
    if (sql.includes('pg_catalog.pg_class'))
      return ['listings', 'orders', 'profiles', 'app_config', 'analytics_events'].map((name) => ({
        name,
        created_at: name !== 'app_config',
      }));
    if (sql.includes('from auth.users'))
      return [
        {
          total: 1284,
          new30: 312,
          dau: 96,
          wau: 402,
          mau: 861,
          d1_base: 1200,
          d1_kept: 540,
          d7_base: 1000,
          d7_kept: 260,
        },
      ];
    if (sql.includes('from public.analytics_events'))
      return [
        { name: 'app_open', users: 1240, events: 9100 },
        { name: 'signup_completed', users: 980, events: 980 },
        { name: 'listing_viewed', users: 760, events: 5200 },
        { name: 'listing_created', users: 210, events: 260 },
        { name: 'order_placed', users: 88, events: 97 },
      ];
    if (sql.includes('date_trunc'))
      return Array.from({ length: 30 }, (_, i) => [
        { name: 'listings', day: day(29 - i), n: 4 + ((i * 7) % 9) },
        { name: 'orders', day: day(29 - i), n: 1 + ((i * 5) % 6) },
      ]).flat();
    if (sql.includes(' as rows'))
      return [
        { name: 'listings', rows: 2210, new30: 260 },
        { name: 'orders', rows: 640, new30: 97 },
      ];
    if (sql.includes('from public.app_config')) return Object.values(config);
    return [];
  };
  return new Promise((resolve) => {
    server = createHttp((req, res) => {
      const url = new URL(req.url ?? '/', 'http://x');
      if (req.headers.authorization !== 'Bearer sbp_e2e_fake') return void res.writeHead(401).end();
      let body = '';
      req.on('data', (d) => {
        body += d;
      });
      req.on('end', () => {
        const send = (v: unknown) => res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(v));
        if (req.method === 'POST' && url.pathname.endsWith('/database/query/read-only'))
          return send(query(JSON.parse(body).query));
        if (req.method === 'POST' && url.pathname === `/v1/projects/${REF}/database/query`) {
          const sql = JSON.parse(body).query as string;
          writes.push(sql);
          const m = /values \('([a-z_]+)', '(\w+)', '(.*)'::jsonb/.exec(sql);
          if (m)
            config[`${m[1]}/${m[2]}`] = {
              key: m[1]!,
              env: m[2]!,
              value: JSON.parse(m[3]!.replace(/''/g, "'")),
              updated_at: new Date().toISOString(),
              updated_by: 'shipwright',
            };
          return send([{ key: m?.[1], env: m?.[2] }]);
        }
        if (req.method !== 'GET') return void res.writeHead(405).end();
        if (url.pathname === '/v1/projects')
          return send([{ id: 'p1', ref: REF, name: 'Bikeshare', region: 'eu-central-1', status: 'ACTIVE_HEALTHY' }]);
        if (url.pathname === '/v1/organizations') return send([{ id: 'o', slug: 'wmt', name: 'WMT Mobile' }]);
        if (url.pathname.endsWith('/usage.api-counts'))
          return send({
            result: Array.from({ length: 7 }, (_, i) => ({
              timestamp: `${day(6 - i)}T00:00:00Z`,
              total_rest_requests: 3000 + i * 120,
              total_auth_requests: 400,
              total_storage_requests: 210,
              total_realtime_requests: 30,
            })),
          });
        return void res.writeHead(404).end();
      });
    });
    server.listen(0, '127.0.0.1', () => resolve((server.address() as { port: number }).port));
  });
}

test.beforeAll(async () => {
  mkdirSync(bin, { recursive: true });
  mkdirSync(join(home, 'home'), { recursive: true });
  script('firebase', 'case "$1" in login:list) echo "No authorized accounts";; *) echo 14.20.0;; esac');
  script('supabase', 'case "$1" in --version) echo 2.62.10;; *) exit 1;; esac');
  script('gh', 'echo "not logged in" >&2; exit 1');
  script('eas', 'echo "Not logged in" >&2; exit 1');
  script('docker', 'exit 1');
  const port = await managementApi();

  const sw = join(home, 'sw');
  mkdirSync(sw, { recursive: true });
  const store = new Store(join(sw, 'shipwright.db'));
  store.setSetting('firstRun.done', true);
  store.setSetting('accounts.unlinked.acc_claude_default', true);
  store.setSetting('accounts.unlinked.acc_codex_default', true);
  store.setSetting('apps.parentDir', appsDir);
  const bike = store.registerApp({ name: 'Bikeshare', path: bikeshare(), color: '#178A4C' });
  store.setSetting(`app.${bike.id}.discovery`, false);
  store.setSetting(`app.${bike.id}.stack`, { ...DEFAULT_STACK });
  store.setSetting(`app.${bike.id}.supabase.projectRef`, REF);
  bikeId = bike.id;
  const stepDir = join(appsDir, 'steppal');
  mkdirSync(join(stepDir, 'docs'), { recursive: true });
  writeFileSync(
    join(stepDir, 'docs', '00-intake.md'),
    '---\nbackend: firebase\n---\n# StepPal\n\nA private step counter.\n',
  );
  const step = store.registerApp({ name: 'StepPal', path: stepDir, color: '#3B5BDB' });
  store.setSetting(`app.${step.id}.discovery`, false);
  store.setSetting(`app.${step.id}.stack`, { ...DEFAULT_STACK, backend: 'firebase' });
  stepId = step.id;
  store.close();

  app = await electron.launch({
    args: [join(import.meta.dirname, '..', 'out', 'main', 'index.js'), `--user-data-dir=${join(home, 'chromium')}`],
    env: {
      ...process.env,
      HOME: join(home, 'home'),
      PATH: `${bin}:${process.env.PATH}`,
      SHIPWRIGHT_HOME: sw,
      SHIPWRIGHT_APPS_DIR: appsDir,
      SHIPWRIGHT_NO_OS_NOTIFY: '1',
      SHIPWRIGHT_NO_BROWSER: '1',
      SHIPWRIGHT_SUPABASE_API: `http://127.0.0.1:${port}`,
      SHIPWRIGHT_SUPABASE_TEST_TOKEN: 'sbp_e2e_fake',
    },
  });
  page = await app.firstWindow();
  await page.setViewportSize({ width: 1440, height: 900 });
});
test.afterAll(async () => {
  await app?.close();
  server?.close();
});

const both = async (name: string) => {
  for (const t of ['dark', 'light'] as const) {
    await page.evaluate((v) => document.documentElement.setAttribute('data-theme', v), t);
    await page.waitForTimeout(300);
    await page.screenshot({ path: join(shots, `${name}-${t}.png`), fullPage: true });
  }
};
const go = (hash: string) =>
  page.evaluate((h) => {
    window.location.hash = h;
  }, hash);

test('per-app analytics: sources, users, tables, funnels and per-module usage from Supabase', async () => {
  test.setTimeout(120_000);
  await go(`#/apps/${bikeId}/analytics`);
  const sources = page.getByTestId('analytics-sources');
  await expect(sources.locator('[data-source="supabase"]')).toHaveAttribute('data-state', 'connected', {
    timeout: 30_000,
  });
  await expect(sources.locator('[data-source="revenuecat"]')).toContainText('Optional · skipped');
  await expect(sources.locator('[data-source="clarity"]')).toHaveAttribute('data-state', 'skipped');
  await expect(sources.locator('[data-source="firebase"]')).toBeVisible();
  const kpis = page.getByTestId('analytics-kpis');
  await expect(kpis).toContainText('1,284');
  await expect(kpis).toContainText('861');
  await expect(kpis).toContainText('45%');
  await expect(kpis).toContainText('26%');
  await expect(page.getByTestId('analytics-entities')).toContainText('listings');
  await expect(page.getByTestId('analytics-entities')).toContainText('+260 / 30d');
  const funnel = page.getByTestId('analytics-funnel').first();
  await expect(funnel).toContainText('listing_created');
  await expect(funnel).toContainText('28%');
  await expect(page.getByTestId('analytics-modules')).toContainText('listings');
  // The Analytics tab sits in the app's tab bar.
  await expect(page.getByRole('link', { name: 'Analytics', exact: true }).first()).toBeVisible();
  await both('analytics-app');
  await page.evaluate(() => document.querySelector('main')?.scrollTo(0, 99999));
  await page.waitForTimeout(200);
  await both('analytics-app-funnels');
});

test('Keys and secrets: Build waits for the backend decision and the keys, then is ready', async () => {
  const dir = join(appsDir, 'bikeshare', 'docs', '11-technical');
  mkdirSync(dir, { recursive: true });
  writeFileSync(
    join(dir, 'readiness.json'),
    JSON.stringify({
      decisions: [
        {
          id: 'backend',
          question: 'Which backend should Bikeshare use?',
          options: [
            { id: 'supabase', label: 'Supabase', effect: 'Postgres with RLS, auth and functions' },
            { id: 'node', label: 'Node.js in Docker', effect: 'An API in backend/, run with docker compose' },
          ],
          recommended: 'supabase',
        },
      ],
      keys: [
        {
          name: 'SUPABASE_URL',
          holds: 'Project URL',
          target: 'client',
          secret: false,
          how: 'Supabase › Settings › API',
        },
      ],
      accounts: [{ name: 'Supabase', why: 'Two projects, dev and prod' }],
    }),
  );
  // Workspace: no backend tabs until it is chosen.
  await go(`#/apps/${bikeId}/workspace?view=keys`);
  const keys = page.getByTestId('ws-keys');
  await expect(keys).toContainText('Build waits', { timeout: 30_000 });
  await expect(page.getByTestId('ws-views').getByRole('tab')).toHaveText(['Code', 'System', 'Keys and secrets']);
  await expect(keys.getByTestId('keys-tile').first()).toContainText('0 / 1');
  // The Pipeline asks the question Build waits for, as multiple choice, one at a time.
  await go(`#/apps/${bikeId}`);
  const before = page.getByTestId('before-build');
  await expect(before).toContainText('Which backend should Bikeshare use?', { timeout: 30_000 });
  await expect(before).toContainText('Question 1 of 1');
  await expect(before).toContainText('Required');
  await expect(before.getByTestId('keys-option')).toHaveCount(2);
  // Anywhere on the card picks it (here its description), and the pick shows before the panel moves on.
  await before.getByText('Postgres with RLS, auth and functions').click();
  await expect(before.getByRole('button', { name: /Supabase.*recommended/ })).toHaveAttribute('aria-pressed', 'true');
  // Picking only selects: nothing is saved until Submit, and there is no Next button.
  await expect(before).toContainText('Selected. Submit to save it.');
  await expect(before.getByRole('button', { name: 'Next' })).toHaveCount(0);
  await before.getByTestId('decision-submit').click();
  // Keys are not asked before Build: the panel goes once the questions are answered.
  await expect(before).toHaveCount(0, { timeout: 30_000 });
  // The backend's tabs follow the answer.
  await go(`#/apps/${bikeId}/workspace?view=keys`);
  await expect(keys).toContainText('Ready for Build', { timeout: 30_000 });
  // SUPABASE_URL belongs to the Supabase backend chosen above, so it is listed, with how to get it.
  const row = page.getByTestId('keys-row').filter({ hasText: 'SUPABASE_URL' });
  await row.getByRole('button', { name: 'SUPABASE_URL' }).click();
  await expect(row).toContainText('Supabase › Settings › API');
  await expect(row.getByLabel('Same value for development and production')).toBeChecked();
  await expect(keys).toContainText('.env.example');
  await expect(page.getByTestId('ws-views').getByRole('tab')).toHaveText([
    'Code',
    'System',
    'Database',
    'Supabase',
    'Keys and secrets',
  ]);
});

test('Admin tab: shown for an app that gets an admin panel, with what is left until it is built', async () => {
  await go(`#/apps/${bikeId}`);
  const tab = page.getByRole('link', { name: 'Admin', exact: true });
  await expect(tab).toBeVisible({ timeout: 30_000 });
  await tab.click();
  await expect(page.getByTestId('admin-remaining')).toContainText('The admin panel', { timeout: 30_000 });
});

test('Admin & config: read-only until allowed, one write only after the confirm', async () => {
  test.setTimeout(120_000);
  await go(`#/apps/${bikeId}/analytics?view=config`);
  const panel = page.getByTestId('admin-panel');
  await expect(panel).toContainText('This app gets an admin panel', { timeout: 30_000 });
  await expect(panel).toContainText('marketplace');
  await expect(panel).toContainText('docs/05-modules/admin.md');
  const table = page.getByTestId('config-table');
  await expect(table.locator('[data-key="max_photos"]')).toContainText('5');
  await expect(table.locator('[data-key="new_checkout"] [data-env="development"]')).toContainText('true');
  await expect(table.locator('[data-key="new_checkout"] [data-env="production"]')).toContainText('default');
  await expect(table.locator('[data-key="fee_rate"]')).toContainText('0.05');
  await expect(table.getByRole('button', { name: 'Edit' })).toHaveCount(0);
  await both('analytics-config-readonly');

  await page.getByRole('switch', { name: 'Allow edits' }).click();
  const cell = table.locator('[data-key="max_photos"] [data-env="production"]');
  await cell.getByRole('button', { name: 'Edit' }).click();
  await cell.getByRole('textbox').fill('8');
  await cell.getByRole('button', { name: 'Save' }).click();
  await expect(cell.getByTestId('config-confirm')).toContainText('Write to production?');
  expect(writes).toHaveLength(0);
  await both('analytics-config-confirm');
  await cell.getByRole('button', { name: 'Confirm write' }).click();
  await expect(cell).toContainText('8', { timeout: 15_000 });
  expect(writes).toHaveLength(1);
  expect(writes[0]).toMatch(/^insert into public\.app_config .*'max_photos', 'production', '8'::jsonb/);
  await expect(page.getByTestId('config-audit')).toContainText('max_photos');
  for (const b of await page.getByRole('button', { name: 'Close toast' }).all()) await b.click().catch(() => {});
  await both('analytics-config-written');
});

test('an app with nothing connected says so; the global page shows every app side by side', async () => {
  test.setTimeout(120_000);
  await go(`#/apps/${stepId}/analytics`);
  await expect(page.getByTestId('analytics-overview')).toContainText('No user or data numbers yet', {
    timeout: 30_000,
  });
  await expect(page.getByTestId('analytics-sources').locator('[data-source="supabase"]')).toHaveCount(0);
  await both('analytics-app-empty');

  await go('#/analytics');
  const rows = page.getByTestId('analytics-apps');
  await expect(rows.locator('[data-app="Bikeshare"]')).toContainText('1,284', { timeout: 30_000 });
  await expect(rows.locator('[data-app="Bikeshare"]')).toContainText('Admin & config');
  await expect(rows.locator('[data-app="StepPal"]')).toContainText('firebase');
  await both('analytics-all');
});
