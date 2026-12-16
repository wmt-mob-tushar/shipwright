import { execFileSync } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Router } from '@shipwright/router';
import { newId, nowIso, type SessionRow } from '@shipwright/shared';
import { Store } from '@shipwright/store';
import { describe, expect, it, vi } from 'vitest';
import { PLAN_RESEARCH_IDS, writePlanResearch } from './plan-research.fixture';

vi.mock('./engine', () => ({}));
const { createPipeline, autopilotVerdict, PHASES } = await import('./pipeline');

const base = {
  mode: 'autopilot' as const,
  hold: false,
  gate: 'G3' as const,
  status: 'gate' as const,
  failedRuns: 0,
  blockedLanes: 0,
  openBugs: 0,
  reviewChanges: 0,
  needs: [],
  budgetPct: 20,
};

describe('autopilot gate rules', () => {
  it('approves G2–G5 only when every check passes', () => {
    for (const gate of ['G2', 'G3', 'G4', 'G5'] as const)
      expect(autopilotVerdict({ ...base, gate }).approve).toBe(true);
  });

  it('guided never approves', () => {
    expect(autopilotVerdict({ ...base, mode: 'guided' }).approve).toBe(false);
  });

  it('always stops for the G6 send and the G7 submission', () => {
    expect(autopilotVerdict({ ...base, gate: 'G6' }).reasons.join()).toMatch(/testers/);
    expect(autopilotVerdict({ ...base, gate: 'G7' }).reasons.join()).toMatch(/stores/);
  });

  it('stops for failing tests, a review asking for changes, open bugs and blocked modules', () => {
    expect(autopilotVerdict({ ...base, failedRuns: 1 }).approve).toBe(false);
    expect(autopilotVerdict({ ...base, reviewChanges: 1 }).approve).toBe(false);
    expect(autopilotVerdict({ ...base, openBugs: 2 }).approve).toBe(false);
    expect(autopilotVerdict({ ...base, blockedLanes: 1 }).approve).toBe(false);
  });

  it('stops for keys, accounts, anything in Needs you, budget at 80% and hold', () => {
    expect(autopilotVerdict({ ...base, needs: [{ type: 'SECRET', title: 'Add STRIPE_KEY' }] }).reasons[0]).toMatch(
      /key or secret/,
    );
    expect(
      autopilotVerdict({ ...base, needs: [{ type: 'HUMAN_ONLY', title: 'Create the Apple developer account' }] })
        .reasons[0],
    ).toMatch(/account/);
    expect(autopilotVerdict({ ...base, needs: [{ type: 'DECISION', title: 'Pick a name' }] }).approve).toBe(false);
    expect(autopilotVerdict({ ...base, budgetPct: 80 }).reasons[0]).toMatch(/Budget at 80%/);
    expect(autopilotVerdict({ ...base, budgetPct: 79.9 }).approve).toBe(true);
    expect(autopilotVerdict({ ...base, hold: true }).reasons[0]).toMatch(/hold/);
  });
});

