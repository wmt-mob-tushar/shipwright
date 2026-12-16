import { EventEmitter } from 'node:events';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { Router } from '@shipwright/router';
import { memoryBackend, Secrets } from '@shipwright/secrets';
import type { Account } from '@shipwright/shared';
import { Store } from '@shipwright/store';
import { describe, expect, it } from 'vitest';
import { SessionManager, type SpawnFn } from './manager';

/**
 * Chat with a session (`send`): stub CLIs replay a real Claude stream; a "held" run stays live until the test lets
 * it finish, so messages can arrive mid-step.
 */
const STREAM = readFileSync(join(__dirname, '__fixtures__', 'claude-stream.jsonl'), 'utf8')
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
  slotsMax: 4,
  monthCapUsd: null,
  ...a,
});

type Call = { args: string[]; env: NodeJS.ProcessEnv; stdin: string; release: () => void };

/** Each spawn records its args and stdin. `hold(n)` keeps run n live until its `release()` (or a kill). */
function stubCli(hold: (n: number) => boolean = () => false) {
  const calls: Call[] = [];
  const spawn: SpawnFn = (_bin, args, opts) => {
    const n = calls.length;
    const child = new EventEmitter() as any;
    child.stdout = new PassThrough();
    child.stderr = new PassThrough();
    child.stdin = new PassThrough();
    child.pid = 5000 + n;
    let done = false;
    const finish = (code: number | null, sig: string | null) => {
      if (done) return;
      done = true;
      for (const l of STREAM) child.stdout.write(`${l}\n`);
      child.stdout.end();
      setImmediate(() => child.emit('exit', code, sig));
    };
    const call: Call = { args, env: opts.env, stdin: '', release: () => finish(0, null) };
    child.stdin.on('data', (b: Buffer) => {
      call.stdin += b.toString();
    });
    child.kill = (sig: string) => {
      setImmediate(() => finish(null, sig));
      return true;
    };
    calls.push(call);
    if (!hold(n)) setImmediate(() => finish(0, null));
    return child;
  };
  return { spawn, calls };
}

const until = async (cond: () => boolean) => {
  for (let i = 0; i < 200 && !cond(); i++) await new Promise((r) => setTimeout(r, 5));
};

function setup(spawn: SpawnFn, store = new Store(':memory:')) {
  const router = new Router(store, '/nope');
  router.ensureDefaults();
  const mgr = new SessionManager({ store, router, secrets: new Secrets(memoryBackend()), spawn, pauseGraceMs: 5 });
  return { store, router, mgr };
}

const userLines = (store: Store, id: string) =>
  store
    .lines(id, 0, 5000)
    .filter((l) => l.kind === 'user')
    .map((l) => l.text);

