import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type ElectronApplication, _electron as electron, expect, type Page, test } from '@playwright/test';
import { Store } from '../../../packages/store/src/index';
import { ChatStore } from '../src/main/chat';

/**
 * Ask Rivet (frames 13 ZW5ke / yVfrf "Chat to start" and 17 KGhOL "Change all apps") and the Ctrl/Cmd+J panel.
 * Rivet's replies are seeded into chat_messages in a temp SHIPWRIGHT_HOME (temp HOME, own Chromium profile); no
 * account is linked, so no CLI ever runs: a message sent from the panel gets Rivet's "can't answer right now".
 */
let app: ElectronApplication;
let page: Page;
const shots = join(import.meta.dirname, '__screenshots__', 'actual');
const design = join(import.meta.dirname, '__screenshots__', 'design');
const home = mkdtempSync(join(tmpdir(), 'sw-rivet-'));
const userHome = mkdtempSync(join(tmpdir(), 'sw-rivet-home-'));
const appsDir = mkdtempSync(join(tmpdir(), 'sw-rivet-apps-'));
const ids: Record<string, string> = {};
const chat = { split: '', paywall: '', stop: '' };
const rivetSes = { parent: 'ses_rivet_parent', child: 'ses_rivet_child' };
type SessionRow = Parameters<Store['insertSession']>[0];
const sessionRow = (over: Partial<SessionRow> & Pick<SessionRow, 'id'>): SessionRow => ({
  appId: null,
  role: 'rivet',
  task: 'Ask Rivet · Which app is slowest?',
  cli: 'claude',
  accountId: 'acc_claude_default',
  model: 'opus',
  effort: 'medium',
  cwd: home,
  pid: null,
  state: 'ended',
  parentId: null,
  lineage: 'new',
  cliSessionId: null,
  turns: 1,
  freshTokens: 0,
  cacheReadTokens: 0,
  outputTokens: 0,
  costUsd: 0,
  startedAt: new Date(Date.now() - 120_000).toISOString(),
  lastEventAt: new Date().toISOString(),
  transcriptPath: null,
  summary: null,
  command: 'claude',
  ...over,
});

function seedApp(store: Store, name: string, color: string) {
  const dir = join(appsDir, name.toLowerCase());
  mkdirSync(join(dir, 'docs'), { recursive: true });
  writeFileSync(join(dir, 'docs', '00-intake.md'), `# ${name}\n`);
  execFileSync('git', ['init', '-q', '-b', 'main', dir]);
  const a = store.registerApp({ name, path: dir, color });
  store.setSetting(`app.${a.id}.discovery`, false);
  ids[name] = a.id;
}

