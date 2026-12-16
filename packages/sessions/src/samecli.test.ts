import { EventEmitter } from 'node:events';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { Router } from '@shipwright/router';
import { memoryBackend, Secrets } from '@shipwright/secrets';
import type { Account } from '@shipwright/shared';
import { Store } from '@shipwright/store';
import { describe, expect, it } from 'vitest';
import { HANDOFF_LOG, type HandoffRecord, movesProvider, SessionManager, type SpawnFn } from './manager';

/**
 * Same-provider-first fallback: a limited session continues its own conversation on another login of the same CLI
 * (transcript or rollout copied, CLI resumed) before any provider switch, and starts on one login are staggered.
 * Fake CLIs replay fixtures; config folders are temp dirs (never ~/.claude or ~/.codex).
 */
const fx = (name: string) =>
  readFileSync(join(__dirname, '__fixtures__', name), 'utf8')
    .trim()
    .split('\n');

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

type Call = { bin: string; args: string[]; env: NodeJS.ProcessEnv; at: number; stdin: string };
function fakeCli(runs: { lines: string[]; code?: number }[]): { spawn: SpawnFn; calls: Call[] } {
  const calls: Call[] = [];
  const spawn: SpawnFn = (bin, args, opts) => {
    const run = runs[Math.min(calls.length, runs.length - 1)]!;
    const call: Call = { bin, args, env: opts.env, at: Date.now(), stdin: '' };
    calls.push(call);
    const child = new EventEmitter() as any;
    child.stdout = new PassThrough();
    child.stderr = new PassThrough();
    child.stdin = new PassThrough();
    child.stdin.on('data', (b: Buffer) => {
      call.stdin += b.toString();
    });
    child.pid = 4242;
    child.kill = (sig: string) => {
      setImmediate(() => {
        child.stdout.end();
        child.emit('exit', null, sig);
      });
      return true;
    };
    setImmediate(() => {
      for (const l of run.lines) child.stdout.write(`${l}\n`);
      child.stdout.end();
      setImmediate(() => child.emit('exit', run.code ?? 0, null));
    });
    return child;
  };
  return { spawn, calls };
}

const until = async (cond: () => boolean) => {
  for (let i = 0; i < 200 && !cond(); i++) await new Promise((r) => setTimeout(r, 5));
};

function setup(spawn: SpawnFn, staggerMs = 0) {
  const store = new Store(':memory:');
  const router = new Router(store, '/nope');
  router.ensureDefaults();
  const mgr = new SessionManager({ store, router, secrets: new Secrets(memoryBackend()), spawn, staggerMs });
  return { store, router, mgr };
}

