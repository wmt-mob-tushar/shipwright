import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { Store } from '@shipwright/store';
import { describe, expect, it } from 'vitest';
import { ChatStore } from './chat';
import {
  applyProposal,
  type ControlApi,
  type ControlDeps,
  previewChangeSet,
  runTool,
  TOOLS,
  toolList,
  undoProposal,
} from './control';
import { startControlBridge } from './controlbridge';

type Call = [string, unknown];

/** A fake engine: two apps on disk, a pipeline view per app, sessions, and every call recorded. */
function setup() {
  const dir = mkdtempSync(join(tmpdir(), 'ctl-'));
  const store = new Store(join(dir, 'db.sqlite'));
  const chats = new ChatStore(store, join(dir, 'chats'));
  const calls: Call[] = [];
  const mk = (name: string) => {
    const path = join(dir, name);
    mkdirSync(join(path, 'docs'), { recursive: true });
    return store.registerApp({ name, path, color: '#178A4C' });
  };
  const pantry = mk('PantryPal');
  const fit = mk('FitStreak');
  const quick = mk('QuickInvoice');
  const status: Record<string, Record<string, string>> = {
    [pantry.id]: { P5: 'gate' },
    [fit.id]: { P4: 'approved' },
    [quick.id]: {},
  };
  const view = (appId: string) => ({
    app: { id: appId, name: '', path: '', status: 'active' },
    mode: store.getSetting(`app.${appId}.mode`, 'guided'),
    hold: false,
    phases: ['P2', 'P3', 'P4', 'P5', 'P6', 'P7'].map((id) => ({
      id,
      name: { P2: 'Research', P3: 'Plan', P4: 'Design', P5: 'Build', P6: 'Release', P7: 'Store' }[id]!,
      gate: `G${id.slice(1)}`,
      soon: null,
      status: status[appId]?.[id] ?? 'idle',
      steps: [],
      lanes: [],
    })),
    current: null,
    next: null,
    done: false,
    totals: { freshTokens: 0, usd: 0 },
  });
  const live = [
    {
      id: 'ses_live1',
      appId: quick.id,
      role: 'pm',
      task: 'P3 PRD',
      state: 'running',
      model: 'opus',
      freshTokens: 10,
      cacheReadTokens: 0,
      costUsd: 0.2,
      startedAt: '2999-01-01T00:00:00Z',
      lastEventAt: '2999-01-01T00:00:00Z',
      summary: null,
    },
  ];
  const rec =
    (name: string, ret: unknown = null) =>
    async (i?: unknown) => {
      calls.push([name, i]);
      return ret;
    };
  const api: ControlApi = {
    apps: {
      list: async () => store.apps().map((a) => ({ ...a, running: 0, spend: { costUsd: 1.5 } })),
      create: async (i) => {
        calls.push(['apps.create', i]);
        const a = mk(i.name);
        return { app: { id: a.id, name: a.name, path: a.path } };
      },
      configureCrew: rec('apps.configureCrew'),
    },
    pipeline: {
      view: async ({ appId }) => view(appId),
      start: rec('pipeline.start'),
      decide: rec('pipeline.decide'),
      log: async () => ({ text: 'ok' }),
      change: async (i: unknown) => {
        calls.push(['pipeline.change', i]);
        return { id: 'chg_1', result: ['Updating the plan documents in place'], docsSession: 'ses_docs' };
      },
      revertChange: async (i: unknown) => {
        calls.push(['pipeline.revertChange', i]);
        return { result: ['Documents restored: docs/03-prd.md'] };
      },
    },
    sessions: {
      list: async (i) => (i.states ? live : live).filter((s) => !i.appId || s.appId === i.appId),
      lines: async () => [{ kind: 'text', text: 'Writing the PRD' }],
      pause: rec('sessions.pause'),
      resume: rec('sessions.resume'),
      stop: rec('sessions.stop'),
      send: rec('sessions.send'),
    },
    needs: { list: async () => [], resolve: rec('needs.resolve') },
    notifications: { list: async () => [] },
    spend: { summary: async () => ({ monthUsd: 54.6, monthCapUsd: 150, todayTokens: 1000 }) },
    accounts: { list: async () => ({ accounts: [{ label: 'Claude', kind: 'claude_login', health: 'healthy' }] }) },
    providers: { overview: async () => ({ providers: [] }), test: async () => [{ label: 'claude', status: 'pass' }] },
    harnesses: { list: async () => [] },
    routing: {
      roles: async () => store.roles(),
      setRole: rec('routing.setRole'),
      preset: async () => 'balanced',
      decisions: async () => [],
      applyPreset: rec('routing.applyPreset'),
    },
    crew: {
      overview: async () => ({ gaps: [{ kind: 'skill', name: 'paywall-flutter' }] }),
      find: async () => ({ local: [], remote: { items: [] } }),
      install: rec('crew.install'),
      generate: rec('crew.generate'),
    },
    ops: { devices: async () => ({ devices: [{ serial: 'emulator-5554', state: 'device' }] }) },
    publish: { precheck: async () => ({ checks: [] }) },
    docs: {
      tree: async () => ({ files: [{ path: 'docs/03-prd.md' }] }),
      read: async ({ path }) => (path === 'docs/03-prd.md' ? { text: '# PRD' } : null),
    },
    doctor: { events: async () => [] },
    cache: { stats: async () => ({ savedUsd: 3 }) },
    requirements: {
      forApp: async (i) => {
        calls.push(['requirements.forApp', i]);
        return {
          appId: i.appId,
          phases: [i.phase ?? 'P3'],
          required: 1,
          optional: 1,
          items: [
            { id: 'harness:codex', kind: 'install', required: true, link: '/settings/harnesses' },
            { id: 'service:supabase', kind: 'connect', required: false, link: '/settings/connections' },
          ],
        };
      },
    },
    analytics: {
      app: async (i) => {
        calls.push(['analytics.app', i]);
        return { appId: i.appId, sources: [{ id: 'supabase', state: 'connected' }], supabase: { users: { ok: true } } };
      },
    },
    adminConfig: {
      view: async (i) => {
        calls.push(['adminConfig.view', i]);
        return { appId: i.appId, keys: [{ key: 'max_photos', values: { production: { value: 8 } } }], writable: true };
      },
    },
  };
  const deps: ControlDeps = {
    store,
    chats,
    api,
    estimate: (role) => ({ usd: role === 'mobile-dev' ? 1 : 0.5, freshTokens: 1000 }),
    autopilot: (appId) => {
      calls.push(['autopilot', appId]);
      return [];
    },
    woken: () => ['analyst-a', 'analyst-b', 'reconcile', 'pm', 'architect', 'mobile-dev', 'reviewer'],
    teamOf: (r) => (r === 'mobile-dev' ? 'mobile' : 'product'),
  };
  return { store, chats, deps, calls, apps: { pantry, fit, quick }, dir };
}

