import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { type ElectronApplication, _electron as electron, expect, type Page, test } from '@playwright/test';
import { newId, type SessionRow } from '../../../packages/shared/src/index';
import { Store } from '../../../packages/store/src/index';

/**
 * Publishing un-parked: the per-app tabs (Bugs, Security, Marketing, Assets, Store, Releases), 33 Store guidelines
 * pre-check, 32 Release at G6, 34 Marketing track and 35 ASO and SEO. A seeded app (temp SHIPWRIGHT_HOME, own
 * --user-data-dir) has its code, docs/11-store/precheck.json from the store agent, release notes and marketing
 * files; P6 waits at G6. Nothing here starts an agent, a paid CLI or talks to a store.
 */
let app: ElectronApplication;
let page: Page;
const shots = join(import.meta.dirname, '__screenshots__', 'actual');
const home = mkdtempSync(join(tmpdir(), 'sw-e2e-'));
const appsDir = mkdtempSync(join(tmpdir(), 'sw-apps-'));
let appId = '';
let emptyId = '';

const write = (dir: string, rel: string, text: string) => {
  mkdirSync(dirname(join(dir, rel)), { recursive: true });
  writeFileSync(join(dir, rel), text);
};
const ago = (min: number) => new Date(Date.now() - min * 60_000).toISOString();
const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', ['-c', 'user.name=Seed', '-c', 'user.email=seed@localhost', ...args], { cwd, stdio: 'pipe' });

function session(store: Store, id: string, role: string, task: string, cwd: string, minAgo: number) {
  const row: SessionRow = {
    id: newId('ses_'),
    appId: id,
    role,
    task,
    cli: 'claude',
    accountId: 'acc_seed',
    model: role === 'release' ? 'haiku' : 'sonnet',
    effort: 'low',
    cwd,
    pid: null,
    state: 'ended',
    parentId: null,
    lineage: 'new',
    cliSessionId: null,
    turns: 6,
    freshTokens: 18_000,
    cacheReadTokens: 60_000,
    outputTokens: 2_400,
    costUsd: 0.04,
    startedAt: ago(minAgo + 4),
    lastEventAt: ago(minAgo),
    transcriptPath: null,
    summary: role === 'marketing' ? 'Wrote the v0.3.2 release post and a beta recruiting post.' : null,
    command: '',
  };
  store.insertSession(row);
  return row.id;
}

const approved = (days: number) => ({
  status: 'approved',
  attempt: 1,
  comment: null,
  startedAt: ago(days * 1440 + 60),
  steps: {},
  runs: {},
  gate: { decision: 'approved', at: ago(days * 1440), comment: null, commit: 'a3f9c21e7b0d4c55' },
  needId: null,
});

