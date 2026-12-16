import { chmodSync, cpSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { createServer as createHttp, type Server as HttpServer } from 'node:http';
import { createServer, type Server } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type ElectronApplication, _electron as electron, expect, type Page, test } from '@playwright/test';
import { Store } from '../../../packages/store/src/index';

/**
 * Workspace › Database and Workspace › Supabase for a Flutter + Supabase app. The app folder holds two migrations
 * (RLS on, RLS without policies, no RLS), a design doc with a planned table, and Drift tables. `docker` and
 * `supabase` on PATH are fake scripts printing fixtures, the local services are plain TCP listeners, and the
 * Management API is a local HTTP fake: no container, no network, no keychain.
 */
let app: ElectronApplication;
let page: Page;
const shots = join(import.meta.dirname, '__screenshots__', 'actual');
const home = mkdtempSync(join(tmpdir(), 'sw-backend-'));
const appsDir = join(home, 'apps');
const bin = join(home, 'bin');
const dir = join(appsDir, 'leafcheck');
const REF = 'leafcheckprojectrefa';
const PROJECTS = [
  {
    id: 'p1',
    ref: REF,
    name: 'LeafCheck',
    region: 'eu-central-1',
    status: 'ACTIVE_HEALTHY',
    organization_slug: 'wmt-mobile',
  },
  {
    id: 'p2',
    ref: 'splitnestprojectrefa',
    name: 'SplitNest',
    region: 'us-east-1',
    status: 'ACTIVE_HEALTHY',
    organization_slug: 'wmt-mobile',
  },
  {
    id: 'p3',
    ref: 'oldpocprojectrefabcd',
    name: 'Old POC',
    region: 'ap-south-1',
    status: 'INACTIVE',
    organization_slug: 'wmt-mobile',
  },
];
/** Bodies of POST /v1/projects the app sent: stays empty unless the person confirms. */
const created: unknown[] = [];
let appId = '';
const servers: (Server | HttpServer)[] = [];

const listen = () =>
  new Promise<number>((resolve) => {
    const s = createServer((c) => c.end());
    servers.push(s);
    s.listen(0, '127.0.0.1', () => resolve((s.address() as { port: number }).port));
  });

const script = (name: string, body: string) => {
  writeFileSync(join(bin, name), `#!/bin/sh\n${body}\n`);
  chmodSync(join(bin, name), 0o755);
};

const day = (n: number) => new Date(Date.now() - n * 86_400_000).toISOString();

