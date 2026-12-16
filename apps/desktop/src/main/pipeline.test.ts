import { execFileSync } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DEFAULT_STACK } from '@shipwright/library';
import { Router } from '@shipwright/router';
import { newId, nowIso, type SessionRow } from '@shipwright/shared';
import { Store } from '@shipwright/store';
import { describe, expect, it, vi } from 'vitest';
import { PLAN_RESEARCH_IDS, writePlanResearch } from './plan-research.fixture';

vi.mock('./engine', () => ({}));
const { createPipeline, PHASES, featureProblems, FEATURES_JSON } = await import('./pipeline');

/** Writes the files a step is asked for, like a real agent would. */
function writeOutputs(dir: string, role: string) {
  if (PLAN_RESEARCH_IDS.includes(role)) writePlanResearch(dir);
  const step = PHASES.flatMap((p) => p.steps).find((x) => (x.id ?? x.role) === role);
  for (const w of step?.writes ?? []) {
    if (w.endsWith('/')) {
      mkdirSync(join(dir, w), { recursive: true });
      writeFileSync(join(dir, w, 'scanner.md'), '# scanner\n');
    } else {
      mkdirSync(join(dir, w, '..'), { recursive: true });
      writeFileSync(join(dir, w), w.endsWith('.json') ? '{"score": 7, "verdict": "go"}' : `# ${w}\n`);
    }
  }
}

/** A session runner that records starts; tests end sessions by hand. */
function setup(backend?: 'firebase') {
  const store = new Store(join(mkdtempSync(join(tmpdir(), 'pl-')), 'db.sqlite'));
  const router = new Router(store);
  router.ensureDefaults();
  const dir = mkdtempSync(join(tmpdir(), 'app-'));
  mkdirSync(join(dir, 'docs'), { recursive: true });
  writeFileSync(join(dir, 'docs/00-intake.md'), '# intake\n');
  execFileSync('git', ['init', '-q'], { cwd: dir });
  const app = store.registerApp({ name: 'LeafCheck', path: dir });
  // The backend question before Plan has its own test (pipeline-build.test.ts).
  store.setSetting(`app.${app.id}.stackAsk`, false);
  // Name and brand (P2 beside the analysts, logos in P3) have their own tests: naming-pipeline.test.ts.
  store.setSetting(`app.${app.id}.naming`, false);
  const started: { role: string; prompt: string; id: string }[] = [];
  const sessions = Object.assign(new EventEmitter(), {
    start: (input: { appId: string; role: string; task: string; cwd: string; prompt: string }) => {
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
        freshTokens: 100,
        cacheReadTokens: 0,
        outputTokens: 0,
        costUsd: 0.01,
        startedAt: nowIso(),
        lastEventAt: nowIso(),
        transcriptPath: null,
        summary: null,
        command: '',
      } as SessionRow;
      store.insertSession(row);
      started.push({ role: input.role, prompt: input.prompt, id: row.id });
      return { session: row, decision: null };
    },
  });
  const stackOf = backend ? () => ({ ...DEFAULT_STACK, backend }) : undefined;
  // biome-ignore lint/suspicious/noExplicitAny: a partial engine is enough for the pipeline
  const pipeline = createPipeline({ store, router, sessions, stackOf } as any);
  const end = (role: string, state = 'ended', write = true) => {
    const s = [...started].reverse().find((x) => x.role === role);
    if (!s) throw new Error(`${role} never started`);
    if (state === 'ended' && write) writeOutputs(dir, role);
    store.updateSession(s.id, { state: state as SessionRow['state'] });
    pipeline.advance(app.id);
  };
  return { store, pipeline, app, started, end, dir };
}

describe('feature backlog check', () => {
  it('wants at least 12 scored features, each with a tier and evidence', () => {
    const dir = mkdtempSync(join(tmpdir(), 'fb-'));
    expect(featureProblems(dir)[0]).toMatch(/backlog.md is missing/);
    writePlanResearch(dir);
    expect(featureProblems(dir)).toEqual([]);
    const thin = { features: [{ id: 'F-01', name: 'Room type', score: 80, tier: 'must', evidence: [] }] };
    writeFileSync(join(dir, FEATURES_JSON), JSON.stringify(thin));
    const problems = featureProblems(dir);
    expect(problems).toHaveLength(2);
    expect(problems[0]).toMatch(/has 1 features; research at least 12/);
    expect(problems[1]).toMatch(/without name, numeric score, tier .* or evidence: Room type/);
  });
});

