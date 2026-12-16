/**
 * The tech lead in Plan (P3) and the Context7 library notes, with stub sessions: the tech lead runs after PM,
 * architect, database designer and threat model, writes the system design and its consistency audit, and sends
 * blocking issues back to the owning step once. Library notes come from the shared folder when another app has
 * them, and new ones are shared back. No CLI, no network, no ~/.shipwright.
 */
import { execFileSync } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Router } from '@shipwright/router';
import { CREW_PROFILES, newId, nowIso, PHASE_AUDITS, type SessionRow } from '@shipwright/shared';
import { Store } from '@shipwright/store';
import { describe, expect, it, vi } from 'vitest';
import { PLAN_RESEARCH_IDS, writePlanResearch } from './plan-research.fixture';

vi.mock('./engine', () => ({}));
const { createPipeline } = await import('./pipeline');

function setup(o: { pubspec?: string; shared?: Record<string, string>; servicesNote?: string } = {}) {
  const store = new Store(join(mkdtempSync(join(tmpdir(), 'tl-')), 'db.sqlite'));
  const router = new Router(store);
  router.ensureDefaults();
  const dir = mkdtempSync(join(tmpdir(), 'app-'));
  const shared = mkdtempSync(join(tmpdir(), 'shared-'));
  for (const [f, text] of Object.entries(o.shared ?? {})) {
    mkdirSync(join(shared, 'libdocs'), { recursive: true });
    writeFileSync(join(shared, 'libdocs', f), text);
  }
  mkdirSync(join(dir, 'docs'), { recursive: true });
  writeFileSync(join(dir, 'docs/00-intake.md'), '# intake\n');
  if (o.pubspec) writeFileSync(join(dir, 'pubspec.yaml'), o.pubspec);
  execFileSync('git', ['init', '-q'], { cwd: dir });
  const app = store.registerApp({ name: 'LeafCheck', path: dir });
  // The backend question before Plan has its own test (pipeline-build.test.ts).
  store.setSetting(`app.${app.id}.stackAsk`, false);
  store.setSetting(`app.${app.id}.discovery`, false);
  store.setSetting(`app.${app.id}.naming`, false);
  const started: { role: string; task: string; prompt: string; id: string }[] = [];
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
      started.push({ role: input.role, task: input.task, prompt: input.prompt, id: row.id });
      return { session: row, decision: null };
    },
  });
  const pipeline = createPipeline(
    // biome-ignore lint/suspicious/noExplicitAny: a partial engine is enough for the pipeline
    { store, router, sessions } as any,
    {
      // biome-ignore lint/suspicious/noExplicitAny: only the shared root is read
      knowledge: { root: shared } as any,
      ...(o.servicesNote ? { servicesNote: () => o.servicesNote as string } : {}),
    },
  );
  const p3 = () => pipeline.view(app.id).phases.find((p) => p.id === 'P3');
  /** Writes the step's files (plus any given), then ends its newest session. */
  const end = (id: string, files: Record<string, string> = {}) => {
    if (PLAN_RESEARCH_IDS.includes(id)) writePlanResearch(dir);
    const step = p3()?.steps.find((s) => s.id === id);
    if (!step?.session) throw new Error(`${id} has no session`);
    const write = (rel: string, text: string) => {
      mkdirSync(join(dir, rel, '..'), { recursive: true });
      writeFileSync(join(dir, rel), text);
    };
    for (const w of step.writes)
      if (!(w in files)) {
        if (w.endsWith('/')) write(join(w, 'note.md'), '# note\n');
        else
          write(
            w,
            w.endsWith('readiness.json')
              ? '{"decisions": [{"id": "backend", "question": "Backend?", "options": [{"id": "supabase", "label": "Supabase"}, {"id": "none", "label": "None"}]}], "keys": []}'
              : w.endsWith('.json')
                ? '{"verdict": "pass", "issues": []}'
                : `# ${w}\n\n${Array.from({ length: 8 }, (_, i) => `- line ${i}`).join('\n')}\n`,
          );
      }
    for (const [rel, text] of Object.entries(files)) write(rel, text);
    store.updateSession(step.session.id, { state: 'ended' });
    pipeline.advance(app.id);
  };
  return { store, pipeline, app, dir, shared, started, end, p3 };
}

