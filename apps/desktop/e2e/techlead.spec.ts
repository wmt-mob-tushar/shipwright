import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type ElectronApplication, _electron as electron, expect, type Page, test } from '@playwright/test';
import { Store } from '../../../packages/store/src/index';

/**
 * The tech lead and the phase audits on the renderer: the Tech lead card on the Pipeline and the Build plan (system
 * design, consistency audit, freeze, library notes, module decisions), one audit chip per phase audit with its
 * verdict, and the Crew screen as a team (squads, mascots, remits, what each role audits; Context7 controls).
 * Pipeline state is seeded the way the engine stores it; the app is on hold, so nothing starts. Temp SHIPWRIGHT_HOME,
 * temp HOME, own --user-data-dir. Screenshots dark and light.
 */
let app: ElectronApplication;
let page: Page;
const shots = join(import.meta.dirname, '__screenshots__', 'actual');
const home = mkdtempSync(join(tmpdir(), 'sw-e2e-tl-'));
const userHome = mkdtempSync(join(tmpdir(), 'sw-home-'));
const appsDir = mkdtempSync(join(tmpdir(), 'sw-apps-'));
let appId = '';

const files: Record<string, string> = {
  'docs/00-intake.md':
    '---\nstatus: approved\nowner: you\n---\n# LeafCheck · intake\n\n**Idea.** Plant care reminders.\n',
  'docs/02-research/verdict.json': JSON.stringify({
    verdict: 'go',
    score: 7.6,
    competitors: [{ app: 'Planta' }, { app: 'Greg' }],
    claimsChecked: [{ status: 'verified' }, { status: 'verified' }],
  }),
  'docs/03-prd.md': '# PRD\n',
  'docs/04-architecture.md': '# Architecture\n',
  'docs/04-architecture/system-design.md': '# System design\n## 4. Interfaces frozen for Build\n- SessionRepo\n',
  'docs/04-architecture/consistency.json': JSON.stringify({
    verdict: 'changes',
    issues: [
      { role: 'architect', severity: 'blocking', issue: 'garden and reminders depend on each other', fix: 'Split' },
      { role: 'pm', severity: 'minor', issue: 'Persona name differs between PRD and modules', fix: 'Use "Asha"' },
    ],
  }),
  'docs/04-architecture/interfaces.md': '# Interface freeze\n',
  'docs/05-modules/auth.md': '---\nid: auth\ndepends: []\n---\n# auth\n',
  'docs/05-modules/garden.md': '---\nid: garden\ndepends: [auth]\n---\n# garden\n',
  'docs/06-design/review.md': '# Review\nauth: ready\ngarden: needs work, empty state missing\n',
  'docs/08-reviews/auth.json': '{"verdict":"pass","issues":[]}',
  'docs/09-security.md': '# Security\n',
  '.shipwright/libdocs/go_router@14.2.0.md': '# go_router\n',
  '.shipwright/libdocs/flutter_riverpod@3.0.1.md': '# riverpod\n',
};

