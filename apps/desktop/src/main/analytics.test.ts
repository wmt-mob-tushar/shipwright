import { describe, expect, it } from 'vitest';
import type { ConfigKey } from './admin';
import {
  ANALYTICS_SQL,
  assertConfigWrite,
  clarityInsights,
  configWriteSql,
  entitySql,
  eventsSql,
  funnelOf,
  growthSql,
  revenueCatOverview,
  supabaseAnalytics,
  tableRef,
  toUserStats,
} from './analytics-data';
import { assertConfigUpsert, assertReadOnly, supabaseApi } from './backend-supabase';

const REF = 'bikeshareprojectrefa';

/** A fake Management API: answers the read-only endpoint by SQL shape and records every call. */
function fakeSupabase(opts: { events?: boolean } = {}) {
  const calls: { url: string; method: string; sql?: string }[] = [];
  const fetch = async (url: string, init?: { method?: string; body?: string }) => {
    const sql = init?.body ? (JSON.parse(init.body) as { query: string }).query : undefined;
    calls.push({ url, method: init?.method ?? 'GET', sql });
    const send = (v: unknown) => ({ ok: true, status: 200, json: async () => v, text: async () => '' });
    if (url.endsWith('/usage.api-counts?interval=7day'))
      return send({ result: [{ timestamp: 'x', total_rest_requests: 10, total_auth_requests: 2 }] });
    if (!sql) return { ok: false, status: 404, json: async () => ({}), text: async () => '' };
    if (sql.includes('pg_catalog.pg_class'))
      return send([
        { name: 'listings', created_at: true },
        { name: 'orders', created_at: true },
        { name: 'tags', created_at: false },
        { name: 'app_config', created_at: false },
        ...(opts.events ? [{ name: 'analytics_events', created_at: true }] : []),
      ]);
    if (sql.includes('from auth.users'))
      return send([
        { total: 120, new30: 30, dau: 9, wau: 40, mau: 70, d1_base: 100, d1_kept: 45, d7_base: 80, d7_kept: 20 },
      ]);
    if (sql.includes('analytics_events'))
      return send([
        { name: 'app_open', users: 100, events: 900 },
        { name: 'listing_viewed', users: 60, events: 400 },
        { name: 'listing_created', users: 15, events: 22 },
      ]);
    if (sql.includes('date_trunc')) return send([{ name: 'listings', day: '2026-12-01T00:00:00Z', n: 4 }]);
    if (sql.includes('union all') || sql.includes(' as rows'))
      return send([
        { name: 'listings', rows: 300, new30: 40 },
        { name: 'tags', rows: 12, new30: null },
      ]);
    return send([]);
  };
  return { api: supabaseApi({ token: 't', base: 'http://fake', fetch: fetch as never }), calls };
}

describe('analytics query builders', () => {
  it('quotes plain identifiers and refuses anything else', () => {
    expect(tableRef('listings')).toBe('public."listings"');
    expect(() => tableRef('x"; drop table y; --')).toThrow(/Not a table name/);
    expect(() => tableRef('Users')).toThrow();
  });

  it('builds single read-only SELECTs the read-only endpoint accepts', () => {
    const ent = entitySql([
      { name: 'listings', createdAt: true },
      { name: 'tags', createdAt: false },
    ])!;
    expect(ent).toContain('from public."listings"');
    expect(ent).toContain('null::int as new30 from public."tags"');
    for (const sql of [
      ent,
      growthSql(['listings', 'orders'])!,
      eventsSql(['app_open', "x'); delete from y; --"]),
      eventsSql(null, 7),
      ANALYTICS_SQL.users,
      ANALYTICS_SQL.tables,
      ANALYTICS_SQL.config,
    ])
      expect(() => assertReadOnly(sql)).not.toThrow();
    expect(eventsSql(['app_open', 'bad name'])).toContain("name in ('app_open')");
    expect(entitySql([])).toBeNull();
    expect(growthSql([])).toBeNull();
  });

  it('turns rows into user stats with honest retention', () => {
    expect(toUserStats({ total: 10, mau: 4, d1_base: 8, d1_kept: 2, d7_base: 0, d7_kept: 0 })).toMatchObject({
      total: 10,
      mau: 4,
      d1: 0.25,
      d7: null,
    });
  });

  it('computes a funnel step by step', () => {
    const f = funnelOf(
      ['a', 'b', 'c'],
      new Map([
        ['a', 100],
        ['b', 40],
      ]),
    );
    expect(f).toEqual([
      { name: 'a', users: 100, rate: null },
      { name: 'b', users: 40, rate: 0.4 },
      { name: 'c', users: 0, rate: 0 },
    ]);
  });
});

