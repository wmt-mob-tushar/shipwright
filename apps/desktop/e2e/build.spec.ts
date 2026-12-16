import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { deflateSync } from 'node:zlib';
import { type ElectronApplication, _electron as electron, expect, type Page, test } from '@playwright/test';
import { newId, type SessionRow } from '../../../packages/shared/src/index';
import { Store } from '../../../packages/store/src/index';

/**
 * P4 Design and P5 Build on the renderer: the Design tab's G4 bar, the Pipeline's module lanes (stage chips,
 * strikes, the debugger, a blocked module, a script's log), the G5 sign-off card reached from its notification,
 * and the "Built and tested" banner. Pipeline state is seeded into a temp SHIPWRIGHT_HOME the way the engine
 * stores it (setting `app.<id>.pipeline`), with ended sessions, so no agent or CLI ever runs.
 */
let app: ElectronApplication;
let page: Page;
const shots = join(import.meta.dirname, '__screenshots__', 'actual');
const home = mkdtempSync(join(tmpdir(), 'sw-e2e-'));
const appsDir = mkdtempSync(join(tmpdir(), 'sw-apps-'));
const ids = { fernly: '', splitnest: '', pocketly: '' };

// ---------- a small PNG painter for the design fixtures ----------

type RGB = [number, number, number];
const CRC = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();
const crc32 = (b: Buffer) => {
  let c = 0xffffffff;
  for (const x of b) c = CRC[(c ^ x) & 0xff]! ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
};
const chunk = (type: string, data: Buffer) => {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, crc]);
};
function phone(accent: RGB, state: string, w = 390, h = 844): Buffer {
  const px = Buffer.alloc(w * h * 3);
  const rect = (x: number, y: number, rw: number, rh: number, c: RGB) => {
    for (let yy = Math.max(0, y); yy < Math.min(h, y + rh); yy++)
      for (let xx = Math.max(0, x); xx < Math.min(w, x + rw); xx++) px.set(c, (yy * w + xx) * 3);
  };
  rect(0, 0, w, h, [250, 249, 246]);
  rect(24, 64, 160, 22, [23, 23, 27]);
  if (state === 'empty') {
    rect(w / 2 - 60, 300, 120, 120, accent);
    rect(w / 2 - 110, 450, 220, 18, [23, 23, 27]);
  } else if (state === 'loading') {
    for (let i = 0; i < 5; i++) rect(24, 120 + i * 116, w - 48, 100, [238, 237, 231]);
  } else {
    if (state === 'error') rect(16, 112, w - 32, 64, [251, 231, 228]);
    rect(24, 196, w - 48, 168, accent);
    for (let i = 0; i < 3; i++) rect(24, 392 + i * 96, w - 48, 80, [255, 255, 255]);
  }
  rect(0, h - 84, w, 84, [255, 255, 255]);
  const raw = Buffer.alloc((w * 3 + 1) * h);
  for (let y = 0; y < h; y++) px.copy(raw, y * (w * 3 + 1) + 1, y * w * 3, (y + 1) * w * 3);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8;
  ihdr[9] = 2;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

// ---------- seeding ----------

const ago = (min: number) => new Date(Date.now() - min * 60_000).toISOString();
const write = (root: string, rel: string, text: string | Buffer) => {
  mkdirSync(dirname(join(root, rel)), { recursive: true });
  writeFileSync(join(root, rel), text);
};
const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', ['-c', 'user.name=Seed', '-c', 'user.email=seed@localhost', ...args], { cwd, stdio: 'pipe' });

/** An app folder with an intake and modules (`<nn>-<id>.md` so lanes come in build order), as a git repo. */
function seedApp(store: Store, name: string, idea: string, modules: [string, string[]][], color: string) {
  const dir = join(appsDir, name.toLowerCase());
  write(
    dir,
    'docs/00-intake.md',
    `---\nstatus: done\nplatforms: [android, ios]\n---\n# ${name}\n\n**Idea.** ${idea}\n`,
  );
  write(dir, 'docs/03-prd.md', `---\nstatus: done\nowner: pm\n---\n# ${name} PRD\n`);
  for (const [i, [m, deps]] of modules.entries())
    write(
      dir,
      `docs/05-modules/${String(i + 1).padStart(2, '0')}-${m}.md`,
      `---\nid: ${m}\ndepends: [${deps.join(', ')}]\nstatus: done\nowner: architect\n---\n# ${m}\n`,
    );
  write(dir, '.gitignore', '.shipwright/\n');
  git(dir, 'init', '-q', '-b', 'main');
  git(dir, 'add', '-A');
  git(dir, 'commit', '-q', '-m', 'seed');
  const a = store.registerApp({ name, path: dir, color });
  store.setSetting(`app.${a.id}.stack`, {
    mobile: 'flutter',
    backend: 'supabase',
    web: null,
    flutterState: 'riverpod',
  });
  store.setSetting(`app.${a.id}.discovery`, false);
  return { id: a.id, dir };
}

/** An agent session as the engine would have left it (task "<phase> <title>"). */
function session(
  store: Store,
  appId: string,
  o: { role: string; task: string; cwd: string; model?: string; min: number; usd: number; state?: string; ago: number },
) {
  const row: SessionRow = {
    id: newId('ses_'),
    appId,
    role: o.role,
    task: o.task,
    cli: o.model?.startsWith('gpt') ? 'codex' : 'claude',
    accountId: 'acc_seed',
    model: o.model ?? 'sonnet',
    effort: 'medium',
    cwd: o.cwd,
    pid: null,
    state: (o.state ?? 'ended') as SessionRow['state'],
    parentId: null,
    lineage: 'new',
    cliSessionId: null,
    turns: 12,
    freshTokens: Math.round(o.usd * 90_000),
    cacheReadTokens: Math.round(o.usd * 400_000),
    outputTokens: Math.round(o.usd * 12_000),
    costUsd: o.usd,
    startedAt: ago(o.ago),
    lastEventAt: ago(o.state && o.state !== 'ended' ? 0 : o.ago - o.min),
    transcriptPath: null,
    summary: null,
    command: '',
  };
  store.insertSession(row);
  return row.id;
}

const approved = (daysAgo: number, attempt = 1) => ({
  status: 'approved',
  attempt,
  comment: null,
  startedAt: ago(daysAgo * 1440 + 90),
  steps: {},
  runs: {},
  gate: { decision: 'approved', at: ago(daysAgo * 1440), comment: null, commit: 'a3f9c21e7b0d4c55' },
  needId: null,
});

/** Fernly: P4 Design waits at G4 with screens for two modules. */
function seedFernly(store: Store) {
  const { id, dir } = seedApp(
    store,
    'Fernly',
    'Snap a houseplant, get a watering plan that adapts to your flat.',
    [
      ['auth', []],
      ['garden', ['auth']],
    ],
    '#178A4C',
  );
  const blue: RGB = [42, 91, 215];
  const green: RGB = [23, 138, 76];
  const screens = [
    { id: 'auth-login', module: 'auth', name: 'Login', state: 'default', accent: blue },
    { id: 'auth-login--error', module: 'auth', name: 'Login', state: 'error', accent: blue },
    { id: 'garden-list', module: 'garden', name: 'My plants', state: 'default', accent: green },
    { id: 'garden-list--empty', module: 'garden', name: 'My plants', state: 'empty', accent: green },
    { id: 'garden-list--loading', module: 'garden', name: 'My plants', state: 'loading', accent: green },
  ].map((s) => {
    const file = `screens/${s.module}/${s.id.replace(`${s.module}-`, '')}.png`;
    write(dir, `docs/06-design/${file}`, phone(s.accent, s.state));
    return { id: s.id, module: s.module, name: s.name, state: s.state, file, width: 390, height: 844 };
  });
  write(dir, 'docs/06-design/app.pen', 'placeholder');
  write(dir, 'docs/06-design/design-system.md', '---\nstatus: done\nowner: design-system\n---\n# Fernly tokens\n');
  write(dir, 'docs/06-design/review.md', '---\nstatus: done\nowner: qa-flow\n---\n# Design review\n\nauth: ready\n');
  write(dir, 'docs/06-design/screens.json', JSON.stringify({ screens, tokens: 'design-system.md', pen: 'app.pen' }));
  const s = (role: string, title: string, min: number, usd: number, at: number, model = 'sonnet') =>
    session(store, id, { role, task: `P4 ${title}`, cwd: dir, min, usd, ago: at, model });
  const need = store.openNeed({
    appId: id,
    type: 'APPROVAL',
    title: 'G4 · Design is ready for your review',
    detail: 'Fernly: approve to go on, or reject with a comment and the agents run Design again from your note.',
  });
  const done = { status: 'done', at: ago(30) };
  store.setSetting(`app.${id}.pipeline`, {
    P3: approved(2),
    P4: {
      status: 'gate',
      attempt: 1,
      comment: null,
      startedAt: ago(200),
      steps: {
        'design-system': s('design-system', 'Design · Design system', 22, 1.84, 200, 'opus'),
        'screens:auth': s('screens', 'Design · Screens · auth', 18, 0.92, 176),
        'screens:garden': s('screens', 'Design · Screens · garden', 26, 1.31, 156),
        'design-review': s('qa-flow', 'Design · QA review', 9, 0.41, 128),
      },
      runs: { 'design-system': done, 'screens:auth': done, 'screens:garden': done, 'design-review': done },
      gate: null,
      needId: need.id,
    },
  });
  return id;
}

const LOG_FAIL = `$ flutter pub get
Resolving dependencies...
Got dependencies!
$ dart run build_runner build --delete-conflicting-outputs
[INFO] Succeeded after 9.8s with 14 outputs
$ dart format --set-exit-if-changed .
Formatted 42 files (0 changed) in 0.61 seconds.
$ flutter analyze
No issues found! (ran in 3.2s)
$ flutter test
00:04 +11 -1: test/features/reminders/reminder_schedule_test.dart: AC-reminders-03 snoozes to the next morning [E]
  Expected: DateTime:<2026-12-10 08:00:00.000>
    Actual: DateTime:<2026-12-10 07:00:00.000>
  package:matcher                                expect
  test/features/reminders/reminder_schedule_test.dart 48:7  main.<fn>.<fn>
00:05 +13 -1: Some tests failed.
exit 1
`;

/** SplitNest: P5 Build running. auth merged after a strike, households in tests, reminders blocked after the debugger. */
function seedSplitNest(store: Store) {
  const { id, dir } = seedApp(
    store,
    'SplitNest',
    'Flatmates split rent, bills and chores without the awkward chat.',
    [
      ['auth', []],
      ['households', ['auth']],
      ['expenses', ['households']],
      ['reminders', ['auth']],
      ['settle-up', ['expenses', 'reminders']],
    ],
    '#2A5BD7',
  );
  write(dir, 'pubspec.yaml', 'name: splitnest\n');
  write(dir, 'lib/main.dart', 'void main() {}\n');
  write(
    dir,
    '.shipwright/logs/check_foundation.log',
    '$ flutter analyze\nNo issues found!\n$ flutter test\n+1: All tests passed!\n',
  );
  const wt = (m: string) => join(dir, '.shipwright', 'worktrees', m);
  write(wt('reminders'), '.shipwright/logs/check_reminders.log', LOG_FAIL);
  const s = (role: string, title: string, cwd: string, min: number, usd: number, at: number, extra = {}) =>
    session(store, id, { role, task: `P5 ${title}`, cwd, min, usd, ago: at, ...extra });
  const done = (at: number) => ({ status: 'done', at: ago(at) });
  const passed = (step: string, at: number, cwd = dir) => ({
    status: 'passed',
    at: ago(at),
    reason: null,
    log: `.shipwright/logs/${step.replace(':', '_')}.log`,
    dir: cwd,
  });
  store.setSetting(`app.${id}.pipeline`, {
    P3: approved(4),
    P4: approved(2),
    P5: {
      status: 'running',
      attempt: 1,
      comment: null,
      startedAt: ago(300),
      steps: {
        foundation: s('architect', 'Build · Foundation', dir, 24, 2.1, 300, { model: 'opus' }),
        'dev:auth': s('mobile-dev', 'Build · Develop · auth', wt('auth'), 31, 1.7, 270),
        'tests:auth': s('qa-tests', 'Build · Tests · auth', wt('auth'), 12, 0, 236, { model: 'gpt-6.2-sol' }),
        'review:auth': s('reviewer', 'Build · Review · auth', wt('auth'), 6, 0.38, 200, { model: 'opus' }),
        'dev:households': s('mobile-dev', 'Build · Develop · households', wt('households'), 28, 1.5, 120),
        'tests:households': s('qa-tests', 'Build · Tests · households', wt('households'), 0, 0, 4, {
          model: 'gpt-6.2-sol',
          state: 'queued',
        }),
        'dev:reminders': s('debugger', 'Build · Debug · reminders', wt('reminders'), 19, 1.2, 90, { model: 'opus' }),
        'tests:reminders': s('qa-tests', 'Build · Tests · reminders', wt('reminders'), 9, 0, 150, {
          model: 'gpt-6.2-sol',
        }),
      },
      runs: {
        foundation: done(276),
        'check:foundation': passed('check:foundation', 272),
        'dev:auth': done(239),
        'tests:auth': done(224),
        'check:auth': passed('check:auth', 210, wt('auth')),
        'review:auth': done(194),
        'merge:auth': done(192),
        'dev:households': done(92),
        'dev:reminders': done(71),
        'tests:reminders': done(140),
        'check:reminders': {
          status: 'failed',
          at: ago(66),
          reason: 'flutter test failed (exit 1)',
          output: 'Some tests failed.',
          log: '.shipwright/logs/check_reminders.log',
          dir: wt('reminders'),
        },
      },
      lanes: {
        foundation: { strikes: 0, failures: [] },
        auth: { strikes: 1, failures: ['flutter analyze: 2 issues'], merged: '9f2c4e1d03b7a6e2' },
        households: { strikes: 2, failures: ['flutter test failed', 'flutter test failed'] },
        reminders: {
          strikes: 3,
          failures: ['a', 'b', 'c'],
          debugger: true,
          blocked: 'Build · Checks · reminders still fail after the debugger',
        },
      },
      gate: null,
      needId: null,
    },
  });
  store.notify({
    appId: id,
    source: 'Rivet',
    text: 'SplitNest: reminders failed its checks 3 times. The debugger could not fix it; the module is blocked.',
    link: `/apps/${id}`,
  });
  return id;
}

/** Pocketly: P5 Build waits at G5. Three modules merged, scans run, device QA found 2 bugs still open. */
function seedPocketly(store: Store) {
  const mods: [string, string[]][] = [
    ['auth', []],
    ['accounts', ['auth']],
    ['budgets', ['accounts']],
  ];
  const { id, dir } = seedApp(
    store,
    'Pocketly',
    'A pocket budget that tells you what is safe to spend today.',
    mods,
    '#B83A72',
  );
  write(dir, 'pubspec.yaml', 'name: pocketly\n');
  write(dir, 'lib/main.dart', 'void main() {}\n');
  write(dir, '.shipwright/logs/check_foundation.log', '$ flutter test\n+1: All tests passed!\n');
  write(
    dir,
    '.shipwright/logs/scan_secrets.log',
    '$ gitleaks detect --no-banner --redact --source .\nno leaks found\n',
  );
  write(
    dir,
    'docs/09-security.md',
    '---\nstatus: done\nowner: security\n---\n# Security review\n\n## High\n\n- `lib/features/auth/session.dart`: refresh token kept in shared preferences. Fix: flutter_secure_storage.\n\n## Medium\n\n- RLS policy on `budgets` allows select by any signed-in user.\n- No rate limit on the sign-in endpoint.\n\n## Low\n\n- Debug logging prints the user id.\n',
  );
  write(
    dir,
    'docs/07-tests/device-run.md',
    `---\nstatus: done\nowner: qa-device\n---\n# Device run · Pixel 8 emulator\n\n| AC id | Steps | Result | Evidence |\n|---|---|---|---|\n${[
      ['AC-auth-01', 'pass'],
      ['AC-auth-02', 'pass'],
      ['AC-auth-03', 'pass'],
      ['AC-accounts-01', 'pass'],
      ['AC-accounts-02', 'pass'],
      ['AC-accounts-03', 'pass'],
      ['AC-budgets-01', 'pass'],
      ['AC-budgets-02', 'fail'],
      ['AC-budgets-03', 'pass'],
      ['AC-budgets-04', 'blocked'],
    ]
      .map(([ac, r]) => `| ${ac} | … | ${r} | shots/${ac}.png |`)
      .join('\n')}\n`,
  );
  write(
    dir,
    'docs/08-bugs/budgets-rollover.md',
    '---\nstatus: open\nmodule: budgets\nseverity: medium\nac: AC-budgets-02\n---\n# Unspent budget does not roll over at month end\n',
  );
  write(
    dir,
    'docs/08-bugs/auth-security-1.md',
    '---\nstatus: open\nmodule: auth\nseverity: high\n---\n# Refresh token stored in plain shared preferences\n',
  );
  write(
    dir,
    'docs/08-bugs/accounts-sync.md',
    '---\nstatus: fixed\nmodule: accounts\nseverity: low\n---\n# Pull to refresh shows a stale balance\n',
  );
  const wt = (m: string) => join(dir, '.shipwright', 'worktrees', m);
  const s = (role: string, title: string, cwd: string, min: number, usd: number, at: number, model = 'sonnet') =>
    session(store, id, { role, task: `P5 ${title}`, cwd, min, usd, ago: at, model });
  const done = (at: number) => ({ status: 'done', at: ago(at) });
  const steps: Record<string, string> = {
    foundation: s('architect', 'Build · Foundation', dir, 21, 1.9, 900, 'opus'),
    security: s('security', 'Build · Security review', dir, 14, 0.8, 70, 'opus'),
    'qa-device': s('qa-device', 'Build · Device QA (MobPilot)', dir, 38, 2.4, 72),
  };
  const runs: Record<string, unknown> = {
    foundation: done(870),
    'check:foundation': {
      status: 'passed',
      at: ago(866),
      reason: null,
      log: '.shipwright/logs/check_foundation.log',
      dir,
    },
    'scan:secrets': { status: 'passed', at: ago(90), reason: null, log: '.shipwright/logs/scan_secrets.log', dir },
    'scan:deps': {
      status: 'skipped',
      at: ago(90),
      reason: 'osv-scanner not installed',
      log: '.shipwright/logs/scan_deps.log',
      dir,
    },
    security: done(56),
    'qa-device': done(34),
  };
  mods.forEach(([m], i) => {
    const at = 800 - i * 220;
    steps[`dev:${m}`] = s('mobile-dev', `Build · Develop · ${m}`, wt(m), 34, 1.8, at);
    steps[`tests:${m}`] = s('qa-tests', `Build · Tests · ${m}`, wt(m), 12, 0, at - 40, 'gpt-6.2-sol');
    steps[`review:${m}`] = s('reviewer', `Build · Review · ${m}`, wt(m), 7, 0.4, at - 70, 'opus');
    Object.assign(runs, {
      [`dev:${m}`]: done(at - 34),
      [`tests:${m}`]: done(at - 52),
      [`check:${m}`]: {
        status: 'passed',
        at: ago(at - 60),
        reason: null,
        log: `.shipwright/logs/check_${m}.log`,
        dir: wt(m),
      },
      [`review:${m}`]: done(at - 77),
      [`merge:${m}`]: done(at - 80),
    });
  });
  const need = store.openNeed({
    appId: id,
    type: 'APPROVAL',
    title: 'G5 · Build is ready for your review',
    detail: 'Pocketly: approve to go on, or reject with a comment and the agents run Build again from your note.',
  });
  store.setSetting(`app.${id}.pipeline`, {
    P3: approved(6),
    P4: approved(4),
    P5: {
      status: 'gate',
      attempt: 1,
      comment: null,
      startedAt: ago(900),
      steps,
      runs,
      lanes: {
        foundation: { strikes: 0, failures: [] },
        auth: { strikes: 0, failures: [], merged: '5d1e0b7c9a2f3e41' },
        accounts: { strikes: 1, failures: ['flutter analyze: 1 issue'], merged: 'c07a9e2b41d85f60' },
        budgets: { strikes: 2, failures: ['x', 'y'], merged: 'e8b3f6a0d2c94b17', rounds: 1 },
      },
      gate: null,
      needId: need.id,
    },
  });
  // As the engine words it when P5 opens its gate (the link is the app's Pipeline).
  store.notify({
    appId: id,
    source: 'Rivet',
    text: 'Pocketly: Build finished. G5 is waiting for you. 2 bugs still open in docs/08-bugs/.',
    link: `/apps/${id}`,
  });
  return id;
}

test.beforeAll(async () => {
  const store = new Store(join(home, 'shipwright.db'));
  store.setSetting('firstRun.done', true);
  // Never link this machine's Claude Code / Codex logins: nothing in this spec may start a real session.
  store.setSetting('accounts.unlinked.acc_claude_default', true);
  store.setSetting('accounts.unlinked.acc_codex_default', true);
  store.setSetting('apps.parentDir', appsDir);
  ids.fernly = seedFernly(store);
  ids.splitnest = seedSplitNest(store);
  ids.pocketly = seedPocketly(store);
  store.close();

  app = await electron.launch({
    args: [join(import.meta.dirname, '..', 'out', 'main', 'index.js')],
    env: { ...process.env, SHIPWRIGHT_HOME: home, SHIPWRIGHT_APPS_DIR: appsDir, SHIPWRIGHT_NO_OS_NOTIFY: '1' },
  });
  page = await app.firstWindow();
  await page.setViewportSize({ width: 1440, height: 1300 });
});
test.afterAll(async () => app?.close());

const go = async (hash: string) => {
  await page.evaluate((h) => {
    window.location.hash = h;
  }, hash);
};

test('P5 lanes: stage chips, strikes, the debugger, a blocked module and its check log', async () => {
  test.setTimeout(90_000);
  await go(`#/apps/${ids.splitnest}`);
  const lanes = page.getByTestId('build-lanes');
  await expect(lanes).toBeVisible({ timeout: 20_000 });
  await expect(page.getByText('P5').first()).toBeVisible();
  await expect(page.getByText('G5 · 1 of 5 modules merged')).toBeVisible();
  await expect(page.getByText('Coming in')).toHaveCount(0);

  // One lane per module, plus the foundation and the after-build checks.
  for (const m of ['foundation', 'auth', 'households', 'expenses', 'reminders', 'settle-up', 'after the build'])
    await expect(page.getByTestId(`lane-${m}`)).toBeVisible();
  const state = (id: string) => page.getByTestId(`stage-${id}`);
  await expect(state('foundation')).toHaveAttribute('data-state', 'done');
  await expect(state('check:foundation')).toHaveAttribute('data-state', 'done');
  for (const st of ['dev', 'tests', 'check', 'review', 'merge'])
    await expect(state(`${st}:auth`)).toHaveAttribute('data-state', 'done');
  await expect(page.getByTestId('lane-auth')).toContainText('merged · 9f2c4e1');
  await expect(page.getByTestId('lane-auth')).toContainText('strike 1/3');
  await expect(state('dev:households')).toHaveAttribute('data-state', 'done');
  // Seeded queued: a session still queued when the app starts is marked interrupted and resumes by itself.
  await expect(state('tests:households')).toHaveAttribute('data-state', /running|waiting/);
  await expect(state('check:households')).toHaveAttribute('data-state', 'pending');
  await expect(page.getByTestId('lane-households')).toContainText('strike 2/3');
  await expect(page.getByTestId('lane-households')).toContainText('module/households');
  await expect(page.getByTestId('lane-households')).toContainText(/in tests|next: tests/);
  await expect(page.getByTestId('lane-expenses')).toContainText('waits for households');
  await expect(state('dev:expenses')).toHaveAttribute('data-state', 'pending');
  // The debugger took reminders over after 3 strikes; its checks still fail, so only it is blocked.
  const reminders = page.getByTestId('lane-reminders');
  await expect(reminders).toContainText('debugger');
  await expect(state('dev:reminders')).toContainText('debugger');
  await expect(state('check:reminders')).toHaveAttribute('data-state', 'blocked');
  await expect(reminders).toContainText('Blocked: Build · Checks · reminders still fail after the debugger');
  await expect(state('qa-device')).toHaveAttribute('data-state', 'pending');
  // The blocked step opens by itself: the script's result and its log.
  await expect(reminders.getByTestId('lane-step')).toContainText('failed · flutter test failed (exit 1)');
  await page.locator('main').evaluate((m) => m.scrollTo({ top: 0 }));
  await page.waitForTimeout(500);
  await page.screenshot({ path: join(shots, 'build-lanes.png') });

  await reminders.getByRole('button', { name: 'View log' }).click();
  await expect(page.getByTestId('step-log')).toContainText('Expected: DateTime:<2026-12-10 08:00:00.000>');
  await expect(page.getByText('.shipwright/worktrees/reminders/.shipwright/logs/check_reminders.log')).toBeVisible();
  await page.waitForTimeout(300);
  await page.screenshot({ path: join(shots, 'build-log.png') });
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('step-log')).toHaveCount(0);

  // A merged module's worktree (and its logs) is gone: the log says so instead of failing.
  await state('check:auth').click();
  await page.getByTestId('lane-auth').getByRole('button', { name: 'View log' }).click();
  await expect(page.getByText("a merged module's worktree is removed with its logs")).toBeVisible();
  await page.keyboard.press('Escape');

  // Agent steps keep the Watch toggle: the live log opens under the lane.
  await state('dev:households').click();
  const hh = page.getByTestId('lane-households');
  await expect(hh.getByTestId('lane-step')).toContainText('Flutter developer');
  await hh.getByRole('button', { name: 'Watch' }).click();
  await expect(hh.getByRole('button', { name: 'Hide log' })).toHaveAttribute('aria-expanded', 'true');
});

