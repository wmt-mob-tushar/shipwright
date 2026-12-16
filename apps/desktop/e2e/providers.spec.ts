import { mkdtempSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type ElectronApplication, _electron as electron, expect, type Page, test } from '@playwright/test';
import { type Account, newId, type SessionRow } from '../../../packages/shared/src/index';
import { Store } from '../../../packages/store/src/index';

/**
 * Settings › Providers (frames etsqD dark / W5ubWy light) and the startup check. Apps, accounts, sessions,
 * limits, cache hits and a waiting decision are seeded into a temp SHIPWRIGHT_HOME, so every number on the
 * page comes from stored activity and no agent or paid CLI ever runs. The startup check only runs read-only
 * `--version` / device-list commands, and is skipped as soon as it has printed.
 */
let app: ElectronApplication;
let page: Page;
const shots = join(import.meta.dirname, '__screenshots__', 'actual');
const home = mkdtempSync(join(tmpdir(), 'sw-e2e-'));
const appsDir = mkdtempSync(join(tmpdir(), 'sw-apps-'));

const ago = (min: number) => new Date(Date.now() - min * 60_000).toISOString();

/**
 * A fake local Ollama (GET /api/tags, POST /v1/chat/completions) so "Detected locally" and Test run against
 * something real without a model on this machine. The other local servers point at a closed port.
 */
let fakeOllama: Server;
const ollamaHits: string[] = [];
async function startFakeOllama(): Promise<number> {
  fakeOllama = createServer((req, res) => {
    ollamaHits.push(`${req.method} ${req.url}`);
    res.setHeader('content-type', 'application/json');
    if (req.method === 'GET' && req.url === '/api/tags')
      res.end(JSON.stringify({ models: [{ name: 'qwen3-coder:30b' }, { name: 'llama3.2:3b' }] }));
    else if (req.method === 'POST' && req.url === '/v1/chat/completions') {
      let body = '';
      req.on('data', (c) => {
        body += c;
      });
      req.on('end', () => {
        const max = JSON.parse(body || '{}').max_tokens;
        res.end(JSON.stringify({ choices: [{ message: { content: max <= 10 ? 'OK' : 'too long' } }] }));
      });
    } else {
      res.statusCode = 404;
      res.end('{}');
    }
  });
  await new Promise<void>((r) => fakeOllama.listen(0, '127.0.0.1', r));
  return (fakeOllama.address() as AddressInfo).port;
}

const account = (id: string, kind: Account['kind'], label: string, extra: Partial<Account> = {}): Account => ({
  id,
  kind,
  label,
  owner: 'you',
  configDir: null,
  // Keys are seeded without a keychain name: the test never writes to this machine's keychain.
  keyName: null,
  plan: null,
  health: 'healthy',
  coolingUntil: null,
  reservePct: 0,
  slotsMax: 4,
  monthCapUsd: null,
  ...extra,
});

