import { execFileSync } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Router } from '@shipwright/router';
import { newId, nowIso, type SessionRow } from '@shipwright/shared';
import { Store } from '@shipwright/store';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { PLAN_RESEARCH_IDS, writePlanResearch } from './plan-research.fixture';

vi.mock('./engine', () => ({}));
const { createPipeline, logosProblems, PHASES } = await import('./pipeline');
const { checkDefaults } = await import('./naming');
checkDefaults.sleep = async () => undefined;

/** P2/P3 with the naming steps: a pipeline whose sessions the test ends by hand (as in ./pipeline.test). */
function setup(verdict = true) {
  const store = new Store(join(mkdtempSync(join(tmpdir(), 'np-')), 'db.sqlite'));
  const router = new Router(store);
  router.ensureDefaults();
  const dir = mkdtempSync(join(tmpdir(), 'app-'));
  mkdirSync(join(dir, 'docs/02-research'), { recursive: true });
  writeFileSync(join(dir, 'docs/00-intake.md'), '# LeafCheck · intake\n');
  if (verdict)
    writeFileSync(join(dir, 'docs/02-research/verdict.json'), '{"score": 7, "competitors": [{"app": "Planta"}]}');
  execFileSync('git', ['init', '-q'], { cwd: dir });
  const app = store.registerApp({ name: 'LeafCheck', path: dir });
  // The backend question before Plan has its own test (pipeline-build.test.ts).
  store.setSetting(`app.${app.id}.stackAsk`, false);
  const started: { role: string; id: string; prompt: string }[] = [];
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
      started.push({ role: input.role, id: row.id, prompt: input.prompt });
      return { session: row, decision: null };
    },
  });
  // biome-ignore lint/suspicious/noExplicitAny: a partial engine is enough for the pipeline
  const pipeline = createPipeline({ store, router, sessions } as any, { cache: null });
  const end = (role: string) => {
    if (PLAN_RESEARCH_IDS.includes(role)) writePlanResearch(dir);
    const s = [...started].reverse().find((x) => x.role === role);
    if (!s) throw new Error(`${role} never started`);
    store.updateSession(s.id, { state: 'ended' });
    pipeline.advance(app.id);
  };
  const p3 = () => pipeline.view(app.id).phases.find((p) => p.id === 'P3');
  const p2 = () => pipeline.view(app.id).phases.find((p) => p.id === 'P2');
  return { store, pipeline, app, dir, started, end, p2, p3 };
}

const names = (n: number) =>
  JSON.stringify({
    keywords: ['plant care'],
    candidates: Array.from({ length: n }, (_, i) => ({
      name: `Leafname${String.fromCharCode(97 + i)}`,
      style: 'invented',
      tagline: 'Plant care',
      scores: { memorability: 7, pronounceability: 7, relevance: 7, distinctiveness: 7 },
    })),
  });

afterEach(() => vi.unstubAllGlobals());

