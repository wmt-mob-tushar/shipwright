import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Account, Usage } from '@shipwright/shared';
import { Store } from '@shipwright/store';
import { describe, expect, it } from 'vitest';
import {
  claudeWindows,
  codexWindowsFromRollout,
  costUsd,
  counterpart,
  defaultRoles,
  nextHealth,
  parseTryAgainAt,
  pick,
  Router,
  routingRoleOf,
} from './index';
import { DEFAULT_TOGGLES } from './score';

const acc = (a: Partial<Account> & Pick<Account, 'id' | 'kind' | 'label'>): Account => ({
  owner: 'you',
  configDir: null,
  keyName: null,
  plan: null,
  health: 'healthy',
  coolingUntil: null,
  reservePct: 0,
  slotsMax: 2,
  monthCapUsd: null,
  ...a,
});
const role = (id: string) => defaultRoles().find((r) => r.role === id)!;
const usage = (accountId: string, usedPct: number, resetsAt: string | null = null): Usage => ({
  accountId,
  window: '5h',
  usedPct,
  resetsAt,
  source: 'test',
  readAt: '',
});

const max = acc({ id: 'max', kind: 'claude_login', label: 'Claude Max', slotsMax: 4 });
const keyA = acc({ id: 'keyA', kind: 'anthropic_key', label: 'key A', keyName: 'ANTHROPIC_KEY_A' });
const team = acc({ id: 'team', kind: 'claude_login', label: 'Team seat (browser sign-in)', configDir: '/tmp/team' });
const codex = acc({ id: 'codex', kind: 'codex_login', label: 'Codex Pro' });
const base = { task: 't', appId: 'app', running: {}, providersByRole: {}, warm: {} };

describe('pick', () => {
  it('prefers the plan login with headroom for a build role', () => {
    const d = pick({ ...base, role: role('mobile-dev'), accounts: [max, keyA, codex], usage: [usage('max', 40)] });
    expect(d.picked).toMatchObject({ accountId: 'max', model: 'sonnet' });
    expect(d.reasons.some((r) => r.factor === 'quota')).toBe(true);
  });

  it('overflows to an API key when the login passes the 90% pause line', () => {
    const d = pick({ ...base, role: role('mobile-dev'), accounts: [max, keyA], usage: [usage('max', 91)] });
    expect(d.picked).toMatchObject({ accountId: 'keyA', model: 'sonnet' });
    expect(d.reasons.map((r) => r.text).join(' ')).toMatch(/paused new Lane 1 tasks at 90%/);
  });

  it('waits for a window that resets soon instead of paying for a key', () => {
    const soon = new Date(Date.now() + 10 * 60_000).toISOString();
    const d = pick({ ...base, role: role('mobile-dev'), accounts: [max, keyA], usage: [usage('max', 95, soon)] });
    expect(d.picked).toBeNull();
    expect(d.waitUntil).toBe(soon);
  });

  it('enforces "tests from a different provider than the code"', () => {
    const d = pick({
      ...base,
      role: role('qa-tests'),
      accounts: [max, codex],
      usage: [],
      providersByRole: { 'mobile-dev': 'codex' },
    });
    expect(d.picked?.accountId).toBe('max');
    expect(d.reasons.some((r) => r.factor === 'rule')).toBe(true);
  });

  it('falls back instead of waiting when the other provider is cooling', () => {
    const cooling = {
      ...codex,
      health: 'cooling' as const,
      coolingUntil: new Date(Date.now() + 3 * 3600_000).toISOString(),
    };
    const input = {
      ...base,
      role: role('qa-tests'),
      accounts: [max, cooling],
      usage: [],
      providersByRole: { 'mobile-dev': 'claude' as const },
    };
    const d = pick(input);
    expect(d.picked?.accountId).toBe('max');
    expect(d.reasons[0]).toMatchObject({ factor: 'fallback' });
    expect(d.reasons.map((r) => r.text).join(' ')).toMatch(/cooling until/);
    const off = pick({ ...input, toggles: { ...DEFAULT_TOGGLES, autoFallback: false } });
    expect(off.picked).toBeNull();
  });

  it('raises the floor after two failed loops', () => {
    const r = { ...role('mobile-dev'), models: ['sonnet', 'opus'] };
    const d = pick({ ...base, role: r, accounts: [max], usage: [], failedLoops: 2 });
    expect(d.picked?.model).toBe('opus');
  });

  it('respects slots, cooling and the reserve', () => {
    const cooling = { ...keyA, health: 'cooling' as const, coolingUntil: new Date(Date.now() + 60_000).toISOString() };
    const reserved = { ...max, reservePct: 30 };
    const d = pick({ ...base, role: role('mobile-dev'), accounts: [reserved, cooling], usage: [usage('max', 75)] });
    expect(d.picked).toBeNull();
    const busy = pick({ ...base, role: role('mobile-dev'), accounts: [max], usage: [], running: { max: 4 } });
    expect(busy.picked).toBeNull();
  });

  it('treats a window whose reset time has passed as empty again', () => {
    const past = new Date(Date.now() - 60 * 60_000).toISOString();
    const d = pick({ ...base, role: role('mobile-dev'), accounts: [max], usage: [usage('max', 100, past)] });
    expect(d.picked).toMatchObject({ accountId: 'max' });
  });

  it('uses warm cache to break ties', () => {
    const twoLogins = [max, acc({ id: 'team', kind: 'claude_login', label: 'Team seat', slotsMax: 4 })];
    const d = pick({ ...base, role: role('mobile-dev'), accounts: twoLogins, usage: [], warm: { 'team|sonnet': 3 } });
    expect(d.picked?.accountId).toBe('team');
  });
});

