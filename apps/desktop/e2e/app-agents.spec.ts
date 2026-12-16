import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type ElectronApplication, _electron as electron, expect, type Page, test } from '@playwright/test';
import { newId, type SessionRow } from '../../../packages/shared/src/index';
import { Store } from '../../../packages/store/src/index';

/**
 * An app's Agents tab: the live board, sessions and usage scoped to that app (its header, a sub-tab row, no
 * "All apps" picker, only its sessions), next to the global Agents board that still lists every app with a chip.
 * Two apps and ended sessions are seeded into a temp SHIPWRIGHT_HOME, so no agent or CLI ever runs.
 */
let app: ElectronApplication;
let page: Page;
const shots = join(import.meta.dirname, '__screenshots__', 'actual');
const home = mkdtempSync(join(tmpdir(), 'sw-e2e-'));
const appsDir = mkdtempSync(join(tmpdir(), 'sw-apps-'));
const ids = { leaf: '', fern: '', empty: '' };
const ses = { pm: '', dev: '', arch: '' };

const ago = (min: number) => new Date(Date.now() - min * 60_000).toISOString();

function seedApp(store: Store, name: string, color: string) {
  const dir = join(appsDir, name.toLowerCase());
  mkdirSync(join(dir, 'docs'), { recursive: true });
  writeFileSync(join(dir, 'docs', '00-intake.md'), `---\nstatus: done\n---\n# ${name}\n`);
  execFileSync('git', ['init', '-q', '-b', 'main', dir]);
  const a = store.registerApp({ name, path: dir, color });
  store.setSetting(`app.${a.id}.discovery`, false);
  return { id: a.id, dir };
}

function session(
  store: Store,
  appId: string,
  cwd: string,
  role: string,
  task: string,
  model: string,
  usd: number,
  extra: Partial<SessionRow> = {},
) {
  const row: SessionRow = {
    id: newId('ses_'),
    appId,
    role,
    task,
    cli: model.startsWith('gpt') ? 'codex' : 'claude',
    accountId: 'acc_seed',
    model,
    effort: 'medium',
    cwd,
    pid: null,
    state: 'ended',
    parentId: null,
    lineage: 'new',
    cliSessionId: null,
    turns: 9,
    freshTokens: Math.round(usd * 90_000),
    cacheReadTokens: Math.round(usd * 400_000),
    outputTokens: Math.round(usd * 12_000),
    costUsd: usd,
    startedAt: ago(40),
    lastEventAt: ago(10),
    transcriptPath: null,
    summary: null,
    command: '',
    ...extra,
  };
  store.insertSession(row);
  return row.id;
}

