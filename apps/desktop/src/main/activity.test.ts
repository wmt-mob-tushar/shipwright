import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { newId, type SessionRow } from '@shipwright/shared';
import { Store } from '@shipwright/store';
import { describe, expect, it } from 'vitest';
import { activityPage, activityStats, categoryOf, describe as describeEvent } from './activity';

function setup() {
  const store = new Store(join(mkdtempSync(join(tmpdir(), 'activity-')), 'db.sqlite'));
  const now = new Date().toISOString();
  const row: SessionRow = {
    id: newId('ses_'),
    appId: 'app_leaf',
    role: 'design-system',
    task: 'P4 Design · Design system',
    cli: 'claude',
    accountId: 'acc',
    model: 'opus',
    effort: 'medium',
    cwd: '/tmp/leaf',
    pid: null,
    state: 'running',
    parentId: null,
    lineage: 'new',
    cliSessionId: null,
    turns: 1,
    freshTokens: 0,
    cacheReadTokens: 0,
    outputTokens: 0,
    costUsd: 0,
    startedAt: now,
    lastEventAt: now,
    transcriptPath: null,
    summary: null,
    command: '',
  };
  store.insertSession(row);
  return { store, row };
}

describe('activity', () => {
  it('sorts event types into categories', () => {
    expect(categoryOf('session.started')).toBe('sessions');
    expect(categoryOf('route.wait')).toBe('routing');
    expect(categoryOf('chain.updated')).toBe('routing');
    expect(categoryOf('needs.opened')).toBe('needs');
    expect(categoryOf('doctor.action')).toBe('doctor');
    expect(categoryOf('setting.updated')).toBe('config');
    expect(categoryOf('app.registered')).toBe('apps');
  });

  it('describes session events with the agent, task and a link to the session', () => {
    const { store, row } = setup();
    store.event('session.failed', { state: 'failed' }, { subject: row.id });
    const [item] = activityPage(store).items;
    expect(item?.title).toBe('Session failed');
    expect(item?.detail).toContain('design-system · P4 Design · Design system');
    expect(item?.tone).toBe('bad');
    expect(item?.link).toBe(`/agents/sessions?id=${row.id}`);
    // Session events carry no app of their own: the session's app is used.
    expect(item?.appId).toBe('app_leaf');
  });

  it('filters by app, category and text, hides configuration by default, and pages', () => {
    const { store, row } = setup();
    store.event('session.started', {}, { subject: row.id });
    store.event(
      'route.wait',
      { role: 'pm', task: 'P3', reasons: [{ text: 'No account can run this now' }] },
      { appId: 'app_other', subject: 'pm' },
    );
    store.event('setting.updated', { key: 'x' });
    store.event('needs.opened', { title: 'Open the design file in Pencil', type: 'HUMAN-ONLY' }, { appId: 'app_leaf' });

    // insertSession logged session.queued first.
    expect(activityPage(store).items.map((i) => i.type)).toEqual([
      'needs.opened',
      'route.wait',
      'session.started',
      'session.queued',
    ]);
    expect(activityPage(store, { appId: 'app_leaf' }).items.map((i) => i.type)).toEqual([
      'needs.opened',
      'session.started',
      'session.queued',
    ]);
    expect(activityPage(store, { categories: ['config'] }).items.map((i) => i.type)).toEqual(['setting.updated']);
    expect(activityPage(store, { q: 'Pencil' }).items).toHaveLength(1);
    // Search matches the readable title too, not only the raw data.
    expect(activityPage(store, { q: 'router is waiting' }).items.map((i) => i.type)).toEqual(['route.wait']);
    expect(
      describeEvent({ seq: 1, at: '', type: 'route.wait', subject: 'pm', data: '{"reasons":[{"text":"busy"}]}' })
        .detail,
    ).toContain('busy');

    const first = activityPage(store, { limit: 2 });
    expect(first.items).toHaveLength(2);
    expect(first.next).not.toBeNull();
    const rest = activityPage(store, { limit: 2, before: first.next ?? undefined });
    expect(rest.items.map((i) => i.type)).toEqual(['session.started', 'session.queued']);
  });

  it('counts per category and per hour, with problems', () => {
    const { store, row } = setup();
    store.event('session.started', {}, { subject: row.id });
    store.event('session.failed', {}, { subject: row.id });
    store.event('route.fallback', { reasons: [] }, { subject: 'pm' });
    store.event('setting.updated', { key: 'x' });
    const s = activityStats(store, { hours: 6 });
    expect(s.byHour).toHaveLength(6);
    expect(s.byCategory.sessions).toBe(3); // queued, started, failed
    expect(s.byCategory.config).toBe(1);
    expect(s.started).toBe(1);
    expect(s.failed).toBe(1);
    expect(s.fallbacks).toBe(1);
    const last = s.byHour.at(-1);
    expect(last?.count).toBe(4);
    expect(last?.problems).toBe(2);
  });
});
