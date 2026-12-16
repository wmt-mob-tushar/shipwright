import { mkdirSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type ElectronApplication, _electron as electron, expect, type Page, test } from '@playwright/test';
import { newId, type SessionRow } from '../../../packages/shared/src/index';
import { Store } from '../../../packages/store/src/index';

/**
 * Developer view (temporary): the Docs tab (repo docs/ with index, search, Mermaid, deep links from the map), the
 * architecture map scanned from this repo, the debugger (doctor actions, errors by
 * class with real LeafDoc messages, a session's masked launch, the settings inspector with confirmation) and
 * Instruct. Seeded into a temp SHIPWRIGHT_HOME with no accounts, so no agent or CLI ever runs.
 */
let app: ElectronApplication;
let page: Page;
const shots = join(import.meta.dirname, '__screenshots__', 'actual');
const home = mkdtempSync(join(tmpdir(), 'sw-dev-'));
let sid = '';

test.beforeAll(async () => {
  const store = new Store(join(home, 'shipwright.db'));
  store.setSetting('firstRun.done', true);
  store.setSetting('accounts.unlinked.acc_claude_default', true);
  store.setSetting('accounts.unlinked.acc_codex_default', true);
  const dir = join(home, 'apps', 'leafdoc');
  mkdirSync(dir, { recursive: true });
  const leaf = store.registerApp({ name: 'LeafDoc', path: dir });
  const now = new Date().toISOString();
  const row: SessionRow = {
    id: newId('ses_'),
    appId: leaf.id,
    role: 'design-system',
    task: 'P4 Design · Design system',
    cli: 'claude',
    accountId: 'acc_seed',
    model: 'sonnet',
    effort: 'medium',
    cwd: dir,
    pid: null,
    state: 'ended',
    parentId: null,
    lineage: 'new',
    cliSessionId: null,
    turns: 3,
    freshTokens: 1000,
    cacheReadTokens: 0,
    outputTokens: 200,
    costUsd: 0.12,
    startedAt: now,
    lastEventAt: now,
    transcriptPath: null,
    summary: 'To unblock: open Pencil and keep docs/06-design/app.pen active.',
    command: `MOBPILOT_TOKEN=abc123secret claude -p --session-id 7c1e --model sonnet --permission-mode auto --strict-mcp-config`,
  };
  store.insertSession(row);
  sid = row.id;
  store.setSetting(`session.${sid}.launch`, {
    systemPrompt: 'You are the design-system designer.',
    prompt: 'Design it',
    brief: 'Design it',
    opts: {},
  });
  store.setSetting(`session.${sid}.allow`, ['Bash(flutter:*)']);
  for (const [kind, text] of [
    ['tool', 'mcp__pencil__get_app_state {}'],
    [
      'error',
      'MCP error -32603: failed to connect to running Pencil app: desktop after 3 attempts: transport not connected',
    ],
    ['tool', 'Bash flutter create .'],
    ['error', 'This command requires approval'],
    ['error', 'Permission to use Bash has been denied.'],
    ['tool', 'Read docs/modules.json'],
    ['error', `File does not exist. Note: your current working directory is ${dir}.`],
    ['error', "You've hit your usage limit. Try again at 5:12 PM."],
    ['system', 'doctor: allowed Bash(flutter:*) for this session (inside the app folder)'],
  ] as const)
    store.addLine(sid, kind, text);
  store.event(
    'doctor.action',
    {
      sessionId: sid,
      appId: leaf.id,
      cls: 'permission',
      action: 'allowed',
      text: 'allowed Bash(flutter:*) for this session',
    },
    { appId: leaf.id, subject: sid },
  );
  store.event(
    'doctor.action',
    {
      sessionId: sid,
      appId: leaf.id,
      cls: 'question',
      action: 'needs-you',
      text: 'ended asking you a question without outputs',
    },
    { appId: leaf.id, subject: sid },
  );
  store.setSetting('doctor.enabled', true);
  store.close();

  app = await electron.launch({
    args: [join(import.meta.dirname, '..', 'out', 'main', 'index.js'), `--user-data-dir=${join(home, 'chromium')}`],
    env: { ...process.env, SHIPWRIGHT_HOME: home, SHIPWRIGHT_NO_OS_NOTIFY: '1' },
  });
  page = await app.firstWindow();
  await page.setViewportSize({ width: 1600, height: 1000 });
});
test.afterAll(async () => app?.close());