const json = (t: string) => JSON.parse(t);

describe('control tools: reading', () => {
  it('read_requirements returns what the next phase needs, required and optional', async () => {
    const { deps, calls, apps } = setup();
    const r = await runTool(deps, 'read_requirements', { appId: apps.pantry.id, phase: 'P5' }, { chatId: null });
    const data = json(r.text);
    expect(data.items.map((i: { id: string; required: boolean }) => [i.id, i.required])).toEqual([
      ['harness:codex', true],
      ['service:supabase', false],
    ]);
    expect(calls).toContainEqual(['requirements.forApp', { appId: apps.pantry.id, phase: 'P5' }]);
    const noApi = { ...deps, api: { ...deps.api, requirements: undefined } };
    const bare = await runTool(noApi, 'read_requirements', { appId: apps.pantry.id }, { chatId: null });
    expect(bare.isError).toBe(true);
  });

  it('read_app_analytics and read_admin_config read through the API and never write', async () => {
    const { deps, calls, apps } = setup();
    const a = json((await runTool(deps, 'read_app_analytics', { appId: apps.pantry.id }, { chatId: null })).text);
    expect(a.sources[0]).toEqual({ id: 'supabase', state: 'connected' });
    expect(calls).toContainEqual(['analytics.app', { appId: apps.pantry.id, fresh: false }]);
    const c = json((await runTool(deps, 'read_admin_config', { appId: apps.pantry.id }, { chatId: null })).text);
    expect(c.keys[0].key).toBe('max_photos');
    const noApi = { ...deps, api: { ...deps.api, analytics: undefined, adminConfig: undefined } };
    expect((await runTool(noApi, 'read_app_analytics', { appId: apps.pantry.id }, { chatId: null })).isError).toBe(
      true,
    );
    expect((await runTool(noApi, 'read_admin_config', { appId: apps.pantry.id }, { chatId: null })).isError).toBe(true);
  });

  it('lists every tool with a JSON schema', () => {
    const list = toolList();
    expect(list.length).toBe(TOOLS.length);
    for (const t of list) expect((t.inputSchema as { type?: string }).type).toBe('object');
    for (const n of ['read_status', 'read_app', 'list_sessions', 'read_devices', 'read_doc', 'propose_change_set'])
      expect(list.some((t) => t.name === n)).toBe(true);
  });

  it('read_status answers from live data and adds a looked-at chip', async () => {
    const { deps, chats } = setup();
    const c = chats.create({ scope: 'all' });
    chats.add(c.id, 'user', 'How is everything?');
    const r = await runTool(deps, 'read_status', {}, { chatId: c.id });
    const data = json(r.text);
    expect(data.apps.map((a: { name: string }) => a.name)).toEqual(['PantryPal', 'FitStreak', 'QuickInvoice']);
    expect(data.apps[0].waitingGate).toBe('G5 Build');
    expect(data.budget.monthUsd).toBe(54.6);
    expect(data.accounts[0].health).toBe('healthy');
    expect(chats.messages(c.id).at(-1)!.parts).toEqual([
      { type: 'looked', items: ['Apps, Needs you, budget, accounts'] },
    ]);
  });

  it('reads sessions, docs, devices and allow-listed settings only', async () => {
    const { deps, store } = setup();
    const ctx = { chatId: null };
    expect(json((await runTool(deps, 'read_session', { id: 'ses_live1' }, ctx)).text).last).toEqual([
      'text: Writing the PRD',
    ]);
    expect((await runTool(deps, 'read_doc', { appId: 'x', path: 'docs/03-prd.md' }, ctx)).text).toBe('# PRD');
    expect(json((await runTool(deps, 'read_devices', {}, ctx)).text).devices[0].serial).toBe('emulator-5554');
    store.setSetting('budget.monthUsd', 150);
    store.setSetting('tools.device.token', 'secret');
    expect(json((await runTool(deps, 'read_settings', { prefix: 'budget.' }, ctx)).text)).toEqual([
      { key: 'budget.monthUsd', value: 150 },
    ]);
    expect((await runTool(deps, 'read_settings', { prefix: 'tools.' }, ctx)).text).not.toContain('secret');
    expect((await runTool(deps, 'read_settings', { prefix: 'session.' }, ctx)).isError).toBe(true);
    expect((await runTool(deps, 'nope', {}, ctx)).isError).toBe(true);
    expect((await runTool(deps, 'read_app', {}, ctx)).text).toMatch(/Bad input/);
  });
});