describe('tech lead in Plan', () => {
  it('runs after PM, architect, database designer and threat model, then the plan goes to the gate', async () => {
    const t = setup();
    t.pipeline.start(t.app.id, 'P3');
    t.end('pm');
    t.end('architect');
    expect(t.started.some((s) => s.task.includes('system design'))).toBe(false);
    t.end('db-designer');
    expect(t.started.some((s) => s.task.includes('system design'))).toBe(false); // threat model still running
    t.end('threat-model');
    const lead = t.started.find((s) => s.task.includes('system design'));
    expect(lead?.role).toBe('tech-lead');
    expect(lead?.prompt).toContain('docs/04-architecture/system-design.md');
    expect(lead?.prompt).toContain('Interfaces frozen for Build');
    t.end('tech-lead');
    t.end('libdocs');
    t.end('qa-flow');
    // The technical docs come last, from the finished plan, before the gate.
    const docs = t.started.find((s) => s.task.includes('Technical docs'));
    expect(docs?.prompt).toContain('docs/11-technical/');
    t.end('tech-docs');
    t.end('readiness');
    await vi.waitFor(() => expect(t.p3()?.status).toBe('gate')); // script steps (e.g. admin-plan) settle async
    const v = t.pipeline.view(t.app.id);
    expect(v.techLead.systemDesign).toBe('docs/04-architecture/system-design.md');
    expect(v.techLead.consistency).toMatchObject({ verdict: 'pass', blocking: 0 });
    expect(t.p3()?.audits).toMatchObject([{ id: 'consistency', role: 'tech-lead', verdict: 'pass' }]);
  });

  it('sends blocking issues back to the owning step once, then runs the audit again', async () => {
    const t = setup();
    t.pipeline.start(t.app.id, 'P3');
    for (const id of ['pm', 'architect', 'db-designer', 'threat-model', 'libdocs', 'qa-flow']) t.end(id);
    const blocking = JSON.stringify({
      verdict: 'changes',
      issues: [
        {
          role: 'architect',
          severity: 'blocking',
          issue: 'Module garden depends on paywall and back',
          fix: 'Break the cycle',
        },
        { role: 'security', severity: 'blocking', issue: 'Table notes has no RLS plan', fix: 'Add a policy' },
        { role: 'pm', severity: 'minor', issue: 'Persona name differs', fix: '' },
      ],
    });
    t.end('tech-lead', { 'docs/04-architecture/consistency.json': blocking });
    const arch = t.started.filter((s) => s.role === 'architect');
    expect(arch).toHaveLength(2);
    expect(arch[1]?.prompt).toContain('Module garden depends on paywall and back');
    expect(arch[1]?.prompt).not.toContain('Table notes has no RLS plan');
    expect(t.started.filter((s) => s.role === 'pm')).toHaveLength(1); // minor issues are not sent back
    expect(t.store.notifications(5).some((n) => /tech lead sent architect, threat-model back/.test(n.text))).toBe(true);
    // The threat model follows the architecture, so it re-runs (with its note) once the architect is done.
    t.end('architect');
    const threat = t.started.filter((s) => s.task.includes('Threat model'));
    expect(threat).toHaveLength(2);
    expect(threat[1]?.prompt).toContain('Table notes has no RLS plan');
    // The audit waits for the fixes, runs again, and a second blocking audit goes to the gate as it is.
    expect(t.started.filter((s) => s.task.includes('system design'))).toHaveLength(1);
    t.end('threat-model');
    expect(t.started.filter((s) => s.task.includes('system design'))).toHaveLength(2);
    t.end('tech-lead', { 'docs/04-architecture/consistency.json': blocking });
    expect(t.started.filter((s) => s.role === 'architect')).toHaveLength(2);
    t.end('tech-docs');
    t.end('readiness');
    await vi.waitFor(() => expect(t.p3()?.status).toBe('gate')); // script steps (e.g. admin-plan) settle async
    expect(t.p3()?.audits[0]).toMatchObject({ verdict: 'fail', summary: '2 blocking issues, 1 minor issue' });
  });

  it('tells agents which optional services are not connected', () => {
    const t = setup({ servicesNote: 'Not connected (optional): Supabase. Use local or mock alternatives.' });
    t.pipeline.start(t.app.id, 'P3');
    expect(t.started[0]?.prompt).toContain('Not connected (optional): Supabase');
  });
});