test('Developer nav item (temporary) opens the architecture map from the real code', async () => {
  const nav = page.getByRole('link', { name: /Developer/ });
  await expect(nav).toBeVisible({ timeout: 30_000 });
  await expect(nav).toContainText('temp');
  await nav.click();
  await expect(page.getByTestId('developer')).toBeVisible();
  await expect(page.getByText('Temporary', { exact: true })).toBeVisible();
  // Docs is the first tab and opens by default.
  await expect(page.getByRole('tab').first()).toHaveText('docs');
  await expect(page.getByRole('tab', { name: 'docs' })).toHaveAttribute('aria-selected', 'true');
  await page.getByRole('tab', { name: 'architecture' }).click();
  const map = page.getByTestId('arch-map');
  await expect(map.locator('[data-node="module:doctor"]')).toBeVisible({ timeout: 20_000 });
  for (const id of ['process:renderer', 'package:sessions', 'cli:claude', 'mcp:pencil', 'table:session_lines'])
    await expect(map.locator(`[data-node="${id}"]`)).toBeVisible();
  await map.locator('[data-node="module:pipeline"]').click();
  const panel = page.getByTestId('node-panel');
  await expect(panel).toContainText('App pipeline');
  await expect(panel).toContainText('pipeline-build.test.ts');
  await expect(panel).toContainText('Used by');
  await page.screenshot({ path: join(shots, 'dev-architecture.png') });
  await panel.getByRole('button', { name: 'apps/desktop/src/main/pipeline.ts' }).click();
  await expect(page.getByText('Read-only')).toBeVisible();
  await expect(page.locator('pre.code-surface')).toContainText('createPipeline');
  await page.screenshot({ path: join(shots, 'dev-file.png') });
  await page.keyboard.press('Escape');
  await map.locator('[data-node="cli:claude"]').click();
  await expect(panel).toContainText(/detected|not installed/);
});

const theme = async (t: 'dark' | 'light') => {
  await page.evaluate((v) => document.documentElement.setAttribute('data-theme', v), t);
  await page.waitForTimeout(400);
};

