import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type ElectronApplication, _electron as electron, expect, type Page, test } from '@playwright/test';
import { Store } from '../../../packages/store/src/index';

/**
 * Marketplace › Learned: a skill a session wrote into an app's .claude/skills is found by "Scan apps" and copied to
 * the shared folder as a draft (the app's own file untouched); a learned draft tagged for mobile-dev is approved and
 * added to the existing apps that match. Temp SHIPWRIGHT_HOME and HOME; no account is linked, so nothing runs.
 */
let app: ElectronApplication;
let page: Page;
const shots = join(import.meta.dirname, '__screenshots__', 'actual');
const home = mkdtempSync(join(tmpdir(), 'sw-e2e-learned-'));
const fakeHome = mkdtempSync(join(tmpdir(), 'sw-e2e-home-'));
const appsDir = mkdtempSync(join(tmpdir(), 'sw-apps-'));
const leaf = join(appsDir, 'leafcheck');
const pet = join(appsDir, 'petpal');

const put = (root: string, rel: string, text: string) => {
  mkdirSync(join(root, rel, '..'), { recursive: true });
  writeFileSync(join(root, rel), text);
};

test.beforeAll(async () => {
  const shared = join(home, 'shared');
  // Learned earlier in LeafCheck by the mobile developer; waiting for review.
  put(
    shared,
    'skills/riverpod-form-state/SKILL.md',
    '---\nname: riverpod-form-state\ndescription: Form state with Riverpod notifiers: one notifier per form, validation in the notifier, submit as AsyncValue.\n---\n\n# Riverpod form state\n\n- One NotifierProvider per form.\n- Validate in the notifier, never in build.\n',
  );
  put(
    shared,
    'skills/riverpod-form-state/.source.json',
    JSON.stringify({
      origin: 'learned',
      status: 'draft',
      app: 'app_gone',
      appName: 'LeafCheck',
      sessionId: null,
      role: 'mobile-dev',
      roles: ['mobile-dev'],
      stack: ['flutter', 'riverpod'],
      createdAt: '2026-12-08T09:30:00.000Z',
      hash: 'feedfacefeedface',
      scripts: [],
    }),
  );
  // Installed from skills.sh: approved by default.
  put(
    shared,
    'skills/supabase/SKILL.md',
    '---\nname: supabase\ndescription: Supabase auth, storage, RLS and edge functions.\n---\n# Supabase\n',
  );
  put(
    shared,
    'skills/supabase/.source.json',
    JSON.stringify({
      from: 'skills.sh',
      repo: 'supabase/agent-skills',
      skillId: 'supabase',
      installedAt: '2026-12-01T08:00:00Z',
    }),
  );

  // A session in PetPal wrote its own skill (not Shipwright-managed): Scan apps must learn it.
  for (const d of [leaf, pet]) {
    mkdirSync(join(d, 'docs'), { recursive: true });
    execFileSync('git', ['init', '-q', '-b', 'main', d]);
  }
  put(
    pet,
    '.claude/skills/pet-dose-schedule/SKILL.md',
    '---\nname: pet-dose-schedule\ndescription: Builds medication dose schedules for pets with reminders and a vet-shareable log.\n---\n\n# Dose schedules\n\nKeep doses in UTC; show local time.\n',
  );
  put(pet, '.claude/skills/pet-dose-schedule/scripts/seed.sh', 'echo seed\n');

  const store = new Store(join(home, 'shipwright.db'));
  store.setSetting('firstRun.done', true);
  store.setSetting('accounts.unlinked.acc_claude_default', true);
  store.setSetting('accounts.unlinked.acc_codex_default', true);
  store.setSetting('apps.parentDir', appsDir);
  store.setSetting('library.path', join(home, 'lib-empty'));
  store.setSetting('library.extraSkillRoots', [join(shared, 'skills')]);
  for (const [name, path] of [
    ['LeafCheck', leaf],
    ['PetPal', pet],
  ] as const) {
    const a = store.registerApp({ name, path, color: '#178A4C' });
    store.setSetting(`app.${a.id}.discovery`, false);
    store.setSetting(`app.${a.id}.hold`, true);
  }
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

const main = () => page.locator('main');
const theme = async (t: 'dark' | 'light') => {
  await page.evaluate((v) => document.documentElement.setAttribute('data-theme', v), t);
  await page.waitForTimeout(300);
};

test('Learned: scan an app, approve a learned skill and add it to the apps that match', async () => {
  await page.evaluate(() => {
    window.location.hash = '#/marketplace?tab=learned&item=skill:riverpod-form-state';
  });
  const learned = main().getByTestId('learned');
  await expect(learned).toBeVisible({ timeout: 20_000 });
  const card = main().getByTestId('learned-riverpod-form-state');
  await expect(card).toContainText('Learned in LeafCheck · mobile-dev');
  await expect(card).toContainText('Draft');
  await expect(card).toContainText('riverpod');
  await expect(main().getByTestId('learned-supabase')).toContainText('Approved');

  // Scan apps learns the skill PetPal's session wrote; the app's own file stays where it is.
  await learned.getByRole('button', { name: /Scan apps/ }).click();
  const petCard = main().getByTestId('learned-pet-dose-schedule');
  await expect(petCard).toContainText('Learned in PetPal', { timeout: 15_000 });
  await expect(petCard).toContainText('never run');
  expect(existsSync(join(home, 'shared/skills/pet-dose-schedule/.source.json'))).toBe(true);
  expect(existsSync(join(pet, '.claude/skills/pet-dose-schedule/.source.json'))).toBe(false);
  // No session is known for it at a scan: tag the role that should reuse it.
  await expect(petCard).toContainText('No role yet');
  await petCard.getByLabel('Tag pet-dose-schedule with a role').selectOption('mobile-dev');
  await expect(petCard).toContainText('Also for', { timeout: 10_000 });

  await theme('dark');
  await page.screenshot({ path: join(shots, 'learned-dark.png'), fullPage: true });
  await theme('light');
  await page.screenshot({ path: join(shots, 'learned-light.png'), fullPage: true });
  await theme('dark');

  // Approve: both apps run mobile-dev on Flutter + Riverpod, so it offers to add it to both.
  await card.getByRole('button', { name: 'Approve' }).click();
  await expect(page.getByText('Add riverpod-form-state to 2 existing apps?')).toBeVisible({ timeout: 10_000 });
  await page.screenshot({ path: join(shots, 'learned-approve.png') });
  await page.getByRole('button', { name: 'Add to 2 apps' }).click();
  await expect(card).toContainText('Approved', { timeout: 10_000 });
  await expect(async () => {
    expect(existsSync(join(leaf, '.claude/skills/riverpod-form-state/SKILL.md'))).toBe(true);
    expect(readFileSync(join(leaf, '.claude/skills/.shipwright-managed'), 'utf8')).toContain('riverpod-form-state');
    expect(readFileSync(join(leaf, '.shipwright/crew.md'), 'utf8')).toContain('riverpod-form-state');
  }).toPass({ timeout: 10_000 });
  await expect(card).toContainText('Used by 2 apps');

  // Retire takes it back out of the crews.
  await card.getByRole('button', { name: 'Retire' }).click();
  await expect(card).toContainText('Retired', { timeout: 10_000 });
  await expect(async () => {
    expect(existsSync(join(leaf, '.claude/skills/riverpod-form-state'))).toBe(false);
  }).toPass({ timeout: 10_000 });
});

test('New app shows what it reuses from earlier apps', async () => {
  // Approve the learned skill again so a new Flutter + Riverpod app would get it.
  await page.evaluate(() => {
    window.location.hash = '#/marketplace?tab=learned';
  });
  const card = main().getByTestId('learned-riverpod-form-state');
  await card.getByRole('button', { name: 'Back to drafts' }).click();
  await card.getByRole('button', { name: 'Approve' }).click();
  await page.getByRole('button', { name: 'Not now' }).click();
  await page.evaluate(() => {
    window.location.hash = '#/apps/new';
  });
  const reused = main().getByTestId('reused-from-apps');
  await expect(reused).toContainText('Reused from earlier apps: riverpod-form-state (from LeafCheck)', {
    timeout: 20_000,
  });
  // The scanned draft fits too, as a suggestion until it is approved.
  await expect(reused).toContainText('pet-dose-schedule');
  await reused.scrollIntoViewIfNeeded();
  await page.screenshot({ path: join(shots, 'learned-newapp.png') });
});