describe('library notes (Context7)', () => {
  const pubspec = `name: leafcheck
dependencies:
  flutter:
    sdk: flutter
  flutter_riverpod: ^3.0.1
  go_router: ^14.2.0
  supabase_flutter: 2.5.0
dev_dependencies:
  flutter_test:
    sdk: flutter
  freezed: ^2.5.2
`;

  it('asks Context7 only for libraries the shared cache lacks, and shares the new notes back', () => {
    const t = setup({ pubspec, shared: { 'go_router@14.2.0.md': '# go_router 14.2.0\n' } });
    t.pipeline.start(t.app.id, 'P3');
    t.end('pm');
    t.end('architect');
    const step = t.started.find((s) => s.task.includes('Library notes'));
    expect(step?.role).toBe('tech-lead');
    expect(step?.prompt).toContain('resolve-library-id');
    expect(step?.prompt).toContain('query-docs');
    expect(step?.prompt).toContain('flutter_riverpod 3.0.1 → .shipwright/libdocs/flutter_riverpod@3.0.1.md');
    expect(step?.prompt).not.toContain('go_router 14.2.0 →'); // came from the shared cache
    expect(readFileSync(join(t.dir, '.shipwright/libdocs/go_router@14.2.0.md'), 'utf8')).toContain('go_router');
    t.end('libdocs', { '.shipwright/libdocs/flutter_riverpod@3.0.1.md': '# riverpod\n' });
    expect(existsSync(join(t.shared, 'libdocs/flutter_riverpod@3.0.1.md'))).toBe(true);
    expect(t.pipeline.view(t.app.id).techLead.libdocs).toContain('flutter_riverpod@3.0.1');
  });

  it('skips the agent when every library note is already shared', () => {
    const notes = Object.fromEntries(
      [
        'flutter_riverpod@3.0.1',
        'riverpod_annotation@1.0.0',
        'go_router@14.2.0',
        'freezed@2.5.2',
        'supabase_flutter@2.5.0',
      ].map((n) => [`${n}.md`, `# ${n}\n`]),
    );
    const t = setup({ pubspec, shared: notes });
    t.pipeline.start(t.app.id, 'P3');
    t.end('pm');
    t.end('architect');
    expect(t.started.some((s) => s.task.includes('Library notes'))).toBe(false);
    expect(t.p3()?.steps.find((s) => s.id === 'libdocs')?.run).toMatchObject({
      status: 'skipped',
      reason: expect.stringMatching(/^All 5 library notes came from the shared cache/),
    });
  });

  it('developer prompts list the notes and say to use query-docs instead of guessing', async () => {
    const { libdocsNote } = await import('./libdocs');
    const dir = mkdtempSync(join(tmpdir(), 'ld-'));
    mkdirSync(join(dir, '.shipwright/libdocs'), { recursive: true });
    writeFileSync(join(dir, '.shipwright/libdocs/go_router@14.2.0.md'), '# go\n');
    const note = libdocsNote(dir);
    expect(note).toContain('go_router@14.2.0');
    expect(note).toContain('`query-docs`');
    expect(note).toContain('instead of guessing');
  });
});

describe('crew as a team', () => {
  it('every role has a squad, a mascot and a remit, and every phase has an audit owned by a role', async () => {
    const { defaultRoles } = await import('@shipwright/router');
    for (const r of defaultRoles()) {
      const p = CREW_PROFILES[r.role];
      expect(p, r.role).toBeDefined();
      expect(p?.mascot && p.remit && p.squad).toBeTruthy();
    }
    const phases = new Set(PHASE_AUDITS.map((a) => a.phase));
    expect([...phases].sort()).toEqual(['P2', 'P3', 'P4', 'P5', 'P6', 'P7']);
    for (const a of PHASE_AUDITS) expect(CREW_PROFILES[a.role]?.audits, a.role).toBeTruthy();
    const squads = new Set(Object.values(CREW_PROFILES).map((p) => p.squad));
    for (const s of ['Market analysts', 'SEO / ASO', 'Security', 'QA', 'Design', 'Dev', 'DevOps', 'Store'])
      expect(squads.has(s as never), s).toBe(true);
  });
});