test.beforeAll(async () => {
  const store = new Store(join(home, 'shipwright.db'));
  store.setSetting('firstRun.done', true);
  store.setSetting('startup.check', false);
  store.setSetting('accounts.unlinked.acc_claude_default', true);
  store.setSetting('accounts.unlinked.acc_codex_default', true);
  store.setSetting('apps.parentDir', appsDir);
  for (const [n, c] of [
    ['PantryPal', '#D8432F'],
    ['FitStreak', '#3B6FE0'],
    ['QuickInvoice', '#C98200'],
    ['PetPal', '#1A1A1A'],
    ['BudgetBee', '#178A4C'],
    ['StreakJar', '#6B8CF0'],
  ] as const)
    seedApp(store, n, c);
  const chats = new ChatStore(store, join(home, 'chats'));

  // Older chats (Recent): one per scope kind.
  for (const [title, scope] of [
    ['Why is research slow?', `app:${ids.QuickInvoice}`],
    ['Streak freeze idea', `app:${ids.FitStreak}`],
    ['Add recipes to PantryPal', `app:${ids.PantryPal}`],
  ] as const) {
    const c = chats.create({ title, scope });
    chats.add(c.id, 'user', title);
  }

  // 17 · Change all apps.
  const pay = chats.create({ title: 'Paywall and analytics', scope: 'all' });
  chat.paywall = pay.id;
  chats.add(
    pay.id,
    'user',
    'Across all apps: show the yearly plan first on the paywall, add a Restore purchases link, and use Firebase plus Microsoft Clarity for analytics everywhere.',
  );
  const rows = [
    ['PantryPal', 'Paywall module + analytics events, re-run G5', ['mobile-dev'], 1.8],
    ['FitStreak', 'Paywall screen in Pencil, re-check at G4', ['screens'], 0.9],
    ['PetPal', 'Ships in v0.3.3 · needs your G6', ['mobile-dev'], 1.2],
    ['QuickInvoice', 'Note in the PRD only, no code yet', ['pm'], 0.1],
    ['BudgetBee', 'Live app: update + new store screenshots', ['mobile-dev'], 1.4],
    ['StreakJar', 'Live app: Android update', ['mobile-dev'], 0.6],
  ] as const;
  const teams: Record<string, string> = { 'mobile-dev': 'mobile', screens: 'design', pm: 'product' };
  const csRows = rows.map(([name, what, roles, usd]) => ({
    appId: ids[name]!,
    app: name,
    color: store.apps().find((a) => a.id === ids[name])!.color,
    what,
    roles: [...roles],
    teams: roles.map((r) => teams[r]!),
    usd,
    phase: null,
    note: 'Yearly first; add Restore · Terms · Privacy; Firebase + Clarity.',
  }));
  const p = chats.propose(pay.id, 'change_set', {
    label: 'Apply to all 6',
    summary: 'Paywall and analytics',
    input: {
      title: 'Paywall and analytics',
      rows: csRows,
      defaults: [
        { key: 'analytics', label: 'Analytics', value: 'Firebase + Clarity' },
        { key: 'paywallOrder', label: 'Paywall order', value: 'Yearly first' },
        { key: 'paywallLinks', label: 'Paywall links', value: 'Restore · Terms · Privacy' },
      ],
      alsoNewApps: true,
    },
  });
  chats.add(
    pay.id,
    'rivet',
    "That touches 6 apps in different phases. Here's the change set. Nothing runs until you apply it.",
    [
      {
        type: 'changeset',
        proposalId: p.id,
        rows: csRows.map(({ note: _n, ...r }) => r),
        callout:
          "The Restore link fixes App Store rule 3.1.2 on PantryPal and BudgetBee. Clarity is added to each app's privacy labels and Data safety form.",
        usd: 6,
      },
      { type: 'looked', items: ['Apps, Needs you, budget, accounts', 'PantryPal pipeline'] },
    ],
  );
  chats.add(pay.id, 'user', 'Apply to all 6.');
  chats.add(pay.id, 'rivet', '', [
    {
      type: 'status',
      items: [
        { text: 'Settings › Defaults: analytics set to Firebase + Clarity for new apps', state: 'done' },
        { text: 'PantryPal: paywall task started · Flutter dev on Sonnet 5.5', state: 'done' },
        { text: 'FitStreak: Designer updating the paywall screen', state: 'running' },
        { text: 'PetPal: waiting for you at G6 to send v0.3.3', state: 'waiting' },
        { text: "BudgetBee and StreakJar: queued after today's release window", state: 'queued' },
      ],
    },
  ]);

  // 13 · Chat to start (newest, so it is first in Recent).
  const split = chats.create({ title: 'SplitNest — new app', scope: 'new', mode: 'autopilot' });
  chat.split = split.id;
  const src = join(home, 'src');
  mkdirSync(src, { recursive: true });
  writeFileSync(join(src, 'SplitNest-pitch.pdf'), '%PDF-1.4 pitch');
  writeFileSync(join(src, 'competitors.xlsx'), 'xlsx');
  writeFileSync(join(src, 'brand.png'), 'png');
  const files = chats.attach(
    split.id,
    ['SplitNest-pitch.pdf', 'competitors.xlsx', 'brand.png'].map((f) => join(src, f)),
  );
  chats.add(
    split.id,
    'user',
    "I want an app for flatmates to split rent, bills and groceries. Here's our pitch deck, a competitor sheet and our brand colours.",
    files,
  );
  chats.add(
    split.id,
    'rivet',
    "Read all 3 files. Here's what I understood: a shared-house money app for 2–6 flatmates, with rent splits, recurring bills, a shared grocery list and monthly settle-up. Your deck already covers research, so I'd skip Discovery and keep Research light.",
    [
      {
        type: 'choices',
        rows: [
          { key: 'stack', label: 'Stack', options: ['Flutter', 'React Native', 'Native'], selected: 'Flutter' },
          {
            key: 'backend',
            label: 'Backend',
            options: ['Supabase', 'Node + MongoDB', 'Firebase'],
            selected: 'Supabase',
          },
          {
            key: 'platforms',
            label: 'Platforms',
            options: ['Android + iOS', 'Android', 'iOS'],
            selected: 'Android + iOS',
          },
        ],
      },
    ],
  );
  chats.add(split.id, 'user', 'Those are right. Go on autopilot, but ask me before anything goes to testers.');
  const plan = chats.propose(split.id, 'plan', {
    label: 'Start building',
    summary: 'Create SplitNest and start building',
    input: {
      appId: null,
      create: null,
      mode: 'autopilot',
      startPhase: 'P2',
      modules: ['Auth', 'Households', 'Rent', 'Bills', 'Groceries', 'Settle-up', 'Reminders', 'Paywall'],
    },
  });
  chats.add(
    split.id,
    'rivet',
    "Here's the plan. On autopilot I approve G1–G5 when every check passes, and stop for keys, accounts, budget over 80% and the G6 send.",
    [
      {
        type: 'plan',
        proposalId: plan.id,
        modules: 8,
        modulesNote: 'foundation first',
        usd: 44,
        usdLow: 36,
        usdHigh: 54,
        hours: 11.5,
        gates: 6,
        autoGates: 4,
        phases: [
          { id: 'P0', label: 'Intake', state: 'run' },
          { id: 'P1', label: 'Skip P1', state: 'skip' },
          { id: 'P2', label: 'P2 light', state: 'light' },
          { id: 'P3', label: 'Plan', state: 'run' },
          { id: 'P4', label: 'Design', state: 'run' },
          { id: 'P5', label: 'Build', state: 'run' },
          { id: 'P6', label: 'Testers · you', state: 'you' },
        ],
      },
    ],
  );
  chats.mergeBrief(split.id, {
    name: 'SplitNest',
    idea: 'Split rent, bills and groceries in a shared house, settle up monthly.',
    audience: 'Flatmates aged 20–35 in shared rentals · UK and US first',
    mustHave: ['Household', 'rent split', 'recurring bills', 'shared list', 'settle-up', 'reminders'],
    money: 'Free for 1 house; Pro $2.99/mo for receipts and history',
    brand: ['#2F6B5A', '#F2B84B', '#F4F1EA', '#1E2126'],
    brandFrom: 'brand.png',
    question: "Does each house have one admin who can remove members? I'll assume yes unless you say otherwise.",
  });
  chats.update(split.id, { status: 'Rivet is drafting 00-intake.md from your answers…' });

  // A chat whose Rivet reply came from a handoff (Opus → Sonnet): the reply says so; Stop, rename, delete.
  const slow = chats.create({ title: 'Which app is slowest?', scope: 'all' });
  chat.stop = slow.id;
  chats.add(slow.id, 'user', 'Which app is slowest right now?');
  const reply = chats.add(slow.id, 'rivet', 'QuickInvoice: research has been running for two hours.');
  store.insertSession(sessionRow({ id: rivetSes.parent, state: 'ended' }));
  store.insertSession(
    sessionRow({
      id: rivetSes.child,
      model: 'sonnet',
      parentId: rivetSes.parent,
      lineage: 'handoff',
      state: 'paused',
      startedAt: new Date().toISOString(),
    }),
  );
  chats.update(slow.id, { sessionId: rivetSes.child });
  store.setSetting(`chat.${slow.id}.turns`, { [reply.id]: { s: rivetSes.child, p: 'opus' } });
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
  await page.setViewportSize({ width: 1440, height: 1180 });
});
test.afterAll(async () => app?.close());

