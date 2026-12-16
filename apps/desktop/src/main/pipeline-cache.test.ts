/**
 * The step result cache and shared knowledge in the pipeline, with stub agents (rows the test ends by hand, writing
 * what an agent would), `sh` as the checks and real git in temp folders. No CLI, no ~/.shipwright, no ~/.claude.
 */
import { execFileSync } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createCache } from '@shipwright/cache';
import { Router } from '@shipwright/router';
import { newId, nowIso, type SessionRow } from '@shipwright/shared';
import { Store } from '@shipwright/store';
import { describe, expect, it, vi } from 'vitest';
import { createKnowledge } from './knowledge';

vi.mock('./engine', () => ({}));
const { createPipeline, TECH_DOCS, TECH_DOCS_DIR } = await import('./pipeline');
/** Technical docs as Plan writes them, so Build starts development at once. */
const writeTechDocs = (dir: string) => {
  mkdirSync(join(dir, TECH_DOCS_DIR), { recursive: true });
  for (const [f] of TECH_DOCS)
    writeFileSync(
      join(dir, TECH_DOCS_DIR, f),
      `# ${f}\n\n${Array.from({ length: 8 }, (_, i) => `- line ${i}`).join('\n')}\n`,
    );
  // The before-Build list with the backend already answered, so development starts at once.
  mkdirSync(join(dir, 'docs/11-technical'), { recursive: true });
  writeFileSync(
    join(dir, 'docs/11-technical/readiness.json'),
    JSON.stringify({
      decisions: [
        {
          id: 'backend',
          question: 'Backend?',
          options: [
            { id: 'supabase', label: 'Supabase' },
            { id: 'none', label: 'None' },
          ],
        },
      ],
      keys: [],
    }),
  );
};

interface Started {
  id: string;
  role: string;
  task: string;
  cwd: string;
  prompt: string;
}