/** The pipeline with a fake session runner (as in pipeline.test.ts). */
function setup() {
  const store = new Store(join(mkdtempSync(join(tmpdir(), 'ap-')), 'db.sqlite'));
  const router = new Router(store);
  router.ensureDefaults();
  const dir = mkdtempSync(join(tmpdir(), 'app-'));
  mkdirSync(join(dir, 'docs'), { recursive: true });
  writeFileSync(join(dir, 'docs/00-intake.md'), '# intake\n');
  execFileSync('git', ['init', '-q'], { cwd: dir });
  const app = store.registerApp({ name: 'SplitNest', path: dir, budgetUsd: 100 });
  // The backend question before Plan has its own test (pipeline-build.test.ts).
  store.setSetting(`app.${app.id}.stackAsk`, false);
  // Name and brand (P2 beside the analysts, logos in P3) have their own tests: naming-pipeline.test.ts.
  store.setSetting(`app.${app.id}.naming`, false);
  const started: { role: string; id: string }[] = [];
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
      started.push({ role: input.role, id: row.id });
      return { session: row, decision: null };
    },
  });
  // biome-ignore lint/suspicious/noExplicitAny: a partial engine is enough for the pipeline
  const pipeline = createPipeline({ store, router, sessions } as any, { cache: null, knowledge: null });
  const end = (role: string) => {
    if (PLAN_RESEARCH_IDS.includes(role)) writePlanResearch(dir);
    const s = [...started].reverse().find((x) => x.role === role)!;
    for (const w of PHASES.flatMap((p) => p.steps).find((x) => (x.id ?? x.role) === role)?.writes ?? []) {
      mkdirSync(join(dir, w, '..'), { recursive: true });
      writeFileSync(join(dir, w), w.endsWith('.json') ? '{"score": 7, "verdict": "go"}' : `# ${w}\n`);
    }
    store.updateSession(s.id, { state: 'ended' });
    pipeline.advance(app.id);
  };
  const p2 = () => pipeline.view(app.id).phases.find((p) => p.id === 'P2')?.status;
  return { store, pipeline, app, started, end, p2 };
}

describe('autopilot in the pipeline', () => {
  const research = (s: ReturnType<typeof setup>) => {
    s.pipeline.start(s.app.id, 'P2');
    s.end('analyst-a');
    s.end('analyst-b');
    s.end('reconcile');
  };

  it('guided waits at G2 (current behaviour)', () => {
    const s = setup();
    research(s);
    expect(s.p2()).toBe('gate');
    expect(s.pipeline.view(s.app.id).mode).toBe('guided');
  });

  it('autopilot approves G2 when every check passes and starts Plan', () => {
    const s = setup();
    s.store.setSetting(`app.${s.app.id}.mode`, 'autopilot');
    research(s);
    expect(s.p2()).toBe('approved');
    expect(s.started.at(-1)?.role).toBe('design-system'); // Plan's UX research, then the feature radar, then the PM
    expect(s.pipeline.view(s.app.id).phases.find((p) => p.id === 'P2')?.decision?.comment).toMatch(/Autopilot/);
  });

  it('autopilot stops for a key in Needs you and says why once', () => {
    const s = setup();
    s.store.setSetting(`app.${s.app.id}.mode`, 'autopilot');
    s.store.openNeed({
      appId: s.app.id,
      type: 'SECRET',
      title: 'Add SERPAPI_KEY',
      detail: 'research',
      secretName: 'X',
    });
    research(s);
    expect(s.p2()).toBe('gate');
    s.pipeline.advance(s.app.id);
    expect(s.store.notifications(20).filter((n) => /autopilot stopped at G2/.test(n.text))).toHaveLength(1);
  });

  it('autopilot respects hold, and approves once switched on at a waiting gate', () => {
    const s = setup();
    research(s);
    expect(s.p2()).toBe('gate');
    s.store.setSetting(`app.${s.app.id}.hold`, true);
    s.store.setSetting(`app.${s.app.id}.mode`, 'autopilot');
    expect(s.pipeline.autopilot(s.app.id)).toEqual([]);
    expect(s.p2()).toBe('gate');
    s.store.setSetting(`app.${s.app.id}.hold`, false);
    expect(s.pipeline.autopilot(s.app.id)).toEqual(['G2']);
    expect(s.p2()).toBe('approved');
  });

  it('autopilot stops at 80% of the app budget', () => {
    const s = setup();
    s.store.setSetting(`app.${s.app.id}.mode`, 'autopilot');
    s.store.addSpend({
      appId: s.app.id,
      provider: 'claude',
      model: 'opus',
      freshTokens: 1,
      cacheTokens: 0,
      outputTokens: 0,
      costUsd: 85,
    });
    research(s);
    expect(s.p2()).toBe('gate');
  });
});
