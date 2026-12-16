import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { deflateSync } from 'node:zlib';
import { type ElectronApplication, _electron as electron, expect, type Page, test } from '@playwright/test';
import { newId, type SessionRow } from '../../../packages/shared/src/index';
import { Store } from '../../../packages/store/src/index';

/**
 * Activity (every event, readable and live), the top bar's status chips, and the Design tab's "Open Pencil, then
 * start" card while P4 waits for Pencil. Seeded into a temp SHIPWRIGHT_HOME: no agent or CLI runs.
 */
let app: ElectronApplication;
let page: Page;
const shots = join(import.meta.dirname, '__screenshots__', 'actual');

/** A real square PNG of one colour (for logo concepts that render). */
function solidPng(size: number, [r, g, b]: readonly [number, number, number]): Buffer {
  const crcTable = Array.from({ length: 256 }, (_, n) => {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    return c >>> 0;
  });
  const crc = (buf: Buffer) => {
    let c = 0xffffffff;
    for (const x of buf) c = (crcTable[(c ^ x) & 0xff] as number) ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  };
  const chunk = (type: string, data: Buffer) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    const td = Buffer.concat([Buffer.from(type, 'ascii'), data]);
    const c = Buffer.alloc(4);
    c.writeUInt32BE(crc(td));
    return Buffer.concat([len, td, c]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr.set([8, 2, 0, 0, 0], 8);
  const row = Buffer.concat([Buffer.from([0]), Buffer.alloc(size * 3).map((_, i) => [r, g, b][i % 3] as number)]);
  const raw = Buffer.concat(Array.from({ length: size }, () => row));
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}
const home = mkdtempSync(join(tmpdir(), 'sw-e2e-'));
const appsDir = mkdtempSync(join(tmpdir(), 'sw-apps-'));
let appId = '';
const ago = (min: number) => new Date(Date.now() - min * 60_000).toISOString();

test.beforeAll(async () => {
  const store = new Store(join(home, 'shipwright.db'));
  store.setSetting('firstRun.done', true);
  store.setSetting('accounts.unlinked.acc_claude_default', true);
  store.setSetting('accounts.unlinked.acc_codex_default', true);
  store.setSetting('apps.parentDir', appsDir);
  const dir = join(appsDir, 'leafcheck');
  mkdirSync(join(dir, 'docs', '06-design'), { recursive: true });
  writeFileSync(join(dir, 'docs', '00-intake.md'), '---\nstatus: done\n---\n# LeafCheck\n');
  execFileSync('git', ['init', '-q', '-b', 'main', dir]);
  appId = store.registerApp({ name: 'LeafCheck', path: dir, color: '#178A4C' }).id;
  // Logo concepts as the designer leaves them: PNGs exported from Pencil, listed in logos.json.
  mkdirSync(join(dir, 'docs', '10-marketing', 'logos'), { recursive: true });
  const logos = [
    ['calm-dot', [23, 138, 76]],
    ['still-s', [42, 91, 215]],
    ['tide', [201, 130, 0]],
  ] as const;
  for (const [n, rgb] of logos)
    writeFileSync(join(dir, 'docs', '10-marketing', 'logos', `${n}.png`), solidPng(512, rgb));
  writeFileSync(
    join(dir, 'docs', '10-marketing', 'logos.json'),
    JSON.stringify({
      name: 'LeafCheck',
      logos: logos.map(([n]) => ({ file: `docs/10-marketing/logos/${n}.png`, pencilNode: n, concept: `${n} concept` })),
    }),
  );
  store.setSetting(`app.${appId}.discovery`, false);
  // Design is running and needs Pencil (the guard decides what the card says).
  store.setSetting(`app.${appId}.pipeline`, {
    P3: { status: 'approved', attempt: 1, comment: null, startedAt: ago(300), steps: {} },
    P4: { status: 'blocked', attempt: 1, comment: null, startedAt: ago(30), steps: {} },
  });
  const row = (role: string, task: string, state: string, usd: number): SessionRow => ({
    id: newId('ses_'),
    appId,
    role,
    task,
    cli: 'claude',
    accountId: 'acc_seed',
    model: 'sonnet',
    effort: 'medium',
    cwd: dir,
    pid: null,
    state,
    parentId: null,
    lineage: 'new',
    cliSessionId: null,
    turns: 4,
    freshTokens: Math.round(usd * 90_000),
    cacheReadTokens: Math.round(usd * 400_000),
    outputTokens: Math.round(usd * 12_000),
    costUsd: usd,
    startedAt: ago(20),
    lastEventAt: ago(5),
    transcriptPath: null,
    summary: null,
    command: '',
  });
  const pm = row('pm', 'P3 PRD · Write the PRD', 'ended', 0.9);
  const ds = row('design-system', 'P4 Design · Design system', 'failed', 0.3);
  store.insertSession(pm);
  store.insertSession(ds);
  store.event('session.started', { state: 'running' }, { subject: pm.id });
  store.event(
    'route.fallback',
    {
      role: 'design-system',
      task: 'P4 Design · Design system',
      picked: { accountId: 'acc_codex', model: 'gpt-6.2-sol' },
      reasons: [{ text: 'Claude seat at its weekly limit' }],
    },
    { appId, subject: 'design-system' },
  );
  store.event('session.ended', { state: 'ended' }, { subject: pm.id });
  store.event('session.failed', { state: 'failed' }, { subject: ds.id });
  store.event(
    'doctor.action',
    {
      sessionId: ds.id,
      cls: 'path',
      action: 'told',
      text: 'sent the absolute path docs/06-design/app.pen',
    },
    { subject: ds.id },
  );
  store.openNeed({
    appId,
    type: 'HUMAN-ONLY',
    title: "Open LeafCheck's design file in Pencil",
    detail: 'In Pencil: File › New, then save it as docs/06-design/app.pen',
  });
  store.close();

  app = await electron.launch({
    args: [join(import.meta.dirname, '..', 'out', 'main', 'index.js'), `--user-data-dir=${join(home, 'chromium')}`],
    // No Pencil MCP server here: the guard answers without touching any real Pencil.
    env: {
      ...process.env,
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

test('Activity lists every event readably, filters, and links to its page', async () => {
  await go('#/activity');
  const list = page.getByTestId('activity-list');
  await expect(list).toBeVisible({ timeout: 20_000 });
  await expect(list).toContainText('Session failed');
  await expect(list).toContainText('Router fell back');
  await expect(list).toContainText('Claude seat at its weekly limit');
  await expect(list).toContainText('Doctor: path');
  await expect(list).toContainText('Needs you');
  // Settings saves are hidden until you ask for them.
  await expect(list).not.toContainText('Setting saved');
  await page.screenshot({ path: join(shots, 'activity.png') });

  await page.getByRole('textbox', { name: 'Search activity' }).fill('fell back');
  await expect(page.getByTestId('activity-row')).toHaveCount(1);
  await page.getByRole('textbox', { name: 'Search activity' }).fill('');

  await page.getByTestId('activity-row').filter({ hasText: 'Session failed' }).click();
  await expect(page).toHaveURL(/agents\/session\/ses_/);
});

test('top bar shows live status: running, needs you, accounts, Pencil while designing', async () => {
  await go('#/activity');
  const bar = page.getByTestId('statusbar');
  await expect(bar).toBeVisible({ timeout: 20_000 });
  await expect(page.getByTestId('status-running')).toContainText('0');
  await expect(page.getByTestId('status-needs')).toContainText('1');
  await expect(page.getByTestId('status-accounts')).toBeVisible();
});

test('Design tells you to open Pencil before design can start', async () => {
  await go(`#/apps/${appId}/design`);
  const card = page.getByTestId('pencil-ready');
  await expect(card).toBeVisible({ timeout: 20_000 });
  await expect(card).not.toHaveAttribute('data-status', 'ok');
  await expect(card).toContainText(/Pencil/);
  await expect(card.getByRole('button', { name: /Check again/ })).toBeVisible();
  await page.screenshot({ path: join(shots, 'design-open-pencil.png') });
});

test('Agents › Orchestrator: Board, Graph and List in one page; old Orchestrator and Workspace pages redirect', async () => {
  await go('/agents');
  await expect(page.getByTestId('orchestrator-bar')).toBeVisible({ timeout: 15_000 });
  await expect(
    page.getByRole('navigation', { name: 'Agents' }).getByRole('link', { name: 'Orchestrator' }),
  ).toBeVisible();
  await expect(page.getByRole('navigation', { name: 'Agents' }).getByRole('link', { name: 'Workspace' })).toHaveCount(
    0,
  );
  await page.getByRole('tab', { name: 'Board' }).click();
  for (const c of ['col-queued', 'col-running', 'col-needs', 'col-done'])
    await expect(page.getByTestId(c)).toBeVisible();
  await page.screenshot({ path: join(shots, 'orchestrator-board.png'), fullPage: true });
  await page.getByRole('tab', { name: 'Graph' }).click();
  await expect(page.getByTestId('orchestrator-graph')).toBeVisible();
  await expect(page.getByText('Critical path')).toBeVisible();
  await page.screenshot({ path: join(shots, 'orchestrator-graph.png'), fullPage: true });
  await page.getByRole('tab', { name: 'List' }).click();
  await expect(page.getByTestId('orchestrator-list')).toBeVisible();
  await page.getByRole('tab', { name: 'Board' }).click();
  await go('/orchestrator');
  await expect(page.getByTestId('orchestrator-bar')).toBeVisible({ timeout: 15_000 });
  await go('/agents/workspace');
  await expect(page.getByTestId('orchestrator-bar')).toBeVisible({ timeout: 15_000 });
  await go(`#/apps/${appId}/agents`);
  await expect(page.getByTestId('orchestrator-bar')).toBeVisible({ timeout: 15_000 });
});

test('Design › Logo: concepts from Pencil with Approve and Reject; Marketing no longer shows them', async () => {
  await go(`#/apps/${appId}/design`);
  const review = page.getByTestId('logo-review');
  await expect(review).toBeVisible({ timeout: 15_000 });
  await expect(review.getByRole('img')).toHaveCount(3);
  await expect(review.getByRole('button', { name: 'Reject all' })).toBeVisible();
  await review.getByRole('button', { name: 'Approve' }).first().click();
  await expect(review.getByText('Approved', { exact: true })).toBeVisible();
  await review.getByRole('button', { name: 'Reject all' }).click();
  await expect(review.getByRole('textbox')).toBeVisible();
  await page.screenshot({ path: join(shots, 'design-logo-review.png') });
  await review.getByRole('button', { name: 'Cancel' }).click();
  await go(`#/apps/${appId}/marketing`);
  await expect(page.getByTestId('marketing-agents')).toBeVisible({ timeout: 15_000 });
  await expect(page.getByTestId('logo-picker')).toHaveCount(0);
  await expect(page.getByTestId('logo-review')).toHaveCount(0);
});

test('Settings: Budgets, Keychain and Notifications are real pages', async () => {
  await go('/settings/budgets');
  await expect(page.getByTestId('settings-budgets')).toBeVisible({ timeout: 15_000 });
  await expect(page.getByText('Stop at 100%')).toBeVisible();
  await page.screenshot({ path: join(shots, 'settings-budgets.png'), fullPage: true });
  await go('/settings/keychain');
  await expect(page.getByTestId('settings-keychain')).toBeVisible();
  await expect(page.getByText('FIREBASE_TOKEN')).toBeVisible();
  await page.screenshot({ path: join(shots, 'settings-keychain.png'), fullPage: true });
  await go('/settings/notifications');
  await expect(page.getByTestId('settings-notifications')).toBeVisible();
  await page.getByRole('button', { name: /Only what needs you/ }).click();
  await expect(page.getByRole('button', { name: /Only what needs you/ })).toHaveAttribute('aria-pressed', 'true');
  await page.screenshot({ path: join(shots, 'settings-notifications.png'), fullPage: true });
});