function setup(modules: Record<string, string[]> = {}, o: { category?: string; home?: string; store?: Store } = {}) {
  const store = o.store ?? new Store(join(mkdtempSync(join(tmpdir(), 'plc-')), 'db.sqlite'));
  const router = new Router(store);
  router.ensureDefaults();
  const home = o.home ?? mkdtempSync(join(tmpdir(), 'swhome-'));
  const dir = mkdtempSync(join(tmpdir(), 'app-'));
  for (const d of ['docs/05-modules', 'docs/06-design']) mkdirSync(join(dir, d), { recursive: true });
  writeFileSync(
    join(dir, 'docs/00-intake.md'),
    `---\nstatus: approved\n${o.category ? `category: ${o.category}\n` : ''}---\n# intake\n\n**Idea.** Track habits.\n`,
  );
  for (const [m, deps] of Object.entries(modules))
    writeFileSync(
      join(dir, 'docs/05-modules', `${m}.md`),
      `---\nid: ${m}\ndepends: [${deps.join(', ')}]\nfiles: [lib/features/${m}/]\n---\n# ${m}\n\n## Scope\nSign in with email and Google.\n\n## Acceptance criteria\n- AC-${m}-01 Given a user, when they sign in, then home shows.\n\n## Tables and endpoints used\n- supabase auth\n`,
    );
  writeTechDocs(dir);
  execFileSync('git', ['init', '-q'], { cwd: dir });
  const app = store.registerApp({ name: 'LeafDoc', path: dir });
  // Name and brand (P2 beside the analysts, logos in P3) have their own tests: naming-pipeline.test.ts.
  store.setSetting(`app.${app.id}.naming`, false);
  store.setSetting(`app.${app.id}.decisions`, { backend: 'supabase' });
  const { cache } = createCache({ store });
  const knowledge = createKnowledge({ home, claudeSkillsDir: null });
  const started: Started[] = [];
  const sessions = Object.assign(new EventEmitter(), {
    start: (input: Omit<Started, 'id'> & { appId: string }) => {
      const row = {
        id: newId('ses_'),
        appId: input.appId,
        role: input.role,
        task: input.task,
        cli: 'claude',
        accountId: 'acc',
        model: 'sonnet',
        effort: 'low',
        cwd: input.cwd,
        pid: null,
        state: 'running',
        parentId: null,
        lineage: 'new',
        cliSessionId: null,
        turns: 0,
        freshTokens: 1000,
        cacheReadTokens: 4000,
        outputTokens: 200,
        costUsd: 0.25,
        startedAt: nowIso(),
        lastEventAt: nowIso(),
        transcriptPath: null,
        summary: null,
        command: '',
      } as SessionRow;
      store.insertSession(row);
      started.push({ ...input, id: row.id });
      return { session: row, decision: null };
    },
  });
  const pipeline = createPipeline(
    // biome-ignore lint/suspicious/noExplicitAny: a partial engine is enough for the pipeline
    { store, router, sessions } as any,
    {
      resolveBin: (n) => (n === 'sh' ? '/bin/sh' : null),
      checks: () => [{ label: 'checks', bin: 'sh', args: ['-c', 'exit 0'] }],
      deviceReady: () => true,
      cache,
      knowledge,
    },
  );
  const phase = (id: string) => pipeline.view(app.id).phases.find((p) => p.id === id);
  const step = (id: string) => ['P2', 'P3', 'P5'].map((p) => phase(p)?.steps.find((s) => s.id === id)).find(Boolean);
  const end = (id: string, extra?: (cwd: string) => void) => {
    const sesId = step(id)?.session?.id;
    const s = started.find((x) => x.id === sesId);
    if (!s) throw new Error(`${id} has no session`);
    const w = (rel: string, text: string) => {
      mkdirSync(join(s.cwd, rel, '..'), { recursive: true });
      writeFileSync(join(s.cwd, rel), text);
    };
    const m = id.split(':')[1] ?? '';
    if (id === 'analyst-a' || id === 'analyst-b') w(`docs/02-research/${id}.md`, `# ${id}\n`);
    if (id === 'reconcile') {
      w('docs/02-research/verdict.md', '# verdict\n');
      w(
        'docs/02-research/verdict.json',
        JSON.stringify({
          score: 7.4,
          verdict: 'go',
          summary: 'Habit trackers sell; streak anxiety is the gap.',
          competitors: [{ app: 'Streaks', price: '$5', rating: '4.8', gap: 'no sharing' }],
          market: { tam: { value: '$1.9B' } },
        }),
      );
    }
    if (id === 'foundation') {
      w('pubspec.yaml', 'name: leafdoc\n');
      w('lib/main.dart', 'void main() {}\n');
    }
    if (id.startsWith('dev:')) w(`lib/features/${m}/${m}.dart`, `// ${m}\n`);
    if (id.startsWith('tests:')) w(`test/features/${m}/${m}_test.dart`, '// test\n');
    if (id.startsWith('review:')) {
      w(`docs/08-reviews/${m}.md`, '# review\nUses Supabase auth with PKCE.\n');
      w(`docs/08-reviews/${m}.json`, '{"verdict": "pass", "issues": []}');
    }
    if (id === 'security') w('docs/09-security.md', '# security\n');
    if (id === 'qa-device') w('docs/07-tests/device-run.md', '# run\n');
    extra?.(s.cwd);
    store.updateSession(s.id, { state: 'ended' });
    pipeline.advance(app.id);
  };
  const scriptsSettled = () =>
    vi.waitFor(() => {
      const live = (phase('P5')?.steps ?? []).filter((s) => s.kind === 'script' && s.run?.status === 'running');
      expect(live).toEqual([]);
    });
  const savings = () => store.cacheSavings({ since: '2000-01-01', appId: app.id });
  return { store, pipeline, app, dir, home, started, end, step, phase, scriptsSettled, savings, cache, knowledge };
}

const finishResearch = (t: ReturnType<typeof setup>) => {
  t.end('analyst-a');
  t.end('analyst-b');
  t.end('reconcile');
  expect(t.phase('P2')?.status).toBe('gate');
};