describe('control tools: acting only on your click', () => {
  it('pausing a session and putting an app on hold run at once; the rest become buttons', async () => {
    const { deps, chats, calls, store, apps } = setup();
    const c = chats.create({ scope: 'all' });
    await runTool(deps, 'pause_session', { id: 'ses_live1' }, { chatId: c.id });
    await runTool(deps, 'set_hold', { appId: apps.fit.id, on: true }, { chatId: c.id });
    expect(calls).toContainEqual(['sessions.pause', { id: 'ses_live1' }]);
    expect(store.getSetting(`app.${apps.fit.id}.hold`, false)).toBe(true);

    const r = await runTool(
      deps,
      'decide_gate',
      { appId: apps.pantry.id, phase: 'P5', decision: 'approved' },
      { chatId: c.id },
    );
    expect(json(r.text).status).toMatch(/waiting/);
    expect(calls.some(([n]) => n === 'pipeline.decide')).toBe(false);
    const part = chats
      .messages(c.id)
      .at(-1)!
      .parts.find((p) => p.type === 'action');
    expect(part).toMatchObject({ type: 'action', label: 'Approve P5 gate' });
    await applyProposal(deps, (part as { proposalId: string }).proposalId);
    expect(calls).toContainEqual([
      'pipeline.decide',
      { appId: apps.pantry.id, phase: 'P5', decision: 'approved', comment: null },
    ]);
  });

  it('a change to a built app is one targeted change (documents, then its modules), not a phase re-run', async () => {
    const { deps, chats, calls, apps } = setup();
    const c = chats.create({ scope: `app:${apps.pantry.id}` });
    await runTool(
      deps,
      'propose_app_change',
      {
        appId: apps.pantry.id,
        title: 'Stripe instead of in-app purchase',
        instruction: 'Use the Stripe SDK for payments.',
        modules: ['paywall'],
      },
      { chatId: c.id },
    );
    expect(calls.some(([n]) => n === 'pipeline.change')).toBe(false); // a button first
    const part = chats
      .messages(c.id)
      .at(-1)!
      .parts.find((p) => p.type === 'action');
    expect(part).toMatchObject({ label: 'Apply change' });
    await applyProposal(deps, (part as { proposalId: string }).proposalId);
    expect(calls).toContainEqual([
      'pipeline.change',
      {
        appId: apps.pantry.id,
        title: 'Stripe instead of in-app purchase',
        instruction: 'Use the Stripe SDK for payments.',
        modules: ['paywall'],
        docs: true,
      },
    ]);
    expect(calls.some(([n]) => n === 'pipeline.start' || n === 'pipeline.decide')).toBe(false);
    await runTool(deps, 'revert_app_change', { appId: apps.pantry.id, id: 'chg_1' }, { chatId: c.id });
    const rev = chats.proposals(c.id).find((p) => p.status !== 'applied');
    await applyProposal(deps, rev!.id);
    expect(calls).toContainEqual(['pipeline.revertChange', { appId: apps.pantry.id, id: 'chg_1' }]);
  });

  it('a proposal applies once', async () => {
    const { deps, chats } = setup();
    const c = chats.create({ scope: 'all' });
    await runTool(deps, 'stop_session', { id: 'ses_live1' }, { chatId: c.id });
    const p = chats.proposals(c.id)[0]!;
    await applyProposal(deps, p.id);
    await expect(applyProposal(deps, p.id)).rejects.toThrow(/Already applied/);
  });

  it('autopilot from Rivet needs a click; guided applies at once', async () => {
    const { deps, chats, store, apps, calls } = setup();
    const c = chats.create({ scope: `app:${apps.pantry.id}` });
    await runTool(deps, 'set_mode', { mode: 'autopilot' }, { chatId: c.id });
    expect(store.getSetting(`app.${apps.pantry.id}.mode`, 'guided')).toBe('guided');
    await applyProposal(deps, chats.proposals(c.id)[0]!.id);
    expect(store.getSetting(`app.${apps.pantry.id}.mode`, 'guided')).toBe('autopilot');
    expect(calls).toContainEqual(['autopilot', apps.pantry.id]);
    await runTool(deps, 'set_mode', { mode: 'guided' }, { chatId: c.id });
    expect(store.getSetting(`app.${apps.pantry.id}.mode`, 'guided')).toBe('guided');
  });

  it('new app: choices, brief, plan card, then Start building creates the app, files docs and starts research', async () => {
    const { deps, chats, calls, store, dir } = setup();
    const c = chats.create({ scope: 'new' });
    const src = join(dir, 'SplitNest-pitch.pdf');
    writeFileSync(src, '%PDF');
    const files = chats.attach(c.id, [src]);
    chats.add(c.id, 'user', 'Flatmates app', files);
    await runTool(
      deps,
      'ask_choices',
      { rows: [{ key: 'stack' }, { key: 'backend', selected: 'Firebase' }] },
      { chatId: c.id },
    );
    const choice = chats.messages(c.id).at(-1)!;
    chats.choose(choice.id, 'stack', 'React Native');
    const d = await runTool(
      deps,
      'draft_intake',
      {
        name: 'SplitNest',
        idea: 'Split rent, bills and groceries',
        audience: 'Flatmates 20–35',
        mustHave: ['rent split'],
        brand: ['#2F6B5A'],
      },
      { chatId: c.id },
    );
    expect(json(d.text).markdown).toContain('# SplitNest: intake');
    expect(chats.get(c.id)!.title).toBe('SplitNest — new app');
    const r = await runTool(
      deps,
      'propose_plan',
      { modules: ['Auth', 'Rent', 'Bills'], skipDiscovery: true, researchLight: true, mode: 'autopilot' },
      { chatId: c.id },
    );
    expect(json(r.text).note).toMatch(/Nothing starts/);
    const plan = chats
      .messages(c.id)
      .at(-1)!
      .parts.find((p) => p.type === 'plan')!;
    expect(plan).toMatchObject({ type: 'plan', modules: 3, gates: 6, autoGates: 4 });
    expect(calls.some(([n]) => n === 'apps.create')).toBe(false);

    const out = await applyProposal(deps, (plan as { proposalId: string }).proposalId);
    const create = calls.find(([n]) => n === 'apps.create')![1] as {
      stack: { mobile: string; backend: string };
      discovery: boolean;
    };
    expect(create.stack).toMatchObject({ mobile: 'react-native', backend: 'firebase' });
    expect(create.discovery).toBe(true);
    expect(calls).toContainEqual(['pipeline.start', { appId: out.appId, phase: 'P2' }]);
    const app = store.apps().find((a) => a.id === out.appId)!;
    expect(readFileSync(join(app.path, 'docs', '00-intake.md'), 'utf8')).toContain('Split rent');
    expect(existsSync(join(app.path, 'docs', 'inputs', 'SplitNest-pitch.pdf'))).toBe(true);
    expect(readFileSync(join(app.path, 'docs', 'inputs', 'README.md'), 'utf8')).toContain('03-prd seed');
    expect(store.getSetting(`app.${out.appId}.mode`, 'guided')).toBe('autopilot');
    expect(chats.get(c.id)!.scope).toBe(`app:${out.appId}`);
  });

  it('Start building respects hold', async () => {
    const { deps, chats, calls, store, apps } = setup();
    store.setSetting(`app.${apps.fit.id}.hold`, true);
    const c = chats.create({ scope: `app:${apps.fit.id}` });
    await runTool(deps, 'propose_plan', { modules: ['A'] }, { chatId: c.id });
    const r = await applyProposal(deps, chats.proposals(c.id)[0]!.id);
    expect(r.items.some((i) => i.state === 'waiting' && /hold/.test(i.text))).toBe(true);
    expect(calls.some(([n]) => n === 'pipeline.start')).toBe(false);
  });
});