describe('health', () => {
  it('cools with exponential backoff and recovers on success', () => {
    const s0 = { health: 'healthy' as const, coolingUntil: null, failures: 0 };
    const s1 = nextHealth(s0, { kind: 'rate_limited' }, false, 0);
    const s2 = nextHealth(s1, { kind: 'rate_limited' }, false, 0);
    expect(s1.health).toBe('cooling');
    expect(Date.parse(s2.coolingUntil!)).toBe(6000);
    expect(nextHealth(s2, { kind: 'success' }, false).health).toBe('healthy');
    expect(nextHealth(s0, { kind: 'auth_failed' }, true).health).toBe('expired');
  });
});

describe('recovery after a limit resets', () => {
  it('marks a cooled account healthy and shows its expired window as empty', () => {
    const store = new Store(':memory:');
    const r = new Router(store, '/nonexistent-home');
    const past = new Date(Date.now() - 60_000).toISOString();
    const future = new Date(Date.now() + 60 * 60_000).toISOString();
    store.upsertAccount(r.account({ id: 'gpt', kind: 'codex_login', label: 'ChatGPT' }));
    store.upsertAccount(r.account({ id: 'max', kind: 'claude_login', label: 'Max' }));
    store.setAccountHealth('gpt', 'cooling', past, 2);
    store.setAccountHealth('max', 'cooling', past, 1);
    store.setUsage({
      accountId: 'gpt',
      window: '5h',
      usedPct: 100,
      resetsAt: past,
      source: 'codex rollout',
      readAt: past,
    });
    // Max's weekly window is still full: it stays cooling even though its cooldown ended.
    store.setUsage({ accountId: 'max', window: '7d', usedPct: 100, resetsAt: future, source: 'claude', readAt: past });
    expect(r.recoverCooled()).toEqual(['gpt']);
    expect(store.account('gpt')?.health).toBe('healthy');
    expect(store.account('max')?.health).toBe('cooling');
    expect(store.usage('gpt')[0]).toMatchObject({ usedPct: 0, resetsAt: null });
  });
});

describe('usage readers', () => {
  it('reads Claude unified windows from a real rate_limit_event', () => {
    const line = readFileSync(join(__dirname, '../../sessions/src/__fixtures__/claude-stream.jsonl'), 'utf8')
      .split('\n')
      .find((l) => l.includes('rate_limit_event'))!;
    const w = claudeWindows(JSON.parse(line).rate_limit_info);
    expect(w).toEqual([
      { window: '5h', usedPct: 72, resetsAt: expect.any(String) },
      { window: '7d', usedPct: 79, resetsAt: expect.any(String) },
    ]);
  });

  it('reads Codex windows from a rollout file', () => {
    const text = readFileSync(join(__dirname, '../../sessions/src/__fixtures__/codex-rollout.jsonl'), 'utf8');
    expect(codexWindowsFromRollout(text)).toEqual([
      { window: '5h', usedPct: 12, resetsAt: expect.any(String) },
      { window: '7d', usedPct: 3, resetsAt: expect.any(String) },
    ]);
  });

  it('parses "try again at 5:23 PM"', () => {
    const now = new Date(2026, 11, 9, 14, 0);
    const at = new Date(parseTryAgainAt('…or try again at 5:23 PM.', now)!);
    expect([at.getHours(), at.getMinutes(), at.getDate()]).toEqual([17, 23, 9]);
  });
});