describe('step result cache', () => {
  it('re-running a phase with unchanged inputs serves every agent step from cache', () => {
    const t = setup();
    t.pipeline.start(t.app.id, 'P2', null, { again: true });
    expect(t.started.map((s) => s.role)).toEqual(['analyst-a', 'analyst-b']);
    finishResearch(t);
    expect(t.started).toHaveLength(3);

    // Rebuild: nothing the steps read changed, so nothing runs and the gate opens at once.
    t.pipeline.start(t.app.id, 'P2', null, { again: true });
    expect(t.started).toHaveLength(3);
    const p2 = t.phase('P2');
    expect(p2?.status).toBe('gate');
    expect(p2?.steps.map((s) => [s.id, s.cached])).toEqual([
      ['analyst-a', true],
      ['analyst-b', true],
      ['reconcile', true],
    ]);
    // Savings use the original runs' totals: 3 × (1000 + 4000 + 200) tokens, 3 × $0.25.
    expect(t.savings().step).toEqual({ hits: 3, tokens: 15_600, usd: 0.75 });
  });

  it('misses when an input changed, when an output changed, and bypasses on reject or force', () => {
    const t = setup();
    t.pipeline.start(t.app.id, 'P2', null, { again: true });
    finishResearch(t);

    // The intake (read by every research step) changed: all three run again.
    writeFileSync(join(t.dir, 'docs/00-intake.md'), '# intake\n\n**Idea.** Track habits with friends.\n');
    t.pipeline.start(t.app.id, 'P2', null, { again: true });
    expect(t.started.slice(3).map((s) => s.role)).toEqual(['analyst-a', 'analyst-b']);
    finishResearch(t);
    expect(t.started.slice(5).map((s) => s.role)).toEqual(['reconcile']);
    expect(t.step('reconcile')?.cached).toBe(false);

    // Someone edited an output: the step's cached result no longer matches; only that step runs.
    writeFileSync(join(t.dir, 'docs/02-research/verdict.md'), '# verdict, edited\n');
    t.pipeline.start(t.app.id, 'P2', null, { again: true });
    expect(t.started.slice(6).map((s) => s.role)).toEqual(['reconcile']);
    expect(t.step('analyst-a')?.cached).toBe(true);
    t.end('reconcile');

    // Reject at the gate: the app's entries are invalidated and the re-run never uses the cache.
    t.pipeline.decide(t.app.id, 'P2', 'rejected', 'Narrow to students');
    expect(t.started.slice(7).map((s) => s.role)).toEqual(['analyst-a', 'analyst-b']);
    finishResearch(t);
    expect(t.started).toHaveLength(10);

    // Force: every step runs.
    t.pipeline.start(t.app.id, 'P2', null, { force: true });
    expect(t.started.slice(10).map((s) => s.role)).toEqual(['analyst-a', 'analyst-b']);
  });

  it('is off with cache.steps = false', () => {
    const t = setup();
    t.store.setSetting('cache.steps', false);
    t.pipeline.start(t.app.id, 'P2', null, { again: true });
    finishResearch(t);
    t.pipeline.start(t.app.id, 'P2', null, { again: true });
    expect(t.started).toHaveLength(5);
  });

  it('reuses a passed check for the same tree and commands; a code change runs it again', async () => {
    const t = setup();
    const toGate = async () => {
      await t.scriptsSettled();
      for (const id of ['security', 'qa-device']) if (t.step(id)?.session?.state === 'running') t.end(id);
      await t.scriptsSettled();
      expect(t.phase('P5')?.status).toBe('gate');
    };
    t.pipeline.start(t.app.id, 'P5', null, { again: true });
    expect(t.started.map((s) => s.role)).toEqual(['architect']);
    t.end('foundation');
    await t.scriptsSettled();
    expect(t.step('check:foundation')?.run?.status).toBe('passed');
    expect(t.step('check:foundation')?.cached).toBe(false);
    await toGate();
    const before = t.started.length;

    // Rebuild: the foundation (same inputs, files unchanged) and its checks (same tree) come from cache.
    t.pipeline.start(t.app.id, 'P5', null, { again: true });
    await toGate();
    expect(t.step('foundation')?.cached).toBe(true);
    expect(t.step('check:foundation')).toMatchObject({ cached: true, run: { status: 'passed' } });
    expect(t.started.length).toBe(before);
    expect(t.savings().script?.hits).toBe(1);

    // New code: the tree differs, so the checks run for real.
    writeFileSync(join(t.dir, 'lib/extra.dart'), '// new\n');
    t.pipeline.start(t.app.id, 'P5', null, { again: true });
    await t.scriptsSettled();
    expect(t.step('foundation')?.cached).toBe(true);
    expect(t.step('check:foundation')).toMatchObject({ cached: false, run: { status: 'passed' } });
  });

  it('never caches a fix-loop run (a lane note) or a code-writing step without declared outputs', async () => {
    const t = setup({ auth: [] });
    t.pipeline.start(t.app.id, 'P5', null, { again: true });
    t.end('foundation');
    await t.scriptsSettled();
    expect(t.started.at(-1)?.role).toBe('mobile-dev');
    // dev:auth writes code but declares no outputs: it is never looked up nor stored.
    expect(t.cache.local.count()).toBe(2); // foundation + check:foundation
  });
});

