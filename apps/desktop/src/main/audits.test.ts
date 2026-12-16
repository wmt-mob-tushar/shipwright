import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DEFAULT_STACK } from '@shipwright/library';
import { describe, expect, it } from 'vitest';
import { asoAudit, phaseAudits, releaseAudit } from './audits';
import { keyLibraries, libdocFile, pubspecDeps, syncLibdocs } from './libdocs';

const app = (files: Record<string, string>) => {
  const dir = mkdtempSync(join(tmpdir(), 'aud-'));
  for (const [rel, text] of Object.entries(files)) {
    mkdirSync(join(dir, rel, '..'), { recursive: true });
    writeFileSync(join(dir, rel), text);
  }
  return dir;
};

describe('phase audits', () => {
  it('reads each phase verdict from its files, pending until they exist', () => {
    const dir = app({
      'docs/02-research/verdict.json': JSON.stringify({
        verdict: 'go',
        score: 7.4,
        competitors: [{}, {}],
        claimsChecked: [{ status: 'verified' }, { status: 'contradicted' }],
      }),
      'docs/06-design/review.md': '| Screen | Issue | Severity |\n| login | low contrast | high |\n',
      'docs/08-reviews/auth.json': '{"verdict":"pass"}',
      'docs/08-reviews/garden.json': '{"verdict":"changes"}',
      'docs/08-reviews/auth.lead-1.json': '{"decision":"accept"}',
      'docs/09-security.md': '# s\n',
      'docs/08-bugs/auth-security-1.md': '---\nstatus: open\nseverity: high\n---\n',
      'docs/11-store/precheck.json': JSON.stringify({ checks: [{ result: 'pass' }, { result: 'warning' }] }),
    });
    const a = Object.fromEntries(phaseAudits(dir).map((x) => [x.id, x]));
    expect(a.market).toMatchObject({ verdict: 'warn', role: 'reconcile', mascot: 'Owl' });
    expect(a.market?.summary).toContain('1 contradicted');
    expect(a.consistency?.verdict).toBe('pending');
    expect(a.design?.verdict).toBe('fail');
    expect(a.code).toMatchObject({ verdict: 'warn', summary: expect.stringContaining('garden') });
    expect(a.security).toMatchObject({ verdict: 'fail', summary: '1 High finding still open' });
    expect(a.release?.verdict).toBe('pending');
    expect(a.store).toMatchObject({ verdict: 'warn' });
    expect(a.aso?.verdict).toBe('pending');
    expect(phaseAudits(dir, 'P5').map((x) => x.id)).toEqual(['code', 'security']);
  });

  it('release audit: version, notes, artifact and open High bugs', () => {
    const dir = app({
      'docs/09-releases/release.json': '{"version":"0.2.0","previous":"0.2.0"}',
      'docs/09-releases/notes.md': "# Notes\n## What's new\n",
      'docs/08-bugs/a.md': '---\nstatus: open\nseverity: high\n---\n',
    });
    const r = releaseAudit(dir, { artifact: 'build/app.apk' });
    expect(r.verdict).toBe('fail');
    expect(r.checks.map((c) => [c.id, c.result])).toEqual([
      ['version', 'pass'],
      ['bump', 'fail'],
      ['notes', 'warn'],
      ['artifact', 'warn'],
      ['bugs', 'fail'],
    ]);
    expect(JSON.parse(readFileSync(join(dir, 'docs/09-releases/audit.json'), 'utf8')).verdict).toBe('fail');
    expect(phaseAudits(dir, 'P6')[0]).toMatchObject({ verdict: 'fail', role: 'release' });
  });

  it('ASO audit: store limits, keyword placement and sourced volumes', () => {
    const dir = app({
      'docs/10-marketing/store-listing.json': JSON.stringify({
        apple: {
          name: 'LeafDoc: Plant Doctor',
          subtitle: 'x'.repeat(31),
          keywords: 'plant',
          promoText: 'p',
          description: 'd',
        },
        google: { title: 'LeafDoc', shortDescription: 's', fullDescription: 'f' },
      }),
      'docs/10-marketing/aso-keywords.json': JSON.stringify({
        keywords: [
          { keyword: 'plant doctor', volume: 900, estimate: true, placedIn: 'Title' },
          { keyword: 'leaf scanner', volume: 300, placedIn: 'Subtitle' },
        ],
      }),
    });
    const r = asoAudit(dir);
    expect(r.verdict).toBe('fail');
    expect(r.checks.find((c) => c.id === 'apple.subtitle')).toMatchObject({ result: 'fail' });
    expect(r.checks.find((c) => c.id === 'estimates')?.note).toContain('1 volume');
    expect(r.checks.find((c) => c.id === 'placement')?.note).toContain('leaf scanner');
  });
});