test.beforeAll(async () => {
  const store = new Store(join(home, 'shipwright.db'));
  store.setSetting('firstRun.done', true);
  store.setSetting('accounts.unlinked.acc_claude_default', true);
  store.setSetting('accounts.unlinked.acc_codex_default', true);
  store.setSetting('apps.parentDir', appsDir);
  store.setSetting('startup.check', true);
  // Only quick checks: the slow one (flutter) is skipped like a person would.
  store.setSetting('startup.skipped', ['flutter']);

  const apps = [
    store.registerApp({ name: 'PantryPal', path: join(appsDir, 'pantrypal'), color: '#D23B2E' }),
    store.registerApp({ name: 'FitStreak', path: join(appsDir, 'fitstreak'), color: '#2A5BD7' }),
    store.registerApp({ name: 'QuickInvoice', path: join(appsDir, 'quickinvoice'), color: '#C98200' }),
    store.registerApp({ name: 'PetPal', path: join(appsDir, 'petpal'), color: '#178A4C' }),
  ];
  for (const a of apps) store.setSetting(`app.${a.id}.discovery`, false);

  store.upsertAccount(account('acc_max', 'claude_login', 'Claude Max'));
  store.upsertAccount(account('acc_keya', 'anthropic_key', 'Anthropic key A', { monthCapUsd: 60 }));
  store.upsertAccount(account('acc_keyb', 'anthropic_key', 'Anthropic key B', { monthCapUsd: 40 }));
  store.upsertAccount(account('acc_oai', 'openai_key', 'OpenAI key', { monthCapUsd: 30 }));
  store.setUsage({ accountId: 'acc_max', window: '5h', usedPct: 82, resetsAt: null, source: 'seed', readAt: ago(1) });
  store.setChain('mobile-dev', [
    { accountId: 'acc_max', model: 'opus' },
    { accountId: 'acc_keya', model: 'sonnet' },
    { accountId: 'acc_keyb', model: 'sonnet' },
  ]);
  store.setChain('qa-tests', [
    { accountId: 'acc_max', model: 'sonnet' },
    { accountId: 'acc_oai', model: 'gpt-6.2-sol' },
  ]);

  const mk = (
    appIdx: number,
    role: string,
    task: string,
    accountId: string,
    model: string,
    min: number,
    state: SessionRow['state'],
    ftMs: number | null,
    extra: Partial<SessionRow> = {},
  ) => {
    const id = newId('ses_');
    store.insertSession({
      id,
      appId: apps[appIdx]!.id,
      role,
      task,
      cli: model.startsWith('gpt') ? 'codex' : 'claude',
      accountId,
      model,
      effort: 'medium',
      cwd: appsDir,
      pid: null,
      state,
      parentId: null,
      lineage: 'new',
      cliSessionId: null,
      turns: 4,
      freshTokens: 2400 + min * 30,
      cacheReadTokens: 12_000 + min * 100,
      outputTokens: 900,
      costUsd: 0.12,
      startedAt: ago(min),
      lastEventAt: ago(Math.max(0, min - 2)),
      transcriptPath: null,
      summary: null,
      command: '',
      ...extra,
    });
    if (ftMs != null) store.db.prepare('UPDATE sessions SET first_token_ms = ? WHERE id = ?').run(ftMs, id);
    // Launched a few tens of ms after it was queued (the router p50).
    const seq = store.event('session.started', {}, { subject: id });
    store.db
      .prepare('UPDATE events SET at = ? WHERE seq = ?')
      .run(new Date(Date.parse(ago(min)) + 30 + (min % 5) * 4).toISOString(), seq);
    return id;
  };
  const plan: [number, string, string, string, string, number][] = [
    [0, 'mobile-dev', 'P5 Build · Pantry list', 'acc_max', 'opus', 3],
    [0, 'mobile-dev', 'P5 Build · Barcode scan', 'acc_max', 'sonnet', 7],
    [0, 'qa-tests', 'P5 Build · Widget tests', 'acc_oai', 'gpt-6.2-sol', 9],
    [0, 'mobile-dev', 'P5 Build · Expiry alerts', 'acc_keya', 'sonnet', 14],
    [0, 'qa-tests', 'P5 Build · Golden tests', 'acc_max', 'sonnet', 18],
    [1, 'screens', 'P4 Design · Workout screens', 'acc_max', 'opus', 11],
    [1, 'screens', 'P4 Design · Streak card', 'acc_keya', 'sonnet', 25],
    [1, 'mobile-dev', 'P4 Design · Prototype', 'acc_max', 'sonnet', 31],
    [2, 'pm', 'P2 Research · Pricing', 'acc_max', 'opus', 22],
    [2, 'analyst-a', 'P2 Research · Market', 'acc_keya', 'sonnet', 40],
    [3, 'marketing', 'P6 Release · Store copy', 'acc_oai', 'gpt-6.2-sol', 35],
    [3, 'devops', 'P6 Release · CI lane', 'acc_max', 'sonnet', 48],
  ];
  for (const [i, [a, role, task, acc, model, min]] of plan.entries())
    mk(a, role, task, acc, model, min, 'ended', 600 + i * 70);
  mk(0, 'qa-tests', 'P5 Build · Device run', 'acc_oai', 'gpt-6.1-terra', 44, 'failed', null);
  // Key B hit its limit; the router retried the request on key A (a handoff). Nothing is seeded running or
  // waiting: the session manager would resume those at start, and this spec must never start a CLI.
  const limited = mk(0, 'backend-dev', 'P5 Build · Supabase sync', 'acc_keyb', 'sonnet', 6, 'ended', 1100);
  store.event('session.limited', {}, { subject: limited });
  mk(0, 'backend-dev', 'P5 Build · Supabase sync', 'acc_keya', 'sonnet', 5, 'ended', 800, {
    parentId: limited,
    lineage: 'handoff',
  });
  store.setAccountHealth('acc_keyb', 'cooling', new Date(Date.now() + 5 * 60_000).toISOString(), 1);
  // Free & local: a Groq free tier (no key in the keychain: the test never writes there) that ran one triage
  // session today, and the fake Ollama for detection.
  store.upsertAccount(account('acc_free_groq', 'free_key', 'Groq', { plan: 'groq', slotsMax: 1 }));
  mk(2, 'triage', 'Notes · Daily summary', 'acc_free_groq', 'free:groq/openai/gpt-oss-120b', 16, 'ended', 400, {
    cli: 'opencode',
    costUsd: 0,
  });
  const port = await startFakeOllama();
  store.setSetting('free.ollama.baseUrl', `http://127.0.0.1:${port}/v1`);
  for (const id of ['lmstudio', 'llamacpp', 'vllm']) store.setSetting(`free.${id}.baseUrl`, 'http://127.0.0.1:9/v1');
  // Older traffic for the 24-hour grid.
  for (const h of [3, 5, 8, 12, 16, 20])
    mk(h % 4, 'mobile-dev', 'P5 Build · Earlier work', 'acc_max', 'sonnet', h * 60, 'ended', 900);
  // A step served from the cache, and a task waiting for capacity.
  store.event(
    'pipeline.step_cached',
    { step: 'p5.flutter-dev', sessionId: null, tokens: 18_200 },
    { appId: apps[0]!.id },
  );
  store.recordDecision(
    {
      role: 'qa-device',
      task: 'P5 Build · Device run',
      appId: apps[0]!.id,
      picked: null,
      waitUntil: null,
      reasons: [{ factor: 'blocked', text: 'ChatGPT plan · GPT-6.1 Terra: not connected' }],
      runnersUp: [],
    },
    'wait',
  );
  store.close();

  app = await electron.launch({
    args: [join(import.meta.dirname, '..', 'out', 'main', 'index.js'), `--user-data-dir=${join(home, 'chromium')}`],
    env: { ...process.env, SHIPWRIGHT_HOME: home, SHIPWRIGHT_APPS_DIR: appsDir, SHIPWRIGHT_NO_OS_NOTIFY: '1' },
  });
  page = await app.firstWindow();
  await page.setViewportSize({ width: 1440, height: 1590 });
});
test.afterAll(async () => {
  await app?.close();
  fakeOllama?.close();
});