describe('change sets', () => {
  const propose = async (s: ReturnType<typeof setup>) => {
    const c = s.chats.create({ scope: 'all' });
    await runTool(
      s.deps,
      'propose_change_set',
      {
        title: 'Paywall and analytics',
        apps: [
          {
            appId: s.apps.pantry.id,
            what: 'Paywall module + analytics events, re-run G5',
            roles: ['mobile-dev'],
            phase: 'P5',
            note: 'Yearly first.',
          },
          {
            appId: s.apps.fit.id,
            what: 'Paywall screen in Pencil, re-check at G4',
            roles: ['screens'],
            phase: 'P4',
            note: 'Yearly first.',
          },
          {
            appId: s.apps.quick.id,
            what: 'Note in the PRD only',
            roles: ['pm'],
            phase: null,
            note: 'Add a restore link.',
          },
        ],
        defaults: [
          { key: 'analytics', label: 'Analytics', value: 'Firebase + Clarity' },
          { key: 'paywallOrder', label: 'Paywall order', value: 'Yearly first' },
        ],
        callout: 'The Restore link fixes App Store rule 3.1.2.',
      },
      { chatId: c.id },
    );
    return { c, p: s.chats.proposals(c.id)[0]! };
  };

  it('shows a table with cost per app and changes nothing yet', async () => {
    const s = setup();
    const { c } = await propose(s);
    const cs = s.chats
      .messages(c.id)
      .at(-1)!
      .parts.find((p) => p.type === 'changeset')!;
    expect(cs).toMatchObject({ type: 'changeset', usd: 2 });
    expect((cs as { rows: { app: string; teams: string[] }[] }).rows.map((r) => r.app)).toEqual([
      'PantryPal',
      'FitStreak',
      'QuickInvoice',
    ]);
    expect(s.store.getSetting('defaults.analytics', null)).toBeNull();
    expect(s.calls).toEqual([]);
    expect(s.chats.get(c.id)!.title).toBe('Paywall and analytics');
  });

  it('applies per app through the pipeline, sets the defaults, and undoes it all', async () => {
    const s = setup();
    const { p } = await propose(s);
    const preview = previewChangeSet(s.deps, p.id);
    expect(preview.defaults).toEqual([
      { key: 'defaults.analytics', from: null, to: 'Firebase + Clarity' },
      { key: 'defaults.paywallOrder', from: null, to: 'Yearly first' },
    ]);
    const r = await applyProposal(s.deps, p.id);
    // Each app gets one targeted change (documents in place, then only the modules it touches): no phase is
    // rejected or started again.
    expect(s.calls).toContainEqual([
      'pipeline.change',
      {
        appId: s.apps.pantry.id,
        title: 'Paywall and analytics',
        instruction: 'Paywall module + analytics events, re-run G5\n\nYearly first.',
        docs: true,
      },
    ]);
    expect(s.calls.filter(([n]) => n === 'pipeline.change')).toHaveLength(3);
    expect(s.calls.some(([n]) => n === 'pipeline.decide' || n === 'pipeline.start')).toBe(false);
    // QuickInvoice's PM is running: it also gets the note as a message.
    expect(s.calls.find(([n]) => n === 'sessions.send')![1]).toMatchObject({ id: 'ses_live1' });
    expect(r.items[0]!.text).toMatch(/Settings › Defaults: analytics set to Firebase \+ Clarity/);
    expect(s.store.getSetting('defaults.analytics', null)).toBe('Firebase + Clarity');
    expect(s.chats.proposal(p.id)!.status).toBe('applied');

    const u = await undoProposal(s.deps, p.id);
    expect(s.store.getSetting('defaults.analytics', null)).toBeNull();
    expect(s.calls.filter(([n]) => n === 'pipeline.revertChange')).toHaveLength(3);
    expect(u.items.some((i) => /restored/.test(i.text))).toBe(true);
    expect(s.chats.proposal(p.id)!.status).toBe('undone');
    await expect(undoProposal(s.deps, p.id)).rejects.toThrow(/Nothing applied/);
  });

  it('Pick apps applies only to the apps you keep, and a held app only gets its note', async () => {
    const s = setup();
    s.store.setSetting(`app.${s.apps.fit.id}.hold`, true);
    const { p } = await propose(s);
    const r = await applyProposal(s.deps, p.id, { appIds: [s.apps.fit.id], alsoNewApps: false });
    expect(r.items.find((i) => i.text.startsWith('FitStreak'))).toMatchObject({ state: 'waiting' });
    expect(s.calls.filter(([n]) => n.startsWith('pipeline.'))).toEqual([]);
    expect(s.store.getSetting('defaults.applyToNewApps', true)).toBe(false);
    expect(existsSync(join(s.apps.pantry.path, 'docs', 'changes'))).toBe(false);
  });
});