describe('library notes', () => {
  it('reads pubspec dependencies and puts the stack libraries first', () => {
    const deps = pubspecDeps(
      'name: x\ndependencies:\n  flutter:\n    sdk: flutter\n  go_router: ^14.2.0\n  http: ">=1.1.0 <2.0.0"\ndev_dependencies:\n  freezed: 2.5.2\n',
    );
    expect(deps).toMatchObject({ go_router: '14.2.0', http: '1.1.0', freezed: '2.5.2', flutter: 'latest' });
    const dir = app({ 'pubspec.yaml': 'dependencies:\n  http: ^1.2.0\n  go_router: ^14.2.0\n' });
    const libs = keyLibraries(dir, DEFAULT_STACK);
    expect(libs.map((l) => l.name)).toEqual([
      'flutter_riverpod',
      'riverpod_annotation',
      'go_router',
      'freezed',
      'supabase_flutter',
      'http',
    ]);
    expect(libs.find((l) => l.name === 'go_router')?.version).toBe('14.2.0');
    expect(libs[0]?.version).toBe('latest');
    expect(libdocFile({ name: '@supabase/supabase-js', version: '2.45.0' })).toBe('supabase-supabase-js@2.45.0.md');
  });

  it('a "latest" library takes the newest shared note of any version', () => {
    const shared = app({ 'libdocs/go_router@15.0.0.md': '# 15\n' });
    const dir = app({});
    const r = syncLibdocs(dir, shared, [
      { name: 'go_router', version: 'latest' },
      { name: 'freezed', version: '2.5.2' },
    ]);
    expect(r.copied.map((l) => l.name)).toEqual(['go_router']);
    expect(r.missing.map((l) => l.name)).toEqual(['freezed']);
  });
});

describe('Context7 through a fake MCP server', () => {
  it('the configured server speaks MCP and offers the two tools the prompts name', async () => {
    const { spawn } = await import('node:child_process');
    const { context7Server, TOOL_DEFAULTS } = await import('./tools');
    const { libdocsNote, libdocsTask } = await import('./libdocs');
    const dir = mkdtempSync(join(tmpdir(), 'c7-'));
    const fake = join(dir, 'fake-context7.mjs');
    // A stdio MCP server with Context7's tool names (verified against upstash/context7: resolve-library-id, query-docs).
    writeFileSync(
      fake,
      `import { createInterface } from 'node:readline';
const send = (m) => process.stdout.write(JSON.stringify(m) + '\\n');
createInterface({ input: process.stdin }).on('line', (l) => {
  const m = JSON.parse(l);
  if (m.method === 'initialize') send({ jsonrpc: '2.0', id: m.id, result: { protocolVersion: '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'fake-context7', version: '0' } } });
  if (m.method === 'tools/list') send({ jsonrpc: '2.0', id: m.id, result: { tools: [
    { name: 'resolve-library-id', inputSchema: { type: 'object', required: ['query', 'libraryName'] } },
    { name: 'query-docs', inputSchema: { type: 'object', required: ['libraryId', 'query'] } } ] } });
  if (m.method === 'tools/call') send({ jsonrpc: '2.0', id: m.id, result: { content: [{ type: 'text', text: process.env.CONTEXT7_API_KEY ? 'keyed' : 'anonymous' }] } });
});
`,
    );
    const server = context7Server('mobile-dev', {
      setting: (k) =>
        k === 'tools.context7.command' ? process.execPath : k === 'tools.context7.args' ? [fake] : TOOL_DEFAULTS[k],
      resolveBin: () => null,
      exists: () => true,
      hasSecret: () => true,
    });
    expect(server?.passEnv).toEqual(['CONTEXT7_API_KEY']);
    const child = spawn(server?.command as string, server?.args ?? [], {
      env: { ...process.env, CONTEXT7_API_KEY: 'ctx7sk-test' },
      stdio: ['pipe', 'pipe', 'inherit'],
    });
    const replies: Record<number, { result: { tools?: { name: string }[]; content?: { text: string }[] } }> = {};
    let buf = '';
    child.stdout.on('data', (d) => {
      buf += String(d);
      for (let i = buf.indexOf('\n'); i >= 0; i = buf.indexOf('\n')) {
        const m = JSON.parse(buf.slice(0, i));
        replies[m.id] = m;
        buf = buf.slice(i + 1);
      }
    });
    const ask = (id: number, method: string, params: unknown = {}) =>
      child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
    ask(1, 'initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't', version: '0' } });
    ask(2, 'tools/list');
    ask(3, 'tools/call', { name: 'query-docs', arguments: { libraryId: '/rrousselgit/riverpod', query: 'Notifier' } });
    const { vi } = await import('vitest');
    await vi.waitFor(() => expect(replies[3]).toBeDefined(), { timeout: 5000 });
    child.kill();
    const names = (replies[2]?.result.tools ?? []).map((t) => t.name);
    expect(names).toEqual(['resolve-library-id', 'query-docs']);
    expect(replies[3]?.result.content?.[0]?.text).toBe('keyed');
    for (const n of names) {
      expect(libdocsTask([{ name: 'go_router', version: '14.2.0' }])).toContain(`\`${n}\``);
      expect(libdocsNote(dir)).toContain(`\`${n}\``);
    }
  });
});