const go = (hash: string) =>
  page.evaluate((h) => {
    window.location.hash = h;
  }, hash);
const main = () => page.locator('main');
const theme = (t: 'dark' | 'light') => page.evaluate((v) => document.documentElement.setAttribute('data-theme', v), t);

/**
 * Coarse comparison with the Pencil frame: both images scaled to 72×59 in the page, mean channel difference (0–255).
 * Layout and colour must match closely; text rendering and live data may differ.
 */
async function diffWithFrame(actual: string, frame: string): Promise<number> {
  const a = `data:image/png;base64,${readFileSync(actual).toString('base64')}`;
  const b = `data:image/png;base64,${readFileSync(join(design, frame)).toString('base64')}`;
  return page.evaluate(
    async ([x, y]) => {
      const px = async (src: string) => {
        const img = new Image();
        img.src = src;
        await img.decode();
        const c = document.createElement('canvas');
        c.width = 72;
        c.height = 59;
        const ctx = c.getContext('2d')!;
        ctx.drawImage(img, 0, 0, 72, 59);
        return ctx.getImageData(0, 0, 72, 59).data;
      };
      const [p, q] = [await px(x), await px(y)];
      let sum = 0;
      for (let i = 0; i < p.length; i += 4) for (let k = 0; k < 3; k++) sum += Math.abs(p[i + k]! - q[i + k]!);
      return sum / ((p.length / 4) * 3);
    },
    [a, b] as const,
  );
}

