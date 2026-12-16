import { Store } from '@shipwright/store';
import { describe, expect, it } from 'vitest';
import { reportToolProblem } from './toolhealth';

describe('tool health', () => {
  it('asks for a key with one SECRET card when a keyed tool is limited, and tells you once', () => {
    const store = new Store(':memory:');
    const p = {
      appId: null,
      server: 'context7',
      kind: 'limit' as const,
      detail: 'Rate limited: 429',
      task: 'P5 Build · Develop · app',
    };
    expect(reportToolProblem(store, () => false, p)).toBe('card');
    const card = store.needs().find((n) => n.title === 'Context7 (library docs) needs an API key');
    expect(card).toMatchObject({ type: 'SECRET', secretName: 'CONTEXT7_API_KEY', link: '/settings/keychain' });
    expect(store.notifications(5)[0]?.text).toMatch(/needs an API key/);
    expect(reportToolProblem(store, () => false, p)).toBe('duplicate');
    // With the key stored, a limit is a plain notice, not a key request.
    store.resolveNeed(card!.id, 'done');
    store.setSetting('tools.problem.none.context7.limit', 0);
    reportToolProblem(store, () => true, p);
    expect(store.needs().some((n) => n.title === 'Context7 (library docs) hit its rate limit')).toBe(true);
  });

  it('reports a tool that failed to start or is missing, and ignores ordinary tool errors', () => {
    const store = new Store(':memory:');
    expect(
      reportToolProblem(store, () => false, { appId: 'a', server: 'pencil', kind: 'failed', detail: 'failed' }),
    ).toBe('card');
    expect(store.needs()[0]).toMatchObject({ type: 'HUMAN_ONLY', title: 'Pencil is not working' });
    expect(
      reportToolProblem(store, () => false, {
        appId: 'a',
        server: 'context7',
        kind: 'missing',
        detail: 'npx not found.',
      }),
    ).toBe('card');
    expect(store.needs().some((n) => n.title === 'Context7 (library docs) could not be attached')).toBe(true);
    expect(
      reportToolProblem(store, () => false, { appId: 'a', server: 'pencil', kind: 'error', detail: 'bad node id' }),
    ).toBe('ignored');
  });
});
