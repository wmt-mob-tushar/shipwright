import type { Account } from '@shipwright/shared';
import { Store } from '@shipwright/store';
import { describe, expect, it } from 'vitest';
import { assignRoles, defaultRoles, MODELS, Router, substitute } from './index';

const providerOf = (m: string) => MODELS.find((x) => x.id === m)?.provider;
const login = (id: string, kind: Account['kind'], health: Account['health'] = 'healthy'): Account => ({
  id,
  kind,
  label: id,
  owner: 'you',
  configDir: null,
  keyName: null,
  plan: null,
  health,
  coolingUntil: null,
  reservePct: 0,
  slotsMax: 2,
  monthCapUsd: null,
});
const setup = (...accounts: Account[]) => {
  const store = new Store(':memory:');
  const router = new Router(store, '/nonexistent-home');
  router.ensureDefaults();
  for (const a of accounts) store.upsertAccount(a);
  router.ensureChains();
  return { store, router, role: (id: string) => store.roles().find((r) => r.role === id)! };
};

describe('assignRoles', () => {
  it('Claude only: every role runs on Claude models and split rules are relaxed with a reason', () => {
    const out = assignRoles({ base: defaultRoles('balanced'), providers: ['claude'] });
    for (const a of out) expect(a.config.models.every((m) => providerOf(m) === 'claude')).toBe(true);
    const b = out.find((a) => a.role === 'analyst-b')!;
    expect(b.config.models).toEqual(['sonnet', 'opus']);
    expect(b.config.mustDifferFrom).toBeNull();
    expect(b.status).toBe('adjusted');
    expect(b.notes.join(' ')).toMatch(/Only Claude Code is signed in.*Market analyst A/);
    const tests = out.find((a) => a.role === 'qa-tests')!;
    expect(tests.config.mustDifferFrom).toBeNull();
    expect(tests.notes.join(' ')).toMatch(/Flutter developer/);
    // Vision and cheap roles map to the same tier.
    expect(out.find((a) => a.role === 'qa-device')!.config.models[0]).toBe('sonnet');
    expect(out.find((a) => a.role === 'triage')!.config.models).toEqual(['haiku']);
  });

  it('Codex only: Claude models swap to the same Codex tier', () => {
    const out = assignRoles({ base: defaultRoles('balanced'), providers: ['codex'] });
    for (const a of out) expect(a.config.models.every((m) => providerOf(m) === 'codex')).toBe(true);
    expect(out.find((a) => a.role === 'pm')!.config.models).toEqual(['gpt-6.2-astra']);
    expect(out.find((a) => a.role === 'analyst-a')!.config.models).toEqual(['gpt-6.2-sol', 'gpt-6.2-astra']);
    const a = out.find((x) => x.role === 'analyst-a')!;
    expect(a.notes[0]).toMatch(/Claude Code not signed in/);
    expect(out.find((x) => x.role === 'analyst-b')!.config.mustDifferFrom).toBeNull();
  });

  it('Both: the preset is used as is, locked rules stay', () => {
    const out = assignRoles({ base: defaultRoles('balanced'), providers: ['claude', 'codex'] });
    expect(out.every((a) => a.status === 'auto')).toBe(true);
    expect(out.find((a) => a.role === 'analyst-b')!.config.mustDifferFrom).toBe('analyst-a');
    expect(out.find((a) => a.role === 'qa-tests')!.config.mustDifferFrom).toBe('mobile-dev');
  });

  it('third harness (Gemini): Claude + Gemini keeps the split rules on Gemini; Gemini alone runs everything', () => {
    const both = assignRoles({ base: defaultRoles('balanced'), providers: ['claude', 'gemini'] });
    const b = both.find((a) => a.role === 'analyst-b')!;
    expect(b.config.mustDifferFrom).toBe('analyst-a');
    expect(providerOf(b.config.models[0]!)).toBe('gemini');
    const tests = both.find((a) => a.role === 'qa-tests')!;
    expect(providerOf(tests.config.models[0]!)).toBe('gemini');
    expect(tests.config.models).toContain('sonnet');
    // Claude-first roles stay on Claude.
    expect(both.find((a) => a.role === 'pm')!.config.models[0]).toBe('opus');

    const only = assignRoles({ base: defaultRoles('balanced'), providers: ['gemini'] });
    for (const a of only) expect(a.config.models.every((m) => providerOf(m) === 'gemini')).toBe(true);
    expect(only.find((a) => a.role === 'pm')!.config.models).toEqual(['gemini-pro']);
    expect(only.find((a) => a.role === 'triage')!.config.models).toEqual(['gemini-flash-lite']);
  });

  it('a provider without a model at the floor lowers the floor and says why', () => {
    const out = assignRoles({ base: defaultRoles('balanced'), providers: ['kimi'] });
    const pm = out.find((a) => a.role === 'pm')!;
    expect(pm.config.models).toEqual(['kimi-default']);
    expect(pm.config.floor).toBe(3);
    expect(pm.notes.join(' ')).toMatch(/Floor lowered to tier 3/);
  });

  it('presets keep their tiers per provider', () => {
    const thrifty = assignRoles({ base: defaultRoles('thrifty'), providers: ['codex'] });
    expect(thrifty.find((a) => a.role === 'pm')!.config.models[0]).toBe('gpt-6.2-sol');
    const quality = assignRoles({ base: defaultRoles('quality'), providers: ['claude'] });
    expect(quality.find((a) => a.role === 'mobile-dev')!.config.models[0]).toBe('opus');
    // A preset that doubles a model is not reported as adjusted; Quality never goes past Opus (no Fable).
    const both = assignRoles({ base: defaultRoles('quality'), providers: ['claude', 'codex'] });
    const analystA = both.find((x) => x.role === 'analyst-a')!;
    expect(analystA.config.models).toEqual(['opus']);
    expect(analystA.status).toBe('auto');
    expect(both.some((x) => x.config.models.includes('fable'))).toBe(false);
  });

  it('keeps a role the user edited', () => {
    const edited = { ...defaultRoles()[0]!, models: ['opus'] };
    const out = assignRoles({
      base: defaultRoles(),
      providers: ['codex'],
      current: [edited],
      userEdited: (r) => r === edited.role,
    });
    const a = out.find((x) => x.role === edited.role)!;
    expect(a.status).toBe('kept');
    expect(a.config.models).toEqual(['opus']);
    expect(a.notes.join(' ')).toMatch(/Kept your choice.*Claude Code is not signed in/);
  });

  it('no provider: waits with the preset unchanged', () => {
    const out = assignRoles({ base: defaultRoles(), providers: [] });
    expect(out.every((a) => a.status === 'waiting')).toBe(true);
    expect(out.map((a) => a.config)).toEqual(defaultRoles());
  });

  it('substitute prefers same tier, then higher, and avoids a provider when it can', () => {
    expect(substitute('haiku', ['codex'])).toBe('gpt-6-luna');
    expect(substitute('fable', ['codex'])).toBe('gpt-6.2-astra');
    expect(substitute('gpt-6.2-sol', ['claude'])).toBe('sonnet');
    expect(substitute('sonnet', ['claude', 'codex'])).toBe('sonnet');
    expect(substitute('sonnet', [])).toBeNull();
  });
});