function seedPantry(store: Store) {
  const dir = join(appsDir, 'pantrypal');
  const w = (rel: string, text: string) => write(dir, rel, text);
  w(
    'docs/00-intake.md',
    '---\nstatus: done\nplatforms: [android, ios]\n---\n# PantryPal\n\n**Idea.** Scan groceries and get reminded before food expires.\n',
  );
  w('docs/03-prd.md', '---\nstatus: done\nowner: pm\n---\n# PantryPal PRD\n');
  w(
    'pubspec.yaml',
    'name: pantrypal\nversion: 0.3.2+18\ndependencies:\n  mobile_scanner: ^5.0.0\n  google_sign_in: ^6.0.0\n  sign_in_with_apple: ^6.0.0\n  firebase_analytics: ^11.0.0\n',
  );
  w('lib/features/auth/auth.dart', 'Future<void> signUp() async {}\n');
  w('lib/features/settings/settings.dart', '// Settings\n\nFuture<void> deleteAccount() async {}\n');
  w('android/app/build.gradle', 'android {\n  defaultConfig {\n    targetSdk 36\n  }\n}\n');
  w(
    'android/app/src/main/AndroidManifest.xml',
    '<manifest>\n  <uses-permission android:name="android.permission.CAMERA"/>\n  <uses-permission android:name="android.permission.READ_MEDIA_IMAGES"/>\n</manifest>\n',
  );
  w(
    'ios/Runner/Info.plist',
    '<plist><dict><key>NSCameraUsageDescription</key><string>Scan grocery barcodes</string></dict></plist>',
  );
  // The store agent's results for the rules no script can check.
  w(
    'docs/11-store/precheck.json',
    JSON.stringify({
      ranAt: ago(90),
      checks: [
        {
          id: '3.1.2',
          result: 'fail',
          evidence: 'Terms link missing on the paywall · lib/features/paywall/paywall.dart:88',
          fix: 'Add Terms of Use and Privacy links under the price',
          route: 'mobile-dev',
        },
        {
          id: '5.1.2',
          result: 'warning',
          evidence: 'Firebase Analytics collects product interaction; add it to the labels',
          fix: 'Add Product Interaction to the privacy labels',
          route: 'store',
        },
        {
          id: 'play-data-safety',
          result: 'warning',
          evidence: 'Same analytics gap as the App Store labels',
          fix: 'Declare App interactions in Data safety',
          route: 'store',
        },
        {
          id: 'play-account-deletion-web',
          result: 'fail',
          evidence: 'Web deletion URL is missing',
          fix: 'Publish pantrypal.app/delete-account',
          route: 'supabase',
        },
        { id: '3.1.1', result: 'pass', evidence: 'RevenueCat with StoreKit' },
        { id: 'play-billing', result: 'pass', evidence: 'RevenueCat with Play Billing' },
        { id: 'play-disclosure', result: 'pass', evidence: 'Prominent disclosure before the camera request' },
        { id: '1.2', result: 'pass', evidence: 'No user-generated content' },
      ],
    }),
  );
  w('docs/11-store/precheck.md', '---\nstatus: done\nowner: store\n---\n# Store pre-check\n');
  // P6: release notes, the plan, an earlier release and the APK on disk.
  w(
    'docs/09-releases/release.json',
    JSON.stringify({
      version: '0.3.2',
      build: 18,
      previous: '0.3.1',
      groups: [
        { name: 'internal', testers: 4, note: 'WMT mobile team' },
        { name: 'beta', testers: 12, note: 'invited 20 Nov' },
      ],
    }),
  );
  w(
    'docs/09-releases/notes.md',
    "---\nstatus: draft\nowner: release\nversion: 0.3.2\n---\n## What's new\n\n- Expiry reminders: get a notification the day before food expires.\n- Shared pantry no longer duplicates items you edit offline.\n\n## What to test\n\n- Add an item with no expiry date set.\n- Edit an item in airplane mode, then reconnect. You should see one item, not two.\n",
  );
  w(
    'docs/09-releases/history.json',
    JSON.stringify([{ version: '0.3.1', at: ago(7 * 1440), groups: ['internal', 'beta'] }]),
  );
  w('build/app/outputs/flutter-apk/app-release.apk', 'apk');
  // Marketing (docs/10-marketing).
  w(
    'docs/10-marketing/positioning.md',
    '---\nphase: P2\nsummary: Audience, 3 pains, one-line promise\n---\n# Positioning\n',
  );
  w('docs/10-marketing/name-ideas.md', '---\nsummary: 5 names, store conflicts checked\n---\n# Names\n');
  w(
    'docs/10-marketing/release-post.md',
    "---\nphase: P6\nowner: marketing\nsummary: What's new for v0.3.2\n---\n# Release post\n",
  );
  w(
    'docs/10-marketing/aso-keywords.json',
    JSON.stringify({
      sources: ['store search suggest', 'competitor listings'],
      keywords: [
        { keyword: 'pantry tracker', volume: 8100, estimate: true, difficulty: 42, rank: null, placedIn: 'Title' },
        {
          keyword: 'food expiration reminder',
          volume: 3400,
          estimate: true,
          difficulty: 28,
          rank: null,
          placedIn: 'Subtitle',
        },
        {
          keyword: 'grocery barcode scanner',
          volume: 5200,
          estimate: true,
          difficulty: 55,
          rank: null,
          placedIn: 'Keywords',
        },
        {
          keyword: 'meal planner',
          volume: 40000,
          estimate: true,
          difficulty: 88,
          rank: null,
          placedIn: 'Skip: too hard',
        },
      ],
    }),
  );
  w(
    'docs/10-marketing/store-listing.json',
    JSON.stringify({
      apple: {
        name: 'PantryPal: Pantry Tracker',
        subtitle: 'Expiry reminders and scanner',
        keywords: 'fridge,inventory,grocery,expiration,food waste,barcode,household,shopping list',
      },
      google: {
        title: 'PantryPal: Pantry Tracker',
        shortDescription: 'Scan groceries, get reminded before food expires, and share one pantry at home.',
      },
    }),
  );
  w('docs/10-marketing/store-listing.md', '---\nphase: P7\nsummary: Title, subtitle, keywords, text\n---\n# Listing\n');
  w(
    'docs/10-marketing/launch-plan.json',
    JSON.stringify({
      budget: 'Ad budget: $0 to start, organic first',
      steps: [
        { when: 'Week -2', title: 'Waitlist page live', detail: 'Landing page with the waitlist form', status: 'done' },
        { when: 'Week -1', title: 'Recruit beta testers', detail: 'r/ZeroWaste, waitlist email', status: 'active' },
        { when: 'Launch day', title: 'Store listing and Product Hunt', detail: 'Tuesday 00:01 PT', status: 'todo' },
      ],
    }),
  );
  w(
    'docs/10-marketing/ideas.json',
    JSON.stringify([{ title: 'Household invite gives 1 month Pro', tag: 'Growth', impact: 'High', effort: 'S' }]),
  );
  w(
    'docs/10-marketing/seo-articles/milk.md',
    '---\ntitle: How long does milk last after opening?\nstatus: draft\nsearches: 14k est. searches / month\n---\n# Milk\n',
  );
  w(
    'docs/08-bugs/pantry-duplicate.md',
    '---\nstatus: open\nmodule: pantry\nseverity: high\nac: AC-pantry-04\n---\n# Editing offline duplicates an item\n',
  );
  w(
    'docs/08-bugs/scanner-blur.md',
    '---\nstatus: fixed\nmodule: scanner\nseverity: low\n---\n# Scanner blurs in low light\n',
  );
  w(
    'docs/09-security.md',
    '---\nstatus: done\nowner: security\n---\n# Security\n\n| Finding | Severity |\n|---|---|\n| RLS missing on items | High |\n| Logs include email | Low |\n',
  );
  w('.gitignore', '.shipwright/\nbuild/\n');
  git(dir, 'init', '-q', '-b', 'main');
  git(dir, 'add', '-A');
  git(dir, 'commit', '-q', '-m', 'seed');
  const a = store.registerApp({ name: 'PantryPal', path: dir, color: '#E5484D' });
  store.setSetting(`app.${a.id}.stack`, {
    mobile: 'flutter',
    backend: 'supabase',
    web: null,
    flutterState: 'riverpod',
  });
  store.setSetting(`app.${a.id}.discovery`, false);
  const notes = session(store, a.id, 'release', 'P6 Release · Tester notes and distribution plan', dir, 30);
  const post = session(store, a.id, 'marketing', 'P6 Release · Release post and beta recruiting', dir, 20);
  store.setSetting(`app.${a.id}.pipeline`, {
    P2: { ...approved(9), status: 'skipped', gate: null },
    P3: approved(8),
    P4: approved(6),
    P5: approved(1),
    P6: {
      status: 'gate',
      attempt: 1,
      comment: null,
      startedAt: ago(60),
      steps: { 'release-notes': notes, 'release-post': post },
      runs: {
        'release:tests': { status: 'passed', at: ago(50), reason: null, log: '.shipwright/logs/release_tests.log' },
        'release:build': { status: 'passed', at: ago(40), reason: null, log: '.shipwright/logs/release_build.log' },
        'release-notes': { status: 'done', at: ago(30) },
        'release-post': { status: 'done', at: ago(20) },
      },
      gate: null,
      needId: null,
    },
  });
  return a.id;
}