/** The Management API, answering the documented paths with fixtures. */
function managementApi(): Promise<number> {
  const counts = Array.from({ length: 28 }, (_, i) => ({
    timestamp: new Date(Date.now() - (27 - i) * 6 * 3_600_000).toISOString().replace(/\.\d+Z$/, 'Z'),
    total_rest_requests: 180 + Math.round(120 * Math.sin(i / 3)) + i * 9,
    total_auth_requests: 40 + (i % 5) * 7,
    total_storage_requests: 25 + (i % 7) * 6,
    total_realtime_requests: 6 + (i % 3) * 4,
  }));
  const routes: Record<string, unknown> = {
    [`/v1/projects/${REF}`]: {
      id: REF,
      ref: REF,
      name: 'LeafCheck',
      region: 'eu-central-1',
      status: 'ACTIVE_HEALTHY',
      created_at: day(40),
      database: { host: `db.${REF}.supabase.co`, version: '17.4.1' },
    },
    '/health': ['auth', 'db', 'rest', 'realtime', 'storage'].map((name) => ({
      name,
      healthy: name !== 'realtime',
      status: name === 'realtime' ? 'COMING_UP' : 'ACTIVE_HEALTHY',
    })),
    '/advisors/security': {
      lints: [
        {
          name: 'rls_disabled_in_public',
          title: 'RLS Disabled in Public',
          level: 'ERROR',
          detail: 'Table `public.photos` is public, but RLS has not been enabled.',
          remediation: 'https://supabase.com/docs/guides/database/database-linter?lint=0013_rls_disabled_in_public',
          metadata: { schema: 'public', name: 'photos', type: 'table' },
          cache_key: 'rls_disabled_in_public_public_photos',
        },
        {
          name: 'rls_enabled_no_policy',
          title: 'RLS Enabled No Policy',
          level: 'INFO',
          detail: 'Table `public.diagnoses` has RLS enabled, but no policies exist.',
          metadata: { schema: 'public', name: 'diagnoses', type: 'table' },
          cache_key: 'rls_enabled_no_policy_public_diagnoses',
        },
      ],
    },
    '/advisors/performance': {
      lints: [
        {
          name: 'unindexed_foreign_keys',
          title: 'Unindexed foreign keys',
          level: 'INFO',
          detail: 'Table `public.plants` has a foreign key `plants_cover_photo_fkey` without a covering index.',
          metadata: { schema: 'public', name: 'plants', type: 'table' },
          cache_key: 'unindexed_foreign_keys_public_plants',
        },
      ],
    },
    '/usage.api-counts': { result: counts },
    '/storage/buckets': [
      { id: 'photos', name: 'photos', public: false, created_at: day(30), updated_at: day(2) },
      { id: 'species', name: 'species', public: true, created_at: day(30), updated_at: day(9) },
    ],
    '/functions': [
      { id: 'f1', slug: 'diagnose', name: 'diagnose', status: 'ACTIVE', version: 7, updated_at: Date.now() },
      {
        id: 'f2',
        slug: 'delete-account',
        name: 'delete-account',
        status: 'ACTIVE',
        version: 2,
        updated_at: Date.now(),
      },
    ],
    '/analytics/endpoints/logs': {
      result: [
        'GET | 200 | /rest/v1/plants?select=*,photos(*)',
        'POST | 201 | /storage/v1/object/photos/u_81/scan.jpg',
        'POST | 200 | /functions/v1/diagnose',
        'GET | 200 | /auth/v1/user',
      ].map((m, i) => ({ timestamp: (Date.now() - i * 41_000) * 1000, event_message: m })),
    },
  };
  const query = (sql: string) => {
    if (sql.includes('pg_database_size'))
      return [{ db_bytes: 48_300_000, users: 1284, mau: 412, storage_bytes: 731_000_000, objects: 5321 }];
    if (sql.includes('date_trunc'))
      return Array.from({ length: 30 }, (_, i) => ({
        day: day(29 - i).slice(0, 10),
        n: 8 + ((i * 7) % 23) + Math.round(i / 2),
      }));
    if (sql.includes('pg_total_relation_size'))
      return [
        { name: 'photos', bytes: 21_000_000, rows: 5321 },
        { name: 'diagnoses', bytes: 9_400_000, rows: 4870 },
        { name: 'plants', bytes: 3_100_000, rows: 2210 },
        { name: 'profiles', bytes: 900_000, rows: 1284 },
      ];
    // The remote schema for the diff: plants lacks the notes column and has RLS off, an extra audit table.
    return [
      {
        name: 'diagnoses',
        rls: true,
        columns: ['id', 'photo_id', 'disease', 'confidence'].map((name) => ({ name, type: 'text' })),
        policies: null,
      },
      {
        name: 'photos',
        rls: false,
        columns: ['id', 'plant_id', 'object_key', 'media type', 'created_at'].map((name) => ({ name, type: 'text' })),
        policies: null,
      },
      {
        name: 'plants',
        rls: false,
        columns: ['id', 'owner_id', 'species', 'nickname', 'saved_at', 'cover_photo'].map((name) => ({
          name,
          type: 'text',
        })),
        policies: [],
      },
      {
        name: 'profiles',
        rls: true,
        columns: ['id', 'display_name', 'plan', 'created_at'].map((name) => ({ name, type: 'text' })),
        policies: ['Owners read their profile', 'Owners update their profile'],
      },
      { name: 'audit_log', rls: false, columns: [{ name: 'id', type: 'bigint' }], policies: null },
    ];
  };
  return new Promise((resolve) => {
    const s = createHttp((req, res) => {
      const url = new URL(req.url ?? '/', 'http://x');
      if (req.headers.authorization !== 'Bearer sbp_e2e_fake') {
        res.writeHead(401).end();
        return;
      }
      let body = '';
      req.on('data', (d) => {
        body += d;
      });
      req.on('end', () => {
        const send = (v: unknown) => res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(v));
        if (req.method === 'POST' && url.pathname.endsWith('/database/query/read-only'))
          return send(query(JSON.parse(body).query));
        // The account: its projects and organizations; creating one only after the confirm.
        if (url.pathname === '/v1/projects' && req.method === 'GET') return send(PROJECTS);
        if (url.pathname === '/v1/organizations')
          return send([{ id: 'org_wmt', slug: 'wmt-mobile', name: 'WMT Mobile' }]);
        if (url.pathname === '/v1/projects' && req.method === 'POST') {
          created.push(JSON.parse(body));
          return send({
            id: 'p_new',
            ref: 'newprojectrefabcdefg',
            name: JSON.parse(body).name,
            region: 'eu-central-1',
            status: 'COMING_UP',
          });
        }
        // Only the read-only endpoint may be used for SQL.
        if (req.method !== 'GET') return res.writeHead(405).end();
        const key = Object.keys(routes).find((k) => url.pathname.endsWith(k));
        return key ? send(routes[key]) : res.writeHead(404).end();
      });
    });
    servers.push(s);
    s.listen(0, '127.0.0.1', () => resolve((s.address() as { port: number }).port));
  });
}