describe('control MCP server (stdio → app)', () => {
  it('answers initialize, tools/list and tools/call through the loopback bridge', async () => {
    const s = setup();
    const c = s.chats.create({ scope: 'all' });
    const bridge = await startControlBridge({
      dir: join(s.dir, 'mcp'),
      list: toolList,
      run: (name, args, session) => runTool(s.deps, name, args, { chatId: session === 'ses_rivet' ? c.id : null }),
    });
    const child = spawn(process.execPath.includes('bun') ? 'node' : process.execPath, [bridge.script], {
      env: {
        ...process.env,
        SHIPWRIGHT_CONTROL_URL: bridge.url,
        SHIPWRIGHT_CONTROL_TOKEN: bridge.token,
        SHIPWRIGHT_SESSION: 'ses_rivet',
      },
      stdio: ['pipe', 'pipe', 'inherit'],
    });
    const replies = new Map<number, unknown>();
    const waiters = new Map<number, (v: unknown) => void>();
    createInterface({ input: child.stdout }).on('line', (l) => {
      const m = JSON.parse(l);
      waiters.get(m.id)?.(m);
      replies.set(m.id, m);
    });
    const ask = (id: number, method: string, params?: unknown) =>
      new Promise<{ result?: { tools?: { name: string }[]; content?: { text: string }[]; protocolVersion?: string } }>(
        (r) => {
          waiters.set(id, r as (v: unknown) => void);
          child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
        },
      );
    try {
      expect((await ask(1, 'initialize', { protocolVersion: '2025-06-18' })).result?.protocolVersion).toBe(
        '2025-06-18',
      );
      child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' })}\n`);
      const tools = (await ask(2, 'tools/list')).result!.tools!;
      expect(tools.map((t) => t.name)).toContain('read_status');
      const r = await ask(3, 'tools/call', { name: 'read_budget_missing', arguments: {} });
      expect(r.result!.content![0]!.text).toMatch(/Unknown tool/);
      const st = await ask(4, 'tools/call', { name: 'read_status', arguments: {} });
      expect(JSON.parse(st.result!.content![0]!.text).apps).toHaveLength(3);
      // The call came from Rivet's session, so its chat got the looked-at chip.
      expect(s.chats.messages(c.id).at(-1)?.parts[0]).toMatchObject({ type: 'looked' });
      const bad = await fetch(`${bridge.url}/tools`);
      expect(bad.status).toBe(401);
    } finally {
      child.kill();
      bridge.close();
    }
  });
});