const main = () => page.locator('main');
const go = async (hash: string) => {
  await page.evaluate((h) => {
    window.location.hash = h;
  }, hash);
};
const theme = async (t: 'dark' | 'light') => {
  await page.evaluate((v) => {
    document.documentElement.setAttribute('data-theme', v);
  }, t);
  await page.waitForTimeout(300);
};

test('the startup check streams each provider and tool, and can be skipped', async () => {
  test.setTimeout(120_000);
  await expect(page).toHaveURL(/#\/startup$/, { timeout: 30_000 });
  // Connector rows in the first-run layout; the raw log sits folded underneath.
  await expect(main().getByTestId('startup-row-claude')).toBeVisible({ timeout: 30_000 });
  await expect(main().getByTestId('startup-row-login:acc_max')).toContainText('Claude Max', { timeout: 30_000 });
  await page.waitForTimeout(400);
  await page.screenshot({ path: join(shots, 'startup-check.png') });
  await main().getByText('Connection log').click();
  const term = main().getByTestId('startup-terminal');
  await expect(term).toBeVisible();
  // CLIs and logins come first; the seeded plan login is checked by its label (no email is ever printed).
  await expect(term.getByTestId('startup-line-claude')).toBeVisible({ timeout: 30_000 });
  await expect(term.getByTestId('startup-line-login:acc_max')).toContainText('Claude Max', { timeout: 30_000 });
  await expect(term.getByText('── CLIs')).toBeVisible();
  await page.screenshot({ path: join(shots, 'startup-check-log.png') });
  // Skip goes straight on; the check does not open again in this launch.
  await main().getByRole('button', { name: 'Skip for now' }).click();
  await expect(page).not.toHaveURL(/#\/startup$/);
  await go('#/');
  await page.waitForTimeout(500);
  await expect(page).not.toHaveURL(/#\/startup$/);
});

test('Providers shows every provider, the live flow, requests and 24-hour health from real data', async () => {
  test.setTimeout(90_000);
  await go('#/settings/providers');
  await expect(main().getByRole('heading', { name: 'Providers' })).toBeVisible({ timeout: 30_000 });

  const pills = main().getByTestId('provider-pills');
  await expect(pills.getByText('4 connected')).toBeVisible();
  await expect(pills.getByText('3 healthy')).toBeVisible();
  await expect(pills.getByText('1 cooling down')).toBeVisible();
  await expect(pills.getByText(/router \d+ ms p50/)).toBeVisible();

  // Flow: apps → teams → router → providers, with per-hour rates from the last 60 minutes.
  const flow = main().getByTestId('routing-flow');
  for (const t of ['PantryPal', 'FitStreak', 'QuickInvoice', 'PetPal', 'Mobile', 'QA', 'Design', 'Shipwright router'])
    await expect(flow.getByText(t, { exact: true }).first()).toBeVisible();
  await expect(flow.getByTestId('flow-provider-acc_max')).toContainText('/h');
  await expect(flow.getByTestId('flow-provider-acc_keyb')).toContainText('cooling');
  // Nothing runs in this spec, so no live route moves; the router says so.
  await expect(flow).toContainText('nothing running now');
  await expect(flow.getByTestId('live-route')).toHaveCount(0);

  // Cards: Claude Max's 5-hour window, key B cooling with its retry time, key A's budget.
  const max = main().getByTestId('provider-card-acc_max');
  await expect(max).toContainText('5-hour window');
  await expect(max).toContainText('82%');
  await expect(max).toContainText('priority 1');
  await expect(max).toContainText('first token');
  await expect(main().getByTestId('provider-card-acc_keyb')).toContainText(/Cooling down · retry in \d+ (s|min)/);
  await expect(main().getByTestId('provider-card-acc_keya')).toContainText('of $60');
  // A plan that is not set up is listed honestly.
  await expect(main().getByTestId('provider-card-slot:codex_login')).toContainText('Not connected');

  // Live requests: the limit that was retried on another key, the cache hit and the waiting task.
  const rows = main().getByTestId('request-row');
  await expect(rows.filter({ hasText: '429 → retried' })).toHaveCount(1);
  await expect(rows.filter({ hasText: 'Anthropic key B → Anthropic key A' })).toHaveCount(1);
  await expect(rows.filter({ hasText: 'cache hit' })).toHaveCount(1);
  await expect(rows.filter({ hasText: 'no provider → waiting' })).toHaveCount(1);

  const grid = main().getByTestId('health-grid');
  await expect(grid.getByText('Claude Max')).toBeVisible();
  expect(await grid.locator('.bg-qa').count()).toBeGreaterThan(4);

  // Tall window for the full-page shots (main scrolls inside the shell).
  await page.setViewportSize({ width: 1440, height: 2500 });
  await theme('dark');
  await page.screenshot({ path: join(shots, 'providers-dark.png'), fullPage: true });
  await theme('light');
  await page.screenshot({ path: join(shots, 'providers-light.png'), fullPage: true });
  await theme('dark');

  // The page header sticks under the top bar while the page scrolls, at 1440×900 and 1280×800, in both themes;
  // the live request log scrolls on its own with its column heads pinned.
  for (const [w, h] of [
    [1440, 900],
    [1280, 800],
  ] as const) {
    await page.setViewportSize({ width: w, height: h });
    for (const t of ['dark', 'light'] as const) {
      await theme(t);
      await main().evaluate((m) => m.scrollTo({ top: 900 }));
      await page.waitForTimeout(250);
      const gap = await page.evaluate(() => {
        const m = document.querySelector('main')!;
        const head = m.querySelector('[class*="sticky"]')!;
        return Math.round(head.getBoundingClientRect().top - m.getBoundingClientRect().top);
      });
      expect(gap).toBe(0);
      await expect(main().getByRole('heading', { name: 'Providers' })).toBeInViewport();
      await page.screenshot({ path: join(shots, `providers-scrolled-${w}-${t}.png`) });
      await main().evaluate((m) => m.scrollTo({ top: 0 }));
    }
  }
  const log = main().getByTestId('live-requests-scroll');
  expect(await log.evaluate((el) => getComputedStyle(el).overflowY)).toBe('auto');
  await theme('dark');
  await page.setViewportSize({ width: 1440, height: 1590 });

  // Turning a provider off pauses its account; on again resumes it.
  await max.getByRole('switch', { name: 'Claude Max on' }).click();
  await expect(max).toContainText('Off · paused');
  await max.getByRole('switch', { name: 'Claude Max on' }).click();
  await expect(max).toContainText('Healthy');
});

test('Free & local: free tiers with limits and data-use notes, a detected local Ollama, Test and the policy', async () => {
  test.setTimeout(90_000);
  await go('#/settings/providers');
  const panel = main().getByTestId('free-local');
  await expect(panel).toBeVisible({ timeout: 30_000 });
  // Free accounts live here, not among the plan cards (the pills above still count 4).
  await expect(main().getByTestId('provider-pills').getByText('4 connected')).toBeVisible();

  const groq = panel.getByTestId('free-card-groq');
  await expect(groq).toContainText('Free tier');
  await expect(groq).toContainText('Connected');
  await expect(groq).toContainText('1,000 req/day');
  await expect(panel.getByTestId('free-usage-groq')).toContainText(/^4 \/ 1000 req/);
  // The Gemini free tier says prompts may be used to improve Google's products; Cerebras is a trial.
  await expect(panel.getByTestId('free-datause-gemini')).toContainText(/improve/);
  await expect(panel.getByTestId('free-card-cerebras')).toContainText('Trial');
  await expect(panel.getByTestId('free-card-gemini').getByRole('link', { name: /Get a key/ })).toHaveAttribute(
    'href',
    'https://aistudio.google.com/apikey',
  );
  // The triage session on Groq is priced at the same tier on Claude's API.
  await expect(panel.getByTestId('free-saved')).toContainText(/\$0\.\d\d saved by free providers/);
  expect(await panel.getByTestId('free-saved').textContent()).not.toContain('$0.00');

  // Local Ollama found through /api/tags; using it makes an account, Test sends one ≤10-token request.
  const ollama = panel.getByTestId('free-card-ollama');
  await expect(ollama).toContainText('Detected locally · 2 models');
  await expect(ollama).toContainText('qwen3-coder:30b');
  await expect(ollama).toContainText('Local');
  await expect(panel.getByTestId('free-card-lmstudio')).toContainText('Not running');
  await ollama.getByRole('button', { name: 'Use for free tier' }).click();
  await expect(ollama).toContainText('Connected');
  await ollama.getByRole('button', { name: 'Test Ollama' }).click();
  await expect(panel.getByTestId('free-test-ollama')).toContainText('OK · ');
  await expect(panel.getByTestId('free-test-ollama')).toContainText('qwen3-coder:30b: “OK”');
  expect(ollamaHits).toContain('POST /v1/chat/completions');
  expect(ollamaHits.every((h) => h === 'GET /api/tags' || h === 'POST /v1/chat/completions')).toBe(true);

  // Policy: off by default; on, light roles use free first while build roles stay on the plan unless opted in.
  const use = panel.getByRole('switch', { name: 'Use free providers' });
  await expect(use).toHaveAttribute('aria-checked', 'false');
  await use.click();
  await expect(use).toHaveAttribute('aria-checked', 'true');
  const roles = panel.getByTestId('free-roles');
  await expect(roles.getByRole('switch', { name: 'Free for Triage, board, notes' })).toHaveAttribute(
    'aria-checked',
    'true',
  );
  const dev = roles.getByRole('switch', { name: 'Free for Flutter developer' });
  await expect(dev).toHaveAttribute('aria-checked', 'false');
  await dev.click();
  await expect(dev).toHaveAttribute('aria-checked', 'true');
  await expect(roles.getByText('Flutter developer').locator('..')).toContainText('overflow only');

  // Tall enough that the whole panel shows below the sticky page header (nothing scrolls under it).
  await page.setViewportSize({ width: 1440, height: 3200 });
  await main().evaluate((m) => m.scrollTo({ top: 0 }));
  await theme('dark');
  await panel.screenshot({ path: join(shots, 'providers-free-dark.png') });
  await theme('light');
  await panel.screenshot({ path: join(shots, 'providers-free-light.png') });
  await theme('dark');
  await page.setViewportSize({ width: 1440, height: 1590 });

  // Harnesses shows the same group (compact: no per-role list).
  await go('#/settings/harnesses');
  const compact = main().getByTestId('free-local');
  await expect(compact).toBeVisible({ timeout: 30_000 });
  await expect(compact.getByTestId('free-card-ollama')).toContainText('Connected');
  await expect(compact.getByTestId('free-roles')).toHaveCount(0);
});