test.beforeAll(async () => {
  mkdirSync(bin, { recursive: true });
  cpSync(join(import.meta.dirname, 'fixtures', 'backend'), dir, { recursive: true });

  // Local services: something listens on each port the status prints, except Inbucket (shown as down).
  const [api, db, studio] = [await listen(), await listen(), await listen()];
  const status = {
    API_URL: `http://127.0.0.1:${api}`,
    GRAPHQL_URL: `http://127.0.0.1:${api}/graphql/v1`,
    DB_URL: `postgresql://postgres:postgres@127.0.0.1:${db}/postgres`,
    STUDIO_URL: `http://127.0.0.1:${studio}`,
    INBUCKET_URL: 'http://127.0.0.1:9',
    ANON_KEY: 'eyJhbGciOiJIUzI1NiJ9.e2e-anon',
    SERVICE_ROLE_KEY: 'eyJhbGciOiJIUzI1NiJ9.e2e-service',
    JWT_SECRET: 'e2e-jwt-secret-never-shown',
  };
  writeFileSync(join(bin, 'status.json'), JSON.stringify(status, null, 2));
  writeFileSync(join(bin, 'projects.json'), JSON.stringify(PROJECTS));
  writeFileSync(join(bin, 'orgs.json'), JSON.stringify([{ id: 'org_wmt', slug: 'wmt-mobile', name: 'WMT Mobile' }]));
  script(
    'docker',
    `case "$1" in info) echo '{"ServerVersion":"29.1.2"}';; *) echo "fake docker: $*" >&2; exit 1;; esac`,
  );
  script(
    'supabase',
    `case "$1" in
  --version) echo "2.62.10";;
  login)
    echo "Here is your login link, open it in the browser https://supabase.com/dashboard/cli/login?session_id=e2e-session&token_name=shipwright&public_key=04e2e"
    echo
    printf "Enter your verification code: "
    read code
    if [ "$code" = "e2e12345" ]; then mkdir -p "$HOME/.supabase"; printf sbp_e2e_fake > "$HOME/.supabase/access-token"; echo "You are now logged in. Happy coding!"; else echo "Invalid verification code"; exit 1; fi;;
  projects) [ -f "$HOME/.supabase/access-token" ] || exit 1; cat "${bin}/projects.json";;
  orgs) [ -f "$HOME/.supabase/access-token" ] || exit 1; cat "${bin}/orgs.json";;
  status) if [ -f "${bin}/running" ]; then cat "${bin}/status.json"; else echo "supabase start is not running." >&2; exit 1; fi;;
  start) echo "Applying migration 20260101000000_init.sql..."; echo "Applying migration 20260102000000_diagnoses.sql..."; echo "Seeding globals from roles.sql..."; echo "Started supabase local development setup."; touch "${bin}/running";;
  stop) echo "Stopped supabase local development setup."; rm -f "${bin}/running";;
  *) exit 1;;
esac`,
  );
  script('firebase', 'case "$1" in login:list) echo "Logged in as dev@leafcheck.app";; *) echo 14.20.0;; esac');
  script('gh', 'echo "You are not logged into any GitHub hosts. To log in, run: gh auth login" >&2; exit 1');
  script('eas', 'echo "Not logged in" >&2; exit 1');

  const apiPort = await managementApi();
  const sw = join(home, 'sw');
  mkdirSync(sw, { recursive: true });
  const store = new Store(join(sw, 'shipwright.db'));
  store.setSetting('firstRun.done', true);
  store.setSetting('accounts.unlinked.acc_claude_default', true);
  store.setSetting('accounts.unlinked.acc_codex_default', true);
  store.setSetting('apps.parentDir', appsDir);
  const a = store.registerApp({ name: 'LeafCheck', path: dir, color: '#178A4C' });
  store.setSetting(`app.${a.id}.discovery`, false);
  store.setSetting(`app.${a.id}.stack`, {
    mobile: 'flutter',
    backend: 'supabase',
    web: null,
    flutterState: 'riverpod',
  });
  appId = a.id;
  // Earlier readings, one a day: the size line has a history to draw.
  store.setSetting(
    `app.${a.id}.supabase.history`,
    Array.from({ length: 8 }, (_, i) => ({
      at: day(8 - i),
      dbBytes: 31_000_000 + i * 2_300_000,
      storageBytes: 420_000_000 + i * 40_000_000,
      users: 900 + i * 50,
      mau: 300 + i * 12,
    })),
  );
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
      SHIPWRIGHT_SUPABASE_API: `http://127.0.0.1:${apiPort}`,
    },
  });
  page = await app.firstWindow();
  await page.setViewportSize({ width: 1440, height: 900 });
});
test.afterAll(async () => {
  await app?.close();
  for (const s of servers) s.close();
});

