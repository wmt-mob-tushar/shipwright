import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DEFAULT_STACK } from '@shipwright/library';
import { describe, expect, it } from 'vitest';
import {
  appEvidence,
  CONNECTORS,
  type ConnectorDeps,
  connectorBrief,
  connectorServers,
  onForApp,
  recommend,
  testConnector,
} from './connectors';
import { mcpLaunch } from './tools';

const tmp = () => mkdtempSync(join(tmpdir(), 'sw-cx-'));

function app(files: Record<string, string>) {
  const dir = tmp();
  for (const [f, t] of Object.entries(files)) {
    mkdirSync(join(dir, f, '..'), { recursive: true });
    writeFileSync(join(dir, f), t);
  }
  return dir;
}

const ROOM = {
  'docs/03-prd.md': 'Redesign a room photo with Gemini. Credits are bought with Google Play Billing.',
  'docs/04-architecture.md':
    'Supabase edge functions verify purchases (purchase verification). RevenueCat was rejected.',
  'pubspec.yaml': 'dependencies:\n  supabase_flutter: ^2.0.0\n  firebase_crashlytics: ^4.0.0\n',
  'docs/11-technical/readiness.json': JSON.stringify({ keys: [{ name: 'GEMINI_API_KEY' }, { name: 'SUPABASE_URL' }] }),
};

function deps(dir: string, settings: Record<string, unknown> = {}, secrets: string[] = []): ConnectorDeps {
  const s = new Map(Object.entries(settings));
  return {
    setting: <T>(k: string, f: T) => (s.has(k) ? (s.get(k) as T) : f),
    setSetting: (k, v) => void s.set(k, v),
    hasSecret: (n) => secrets.includes(n),
    app: (id) => (id === 'a1' ? { path: dir, stack: DEFAULT_STACK } : null),
  };
}