describe('supabaseAnalytics against a fake Management API', () => {
  it('queries only the entities that exist remotely, never writes', async () => {
    const { api, calls } = fakeSupabase({ events: true });
    const r = await supabaseAnalytics(api, REF, {
      entities: ['listings', 'orders', 'missing_table', 'tags'],
      events: [],
    });
    expect(r.users).toEqual({ ok: true, data: expect.objectContaining({ total: 120, mau: 70, d1: 0.45, d7: 0.25 }) });
    expect(r.entities).toEqual({
      ok: true,
      data: [
        { name: 'listings', rows: 300, new30: 40 },
        { name: 'tags', rows: 12, new30: null },
      ],
    });
    expect(r.growth.ok && r.growth.data[0]).toEqual({ name: 'listings', day: '2026-12-01', n: 4 });
    expect(r.events.ok && r.events.data.map((e) => e.name)).toEqual(['app_open', 'listing_viewed', 'listing_created']);
    expect(r.requests).toEqual({ ok: true, data: 12 });
    const sqls = calls.filter((c) => c.sql).map((c) => c.sql!);
    expect(sqls.some((s) => s.includes('missing_table'))).toBe(false);
    expect(calls.filter((c) => c.method === 'POST').every((c) => c.url.endsWith('/database/query/read-only'))).toBe(
      true,
    );
  });

  it('falls back to the remote tables (minus Shipwright’s own) and explains a missing events table', async () => {
    const { api, calls } = fakeSupabase();
    const r = await supabaseAnalytics(api, REF, { entities: [], events: [] });
    expect(r.events).toEqual({ ok: false, error: expect.stringMatching(/No public.analytics_events table yet/) });
    const ent = calls.find((c) => c.sql?.includes(' as rows'))!.sql!;
    expect(ent).toContain('public."listings"');
    expect(ent).not.toContain('app_config');
  });
});

describe('config write guard', () => {
  const keys: ConfigKey[] = [
    { key: 'max_photos', type: 'int', default: 5, description: '', flag: false, module: 'listings' },
    { key: 'new_checkout', type: 'bool', default: false, description: '', flag: true, module: 'orders' },
    { key: 'welcome', type: 'string', default: 'Hi', description: '', flag: false, module: 'onboarding' },
    { key: 'limits', type: 'json', default: '{}', description: '', flag: false, module: 'core' },
  ];

  it('is read-only until confirmed, and only for declared keys of the right type', () => {
    expect(() => assertConfigWrite(keys, { key: 'max_photos', env: 'production', value: '8', confirm: false })).toThrow(
      /Confirm/,
    );
    expect(() => assertConfigWrite(keys, { key: 'other', env: 'production', value: '8', confirm: true })).toThrow(
      /not declared/,
    );
    expect(() =>
      assertConfigWrite(keys, { key: 'max_photos', env: 'production', value: 'eight', confirm: true }),
    ).toThrow(/takes a whole number/);
    expect(() =>
      assertConfigWrite(keys, { key: 'max_photos', env: 'staging' as 'production', value: '8', confirm: true }),
    ).toThrow(/development or production/);
    expect(assertConfigWrite(keys, { key: 'new_checkout', env: 'development', value: 'on', confirm: true }).json).toBe(
      'true',
    );
    expect(
      assertConfigWrite(keys, { key: 'limits', env: 'development', value: '{ "a": 1 }', confirm: true }).json,
    ).toBe('{"a":1}');
  });

  it('writes exactly one upsert, with the value escaped', () => {
    const w = assertConfigWrite(keys, {
      key: 'welcome',
      env: 'production',
      value: "it's'); drop table x; --",
      confirm: true,
    });
    const sql = configWriteSql(w);
    expect(sql).toContain(`'"it''s''); drop table x; --"'::jsonb`);
    expect(() => assertConfigUpsert(sql)).not.toThrow();
    expect(() => assertConfigUpsert('delete from public.app_config')).toThrow();
    expect(() => assertConfigUpsert(`${sql}; drop table x`)).toThrow();
  });

  it('sends the upsert to the write endpoint and refuses any other SQL before the network', async () => {
    const { api, calls } = fakeSupabase();
    const w = assertConfigWrite(keys, { key: 'max_photos', env: 'production', value: '8', confirm: true });
    await api.configUpsert(REF, configWriteSql(w));
    expect(calls.at(-1)).toMatchObject({ method: 'POST', url: `http://fake/v1/projects/${REF}/database/query` });
    const n = calls.length;
    await expect(api.configUpsert(REF, 'drop table public.listings')).rejects.toThrow(
      /Only a single app_config upsert/,
    );
    expect(calls.length).toBe(n);
  });
});

describe('RevenueCat and Clarity readers', () => {
  const fetchOf = (body: unknown, seen: string[] = []) =>
    (async (url: string, init?: { headers?: Record<string, string> }) => {
      seen.push(`${url} ${init?.headers?.Authorization}`);
      return { ok: true, status: 200, json: async () => body };
    }) as never;

  it('reads the RevenueCat overview metrics', async () => {
    const seen: string[] = [];
    const r = await revenueCatOverview(
      fetchOf(
        {
          metrics: [
            { id: 'mrr', value: 1620 },
            { id: 'active_subscriptions', value: 380 },
            { id: 'active_trials', value: 41 },
          ],
        },
        seen,
      ),
      'sk_test',
      'proj1a2b3c',
      'http://rc',
    );
    expect(r).toMatchObject({ mrr: 1620, activeSubscriptions: 380, activeTrials: 41, revenue28d: null });
    expect(seen[0]).toBe('http://rc/v2/projects/proj1a2b3c/metrics/overview Bearer sk_test');
    await expect(revenueCatOverview(fetchOf({}), 'k', '../x')).rejects.toThrow(/project id/);
  });

  it('sums Clarity live insights', async () => {
    const r = await clarityInsights(
      fetchOf([
        { metricName: 'Traffic', information: [{ totalSessionCount: '120', distinctUserCount: '80' }] },
        { metricName: 'RageClickCount', information: [{ subTotal: '7' }, { subTotal: '3' }] },
        { metricName: 'ScrollDepth', information: [{ averageScrollDepth: 50 }, { averageScrollDepth: 70 }] },
      ]),
      'tok',
      3,
      'http://clarity',
    );
    expect(r).toEqual({
      sessions: 120,
      users: 80,
      rageClicks: 10,
      deadClicks: null,
      quickBacks: null,
      scrollDepth: 60,
    });
  });
});