describe('shared knowledge in the pipeline', () => {
  it('sends a module back once when an acceptance criterion has no test, then merges', async () => {
    const t = setup({ login: [] });
    t.pipeline.start(t.app.id, 'P5', null, { again: true });
    t.end('foundation');
    await t.scriptsSettled();
    t.end('dev:login');
    const devSession = () => t.phase('P5')?.steps.find((x) => x.id === 'dev:login')?.session?.id;
    const first = devSession();
    t.end('tests:login');
    await t.scriptsSettled();
    t.end('review:login');
    const lane = () => t.phase('P5')?.lanes.find((l) => l.module === 'login');
    expect(lane()?.merged).toBeFalsy();
    // Reset: dev runs again, with the open criteria in its prompt.
    expect(devSession()).toBeTruthy();
    expect(devSession()).not.toBe(first);
    const checklist = JSON.parse(readFileSync(join(t.dir, '.shipwright', 'checklist.json'), 'utf8'));
    const login = checklist.modules.find((m: { id: string }) => m.id === 'login');
    expect(login.items.find((i: { id: string }) => i.id === 'AC-login-01').done).toBe(false);
    // Second round: still no test, but the gate sends a module back only once.
    t.end('dev:login');
    t.end('tests:login');
    await t.scriptsSettled();
    t.end('review:login');
    expect(lane()?.merged).toBeTruthy();
  });

  it('writes a blueprint when a module merges', async () => {
    const t = setup({ login: [] });
    t.pipeline.start(t.app.id, 'P5', null, { again: true });
    t.end('foundation');
    await t.scriptsSettled();
    t.end('dev:login');
    // The module's test names its acceptance criterion, so the checklist gate lets it merge.
    const wt = join(t.dir, '.shipwright', 'worktrees', 'login');
    mkdirSync(join(wt, 'test'), { recursive: true });
    writeFileSync(join(wt, 'test', 'login_test.dart'), "test('AC-login-01 signs in', () {});\n");
    t.end('tests:login');
    await t.scriptsSettled();
    t.end('review:login');
    const lane = t.phase('P5')?.lanes.find((l) => l.module === 'login');
    expect(lane?.merged).toBeTruthy();
    const dir = join(t.home, 'shared', 'blueprints', 'auth');
    expect(readdirSync(dir)).toEqual([`${t.app.id}.md`]);
    const text = readFileSync(join(dir, `${t.app.id}.md`), 'utf8');
    expect(text).toContain('kind: auth');
    expect(text).toContain('module: login');
    expect(text).toContain(`commit: ${lane?.merged}`);
    expect(text).toContain('AC-login-01');
    expect(text).toContain('lib/features/login/login.dart');
    expect(text).toContain('test/features/login/login_test.dart');
    expect(text).toContain('Uses Supabase auth with PKCE');
  });

  it('stores the research at G2 by category and offers it to the next app in the category', () => {
    const home = mkdtempSync(join(tmpdir(), 'swhome-'));
    const store = new Store(':memory:');
    const a = setup({}, { category: 'Habit tracker', home, store });
    a.pipeline.start(a.app.id, 'P2', null, { again: true });
    finishResearch(a);
    a.pipeline.decide(a.app.id, 'P2', 'approved', null);
    const file = join(home, 'shared', 'research', 'habit-tracker', `${a.app.id}.md`);
    expect(existsSync(file)).toBe(true);
    expect(readFileSync(file, 'utf8')).toContain('Streaks');

    const b = setup({}, { category: 'habit tracker', home, store });
    const shared = b.knowledge.sharedFor({
      role: 'analyst-a',
      task: 'P2 Research · Analyst A',
      appId: b.app.id,
      appPath: b.dir,
      researchTtlDays: 30,
    });
    expect(shared.items).toHaveLength(1);
    expect(shared.text).toMatch(/verify its claims/);
    expect(shared.text).toContain(file);
  });
});
