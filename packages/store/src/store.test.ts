import { describe, expect, it } from 'vitest';
import { Store } from './index';

const fresh = () => new Store(':memory:');

describe('Store', () => {
  it('applies migrations once and records every write as an event', () => {
    const s = fresh();
    const app = s.registerApp({ name: 'PantryPal', path: '/tmp/pantrypal' });
    expect(s.apps()).toHaveLength(1);
    expect(s.events({ type: 'app.registered' })[0]?.subject).toBe(app.id);
  });

  it('upserts accounts and tracks health and usage', () => {
    const s = fresh();
    s.upsertAccount({
      id: 'acc_max',
      kind: 'claude_login',
      label: 'Claude Max',
      owner: 'you',
      configDir: '/home/u/.claude',
      keyName: null,
      plan: 'Max 20x',
      health: 'healthy',
      coolingUntil: null,
      reservePct: 20,
      slotsMax: 4,
      monthCapUsd: null,
    });
    s.setAccountHealth('acc_max', 'cooling', '2026-12-09T10:00:00.000Z', 1);
    s.setUsage({
      accountId: 'acc_max',
      window: '5h',
      usedPct: 62,
      resetsAt: null,
      source: 'test',
      readAt: '2026-12-09T09:00:00.000Z',
    });
    s.setUsage({
      accountId: 'acc_max',
      window: '5h',
      usedPct: 70,
      resetsAt: null,
      source: 'test',
      readAt: '2026-12-09T09:10:00.000Z',
    });
    expect(s.account('acc_max')?.health).toBe('cooling');
    expect(s.accountFailures('acc_max')).toBe(1);
    expect(s.usage('acc_max')).toEqual([expect.objectContaining({ window: '5h', usedPct: 70 })]);
  });

  it('accumulates spend per day and model', () => {
    const s = fresh();
    const base = { appId: null, provider: 'claude', model: 'sonnet', cacheTokens: 0, outputTokens: 10 };
    s.addSpend({ ...base, freshTokens: 100, costUsd: 0.5 });
    s.addSpend({ ...base, freshTokens: 50, costUsd: 0.25 });
    expect(s.spend({ since: '2000-01-01' })).toMatchObject({ freshTokens: 150, costUsd: 0.75 });
    expect(s.spendByModel('2000-01-01')[0]).toMatchObject({ model: 'sonnet', outputTokens: 20 });
  });

  it('keeps a bounded ring of session lines', () => {
    const s = fresh();
    for (let i = 0; i < 12; i++) s.addLine('ses_1', 'text', `line ${i}`, 10);
    const lines = s.lines('ses_1');
    expect(lines).toHaveLength(10);
    expect(lines[0]?.text).toBe('line 2');
    expect(s.lines('ses_1', 11)).toHaveLength(1);
  });

  it('opens, snoozes and resolves needs-you items', () => {
    const s = fresh();
    const n = s.openNeed({
      appId: null,
      type: 'SECRET',
      title: 'Add REVENUECAT_ANDROID_KEY',
      detail: 'blocks paywall',
      secretName: 'REVENUECAT_ANDROID_KEY',
    });
    s.snoozeNeed(n.id, '2000-01-01T00:00:00.000Z');
    expect(s.needs()[0]?.status).toBe('open');
    s.resolveNeed(n.id, 'saved');
    expect(s.needs()).toHaveLength(0);
  });

  it('rolls back a failed transaction', () => {
    const s = fresh();
    expect(() =>
      s.tx(() => {
        s.event('x', {});
        throw new Error('boom');
      }),
    ).toThrow('boom');
    expect(s.events({ type: 'x' })).toHaveLength(0);
  });
  it('measures first-token time and counts provider activity by account, hour and flow', () => {
    const s = fresh();
    const t0 = new Date(Date.now() - 5000).toISOString();
    const row = (id: string, accountId: string, state: string) => ({
      id,
      appId: 'app_1',
      role: 'mobile-dev',
      task: 't',
      cli: 'claude' as const,
      accountId,
      model: 'sonnet',
      effort: 'medium' as const,
      cwd: '/tmp',
      pid: null,
      state: state as 'ended',
      parentId: null,
      lineage: 'new' as const,
      cliSessionId: null,
      turns: 1,
      freshTokens: 100,
      cacheReadTokens: 50,
      outputTokens: 10,
      costUsd: 0.01,
      startedAt: t0,
      lastEventAt: t0,
      transcriptPath: null,
      summary: null,
      command: '',
    });
    s.insertSession(row('ses_a', 'acc_1', 'ended'));
    s.insertSession(row('ses_b', 'acc_1', 'failed'));
    s.insertSession(row('ses_c', 'acc_2', 'waiting'));
    s.updateSession('ses_a', { state: 'running' }, 'session.started');
    s.event('session.limited', {}, { subject: 'ses_c' });
    expect(s.firstTokenMs('ses_a')).toBeNull();
    s.addLine('ses_a', 'system', 'starting');
    expect(s.firstTokenMs('ses_a')).toBeNull();
    s.addLine('ses_a', 'text', 'hello');
    const ft = s.firstTokenMs('ses_a');
    expect(ft).not.toBeNull();
    expect(ft!).toBeGreaterThanOrEqual(0);
    expect(ft!).toBeLessThan(5000); // from the launch event, not from queueing
    s.addLine('ses_a', 'tool', 'Read x');
    expect(s.firstTokenMs('ses_a')).toBe(ft); // only the first one counts
    s.addLine('ses_b', 'tool', 'Bash ls');
    expect(s.firstTokenMs('ses_b')!).toBeGreaterThanOrEqual(4000); // never launched: from queueing

    const since = new Date(Date.now() - 3600_000).toISOString();
    const stats = s.providerStats(since);
    expect(stats.acc_1).toMatchObject({ requests: 2, failed: 1, limited: 0, tokens: 320 });
    expect(stats.acc_1?.firstTokenMs).toHaveLength(2);
    expect(stats.acc_2).toMatchObject({ requests: 1, failed: 0, limited: 1 });
    expect(s.providerStats(new Date(Date.now() + 1000).toISOString())).toEqual({});

    expect(s.routeFlows(since)).toEqual(
      expect.arrayContaining([
        { appId: 'app_1', role: 'mobile-dev', accountId: 'acc_1', n: 2 },
        { appId: 'app_1', role: 'mobile-dev', accountId: 'acc_2', n: 1 },
      ]),
    );

    s.upsertAccount({
      id: 'acc_2',
      kind: 'anthropic_key',
      label: 'Key',
      owner: 'you',
      configDir: null,
      keyName: 'K',
      plan: null,
      health: 'healthy',
      coolingUntil: null,
      reservePct: 0,
      slotsMax: 2,
      monthCapUsd: null,
    });
    s.setAccountHealth('acc_2', 'cooling', new Date(Date.now() + 40_000).toISOString(), 1);
    const hours = s.accountHours(since);
    const h2 = hours.filter((h) => h.accountId === 'acc_2');
    expect(h2.reduce((a, h) => a + h.limited, 0)).toBe(1);
    expect(h2.flatMap((h) => h.health)).toContain('cooling');
    expect(hours.find((h) => h.accountId === 'acc_1')).toMatchObject({ requests: 2, failed: 1 });

    const launches = s.launchTimes(since);
    expect(launches).toHaveLength(1);
    expect(launches[0]!).toBeGreaterThanOrEqual(4000);
  });
});

describe('removeApp', () => {
  it('forgets the app and its settings, keeps spend history', () => {
    const store = new Store(':memory:');
    const keep = store.registerApp({ name: 'Stillpoint', path: '/tmp/sp' });
    const gone = store.registerApp({ name: 'LeafDoc', path: '/tmp/ld' });
    store.setSetting(`app.${gone.id}.mode`, 'autopilot');
    store.setSetting(`app.${keep.id}.mode`, 'guided');
    store.addSpend({
      appId: gone.id,
      provider: 'claude',
      model: 'sonnet',
      freshTokens: 1,
      cacheTokens: 0,
      outputTokens: 0,
      costUsd: 2,
    });
    store.removeApp(gone.id);
    expect(store.apps().map((a) => a.name)).toEqual(['Stillpoint']);
    expect(store.getSetting(`app.${gone.id}.mode`, null)).toBeNull();
    expect(store.getSetting(`app.${keep.id}.mode`, null)).toBe('guided');
    expect(store.spend({ since: '2000-01-01' }).costUsd).toBe(2);
  });
});