test('G4: the Design tab shows the approval bar while P4 waits at its gate', async () => {
  test.setTimeout(90_000);
  await go(`#/apps/${ids.fernly}`);
  await expect(page.getByRole('button', { name: 'Review designs at G4' }).first()).toBeVisible({ timeout: 20_000 });
  await expect(page.getByText('G4 waiting for you')).toBeVisible();
  await page.waitForTimeout(400);
  await page.screenshot({ path: join(shots, 'design-g4-pipeline.png') });

  await page.getByRole('button', { name: 'Review designs at G4' }).first().click();
  await expect(page).toHaveURL(/\/design$/);
  const bar = page.getByTestId('g4-bar');
  await expect(bar).toBeVisible({ timeout: 15_000 });
  await expect(bar).toContainText('Approve the designs for Fernly');
  await expect(bar).toContainText('5 screens across 2 modules, checked by QA');
  await expect(page.getByTestId('design-canvas')).toBeVisible();
  await expect(bar.getByRole('button', { name: 'Approve designs' })).toBeEnabled();
  await page.waitForTimeout(800);
  await page.screenshot({ path: join(shots, 'design-g4.png') });

  await bar.getByRole('button', { name: 'Request changes' }).click();
  await expect(bar.getByRole('button', { name: 'Send back to design' })).toBeDisabled();
  await bar.getByPlaceholder(/What should change/).fill('Login error state: keep the email filled in.');
  await expect(bar.getByRole('button', { name: 'Send back to design' })).toBeEnabled();
  await page.waitForTimeout(300);
  await page.screenshot({ path: join(shots, 'design-g4-changes.png') });
  // Not sent: sending would start the designers again.
  await bar.getByRole('button', { name: 'Cancel' }).click();
  await expect(bar.getByRole('button', { name: 'Approve designs' })).toBeVisible();
});