describe('same-CLI-first fallback', () => {
  it('Claude: a limited session resumes the same conversation on another Claude login (transcript copied)', async () => {
    const { spawn, calls } = fakeCli([{ lines: fx('claude-stream.jsonl') }]);
    const { store, mgr } = setup(spawn);
    const dirA = mkdtempSync(join(tmpdir(), 'sw-claude-a-'));
    const dirB = mkdtempSync(join(tmpdir(), 'sw-claude-b-'));
    store.upsertAccount(acc({ id: 'a', kind: 'claude_login', label: 'Claude A', configDir: dirA, slotsMax: 4 }));
    store.upsertAccount(acc({ id: 'b', kind: 'claude_login', label: 'Claude B', configDir: dirB, slotsMax: 4 }));
    store.upsertAccount(acc({ id: 'cx', kind: 'codex_login', label: 'Codex', configDir: '/nope/codex' }));
    const cwd = mkdtempSync(join(tmpdir(), 'sw-app-'));
    const { session } = mgr.start({
      appId: null,
      role: 'triage',
      task: 't',
      cwd,
      prompt: 'p',
      accountId: 'a',
      modelId: 'haiku',
    });
    await until(() => store.session(session.id)?.state === 'ended');
    const s = store.session(session.id)!;
    expect(s.turns).toBeGreaterThan(0);
    // The conversation file lives in login A's folder; A is now limited (cooling for an hour).
    const rel = join('projects', cwd.replace(/[/.]/g, '-'), `${s.cliSessionId}.jsonl`);
    mkdirSync(join(dirA, rel, '..'), { recursive: true });
    writeFileSync(join(dirA, rel), '{"type":"user"}\n');
    store.updateSession(s.id, { state: 'waiting' });
    store.setSetting(`session.${s.id}.wait`, { reason: 'limit', since: new Date().toISOString() });
    store.setAccountHealth('a', 'cooling', new Date(Date.now() + 3_600_000).toISOString(), 1);
    mgr.recheck();

    const child = store.sessions().find((x) => x.lineage === 'handoff')!;
    expect(child).toMatchObject({ parentId: s.id, accountId: 'b', cli: 'claude', cliSessionId: s.cliSessionId });
    expect(existsSync(join(dirB, rel))).toBe(true);
    await until(() => calls.length === 2);
    expect(calls[1]!.bin).toBe('claude');
    expect(calls[1]!.args).toEqual(expect.arrayContaining(['--resume', s.cliSessionId!]));
    expect(calls[1]!.env.CLAUDE_CONFIG_DIR).toBe(dirB);
    const rec = store.getSetting<HandoffRecord[]>(HANDOFF_LOG, [])[0]!;
    expect(rec).toMatchObject({ path: 'same-cli', from: s.id, to: child.id, toLabel: 'Claude B', cli: 'claude' });
    expect(rec.tokensSaved).toBe(s.freshTokens + s.outputTokens);
    expect(store.lines(s.id).some((l) => l.text.startsWith('Kept context on Claude B'))).toBe(true);
    expect(store.session(s.id)?.state).toBe('ended');
  });

  it('Codex: copies the rollout into the other CODEX_HOME and runs `codex exec resume <thread>` there', async () => {
    const ok = fx('codex-ok.jsonl');
    const limit = fx('codex-limit.jsonl').filter((l) => /"type":"(error|turn\.failed)"/.test(l));
    const { spawn, calls } = fakeCli([{ lines: [...ok, ...limit], code: 1 }, { lines: ok }]);
    const { store, mgr } = setup(spawn);
    const homeA = mkdtempSync(join(tmpdir(), 'sw-codex-a-'));
    const homeB = mkdtempSync(join(tmpdir(), 'sw-codex-b-'));
    const thread = '01a25565-6590-7d01-921b-a387d97d3c54';
    const relRollout = join('sessions', '2026', '12', '10', `rollout-2026-12-10T10-00-00-${thread}.jsonl`);
    mkdirSync(join(homeA, relRollout, '..'), { recursive: true });
    writeFileSync(join(homeA, relRollout), '{"type":"session_meta"}\n');
    store.upsertAccount(acc({ id: 'ca', kind: 'codex_login', label: 'Codex A', configDir: homeA }));
    store.upsertAccount(acc({ id: 'cb', kind: 'codex_login', label: 'Codex B', configDir: homeB }));
    store.upsertAccount(acc({ id: 'max', kind: 'claude_login', label: 'Claude', slotsMax: 4 }));
    const cwd = mkdtempSync(join(tmpdir(), 'sw-app-'));
    const { session } = mgr.start({
      appId: null,
      role: 'qa-tests',
      task: 'tests',
      cwd,
      prompt: 'p',
      accountId: 'ca',
      modelId: 'gpt-6.2-sol',
    });
    await until(() => store.sessions().some((x) => x.lineage === 'handoff'));
    const child = store.sessions().find((x) => x.lineage === 'handoff')!;
    expect(child).toMatchObject({ parentId: session.id, accountId: 'cb', cli: 'codex', cliSessionId: thread });
    expect(existsSync(join(homeB, relRollout))).toBe(true);
    await until(() => calls.length === 2);
    expect(calls.map((c) => c.bin)).toEqual(['codex', 'codex']);
    expect(calls[1]!.args.slice(0, 2)).toEqual(['exec', 'resume']);
    expect(calls[1]!.args).toContain(thread);
    expect(calls[1]!.env.CODEX_HOME).toBe(homeB);
    expect(store.getSetting<HandoffRecord[]>(HANDOFF_LOG, [])[0]).toMatchObject({
      path: 'same-cli',
      toLabel: 'Codex B',
    });
  });

  it('crosses providers only when no same-CLI login can take it, with the compact note (never the transcript)', async () => {
    const ok = fx('codex-ok.jsonl');
    const limit = fx('codex-limit.jsonl').filter((l) => /"type":"(error|turn\.failed)"/.test(l));
    const { spawn, calls } = fakeCli([{ lines: [...ok, ...limit], code: 1 }, { lines: fx('claude-stream.jsonl') }]);
    const { store, mgr } = setup(spawn);
    store.upsertAccount(
      acc({ id: 'ca', kind: 'codex_login', label: 'Codex A', configDir: mkdtempSync(join(tmpdir(), 'sw-cx-')) }),
    );
    store.upsertAccount(acc({ id: 'max', kind: 'claude_login', label: 'Claude', slotsMax: 4 }));
    const cwd = mkdtempSync(join(tmpdir(), 'sw-app-'));
    const { session } = mgr.start({
      appId: null,
      role: 'qa-tests',
      task: 'tests',
      cwd,
      prompt: 'Write the tests for module auth.',
      accountId: 'ca',
      modelId: 'gpt-6.2-sol',
    });
    await until(() => calls.length === 2);
    const child = store.sessions().find((x) => x.lineage === 'handoff')!;
    expect(child).toMatchObject({ parentId: session.id, cli: 'claude', accountId: 'max' });
    expect(calls[1]!.args).not.toContain('--resume');
    expect(store.getSetting<HandoffRecord[]>(HANDOFF_LOG, [])[0]).toMatchObject({
      path: 'cross-provider',
      tokensSaved: 0,
    });
    // The new session starts from where the old one got to: its summary, or its last messages when it had none.
    const said = store
      .lines(session.id)
      .filter((l) => l.kind === 'text' && !/usage limit/i.test(l.text))
      .at(-1)?.text;
    const sent = `${calls[1]!.args.join(' ')}\n${calls[1]!.stdin}`;
    if (said) expect(sent).toContain(said.trim().slice(0, 40));
    expect(sent).toMatch(/its last messages, so you continue/);
    // The limit notice is not a summary of the work.
    expect(sent).not.toMatch(/Last summary from the previous session:\nYou.ve hit your usage limit/);
  });

  it('staggers starts on one login: a burst is spaced out, a stopped queued session never starts', async () => {
    const { spawn, calls } = fakeCli([{ lines: fx('claude-stream.jsonl') }]);
    const { store, mgr } = setup(spawn, 40);
    store.upsertAccount(acc({ id: 'a', kind: 'claude_login', label: 'Claude A', slotsMax: 8 }));
    const cwd = mkdtempSync(join(tmpdir(), 'sw-app-'));
    const one = mgr.start({ appId: null, role: 'triage', task: '1', cwd, prompt: 'p' }).session;
    const two = mgr.start({ appId: null, role: 'triage', task: '2', cwd, prompt: 'p' }).session;
    const three = mgr.start({ appId: null, role: 'triage', task: '3', cwd, prompt: 'p' }).session;
    expect(one.state).toBe('running');
    expect(two.state).toBe('queued');
    mgr.stop(three.id);
    await until(() => store.session(two.id)?.state === 'ended');
    await new Promise((r) => setTimeout(r, 150));
    expect(calls).toHaveLength(2);
    expect(calls[1]!.at - calls[0]!.at).toBeGreaterThanOrEqual(35);
    expect(store.session(three.id)?.state).toBe('stopped');
  });
});