describe('Router.autoAssign', () => {
  it('follows sign-ins as they are added, expire and come back', () => {
    const { store, router, role } = setup(login('c1', 'claude_login'));
    expect(role('analyst-b').models).toEqual(['sonnet', 'opus']);
    const changes: string[][] = [];
    router.onAssign((c) => changes.push(c));

    store.upsertAccount(login('x1', 'codex_login'));
    router.ensureChains();
    expect(role('analyst-b')).toEqual(defaultRoles().find((r) => r.role === 'analyst-b'));
    expect(changes.at(-1)).toContain('analyst-b');

    // The Claude login expires: everything moves to Codex.
    store.setAccountHealth('c1', 'expired', null, 0);
    router.signal('c1', { kind: 'auth_failed' } as never);
    router.autoAssign();
    expect(role('pm').models).toEqual(['gpt-6.2-astra']);
    expect(router.usableProviders()).toEqual(['codex']);
  });

  it('a duplicate set aside (paused) does not count as a provider', () => {
    const { router, role } = setup(login('c1', 'claude_login'), login('x1', 'codex_login', 'paused'));
    expect(router.usableProviders()).toEqual(['claude']);
    expect(role('qa-tests').mustDifferFrom).toBeNull();
  });

  it('never overrides a role edited by hand, and preset change respects it', () => {
    const { store, router, role } = setup(login('c1', 'claude_login'));
    store.setRole({ ...role('pm'), models: ['haiku'], effort: 'low' });
    router.setUserEdited('pm', true);
    router.applyPreset('quality');
    expect(role('pm').models).toEqual(['haiku']);
    expect(role('architect').models[0]).toBe('opus');
    expect(router.assignment().find((a) => a.role === 'pm')!.status).toBe('kept');
    router.applyPreset('balanced', { resetEdits: true });
    expect(role('pm').models).toEqual(['opus']);
  });

  it('skips when nothing changed', () => {
    const { router } = setup(login('c1', 'claude_login'));
    expect(router.autoAssign()).toBeNull();
    expect(router.autoAssign({ force: true })).toEqual([]);
  });

  it('marks roles edited before tracking existed as the user choice', () => {
    const store = new Store(':memory:');
    const router = new Router(store, '/nonexistent-home');
    router.ensureDefaults();
    const pm = store.roles().find((r) => r.role === 'pm')!;
    store.setRole({ ...pm, effort: 'max' });
    store.upsertAccount(login('x1', 'codex_login'));
    router.ensureChains();
    expect(router.isUserEdited('pm')).toBe(true);
    expect(store.roles().find((r) => r.role === 'pm')!.effort).toBe('max');
  });
});