test('Ask Rivet: chat to start a new app (13), dark and light', async () => {
  test.setTimeout(90_000);
  await go('#/');
  await page.getByRole('link', { name: 'Ask Rivet' }).first().click({ timeout: 30_000 });
  await expect(page).toHaveURL(/#\/chat$/);
  // Recent: newest first, with scope labels.
  const recent = main().locator('aside').first();
  await expect(recent.getByRole('button', { name: /SplitNest — new app\s*New app/ })).toBeVisible();
  await expect(recent.getByRole('button', { name: /Paywall and analytics\s*Global · 6 apps/ })).toBeVisible();
  await expect(recent.getByRole('button', { name: /Streak freeze idea\s*FitStreak/ })).toBeVisible();
  await recent.getByRole('button', { name: /^SplitNest — new app/ }).click();
  await expect(page).toHaveURL(new RegExp(`#/chat/${chat.split}$`));

  const m = page.getByTestId('chat-main');
  await expect(m.getByRole('heading', { name: 'SplitNest — new app' })).toBeVisible();
  await expect(m.getByText('New app', { exact: true }).first()).toBeVisible();
  await expect(m.getByRole('button', { name: 'Autopilot' })).toHaveAttribute('aria-pressed', 'true');
  await expect(m.getByText('SplitNest-pitch.pdf')).toBeVisible();
  await expect(m.getByText('Three quick choices:')).toBeVisible();
  await expect(m.getByTestId('choice-stack').getByRole('button', { name: 'Flutter' })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  const plan = m.getByTestId('plan-card');
  for (const t of [
    '8 modules',
    '~$44',
    'range $36–$54',
    '~11.5 h',
    '6 gates',
    '4 on autopilot',
    'Skip P1',
    'Testers · you',
  ])
    await expect(plan.getByText(t, { exact: true })).toBeVisible();
  await expect(plan.getByRole('button', { name: 'Start building' })).toBeEnabled();
  await expect(page.getByTestId('rivet-status')).toHaveText(/Rivet is drafting 00-intake.md/);
  const rail = page.getByTestId('brief-rail');
  for (const t of ['Idea', 'Audience', 'Must-have', 'Money', 'Brand · from brand.png'])
    await expect(rail.getByText(t, { exact: true })).toBeVisible();
  await expect(rail.getByText(/one admin who can remove members/)).toBeVisible();
  const files = page.getByTestId('files-rail');
  await expect(files.getByText('→ 03-prd seed, 02-research/notes')).toBeVisible();
  await expect(files.getByText('→ 02-research/competitors.md')).toBeVisible();
  await expect(files.getByText('→ 06-design/tokens.json')).toBeVisible();
  await expect(page.locator('header').first()).toContainText('Chat with Rivet');
  await expect(page.locator('header').first()).toContainText('Start an app from an idea and your docs');

  await theme('dark');
  await page.waitForTimeout(400);
  await page.screenshot({ path: join(shots, 'ask-rivet-13-dark.png') });
  const dark = await diffWithFrame(join(shots, 'ask-rivet-13-dark.png'), 'ZW5ke.png');
  await theme('light');
  await page.waitForTimeout(400);
  await page.screenshot({ path: join(shots, 'ask-rivet-13-light.png') });
  const light = await diffWithFrame(join(shots, 'ask-rivet-13-light.png'), 'yVfrf.png');
  // Same layout and palette as the frames (a wrong theme or layout is > 40).
  expect(dark).toBeLessThan(24);
  expect(light).toBeLessThan(24);
  expect(await diffWithFrame(join(shots, 'ask-rivet-13-dark.png'), 'yVfrf.png')).toBeGreaterThan(dark + 20);
  await theme('dark');

  // A chip click is recorded; Guided goes back to stopping at every gate.
  await m.getByTestId('choice-stack').getByRole('button', { name: 'React Native' }).click();
  await expect(m.getByTestId('choice-stack').getByRole('button', { name: 'React Native' })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  await m.getByRole('button', { name: 'Guided · stop at gates' }).click();
  await expect(m.getByRole('button', { name: 'Guided · stop at gates' })).toHaveAttribute('aria-pressed', 'true');
});

test('Ask Rivet: change all apps (17), apply, then undo', async () => {
  test.setTimeout(90_000);
  await go(`#/chat/${chat.paywall}`);
  const m = page.getByTestId('chat-main');
  await expect(m.getByRole('heading', { name: 'Paywall and analytics' })).toBeVisible({ timeout: 30_000 });
  const cs = m.getByTestId('change-set');
  for (const a of ['PantryPal', 'FitStreak', 'PetPal', 'QuickInvoice', 'BudgetBee', 'StreakJar'])
    await expect(cs.getByText(a, { exact: true })).toBeVisible();
  await expect(cs.getByText('$1.80')).toBeVisible();
  await expect(cs.getByText(/App Store rule 3.1.2/)).toBeVisible();
  await expect(m.getByTestId('status-list')).toContainText('PetPal: waiting for you at G6 to send v0.3.3');
  await expect(m.getByTestId('looked-at')).toContainText('PantryPal pipeline');
  const rail = page.getByTestId('changeset-rail');
  await expect(rail).toContainText('6apps');
  await expect(rail).toContainText('~$6.00tokens');
  await expect(rail).toContainText('Agents woken:');
  const defaults = page.getByTestId('defaults-rail');
  await expect(defaults).toContainText('Firebase + Clarity');
  await expect(defaults.getByRole('switch', { name: 'Also apply to new apps' })).toHaveAttribute(
    'aria-checked',
    'true',
  );
  await expect(defaults.getByRole('button', { name: 'Undo all changes' })).toBeDisabled();
  await expect(page.locator('header').first()).toContainText('Change something across every app');

  await theme('light');
  await page.waitForTimeout(400);
  await page.screenshot({ path: join(shots, 'ask-rivet-17-light.png') });
  expect(await diffWithFrame(join(shots, 'ask-rivet-17-light.png'), 'KGhOL.png')).toBeLessThan(24);
  await theme('dark');
  await page.screenshot({ path: join(shots, 'ask-rivet-17-dark.png') });

  // Pick apps and Preview diffs change nothing.
  await cs.getByRole('button', { name: 'Pick apps' }).click();
  await cs.getByRole('checkbox', { name: 'Include PetPal' }).uncheck();
  await expect(cs.getByRole('button', { name: 'Apply to 5' })).toBeVisible();
  await cs.getByRole('button', { name: 'All apps' }).click();
  await cs.getByRole('button', { name: 'Preview diffs' }).click();
  const dlg = page.getByTestId('diff-preview');
  await expect(dlg).toContainText('+ defaults.analytics: Firebase + Clarity');
  await expect(dlg).toContainText('docs/changes/');
  await page.keyboard.press('Escape');

  // Apply: defaults set, each app's note filed (no phase to re-run here), then Undo all changes.
  await cs.getByRole('button', { name: 'Apply to all 6' }).click();
  await expect(cs.getByText('Applied')).toBeVisible();
  const last = m.getByTestId('status-list').last();
  await expect(last).toContainText('Settings › Defaults: analytics set to Firebase + Clarity');
  // Each app gets one targeted change (documents first, then only the modules it touches).
  await expect(last).toContainText('PantryPal:');
  const note = join(
    appsDir,
    'pantrypal',
    'docs',
    'changes',
    `${new Date().toISOString().slice(0, 10)}-paywall-and-analytics.md`,
  );
  expect(existsSync(note)).toBe(true);
  await defaults.getByRole('button', { name: 'Undo all changes' }).click();
  await expect(m.getByTestId('status-list').last()).toContainText('Settings › Defaults restored');
  // Undo reverts each app's change: its note stays, marked reverted, and leaves the agents' context.
  expect(readFileSync(note, 'utf8')).toMatch(/^status: reverted$/m);
});

test('Ask Rivet panel: Ctrl+J on any screen with page context, ⌘K "Ask Rivet: …", the app header button', async () => {
  test.setTimeout(90_000);
  await go(`#/apps/${ids.PantryPal}/docs`);
  await expect(main().getByRole('heading', { name: 'PantryPal' }).first()).toBeVisible({ timeout: 30_000 });
  await page.keyboard.press('Control+j');
  const panel = page.getByTestId('rivet-panel');
  await expect(panel).toBeVisible();
  await expect(panel).toContainText('This app · PantryPal');
  await expect(panel.getByRole('combobox', { name: 'Scope' })).toHaveValue(`app:${ids.PantryPal}`);
  await page.keyboard.press('Escape');
  await expect(panel).toHaveCount(0);

  // The top bar button opens it too; on Home the scope is all apps.
  await go('#/');
  await page
    .getByRole('button', { name: /Ask Rivet/ })
    .first()
    .click();
  await expect(panel).toContainText('All apps');
  await panel.getByRole('button', { name: 'Close Ask Rivet' }).click();

  // ⌘K: "Ask Rivet: <query>" sends the question from the panel. No account is linked, so Rivet says it can't run.
  await page.keyboard.press('Control+k');
  await page.getByPlaceholder('Search apps, agents, documents').fill('what needs me today');
  await page.getByRole('option', { name: 'Ask Rivet: what needs me today' }).click();
  await expect(panel).toBeVisible();
  await expect(panel.getByTestId('msg-user')).toContainText('what needs me today');
  await expect(panel.getByTestId('msg-rivet')).toContainText("I can't answer right now", { timeout: 15_000 });
  await page.screenshot({ path: join(shots, 'ask-rivet-panel.png') });
  // "Open full chat" opens the same conversation at /chat/$id.
  await panel.getByRole('button', { name: 'Open full chat' }).click();
  await expect(page).toHaveURL(/#\/chat\/chat_/);
  await expect(page.getByTestId('chat-main').getByText('what needs me today').first()).toBeVisible();

  // An app's header: "Ask Rivet" scoped to that app; the Pipeline has the mode toggle.
  await go(`#/apps/${ids.FitStreak}`);
  await main().getByRole('button', { name: 'Ask Rivet' }).click();
  await expect(panel).toContainText('This app · FitStreak');
  await panel.getByRole('button', { name: 'Close Ask Rivet' }).click();
  await main().getByRole('button', { name: 'Autopilot' }).click();
  await expect(main().getByRole('button', { name: 'Autopilot' })).toHaveAttribute('aria-pressed', 'true');
  await main().getByRole('button', { name: 'Guided · stop at gates' }).click();
  await expect(main().getByRole('button', { name: 'Guided · stop at gates' })).toHaveAttribute('aria-pressed', 'true');

  // The control server script is in place for Rivet's sessions.
  expect(existsSync(join(home, 'mcp', 'shipwright-control.mjs'))).toBe(true);
});

test('Ask Rivet: model per reply, Stop while answering, rename and delete a chat, sticky rails', async () => {
  test.setTimeout(90_000);
  // Rivet is answering (its session is live): flipped after launch, so startup never resumes it.
  const db = new Store(join(home, 'shipwright.db'));
  db.updateSession(rivetSes.child, { state: 'running' });
  db.close();
  await go(`#/chat/${chat.stop}`);
  await page.reload();
  const m = page.getByTestId('chat-main');
  await expect(m.getByRole('heading', { name: 'Which app is slowest?' })).toBeVisible({ timeout: 30_000 });
  const meta = m.getByTestId('turn-meta');
  await expect(meta).toContainText('Sonnet 5.5');
  await expect(meta).toContainText('fallback from Opus 5.5');
  const stop = page.getByTestId('rivet-stop');
  await expect(stop).toBeVisible();
  // The composer has no border; the selected chat has no outline either.
  const borders = await page.evaluate(() => {
    const c = getComputedStyle(document.querySelector('[data-testid="composer"]')!);
    const row = document.querySelector('[data-testid="chat-recent"] [aria-current="page"]')!.parentElement!;
    return [c.borderTopWidth, getComputedStyle(row).borderTopWidth];
  });
  expect(borders).toEqual(['0px', '0px']);
  // …and typing in it draws no focus ring.
  await page.getByRole('textbox', { name: 'Message Rivet' }).focus();
  expect(
    await page.getByRole('textbox', { name: 'Message Rivet' }).evaluate((el) => getComputedStyle(el).outlineStyle),
  ).toBe('none');
  for (const t of ['dark', 'light'] as const) {
    await theme(t);
    await page.waitForTimeout(300);
    await page.screenshot({ path: join(shots, `ask-rivet-stop-${t}.png`) });
  }
  await theme('dark');
  await stop.click();
  await expect(stop).toBeHidden();
  const db2 = new Store(join(home, 'shipwright.db'));
  expect(db2.session(rivetSes.child)?.state).toBe('stopped');
  db2.close();
  // The chat stays usable.
  await expect(page.getByRole('textbox', { name: 'Message Rivet' })).toBeEditable();

  // Rails scroll on their own; main never scrolls (nothing slides under the top bar) at 1440×900 and 1280×800.
  for (const [w, h] of [
    [1440, 900],
    [1280, 800],
  ] as const) {
    await page.setViewportSize({ width: w, height: h });
    await page.waitForTimeout(300);
    const r = await page.evaluate(() => {
      const main = document.querySelector('main')!;
      const rail = document.querySelector('[data-testid="chat-recent"]')!;
      const aside = rail.parentElement!;
      aside.scrollTo({ top: aside.scrollHeight });
      const head = rail.firstElementChild!.getBoundingClientRect().top - aside.getBoundingClientRect().top;
      return { overflow: main.scrollHeight - main.clientHeight, head: Math.round(head) };
    });
    expect(r.overflow).toBeLessThanOrEqual(0);
    expect(r.head).toBe(0);
    await page.screenshot({ path: join(shots, `ask-rivet-chat-${w}.png`) });
  }
  await page.setViewportSize({ width: 1440, height: 1180 });

  // Rename, then delete with a confirm.
  const recent = page.getByTestId('chat-recent');
  await recent.getByRole('button', { name: 'Rename Which app is slowest?' }).click();
  const name = recent.getByRole('textbox', { name: 'Chat name' });
  await name.fill('Slowest app check');
  await name.press('Enter');
  await expect(m.getByRole('heading', { name: 'Slowest app check' })).toBeVisible();
  await recent.getByRole('button', { name: 'Delete Slowest app check' }).click();
  const confirm = recent.getByRole('alertdialog', { name: 'Delete Slowest app check?' });
  await expect(confirm).toBeVisible();
  await confirm.getByRole('button', { name: 'Cancel' }).click();
  await expect(recent.getByRole('button', { name: /^Slowest app check/ })).toBeVisible();
  await recent.getByRole('button', { name: 'Delete Slowest app check' }).click();
  await confirm.getByRole('button', { name: 'Delete', exact: true }).click();
  await expect(page).toHaveURL(/#\/chat$/);
  await expect(recent.getByText('Slowest app check')).toHaveCount(0);
});
