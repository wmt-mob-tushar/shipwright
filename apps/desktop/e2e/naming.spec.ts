import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { type ElectronApplication, _electron as electron, expect, type Page, test } from '@playwright/test';
import { Store } from '../../../packages/store/src/index';

/**
 * Marketing › Name and brand. A seeded app (temp SHIPWRIGHT_HOME, temp HOME, own --user-data-dir) has the research
 * verdict, the brand namer's docs/10-marketing/names.json and fresh check results (names-checks.json), so nothing
 * here talks to a store, a registry or an agent. Screenshots in dark and light.
 */
let app: ElectronApplication;
let page: Page;
const shots = join(import.meta.dirname, '__screenshots__', 'actual');
const home = mkdtempSync(join(tmpdir(), 'sw-e2e-'));
const userHome = mkdtempSync(join(tmpdir(), 'sw-home-'));
const appsDir = mkdtempSync(join(tmpdir(), 'sw-apps-'));
const dir = join(appsDir, 'leafcheck');
let appId = '';

const write = (rel: string, text: string) => {
  mkdirSync(dirname(join(dir, rel)), { recursive: true });
  writeFileSync(join(dir, rel), text);
};

const NAMES: [string, string, string, number, number][] = [
  // name, style, tagline, namer score, keyword-ish
  ['Sprout', 'evocative', 'Water plants on time', 9, 1],
  ['Leafwise', 'compound', 'Plant care that remembers', 8, 1],
  ['Plantly', 'descriptive', 'Plant care and watering', 8, 1],
  ['Verdana Care', 'compound', 'Every leaf, looked after', 6, 0],
  ['Rootine', 'invented', 'Your plant routine', 8, 1],
  ['Bloomly', 'invented', 'Grow with reminders', 7, 0],
  ['Fernly', 'invented', 'Calm plant care', 7, 0],
  ['Greenkeep', 'compound', 'Keep every plant green', 7, 1],
  ['Thirsty Leaf', 'metaphor', 'Know when it needs water', 6, 1],
  ['Photosyn', 'invented', 'Light, water, done', 5, 0],
  ['Moss', 'evocative', 'Quiet plant care', 7, 0],
  ['PlantPal Watering Reminder Pro Max', 'descriptive', 'Watering', 5, 1],
];
const STATUS: Record<string, [string, string, string, string, string]> = {
  // app store, play, .com, .app, .io
  Sprout: ['similar', 'clear', 'taken', 'available', 'not-checked'],
  Leafwise: ['clear', 'clear', 'available', 'available', 'not-checked'],
  Plantly: ['taken', 'taken', 'taken', 'taken', 'not-checked'],
  Rootine: ['clear', 'similar', 'taken', 'available', 'not-checked'],
  Moss: ['taken', 'similar', 'taken', 'taken', 'not-checked'],
};

function seed(store: Store) {
  write(
    'docs/00-intake.md',
    '---\nstatus: approved\nowner: you\nplatforms: [android, ios]\ndiscovery: yes\n---\n# LeafCheck · intake\n\n**Idea.** Remind busy people to water their plants.\n',
  );
  write(
    'docs/02-research/verdict.json',
    JSON.stringify({
      score: 7.4,
      verdict: 'go',
      competitors: [{ app: 'Planta' }, { app: 'Greg' }, { app: 'Blossom' }],
    }),
  );
  write(
    'docs/10-marketing/names.json',
    JSON.stringify({
      generatedAt: new Date().toISOString(),
      keywords: ['plant care', 'watering', 'plant reminder', 'garden'],
      candidates: NAMES.map(([name, style, tagline, s]) => ({
        name,
        style,
        tagline,
        rationale: `${name} fits busy plant owners who forget to water; the research shows reminders are the main pain.`,
        positioning: `For busy plant owners: watering reminders that adapt, unlike Planta's manual schedules.`,
        scores: { memorability: s, pronounceability: Math.min(10, s + 1), relevance: s, distinctiveness: s - 1 },
      })),
      palettes: [
        { name: 'Fern', mood: 'calm, natural', colors: ['#1F6F4A', '#3FA36B', '#A8D5BA', '#F4EFE6', '#2B2B2B'] },
        { name: 'Terracotta', mood: 'warm, homey', colors: ['#C8553D', '#F28F3B', '#FFD5C2', '#588B8B', '#2D3047'] },
        { name: 'Morning dew', mood: 'fresh, light', colors: ['#5BC0EB', '#9BC53D', '#FDE74C', '#FFFFFF', '#211A1E'] },
      ],
      iconBrief:
        'A single rounded leaf with a water drop cut into its centre, on a deep green field. No text, no pot, no gradients that blur at 29 px.',
    }),
  );
  write('docs/10-marketing/names.md', '---\nstatus: draft\nowner: brand-namer\nphase: P3\n---\n# Names\n');
  const at = new Date().toISOString();
  const results = Object.fromEntries(
    NAMES.map(([name, , tagline]) => {
      const [as, play, com, appTld, io] = STATUS[name] ?? ['clear', 'clear', 'available', 'available', 'not-checked'];
      const key = name.toLowerCase().replace(/[^a-z0-9]/g, '');
      const store = (status: string, link: string) => ({
        status,
        hits: status === 'clear' ? [] : [{ title: `${name}: Plant Care`, by: 'Someone', url: null }],
        note: null,
        link,
        at,
      });
      const kw = ['plant care', 'watering'].filter((k) =>
        `${name} ${tagline}`.toLowerCase().includes(k.split(' ')[0]!),
      );
      return [
        key,
        {
          name,
          appStore: store(as, `https://apps.apple.com/us/search?term=${name}`),
          play: store(play, `https://play.google.com/store/search?q=${name}`),
          domains: [
            ['com', com],
            ['app', appTld],
            ['io', io],
          ].map(([tld, status]) => ({
            tld,
            domain: `${key}.${tld}`,
            status,
            note: status === 'not-checked' ? 'no RDAP service for .io' : null,
            link: `https://lookup.icann.org/en/lookup?name=${key}.${tld}`,
            at,
          })),
          trademark: { status: 'manual', links: [{ label: 'USPTO', url: 'https://tmsearch.uspto.gov/' }] },
          keywords: { matched: kw, inName: kw.filter((k) => key.includes(k.split(' ')[0]!)), score: kw.length * 3 },
          length: {
            chars: name.length,
            appStoreOk: name.length <= 30,
            playOk: name.length <= 30,
            charsOk: true,
            titleFits: false,
            score: name.length <= 30 ? (name.length <= 12 ? 10 : 8) : 0,
            notes: [],
          },
          social: [{ label: `@${key} · Instagram`, url: `https://www.instagram.com/${key}/` }],
          competitor: name === 'Bloomly' ? 'Blossom' : null,
        },
      ];
    }),
  );
  write('docs/10-marketing/names-checks.json', JSON.stringify({ checkedAt: at, results }));
  return store.registerApp({ name: 'LeafCheck', path: dir, color: '#2F9E6B' }).id;
}

