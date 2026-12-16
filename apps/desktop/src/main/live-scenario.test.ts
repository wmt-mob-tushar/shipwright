/**
 * Live end-to-end scenario on this machine (real Claude Code and Codex logins, real tokens). Skipped unless
 * SHIPWRIGHT_LIVE=1. It drives the same engine the desktop app runs:
 *
 *   SHIPWRIGHT_LIVE=1 LIVE_APP=/path/to/leafdoc bunx vitest run apps/desktop/src/main/live-scenario.test.ts
 *
 * Writes a JSON report next to the app folder (.shipwright/live-report.json).
 */
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { createEngine, type Engine } from './engine';

const LIVE = process.env.SHIPWRIGHT_LIVE === '1';
const APP = process.env.LIVE_APP ?? join(homedir(), 'WMT/WorkSpace/Demo/shipwright-test-apps/leafdoc');
const report: Record<string, unknown> = { at: new Date().toISOString(), app: APP, steps: [] as unknown[] };
const step = (name: string, ok: boolean, detail: unknown) => {
  (report.steps as unknown[]).push({ name, ok, detail });
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}`, typeof detail === 'string' ? detail : JSON.stringify(detail));
};
const wait = async (cond: () => boolean, ms: number) => {
  const end = Date.now() + ms;
  while (!cond() && Date.now() < end) await new Promise((r) => setTimeout(r, 1000));
  return cond();
};
const SETTLED = ['ended', 'stopped', 'failed', 'waiting', 'paused', 'blocked'];

describe.skipIf(!LIVE)('live scenario · LeafDoc (plant identification idea)', () => {
  let engine: Engine;
  let appId = '';

  afterAll(() => {
    writeFileSync(join(APP, '.shipwright', 'live-report.json'), JSON.stringify(report, null, 2));
    engine?.close();
  });

  it('links the local CLIs and registers the app', async () => {
    engine = await createEngine();
    const accs = engine.store.accounts();
    const claude = accs.find((a) => a.kind === 'claude_login' && a.configDir === join(homedir(), '.claude'));
    const codex = accs.find((a) => a.kind === 'codex_login');
    step(
      'local Claude Code login linked',
      !!claude && claude.health !== 'expired',
      claude ? `${claude.id} · ${claude.health}` : 'missing',
    );
    step(
      'local Codex CLI login linked',
      !!codex && codex.health !== 'expired',
      codex ? `${codex.id} · ${codex.health}` : 'missing',
    );
    step(
      'no API-key accounts in routing',
      engine.router.loginAccounts().every((a) => a.kind.endsWith('_login')),
      engine.router.loginAccounts().map((a) => a.id),
    );
    const existing = engine.store.apps().find((a) => a.path === APP);
    appId = existing?.id ?? engine.store.registerApp({ name: 'LeafDoc', path: APP, color: '#178A4C' }).id;
    step('app registered', !!appId, appId);
    expect(claude).toBeTruthy();
  });

  it('indexes the vault and the code', async () => {
    engine.memory.ensureIndexed(appId);
    const indexed = await wait(
      () => existsSync(join(APP, '.codegraph', 'codegraph.db')) && !engine.memory.indexing(appId),
      120_000,
    );
    step(
      'CodeGraph index built for the app folder',
      indexed,
      existsSync(join(APP, '.codegraph')) ? 'ok' : 'no .codegraph',
    );
    const v = engine.memory.vault(appId, true)!;
    const has = (f: string, t: string) => v.links.some((l) => l.from === f && l.to === t);
    step('vault notes', v.notes.length >= 9, `${v.notes.length} notes, ${v.links.length} links`);
    step('wikilinks resolve (intake → identify)', has('docs/00-intake.md', 'docs/05-modules/identify.md'), '');
    step('depends front matter links (prd → intake)', has('docs/03-prd.md', 'docs/00-intake.md'), '');
    expect(v.notes.length).toBeGreaterThan(0);
  });

  it('runs a Claude research session from a context pack and writes a handoff note', async () => {
    const { session } = engine.sessions.start({
      appId,
      role: 'analyst-a',
      task: 'Research for LeafDoc: write docs/01-research.md',
      cwd: APP,
      modelId: 'sonnet',
      effort: 'low',
      prompt:
        'Write docs/01-research.md for LeafDoc (max 450 words). Use WebSearch/WebFetch on the reference product in docs/00-intake.md to check its public claims (plants per day, accuracy) and list 3 other competitors. Mark each claim verified, unverified or contradicted, with the source URL. Keep the front matter, set status: done, and link [[00-intake]] and [[identify]]. Update .shipwright/progress.md when done.',
    });
    report.claudeSession = session.id;
    const done = await wait(() => SETTLED.includes(engine.store.session(session.id)?.state ?? ''), 8 * 60_000);
    const s = engine.store.session(session.id)!;
    step(
      'Claude session finished',
      done && s.state === 'ended',
      `${s.state} · ${s.turns} turns · fresh ${s.freshTokens} · cache ${s.cacheReadTokens} · $${s.costUsd.toFixed(3)}`,
    );
    step(
      'command used the local login (no API key env)',
      !/ANTHROPIC_API_KEY/.test(s.command),
      s.command.slice(0, 220),
    );
    step('web tools allowed for research', s.command.includes('--allowedTools WebSearch,WebFetch'), '');
    const pack = engine.store.packs(appId).find((p) => p.sessionId === session.id);
    step(
      'context pack built (≤ budget)',
      !!pack && pack.tokens <= pack.budget && pack.items.length > 0,
      pack ? pack.items.map((i) => `${i.path} (${i.reason})`) : 'none',
    );
    step('CodeGraph attached', s.command.includes('--mcp-config'), '');
    const research = readFileSync(join(APP, 'docs/01-research.md'), 'utf8');
    step('research note written', research.length > 600 && /status:\s*done/.test(research), `${research.length} chars`);
    const usage = engine.store.usageHourly({
      since: new Date(Date.now() - 3600_000).toISOString().slice(0, 13),
      appId,
    });
    step(
      'prompt-cache stats recorded',
      usage.some((u) => u.cacheRead > 0),
      usage.map((u) => ({
        role: u.role,
        read: u.cacheRead,
        write: u.cacheWrite,
        w1h: u.cacheWrite1h,
        saved: +u.savedUsd.toFixed(4),
      })),
    );
    const handoffs = existsSync(join(APP, '.shipwright/handoffs'))
      ? readdirSync(join(APP, '.shipwright/handoffs'))
      : [];
    step(
      'handoff note written back to the vault',
      handoffs.some((h) => h.endsWith(`${session.id.slice(-6)}.md`)),
      handoffs,
    );
    const v = engine.memory.vault(appId, true)!;
    step(
      'graph shows the handoff note in Sessions',
      v.notes.some((n) => n.group === 'sessions'),
      '',
    );
    report.lines = engine.store
      .lines(session.id)
      .slice(-15)
      .map((l) => `${l.kind}: ${l.text.slice(0, 160)}`);
  });

  it('runs a Codex session on the ChatGPT login', async () => {
    const codex = engine.store.accounts().find((a) => a.kind === 'codex_login');
    if (!codex) return step('Codex session', false, 'no Codex login');
    const { session } = engine.sessions.start({
      appId,
      role: 'qa-tests',
      task: 'Write docs/07-tests/identify-cases.md',
      cwd: APP,
      accountId: codex.id,
      modelId: 'gpt-6-luna',
      effort: 'low',
      prompt:
        'Create docs/07-tests/identify-cases.md: front matter (status: draft, owner: qa-tests, depends: [identify]), then 5 Given/When/Then test cases for the identify module of LeafDoc described in docs/00-intake.md. Link [[identify]]. Do not touch other files.',
    });
    report.codexSession = session.id;
    const done = await wait(() => SETTLED.includes(engine.store.session(session.id)?.state ?? ''), 6 * 60_000);
    const s = engine.store.session(session.id)!;
    const limited = engine.store.lines(session.id).some((l) => /usage limit|hit its limit/i.test(l.text));
    const next = engine.store.sessions({ appId }).find((x) => x.parentId === session.id);
    if (limited)
      step(
        'Codex plan limit → handed off to the next account',
        !!next,
        next ? `${next.id} on ${next.model}` : 'no handoff',
      );
    else
      step(
        'Codex session finished',
        done && s.state === 'ended' && s.freshTokens > 0,
        `${s.state} · fresh ${s.freshTokens} · cache ${s.cacheReadTokens}`,
      );
    if (next) await wait(() => SETTLED.includes(engine.store.session(next.id)?.state ?? ''), 6 * 60_000);
    step('Codex test cases written', existsSync(join(APP, 'docs/07-tests/identify-cases.md')), '');
    step('Codex command had CodeGraph MCP', s.command.includes('mcp_servers.codegraph'), s.command.slice(0, 240));
    report.codexLines = engine.store
      .lines(session.id)
      .slice(-10)
      .map((l) => `${l.kind}: ${l.text.slice(0, 160)}`);
  });

  it('starts fresh from the handoff note when the cache is cold', async () => {
    const id = report.claudeSession as string | undefined;
    if (!id) return;
    engine.store.updateSession(id, { lastEventAt: new Date(Date.now() - 20 * 60_000).toISOString() });
    const next = engine.sessions.resume(id, 'Only reply DONE.');
    const fresh = next.id !== id && next.lineage === 'handoff';
    step('cold resume → fresh session from handoff note', fresh, `${next.id} · ${next.lineage}`);
    await wait(() => engine.store.session(next.id)?.state === 'running', 20_000);
    if (engine.sessions.isLive(next.id)) engine.sessions.stop(next.id);
    await wait(() => SETTLED.includes(engine.store.session(next.id)?.state ?? ''), 60_000);
    const pack = engine.store.packs(appId).find((p) => p.sessionId === next.id);
    step(
      'fresh session packed the last handoff note',
      !!pack?.items.some((i) => i.path.startsWith('.shipwright/handoffs/')),
      pack?.items.map((i) => i.path),
    );
  });
});