describe('SessionManager.send (chat)', () => {
  it('resumes an ended session in the same session with your message as the prompt', async () => {
    const { spawn, calls } = stubCli();
    const { store, mgr } = setup(spawn);
    store.upsertAccount(acc({ id: 'max', kind: 'claude_login', label: 'Max' }));
    const cwd = mkdtempSync(join(tmpdir(), 'sw-'));
    const { session } = mgr.start({ appId: null, role: 'triage', task: 't', cwd, prompt: 'p' });
    await until(() => store.session(session.id)?.state === 'ended');
    const model = store.session(session.id)!.model;

    expect(mgr.inputState(session.id)).toMatchObject({ ok: true, mode: 'resume' });
    const r = mgr.send(session.id, '  Also add a dark mode toggle.  ');
    expect(r.status).toBe('sent');
    expect(r.inbox).toEqual([]);
    expect(calls).toHaveLength(2);
    expect(calls[1]!.args).toContain('--resume');
    await until(() => store.session(session.id)?.state === 'ended');
    expect(calls[1]!.stdin).toBe('Also add a dark mode toggle.');
    expect(store.sessions()).toHaveLength(1);
    expect(store.session(session.id)).toMatchObject({ model, accountId: 'max' });
    expect(userLines(store, session.id)).toEqual(['Also add a dark mode toggle.']);
    expect(() => mgr.send(session.id, '   ')).toThrow(/Write a message/);
  });

  it('queues messages sent while it runs and delivers them together when the step ends', async () => {
    const { spawn, calls } = stubCli((n) => n === 0);
    const { store, mgr } = setup(spawn);
    store.upsertAccount(acc({ id: 'max', kind: 'claude_login', label: 'Max' }));
    const cwd = mkdtempSync(join(tmpdir(), 'sw-'));
    const { session } = mgr.start({ appId: null, role: 'triage', task: 't', cwd, prompt: 'p' });
    expect(mgr.inputState(session.id)).toMatchObject({ ok: true, mode: 'live' });

    expect(mgr.send(session.id, 'Use the camera package.').status).toBe('queued');
    const r = mgr.send(session.id, 'And keep the tests green.');
    expect(r.status).toBe('queued');
    expect(r.inbox.map((m) => m.text)).toEqual(['Use the camera package.', 'And keep the tests green.']);
    expect(calls).toHaveLength(1);
    expect(userLines(store, session.id)).toEqual([]);

    calls[0]!.release();
    await until(() => calls.length === 2 && store.session(session.id)?.state === 'ended');
    expect(calls[1]!.args).toContain('--resume');
    expect(calls[1]!.stdin).toContain('1. Use the camera package.');
    expect(calls[1]!.stdin).toContain('2. And keep the tests green.');
    expect(mgr.inbox(session.id)).toEqual([]);
    expect(userLines(store, session.id)).toEqual(['Use the camera package.', 'And keep the tests green.']);
    expect(store.sessions()).toHaveLength(1);
  });

  it('interrupt: pauses after the current step, then resumes with the message', async () => {
    const { spawn, calls } = stubCli((n) => n === 0);
    const { store, mgr } = setup(spawn);
    store.upsertAccount(acc({ id: 'max', kind: 'claude_login', label: 'Max' }));
    const cwd = mkdtempSync(join(tmpdir(), 'sw-'));
    const { session } = mgr.start({ appId: null, role: 'triage', task: 't', cwd, prompt: 'p' });
    // Let the first lines (init: the CLI session id) arrive before interrupting.
    await new Promise((r) => setTimeout(r, 10));

    const r = mgr.send(session.id, 'Stop, use Riverpod instead.', { interrupt: true });
    expect(r.status).toBe('interrupting');
    expect(store.session(session.id)?.state).toBe('pausing');
    await until(() => calls.length === 2 && store.session(session.id)?.state === 'ended');
    expect(calls[1]!.stdin).toContain('Stop, use Riverpod instead.');
    expect(userLines(store, session.id)).toEqual(['Stop, use Riverpod instead.']);
    expect(
      store
        .lines(session.id, 0, 5000)
        .map((l) => l.text)
        .join('\n'),
    ).toMatch(/Pausing after the current step to give it your message/);
  });

  it('keeps queued messages across a restart and delivers them from the supervisor', async () => {
    const { spawn, calls } = stubCli();
    const { store, mgr } = setup(spawn);
    store.upsertAccount(acc({ id: 'max', kind: 'claude_login', label: 'Max' }));
    const cwd = mkdtempSync(join(tmpdir(), 'sw-'));
    const { session } = mgr.start({ appId: null, role: 'triage', task: 't', cwd, prompt: 'p' });
    await until(() => store.session(session.id)?.state === 'ended');

    // "Queue": kept until an account can take it.
    const r = mgr.send(session.id, 'Rename the screen to Scan.', { queue: true });
    expect(r.status).toBe('queued');
    expect(store.session(session.id)?.state).toBe('waiting');
    expect(calls).toHaveLength(1);

    // A new manager over the same store (the app restarted): the inbox is still there.
    const again = new SessionManager({
      store,
      router: new Router(store, '/nope'),
      secrets: new Secrets(memoryBackend()),
      spawn,
      pauseGraceMs: 5,
    });
    expect(again.inbox(session.id).map((m) => m.text)).toEqual(['Rename the screen to Scan.']);
    again.recheck();
    expect(calls).toHaveLength(2);
    await until(() => store.session(session.id)?.state === 'ended');
    expect(calls[1]!.stdin).toBe('Rename the screen to Scan.');
    expect(again.inbox(session.id)).toEqual([]);
    expect(userLines(store, session.id)).toEqual(['Rename the screen to Scan.']);
    expect(store.getSetting(`session.${session.id}.wait`, null)).toBeNull();
  });

  it('cancelling the only queued message puts the session back as it was', async () => {
    const { spawn } = stubCli();
    const { store, mgr } = setup(spawn);
    store.upsertAccount(acc({ id: 'max', kind: 'claude_login', label: 'Max' }));
    const cwd = mkdtempSync(join(tmpdir(), 'sw-'));
    const { session } = mgr.start({ appId: null, role: 'triage', task: 't', cwd, prompt: 'p' });
    await until(() => store.session(session.id)?.state === 'ended');
    const { inbox } = mgr.send(session.id, 'Never mind this.', { queue: true });
    expect(mgr.cancelQueued(session.id, inbox[0]!.id)).toEqual([]);
    expect(store.session(session.id)?.state).toBe('ended');
    expect(userLines(store, session.id)).toEqual([]);
  });

  it('hands off with the message when its account is limited, and later handoffs still carry it', async () => {
    const { spawn, calls } = stubCli();
    const { store, router, mgr } = setup(spawn);
    store.upsertAccount(acc({ id: 'max', kind: 'claude_login', label: 'Max', configDir: '/m' }));
    store.upsertAccount(acc({ id: 'team', kind: 'claude_login', label: 'Team', configDir: '/t' }));
    router.ensureChains();
    const cwd = mkdtempSync(join(tmpdir(), 'sw-'));
    const { session } = mgr.start({
      appId: null,
      role: 'triage',
      task: 't',
      cwd,
      prompt: 'Build the scanner.',
      accountId: 'max',
      modelId: 'haiku',
    });
    await until(() => store.session(session.id)?.state === 'ended');
    store.setAccountHealth('max', 'cooling', new Date(Date.now() + 3_600_000).toISOString(), 1);

    expect(mgr.inputState(session.id)).toMatchObject({ ok: true, mode: 'handoff' });
    const r = mgr.send(session.id, 'Add a flash toggle too.');
    expect(r.status).toBe('handed_off');
    const child = store.session(r.to!)!;
    expect(child).toMatchObject({ parentId: session.id, lineage: 'handoff', accountId: 'team' });
    expect(calls[1]!.env.CLAUDE_CONFIG_DIR).toBe('/t');
    expect(calls[1]!.stdin).toContain('## Messages from the owner, which come first\n- Add a flash toggle too.');
    expect(calls[1]!.stdin).toContain('Build the scanner.');
    expect(userLines(store, session.id)).toEqual(['Add a flash toggle too.']);
    expect(store.session(session.id)?.state).toBe('ended');
    await until(() => store.session(child.id)?.state === 'ended');

    // The child hits a limit later: the next handoff's brief still has your message.
    store.setAccountHealth('max', 'healthy', null, 0);
    store.setAccountHealth('team', 'cooling', new Date(Date.now() + 3_600_000).toISOString(), 1);
    const r2 = mgr.send(child.id, 'Ship it when green.');
    expect(r2.status).toBe('handed_off');
    const third = calls[2]!.stdin;
    expect(third).toContain("## The owner's latest messages about this task\n- Add a flash toggle too.");
    expect(third).toContain('- Ship it when green.');
  });

  it('says why when no account can take a message', async () => {
    const { spawn } = stubCli();
    const { store, mgr } = setup(spawn);
    store.upsertAccount(acc({ id: 'max', kind: 'claude_login', label: 'Max' }));
    const cwd = mkdtempSync(join(tmpdir(), 'sw-'));
    const { session } = mgr.start({ appId: null, role: 'triage', task: 't', cwd, prompt: 'p' });
    await until(() => store.session(session.id)?.state === 'ended');
    store.setAccountHealth('max', 'expired', null, 3);
    const st = mgr.inputState(session.id);
    expect(st.ok).toBe(false);
    expect(st.reason).toMatch(/Max needs signing in again, and no other account can take it now/);
    // Sending anyway queues it (nothing runs).
    expect(mgr.send(session.id, 'Later then.').status).toBe('queued');
    expect(store.session(session.id)?.state).toBe('waiting');
  });
});