describe('models', () => {
  it('matches the real Haiku cost reported by Claude Code', () => {
    const c = costUsd('haiku', { input: 2, output: 4, cacheRead: 12520, cacheWrite: 25360 });
    expect(c).toBeCloseTo(0.0051994, 6);
  });
  it('maps counterparts across providers', () => {
    expect(counterpart('opus')).toBe('gpt-6.2-astra');
    expect(counterpart('haiku')).toBe('gpt-6-luna');
  });
});

describe('Router with a store', () => {
  it('adds a new account to every existing fallback chain by itself, unless it was taken out on purpose', () => {
    const store = new Store(':memory:');
    const r = new Router(store, '/nonexistent-home');
    r.ensureDefaults();
    store.upsertAccount(max);
    r.ensureChains();
    expect(store.chains().build?.map((st) => st.accountId)).toEqual(['max']);
    store.upsertAccount(team);
    r.ensureChains();
    expect(store.chains().build).toEqual([
      { accountId: 'max', model: 'sonnet' },
      { accountId: 'team', model: 'sonnet' },
    ]);
    expect(store.chains().plan?.map((st) => st.accountId)).toEqual(['max', 'team']);
    store.setSetting('chains.excluded', ['team']);
    store.setChain('build', [{ accountId: 'max', model: 'sonnet' }]);
    r.ensureChains();
    expect(store.chains().build?.map((st) => st.accountId)).toEqual(['max']);
  });

  it('adds roles introduced later to an older database and keeps the user edits', () => {
    const store = new Store(':memory:');
    const r = new Router(store, '/nonexistent-home');
    store.setRole({ ...defaultRoles().find((x) => x.role === 'pm')!, effort: 'low' });
    r.ensureDefaults();
    expect(store.roles().find((x) => x.role === 'pm')?.effort).toBe('low');
    expect(store.roles().find((x) => x.role === 'db-designer')).toMatchObject({
      team: 'backend',
      label: 'Database designer',
    });
    expect(routingRoleOf('db-designer')).toBe('plan');
  });

  it('seeds roles, decides, records, and falls back through the chain', () => {
    const store = new Store(':memory:');
    const r = new Router(store, '/nonexistent-home');
    r.ensureDefaults();
    store.upsertAccount(max);
    store.upsertAccount(keyA); // old API-key rows are ignored by the router
    store.upsertAccount(team);
    r.ensureChains();
    const d = r.decide({ role: 'mobile-dev', task: 'scanner', appId: null });
    expect(d.picked?.accountId).toBe('max');
    r.signal('max', { kind: 'rate_limited' });
    expect(store.account('max')?.health).toBe('cooling');
    const f = r.fallback({
      role: 'mobile-dev',
      task: 'scanner',
      appId: null,
      failedAccountId: 'max',
      failedModel: 'sonnet',
    });
    expect(f.picked).toMatchObject({ accountId: 'team', model: 'sonnet' });
    expect(
      Object.values(store.chains())
        .flat()
        .some((st) => st.accountId === 'keyA'),
    ).toBe(false);
    expect(store.decisions().map((x) => x.kind)).toEqual(['fallback', 'pick']);
  });

  it('never falls back to a free account on a model it cannot run, or one too small for an agent', () => {
    const store = new Store(':memory:');
    const r = new Router(store, '/nonexistent-home');
    r.ensureDefaults();
    store.upsertAccount(max);
    store.upsertAccount(
      acc({ id: 'acc_free_groq', kind: 'free_key', label: 'Groq', plan: 'groq', keyName: 'GROQ_API_KEY' }),
    );
    store.setSetting('free.policy', { overflow: ['mobile-dev'] });
    r.ensureChains();
    // A chain step as the Accounts screen used to write it: a free account with the OpenCode default model.
    store.setChain('build', [
      { accountId: 'max', model: 'sonnet' },
      { accountId: 'acc_free_groq', model: 'opencode-default' },
    ]);
    r.signal('max', { kind: 'rate_limited' });
    const f = r.fallback({ role: 'mobile-dev', task: 't', appId: null, failedAccountId: 'max', failedModel: 'sonnet' });
    // Groq's free tier (8K tokens a minute) can't carry one agent request, so it waits instead of failing in a loop.
    expect(f.picked).toBeNull();
  });

  it("Claude only / Codex only: routes only that provider's logins, and back to all", () => {
    const store = new Store(':memory:');
    const r = new Router(store, '/nonexistent-home');
    r.ensureDefaults();
    store.upsertAccount(max);
    store.upsertAccount(codex);
    r.ensureChains();
    r.setProviderMode('claude');
    expect(r.loginAccounts().map((a) => a.id)).toEqual(['max']);
    expect(r.decide({ role: 'qa-tests', task: 't', appId: null }).picked?.accountId).toBe('max');
    r.setProviderMode('codex');
    expect(r.decide({ role: 'pm', task: 't', appId: null }).picked?.accountId).toBe('codex');
    r.setProviderMode('all');
    expect(
      r
        .loginAccounts()
        .map((a) => a.id)
        .sort(),
    ).toEqual(['codex', 'max']);
  });

  it('applies presets', () => {
    const store = new Store(':memory:');
    const r = new Router(store, '/nonexistent-home');
    r.ensureDefaults();
    r.applyPreset('thrifty');
    expect(r.role('pm').models[0]).toBe('sonnet');
    r.applyPreset('quality');
    expect(r.role('mobile-dev').models[0]).toBe('opus');
  });
});