const theme = async (t: 'dark' | 'light') => {
  await page.evaluate((v) => document.documentElement.setAttribute('data-theme', v), t);
  await page.waitForTimeout(300);
};
const both = async (name: string) => {
  await theme('dark');
  await page.screenshot({ path: join(shots, `${name}-dark.png`) });
  await theme('light');
  await page.screenshot({ path: join(shots, `${name}-light.png`) });
};

const go = (hash: string) =>
  page.evaluate((h) => {
    window.location.hash = h;
  }, hash);
const closeToasts = async () => {
  for (const b of await page.getByRole('button', { name: 'Close toast' }).all()) await b.click().catch(() => {});
};

test('not connected: Home, Connections, Supabase and Database say so; connect once, pick the project', async () => {
  test.setTimeout(120_000);
  // Home: a "Needs you" style card for the Supabase app.
  await go('#/');
  const homeNudge = page.locator('[data-nudge="supabase-account"]');
  await expect(homeNudge).toContainText('Connect Supabase', { timeout: 30_000 });
  await both('connections-home-not-connected');

  // Settings › Connections: one row per account, each with its state.
  await go('#/settings/connections');
  const rows = page.getByTestId('connections');
  await expect(rows.locator('[data-connection="supabase"]')).toHaveAttribute('data-state', 'disconnected', {
    timeout: 30_000,
  });
  await expect(rows.locator('[data-connection="github"]')).toHaveAttribute('data-state', 'disconnected');
  await expect(rows.locator('[data-connection="firebase"]')).toContainText('dev@leafcheck.app');
  await expect(rows.locator('[data-connection="docker"]')).toContainText('Docker 29.1.2');
  // Key-only services are optional and skipped, never errors.
  await expect(rows.locator('[data-connection="app-store-connect"]')).toHaveAttribute('data-state', 'skipped');
  await expect(rows.locator('[data-connection="codemagic"]')).toContainText('Optional · skipped');
  await expect(rows.locator('[data-connection="expo"]')).toHaveAttribute('data-state', 'skipped');
  await expect(rows.locator('[data-connection="github"]').getByRole('button', { name: 'Connect' })).toBeVisible();
  await both('connections-not-connected');

  // Workspace › Supabase and Database: not connected, with Connect and Use local only.
  await go(`#/apps/${appId}/workspace?view=services`);
  const gate = page.getByTestId('supabase-not-connected');
  await expect(gate).toBeVisible({ timeout: 20_000 });
  await expect(gate.getByRole('button', { name: 'Use local only' })).toBeVisible();
  await go(`#/apps/${appId}/workspace?view=database`);
  await expect(page.locator('[data-nudge="supabase-account"]')).toBeVisible({ timeout: 20_000 });
  await go(`#/apps/${appId}/workspace?view=services`);
  await expect(gate).toBeVisible();
  await page.evaluate(() => document.querySelector('main')?.scrollTo(0, 99999));
  await page.waitForTimeout(200);
  await both('workspace-supabase-not-connected');

  // Connect the account once: the token goes to the (test) keychain, never into the page.
  await gate.getByRole('button', { name: 'Connect Supabase' }).click();
  // Browser sign-in through `supabase login`: the link it printed, then the code the browser shows.
  await expect(page.getByTestId('login-url')).toContainText(
    'https://supabase.com/dashboard/cli/login?session_id=e2e-session',
    {
      timeout: 15_000,
    },
  );
  await expect(page.getByTestId('login-code')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Paste an access token instead' })).toBeVisible();
  await both('workspace-supabase-browser-login');
  await page.getByTestId('login-code').fill('e2e12345');
  await page.getByRole('button', { name: 'Continue' }).click();
  const picker = page.getByTestId('supabase-projects');
  await expect(picker).toContainText('SplitNest', { timeout: 15_000 });
  await expect(picker).toContainText('LeafCheck');
  expect((await page.locator('body').textContent()) ?? '').not.toContain('sbp_e2e_fake');
  await closeToasts();
  await page.evaluate(() => document.querySelector('main')?.scrollTo(0, 99999));
  await page.waitForTimeout(200);
  await both('workspace-supabase-pick-project');

  // Create a new project: the exact call is shown, and nothing is sent without the confirm.
  await page.getByRole('button', { name: 'Create a new project' }).click();
  const call = page.getByTestId('supabase-create-call');
  await expect(call).toContainText('POST http://127.0.0.1:');
  await expect(call).toContainText('"organization_slug": "wmt-mobile"');
  await expect(call).toContainText('"db_pass": "••••••••"');
  const create = page.getByRole('button', { name: 'Create project' });
  await expect(create).toBeDisabled();
  await both('workspace-supabase-create-project');
  await page.getByRole('button', { name: 'Cancel' }).click();
  expect(created).toEqual([]);

  // Pick LeafCheck: the remote view takes over.
  await picker
    .locator('div', { hasText: 'leafcheckprojectrefa' })
    .getByRole('button', { name: 'Use this' })
    .first()
    .click();
  await expect(page.getByTestId('supabase-health')).toContainText('realtime', { timeout: 20_000 });
  await closeToasts();

  // Connections now shows the account.
  await go('#/settings/connections');
  await expect(rows.locator('[data-connection="supabase"]')).toHaveAttribute('data-state', 'connected', {
    timeout: 20_000,
  });
  await expect(rows.locator('[data-connection="supabase"]')).toContainText(
    'WMT Mobile · 3 projects · signed in with the Supabase CLI',
  );
  await both('connections-connected');
  await go('#/');
  await expect(page.getByRole('heading', { name: 'Needs you' })).toBeVisible({ timeout: 20_000 });
  await expect(homeNudge).toHaveCount(0, { timeout: 20_000 });
  await go(`#/apps/${appId}/workspace`);
});

test('Workspace › Database draws the schema with RLS, a table panel and live refresh', async () => {
  test.setTimeout(120_000);
  const views = page.getByTestId('ws-views');
  await expect(views.getByRole('tab')).toHaveText(['Code', 'System', 'Database', 'Supabase', 'Keys and secrets'], {
    timeout: 30_000,
  });
  // Code stays the default view.
  await expect(page.getByTestId('ws-tree')).toBeVisible();

  await views.getByRole('tab', { name: 'Database' }).click();
  await expect(page).toHaveURL(/view=database/);
  const cards = page.getByTestId('er-table');
  await expect(cards).toHaveCount(7, { timeout: 15_000 });
  await expect(page.locator('[data-table="public.photos"] [data-rls="off"]')).toContainText('no RLS');
  await expect(page.locator('[data-table="public.profiles"] [data-rls="on"]')).toBeVisible();
  await expect(page.locator('[data-table="public.diagnoses"] [data-rls="no-policies"]')).toBeVisible();
  const summary = page.getByTestId('db-summary');
  await expect(summary).toContainText('1 without RLS');
  await expect(summary).toContainText('1 planned in the doc');
  await expect(page.locator('[data-edge="plants->profiles"]')).toHaveCount(1);
  for (const b of await page.getByRole('button', { name: 'Close toast' }).all()) await b.click().catch(() => {});
  await page.waitForTimeout(300);
  await both('workspace-database');

  // A table: columns, policies, where it was created, which modules use it.
  await page.locator('[data-table="public.plants"]').click();
  const panel = page.getByTestId('db-table-panel').locator('..');
  await expect(page.getByTestId('db-table-panel')).toContainText('plants');
  await expect(panel.getByTestId('db-policy')).toContainText('Owners manage plants');
  await expect(panel).toContainText('supabase/migrations/20260101000000_init.sql:11');
  await expect(panel.getByTestId('db-usage')).toContainText('lib/features/garden/garden_repository.dart:7');
  await expect(panel).toContainText('garden · 2');
  await both('workspace-database-table');

  // The RLS warning on a table without it.
  await page.locator('[data-table="public.photos"]').click();
  await expect(page.getByTestId('db-rls')).toContainText('no RLS');

  // Open the migration in the Code view.
  await page.locator('[data-table="public.plants"]').click();
  await panel.getByRole('button', { name: /Open 20260101000000_init\.sql/ }).click();
  await expect(page.getByTestId('ws-pathbar')).toContainText('20260101000000_init.sql', { timeout: 15_000 });
  await expect(page.getByTestId('ws-code')).toContainText('create table public.plants');

  // Live: a new migration adds a table without leaving the view.
  await page.getByTestId('ws-views').getByRole('tab', { name: 'Database' }).click();
  await expect(cards).toHaveCount(7);
  writeFileSync(
    join(dir, 'supabase', 'migrations', '20260103000000_care_tips.sql'),
    'create table public.care_tips (\n  id bigint generated always as identity primary key,\n  species text not null,\n  tip text not null\n);\nalter table public.care_tips enable row level security;\ncreate policy "Anyone reads tips" on public.care_tips for select using (true);\n',
  );
  await expect(cards).toHaveCount(8, { timeout: 15_000 });
  await expect(page.locator('[data-table="public.care_tips"] [data-rls="on"]')).toBeVisible();
});

test('Workspace › Supabase: local stack start, services, analytics, advisors and the schema diff', async () => {
  test.setTimeout(120_000);
  await page.getByTestId('ws-views').getByRole('tab', { name: 'Supabase' }).click();
  await expect(page).toHaveURL(/view=services/);
  await expect(page.getByText('The local stack is stopped')).toBeVisible({ timeout: 20_000 });
  await expect(page.getByText('Supabase CLI 2.62.10 · Docker 29.1.2')).toBeVisible();

  // Start runs only on the click, and streams its output.
  await page.getByRole('button', { name: 'Start', exact: true }).click();
  await expect(page.getByTestId('job-log')).toContainText('Started supabase local development setup.', {
    timeout: 15_000,
  });
  const services = page.getByTestId('supabase-services');
  await expect(services).toContainText('Studio', { timeout: 20_000 });
  await expect(services.getByTitle('up')).toHaveCount(7);
  await expect(services.getByTitle('down')).toHaveCount(1);
  await expect(page.getByTestId('supabase-db-url')).toHaveText(
    /postgresql:\/\/postgres:••••@127\.0\.0\.1:\d+\/postgres/,
  );
  const text = (await page.locator('main').textContent()) ?? '';
  expect(text).not.toContain('e2e-jwt-secret');
  expect(text).not.toContain('eyJhbGci');

  // Remote project: health, KPIs and charts.
  await expect(page.getByTestId('supabase-health')).toContainText('realtime', { timeout: 20_000 });
  const analytics = page.getByTestId('supabase-analytics');
  await expect(analytics).toContainText('1,284');
  await expect(analytics).toContainText('48.3 MB');
  await expect(analytics.locator('.recharts-area')).toHaveCount(4);
  await expect(page.getByTestId('supabase-advisors')).toContainText('RLS Disabled in Public');
  await page.mouse.move(10, 10);
  await page.waitForTimeout(500);
  await both('workspace-supabase-local');

  await analytics.scrollIntoViewIfNeeded();
  await page.evaluate(() => {
    const el = document.querySelector('[data-testid="supabase-analytics"]');
    el?.scrollIntoView({ block: 'start' });
  });
  await page.waitForTimeout(400);
  await both('workspace-supabase-analytics');

  await page.getByTestId('supabase-advisors').scrollIntoViewIfNeeded();
  await page.waitForTimeout(200);
  await both('workspace-supabase-advisors');

  // Migrations vs remote.
  await page.getByRole('button', { name: 'Compare', exact: true }).click();
  const diff = page.getByTestId('supabase-diff');
  await expect(diff).toContainText('audit_log', { timeout: 15_000 });
  await expect(diff).toContainText('plants RLS');
  await expect(diff).toContainText('care_tips');
  await diff.scrollIntoViewIfNeeded();
  await page.waitForTimeout(200);
  await both('workspace-supabase-diff');

  // Stop.
  await page.getByRole('button', { name: 'Stop', exact: true }).click();
  await expect(page.getByTestId('job-log')).toContainText('Stopped supabase local development setup.', {
    timeout: 15_000,
  });
  await expect(page.getByText('The local stack is stopped')).toBeVisible({ timeout: 20_000 });
});