test('G5: the notification opens the sign-off card; approving shows Built and tested', async () => {
  test.setTimeout(90_000);
  await go('#/');
  await page.getByRole('button', { name: /^Notifications/ }).click();
  // The bell's list (Home lists the same notifications below it).
  await page
    .getByRole('button', { name: /Pocketly: Build finished\. G5 is waiting for you/ })
    .first()
    .click();
  await expect(page).toHaveURL(new RegExp(`#/apps/${ids.pocketly}\\?gate=g5`), { timeout: 15_000 });
  const card = page.getByTestId('g5-card');
  await expect(card).toBeVisible({ timeout: 20_000 });
  await expect(card).toBeInViewport({ timeout: 5_000 });
  await expect(card).toContainText('Sign off the build of Pocketly');
  await expect(card).toContainText('3 of 3');
  await expect(card).toContainText('4 of 4 passed');
  await expect(card).toContainText('1 high · 2 medium · 1 low');
  await expect(card).toContainText('osv-scanner not installed');
  await expect(card).toContainText('8 pass · 1 fail · 1 blocked');
  await expect(card).toContainText('2 open bugs in docs/08-bugs/');
  await expect(card.getByTestId('g5-bug')).toHaveCount(2);
  await expect(card).toContainText('Unspent budget does not roll over at month end');
  await expect(card).not.toContainText('stale balance'); // fixed bugs are not listed
  await expect(page.getByRole('button', { name: 'Sign off at G5' })).toBeVisible();
  await expect(page.getByTestId('lane-budgets')).toContainText('bug round 1 of 2');
  await page.waitForTimeout(800);
  await page.screenshot({ path: join(shots, 'build-g5.png') });

  // A bug opens in Documents.
  await card.getByTestId('g5-bug').first().click();
  await expect(page).toHaveURL(/\/docs\?file=/, { timeout: 10_000 });
  await go(`#/apps/${ids.pocketly}?gate=g5`);
  await expect(page.getByTestId('g5-card')).toBeVisible({ timeout: 15_000 });

  // Request changes needs a comment.
  await page.getByRole('button', { name: 'Request changes' }).click();
  await expect(page.getByRole('button', { name: 'Send back' })).toBeDisabled();
  await page.getByRole('button', { name: 'Cancel' }).click();

  await page.getByRole('button', { name: 'Approve build' }).click();
  await expect(page.getByTestId('built-banner')).toBeVisible({ timeout: 15_000 });
  await expect(page.getByTestId('built-banner')).toContainText('Built and tested');
  await expect(page.getByTestId('g5-card')).toHaveCount(0);
  await expect(page.getByText(/G5 built and tested/)).toBeVisible();
  await page.locator('main').evaluate((m) => m.scrollTo({ top: 0 }));
  await page.waitForTimeout(500);
  await page.screenshot({ path: join(shots, 'build-done.png') });
});