describe('naming in the pipeline', () => {
  it('names the app in Research beside the analysts; Plan names it only when research was skipped; Design draws the logos', () => {
    const p2 = PHASES.find((p) => p.id === 'P2')?.steps.map((s) => s.id ?? s.role);
    expect(p2).toEqual(['analyst-a', 'analyst-b', 'brand:names', 'brand:check', 'reconcile']);
    const check = PHASES.find((p) => p.id === 'P2')?.steps.find((s) => s.id === 'brand:check');
    expect(check).toMatchObject({ kind: 'script', after: ['brand:names'], failOk: true });
    const p3 = PHASES.find((p) => p.id === 'P3')?.steps.map((s) => s.id ?? s.role);
    expect(p3?.slice(0, 6)).toEqual(['machine', 'brand:names', 'brand:check', 'ux-research', 'feature-radar', 'pm']);
    // The logo concepts are drawn in Pencil as Design's first step; the design system waits for them.
    const p4 = PHASES.find((p) => p.id === 'P4')?.build?.({ modules: [], stack: {} as never, lanes: {} }) ?? [];
    // Then UI research (Mobbin, Dribbble, similar apps, a moodboard in Pencil), then the design system.
    expect(p4.map((s) => s.id ?? s.role).slice(0, 3)).toEqual(['brand:logos', 'design:research', 'design-system']);
    expect(p4[0]).toMatchObject({ role: 'design-system', locks: ['pencil'] });
    expect(p4[1]?.after).toEqual(['brand:logos']);
    expect(p4[2]?.after).toEqual(['design:research']);
  });

  it('runs beside the analysts, re-runs a short names file, then checks the names without tokens', async () => {
    const fetch = vi.fn(async (url: string) =>
      url.includes('itunes')
        ? Response.json({ results: [] })
        : url.includes('play.google')
          ? new Response('No results for x')
          : new Response('', { status: 404 }),
    );
    vi.stubGlobal('fetch', fetch);
    const { pipeline, app, dir, started, end, p2 } = setup(false);
    pipeline.start(app.id, 'P2');
    expect(started.map((s) => s.role).sort()).toEqual(['analyst-a', 'analyst-b', 'brand-namer']);
    expect(started.find((s) => s.role === 'brand-namer')?.prompt).toContain('docs/00-intake.md');

    mkdirSync(join(dir, 'docs/10-marketing'), { recursive: true });
    writeFileSync(join(dir, 'docs/10-marketing/names.md'), '# Names\n');
    writeFileSync(join(dir, 'docs/10-marketing/names.json'), names(3));
    end('brand-namer');
    expect(started.filter((s) => s.role === 'brand-namer')).toHaveLength(2); // 3 < 10 candidates: re-run
    expect(started.at(-1)?.prompt).toMatch(/at least 10 needed/);

    writeFileSync(join(dir, 'docs/10-marketing/names.json'), names(12));
    end('brand-namer');
    const step = () => p2()?.steps.find((s) => s.id === 'brand:check');
    await vi.waitFor(() => expect(step()?.run?.status).toBe('passed'), { timeout: 20_000, interval: 50 });
    const out = JSON.parse(readFileSync(join(dir, 'docs/10-marketing/names-checks.json'), 'utf8'));
    expect(Object.keys(out.results)).toHaveLength(12);
    expect(out.results.leafnamea.appStore.status).toBe('clear');
    expect(fetch).toHaveBeenCalled();
    expect(p2()?.status).toBe('running'); // the analysts and the verdict still run
  }, 30_000);

  it('after research, Plan starts with UX research; without a verdict it names the app too; logos wait for Design', () => {
    const a = setup(true);
    a.pipeline.start(a.app.id, 'P3');
    expect(a.started.map((s) => s.role)).toEqual(['design-system']);

    const b = setup(false);
    b.pipeline.start(b.app.id, 'P3');
    expect(b.started.map((s) => s.role)).toEqual(['brand-namer', 'design-system']);
  });

  it('is skippable: naming off for the app leaves names and logos out', () => {
    const a = setup();
    a.store.setSetting(`app.${a.app.id}.naming`, false);
    a.pipeline.start(a.app.id, 'P3');
    expect(a.started.map((s) => s.role)).toEqual(['design-system']);
    expect(a.p3()?.steps.some((s) => s.id?.startsWith('brand:'))).toBe(false);
  });

  it('accepts only plain SVG logo concepts', () => {
    const dir = mkdtempSync(join(tmpdir(), 'logos-'));
    mkdirSync(join(dir, 'docs/10-marketing/logos'), { recursive: true });
    const svg = (n: string, body = '<circle cx="512" cy="512" r="300" fill="#178A4C"/>') =>
      writeFileSync(join(dir, `docs/10-marketing/logos/${n}.svg`), `<svg viewBox="0 0 1024 1024">${body}</svg>`);
    const doc = (files: string[]) =>
      writeFileSync(
        join(dir, 'docs/10-marketing/logos.json'),
        JSON.stringify({
          name: 'X',
          logos: files.map((f) => ({ file: `docs/10-marketing/logos/${f}.svg`, concept: 'c' })),
        }),
      );
    for (const n of ['a', 'b', 'c']) svg(n);
    doc(['a', 'b', 'c']);
    expect(logosProblems(dir)).toEqual([]);
    svg('d', '<script>alert(1)</script>');
    svg('e', '<rect onload="x()" />');
    doc(['a', 'b', 'd', 'e']);
    expect(logosProblems(dir).join('\n')).toMatch(/d\.svg has scripts[\s\S]*e\.svg has scripts/);
    doc(['a', 'b']);
    expect(logosProblems(dir)[0]).toMatch(/at least 3/);
  });
});