describe('connectors for an app', () => {
  it('finds what the app needs in its stack, key list and dependencies, and suggests what its documents mention', () => {
    const recs = recommend(DEFAULT_STACK, appEvidence(app(ROOM)));
    const by = Object.fromEntries(recs.map((r) => [r.id, r]));
    expect(by.supabase?.level).toBe('needed');
    expect(by.supabase?.reasons.join(' ')).toMatch(/stack uses it/);
    expect(by.gemini).toMatchObject({ level: 'needed' });
    expect(by.gemini?.reasons[0]).toMatch(/GEMINI_API_KEY/);
    expect(by.firebase?.level).toBe('needed');
    expect(by['google-play']?.level).toBe('suggested');
    expect(by.revenuecat?.level).toBe('suggested');
    expect(by.stripe).toBeUndefined();
    // Needed first.
    expect(recs.findIndex((r) => r.level === 'suggested')).toBeGreaterThan(
      recs.findLastIndex((r) => r.level === 'needed'),
    );
    // Built-in tools are never recommended (nothing to install).
    expect(recs.some((r) => ['codegraph', 'pencil', 'device', 'context7'].includes(r.id))).toBe(false);
  });

  it('every catalogue entry with keys stores them under env-style names, and MCP servers come from real packages', () => {
    for (const c of CONNECTORS) {
      for (const k of c.keys) expect(k.name).toMatch(/^[A-Z][A-Z0-9_]+$/);
      if (c.mcp && 'url' in c.mcp) expect(c.keys.map((k) => k.name)).toContain(c.mcp.bearerEnv);
      if (c.mcp && 'command' in c.mcp)
        for (const v of c.mcp.passEnv ?? []) expect(c.keys.map((k) => k.name)).toContain(v);
    }
  });

  it('an installed connector is on for the apps that need it, off by hand, and its tools go to its roles only', () => {
    const dir = app(ROOM);
    const installed = { supabase: { at: 'x' }, stripe: { at: 'x' }, revenuecat: { at: 'x', apps: { a1: false } } };
    const d = deps(dir, { 'connectors.installed': installed }, ['SUPABASE_ACCESS_TOKEN', 'REVENUECAT_API_KEY_V2']);
    expect(onForApp('supabase', 'a1', d)).toBe(true);
    // Stripe is installed but this app does not use it.
    expect(onForApp('stripe', 'a1', d)).toBe(false);
    expect(onForApp('revenuecat', 'a1', d)).toBe(false);
    expect(onForApp('gemini', 'a1', d)).toBe(false);
    const servers = connectorServers('supabase', 'a1', d);
    expect(servers).toEqual([
      {
        name: 'cx-supabase',
        command: 'npx',
        args: ['-y', '@supabase/mcp-server-supabase@latest', '--read-only'],
        passEnv: ['SUPABASE_ACCESS_TOKEN'],
      },
    ]);
    expect(connectorServers('pm', 'a1', d)).toEqual([]);
    // No key in the keychain → not attached (it would fail in every run).
    expect(connectorServers('supabase', 'a1', deps(dir, { 'connectors.installed': installed }))).toEqual([]);
  });

  it('tells each session what is connected and what it should mock', () => {
    const dir = app(ROOM);
    const d = deps(dir, { 'connectors.installed': { supabase: { at: 'x' } } }, ['SUPABASE_ACCESS_TOKEN']);
    const brief = connectorBrief('a1', 'backend-dev', d) ?? '';
    expect(brief).toMatch(/Supabase: connected\. MCP tools: `cx-supabase`/);
    expect(brief).toMatch(/Gemini API: not connected \(GEMINI_API_KEY\)\. Build against a fake/);
    expect(brief).not.toMatch(/RevenueCat/);
    expect(connectorBrief(null, 'backend-dev', d)).toBeNull();
  });

  it('a hosted server is attached with its URL; the bearer key stays in the environment, never in a file', () => {
    const d = deps(
      app({ 'docs/03-prd.md': 'Purchases through RevenueCat.' }),
      {
        'connectors.installed': { revenuecat: { at: 'x' } },
      },
      ['REVENUECAT_API_KEY_V2'],
    );
    const servers = connectorServers('mobile-dev', 'a1', d);
    expect(servers[0]).toMatchObject({ name: 'cx-revenuecat', url: 'https://mcp.revenuecat.ai/mcp' });
    const claude = mcpLaunch(servers, 'claude', tmp());
    const cfg = JSON.parse(readFileSync(claude.mcpConfigPath as string, 'utf8'));
    expect(cfg.mcpServers['cx-revenuecat']).toEqual({
      type: 'http',
      url: 'https://mcp.revenuecat.ai/mcp',
      headers: { Authorization: 'Bearer ${REVENUECAT_API_KEY_V2}' },
    });
    expect(claude.allowedTools).toEqual(['mcp__cx-revenuecat']);
    const codex = mcpLaunch(servers, 'codex', tmp());
    expect(codex.codexConfig).toEqual([
      'mcp_servers.cx-revenuecat.url="https://mcp.revenuecat.ai/mcp"',
      'mcp_servers.cx-revenuecat.bearer_token_env_var="REVENUECAT_API_KEY_V2"',
      'mcp_servers.cx-revenuecat.default_tools_approval_mode="approve"',
    ]);
  });

  it('tests a connector: missing keys, a refused key, a working one', async () => {
    const rc = CONNECTORS.find((c) => c.id === 'revenuecat');
    if (!rc) throw new Error('no revenuecat');
    expect(await testConnector(rc, { secret: () => null, resolveBin: () => null })).toEqual({
      ok: false,
      detail: 'Missing REVENUECAT_API_KEY_V2',
    });
    const fake = (status: number) => (async () => new Response('{}', { status })) as unknown as typeof fetch;
    const secret = () => 'sk_test';
    expect((await testConnector(rc, { secret, resolveBin: () => null, fetch: fake(401) })).detail).toMatch(
      /refused the key/,
    );
    expect((await testConnector(rc, { secret, resolveBin: () => null, fetch: fake(200) })).ok).toBe(true);
    const gem = CONNECTORS.find((c) => c.id === 'gemini');
    if (!gem) throw new Error('no gemini');
    expect((await testConnector(gem, { secret, resolveBin: () => null })).ok).toBe(true);
  });
});
