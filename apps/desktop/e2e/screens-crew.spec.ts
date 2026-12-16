import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type ElectronApplication, _electron as electron, expect, type Page, test } from '@playwright/test';
import { Store } from '../../../packages/store/src/index';

/**
 * Crew setup (06), Meet Rivet (07), Marketplace (08), Create agent (09), Create skill (10), Ideas radar (11) and
 * Memory and cache (26) against seeded data in a temp SHIPWRIGHT_HOME and a temp HOME (so the person's own
 * ~/.claude is never read), with its own Chromium profile. No agent or CLI runs: nothing here starts a session.
 * The Marketplace search may reach skills.sh; offline it must say so instead of showing results.
 */
let app: ElectronApplication;
let page: Page;
const shots = join(import.meta.dirname, '__screenshots__', 'actual');
const home = mkdtempSync(join(tmpdir(), 'sw-e2e-crew-'));
const fakeHome = mkdtempSync(join(tmpdir(), 'sw-e2e-home-'));
const appsDir = mkdtempSync(join(tmpdir(), 'sw-apps-'));
let appId = '';

const put = (root: string, rel: string, text: string) => {
  mkdirSync(join(root, rel, '..'), { recursive: true });
  writeFileSync(join(root, rel), text);
};

test.beforeAll(async () => {
  // A small team library: the Flutter agent and two skills, no security or database skills (they show as missing).
  const lib = join(home, 'lib');
  put(
    lib,
    'Flutter_Agentic_coding_guidelines/agents/flutter-developer.md',
    '---\nname: flutter-developer\ndescription: Implements Flutter features\nmodel: sonnet\n---\nBuild.\n',
  );
  put(
    lib,
    'Flutter_Agentic_coding_guidelines/skills/flutter-architecture/SKILL.md',
    '---\nname: flutter-architecture\ndescription: Feature-first Flutter architecture\n---\n# Arch\n',
  );
  put(
    lib,
    'Flutter_Agentic_coding_guidelines/skills/form-validation/SKILL.md',
    '---\nname: form-validation\ndescription: Validates forms with the Validator class\n---\n# Forms\n',
  );
  put(
    lib,
    'QA_Agentic_coding_guidelines/agents/qa-engineer.md',
    '---\nname: qa-engineer\ndescription: Plans and runs QA\n---\nQA.\n',
  );

  const shared = join(home, 'shared');
  // Installed from skills.sh (has .source.json), a skill draft with evals, an agent draft.
  put(
    shared,
    'skills/supabase/SKILL.md',
    '---\nname: supabase\ndescription: Supabase auth, storage, RLS and edge functions. Use when building on Supabase.\n---\n# Supabase\n',
  );
  put(
    shared,
    'skills/supabase/.source.json',
    JSON.stringify({
      from: 'skills.sh',
      repo: 'supabase/agent-skills',
      skillId: 'supabase',
      installs: 387032,
      url: 'https://skills.sh/supabase/agent-skills/supabase',
      installedAt: '2026-12-10T08:00:00Z',
    }),
  );
  put(
    shared,
    'skills/pricing-subscription/SKILL.md',
    '---\nname: pricing-subscription\ndescription: "Plan subscription tiers, trials, RevenueCat entitlements and paywall placements for a mobile app. Use when the PM writes the subscription plan at P3."\nteam: product\nversion: 0.1.0\nstatus: draft\n---\n\n# Pricing and subscriptions\n\n## Inputs\nRead 02-research/pricing.md and competitors.md. Never invent a competitor price.\n\n## Rules\n- Free tier limits are counts users can feel (e.g. 20 items).\n- Pro has monthly and yearly; yearly shows the saving.\n- Every paywall states price, term and auto-renew, with Restore, Terms and Privacy links.\n',
  );
  put(shared, 'skills/pricing-subscription/references/tiers.md', '# Tiers\n');
  put(
    shared,
    'skills/pricing-subscription/evals/cases.json',
    JSON.stringify([
      { name: 'Plan from research', prompt: 'Plan Pro pricing for QuickInvoice', expect: 'Tiers with sources' },
      { name: 'Countable free tier', prompt: 'Where should the paywall placements go?', expect: 'A countable limit' },
      { name: 'Paywall links', prompt: 'Fix the paywall button colour', expect: 'Skips' },
    ]),
  );
  put(
    shared,
    'skills/pricing-subscription/evals/results.json',
    JSON.stringify([
      { name: 'Plan from research', pass: true, why: 'ok' },
      { name: 'Countable free tier', pass: true, why: 'ok' },
      { name: 'Paywall links', pass: false, why: 'no Play cancel path' },
    ]),
  );
  put(
    shared,
    'skills/pricing-subscription/notes.json',
    JSON.stringify([{ line: 16, text: 'Google Play needs a clear cancel path too.' }]),
  );
  put(
    shared,
    'agents/flutter-developer-riverpod.md',
    '---\nname: flutter-developer-riverpod\ndescription: "Flutter developer on Riverpod 3 with code generation"\nteam: mobile\nreplaces: mobile-dev\nmodel: sonnet\nskills: flutter-architecture, form-validation\nversion: 0.1.0\nstatus: draft\n---\n\nYou build one module at a time from its contract in 05-modules/<m>.md.\n',
  );

  // A Scout run (fixture data written the way the Scout writes it).
  put(
    home,
    'radar/2026-12-10/ideas.json',
    JSON.stringify({
      stats: { postsRead: 4812, painClusters: 37, breakoutApps: 2 },
      daily: Array.from({ length: 14 }, (_, i) => ({
        day: `2026-11-${String(27 + i > 30 ? 27 + i - 30 : 27 + i).padStart(2, '0')}`,
        bySource: {
          reddit: 20 + ((i * 7) % 13),
          hackernews: 5 + (i % 4),
          producthunt: 4 + (i % 3),
          stores: 8 + ((i * 3) % 5),
        },
      })),
      ideas: [
        {
          title: 'Receipt splitter for group trips',
          clusters: ['c1'],
          summary: 'Snap the bill, split by item, settle offline.',
          score: 8.1,
          signals: [
            { source: 'reddit', text: '412 posts' },
            { source: 'stores', text: '220 1-2★ reviews' },
          ],
          scores: { pain: 8, frequency: 8, willPay: 7, competition: 6, buildSize: 9 },
          estimate: '6 modules · ~9 h',
          note: null,
        },
        {
          title: 'Pet medication reminders shared with the vet',
          summary: 'Owners miss doses; vets want a log.',
          score: 7.6,
          signals: [{ source: 'reddit', text: '188 posts' }],
          scores: { pain: 8, frequency: 7 },
          estimate: '7 modules · ~10 h',
          note: 'Overlaps PetPal: could be a PetPal feature',
        },
      ],
      themes: [
        { name: 'Receipt splitting with photos', changePct: 212 },
        { name: 'Offline-first note apps', changePct: 64 },
      ],
      breakout: [
        {
          name: 'Tally Trip',
          category: 'Travel',
          launched: '19 Nov',
          rating: '4.8★',
          rank: '#14 Travel US',
          working: 'Splits a bill from one photo',
          gap: 'No offline mode',
        },
      ],
    }),
  );

  // The zero-token collection of that day (what main/radar-sources writes) and the run record.
  put(home, 'radar/2026-12-10/analysis.json', JSON.stringify(radarAnalysis()));
  put(
    home,
    'radar/2026-12-10/run.json',
    JSON.stringify({
      date: '2026-12-10',
      phase: 'done',
      trigger: 'manual',
      startedAt: '2026-12-10T07:00:00Z',
      finishedAt: '2026-12-10T07:04:00Z',
      reason: null,
      attempts: [{ sessionId: 'ses_none', kind: 'full', startedAt: '2026-12-10T07:02:00Z', outcome: null }],
    }),
  );

  const store = new Store(join(home, 'shipwright.db'));
  store.setSetting('firstRun.done', true);
  store.setSetting('accounts.unlinked.acc_claude_default', true);
  store.setSetting('accounts.unlinked.acc_codex_default', true);
  store.setSetting('apps.parentDir', appsDir);
  store.setSetting('library.path', lib);
  store.setSetting('library.extraSkillRoots', [join(shared, 'skills')]);
  const dir = join(appsDir, 'leafcheck');
  mkdirSync(join(dir, 'docs'), { recursive: true });
  writeFileSync(join(dir, 'docs', '00-intake.md'), '---\nstatus: done\n---\n# LeafCheck\n');
  execFileSync('git', ['init', '-q', '-b', 'main', dir]);
  const a = store.registerApp({ name: 'LeafCheck', path: dir, color: '#178A4C' });
  appId = a.id;
  store.setSetting(`app.${a.id}.discovery`, false);
  store.setSetting(`app.${a.id}.hold`, true);
  store.close();

  app = await electron.launch({
    args: [join(import.meta.dirname, '..', 'out', 'main', 'index.js'), `--user-data-dir=${join(home, 'chromium')}`],
    env: {
      ...process.env,
      HOME: fakeHome,
      SHIPWRIGHT_HOME: home,
      SHIPWRIGHT_APPS_DIR: appsDir,
      SHIPWRIGHT_NO_OS_NOTIFY: '1',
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
const main = () => page.locator('main');

test('06 Crew setup lists missing skills, essentials, patterns and MCP servers per role', async () => {
  await go('#/settings/crew');
  await expect(main().getByTestId('missing-skills')).toBeVisible({ timeout: 20_000 });
  // The database designer and security rules name skills this library lacks.
  await expect(main().getByTestId('gap-database-schema-designer')).toBeVisible();
  await expect(main().getByTestId('gap-security-threat-model')).toBeVisible();
  await expect(main().getByTestId('essentials')).toContainText('Context7 MCP');
  await expect(main().getByTestId('patterns')).toContainText('Schema before code');
  await expect(main().getByTestId('mcp-servers')).toContainText('Pencil');
  await expect(main().getByTestId('role-tools')).toContainText('CodeGraph');
  await page.screenshot({ path: join(shots, 'crew-setup.png'), fullPage: true });
  await expect(async () => {
    await main()
      .getByTestId('missing-skills')
      .evaluate((el) => el.scrollIntoView({ block: 'start' }), undefined, { timeout: 2000 });
  }).toPass({ timeout: 10_000 });
  await page.screenshot({ path: join(shots, 'crew-setup-gaps.png') });

  await main()
    .getByTestId('gap-database-schema-designer')
    .getByRole('button', { name: /Find or generate/ })
    .click();
  const dialog = page.getByText('Find or generate database-schema-designer');
  await expect(dialog).toBeVisible();
  await expect(page.getByText('Generate with the crew builder')).toBeVisible();
  // skills.sh answers or the dialog says it can't be reached; never both empty and silent.
  await expect(page.getByText(/installs|Can't reach skills\.sh|No skills\.sh results/).first()).toBeVisible({
    timeout: 15_000,
  });
  await page.screenshot({ path: join(shots, 'crew-setup-find.png') });
  await page.keyboard.press('Escape');
});

test('06 Crew setup turns an MCP server on and off for one role', async () => {
  await go('#/settings/crew');
  const tools = main().getByTestId('role-tools');
  await expect(tools).toBeVisible({ timeout: 20_000 });
  const pencil = tools.getByRole('switch', { name: /Pencil for/ });
  await expect(pencil).toHaveAttribute('aria-checked', 'false');
  await pencil.click();
  await expect(pencil).toHaveAttribute('aria-checked', 'true');
  await pencil.click();
  await expect(pencil).toHaveAttribute('aria-checked', 'false');
});

test('07 Meet Rivet', async () => {
  await go('#/about/rivet');
  await expect(page.getByText('Meet Rivet, the crew behind every agent')).toBeVisible();
  await page.screenshot({ path: join(shots, 'meet-rivet.png'), fullPage: true });
});

test('08 Marketplace lists every source and shows where an item came from', async () => {
  await go('#/marketplace');
  await expect(main().getByTestId('market-cards')).toBeVisible({ timeout: 20_000 });
  await expect(main().getByTestId('market-cards')).toContainText('flutter-developer');
  await expect(main().getByTestId('market-cards')).toContainText('supabase/agent-skills');
  await page.screenshot({ path: join(shots, 'marketplace.png'), fullPage: true });
  await main()
    .getByRole('button', { name: /Drafts 2/ })
    .click();
  await expect(main().getByTestId('market-cards')).toContainText('pricing-subscription');
  await main()
    .getByRole('button', { name: /Discover/ })
    .click();
  await main().getByLabel('Search agents and skills').fill('supabase');
  await expect(main().getByTestId('skills-sh')).toBeVisible();
  await expect(
    main()
      .getByTestId('skills-sh')
      .getByText(/installs|not reachable|No skills\.sh results/)
      .first(),
  ).toBeVisible({
    timeout: 15_000,
  });
  await page.screenshot({ path: join(shots, 'marketplace-search.png'), fullPage: true });
});

test('09 Create agent: describe, then review a draft', async () => {
  await go('#/marketplace/new-agent');
  await expect(main().getByText('Describe the agent')).toBeVisible({ timeout: 20_000 });
  await main().getByLabel('Description').fill('Flutter developer using Riverpod 3 and form validation');
  await page.screenshot({ path: join(shots, 'create-agent-describe.png'), fullPage: true });
  await go('#/marketplace/new-agent?name=flutter-developer-riverpod');
  await expect(main().getByTestId('draft-editor')).toContainText('flutter-developer-riverpod.md', { timeout: 20_000 });
  await expect(main().getByText('Skills · 2 attached')).toBeVisible();
  await page.screenshot({ path: join(shots, 'create-agent-review.png'), fullPage: true });
});

test('10 Create skill: files, editor, would it load, evals', async () => {
  await go('#/marketplace/new-skill?name=pricing-subscription');
  await expect(main().getByTestId('draft-editor')).toBeVisible({ timeout: 20_000 });
  await expect(main().getByText('2 of 3 pass')).toBeVisible();
  await expect(main().getByTestId('would-load')).toContainText('loads');
  // Publishing needs every eval passing.
  await expect(main().getByRole('button', { name: /Publish v0\.1\.0/ })).toBeDisabled();
  await page.screenshot({ path: join(shots, 'create-skill.png'), fullPage: true });
});

/** A collection as main/radar-sources/collect writes it: statuses, scored clusters, breakouts, trends. */
function radarAnalysis() {
  const src = (id: string, label: string, state: string, items = 0, errors: string[] = []) => ({
    id,
    label,
    state,
    items,
    errors,
    lastFetch: state === 'ok' || state === 'partial' ? '2026-12-10T07:01:00Z' : null,
  });
  const link = (source: string, title: string, url: string, score = 0, comments = 0) => ({
    source,
    kind: 'post',
    title,
    url,
    score,
    comments,
    at: '2026-12-09T10:00:00Z',
  });
  return {
    date: '2026-12-10',
    generatedAt: '2026-12-10T07:01:30Z',
    total: 4812,
    counts: { hackernews: 240, producthunt: 50, stores: 300, trends: 60, github: 70 },
    daily: Array.from({ length: 14 }, (_, i) => ({
      day: `2026-11-${String(27 + i > 30 ? 27 + i - 30 : 27 + i).padStart(2, '0')}`,
      bySource: { hackernews: 200 + i * 3, producthunt: 50, stores: 300, github: 60 + i },
    })),
    clusters: [
      {
        id: 'c1',
        label: 'receipt · split · bill',
        terms: ['receipt', 'split', 'bill'],
        size: 14,
        upvotes: 980,
        comments: 310,
        sources: { hackernews: 9, appreviews: 5 },
        items: [
          link(
            'hackernews',
            'Ask HN: I wish there was an app to split receipts by item',
            'https://news.ycombinator.com/item?id=1',
            412,
            96,
          ),
          link(
            'hackernews',
            'Splitting a restaurant receipt in an app is frustrating',
            'https://news.ycombinator.com/item?id=2',
            120,
            40,
          ),
        ],
        momentum: [
          { ...link('producthunt', 'Splitly', 'https://www.producthunt.com/products/splitly'), kind: 'launch' },
        ],
        competitors: [
          {
            name: 'Tab - The simple bill splitter',
            url: 'https://apps.apple.com/us/app/id595068606',
            rating: 4.2,
            ratings: 1161,
            price: 0,
          },
          {
            name: 'Splitwise',
            url: 'https://apps.apple.com/us/app/id458023433',
            rating: 4.8,
            ratings: 140000,
            price: 0,
          },
        ],
        searchTerm: 'receipt split',
        score: 8.1,
        sub: { demand: 8.6, pain: 7.1, competition: 6.5, momentum: 2, recency: 9.4, monetization: 4 },
      },
      {
        id: 'c2',
        label: 'medication · dog · vet',
        terms: ['medication', 'dog', 'vet'],
        size: 6,
        upvotes: 190,
        comments: 31,
        sources: { hackernews: 6 },
        items: [
          link(
            'hackernews',
            'Is there an app that shares dog medication with the vet?',
            'https://news.ycombinator.com/item?id=3',
            188,
            31,
          ),
        ],
        momentum: [],
        competitors: [],
        searchTerm: 'medication dog',
        score: 6.4,
        sub: { demand: 6.1, pain: 8, competition: null, momentum: 0, recency: 7.7, monetization: 2.5 },
      },
    ],
    breakout: [
      {
        name: 'Tally Trip',
        appId: '1',
        url: 'https://apps.apple.com/us/app/id1',
        chart: 'us/top-free',
        rank: 14,
        prevRank: 61,
        delta: 47,
        since: '2026-12-03',
        genre: 'Travel',
      },
      {
        name: 'Quiet Hours',
        appId: '2',
        url: 'https://apps.apple.com/us/app/id2',
        chart: 'gb/top-paid',
        rank: 9,
        prevRank: null,
        delta: 92,
        since: '2026-12-03',
        genre: '',
      },
    ],
    trends: [
      {
        title: 'tax refund',
        url: 'https://trends.google.com/trends/explore?q=tax+refund&geo=US',
        traffic: 200000,
        geo: 'US',
      },
      {
        title: 'flight delay',
        url: 'https://trends.google.com/trends/explore?q=flight+delay&geo=GB',
        traffic: 50000,
        geo: 'GB',
      },
    ],
    sources: [
      src('reddit', 'Reddit', 'needs-key', 0, ['needs REDDIT_CLIENT_ID and REDDIT_CLIENT_SECRET']),
      src('hackernews', 'Hacker News', 'ok', 240),
      src('producthunt', 'Product Hunt', 'ok', 50),
      src('stores', 'App Store charts', 'partial', 300, ['in/top-paid: HTTP 503']),
      src('competitors', 'App Store search (competitors)', 'ok', 64),
      src('appreviews', 'App Store reviews and category charts', 'off'),
      src('trends', 'Google Trends', 'ok', 60),
      src('github', 'GitHub', 'ok', 70),
      src('youtube', 'YouTube', 'off'),
      src('googleplay', 'Google Play charts', 'unavailable'),
      src('indiehackers', 'Indie Hackers', 'unavailable'),
      src('x', 'X', 'unavailable'),
    ],
    chartDays: 3,
  };
}

test('11 Ideas radar shows what the Scout wrote', async () => {
  await go('#/radar');
  await expect(main().getByTestId('radar-kpis')).toContainText('4,812', { timeout: 20_000 });
  await expect(main().getByTestId('radar-ideas')).toContainText('Receipt splitter for group trips');
  await page.screenshot({ path: join(shots, 'ideas-radar.png'), fullPage: true });
});

test('11 Ideas radar: sources, analytics and scored evidence from the collection, dark and light', async () => {
  await go('#/radar');
  const m = main();
  // Source registry: status per source, keys, unavailable ones with their reason.
  await expect(m.getByTestId('radar-source-hackernews')).toContainText('240 items', { timeout: 20_000 });
  await expect(m.getByTestId('radar-source-reddit')).toContainText('needs a key');
  await expect(m.getByTestId('radar-source-googleplay')).toContainText('not available');
  await expect(m.getByTestId('radar-source-stores')).toContainText('in/top-paid: HTTP 503');
  // Analytics: run status, clusters with score breakdown, breakouts with rank change, trends.
  await expect(m.getByTestId('radar-run-status')).toContainText('Done');
  await expect(m.getByTestId('radar-clusters')).toContainText('receipt · split · bill');
  await m.getByTestId('radar-cluster').first().getByRole('button').click();
  await expect(m.getByTestId('radar-clusters').getByTestId('radar-subscores')).toBeVisible();
  await expect(m.getByTestId('radar-breakouts')).toContainText('▲47');
  await expect(m.getByTestId('radar-breakouts')).toContainText('was #61');
  await expect(m.getByTestId('radar-trends')).toContainText('tax refund');
  // The idea that names c1 takes its computed score, sub-scores, evidence and competitors.
  const idea = m.getByTestId('radar-idea').filter({ hasText: 'Receipt splitter for group trips' });
  await expect(idea.getByTestId('radar-idea-evidence')).toContainText('Opportunity score from cluster c1');
  await expect(idea.getByTestId('radar-competitors').getByRole('link', { name: /Splitwise/ })).toHaveAttribute(
    'href',
    'https://apps.apple.com/us/app/id458023433',
  );
  await expect(idea.getByRole('link', { name: /I wish there was an app to split receipts/ })).toHaveAttribute(
    'href',
    'https://news.ycombinator.com/item?id=1',
  );
  for (const t of ['light', 'dark'] as const) {
    await page.evaluate((v) => document.documentElement.setAttribute('data-theme', v), t);
    await page.waitForTimeout(300);
    await page.screenshot({ path: join(shots, `ideas-radar-analytics-${t}.png`), fullPage: true });
  }
  await page.evaluate(() => document.documentElement.setAttribute('data-theme', 'light'));
});

test('26 Memory and cache', async () => {
  await go(`#/apps/${appId}/memory`);
  await expect(main()).toContainText(/memory/i, { timeout: 20_000 });
  await page.waitForTimeout(800);
  await page.screenshot({ path: join(shots, 'memory-cache.png'), fullPage: true });
});