test.beforeAll(async () => {
  const store = new Store(join(home, 'shipwright.db'));
  store.setSetting('firstRun.done', true);
  store.setSetting('startup.check', false);
  store.setSetting('accounts.unlinked.acc_claude_default', true);
  store.setSetting('accounts.unlinked.acc_codex_default', true);
  store.setSetting('apps.parentDir', appsDir);
  appId = seed(store);
  store.close();
  app = await electron.launch({
    args: [join(import.meta.dirname, '..', 'out', 'main', 'index.js'), `--user-data-dir=${join(home, 'chromium')}`],
    env: {
      ...process.env,
      HOME: userHome,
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
const theme = async (t: 'dark' | 'light') => {
  await page.evaluate((v) => document.documentElement.setAttribute('data-theme', v), t);
  await page.waitForTimeout(300);
};

test('ranks the names with their checks, filters, shortlists and picks one', async () => {
  await theme('dark');
  await go(`#/apps/${appId}/marketing`);
  const section = page.getByTestId('name-brand');
  await expect(section).toBeVisible({ timeout: 20_000 });
  const cards = section.getByTestId('name-card');
  await expect(cards).toHaveCount(12);
  // Leafwise: clear on both stores and .com free ranks first; Plantly (taken on both stores) is capped at 49.
  await expect(cards.first()).toHaveAttribute('data-name', 'Leafwise');
  const plantly = section.locator('[data-name="Plantly"]');
  await expect(plantly.getByTestId('name-score')).toHaveText(/^(4[0-9]|[0-3]?[0-9])$/);
  await expect(plantly).toContainText('Score capped');
  await expect(section.locator('[data-name="Bloomly"]')).toContainText('Close to the competitor Blossom');
  await expect(section.locator('[data-name="PlantPal Watering Reminder Pro Max"]')).toContainText('30-character');
  await expect(cards.first().getByTestId('name-badges')).toContainText('App Storeclear');
  await expect(section.getByTestId('brand-extras')).toContainText('Icon concept');

  await section.evaluate((el) => {
    el.scrollIntoView({ block: 'start' });
    document.querySelector('main')?.scrollBy(0, -130);
  });
  await page.waitForTimeout(400);
  await page.screenshot({ path: join(shots, 'naming-dark.png') });

  await section.getByRole('button', { name: 'How the score works' }).click();
  await expect(section.getByTestId('name-formula')).toContainText('memorability 15');
  await section.getByRole('button', { name: 'How the score works' }).click();

  await section.getByRole('tab', { name: 'Clear on both stores' }).click();
  const clearCount = await cards.count();
  expect(clearCount).toBeGreaterThan(0);
  expect(clearCount).toBeLessThan(12);
  await section.getByRole('tab', { name: 'All' }).click();

  await section.locator('[data-name="Rootine"]').getByRole('button', { name: 'Shortlist' }).click();
  await section.getByRole('tab', { name: /Shortlist/ }).click();
  await expect(cards).toHaveCount(1);
  await expect(cards.first()).toHaveAttribute('data-name', 'Rootine');
  await section.getByRole('tab', { name: 'All' }).click();

  await section.locator('[data-name="Leafwise"]').getByRole('button', { name: 'Pick this name' }).click();
  const modal = page.getByText('Name the app Leafwise?');
  await expect(modal).toBeVisible();
  await page.locator('.bg-scrim footer').getByRole('button', { name: 'Pick this name' }).click();
  await expect(section.getByText('Picked: Leafwise')).toBeVisible({ timeout: 10_000 });
  const intake = readFileSync(join(dir, 'docs/00-intake.md'), 'utf8');
  expect(intake).toMatch(/^name: Leafwise$/m);
  expect(intake).toContain('# Leafwise · intake');

  await theme('light');
  await section.evaluate((el) => {
    el.scrollIntoView({ block: 'start' });
    document.querySelector('main')?.scrollBy(0, -130);
  });
  await page.waitForTimeout(400);
  await page.screenshot({ path: join(shots, 'naming-light.png') });
  await theme('dark');
});
