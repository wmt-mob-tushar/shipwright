import type { Provider } from '@shipwright/shared';
import { Store } from '@shipwright/store';
import { describe, expect, it } from 'vitest';
import { Router } from './index';

/** The router never routes to a model whose harness (CLI) or login is missing. */
describe('routing needs both a login and its CLI', () => {
  const setup = (installed: Provider[]) => {
    const store = new Store(':memory:');
    const r = new Router(store, '/nonexistent-home');
    r.ensureDefaults();
    r.setHarnessCheck((p) => installed.includes(p));
    return { store, r };
  };

  it('never picks a provider that has no login', () => {
    const { store, r } = setup(['claude', 'codex']);
    store.upsertAccount(r.account({ id: 'gpt', kind: 'codex_login', label: 'ChatGPT' }));
    // mobile-dev lists Claude first; with only a Codex login it can only go to Codex.
    const d = r.preview({ role: 'mobile-dev', task: 't', appId: null });
    expect(d.picked?.accountId).toBe('gpt');
    expect(d.runnersUp.concat(d.picked ? [d.picked] : []).every((c) => c.accountId === 'gpt')).toBe(true);
    expect(r.usableProviders()).toEqual(['codex']);
  });

  it('skips a signed-in provider whose CLI is not installed', () => {
    const { store, r } = setup(['codex']);
    store.upsertAccount(r.account({ id: 'max', kind: 'claude_login', label: 'Max' }));
    store.upsertAccount(r.account({ id: 'gpt', kind: 'codex_login', label: 'ChatGPT' }));
    const d = r.preview({ role: 'mobile-dev', task: 't', appId: null });
    expect(d.picked?.accountId).toBe('gpt');
    expect(r.usableProviders()).toEqual(['codex']);
    expect(r.loginAccounts().map((a) => a.id)).toEqual(['gpt']);
  });

  it('waits (picks nothing) when no installed CLI has a login', () => {
    const { store, r } = setup([]);
    store.upsertAccount(r.account({ id: 'max', kind: 'claude_login', label: 'Max' }));
    expect(r.preview({ role: 'pm', task: 't', appId: null }).picked).toBeNull();
    const f = r.fallback({ role: 'pm', task: 't', appId: null, failedAccountId: 'x', failedModel: 'opus' });
    expect(f.picked).toBeNull();
  });
});
