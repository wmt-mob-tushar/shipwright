import { type Account, newId, nowIso, type SessionRow } from '@shipwright/shared';
import { Store } from '@shipwright/store';
import { describe, expect, it } from 'vitest';
import { CROWD_PENALTY, defaultRoles, pick, Router } from './index';

const acc = (a: Partial<Account> & Pick<Account, 'id' | 'kind' | 'label'>): Account => ({
  owner: 'you',
  configDir: null,
  keyName: null,
  plan: null,
  health: 'healthy',
  coolingUntil: null,
  reservePct: 0,
  slotsMax: 4,
  monthCapUsd: null,
  ...a,
});

const session = (accountId: string, p: Partial<SessionRow> = {}): SessionRow => ({
  id: newId('ses_'),
  appId: 'app1',
  role: 'mobile-dev',
  task: 'P5 Build · Develop · m',
  cli: 'claude',
  accountId,
  model: 'sonnet',
  effort: 'medium',
  cwd: '/w',
  pid: null,
  state: 'running',
  parentId: null,
  lineage: 'new',
  cliSessionId: null,
  turns: 0,
  freshTokens: 0,
  cacheReadTokens: 0,
  outputTokens: 0,
  costUsd: 0,
  startedAt: nowIso(),
  lastEventAt: nowIso(),
  transcriptPath: null,
  summary: null,
  command: '',
  ...p,
});

function setup(accounts: Account[]) {
  const store = new Store(':memory:');
  const router = new Router(store, '/nope');
  router.ensureDefaults();
  for (const a of accounts) store.upsertAccount(a);
  return { store, router };
}

describe('Router.sameCli', () => {
  it('picks another login of the same CLI with the same model, and records why', () => {
    const { store, router } = setup([
      acc({
        id: 'a',
        kind: 'claude_login',
        label: 'Claude A',
        health: 'cooling',
        coolingUntil: '2999-01-01T00:00:00Z',
      }),
      acc({ id: 'b', kind: 'claude_login', label: 'Claude B' }),
      acc({ id: 'cx', kind: 'codex_login', label: 'Codex' }),
    ]);
    const d = router.sameCli({ role: 'mobile-dev', task: 't', appId: null, failedAccountId: 'a', failedModel: 'opus' });
    expect(d?.picked).toMatchObject({ accountId: 'b', model: 'opus' });
    expect(d?.reasons[0]).toMatchObject({ factor: 'same-cli' });
    expect(store.decisions().length).toBeGreaterThan(0);
  });

  it('returns null when the CLI has no other login that can take it (full, busy or none)', () => {
    const { store, router } = setup([
      acc({ id: 'a', kind: 'claude_login', label: 'Claude A' }),
      acc({ id: 'b', kind: 'claude_login', label: 'Claude B', slotsMax: 1 }),
      acc({ id: 'cx', kind: 'codex_login', label: 'Codex' }),
    ]);
    store.insertSession(session('b'));
    expect(
      router.sameCli({ role: 'mobile-dev', task: 't', appId: null, failedAccountId: 'a', failedModel: 'sonnet' }),
    ).toBeNull();
    expect(
      router.sameCli({ role: 'qa-tests', task: 't', appId: null, failedAccountId: 'cx', failedModel: 'gpt-6.2-sol' }),
    ).toBeNull();
  });
});