describe('app pipeline', () => {
  it('re-runs a step that ended without its files, then stops after two tries', () => {
    const { pipeline, app, started, end, store } = setup();
    pipeline.start(app.id, 'P2');
    end('analyst-a');
    end('analyst-b');
    end('reconcile', 'ended', false);
    expect(started.filter((s) => s.role === 'reconcile')).toHaveLength(2);
    expect(started.at(-1)?.prompt).toMatch(/ended without writing docs\/02-research\/verdict\.md/);
    expect(pipeline.view(app.id).phases.find((p) => p.id === 'P2')?.status).toBe('running');
    end('reconcile', 'ended', false);
    end('reconcile', 'ended', false);
    expect(started.filter((s) => s.role === 'reconcile')).toHaveLength(3);
    expect(pipeline.view(app.id).phases.find((p) => p.id === 'P2')?.status).toBe('blocked');
    expect(store.notifications(10).some((n) => /stopped/.test(n.text))).toBe(true);
  });

  it('reopens a gate that is waiting without its files and runs the missing step again', () => {
    const { pipeline, app, started, end, dir } = setup();
    pipeline.start(app.id, 'P2');
    end('analyst-a');
    end('analyst-b');
    end('reconcile');
    expect(pipeline.view(app.id).phases.find((p) => p.id === 'P2')?.status).toBe('gate');
    execFileSync('rm', [join(dir, 'docs/02-research/verdict.json')]);
    pipeline.tick();
    expect(pipeline.view(app.id).phases.find((p) => p.id === 'P2')?.status).toBe('running');
    expect(started.filter((s) => s.role === 'reconcile')).toHaveLength(2);
  });

  it('runs research in order, waits at G2, and starts Plan when you approve', () => {
    const { pipeline, app, started, end, store } = setup();
    expect(pipeline.view(app.id).next).toBe('P2');
    pipeline.start(app.id, 'P2');
    expect(started.map((s) => s.role)).toEqual(['analyst-a', 'analyst-b']);
    end('analyst-a');
    expect(started).toHaveLength(2); // reconcile waits for both
    end('analyst-b');
    expect(started.map((s) => s.role)).toContain('reconcile');
    end('reconcile');
    const v = pipeline.view(app.id);
    expect(v.phases.find((p) => p.id === 'P2')?.status).toBe('gate');
    expect(store.needs().some((n) => n.type === 'APPROVAL' && n.status === 'open')).toBe(true);

    pipeline.decide(app.id, 'P2', 'approved', null);
    expect(store.needs().filter((n) => n.status === 'open')).toHaveLength(0);
    expect(pipeline.view(app.id).phases.find((p) => p.id === 'P3')?.status).toBe('running');
    // Plan researches the UX and scores the features first; the PM writes the PRD from them.
    expect(started.at(-1)?.role).toBe('design-system');
    expect(started.at(-1)?.prompt).toContain('docs/03-ux-research.md');
    end('design-system');
    expect(started.at(-1)?.role).toBe('feature-scout');
    expect(started.at(-1)?.prompt).toContain('0.35 × user need');
    end('feature-scout');
    expect(started.at(-1)?.role).toBe('pm');
    expect(started.at(-1)?.prompt).toMatch(/complete, competitive product/);
    end('pm');
    expect(started.at(-1)?.role).toBe('architect');
    expect(started.at(-1)?.prompt).toContain('Non-functional requirements with targets');
    end('architect');
    // After the architecture: database design (Supabase backend), threat model, library notes (tech lead) and QA
    // testability, side by side.
    expect(started.slice(-4).map((s) => s.role)).toEqual(['db-designer', 'security', 'tech-lead', 'qa-flow']);
    expect(started.find((s) => s.role === 'db-designer')?.prompt).toContain('Row Level Security on every table');
    expect(started.find((s) => s.role === 'security')?.prompt).toContain('docs/09-threat-model.md');
  });

  it('leaves the database designer out of Plan for a backend without a database', () => {
    const { pipeline, app, started, end, store } = setup('firebase');
    store.setSetting(`app.${app.id}.discovery`, false);
    pipeline.start(app.id, 'P3');
    end('pm');
    end('architect');
    expect(started.map((s) => s.role)).toEqual(['pm', 'architect', 'security', 'tech-lead', 'qa-flow']);
  });

  it('asks the backend before the PRD and every architecture question before the architecture, in Autopilot too', () => {
    const { pipeline, app, started, end, store, dir } = setup();
    store.setSetting(`app.${app.id}.stackAsk`, true);
    store.setSetting(`app.${app.id}.mode`, 'autopilot');
    store.setSetting(`app.${app.id}.discovery`, false);
    pipeline.start(app.id, 'P3');
    // No plan document before the backend is chosen: the question is written for the Pipeline to ask.
    expect(started.map((s) => s.role)).not.toContain('pm');
    const file = join(dir, 'docs/11-technical/readiness.json');
    expect(JSON.parse(readFileSync(file, 'utf8')).decisions[0].id).toBe('backend');
    expect(store.needs().find((n) => n.status === 'open')?.title).toBe(
      "Pick LeafCheck's backend before the plan is written",
    );
    store.setSetting(`app.${app.id}.decisions`, { backend: 'supabase' });
    pipeline.advance(app.id);
    end('pm');
    // The architect asks its questions first, then waits for the answers before writing the architecture.
    expect(started.at(-1)?.prompt).toContain('Before you write the architecture');
    writeFileSync(
      file,
      JSON.stringify({
        decisions: [
          {
            id: 'backend',
            question: 'Backend?',
            options: [
              { id: 'supabase', label: 'Supabase' },
              { id: 'node', label: 'Node' },
            ],
          },
          {
            id: 'admin_host',
            question: 'Admin host?',
            required: false,
            options: [
              { id: 'vercel', label: 'Vercel' },
              { id: 'local', label: 'Local' },
            ],
          },
        ],
        keys: [],
      }),
    );
    const s = [...started].reverse().find((x) => x.role === 'architect');
    if (s) store.updateSession(s.id, { state: 'ended' });
    pipeline.advance(app.id);
    expect(started.filter((x) => x.role === 'architect')).toHaveLength(1);
    expect(store.needs().find((n) => n.status === 'open')?.title).toBe('1 architecture question for LeafCheck');
    store.setSetting(`app.${app.id}.decisions`, { backend: 'supabase', admin_host: 'vercel' });
    pipeline.advance(app.id);
    expect(started.filter((x) => x.role === 'architect')).toHaveLength(2);
    expect(started.at(-1)?.prompt).toContain('docs/11-technical/decisions.md');
    expect(store.needs().some((n) => n.status === 'open' && n.type === 'DECISION')).toBe(false);
  });

  it('rejecting re-runs the phase with your comment', () => {
    const { pipeline, app, started, end } = setup();
    pipeline.start(app.id, 'P2');
    end('analyst-a');
    end('analyst-b');
    end('reconcile');
    expect(() => pipeline.decide(app.id, 'P2', 'rejected', '')).toThrow(/Say what to change/);
    pipeline.decide(app.id, 'P2', 'rejected', 'Check EU prices too');
    const again = started.filter((s) => s.role === 'analyst-a');
    expect(again).toHaveLength(2);
    expect(again[1]?.prompt).toContain('Check EU prices too');
    expect(pipeline.view(app.id).phases.find((p) => p.id === 'P2')?.attempt).toBe(2);
  });

  it('re-runs one step you are not happy with, and the steps after it, then waits at the gate again', () => {
    const { pipeline, app, started, end, store } = setup();
    pipeline.start(app.id, 'P2');
    end('analyst-a');
    end('analyst-b');
    expect(() => pipeline.rerun(app.id, 'P2', 'reconcile', null)).toThrow(/still running/);
    end('reconcile');
    expect(pipeline.view(app.id).phases.find((p) => p.id === 'P2')?.status).toBe('gate');
    pipeline.rerun(app.id, 'P2', 'analyst-b', 'Look at Indian pricing too');
    // Only analyst B starts again (A keeps its result); reconcile waits for it, then runs again too.
    expect(started.filter((s) => s.role === 'analyst-a')).toHaveLength(1);
    const b = started.filter((s) => s.role === 'analyst-b');
    expect(b).toHaveLength(2);
    expect(b[1]?.prompt).toContain('Look at Indian pricing too');
    expect(pipeline.view(app.id).phases.find((p) => p.id === 'P2')?.status).toBe('running');
    expect(store.needs().filter((n) => n.type === 'APPROVAL' && n.status === 'open')).toHaveLength(0);
    end('analyst-b');
    const rec = started.filter((s) => s.role === 'reconcile');
    expect(rec).toHaveLength(2);
    expect(rec[1]?.prompt).toMatch(/run again; redo yours/);
    end('reconcile');
    expect(pipeline.view(app.id).phases.find((p) => p.id === 'P2')?.status).toBe('gate');
    expect(() => pipeline.rerun(app.id, 'P3', 'pm', null)).toThrow(/not run yet/);
  });

  it('a failed step blocks the phase; retrying keeps the finished steps', () => {
    const { pipeline, app, started, end } = setup();
    pipeline.start(app.id, 'P2');
    end('analyst-a');
    end('analyst-b', 'failed');
    expect(pipeline.view(app.id).phases.find((p) => p.id === 'P2')?.status).toBe('blocked');
    pipeline.start(app.id, 'P2');
    expect(started.filter((s) => s.role === 'analyst-a')).toHaveLength(1);
    expect(started.filter((s) => s.role === 'analyst-b')).toHaveLength(2);
  });

  it('skipped discovery makes Plan the next phase', () => {
    const { pipeline, app, store } = setup();
    store.setSetting(`app.${app.id}.discovery`, false);
    const v = pipeline.view(app.id);
    expect(v.phases.find((p) => p.id === 'P2')?.status).toBe('skipped');
    expect(v.next).toBe('P3');
  });
});