describe('role defaults', () => {
  it('raises a cap still at an outgrown default and keeps one the user set', () => {
    const store = new Store(':memory:');
    const router = new Router(store, '/nope');
    router.ensureDefaults();
    const rec = store.roles().find((r) => r.role === 'reconcile')!;
    expect(rec.capFreshTokens).toBe(250_000);
    store.setRole({ ...rec, capFreshTokens: 80_000 });
    router.ensureDefaults();
    expect(store.roles().find((r) => r.role === 'reconcile')!.capFreshTokens).toBe(250_000);
    store.setRole({ ...rec, capFreshTokens: 120_000 });
    router.ensureDefaults();
    expect(store.roles().find((r) => r.role === 'reconcile')!.capFreshTokens).toBe(120_000);
  });

  it('raises the old 40-turn, 30-minute and small token caps, and keeps caps the user set to other values', () => {
    const store = new Store(':memory:');
    const router = new Router(store, '/nope');
    router.ensureDefaults();
    const qa = store.roles().find((r) => r.role === 'qa-flow')!;
    expect([qa.capFreshTokens, qa.capTurns, qa.capMinutes]).toEqual([250_000, 120, 60]);
    store.setRole({ ...qa, capFreshTokens: 80_000, capTurns: 40, capMinutes: 30 });
    router.ensureDefaults();
    const raised = store.roles().find((r) => r.role === 'qa-flow')!;
    expect([raised.capFreshTokens, raised.capTurns, raised.capMinutes]).toEqual([250_000, 120, 60]);
    // A model change marks the role edited; its old default caps are still raised.
    store.setRole({ ...qa, models: ['opus'], capFreshTokens: 80_000, capTurns: 40, capMinutes: 30 });
    router.setUserEdited('qa-flow', true);
    router.ensureDefaults();
    expect(store.roles().find((r) => r.role === 'qa-flow')!.capTurns).toBe(120);
    store.setRole({ ...qa, capFreshTokens: 90_000, capTurns: 50, capMinutes: 45 });
    router.ensureDefaults();
    const kept = store.roles().find((r) => r.role === 'qa-flow')!;
    expect([kept.capFreshTokens, kept.capTurns, kept.capMinutes]).toEqual([90_000, 50, 45]);
  });
});