describe('a session holding a model of the other CLI', () => {
  it('moves to a login that runs that model before it starts, instead of starting the wrong CLI', async () => {
    const { spawn, calls } = fakeCli([{ lines: fx('codex-ok.jsonl') }]);
    const { store, mgr } = setup(spawn);
    const cx = mkdtempSync(join(tmpdir(), 'sw-codex-'));
    store.upsertAccount(acc({ id: 'cl', kind: 'claude_login', label: 'Claude machine', configDir: '/nope/claude' }));
    store.upsertAccount(acc({ id: 'cx', kind: 'codex_login', label: 'ChatGPT Business', configDir: cx }));
    const cwd = mkdtempSync(join(tmpdir(), 'sw-app-'));
    // What an old build stored: the Claude login with a GPT model.
    const { session } = mgr.start({
      appId: null,
      role: 'debugger',
      task: 'Review · credits',
      cwd,
      prompt: 'p',
      accountId: 'cl',
      modelId: 'gpt-6.2-astra',
    });
    await until(() => calls.length === 1);
    expect(calls[0]!.bin).toBe('codex');
    expect(calls[0]!.env.CODEX_HOME).toBe(cx);
    expect(store.session(session.id)).toMatchObject({ accountId: 'cx', cli: 'codex' });
    expect(store.lines(session.id).some((l) => l.text.includes('moved to ChatGPT Business'))).toBe(true);
  });

  it('a resume moved to the other CLI gets its whole task back, not only "continue"', async () => {
    const { spawn, calls } = fakeCli([{ lines: fx('claude-stream.jsonl') }, { lines: fx('codex-ok.jsonl') }]);
    const { store, mgr } = setup(spawn);
    const cx = mkdtempSync(join(tmpdir(), 'sw-codex-'));
    store.upsertAccount(acc({ id: 'cl', kind: 'claude_login', label: 'Claude machine', slotsMax: 4 }));
    store.upsertAccount(acc({ id: 'cx', kind: 'codex_login', label: 'ChatGPT Business', configDir: cx }));
    const cwd = mkdtempSync(join(tmpdir(), 'sw-app-'));
    const { session } = mgr.start({
      appId: null,
      role: 'debugger',
      task: 'Debug · credits',
      cwd,
      prompt: 'Find why the wallet test fails in module credits.',
      accountId: 'cl',
      modelId: 'sonnet',
    });
    await until(() => store.session(session.id)?.state === 'ended');
    // The owner switches it to a GPT model: the Claude transcript can't be resumed by Codex.
    store.updateSession(session.id, { model: 'gpt-6.2-astra' });
    mgr.resume(session.id);
    await until(() => calls.length === 2);
    expect(calls[1]!.bin).toBe('codex');
    const sent = `${calls[1]!.args.join(' ')}\n${calls[1]!.stdin}`;
    expect(sent).toContain('Find why the wallet test fails in module credits.');
    expect(sent).toContain('An earlier run of this task on another CLI made progress');
  });

  it("a resume takes the role's current effort (a preset change), unless the session's effort was set by hand", async () => {
    const { spawn, calls } = fakeCli([
      { lines: fx('claude-stream.jsonl') },
      { lines: fx('claude-stream.jsonl') },
      { lines: fx('claude-stream.jsonl') },
      { lines: fx('claude-stream.jsonl') },
    ]);
    const { store, router, mgr } = setup(spawn);
    store.upsertAccount(acc({ id: 'cl', kind: 'claude_login', label: 'Claude', slotsMax: 4 }));
    const cwd = mkdtempSync(join(tmpdir(), 'sw-app-'));
    const base = { appId: null, role: 'debugger', task: 'Debug · credits', cwd, prompt: 'p', accountId: 'cl' };
    const a = mgr.start({ ...base, modelId: 'sonnet' }).session;
    const pinned = mgr.start({ ...base, modelId: 'sonnet', effort: 'low' }).session;
    await until(() => store.session(a.id)?.state === 'ended' && store.session(pinned.id)?.state === 'ended');
    const role = router.role('debugger');
    const next = role.effort === 'xhigh' ? 'medium' : 'xhigh';
    store.setRole({ ...role, effort: next });
    mgr.resume(a.id);
    mgr.resume(pinned.id);
    await until(() => calls.length === 4);
    expect(store.session(a.id)?.effort).toBe(next);
    expect(store.lines(a.id).some((l) => l.text.includes(`→ ${next}: the role's setting changed`))).toBe(true);
    expect(store.session(pinned.id)?.effort).toBe('low');
  });

  it('a free session moved to another provider starts fresh (its reasoning fields would be rejected)', () => {
    expect(movesProvider('free:nvidia/nvidia/nemotron-3-ultra-550b-a55b', 'free:groq/openai/gpt-oss-120b')).toBe(true);
    expect(movesProvider('free:groq/openai/gpt-oss-120b', 'free:groq/llama-4')).toBe(false);
    expect(movesProvider('free:unknown/previous', 'free:groq/openai/gpt-oss-120b')).toBe(true);
    expect(movesProvider('sonnet', 'free:groq/openai/gpt-oss-120b')).toBe(true);
    expect(movesProvider('sonnet', 'opus')).toBe(false); // plan models: the same-CLI handoff covers them
    expect(movesProvider(null, 'free:groq/openai/gpt-oss-120b')).toBe(false);
  });

  it("runs on the role's usual routing when no login can run the given model now, and says why", () => {
    const { spawn } = fakeCli([{ lines: fx('claude-stream.jsonl') }]);
    const { store, mgr } = setup(spawn);
    store.upsertAccount(acc({ id: 'cl', kind: 'claude_login', label: 'Claude', configDir: '/nope/claude' }));
    store.upsertAccount(
      acc({ id: 'cx', kind: 'codex_login', label: 'Codex', health: 'cooling', coolingUntil: '2999-01-01T00:00:00Z' }),
    );
    const { session } = mgr.start({
      appId: null,
      role: 'debugger',
      task: 't',
      cwd: mkdtempSync(join(tmpdir(), 'sw-app-')),
      prompt: 'p',
      modelId: 'gpt-6.2-astra',
    });
    expect(session).toMatchObject({ accountId: 'cl', cli: 'claude' });
    expect(session.model).not.toBe('gpt-6.2-astra');
    expect(store.lines(session.id)[0]?.text).toMatch(/gpt-6.2-astra has no free login/);
  });
});

