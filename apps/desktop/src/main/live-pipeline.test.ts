/**
 * Live run of the app pipeline on this machine: real Claude Code and Codex logins, real tokens. Skipped unless
 * SHIPWRIGHT_LIVE=1. Use a separate SHIPWRIGHT_HOME so it doesn't race the running desktop app:
 *
 *   SHIPWRIGHT_LIVE=1 SHIPWRIGHT_HOME=/tmp/sw-live bunx vitest run apps/desktop/src/main/live-pipeline.test.ts
 *
 * Creates a fresh app from the plant-identification idea, runs P2 Research, approves G2, runs P3 Plan and stops
 * at G3 (you sign that off). Writes <app>/.shipwright/live-pipeline.json.
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { DEFAULT_STACK } from '@shipwright/library';
import type { SessionRow } from '@shipwright/shared';
import { afterAll, describe, expect, it } from 'vitest';
import { createEngine, type Engine } from './engine';
import { scaffoldApp } from './newapp';
import { createPipeline, type Pipeline } from './pipeline';

const LIVE = process.env.SHIPWRIGHT_LIVE === '1';
const PARENT = join(homedir(), 'WMT/WorkSpace/Demo/shipwright-test-apps');
const NAME = `LeafCheck ${new Date().toISOString().slice(5, 16).replace(/[-T:]/g, '')}`;
const report: Record<string, unknown> = { at: new Date().toISOString(), steps: [] as unknown[] };
const step = (name: string, ok: boolean, detail: unknown) => {
  (report.steps as unknown[]).push({ name, ok, detail });
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}`, typeof detail === 'string' ? detail : JSON.stringify(detail));
};
const wait = async (cond: () => boolean, ms: number) => {
  const end = Date.now() + ms;
  while (!cond() && Date.now() < end) await new Promise((r) => setTimeout(r, 3000));
  return cond();
};

describe.skipIf(!LIVE)('live pipeline · plant identification idea', () => {
  let engine: Engine;
  let pipeline: Pipeline;
  let appId = '';
  let dir = '';

  afterAll(() => {
    if (dir) writeFileSync(join(dir, '.shipwright', 'live-pipeline.json'), JSON.stringify(report, null, 2));
    engine?.close();
  });

  const phase = (id: string) => pipeline.view(appId).phases.find((p) => p.id === id);
  const sessionsOf = (id: string) =>
    (phase(id)?.steps ?? []).map((s) => ({
      role: s.role,
      model: s.session?.model,
      cli: s.session?.cli,
      state: s.session?.state,
      handoffs: s.handoffs,
    }));
  const spend = (id: string) => phase(id)?.spend;

  it('creates the app from the idea', async () => {
    engine = await createEngine();
    const lib = join(homedir(), '.shipwright', 'library', 'agentic-coding-guidelines');
    if (existsSync(lib)) {
      engine.store.setSetting('library.path', lib);
      await engine.syncLibrary();
    }
    pipeline = createPipeline(engine);
    engine.sessions.on('change', (s?: SessionRow) => {
      if (s?.appId && ['ended', 'failed', 'stopped'].includes(s.state)) setTimeout(() => pipeline.advance(appId), 1500);
    });
    mkdirSync(PARENT, { recursive: true });
    dir = scaffoldApp({
      name: NAME,
      idea: 'Snap a plant to identify it, spot disease from the leaves and get a treatment plan you can follow.',
      references:
        'PlantApp by HubX · https://play.google.com/store/apps/details?id=com.scaleup.plantid · claims 100K+ plants identified a day and 95% accuracy\nhttps://hubx.co/products',
      discovery: true,
      stack: DEFAULT_STACK,
      database: null,
      platforms: { android: true, ios: true },
      parentDir: PARENT,
    });
    appId = engine.store.registerApp({ name: NAME, path: dir, color: '#178A4C' }).id;
    engine.store.setSetting(`app.${appId}.stack`, DEFAULT_STACK);
    engine.store.setSetting(`app.${appId}.discovery`, true);
    step('app created', existsSync(join(dir, 'docs/00-intake.md')), dir);
    step('next phase is Research', pipeline.view(appId).next === 'P2', pipeline.view(appId).next);
    expect(appId).toBeTruthy();
  });

  it(
    'runs P2 Research to the G2 gate',
    async () => {
      pipeline.start(appId, 'P2');
      const started = phase('P2')
        ?.steps.filter((s) => s.session)
        .map((s) => s.role);
      step('analysts start in parallel, reconcile waits', started?.join(',') === 'analyst-a,analyst-b', started);
      const tick = setInterval(() => pipeline.advance(appId), 15_000);
      const done = await wait(() => ['gate', 'blocked'].includes(phase('P2')?.status ?? ''), 40 * 60_000);
      clearInterval(tick);
      step('P2 reached its gate', done && phase('P2')?.status === 'gate', {
        status: phase('P2')?.status,
        steps: sessionsOf('P2'),
      });
      step('P2 spend', true, spend('P2'));
      const files = existsSync(join(dir, 'docs/02-research')) ? readdirSync(join(dir, 'docs/02-research')) : [];
      step(
        'research files written',
        ['analyst-a.md', 'analyst-b.md', 'verdict.md', 'verdict.json'].every((f) => files.includes(f)),
        files,
      );
      const v = pipeline.view(appId).verdict as Record<string, unknown> | null;
      step(
        'verdict.json parses with score and verdict',
        !!v && typeof v.score === 'number' && typeof v.verdict === 'string',
        v
          ? {
              score: v.score,
              verdict: v.verdict,
              criteria: (v.criteria as unknown[] | undefined)?.length,
              competitors: (v.competitors as unknown[] | undefined)?.length,
              claims: v.claimsChecked,
            }
          : null,
      );
      step(
        'G2 approval is waiting in Needs you',
        engine.store.needs().some((n) => n.appId === appId && n.type === 'APPROVAL' && n.status === 'open'),
        null,
      );
      expect(phase('P2')?.status).toBe('gate');
    },
    45 * 60_000,
  );

  it(
    'approves G2 and runs P3 Plan to the G3 gate',
    async () => {
      pipeline.decide(appId, 'P2', 'approved', null);
      step('approving G2 starts Plan', phase('P3')?.status === 'running', sessionsOf('P3'));
      const tick = setInterval(() => pipeline.advance(appId), 15_000);
      const done = await wait(() => ['gate', 'blocked'].includes(phase('P3')?.status ?? ''), 60 * 60_000);
      clearInterval(tick);
      step('P3 reached its gate', done && phase('P3')?.status === 'gate', {
        status: phase('P3')?.status,
        steps: sessionsOf('P3'),
      });
      step('P3 spend', true, spend('P3'));
      const modules = existsSync(join(dir, 'docs/05-modules'))
        ? readdirSync(join(dir, 'docs/05-modules')).filter((f) => f !== 'README.md')
        : [];
      step(
        'PRD and architecture written',
        existsSync(join(dir, 'docs/03-prd.md')) && existsSync(join(dir, 'docs/04-architecture.md')),
        null,
      );
      step('module contracts written', modules.length > 0, modules);
      const prd = existsSync(join(dir, 'docs/03-prd.md')) ? readFileSync(join(dir, 'docs/03-prd.md'), 'utf8') : '';
      step(
        'PRD has acceptance criteria ids',
        /AC-[a-z0-9-]+-\d+/i.test(prd),
        (prd.match(/AC-[a-z0-9-]+-\d+/gi) ?? []).length,
      );
      const t = pipeline.view(appId).testability as Record<string, unknown> | null;
      step(
        'QA testability report',
        !!t && typeof t.checked === 'number',
        t
          ? { checked: t.checked, testable: t.testable, sentBack: (t.sentBack as unknown[] | undefined)?.length }
          : null,
      );
      step('git: G2 signed commit exists', !!phase('P2')?.decision?.commit, phase('P2')?.decision?.commit);
      expect(phase('P3')?.status).toBe('gate');
    },
    65 * 60_000,
  );
});
