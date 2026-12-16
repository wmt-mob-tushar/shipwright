import type { Account, SessionRow } from '@shipwright/shared';
import { Store } from '@shipwright/store';
import { describe, expect, it } from 'vitest';
import { buildOverview, cliDetector, hourHealth, median } from './providers';

const acc = (id: string, kind: Account['kind'], label: string, extra: Partial<Account> = {}): Account => ({
  id,
  kind,
  label,
  owner: 'you',
  configDir: null,
  keyName: kind.endsWith('_key') ? `${id.toUpperCase()}_KEY` : null,
  plan: null,
  health: 'healthy',
  coolingUntil: null,
  reservePct: 0,
  slotsMax: 2,
  monthCapUsd: null,
  ...extra,
});

function session(
  store: Store,
  id: string,
  appId: string,
  role: string,
  accountId: string,
  state: string,
  extra: Partial<SessionRow> = {},
) {
  const t = new Date(Date.now() - 10 * 60_000).toISOString();
  store.insertSession({
    id,
    appId,
    role,
    task: 'P5 Build · Scanner',
    cli: 'claude',
    accountId,
    model: 'sonnet',
    effort: 'medium',
    cwd: '/tmp',
    pid: null,
    state: state as SessionRow['state'],
    parentId: null,
    lineage: 'new',
    cliSessionId: null,
    turns: 1,
    freshTokens: 1000,
    cacheReadTokens: 4000,
    outputTokens: 200,
    costUsd: 0.1,
    startedAt: t,
    lastEventAt: t,
    transcriptPath: null,
    summary: null,
    command: '',
    ...extra,
  });
}

const deps = (store: Store) => ({
  store,
  teamOf: (r: string) => (r === 'qa-runner' ? 'qa' : 'mobile'),
  roleLabel: (r: string) => r,
  keyStored: () => true,
  keySpend: () => 12,
  clis: {
    claude: { bin: 'claude', version: '2.1.3', onPath: true },
    codex: null,
    gemini: { bin: 'gemini', version: '0.9.0', onPath: true },
  },
});

