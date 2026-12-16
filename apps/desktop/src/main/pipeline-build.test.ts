/**
 * Design (P4) and Build (P5) with stub agents: sessions are rows the test ends by hand (writing the files an agent
 * would), script steps run `sh`, and git is real in a temp folder. No CLI, no network, no ~/.shipwright.
 */
import { execFileSync } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { Device } from '@shipwright/device';
import { Router } from '@shipwright/router';
import { newId, nowIso, type SessionRow } from '@shipwright/shared';
import { Store } from '@shipwright/store';
import { describe, expect, it, vi } from 'vitest';
import { simulatedPhone } from '../../../../packages/device/src/__fixtures__/phone';

vi.mock('./engine', () => ({}));
const { createPipeline, PHASES, MAX_STRIKES, TECH_DOCS, TECH_DOCS_DIR, NATIVE_AUDIT, nativeProblems } = await import(
  './pipeline'
);
const { changesBrief } = await import('./changes');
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

const { createPencilGuard } = await import('./pencilguard');
type PencilGuard = import('./pencilguard').PencilGuard;

interface Started {
  id: string;
  role: string;
  task: string;
  cwd: string;
  prompt: string;
  providers?: Record<string, string>;
}

function setup(
  modules: Record<string, string[]> = {},
  o: {
    device?: () => boolean;
    pencilGuard?: (store: Store) => PencilGuard;
    phone?: () => Device | null;
    prewarm?: boolean;
  } = {},
) {
  const store = new Store(join(mkdtempSync(join(tmpdir(), 'plb-')), 'db.sqlite'));
  const router = new Router(store);
  router.ensureDefaults();
  const dir = mkdtempSync(join(tmpdir(), 'app-'));
  for (const d of ['docs/05-modules', 'docs/06-design']) mkdirSync(join(dir, d), { recursive: true });
  writeFileSync(join(dir, 'docs/00-intake.md'), '# intake\n');
  for (const [m, deps] of Object.entries(modules))
    writeFileSync(
      join(dir, 'docs/05-modules', `${m}.md`),
      `---\nid: ${m}\ndepends: [${deps.join(', ')}]\n---\n# ${m}\n`,
    );
  writeTechDocs(dir);
  execFileSync('git', ['init', '-q'], { cwd: dir });
  const app = store.registerApp({ name: 'LeafDoc', path: dir });
  // Name and brand (P2 beside the analysts, logos in P3) have their own tests: naming-pipeline.test.ts.
  store.setSetting(`app.${app.id}.naming`, false);
  store.setSetting(`app.${app.id}.decisions`, { backend: 'supabase' });
  // Checks fail while a marker named after the folder (module id, or the app folder) exists.
  const marks = mkdtempSync(join(tmpdir(), 'marks-'));
  const failCheck = (folder: string, on = true) =>
    on
      ? writeFileSync(join(marks, folder), 'error: something broke\n')
      : execFileSync('rm', ['-f', join(marks, folder)]);
  const started: Started[] = [];
  const sessions = Object.assign(new EventEmitter(), {
    start: (input: Omit<Started, 'id'> & { appId: string }) => {
      const cli = input.providers?.['mobile-dev'] === 'claude' ? 'codex' : 'claude';
      const row = {
        id: newId('ses_'),
        appId: input.appId,
        role: input.role,
        task: input.task,
        cli,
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
      started.push({ ...input, id: row.id });
      return { session: row, decision: null };
    },
    pause: (id: string) => store.updateSession(id, { state: 'paused' }, 'session.paused'),
    stop: (id: string) => store.updateSession(id, { state: 'stopped' }, 'session.stopped'),
    resume: (id: string) => {
      resumed.push(id);
      store.updateSession(id, { state: 'running' }, 'session.resumed');
      return store.session(id);
    },
  });
  const resumed: string[] = [];
  let deviceUp = false;
  const pipeline = createPipeline(
    // biome-ignore lint/suspicious/noExplicitAny: a partial engine is enough for the pipeline
    { store, router, sessions } as any,
    {
      resolveBin: (n) => (n === 'sh' ? '/bin/sh' : null),
      checks: () => [
        { label: 'checks', bin: 'sh', args: ['-c', `cat "${marks}/$(basename "$PWD")" 2>/dev/null && exit 1; exit 0`] },
      ],
      deviceReady: o.device ?? (() => deviceUp),
      device: o.phone ?? (() => null),
      ...(o.pencilGuard ? { pencilGuard: o.pencilGuard(store) } : {}),
      prewarmBatch: () => !!o.prewarm,
    },
  );
  const phase = (id: string) => pipeline.view(app.id).phases.find((p) => p.id === id);
  const step = (id: string) =>
    phase('P4')?.steps.find((s) => s.id === id) ?? phase('P5')?.steps.find((s) => s.id === id);
  const sessionOf = (id: string) => {
    const s = step(id)?.session;
    if (!s) throw new Error(`${id} has no session`);
    return started.find((x) => x.id === s.id) as Started;
  };
  /** Writes what the step's agent would, then ends its session. */
  const end = (id: string, state = 'ended', extra?: (cwd: string) => void) => {
    const s = sessionOf(id);
    const w = (rel: string, text: string | Buffer) => {
      mkdirSync(join(s.cwd, rel, '..'), { recursive: true });
      writeFileSync(join(s.cwd, rel), text);
    };
    if (state === 'ended') {
      const m = id.split(':')[1] ?? '';
      if (id === 'tech-docs') writeTechDocs(s.cwd);
      if (id === 'design:research') {
        w(
          'docs/06-design/ui-research.md',
          `Direction: calm and photo-first.\n\n## References\n${Array.from({ length: 6 }, (_, i) => `- https://example.com/r${i}`).join('\n')}\n`,
        );
        w('docs/06-design/research/moodboard.png', png(2400, 1600));
      }
      if (id === 'design-system') {
        w('docs/06-design/brief.md', '# brief\n');
        w('docs/06-design/design-system.md', '# tokens\n');
        w('docs/06-design/app.pen', 'pen');
        w('docs/06-design/screens.json', JSON.stringify({ screens: [], tokens: 'design-system.md', pen: 'app.pen' }));
        w('docs/06-design/assets/app-icon.png', png(1024, 1024));
        w('docs/06-design/assets/app-icon-foreground.png', png(1024, 1024));
        w(
          'docs/06-design/assets.json',
          JSON.stringify({
            assets: ['app-icon', 'app-icon-foreground'].map((n) => ({ file: `assets/${n}.png`, pencilNode: 'n1' })),
          }),
        );
      }
      if (id.startsWith('screens:')) {
        const json = JSON.parse(readFileSync(join(s.cwd, 'docs/06-design/screens.json'), 'utf8'));
        json.screens.push({
          id: `${m}-home`,
          module: m,
          name: 'Home',
          state: 'default',
          file: `screens/${m}/home.png`,
        });
        w('docs/06-design/screens.json', JSON.stringify(json));
        w(`docs/06-design/screens/${m}/home.png`, 'png');
      }
      if (id === 'design-review') w('docs/06-design/review.md', '# review\n');
      if (id === 'foundation') {
        w('pubspec.yaml', 'name: leafdoc\n');
        w('lib/main.dart', 'void main() {}\n');
      }
      if (id.startsWith('dev:')) w(`lib/features/${m}/${m}.dart`, `// ${m} ${Date.now()}\n`);
      if (id.startsWith('tests:')) w(`test/features/${m}/${m}_test.dart`, '// test\n');
      if (id.startsWith('review:')) {
        w(`docs/08-reviews/${m}.md`, '# review\n');
        w(`docs/08-reviews/${m}.json`, '{"verdict": "pass", "issues": []}');
      }
      if (id === 'security') w('docs/09-security.md', '# security\n');
      if (id === 'qa-device') w('docs/07-tests/device-run.md', '# run\n');
      extra?.(s.cwd);
    }
    store.updateSession(s.id, { state: state as SessionRow['state'] });
    pipeline.advance(app.id);
  };
  const scriptsSettled = () =>
    vi.waitFor(() => {
      const live = [...(phase('P4')?.steps ?? []), ...(phase('P5')?.steps ?? [])].filter(
        (s) => s.kind === 'script' && s.run?.status === 'running',
      );
      expect(live).toEqual([]);
    });
  return {
    store,
    pipeline,
    app,
    dir,
    started,
    resumed,
    end,
    step,
    phase,
    failCheck,
    scriptsSettled,
    setDevice: (v: boolean) => {
      deviceUp = v;
    },
  };
}

/** Runs a module lane from dev to merge with passing checks. */
async function buildLane(t: ReturnType<typeof setup>, m: string) {
  t.end(`dev:${m}`);
  t.end(`tests:${m}`);
  await t.scriptsSettled();
  t.end(`review:${m}`);
}

/** A PNG header of the given size (enough for the asset checks, which read only IHDR). */
const png = (w: number, h: number): Buffer => {
  const b = Buffer.alloc(33);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(b, 0);
  b.writeUInt32BE(13, 8);
  b.write('IHDR', 12, 'ascii');
  b.writeUInt32BE(w, 16);
  b.writeUInt32BE(h, 20);
  return b;
};

describe('pipeline: publishing (P6 Release, P7 Store)', () => {
  it('has Release and Store after Build, with gates G6 and G7', () => {
    expect(PHASES.map((p) => p.id)).toEqual(['P0', 'P2', 'P3', 'P4', 'P5', 'P6', 'P7']);
    const t = setup();
    const v = t.pipeline.view(t.app.id);
    expect(v.phases.find((p) => p.id === 'P6')).toMatchObject({ gate: 'G6', soon: null });
    expect(v.phases.find((p) => p.id === 'P7')).toMatchObject({ gate: 'G7', soon: null });
    expect(v.phases.find((p) => p.id === 'P6')?.steps.find((s) => s.id === 'distribute')?.atGate).toBe(true);
  });

  /** Ends a P6/P7 agent step's session after writing its files. */
  const finish = (t: ReturnType<typeof setup>, phase: string, id: string, files: Record<string, string | Buffer>) => {
    const ses = t.phase(phase)?.steps.find((s) => s.id === id)?.session;
    if (!ses) throw new Error(`${id} has no session`);
    for (const [rel, text] of Object.entries(files)) {
      mkdirSync(join(t.dir, rel, '..'), { recursive: true });
      writeFileSync(join(t.dir, rel), text);
    }
    t.store.updateSession(ses.id, { state: 'ended' });
    t.pipeline.advance(t.app.id);
  };

  it('P7 scans the rules with no tokens, runs the store agent, and submission stays off at G7', async () => {
    const t = setup();
    mkdirSync(join(t.dir, 'android/app/src/main'), { recursive: true });
    writeFileSync(join(t.dir, 'android/app/build.gradle'), 'android {\n  defaultConfig {\n    targetSdk 34\n  }\n}\n');
    writeFileSync(
      join(t.dir, 'android/app/src/main/AndroidManifest.xml'),
      '<manifest><uses-permission android:name="android.permission.READ_MEDIA_IMAGES"/></manifest>',
    );
    t.pipeline.start(t.app.id, 'P7');
    await vi.waitFor(() => expect(t.phase('P7')?.steps.find((s) => s.id === 'store:scan')?.run?.status).toBe('passed'));
    const scan = JSON.parse(readFileSync(join(t.dir, 'docs/11-store/script-checks.json'), 'utf8'));
    expect(scan.checks.find((c: { id: string }) => c.id === 'play-target-sdk')).toMatchObject({ result: 'fail' });
    expect(scan.checks.find((c: { id: string }) => c.id === 'play-photo-picker')).toMatchObject({ result: 'warning' });
    expect(existsSync(join(t.dir, 'docs/11-store/rules.json'))).toBe(true);
    // The store agent and the privacy drafts start after the scan; the listing runs from the start.
    expect(t.started.map((s) => s.role).sort()).toEqual(['marketing', 'store', 'store']);
    finish(t, 'P7', 'store', {
      'docs/11-store/precheck.json': JSON.stringify({
        checks: [{ id: '3.1.2', result: 'fail', evidence: 'x', route: 'mobile-dev' }],
      }),
      'docs/11-store/precheck.md': '# pre-check\n',
    });
    finish(t, 'P7', 'store-privacy', {
      'docs/11-store/data-safety.md': '# ds\n',
      'docs/11-store/privacy-labels.md': '# pl\n',
    });
    finish(t, 'P7', 'listing', {
      'docs/10-marketing/store-listing.md': '# listing\n',
      'docs/10-marketing/store-listing.json': '{"google": {"title": "LeafDoc"}}',
      'docs/10-marketing/aso-keywords.json': '{"keywords": []}',
      'docs/10-marketing/launch-plan.json': '{"steps": []}',
    });
    // The store graphics are drawn in Pencil after the listing.
    finish(t, 'P7', 'store:graphics', {
      'docs/11-store/graphics/feature-graphic.png': png(1024, 500),
      'docs/11-store/graphics/screenshot-1-home.png': png(1080, 1920),
      'docs/11-store/graphics/screenshot-2-list.png': png(1080, 1920),
      'docs/11-store/graphics.json': JSON.stringify({
        graphics: [
          { file: 'graphics/feature-graphic.png', kind: 'feature', pencilNode: 'f1' },
          { file: 'graphics/screenshot-1-home.png', kind: 'screenshot', pencilNode: 's1' },
          { file: 'graphics/screenshot-2-list.png', kind: 'screenshot', pencilNode: 's2' },
        ],
      }),
    });
    await vi.waitFor(() => expect(t.phase('P7')?.status).toBe('gate'));
    expect(t.phase('P7')?.steps.find((s) => s.id === 'submit')?.run).toBeNull();
    t.pipeline.decide(t.app.id, 'P7', 'approved', null);
    await vi.waitFor(() =>
      expect(t.phase('P7')?.steps.find((s) => s.id === 'submit')?.run).toMatchObject({
        status: 'skipped',
        reason: expect.stringMatching(/^Store connect: off/),
      }),
    );
  });

  it('P6: Firebase distribution waits for G6 and says when Firebase is not connected', async () => {
    const t = setup();
    t.pipeline.start(t.app.id, 'P6');
    await vi.waitFor(() =>
      expect(t.phase('P6')?.steps.find((s) => s.id === 'release:build')?.run?.status).toBe('skipped'),
    );
    expect(t.phase('P6')?.steps.find((s) => s.id === 'distribute')?.run).toBeNull();
    finish(t, 'P6', 'release-notes', {
      'docs/09-releases/release.json': '{"version": "0.1.0", "groups": []}',
      'docs/09-releases/notes.md': "# Notes\n\n## What's new\n",
    });
    finish(t, 'P6', 'release-post', { 'docs/10-marketing/release-post.md': '# post\n' });
    // The legal agent drafts the terms, privacy policy and their hostable pages beside the release.
    expect(t.started.find((x) => x.role === 'legal')?.prompt).toContain('docs/12-legal/');
    finish(t, 'P6', 'legal', {
      'docs/12-legal/terms.md': '# Terms\n',
      'docs/12-legal/privacy.md': '# Privacy\n',
      'docs/12-legal/checklist.md': '# Checklist\n',
      'docs/12-legal/site/index.html': '<!doctype html>',
    });
    await vi.waitFor(() => expect(t.phase('P6')?.status).toBe('gate'));
    t.pipeline.decide(t.app.id, 'P6', 'approved', null);
    await vi.waitFor(() =>
      expect(t.phase('P6')?.steps.find((s) => s.id === 'distribute')?.run).toMatchObject({
        status: 'skipped',
        reason: 'Firebase not connected (firebase CLI not installed)',
      }),
    );
    // Approving G6 starts Store.
    expect(t.phase('P7')?.status).toBe('running');
  });

  it('P6 without a Mac: the iOS build is skipped (not failed) with a reason, CI files are written and committed, agents target Android', async () => {
    vi.stubEnv('SHIPWRIGHT_FAKE_MAC', '0');
    try {
      const t = setup();
      t.pipeline.start(t.app.id, 'P6');
      await vi.waitFor(() =>
        expect(t.phase('P6')?.steps.find((s) => s.id === 'release:ios')?.run).toMatchObject({
          status: 'skipped',
          reason: 'iOS later — no Mac; runs in CI when set up',
        }),
      );
      await vi.waitFor(() =>
        expect(t.phase('P6')?.steps.find((s) => s.id === 'release:ci')?.run?.status).toBe('passed'),
      );
      for (const f of [
        'fastlane/Fastfile',
        'fastlane/Appfile',
        '.github/workflows/android.yml',
        '.github/workflows/ios.yml',
      ])
        expect(existsSync(join(t.dir, f))).toBe(true);
      const subject = execFileSync('git', ['log', '-1', '--format=%s'], { cwd: t.dir, encoding: 'utf8' }).trim();
      expect(subject).toMatch(/^ci: add Fastlane lanes/);
      const notes = t.started.find((s) => s.task.includes('Tester notes'));
      expect(notes?.prompt).toContain('Target Android only for now');
      expect(notes?.prompt).toContain('do not build, run or test iOS');
    } finally {
      vi.unstubAllEnvs();
    }
  });
});

describe('pipeline: Pencil guard and the doctor', () => {
  it('holds a Pencil step until Pencil has a document it may use, then designs in it by itself', async () => {
    // A document with designs on it: Shipwright asks first ("Use this file"), so nothing starts.
    let active = '/home/u/designs/main.pen';
    let nodes = '`a1` (frame): Home, `b2` (frame): Settings';
    let guard: PencilGuard | null = null;
    const t = setup(
      { auth: [] },
      {
        pencilGuard: (store) => {
          guard = createPencilGuard({
            store,
            server: () => ({ command: 'pencil-mcp', args: [] }),
            appState: async () => `- Currently active canvas editor: \`${active}\`\n- Top-level nodes: ${nodes}`,
            intervalMs: 60_000,
          });
          return guard;
        },
      },
    );
    if (!guard) throw new Error('no guard');
    const g: PencilGuard = guard;
    t.pipeline.start(t.app.id, 'P4');
    await vi.waitFor(() => expect(g.state(t.app.id)?.status).toBe('confirm'));
    expect(t.started).toHaveLength(0);
    expect(t.store.needs().some((n) => /Use Pencil's open document/.test(n.title))).toBe(true);
    // A new, blank document in Pencil: taken at once, and the design step starts in it.
    active = '/home/u/.pencil/documents/x/pencil-new.pen';
    nodes = '`bi8Au` (frame): Frame [user visible]';
    await g.probe(t.app.id, t.dir);
    await vi.waitFor(() => expect(t.started.map((s) => s.role)).toEqual(['design-system']));
    expect(t.store.needs()).toHaveLength(0);
    expect(t.started[0]?.prompt).toContain(`Your design file is ${active}`);
    g.close();
  });

  it('waits for your logo pick before design starts, then starts by itself', () => {
    const t = setup({ auth: [] });
    mkdirSync(join(t.dir, 'docs/10-marketing/logos'), { recursive: true });
    for (const n of ['mark', 'mono', 'wave'])
      writeFileSync(
        join(t.dir, `docs/10-marketing/logos/${n}.svg`),
        '<svg viewBox="0 0 1024 1024"><circle r="9"/></svg>',
      );
    writeFileSync(
      join(t.dir, 'docs/10-marketing/logos.json'),
      JSON.stringify({
        name: 'LeafDoc',
        logos: ['mark', 'mono', 'wave'].map((n) => ({ file: `docs/10-marketing/logos/${n}.svg`, concept: n })),
      }),
    );
    t.pipeline.start(t.app.id, 'P4');
    expect(t.started).toHaveLength(0);
    const need = t.store.needs().find((n) => /Approve LeafDoc's logo/.test(n.title));
    expect(need?.type).toBe('DECISION');
    t.pipeline.advance(t.app.id);
    expect(t.store.needs().filter((n) => /Approve LeafDoc's logo/.test(n.title))).toHaveLength(1); // asked once
    t.store.setSetting(`app.${t.app.id}.logo`, 'docs/10-marketing/logos/wave.svg');
    t.pipeline.advance(t.app.id);
    expect(t.started.map((s) => s.role)).toEqual(['design-system']);
  });

  it('approving a gate leaves the next phase alone when it already ran ahead and waits at its own gate', () => {
    const t = setup({ auth: [] });
    const key = `app.${t.app.id}.pipeline`;
    const base = { attempt: 1, comment: null, startedAt: new Date().toISOString(), gate: null, needId: null };
    const before = t.store.getSetting<Record<string, unknown>>(key, {});
    t.store.setSetting(key, {
      ...before,
      P3: { ...base, status: 'gate', steps: {} },
      P4: { ...base, status: 'gate', steps: { 'design-system': 'ses_done' } },
    });
    t.pipeline.decide(t.app.id, 'P3', 'approved', null);
    expect(t.started).toHaveLength(0);
    const after = t.store.getSetting<Record<string, { status: string; attempt: number; steps: object }>>(key, {});
    expect(after.P4).toMatchObject({ status: 'gate', attempt: 1, steps: { 'design-system': 'ses_done' } });
    expect(t.store.notifications(5).some((n) => /Design already finished\. G4 is waiting/.test(n.text))).toBe(true);
    // Starting it again by accident is refused too; only a rejection, force or `again` re-runs it.
    expect(() => t.pipeline.start(t.app.id, 'P4')).toThrow(/already finished/);
    expect(t.started).toHaveLength(0);
  });

  it('pauses, stops, resumes in place and restarts the whole phase from one switch', async () => {
    const t = setup({ auth: [] });
    t.pipeline.start(t.app.id, 'P4');
    const first = t.started[0] as Started;
    t.store.updateSession(first.id, { cliSessionId: 'cli-1' } as never, 'session.init');
    // Pause: the app is held and its live session pauses; nothing new starts while held.
    await t.pipeline.control(t.app.id, 'pause');
    expect(t.store.getSetting(`app.${t.app.id}.hold`, false)).toBe(true);
    expect(t.store.session(first.id)?.state).toBe('paused');
    t.pipeline.advance(t.app.id);
    expect(t.started).toHaveLength(1);
    // Resume: the hold is released and the same session continues (same CLI session), no new one.
    const r = await t.pipeline.control(t.app.id, 'resume');
    expect(r.sessions).toBe(1);
    expect(t.resumed).toEqual([first.id]);
    expect(t.store.getSetting(`app.${t.app.id}.hold`, false)).toBe(false);
    expect(t.started).toHaveLength(1);
    // Stop, then Resume: a stopped session continues too.
    await t.pipeline.control(t.app.id, 'stop');
    expect(t.store.session(first.id)?.state).toBe('stopped');
    await t.pipeline.control(t.app.id, 'resume');
    expect(t.resumed).toEqual([first.id, first.id]);
    // Restart: everything stops and the phase starts over with a fresh session for its first step.
    const done = await t.pipeline.control(t.app.id, 'restart', 50);
    expect(done.phase).toBe('P4');
    expect(t.store.session(first.id)?.state).toBe('stopped');
    expect(t.started).toHaveLength(2);
    expect(t.started[1]?.role).toBe(first.role);
    expect(t.started[1]?.prompt).toContain('restarted this phase from scratch');
    expect(t.store.getSetting(`app.${t.app.id}.hold`, false)).toBe(false);
  });

  it('pause holds the app’s waiting and queued sessions too; resume continues every held one and shows the state', async () => {
    const t = setup({ auth: [] });
    t.pipeline.start(t.app.id, 'P4');
    const first = t.started[0] as Started;
    // Two sessions of the app outside the running step: one waiting for a retry, one queued for a start slot.
    const extra = (state: string) => {
      const row = {
        ...(t.store.session(first.id) as SessionRow),
        id: newId('ses_'),
        state,
        cliSessionId: null,
        turns: 0,
      };
      t.store.insertSession(row as SessionRow);
      return row.id;
    };
    const waiting = extra('waiting');
    const queued = extra('queued');
    await t.pipeline.control(t.app.id, 'pause');
    expect(t.pipeline.view(t.app.id)).toMatchObject({ hold: true, holdKind: 'pause' });
    expect([first.id, waiting, queued].map((id) => t.store.session(id)?.state)).toEqual(['paused', 'paused', 'paused']);
    // Resume: every held session continues, including ones that never had a conversation; the state clears.
    const r = await t.pipeline.control(t.app.id, 'resume');
    expect(r.sessions).toBe(3);
    expect(new Set(t.resumed)).toEqual(new Set([first.id, waiting, queued]));
    expect(t.pipeline.view(t.app.id)).toMatchObject({ hold: false, holdKind: null });
    await t.pipeline.control(t.app.id, 'stop');
    expect(t.pipeline.view(t.app.id).holdKind).toBe('stop');
  });

  it('after the merges, the native platform engineer researches and fixes Android and iOS; device QA waits for it', async () => {
    const t = setup({ auth: [] });
    mkdirSync(join(t.dir, 'android/app'), { recursive: true });
    mkdirSync(join(t.dir, 'ios/Runner'), { recursive: true });
    t.pipeline.start(t.app.id, 'P5');
    t.end('foundation');
    await t.scriptsSettled();
    await buildLane(t, 'auth');
    await t.scriptsSettled();
    const native = t.started.find((s) => s.role === 'native-dev');
    expect(native?.task).toMatch(/Native platforms · Android and iOS/);
    expect(native?.prompt).toMatch(/Research first \(web search/);
    expect(native?.prompt).toMatch(/16 KB memory page-size/);
    expect(native?.prompt).toMatch(/PrivacyInfo\.xcprivacy/);
    expect(native?.prompt).toContain(NATIVE_AUDIT);
    expect(t.step('device:flows')?.run?.status ?? null).not.toBe('passed');
    // Its audit must cover both platforms and cite where each rule came from.
    expect(nativeProblems(t.dir)).toEqual([`${NATIVE_AUDIT} is missing`]);
    mkdirSync(join(t.dir, 'docs/11-technical'), { recursive: true });
    writeFileSync(join(t.dir, NATIVE_AUDIT), '# Native audit\n## Android\n| targetSdk | Fixed |\n');
    expect(nativeProblems(t.dir)).toEqual([
      `${NATIVE_AUDIT} has no "iOS" section`,
      `${NATIVE_AUDIT} cites no source for the store rules it checked`,
    ]);
    writeFileSync(
      join(t.dir, NATIVE_AUDIT),
      '# Native audit\n## Android\nok\n## iOS\nok\n## Sources\nhttps://developer.android.com/google/play/requirements/target-sdk\n',
    );
    expect(nativeProblems(t.dir)).toEqual([]);
  });

  it('a web or backend-only app has no native layer: the step skips itself with the reason', async () => {
    const t = setup({ auth: [] });
    t.pipeline.start(t.app.id, 'P5');
    t.end('foundation');
    await t.scriptsSettled();
    await buildLane(t, 'auth');
    await t.scriptsSettled();
    expect(t.started.some((s) => s.role === 'native-dev')).toBe(false);
    expect(t.step('native')?.run).toMatchObject({ status: 'skipped', reason: /no android\/ or ios\/ folder/ });
  });

  it('draws the logo only after you pick the name, then starts by itself', () => {
    const t = setup({ auth: [] });
    // The namer ran (names.json), no name picked yet: the logo step waits and asks for the name.
    t.store.setSetting(`app.${t.app.id}.naming`, true);
    t.store.setSetting(`app.${t.app.id}.brandWait`, false);
    mkdirSync(join(t.dir, 'docs/10-marketing'), { recursive: true });
    writeFileSync(join(t.dir, 'docs/10-marketing/names.json'), '{"candidates":[]}');
    t.pipeline.start(t.app.id, 'P4');
    expect(t.started).toHaveLength(0);
    const need = t.store.needs().find((n) => /^Pick LeafDoc's name$/.test(n.title));
    expect(need?.link).toBe(`/apps/${t.app.id}/marketing`);
    t.pipeline.advance(t.app.id);
    expect(t.store.needs().filter((n) => /name$/.test(n.title))).toHaveLength(1); // asked once
    t.store.setSetting(`app.${t.app.id}.brandName`, 'LeafDoc');
    t.pipeline.advance(t.app.id);
    expect(t.started.map((s) => s.role)).toEqual(['design-system']);
    expect(t.started[0]?.task).toMatch(/Logo concepts/);
  });

  it('holds every design and build step for the name, so no UI is drawn before you see it', () => {
    const t = setup({ auth: [] });
    // No logo step (naming off for logos), but names were suggested: the design system still waits for the pick.
    t.store.setSetting(`app.${t.app.id}.naming`, false);
    mkdirSync(join(t.dir, 'docs/10-marketing'), { recursive: true });
    writeFileSync(join(t.dir, 'docs/10-marketing/names.json'), '{"candidates":[]}');
    t.pipeline.start(t.app.id, 'P4');
    expect(t.started).toHaveLength(0);
    const need = t.store.needs().find((n) => /^Pick LeafDoc's name$/.test(n.title));
    expect(need?.detail).toMatch(/Design and the build wait for the final name/);
    t.store.setSetting(`app.${t.app.id}.brandName`, 'Leafly');
    t.pipeline.advance(t.app.id);
    expect(t.started.map((s) => s.role)).toEqual(['design-system']);
  });

  it('does not hold an app whose design already started without a name pick', () => {
    const t = setup({ auth: [] });
    t.store.setSetting(`app.${t.app.id}.naming`, false);
    mkdirSync(join(t.dir, 'docs/10-marketing'), { recursive: true });
    writeFileSync(join(t.dir, 'docs/10-marketing/names.json'), '{"candidates":[]}');
    // Picked once, design ran; then the pick was cleared (an app designed before the wider gate): the rest goes on.
    t.store.setSetting(`app.${t.app.id}.brandName`, 'Leafly');
    t.pipeline.start(t.app.id, 'P4');
    t.store.setSetting(`app.${t.app.id}.brandName`, null);
    const first = t.started[0]?.task ?? '';
    t.end(/UI moodboard|research/i.test(first) ? 'design:research' : 'design-system');
    expect(t.started.length).toBeGreaterThan(1);
    expect(t.store.needs().some((n) => /^Pick LeafDoc's name$/.test(n.title))).toBe(false);
  });

  it("doesn't re-run a step blindly while the doctor waits for your answer", () => {
    const t = setup({ auth: [] });
    t.pipeline.start(t.app.id, 'P4');
    const ds = t.started[0] as Started;
    const need = t.store.openNeed({ appId: t.app.id, type: 'DECISION', title: 'The agent is asking you', detail: '?' });
    t.store.setSetting(`doctor.wait.${ds.id}`, need.id);
    t.store.updateSession(ds.id, { state: 'ended' }); // no files written
    t.pipeline.advance(t.app.id);
    t.pipeline.advance(t.app.id);
    expect(t.started).toHaveLength(1);
    expect(t.phase('P4')?.status).toBe('running');
    t.store.resolveNeed(need.id, 'Done');
    t.pipeline.advance(t.app.id);
    expect(t.started.filter((s) => s.role === 'design-system')).toHaveLength(2);
  });
});

describe('pipeline: P4 Design', () => {
  it('expands per module, runs one Pencil step at a time, checks screens.json, and waits at G4', () => {
    const t = setup({ auth: [], garden: ['auth'] });
    t.pipeline.start(t.app.id, 'P4');
    // UI research first (Mobbin, Dribbble, similar apps; a moodboard in Pencil), then the design system.
    expect(t.started.map((s) => s.role)).toEqual(['design-system']);
    expect(t.started[0]?.prompt).toMatch(/Mobbin[\s\S]*Dribbble[\s\S]*Research · UI moodboard/);
    expect(t.store.notifications(5).some((n) => /Design started/.test(n.text))).toBe(true);
    t.end('design:research');
    expect(t.started.map((s) => s.role)).toEqual(['design-system', 'design-system']);
    const ds = t.started[1];
    expect(ds?.prompt).toMatch(
      /Your design file is .*app\.pen\. Before anything else, call get_app_state\. If its "Currently active canvas editor" is not that file[\s\S]*Then call read_skill/,
    );
    expect(ds?.prompt).toContain('docs/06-design/app.pen');
    t.end('design-system');
    // Two screens steps are ready; Pencil is one shared resource, so only one runs.
    expect(t.started.filter((s) => s.role === 'screens')).toHaveLength(1);
    const first = t.started.at(-1) as Started;
    expect(first.prompt).toMatch(/auth\/<screen>--<state>/);
    expect(first.prompt).toMatch(/"pencilNode"/);
    t.end('screens:auth');
    expect(t.started.filter((s) => s.role === 'screens')).toHaveLength(2);
    // A screens step whose PNG is missing runs again with what is wrong.
    t.end('screens:garden', 'ended', (cwd) => {
      const f = join(cwd, 'docs/06-design/screens.json');
      const j = JSON.parse(readFileSync(f, 'utf8'));
      j.screens.push({
        id: 'g2',
        module: 'garden',
        name: 'Plant',
        state: 'error',
        file: 'screens/garden/plant--error.png',
      });
      writeFileSync(f, JSON.stringify(j));
    });
    expect(t.started.filter((s) => s.role === 'screens')).toHaveLength(3);
    expect(t.started.at(-1)?.prompt).toContain('plant--error.png (listed in screens.json, file missing)');
    t.end('screens:garden', 'ended', (cwd) =>
      writeFileSync(join(cwd, 'docs/06-design/screens/garden/plant--error.png'), 'png'),
    );
    expect(t.started.at(-1)?.role).toBe('qa-flow');
    t.end('design-review');
    expect(t.phase('P4')?.status).toBe('gate');
    const n = t.store.notifications(5).find((x) => /G4 is waiting/.test(x.text));
    expect(n?.link).toBe(`/apps/${t.app.id}/design`);
  });

  it('a Pencil step in another app holds the lock too', () => {
    const t = setup({ auth: [] });
    const other = t.store.registerApp({ name: 'Other', path: mkdtempSync(join(tmpdir(), 'other-')) });
    mkdirSync(join(other.path, 'docs'), { recursive: true });
    t.pipeline.start(other.id, 'P4');
    t.pipeline.start(t.app.id, 'P4');
    expect(t.started.filter((s) => s.role === 'design-system')).toHaveLength(1);
  });
});

describe('pipeline: P5 Build', () => {
  it("gives every later step the owner's active chat instructions, and skips the step cache for them", () => {
    const t = setup({ auth: [] });
    t.store.setSetting(`app.${t.app.id}.instructions`, [
      { id: 'i1', text: 'Prices are in INR', at: new Date().toISOString(), active: true, delivered: [] },
      { id: 'i2', text: 'Use a dark theme', at: new Date().toISOString(), active: false, delivered: [] },
    ]);
    t.pipeline.start(t.app.id, 'P5');
    const p = t.started[0]?.prompt ?? '';
    expect(p).toContain("The owner's instructions for this app");
    expect(p).toContain('- Prices are in INR');
    expect(p).not.toContain('Use a dark theme');
  });

  it('development waits for the owner to answer the backend question, then starts', () => {
    const t = setup({ auth: [] });
    t.store.setSetting(`app.${t.app.id}.decisions`, {});
    t.pipeline.start(t.app.id, 'P5');
    expect(t.started).toHaveLength(0);
    const need = t.store.needs().find((n) => n.title.startsWith('Before Build: 1 question'));
    expect(need?.link).toBe(`/apps/${t.app.id}`);
    t.store.setSetting(`app.${t.app.id}.decisions`, { backend: 'supabase' });
    t.pipeline.advance(t.app.id);
    expect(t.started.map((s) => s.role)).toEqual(['architect']);
    expect(t.started[0]?.prompt).toContain('## Keys and secrets');
    expect(t.store.needs().some((n) => n.id === need?.id && n.status !== 'resolved')).toBe(false);
  });

  it("asks a module's keys when its development starts, not before Build", async () => {
    const t = setup({ auth: [], paywall: [] });
    writeFileSync(
      join(t.dir, 'docs/11-technical/readiness.json'),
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
        keys: [
          { name: 'SUPABASE_URL', holds: 'Project URL', modules: ['auth'] },
          { name: 'REVENUECAT_KEY', holds: 'RevenueCat public key', modules: ['paywall'] },
          // A store key: asked at Release, never for development.
          { name: 'GOOGLE_PLAY_SERVICE_ACCOUNT_JSON', holds: 'Play Developer API', modules: ['paywall'] },
        ],
      }),
    );
    t.store.setSetting(`app.${t.app.id}.decisions`, { backend: 'none' });
    t.pipeline.start(t.app.id, 'P5');
    // Foundation needs no key: it starts at once.
    expect(t.started.map((s) => s.role)).toEqual(['architect']);
    t.end('foundation');
    await t.scriptsSettled();
    // auth's Supabase key is not used with backend "none": auth starts. paywall waits for its key.
    const devs = () => t.started.filter((s) => s.task.includes('Develop')).map((s) => basename(s.cwd));
    expect(devs()).toEqual(['auth']);
    const card = t.store.needs().find((n) => n.title.includes('needs 1 key for paywall'));
    expect(card?.type).toBe('SECRET');
    expect(t.store.getSetting(`app.${t.app.id}.keysWaiting`, null)).toMatchObject({
      step: 'dev:paywall',
      names: ['REVENUECAT_KEY'],
    });
    // Skipping it (the code uses a mock) lets paywall start and closes the card.
    t.store.setSetting(`app.${t.app.id}.keys.skip`, { REVENUECAT_KEY: true });
    t.pipeline.advance(t.app.id);
    expect(devs().sort()).toEqual(['auth', 'paywall']);
    expect(t.store.needs().some((n) => n.id === card?.id && n.status !== 'resolved')).toBe(false);
  });

  it('writes the technical docs before any development when Plan did not', async () => {
    const t = setup({ auth: [] });
    rmSync(join(t.dir, TECH_DOCS_DIR), { recursive: true, force: true });
    t.pipeline.start(t.app.id, 'P5');
    // Only the tech lead starts; the foundation and the module developers wait for the docs.
    expect(t.started.map((s) => s.task)).toEqual(['P5 Build · Technical docs']);
    expect(t.started[0]?.prompt).toContain('docs/11-technical/');
    t.end('tech-docs');
    await t.scriptsSettled();
    expect(t.started.map((s) => s.role)).toEqual(['tech-lead', 'architect']);
  });

  it('builds the foundation, runs module lanes in parallel by DAG in worktrees, merges in order, then QA and security', async () => {
    const t = setup({ auth: [], garden: ['auth'], paywall: [] });
    t.pipeline.start(t.app.id, 'P5');
    expect(t.started.map((s) => s.role)).toEqual(['architect']);
    expect(t.started[0]?.prompt).toMatch(/Riverpod v3/);
    t.end('foundation');
    await t.scriptsSettled();
    expect(t.step('check:foundation')?.run?.status).toBe('passed');
    // Interfaces are frozen: every module starts at once, each in its own worktree; garden codes against auth's
    // frozen interfaces instead of waiting for it to merge.
    const devs = t.started.filter((s) => s.task.includes('Develop'));
    expect(devs.map((s) => basename(s.cwd)).sort()).toEqual(['auth', 'garden', 'paywall']);
    expect(devs.find((s) => basename(s.cwd) === 'garden')?.prompt).toMatch(
      /being built at the same time: code against their frozen interfaces/,
    );
    expect(devs[0]?.cwd).toContain(join('.shipwright', 'worktrees'));
    expect(execFileSync('git', ['rev-parse', '--abbrev-ref', 'HEAD'], { cwd: devs[0]?.cwd }).toString().trim()).toMatch(
      /^module\//,
    );
    expect(existsSync(join(devs[0]?.cwd as string, 'pubspec.yaml'))).toBe(true); // branched after the foundation
    t.end('dev:auth');
    // Tests come from the other provider than this module's developer (router's locked rule).
    const tests = t.started.find((s) => s.task.includes('Tests · auth'));
    expect(tests?.role).toBe('qa-tests');
    expect(tests?.providers).toEqual({ 'mobile-dev': 'claude' });
    // garden's code and tests are done, but its checks wait for auth to merge.
    t.end('dev:garden');
    t.end('tests:garden');
    await t.scriptsSettled();
    expect(t.step('check:garden')?.run?.status ?? 'none').not.toBe('passed');
    t.end('tests:auth');
    await t.scriptsSettled();
    t.end('review:auth');
    expect(t.step('merge:auth')?.run?.status).toBe('done');
    expect(existsSync(join(t.dir, 'lib/features/auth/auth.dart'))).toBe(true);
    expect(existsSync(join(t.dir, '.shipwright/worktrees/auth'))).toBe(false);
    expect(t.store.notifications(10).some((n) => /module auth is merged/.test(n.text))).toBe(true);
    // auth merged: garden's branch is synced with develop (auth's code is in it), then its checks run.
    await t.scriptsSettled();
    expect(t.step('check:garden')?.run?.status).toBe('passed');
    expect(existsSync(join(t.dir, '.shipwright/worktrees/garden/lib/features/auth/auth.dart'))).toBe(true);
    t.end('review:garden');
    expect(t.step('merge:garden')?.run?.status).toBe('done');
    await buildLane(t, 'paywall');
    expect(t.phase('P5')?.lanes.filter((l) => l.merged)).toHaveLength(3);
    const log = execFileSync('git', ['log', '--format=%s'], { cwd: t.dir }).toString();
    expect(log.indexOf('Merge module garden')).toBeLessThan(log.indexOf('Merge module auth')); // newest first
    // Scanners are not installed here: skipped, not failed.
    await t.scriptsSettled();
    expect(t.step('scan:secrets')?.run).toMatchObject({ status: 'skipped', reason: 'gitleaks not installed' });
    // Device QA waits for a connected device, with a notification, and starts by itself when one appears:
    // saved flows first (in-process, no agent), then the agent for what they don't cover.
    // No emulator is opened: a message and a Needs-you card ask for the phone, and both clear once it is connected.
    expect(t.step('device:flows')?.run).toMatchObject({ status: 'waiting', reason: 'connect your phone' });
    expect(t.store.notifications(10).some((n) => /connect your Android phone/.test(n.text))).toBe(true);
    const phoneNeed = () => t.store.needs().find((n) => /Connect your phone to test LeafDoc/.test(n.title));
    expect(phoneNeed()).toMatchObject({ status: 'open', type: 'HUMAN_ONLY' });
    expect(t.phase('P5')?.status).toBe('running');
    t.end('security');
    t.setDevice(true);
    t.pipeline.tick();
    await t.scriptsSettled();
    expect(phoneNeed()?.status).not.toBe('open');
    expect(t.step('device:flows')?.run).toMatchObject({ status: 'skipped', reason: /no saved flows yet/ });
    expect(t.started.at(-1)?.role).toBe('qa-device');
    expect(t.started.at(-1)?.prompt).toMatch(/No saved flows yet \(docs\/07-tests\/flows is empty\)/);
    expect(t.started.at(-1)?.prompt).not.toMatch(/MobPilot/);
    expect(t.started.at(-1)?.prompt).toMatch(/Never start an Android emulator/);
    t.end('qa-device');
    expect(t.phase('P5')?.status).toBe('gate');
    t.pipeline.decide(t.app.id, 'P5', 'approved', null);
    expect(t.pipeline.view(t.app.id).done).toBe(false); // earlier phases never ran in this test
    const done = t.store.notifications(5).find((n) => /LeafDoc is built and tested/.test(n.text));
    expect(done?.link).toBe(`/apps/${t.app.id}`);
  });

  it('pre-warm: a parallel batch starts one developer, and the rest once its first turn has filled the cache', async () => {
    const t = setup({ auth: [], paywall: [], garden: [] }, { prewarm: true });
    t.pipeline.start(t.app.id, 'P5');
    t.end('foundation');
    await t.scriptsSettled();
    const devs = () => t.started.filter((s) => s.task.includes('Develop'));
    expect(devs()).toHaveLength(1); // the leader writes the shared prefix alone
    t.pipeline.advance(t.app.id);
    expect(devs()).toHaveLength(1); // still no turn: the batch keeps waiting
    const leader = devs()[0]!;
    t.store.updateSession(leader.id, { turns: 1 });
    expect(t.pipeline.warmed(leader.id)).toBe(true);
    expect(t.pipeline.warmed(leader.id)).toBe(false); // once
    t.pipeline.advance(t.app.id);
    expect(devs()).toHaveLength(3); // the rest fan out and read the warm cache
  });

  it('without pre-warm, a parallel batch starts together', async () => {
    const t = setup({ auth: [], paywall: [], garden: [] });
    t.pipeline.start(t.app.id, 'P5');
    t.end('foundation');
    await t.scriptsSettled();
    expect(t.started.filter((s) => s.task.includes('Develop'))).toHaveLength(3);
  });

  it('fix loop: failed checks re-run the developer with the output, strike 3 goes to the debugger, then only that module blocks', async () => {
    const t = setup({ auth: [], paywall: [] }, { device: () => true });
    t.pipeline.start(t.app.id, 'P5');
    t.end('foundation');
    await t.scriptsSettled();
    t.failCheck('auth');
    t.end('dev:auth');
    t.end('tests:auth');
    for (let strike = 1; strike < MAX_STRIKES; strike++) {
      await t.scriptsSettled();
      const dev = t.started.filter((s) => s.task.includes('Develop · auth'));
      expect(dev).toHaveLength(strike + 1);
      expect(dev.at(-1)?.prompt).toContain(`strike ${strike} of ${MAX_STRIKES}`);
      expect(dev.at(-1)?.prompt).toContain('error: something broke');
      t.end('dev:auth');
    }
    await t.scriptsSettled();
    // The tech lead gets the three failures first and decides the handoff (no decision file = retry).
    const lead = t.started.at(-1) as Started;
    expect(lead.role).toBe('tech-lead');
    expect(lead.prompt).toContain('### Failure 3');
    expect(t.store.notifications(10).some((n) => /tech lead decides the debugger handoff/.test(n.text))).toBe(true);
    t.end('lead:auth');
    const dbg = t.started.at(-1) as Started;
    expect(dbg.role).toBe('debugger');
    expect(dbg.prompt).toContain('### Failure 3');
    expect(t.phase('P5')?.lanes.find((l) => l.module === 'auth')?.decisions).toMatchObject([
      { kind: 'strikes', decision: 'retry' },
    ]);
    t.end('dev:auth');
    await t.scriptsSettled();
    expect(t.phase('P5')?.lanes.find((l) => l.module === 'auth')?.blocked).toMatch(/after the debugger/);
    // The view lists each strike's failure (for the Build tab's loops), oldest first.
    const failures = t.phase('P5')?.lanes.find((l) => l.module === 'auth')?.failures ?? [];
    expect(failures.length).toBeGreaterThanOrEqual(MAX_STRIKES);
    expect(failures[0]).toContain('error: something broke');
    expect(failures.every((f) => f.length <= 601)).toBe(true);
    expect(t.store.notifications(10).some((n) => /module auth is blocked/.test(n.text))).toBe(true);
    // paywall goes on regardless.
    await buildLane(t, 'paywall');
    expect(t.step('merge:paywall')?.run?.status).toBe('done');
    expect(t.phase('P5')?.status).toBe('blocked');
    // Retrying the phase clears the block and gives auth a fresh loop.
    t.failCheck('auth', false);
    t.pipeline.start(t.app.id, 'P5');
    expect(t.started.at(-1)?.task).toContain('Develop · auth');
    expect(t.started.at(-1)?.role).toBe('mobile-dev');
  });

  it('review asking for changes counts as a strike and sends the issues to the developer', async () => {
    const t = setup({ auth: [] }, { device: () => true });
    t.pipeline.start(t.app.id, 'P5');
    t.end('foundation');
    await t.scriptsSettled();
    t.end('dev:auth');
    t.end('tests:auth');
    await t.scriptsSettled();
    t.end('review:auth', 'ended', (cwd) =>
      writeFileSync(
        join(cwd, 'docs/08-reviews/auth.json'),
        '{"verdict":"changes","issues":[{"issue":"token in code"}]}',
      ),
    );
    const dev = t.started.filter((s) => s.task.includes('Develop · auth'));
    expect(dev).toHaveLength(2);
    expect(dev[1]?.prompt).toContain('token in code');
  });

  it('a merge conflict starts a merge-fix session in the worktree, then checks and merges again', async () => {
    const t = setup({ a: [], b: [] }, { device: () => true });
    t.pipeline.start(t.app.id, 'P5');
    t.end('foundation');
    await t.scriptsSettled();
    const edit = (who: string) => (cwd: string) =>
      writeFileSync(join(cwd, 'lib/main.dart'), `void main() { ${who}(); }\n`);
    t.end('dev:a', 'ended', edit('a'));
    t.end('dev:b', 'ended', edit('b'));
    t.end('tests:a');
    t.end('tests:b');
    await t.scriptsSettled();
    t.end('review:a');
    t.end('review:b');
    expect(t.step('merge:a')?.run?.status).toBe('done');
    const fix = t.started.at(-1) as Started;
    expect(fix.task).toContain('Merge-fix · b');
    expect(fix.cwd).toContain(join('worktrees', 'b'));
    expect(fix.prompt).toContain('lib/main.dart');
    // The fix session merges main into the module branch (keeping b), then ends.
    const main = execFileSync('git', ['symbolic-ref', '--short', 'HEAD'], { cwd: t.dir }).toString().trim();
    execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', 'merge', '-q', '-s', 'ours', '-m', 'fix', main], {
      cwd: fix.cwd,
    });
    store(t).updateSession(fix.id, { state: 'ended' });
    t.pipeline.advance(t.app.id);
    await t.scriptsSettled(); // check:b runs again before the merge
    expect(t.step('merge:b')?.run?.status).toBe('done');
    expect(readFileSync(join(t.dir, 'lib/main.dart'), 'utf8')).toContain('b();');
  });

  it('bugs from device QA reopen the owning module (2 rounds at most) and QA runs again', async () => {
    const t = setup({ auth: [] }, { device: () => true });
    t.pipeline.start(t.app.id, 'P5');
    t.end('foundation');
    await t.scriptsSettled();
    await buildLane(t, 'auth');
    await t.scriptsSettled();
    t.end('security');
    const bug = (n: number) => (cwd: string) => {
      mkdirSync(join(cwd, 'docs/08-bugs'), { recursive: true });
      writeFileSync(
        join(cwd, `docs/08-bugs/auth-${n}.md`),
        `---\nstatus: open\nmodule: auth\n---\n# Login crashes ${n}\n`,
      );
    };
    t.end('qa-device', 'ended', bug(1));
    const dev = t.started.filter((s) => s.task.includes('Develop · auth'));
    expect(dev).toHaveLength(2);
    expect(dev[1]?.prompt).toContain('docs/08-bugs/auth-1.md: Login crashes 1');
    expect(dev[1]?.prompt).toContain('round 1 of 2');
    expect(t.phase('P5')?.status).toBe('running');
    await buildLane(t, 'auth');
    t.end('qa-device', 'ended', bug(2));
    await buildLane(t, 'auth');
    t.end('qa-device', 'ended', bug(3)); // third round: no more automatic rounds
    expect(t.started.filter((s) => s.task.includes('Develop · auth'))).toHaveLength(3);
    expect(t.phase('P5')?.status).toBe('gate');
    expect(t.store.notifications(5).some((n) => /bugs? still open/.test(n.text))).toBe(true);
  });
});

const store = (t: ReturnType<typeof setup>) => t.store;

describe('device QA without tokens', () => {
  it('runs saved flows in-process and skips the device agent when every flow passes and every AC has one', async () => {
    const phone = simulatedPhone({ devices: 'List of devices attached\nemulator-5554 device model:Pixel_8\n' });
    const t = setup(
      { auth: [] },
      { device: () => true, phone: () => new Device(phone.runner, { sleep: async () => undefined }) },
    );
    writeFileSync(
      join(t.dir, 'docs/05-modules/auth.md'),
      '---\nid: auth\ndepends: []\n---\n# auth\n- AC-auth-01 sign in\n',
    );
    mkdirSync(join(t.dir, 'docs/07-tests/flows'), { recursive: true });
    writeFileSync(
      join(t.dir, 'docs/07-tests/flows/auth.yaml'),
      'name: Sign in\nappId: com.example.pantry\nac: [AC-auth-01]\n---\n- launchApp\n- tapOn: id=btn_sign_in\n- assertVisible: Welcome, Asha\n',
    );
    t.pipeline.start(t.app.id, 'P5');
    t.end('foundation');
    await t.scriptsSettled();
    await buildLane(t, 'auth');
    await t.scriptsSettled();
    t.end('security');
    await t.scriptsSettled();
    await vi.waitFor(() => expect(t.step('qa-device')?.run?.status).toBe('skipped'));
    expect(t.step('device:flows')?.run).toMatchObject({ status: 'passed', reason: '1/1 flows passed' });
    expect(t.step('qa-device')?.run?.reason).toMatch(/all 1 saved flows passed on emulator-5554/);
    expect(t.started.some((s) => s.role === 'qa-device')).toBe(false);
    expect(readFileSync(join(t.dir, 'docs/07-tests/device-run.md'), 'utf8')).toContain('| AC-auth-01 | Sign in');
    expect(phone.state.launched).toEqual(['com.example.pantry']);
    expect(t.phase('P5')?.status).toBe('gate');
  });
});

describe('pipeline: the tech lead in Build', () => {
  const escalate = (cwd: string, verdict = 'pass') =>
    writeFileSync(
      join(cwd, 'docs/08-reviews/auth.json'),
      JSON.stringify({
        verdict,
        issues: verdict === 'changes' ? [{ issue: 'missing offline state' }] : [],
        escalate: [{ issue: 'auth needs a new method on the frozen SessionRepo', why: 'interface change' }],
      }),
    );
  const decide =
    (decision: Record<string, unknown>, round = 1) =>
    (cwd: string) => {
      mkdirSync(join(cwd, 'docs/08-reviews'), { recursive: true });
      writeFileSync(join(cwd, `docs/08-reviews/auth.lead-${round}.json`), JSON.stringify(decision));
    };

  it('freezes the module DAG and the interfaces before any lane starts', async () => {
    const t = setup({ auth: [], garden: ['auth'] });
    mkdirSync(join(t.dir, 'docs/04-architecture'), { recursive: true });
    writeFileSync(
      join(t.dir, 'docs/04-architecture/system-design.md'),
      '# System design\n## 4. Interfaces frozen for Build\n### auth\n- SessionRepo.signIn(email, password)\n## 5. Environments\n- dev\n',
    );
    t.pipeline.start(t.app.id, 'P5');
    await t.scriptsSettled();
    expect(t.step('freeze')?.run).toMatchObject({
      status: 'passed',
      reason: '2 modules in 2 layers, interfaces frozen',
    });
    const frozen = readFileSync(join(t.dir, 'docs/04-architecture/interfaces.md'), 'utf8');
    expect(frozen).toContain('1. auth\n2. garden');
    expect(frozen).toContain('SessionRepo.signIn');
    expect(frozen).not.toContain('Environments');
    expect(t.step('dev:auth')?.after).toContain('freeze');
  });

  it('an escalation waits for the tech lead; "accept" merges the module', async () => {
    const t = setup({ auth: [] }, { device: () => true });
    t.pipeline.start(t.app.id, 'P5');
    t.end('foundation');
    await t.scriptsSettled();
    t.end('dev:auth');
    t.end('tests:auth');
    await t.scriptsSettled();
    expect(t.started.find((s) => s.task.includes('Review · auth'))?.prompt).toContain('"escalate"');
    t.end('review:auth', 'ended', (cwd) => escalate(cwd));
    expect(t.step('merge:auth')?.run?.status).not.toBe('done');
    const lead = t.started.at(-1) as Started;
    expect(lead.role).toBe('tech-lead');
    expect(lead.prompt).toContain('frozen SessionRepo');
    expect(t.pipeline.view(t.app.id).techLead.pending).toEqual([{ module: 'auth', kind: 'escalation' }]);
    t.end('lead:auth', 'ended', decide({ decision: 'accept', guidance: 'Add the method; recorded in interfaces.md' }));
    expect(t.step('merge:auth')?.run?.status).toBe('done');
    expect(t.pipeline.view(t.app.id).techLead.decisions).toMatchObject([
      { module: 'auth', kind: 'escalation', decision: 'accept', guidance: 'Add the method; recorded in interfaces.md' },
    ]);
  });

  it('"reassign" re-runs the developer on another model with the guidance; "escalate" blocks it and asks you', async () => {
    const t = setup({ auth: [] }, { device: () => true });
    t.pipeline.start(t.app.id, 'P5');
    t.end('foundation');
    await t.scriptsSettled();
    t.end('dev:auth');
    t.end('tests:auth');
    await t.scriptsSettled();
    t.end('review:auth', 'ended', (cwd) => escalate(cwd, 'changes'));
    t.end('lead:auth', 'ended', decide({ decision: 'reassign', guidance: 'Keep SessionRepo as is', model: 'opus' }));
    const dev = t.started.at(-1) as Started & { modelId?: string };
    expect(dev.task).toContain('Develop · auth');
    expect(dev.prompt).toContain('Keep SessionRepo as is');
    expect(dev.prompt).toContain('missing offline state');
    expect(dev.modelId).toBe('opus');
    // The next round escalates to you: the module blocks and a decision waits in Needs you.
    t.end('dev:auth');
    t.end('tests:auth');
    await t.scriptsSettled();
    t.end('review:auth', 'ended', (cwd) => escalate(cwd));
    t.end(
      'lead:auth',
      'ended',
      decide({ decision: 'escalate', guidance: 'Should guests keep their notes after sign-up?' }, 2),
    );
    expect(t.phase('P5')?.lanes.find((l) => l.module === 'auth')?.blocked).toMatch(/tech lead escalated it to you/);
    expect(t.store.needs().some((n) => n.type === 'DECISION' && /Should guests keep their notes/.test(n.detail))).toBe(
      true,
    );
  });

  it('a change after the build updates the plan in place, then amends only the modules it touches; it can be reverted', async () => {
    const t = setup({ auth: [], paywall: [] });
    t.pipeline.start(t.app.id, 'P5');
    t.end('foundation');
    await t.scriptsSettled();
    await buildLane(t, 'auth');
    await buildLane(t, 'paywall');
    const before = t.started.length;
    const c = t.pipeline.change(t.app.id, {
      title: 'Stripe instead of in-app purchase',
      instruction: 'Use the Stripe SDK for payments instead of Google Play in-app purchase.',
    });
    // One documents session, not a re-run of the phase.
    expect(t.started).toHaveLength(before + 1);
    const docs = t.started.at(-1) as Started;
    expect(docs).toMatchObject({ role: 'architect' });
    expect(docs.task).toMatch(/^Change · Stripe instead of in-app purchase · documents$/);
    expect(docs.prompt).toMatch(/Update them in place for this change only/);
    expect(docs.prompt).toContain(c.note.impact);
    expect(changesBrief(t.dir)).toMatch(/Stripe instead of in-app purchase .*open/);
    // The documents agent finds that only the paywall changes.
    writeFileSync(
      join(t.dir, c.note.impact),
      JSON.stringify({ summary: 'Payments move to Stripe.', files: ['docs/03-prd.md'], modules: ['paywall'] }),
    );
    t.store.updateSession(docs.id, { state: 'ended' });
    t.pipeline.advance(t.app.id);
    const after = t.started.slice(before + 1);
    expect(after.map((s) => s.task).filter((x) => /Develop/.test(x))).toEqual([
      expect.stringContaining('Develop · paywall'),
    ]);
    expect(after.some((s) => s.task.includes('auth'))).toBe(false);
    expect(after.find((s) => s.task.includes('Develop · paywall'))?.prompt).toMatch(
      /Change request from the owner[\s\S]*Amend it for this change only/,
    );
    expect(t.pipeline.changes(t.app.id).at(-1)).toMatchObject({ status: 'applied', amended: ['paywall'] });
    // The updated documents are committed before the module branches from them.
    expect(execFileSync('git', ['log', '--format=%s'], { cwd: t.dir }).toString()).toContain(
      'docs(change): Stripe instead of in-app purchase',
    );
    // Revert: the note is marked reverted and leaves the agents' context.
    expect(t.pipeline.revertChange(t.app.id, c.id).status).toBe('reverted');
    expect(changesBrief(t.dir)).toBeNull();
  });

  it('a narrow change asked after a passing review is a fix round, not a strike; a third one comes to you', async () => {
    const t = setup({ auth: [] }, { device: () => true });
    t.pipeline.start(t.app.id, 'P5');
    t.end('foundation');
    await t.scriptsSettled();
    const lane = () => t.phase('P5')?.lanes.find((l) => l.module === 'auth');
    for (let round = 1; round <= 3; round++) {
      t.end('dev:auth');
      t.end('tests:auth');
      await t.scriptsSettled();
      t.end('review:auth', 'ended', (cwd) => escalate(cwd)); // the review passed, with a question
      t.end('lead:auth', 'ended', decide({ decision: 'retry', guidance: 'Remove .agents/ from the branch' }, round));
      expect(lane()?.strikes).toBe(0);
      if (round < 3) {
        expect(lane()?.blocked).toBeFalsy();
        const dev = t.started.at(-1) as Started;
        expect(dev.task).toContain('Develop · auth');
        expect(dev.prompt).toContain(`fix round ${round} of 2`);
        expect(dev.prompt).toContain('Remove .agents/ from the branch');
      }
    }
    expect(lane()?.blocked).toMatch(/the review passed, but the tech lead asked for changes 3 times/);
  });
});