describe('back to a plan login after a fallback', () => {
  it('a routed session on OpenCode moves back to a Claude login once one is free, after its current step', async () => {
    const calls: string[] = [];
    const spawn: SpawnFn = (bin, args) => {
      calls.push(bin);
      const child = new EventEmitter() as any;
      child.stdout = new PassThrough();
      child.stderr = new PassThrough();
      child.stdin = new PassThrough();
      child.pid = 4243;
      child.kill = (sig: string) => {
        setImmediate(() => {
          child.stdout.end();
          child.emit('exit', null, sig);
        });
        return true;
      };
      // The OpenCode run keeps working until it is paused; the Claude run finishes.
      if (bin !== 'opencode')
        setImmediate(() => {
          for (const l of fx('claude-stream.jsonl')) child.stdout.write(`${l}\n`);
          child.stdout.end();
          setImmediate(() => child.emit('exit', 0, null));
        });
      return child;
    };
    const { store, mgr } = setup(spawn);
    const oc = mkdtempSync(join(tmpdir(), 'sw-oc-'));
    store.upsertAccount(acc({ id: 'oc', kind: 'opencode_login', label: 'OpenCode login', configDir: oc }));
    const cwd = mkdtempSync(join(tmpdir(), 'sw-app-'));
    const { session } = mgr.start({
      appId: null,
      role: 'mobile-dev',
      task: 'Debug · app-shell',
      cwd,
      prompt: 'p',
      accountId: 'oc',
      modelId: 'opencode-default',
    });
    await until(() => store.session(session.id)?.state === 'running');
    // Placed on OpenCode by hand: it stays.
    mgr.recheck();
    expect(store.session(session.id)?.state).toBe('running');
    // Routed there as a fallback, and now a Claude login is free.
    store.setSetting(`session.${session.id}.routed`, true);
    store.upsertAccount(
      acc({ id: 'a', kind: 'claude_login', label: 'Claude Max', configDir: mkdtempSync(join(tmpdir(), 'sw-c-')) }),
    );
    mgr.recheck();
    await until(() => store.session(session.id)?.state === 'ended');
    expect(store.session(session.id)?.state).toBe('ended');
    const child = store.sessions({}).find((x) => x.parentId === session.id)!;
    expect(child).toMatchObject({ accountId: 'a', lineage: 'handoff' });
    expect(calls).toEqual(['opencode', 'claude']);
    expect(store.notifications().some((n) => /back on Claude Max/.test(n.text))).toBe(true);
    // Checked at most every 5 minutes, and never for a session that is already on a plan login.
    mgr.recheck();
    expect(store.sessions({}).filter((x) => x.parentId === child.id)).toHaveLength(0);
  });
});