describe('spreading a burst of starts over logins', () => {
  it('parallel P5 lanes started in one tick land on different logins of the same CLI', () => {
    const { store, router } = setup([
      acc({ id: 'a', kind: 'claude_login', label: 'Claude A' }),
      acc({ id: 'b', kind: 'claude_login', label: 'Claude B' }),
    ]);
    const picked: string[] = [];
    for (let i = 0; i < 4; i++) {
      const d = router.decide({ role: 'mobile-dev', task: `lane ${i}`, appId: 'app1' });
      picked.push(d.picked!.accountId);
      store.insertSession(session(d.picked!.accountId, { task: `lane ${i}` }));
    }
    expect(picked.filter((x) => x === 'a')).toHaveLength(2);
    expect(picked.filter((x) => x === 'b')).toHaveLength(2);
  });

  it('pick() takes CROWD_PENALTY per recent start off an account and explains the spread', () => {
    const role = defaultRoles().find((r) => r.role === 'mobile-dev')!;
    const input = {
      role,
      task: 't',
      appId: null,
      accounts: [
        acc({ id: 'a', kind: 'claude_login', label: 'A' }),
        acc({ id: 'b', kind: 'claude_login', label: 'B' }),
      ],
      usage: [],
      running: {},
      providersByRole: {},
      warm: {},
    };
    const calm = pick(input);
    const busy = pick({ ...input, recent: { [calm.picked!.accountId]: 1 } });
    expect(busy.picked!.accountId).not.toBe(calm.picked!.accountId);
    expect(
      calm.picked!.score - (busy.runnersUp.find((c) => c.accountId === calm.picked!.accountId)?.score ?? 0),
    ).toBeCloseTo(CROWD_PENALTY, 3);
    expect(busy.reasons.some((r) => r.factor === 'spread')).toBe(true);
  });
});

describe('Router.decide with a given model', () => {
  it('picks an account that runs that model, never a login of the other CLI', () => {
    const { router } = setup([
      acc({ id: 'cl', kind: 'claude_login', label: 'Claude' }),
      acc({ id: 'cx', kind: 'codex_login', label: 'Codex' }),
    ]);
    for (let i = 0; i < 5; i++) {
      const d = router.decide({ role: 'debugger', task: 't', appId: null, model: 'gpt-6.2-astra' });
      expect(d.picked).toMatchObject({ accountId: 'cx', model: 'gpt-6.2-astra' });
    }
  });
});

describe('a model the login organisation restricts', () => {
  it('is skipped on that login and goes to one that allows it', () => {
    const store = new Store(':memory:');
    const r = new Router(store, '/nonexistent-home');
    r.ensureDefaults();
    store.upsertAccount(acc({ id: 'work', kind: 'claude_login', label: 'Work', slotsMax: 4 }));
    store.upsertAccount(acc({ id: 'max', kind: 'claude_login', label: 'Max', slotsMax: 4 }));
    r.markRestricted('work', 'opus');
    r.markRestricted('work', 'opus'); // recorded once
    expect(r.restricted()).toEqual({ work: ['opus'] });
    const d = r.decide({ role: 'architect', task: 't', appId: null, model: 'opus' });
    expect(d.picked).toMatchObject({ accountId: 'max', model: 'opus' });
  });
});

describe('the provider split falls back instead of waiting', () => {
  const cooling = { health: 'cooling' as const, coolingUntil: '2999-01-01T00:00:00Z' };
  it('tests run on the developer’s provider when every login of the other one is cooling, and say why', () => {
    const { router } = setup([
      acc({ id: 'max', kind: 'claude_login', label: 'Claude Max 5x' }),
      acc({ id: 'cx', kind: 'codex_login', label: 'ChatGPT Business', ...cooling }),
    ]);
    const d = router.decide({
      role: 'qa-tests',
      task: 'P5 Build · Tests · capture',
      appId: 'app1',
      providers: { 'mobile-dev': 'claude' },
    });
    expect(d.picked?.accountId).toBe('max');
    expect(d.reasons[0]?.text).toMatch(
      /No login outside claude is free now, so this run uses claude too instead of waiting/,
    );
  });

  it('keeps the split when the other provider is free, and waits when the setting turns the fallback off', () => {
    const { store, router } = setup([
      acc({ id: 'max', kind: 'claude_login', label: 'Claude Max 5x' }),
      acc({ id: 'cx', kind: 'codex_login', label: 'ChatGPT Business' }),
    ]);
    const input = { role: 'qa-tests', task: 't', appId: 'app1', providers: { 'mobile-dev': 'claude' as const } };
    expect(router.decide(input).picked?.accountId).toBe('cx');
    store.setAccountHealth('cx', 'cooling', '2999-01-01T00:00:00Z', 1);
    store.setSetting('router.splitFallback', false);
    expect(router.decide(input).picked).toBeNull();
  });
});