test('Docs: index, rendered markdown, Mermaid in the theme, search, source links, deep link from the map', async () => {
  await page.getByRole('tab', { name: 'docs' }).click();
  const index = page.getByTestId('docs-index');
  // The architecture set first, then build, research, the rest.
  for (const p of [
    'build/architecture/overview.md',
    'build/architecture/backend.md',
    'build/architecture/frontend.md',
    'build/architecture/tokens.md',
    'build/architecture/flows.md',
    'build/12-tokens-and-cache.md',
    'research/agentic-landscape.md',
  ])
    await expect(index.getByText(p, { exact: true })).toBeVisible({ timeout: 20_000 });
  const body = page.getByTestId('doc-body');
  // Default doc: the overview, with its outline under it in the index.
  await expect(body.locator('h1').first()).toBeVisible();
  await expect(page.getByText('docs/build/architecture/overview.md')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Open in editor' })).toBeVisible();

  // Flows: every ```mermaid fence becomes an SVG drawn in the theme's colours.
  await index.getByText('build/architecture/flows.md', { exact: true }).click();
  const diagram = body.getByTestId('mermaid').first();
  await expect(diagram.locator('[data-rendered] svg')).toBeVisible({ timeout: 30_000 });
  await expect(body.getByText(/Diagram could not be drawn/)).toHaveCount(0);
  await theme('dark');
  await page.screenshot({ path: join(shots, 'dev-docs-dark.png') });
  const darkFill = await diagram.locator('svg').evaluate((svg) => svg.outerHTML.length);
  await theme('light');
  await expect(diagram.locator('[data-rendered] svg')).toBeVisible();
  await page.screenshot({ path: join(shots, 'dev-docs-light.png') });
  expect(darkFill).toBeGreaterThan(500);
  await theme('dark');

  // Search: full text, every word; a hit opens the doc at that section.
  await page.getByLabel('Search docs').fill('pencil guard');
  const hits = page.getByTestId('docs-search-results');
  await expect(hits.getByRole('button').first()).toBeVisible({ timeout: 10_000 });
  await page.screenshot({ path: join(shots, 'dev-docs-search.png') });
  await page.getByLabel('Search docs').fill('');

  // A source path in the docs opens the read-only code viewer.
  await index.getByText('build/architecture/backend.md', { exact: true }).click();
  const src = body.getByRole('button', { name: 'apps/desktop/src/main/pipeline.ts' }).first();
  await src.click();
  await expect(page.locator('pre.code-surface')).toContainText('createPipeline');
  await page.keyboard.press('Escape');

  // Deep link: a map node's "Read about this" opens the doc section that mentions it.
  await page.getByRole('tab', { name: 'architecture' }).click();
  await page.getByTestId('arch-map').locator('[data-node="module:pencilguard"]').click();
  const about = page.getByTestId('read-about');
  await expect(about.getByRole('button').first()).toBeVisible({ timeout: 10_000 });
  const label = ((await about.getByRole('button').first().textContent()) ?? '').split('·')[0]?.trim() ?? '';
  await about.getByRole('button').first().click();
  await expect(page.getByRole('tab', { name: 'docs' })).toHaveAttribute('aria-selected', 'true');
  await expect(body.getByRole('heading', { name: label, exact: true }).first()).toBeInViewport({ timeout: 10_000 });
  await page.screenshot({ path: join(shots, 'dev-docs-deeplink.png') });
});

test('Debugger: doctor actions, errors by class, masked launch, settings with confirmation', async () => {
  await page.getByRole('tab', { name: 'debugger' }).click();
  const events = page.getByTestId('doctor-events');
  await expect(events).toContainText('allowed Bash(flutter:*) for this session');
  const classes = page.getByTestId('error-classes');
  for (const c of ['permission', 'pencil', 'path', 'handled']) await expect(classes).toContainText(c);
  await classes.getByRole('button', { name: /permission/ }).click();
  await page.getByRole('button', { name: /This command requires approval/ }).click();
  const launch = page.getByTestId('launch');
  await expect(launch).toContainText('MOBPILOT_TOKEN=••••');
  await expect(launch).not.toContainText('abc123secret');
  await expect(launch).toContainText('doctor allow Bash(flutter:*)');
  await expect(launch).toContainText('You are the design-system designer.');
  await page.screenshot({ path: join(shots, 'dev-debugger.png'), fullPage: true });

  const table = page.getByTestId('settings-table');
  await expect(table).toContainText('doctor.enabled');
  await page.getByLabel('Settings prefix').fill('dev.');
  await page.getByRole('button', { name: 'New key' }).click();
  await page.getByLabel('Key').fill('dev.e2e.flag');
  await page.getByLabel('Value').fill('{"on": true}');
  await page.getByRole('button', { name: 'Review' }).click();
  await expect(page.getByText('Write dev.e2e.flag?')).toBeVisible();
  await page.screenshot({ path: join(shots, 'dev-settings-confirm.png') });
  await page.getByRole('button', { name: 'Yes, write it' }).click();
  await expect(table).toContainText('dev.e2e.flag');
});

test('Instruct asks about the selected node in a read-only session', async () => {
  await page.getByRole('tab', { name: 'instruct' }).click();
  await page.getByLabel('Node').selectOption('module:doctor');
  await page.getByLabel('Instruction').fill('When does the doctor pause a session?');
  await expect(page.getByText(/permission mode/)).toBeVisible();
  await page.getByRole('button', { name: /Ask \(no edits\)/ }).click();
  // No account is linked in this test home: the session can't start and says why (nothing paid runs).
  await expect(page.getByText(/No account can run "architect"/)).toBeVisible({ timeout: 10_000 });
  await page.screenshot({ path: join(shots, 'dev-instruct.png') });
});