test.beforeAll(async () => {
  const dir = join(appsDir, 'leafcheck');
  for (const [rel, text] of Object.entries(files)) {
    mkdirSync(join(dir, rel, '..'), { recursive: true });
    writeFileSync(join(dir, rel), text);
  }
  const store = new Store(join(home, 'shipwright.db'));
  store.setSetting('firstRun.done', true);
  store.setSetting('startup.check', false);
  store.setSetting('accounts.unlinked.acc_claude_default', true);
  store.setSetting('accounts.unlinked.acc_codex_default', true);
  store.setSetting('apps.parentDir', appsDir);
  appId = store.registerApp({ name: 'LeafCheck', path: dir, color: '#2F9E6B' }).id;
  store.setSetting(`app.${appId}.hold`, true);
  const at = '2026-12-09T10:00:00.000Z';
  const done = { attempt: 1, comment: null, startedAt: at, steps: {}, needId: null };
  store.setSetting(`app.${appId}.pipeline`, {
    P2: { ...done, status: 'approved', gate: { decision: 'approved', at, comment: null, commit: null } },
    P3: {
      ...done,
      status: 'approved',
      redo: { 'tech-lead:rounds': 1 },
      gate: { decision: 'approved', at, comment: null, commit: null },
    },
    P4: { ...done, status: 'approved', gate: { decision: 'approved', at, comment: null, commit: null } },
    P5: {
      ...done,
      status: 'running',
      gate: null,
      lanes: {
        auth: {
          strikes: 3,
          failures: ['error: token refresh race', 'error: token refresh race', 'error: token refresh race'],
          debugger: true,
          model: 'opus',
          decisions: [
            {
              module: 'auth',
              kind: 'strikes',
              decision: 'reassign',
              guidance: 'Root cause is the token refresh race in SessionRepo',
              model: 'opus',
              at: '2026-12-09T11:00:00.000Z',
            },
          ],
        },
        garden: {
          strikes: 0,
          failures: [],
          lead: { kind: 'escalation', round: 1, text: 'The review escalated: a new SessionRepo method' },
        },
      },
    },
  });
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

test('Pipeline: the Tech lead card shows its audit and decisions, and every phase shows its audit verdicts', async () => {
  await go(`#/apps/${appId}`);
  const card = page.getByTestId('tech-lead-card');
  await expect(card).toBeVisible({ timeout: 20_000 });
  await expect(card).toContainText('system-design.md');
  await expect(card).toContainText('changes · 1 blocking, 1 minor · 1 redo round');
  await expect(card).toContainText('interfaces.md');
  await expect(card).toContainText('go_router@14.2.0');
  const decisions = card.getByTestId('tech-lead-decisions');
  await expect(decisions).toContainText('Reassign model → opus');
  await expect(decisions).toContainText('review escalation: deciding');
  await expect(page.getByTestId('audit-market')).toHaveAttribute('data-verdict', 'pass');
  await expect(page.getByTestId('audit-consistency')).toHaveAttribute('data-verdict', 'fail');
  await expect(page.getByTestId('audit-design')).toHaveAttribute('data-verdict', 'warn');
  await expect(page.getByTestId('audit-code')).toHaveAttribute('data-verdict', 'pass');
  await expect(page.getByTestId('audit-security')).toHaveAttribute('data-verdict', 'pass');
  for (const t of ['dark', 'light'] as const) {
    await theme(t);
    await page.screenshot({ path: join(shots, `techlead-pipeline-${t}.png`) });
  }
});

test('Build plan: the Tech lead card in the rail', async () => {
  await go(`#/apps/${appId}/plan`);
  const card = page.getByTestId('tech-lead-card');
  await expect(card).toBeVisible({ timeout: 20_000 });
  await expect(card).toContainText('Reassign model → opus');
  for (const t of ['dark', 'light'] as const) {
    await theme(t);
    await card.scrollIntoViewIfNeeded();
    await page.screenshot({ path: join(shots, `techlead-buildplan-${t}.png`) });
  }
});

test('Crew reads like a team: squads, mascots, remits and audits; Context7 controls', async () => {
  await go('#/settings/crew');
  for (const s of [
    'Market analysts',
    'Tech leadership',
    'Design',
    'Dev',
    'QA',
    'Security',
    'DevOps',
    'Store',
    'SEO / ASO',
  ])
    await expect(page.getByTestId(`squad-${s}`)).toBeVisible({ timeout: 20_000 });
  await page.getByTestId('squad-Tech leadership').getByText('Tech lead: system design').click();
  await expect(page.getByTestId('crew-remit')).toContainText('Owns technical direction');
  await expect(page.getByTestId('crew-audits')).toContainText('Plan consistency audit');
  await expect(page.getByTestId('context7-controls')).toBeVisible();
  for (const t of ['dark', 'light'] as const) {
    await theme(t);
    await page.screenshot({ path: join(shots, `techlead-crew-${t}.png`) });
  }
});