describe('providers overview', () => {
  it('builds cards, flow, health and live requests from stored activity', () => {
    const store = new Store(':memory:');
    const app = store.registerApp({ name: 'PantryPal', path: '/tmp/p', color: '#D23B2E' });
    store.upsertAccount(acc('acc_max', 'claude_login', 'Claude Max'));
    store.upsertAccount(acc('acc_keyb', 'anthropic_key', 'Anthropic key B', { monthCapUsd: 40 }));
    store.setAccountHealth('acc_keyb', 'cooling', new Date(Date.now() + 40_000).toISOString(), 1);
    store.setUsage({
      accountId: 'acc_max',
      window: '5h',
      usedPct: 82,
      resetsAt: null,
      source: 'test',
      readAt: new Date().toISOString(),
    });
    store.setChain('mobile-dev', [
      { accountId: 'acc_max', model: 'sonnet' },
      { accountId: 'acc_keyb', model: 'sonnet' },
    ]);
    session(store, 'ses_1', app.id, 'mobile-dev', 'acc_max', 'ended');
    session(store, 'ses_2', app.id, 'qa-runner', 'acc_max', 'failed');
    session(store, 'ses_3', app.id, 'mobile-dev', 'acc_keyb', 'waiting');
    store.event('session.limited', {}, { subject: 'ses_3' });
    session(store, 'ses_4', app.id, 'mobile-dev', 'acc_max', 'running', { parentId: 'ses_3', lineage: 'handoff' });
    store.updateSession('ses_1', { state: 'ended' }, 'session.started');
    store.addLine('ses_1', 'text', 'hi');

    const o = buildOverview(deps(store));
    const max = o.providers.find((p) => p.id === 'acc_max')!;
    expect(max).toMatchObject({ status: 'healthy', priority: 1, requestsToday: 3, windowRequests: 3 });
    expect(max.meter).toMatchObject({ label: '5-hour window', right: '82%' });
    expect(max.errorPct).toBeCloseTo(100 / 3);
    expect(max.firstTokenMs).not.toBeNull();
    expect(max.hours).toHaveLength(24);
    expect(max.hours.slice(-2)).toContain('down'); // a failure 10 minutes ago
    const keyb = o.providers.find((p) => p.id === 'acc_keyb')!;
    expect(keyb.status).toBe('cooling');
    expect(keyb.statusText).toMatch(/^Cooling down · retry in \d+ s$/);
    expect(keyb.meter).toMatchObject({ label: '$12 of $40', right: '30%' });
    expect(keyb.priority).toBe(2);

    // Not set up: the ChatGPT plan is not connected (codex not installed), the OpenAI key is off, Gemini is found.
    expect(o.providers.find((p) => p.id === 'slot:codex_login')).toMatchObject({
      status: 'not-connected',
      meter: { label: 'codex not installed' },
    });
    expect(o.providers.find((p) => p.id === 'slot:openai_key')?.status).toBe('off');
    expect(o.providers.find((p) => p.id === 'cli:gemini')).toMatchObject({
      status: 'off',
      kindLabel: 'Gemini CLI · gemini 0.9.0',
    });
    expect(o.providers.find((p) => p.id === 'cli:ollama')).toBeUndefined();
    expect(o.summary).toMatchObject({ connected: 2, healthy: 1, cooling: 1, notConnected: 1 });

    expect(o.flow.total).toBe(4);
    expect(o.flow.apps[0]).toMatchObject({ name: 'PantryPal', n: 4, phase: 'P5 Build' });
    expect(o.flow.teams.map((t) => [t.label, t.n])).toEqual([
      ['Mobile', 3],
      ['QA', 1],
    ]);
    expect(o.flow.links).toEqual(expect.arrayContaining([{ from: 'router', to: 'prov:acc_max', n: 3 }]));

    const byId = Object.fromEntries(o.requests.map((r) => [r.id, r]));
    expect(byId.ses_3?.result).toEqual({ tone: 'research', text: '429 → retried' });
    expect(byId.ses_4?.provider).toBe('Anthropic key B → Claude Max');
    expect(byId.ses_4?.result.text).toBe('streaming');
    expect(byId.ses_2?.result.text).toBe('failed');
    expect(byId.ses_1?.result.text).toBe('ok');
    expect(o.live).toBe(1);
  });

  it('lists the calls running now as live routes, a long one from before the window too', () => {
    const store = new Store(':memory:');
    const app = store.registerApp({ name: 'PantryPal', path: '/tmp/p', color: '#D23B2E' });
    store.upsertAccount(acc('acc_max', 'claude_login', 'Claude Max'));
    session(store, 'ses_now', app.id, 'mobile-dev', 'acc_max', 'running');
    // Started three hours ago and still running: outside the 60-minute window, still drawn.
    session(store, 'ses_long', app.id, 'qa-runner', 'acc_max', 'running', {
      startedAt: new Date(Date.now() - 3 * 3600_000).toISOString(),
    });
    session(store, 'ses_done', app.id, 'mobile-dev', 'acc_max', 'ended');
    const o = buildOverview({ ...deps(store), windowMin: 60 });
    expect(o.flow.live.map((l) => [l.id, l.appId, l.team, l.accountId]).sort()).toEqual([
      ['ses_long', app.id, 'qa', 'acc_max'],
      ['ses_now', app.id, 'mobile', 'acc_max'],
    ]);
    // Its app and team are on the map, so the route has somewhere to go.
    expect(o.flow.teams.map((t) => t.team).sort()).toEqual(['mobile', 'qa']);
    expect(o.flow.links).toEqual(expect.arrayContaining([{ from: 'team:qa', to: 'router', n: 1 }]));
  });

  it('works out medians and hour health', () => {
    expect(median([])).toBeNull();
    expect(median([5, 1, 3])).toBe(3);
    expect(median([1, 2, 3, 4])).toBe(3);
    expect(hourHealth(undefined)).toBe('standby');
    expect(hourHealth({ requests: 2, failed: 0, limited: 1, health: [] })).toBe('cooling');
    expect(hourHealth({ requests: 0, failed: 0, limited: 0, health: ['expired'] })).toBe('down');
    expect(hourHealth({ requests: 3, failed: 0, limited: 0, health: [] })).toBe('healthy');
  });

  it('detects CLIs once and caches the versions', async () => {
    let calls = 0;
    const detect = cliDetector(
      (b) => (b === 'claude' || b === 'ollama' ? `/bin/${b}` : null),
      () => true,
      async (cmd) => {
        calls++;
        return {
          ok: true,
          stdout: cmd.endsWith('ollama') ? 'ollama version is 0.5.7' : '2.1.3 (Claude Code)',
          stderr: '',
        };
      },
    );
    const a = await detect();
    expect(a.claude).toEqual({ bin: 'claude', version: '2.1.3', onPath: true });
    expect(a.ollama?.version).toBe('0.5.7');
    expect(a.codex).toBeNull();
    await detect();
    expect(calls).toBe(2);
  });
});