describe('control tools: CI/CD', () => {
  it('read_ci_status reads; propose_ci_run only runs the workflow when the button is clicked', async () => {
    const { deps, chats, calls, apps } = setup();
    const api: ControlApi = {
      ...deps.api,
      ci: {
        status: async (i) => {
          calls.push(['ci.status', i]);
          return { appId: i.appId, ready: true, iosEnabled: false, runs: [], secrets: { android: [] } };
        },
        run: async (i) => {
          calls.push(['ci.run', i]);
          return { workflow: i.workflow, ref: 'develop' };
        },
      },
    };
    const d = { ...deps, api };
    const s = json((await runTool(d, 'read_ci_status', { appId: apps.pantry.id }, { chatId: null })).text);
    expect(s).toMatchObject({ ready: true, iosEnabled: false });
    expect(s.secrets).toBeUndefined();
    const c = chats.create({ scope: 'all' });
    await runTool(d, 'propose_ci_run', { appId: apps.pantry.id, workflow: 'android' }, { chatId: c.id });
    expect(calls.some(([n]) => n === 'ci.run')).toBe(false);
    await applyProposal(d, chats.proposals(c.id)[0]!.id);
    expect(calls).toContainEqual(['ci.run', { appId: apps.pantry.id, workflow: 'android', confirm: true }]);
    const bare = await runTool(deps, 'read_ci_status', { appId: apps.pantry.id }, { chatId: null });
    expect(bare.isError).toBe(true);
  });

  it('create_app without platforms uses the default: Android only', async () => {
    const { deps, chats } = setup();
    const c = chats.create({ scope: 'all' });
    await runTool(
      deps,
      'create_app',
      { name: 'Trailmix', idea: 'Plan hikes with friends and share routes' },
      { chatId: c.id },
    );
    const p = chats.proposals(c.id)[0]!;
    const create = (p.payload as { input: { create: { platforms: unknown } } }).input.create;
    expect(create.platforms).toEqual({ android: true, ios: false });
  });
});