test.beforeAll(async () => {
  const store = new Store(join(home, 'shipwright.db'));
  store.setSetting('firstRun.done', true);
  // Never link this machine's Claude Code / Codex logins: nothing in this spec may start a real session.
  store.setSetting('accounts.unlinked.acc_claude_default', true);
  store.setSetting('accounts.unlinked.acc_codex_default', true);
  store.setSetting('apps.parentDir', appsDir);
  const leaf = seedApp(store, 'LeafCheck', '#178A4C');
  const fern = seedApp(store, 'Fernly', '#7C5CD6');
  const empty = seedApp(store, 'Pocketly', '#C98200');
  ids.leaf = leaf.id;
  ids.fern = fern.id;
  ids.empty = empty.id;
  ses.pm = session(store, leaf.id, leaf.dir, 'pm', 'P3 PRD · Write the PRD', 'opus', 0.9);
  ses.dev = session(store, leaf.id, leaf.dir, 'mobile-dev', 'P5 Build · Plant scanner', 'sonnet', 1.4, {
    command: `claude -p --session-id 7c1e… --model sonnet --append-system-prompt "$(cat .shipwright/context/…)"`,
    summary: 'Scanner screen wired to the camera; 3 tests pass, analyzer clean.',
  });
  ses.arch = session(store, fern.id, fern.dir, 'architect', 'P4 Modules · Fernly backend plan', 'gpt-6.2-sol', 0.6);
  // A log with shell commands (one failing, ANSI colours) and file reads and writes, for Terminal and Files.
  const ESC = String.fromCharCode(27);
  for (const [kind, text] of [
    ['text', "I'll look at the scanner module first, then run its tests."],
    ['tool', `Read ${leaf.dir}/lib/scanner/scanner_screen.dart`],
    ['result', "import 'package:camera/camera.dart';"],
    ['tool', 'Bash flutter test test/scanner_test.dart'],
    ['result', `00:02 +3: ${ESC}[32mAll tests passed!${ESC}[0m`],
    ['tool', `Edit ${leaf.dir}/lib/scanner/scanner_screen.dart`],
    ['result', 'The file has been updated.'],
    ['tool', 'Bash flutter analyze lib/scanner'],
    ['error', `${ESC}[31merror${ESC}[0m • Undefined name 'cam' • lib/scanner/scanner_screen.dart:12:5`],
    ['tool', `Write ${leaf.dir}/lib/scanner/camera_controller.dart`],
    ['result', 'File created successfully.'],
    ['tool', 'Bash git status --short'],
    ['result', ' M lib/scanner/scanner_screen.dart\n?? lib/scanner/camera_controller.dart'],
    ['text', 'The scanner screen now uses the camera controller. Tests pass and the analyzer is clean.'],
  ] as const)
    store.addLine(ses.dev, kind, text);
  store.addLine(ses.arch, 'tool', "shell bash -lc 'ls docs'");
  store.addLine(ses.arch, 'result', "bash -lc 'ls docs' → exit 0: 00-intake.md");
  for (const [appId, role, task] of [
    [leaf.id, 'pm', 'P3 PRD · Write the PRD'],
    [fern.id, 'architect', 'P4 Modules · Fernly backend plan'],
  ] as const)
    store.recordDecision({
      role,
      task,
      appId,
      picked: { accountId: 'acc_seed', model: 'sonnet', score: 0.8, parts: {}, blockedBy: null },
      waitUntil: null,
      reasons: [{ factor: 'cost', text: 'Cheapest model that clears the floor' }],
      runnersUp: [],
    });
  store.close();

  app = await electron.launch({
    // Own Chromium profile: session tabs live in localStorage and must not mix with the real app's.
    args: [join(import.meta.dirname, '..', 'out', 'main', 'index.js'), `--user-data-dir=${join(home, 'chromium')}`],
    env: { ...process.env, SHIPWRIGHT_HOME: home, SHIPWRIGHT_APPS_DIR: appsDir, SHIPWRIGHT_NO_OS_NOTIFY: '1' },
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

/** The log column takes most of the window: ≥70% of main's content width with the rail open, nearly all without. */
async function expectFullWidth() {
  const sizes = async () =>
    page.evaluate(() => {
      const m = document.querySelector('main')!;
      const cs = getComputedStyle(m);
      const inner = m.clientWidth - Number.parseFloat(cs.paddingLeft) - Number.parseFloat(cs.paddingRight);
      const log = document.querySelector('[data-testid="session-main"]')!.getBoundingClientRect();
      return { ratio: log.width / inner, bottom: log.bottom, vh: window.innerHeight };
    });
  const open = await main().getByTestId('session-rail').isVisible();
  const a = await sizes();
  expect(a.ratio).toBeGreaterThanOrEqual(open ? 0.7 : 0.95);
  // It fills the window height too (down to main's bottom padding).
  expect(a.vh - a.bottom).toBeLessThanOrEqual(40);
}

test("an app's Agents tab shows only that app's agents, under the app's own header", async () => {
  test.setTimeout(90_000);
  await go(`#/apps/${ids.leaf}/docs`);
  const tabs = main().locator('nav').first();
  await tabs.getByRole('link', { name: 'Orchestrator', exact: true }).click({ timeout: 30_000 });
  await expect(page).toHaveURL(new RegExp(`#/apps/${ids.leaf}/agents$`));

  // The app's header with Agents on, the sub-tabs, a way back to every app, and no app picker.
  await expect(main().getByRole('heading', { name: 'LeafCheck' })).toBeVisible();
  await expect(tabs.getByRole('link', { name: 'Orchestrator', exact: true })).toHaveClass(/font-semibold/);
  const sub = main().getByRole('navigation', { name: 'Agents' });
  for (const t of ['Orchestrator', 'Sessions', 'Usage']) await expect(sub.getByRole('link', { name: t })).toBeVisible();
  await expect(sub.getByRole('link', { name: 'Orchestrator' })).toHaveClass(/font-semibold/);
  await expect(main().getByRole('link', { name: "All apps' agents →" })).toBeVisible();
  await expect(main().getByRole('button', { name: 'All apps' })).toHaveCount(0);
  await expect(main().getByText('2 sessions on LeafCheck')).toBeVisible();

  // Only LeafCheck's sessions (done today), not Fernly's.
  await main().getByRole('tab', { name: 'List' }).click();
  await main()
    .getByRole('button', { name: /Done today 2/ })
    .click();
  await expect(main().getByText('P5 Build · Plant scanner').first()).toBeVisible();
  await expect(main().getByText('Fernly backend plan')).toHaveCount(0);
  await page.waitForTimeout(500);
  await page.screenshot({ path: join(shots, 'app-agents-board.png'), fullPage: true });

  // The board is full width now: no side panel, the extra columns fit.
  const head = main()
    .locator('div', { hasText: /^AgentTaskStateModel · accountFresh \/ capCacheCostTime$/ })
    .first();
  await expect(head).toBeVisible();
  await expect(main().getByText('Pick a session to see its log.')).toHaveCount(0);

  // Picking a row opens the session full screen, under the app's header, as a tab of this app's Agents page.
  await main().getByText('P3 PRD · Write the PRD').first().click();
  await expect(page).toHaveURL(new RegExp(`#/apps/${ids.leaf}/agents/session/${ses.pm}$`));
  await expect(main().getByRole('heading', { name: 'LeafCheck' })).toBeVisible();
  await expect(main().getByRole('tablist', { name: 'Open sessions' }).getByRole('tab')).toHaveCount(1);
  await expect(main().getByRole('tab', { selected: true })).toContainText('Product manager');
  await expectFullWidth();
  await page.waitForTimeout(400);
  await page.screenshot({ path: join(shots, 'session-full-scoped.png') });
  // Esc goes back to the board; the tab stays.
  await page.keyboard.press('Escape');
  await expect(page).toHaveURL(new RegExp(`#/apps/${ids.leaf}/agents$`));
  await expect(main().getByRole('tablist', { name: 'Open sessions' }).getByRole('tab')).toHaveCount(1);

  await sub.getByRole('link', { name: 'Sessions' }).click();
  await expect(page).toHaveURL(new RegExp(`#/apps/${ids.leaf}/agents/sessions`));
  await expect(main().getByRole('heading', { name: 'LeafCheck' })).toBeVisible();
  await expect(sub.getByRole('link', { name: 'Sessions' })).toHaveClass(/font-semibold/);
  await expect(main().getByRole('button', { name: 'All apps' })).toHaveCount(0);
  await expect(main().getByRole('button', { name: 'All 2' })).toBeVisible();
  await expect(main().getByText('Fernly backend plan')).toHaveCount(0);
  await main().getByText('P5 Build · Plant scanner').first().click();
  await expect(page).toHaveURL(new RegExp(`#/apps/${ids.leaf}/agents/session/${ses.dev}$`));
  await expect(main().getByRole('tablist', { name: 'Open sessions' }).getByRole('tab')).toHaveCount(2);
  await expect(main().getByTestId('session-rail').getByText('Result', { exact: true })).toBeVisible();
  // Esc goes back to the list it came from.
  await page.keyboard.press('Escape');
  await expect(page).toHaveURL(new RegExp(`#/apps/${ids.leaf}/agents/sessions$`));
  // New session opens with this app chosen and stays on this app's list.
  await main().getByRole('button', { name: 'New session' }).click();
  await expect(page.getByLabel('App and module')).toHaveValue(ids.leaf);
  await page.keyboard.press('Escape');
  await expect(page).toHaveURL(new RegExp(`#/apps/${ids.leaf}/agents/sessions`));
  await page.waitForTimeout(500);
  await page.screenshot({ path: join(shots, 'app-agents-sessions.png'), fullPage: true });

  // Usage: the Tokens tab is on, the numbers and decisions are this app's only.
  await sub.getByRole('link', { name: 'Usage' }).click();
  await expect(page).toHaveURL(new RegExp(`#/apps/${ids.leaf}/agents/usage`));
  await expect(tabs.getByRole('link', { name: 'Tokens' })).toHaveClass(/font-semibold/);
  await expect(main().getByRole('heading', { name: 'Router decisions' })).toBeVisible();
  await expect(main().getByRole('button', { name: 'All apps' })).toHaveCount(0);
  await expect(main().getByText('Write the PRD').first()).toBeVisible();
  await expect(main().getByText('Fernly backend plan')).toHaveCount(0);
  await page.waitForTimeout(800);
  await page.screenshot({ path: join(shots, 'app-agents-usage.png'), fullPage: true });

  // The Tokens tab of another page lands here too.
  await go(`#/apps/${ids.leaf}/memory`);
  await main().locator('nav').first().getByRole('link', { name: 'Tokens' }).click({ timeout: 30_000 });
  await expect(page).toHaveURL(new RegExp(`#/apps/${ids.leaf}/agents/usage`));
});

test('an app no agent has worked on says so', async () => {
  await go(`#/apps/${ids.empty}/agents`);
  await main().getByRole('tab', { name: 'List' }).click();
  await expect(
    main().getByText('No agents have worked on Pocketly yet. Start one to see it stream here.'),
  ).toBeVisible();
  await page.waitForTimeout(400);
  await page.screenshot({ path: join(shots, 'app-agents-empty.png'), fullPage: true });
  await go(`#/apps/${ids.empty}/agents/sessions`);
  await expect(main().getByText('No agents have worked on Pocketly yet. Start one with New session.')).toBeVisible();
  await go(`#/apps/${ids.empty}/agents/usage`);
  await expect(main().getByText('No agents have used tokens on Pocketly in the last 30 days.')).toBeVisible();
});

test("the global Agents board still lists every app, with each row's app", async () => {
  await go(`#/apps/${ids.leaf}/agents`);
  await main().getByRole('link', { name: "All apps' agents →" }).click();
  await expect(page).toHaveURL(/#\/agents$/);
  await main().getByRole('tab', { name: 'List' }).click();
  await expect(main().getByRole('button', { name: 'All apps' })).toBeVisible();
  await main()
    .getByRole('button', { name: /Done today 3/ })
    .click();
  await expect(main().getByText('Fernly backend plan').first()).toBeVisible();
  await expect(main().getByText('LeafCheck', { exact: true }).first()).toBeVisible();
  await expect(main().getByText('Fernly', { exact: true }).first()).toBeVisible();
  await page.waitForTimeout(400);
  await page.screenshot({ path: join(shots, 'app-agents-global.png'), fullPage: true });
  // Notification-style links to the global sessions list keep working.
  await go('#/agents/sessions');
  await expect(main().getByRole('button', { name: 'All apps' })).toBeVisible();
  await expect(main().getByRole('button', { name: 'All 3' })).toBeVisible();
  await page.waitForTimeout(400);
  await page.screenshot({ path: join(shots, 'app-agents-global-sessions.png') });
});

test('sessions open full screen as tabs: Log, Terminal, Files, close and ?id= links', async () => {
  test.setTimeout(90_000);
  await go('#/agents');
  await expect(page).toHaveURL(/#\/agents$/);
  const strip = main().getByRole('tablist', { name: 'Open sessions' });
  await main().getByRole('tab', { name: 'List' }).click();
  await main()
    .getByRole('button', { name: /Done today 3/ })
    .click();
  await page.waitForTimeout(400);
  await page.screenshot({ path: join(shots, 'agents-board-full.png') });

  // Two sessions opened from the board become two tabs after Live board · Sessions · Model usage.
  await main().locator(`[data-session-row="${ses.arch}"]`).click();
  await expect(page).toHaveURL(new RegExp(`#/agents/session/${ses.arch}$`));
  await main()
    .getByRole('navigation', { name: 'Agents' })
    .getByRole('link', { name: 'Orchestrator', exact: true })
    .click();
  await main()
    .getByRole('button', { name: /Done today 3/ })
    .click();
  await main().locator(`[data-session-row="${ses.dev}"]`).click();
  await expect(page).toHaveURL(new RegExp(`#/agents/session/${ses.dev}$`));
  await expect(strip.getByRole('tab')).toHaveCount(2);
  await expect(strip.getByRole('tab', { selected: true })).toContainText('Plant scanner');

  // Full width, with the header strip's figures and actions, and the rail (open at 1440px).
  await expect(main().getByTestId('session-rail')).toBeVisible();
  for (const b of ['Change model', 'Resume', 'Fork', 'Stop'])
    await expect(main().getByRole('button', { name: b, exact: true })).toBeVisible();
  await expect(main().getByText('Session tokens')).toBeVisible();
  await expectFullWidth();
  await expect(main().locator('[data-log-line]').first()).toBeVisible();
  await page.waitForTimeout(400);
  await page.screenshot({ path: join(shots, 'session-full.png') });

  // Terminal: the shell commands with their output, exit chips and durations.
  await main()
    .getByRole('button', { name: /^Terminal/ })
    .click();
  const term = main().getByTestId('session-terminal');
  await expect(term.locator('[data-terminal-run]')).toHaveCount(3);
  await expect(term.getByText('flutter test test/scanner_test.dart')).toBeVisible();
  await expect(term.getByText('All tests passed!')).toHaveClass(/text-term-green/);
  await expect(term.getByText('failed')).toBeVisible();
  await page.waitForTimeout(300);
  await page.screenshot({ path: join(shots, 'session-full-terminal.png') });

  // Files: written and read, each linking to the app's Workspace.
  await main()
    .getByRole('button', { name: /^Files/ })
    .click();
  const files = main().getByTestId('session-files');
  await expect(files.getByText('Written')).toBeVisible();
  await expect(files.getByRole('link', { name: /lib\/scanner\/camera_controller.dart/ })).toHaveAttribute(
    'href',
    `#/apps/${ids.leaf}/workspace?file=${encodeURIComponent('lib/scanner/camera_controller.dart')}`,
  );
  await page.waitForTimeout(300);
  await page.screenshot({ path: join(shots, 'session-full-files.png') });
  await main().getByRole('button', { name: /^Log/ }).click();

  // Rail closed: the log takes the whole width.
  await main().getByRole('button', { name: 'Details' }).click();
  await expect(main().getByTestId('session-rail')).toHaveCount(0);
  await expectFullWidth();
  await page.screenshot({ path: join(shots, 'session-full-rail-closed.png') });
  await main().getByRole('button', { name: 'Details' }).click();

  // The tabs survive a reload (localStorage, per scope): the app's own Agents page has its own list.
  await page.reload();
  await expect(strip.getByRole('tab')).toHaveCount(2);

  // Closing the active tab goes to its neighbour; middle-click closes too; the last one goes back to the board.
  await strip.getByRole('button', { name: /^Close .*Plant scanner/ }).click();
  await expect(page).toHaveURL(new RegExp(`#/agents/session/${ses.arch}$`));
  await expect(strip.getByRole('tab')).toHaveCount(1);
  await strip.getByRole('tab').first().click({ button: 'middle' });
  await expect(page).toHaveURL(/#\/agents$/);
  await expect(strip).toHaveCount(0);

  // Old ?id= links (notifications, Home, the palette) open the full view.
  await go(`#/agents/sessions?id=${ses.pm}`);
  await expect(page).toHaveURL(new RegExp(`#/agents/session/${ses.pm}$`));
  await expect(strip.getByRole('tab')).toHaveCount(1);
  await go(`#/agents?id=${ses.dev}`);
  await expect(page).toHaveURL(new RegExp(`#/agents/session/${ses.dev}$`));
  await go(`#/apps/${ids.leaf}/agents/sessions?id=${ses.dev}`);
  await expect(page).toHaveURL(new RegExp(`#/apps/${ids.leaf}/agents/session/${ses.dev}$`));
  await expect(main().getByRole('heading', { name: 'LeafCheck' })).toBeVisible();
  // The per-app list is separate from the global one.
  await expect(strip.getByRole('tab')).toHaveCount(2);
});