test.beforeAll(async () => {
  const store = new Store(join(home, 'shipwright.db'));
  store.setSetting('firstRun.done', true);
  store.setSetting('startup.check', false);
  // Never link this machine's logins: nothing here may start a real session.
  store.setSetting('accounts.unlinked.acc_claude_default', true);
  store.setSetting('accounts.unlinked.acc_codex_default', true);
  store.setSetting('apps.parentDir', appsDir);
  appId = seedPantry(store);
  const empty = join(appsDir, 'fitstreak');
  write(empty, 'docs/00-intake.md', '---\nstatus: done\nplatforms: [android]\n---\n# FitStreak\n');
  emptyId = store.registerApp({ name: 'FitStreak', path: empty, color: '#3E63DD' }).id;
  store.close();

  app = await electron.launch({
    args: [join(import.meta.dirname, '..', 'out', 'main', 'index.js'), `--user-data-dir=${join(home, 'chromium')}`],
    // A Mac, so the App Store rules are checked too (without one they are "later", see main/platforms).
    env: {
      ...process.env,
      SHIPWRIGHT_HOME: home,
      SHIPWRIGHT_APPS_DIR: appsDir,
      SHIPWRIGHT_NO_OS_NOTIFY: '1',
      SHIPWRIGHT_FAKE_MAC: '1',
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
const shot = async (name: string) => {
  await page.locator('main').evaluate((m) => m.scrollTo({ top: 0 }));
  await page.waitForTimeout(500);
  await page.screenshot({ path: join(shots, name) });
};

test('every per-app tab is back, in the design order', async () => {
  await go(`#/apps/${appId}/docs`);
  const tabs = page.locator('nav', { has: page.getByRole('link', { name: 'Pipeline', exact: true }) });
  await expect(tabs.getByRole('link', { name: 'Store' })).toBeVisible({ timeout: 30_000 });
  const labels = await tabs.locator('a').allInnerTexts();
  expect(labels).toEqual([
    'Pipeline',
    'Documents',
    'Design',
    'Workspace',
    'Graph',
    'Memory',
    'Analytics',
    'Bugs',
    'Orchestrator',
    'Marketing',
    'Assets',
    'Store',
    'Tokens',
    'Releases',
  ]);
  await expect(tabs.locator('span', { hasText: 'Coming in' })).toHaveCount(0);
});

test('33 Store: guideline library, rule checks, score, fixes and manual items; Store connect is off', async () => {
  await theme('dark');
  await go(`#/apps/${appId}/store`);
  const checks = page.getByTestId('store-checks');
  await expect(checks).toBeVisible({ timeout: 20_000 });
  // Before the script checks: the agent's results are in, the script rules are not checked yet.
  await expect(page.getByText('Nothing has been checked yet')).toHaveCount(0);
  await page.getByRole('button', { name: 'Re-run check' }).click();
  await expect(page.getByText(/Script checks re-run/)).toBeVisible({ timeout: 15_000 });
  // Script results from the code: targetSdk 36 passes, the photo permission is a warning, deletion passes.
  const row = (id: string) => checks.locator(`[data-testid="store-check"][data-rule="${id}"]`);
  await expect(row('play-target-sdk')).toHaveAttribute('data-result', 'pass');
  await expect(row('play-photo-picker')).toHaveAttribute('data-result', 'warning');
  await expect(row('5.1.1(v)')).toHaveAttribute('data-result', 'pass');
  await expect(row('5.1.1(v)')).toContainText('lib/features/settings/settings.dart:3');
  await expect(row('3.1.2')).toHaveAttribute('data-result', 'fail');
  await expect(row('3.1.2')).toContainText('→ Flutter developer');
  await expect(row('2.1')).toHaveAttribute('data-result', 'manual');

  const lib = page.getByTestId('guideline-library');
  await expect(lib).toContainText('App Store Review Guidelines');
  await expect(lib).toContainText('Google Play policies');
  await expect(lib).toContainText('Rules synced 1 Dec 2026');
  const score = page.getByTestId('store-score');
  await expect(score).toContainText('Not ready to submit');
  await expect(score.getByRole('button', { name: /Send \d+ fixes to agents/ })).toBeEnabled();
  await expect(page.getByTestId('store-connect')).toContainText('Store connect: Off');
  await expect(page.getByText('Rule changes since last sync')).toBeVisible();
  await shot('store-dark.png');

  // Filters and a library section.
  await checks.getByRole('button', { name: /^Passing/ }).click();
  await expect(checks.getByTestId('store-check').first()).toHaveAttribute('data-result', 'pass');
  await checks.getByRole('button', { name: /^All/ }).click();
  await lib.getByRole('button', { name: /3 · Business/ }).click();
  await expect(checks.getByTestId('store-check')).toHaveCount(2);
  await lib.getByRole('button', { name: /3 · Business/ }).click();

  // Manual items go to Needs you (no agent runs).
  await score.getByRole('button', { name: /Add \d+ manual items? to Needs you/ }).click();
  await expect(page.getByText(/manual items? added to Needs you/)).toBeVisible({ timeout: 10_000 });
  await expect(row('2.1')).toContainText('in Needs you');

  // Store connect cannot turn on without its keys.
  const connect = page.getByTestId('store-connect');
  await connect.getByRole('switch', { name: 'App Store connect' }).click();
  await expect(page.getByText(/Store connect needs ASC_ISSUER_ID/)).toBeVisible({ timeout: 10_000 });
  await expect(connect).toContainText('Store connect: Off');

  await theme('light');
  await shot('store-light.png');
  await theme('dark');

  // Export writes docs/11-store/report.md and opens it.
  await page.getByRole('button', { name: 'Export report' }).click();
  await expect(page).toHaveURL(/docs\?file=docs%2F11-store%2Freport\.md|docs\?file=docs\/11-store\/report\.md/, {
    timeout: 10_000,
  });
});

test('33 Store on an app with nothing yet: an honest empty state', async () => {
  await go(`#/apps/${emptyId}/store`);
  await expect(page.getByText('Nothing has been checked yet')).toBeVisible({ timeout: 20_000 });
  await expect(page.getByTestId('store-score')).toContainText('Not ready to submit');
  await expect(page.getByTestId('guideline-library')).not.toContainText('App Store Review Guidelines'); // Android only
  await shot('store-empty.png');
});

test('32 Release at G6: steps, notes, groups, history; Firebase not connected', async () => {
  await go(`#/apps/${appId}/releases`);
  const g6 = page.getByTestId('g6-card');
  await expect(g6).toContainText('Send PantryPal v0.3.2 to 16 testers', { timeout: 20_000 });
  await expect(g6).toContainText('Firebase is not connected');
  await expect(g6.getByRole('button', { name: 'Download APK' })).toBeVisible();
  await expect(g6.getByRole('button', { name: 'Hold release' })).toBeVisible();
  await expect(g6.getByRole('button', { name: 'Approve G6' })).toBeVisible();
  await expect(page.getByTestId('release-step-distribute')).toContainText('Waits for you at G6');
  await expect(page.getByTestId('release-step-release:tests')).toContainText('Passed');
  await expect(page.getByText('Expiry reminders: get a notification')).toBeVisible();
  await expect(page.getByTestId('tester-groups')).toContainText('Firebase not connected');
  await expect(page.getByText('v0.3.1')).toBeVisible();
  await shot('releases.png');
  // The Pipeline shows P6 at its gate and P7 as a real phase.
  await go(`#/apps/${appId}`);
  await expect(page.getByRole('button', { name: 'Review the release at G6' })).toBeVisible({ timeout: 20_000 });
  await expect(page.getByText('Coming in')).toHaveCount(0);
  await expect(page.getByTestId('built-banner')).toContainText('Release (P6) and Store (P7) come next');
  await shot('pipeline-g6.png');
});

test('34 Marketing track and 35 ASO and SEO', async () => {
  await go(`#/apps/${appId}/marketing`);
  const track = page.getByTestId('marketing-track');
  await expect(track).toBeVisible({ timeout: 20_000 });
  await expect(track).toContainText('positioning.md');
  await expect(track).toContainText('release-post.md');
  await expect(track).toContainText('store-listing.md');
  await expect(page.getByTestId('marketing-agents')).toContainText('Marketing strategist');
  await expect(page.getByTestId('marketing-agents')).toContainText('Store agent');
  await expect(page.getByText('Household invite gives 1 month Pro')).toBeVisible();
  await expect(page.getByText('Wrote the v0.3.2 release post')).toBeVisible();
  await shot('marketing.png');

  await page.getByRole('link', { name: 'ASO and SEO' }).click();
  await expect(page.getByTestId('aso-keywords')).toContainText('pantry tracker', { timeout: 20_000 });
  await expect(page.getByTestId('aso-keywords')).toContainText('8.1k est.');
  await expect(page.getByTestId('listing-draft')).toContainText('25 / 30');
  await expect(page.getByTestId('landing-seo')).toContainText('No docs/10-marketing/seo-audit.json yet');
  await expect(page.getByTestId('launch-plan')).toContainText('Recruit beta testers');
  await shot('aso.png');
});

test('Bugs and Assets read the app folder; Security is a card on the Pipeline', async () => {
  await go(`#/apps/${appId}/bugs`);
  await expect(page.getByTestId('bug-row')).toHaveCount(1, { timeout: 20_000 });
  await expect(page.getByText('Editing offline duplicates an item')).toBeVisible();
  await shot('bugs.png');
  // The old Security tab address lands on the Pipeline, where the security agent's card sums it up.
  await go(`#/apps/${appId}/security`);
  const card = page.getByTestId('security-card');
  await expect(card).toContainText('1 high · 0 med · 1 low', { timeout: 20_000 });
  await expect(page.getByRole('link', { name: 'Security', exact: true })).toHaveCount(0);
  await card.screenshot({ path: join(shots, 'security-card.png') });
  await go(`#/apps/${appId}/assets`);
  await expect(page.getByText('No images yet')).toBeVisible({ timeout: 20_000 });
});
