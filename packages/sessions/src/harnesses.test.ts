import { EventEmitter } from 'node:events';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { model, Router, registerOllamaModel } from '@shipwright/router';
import { memoryBackend, Secrets } from '@shipwright/secrets';
import { type Account, loginEnv, type StreamEvent } from '@shipwright/shared';
import { Store } from '@shipwright/store';
import { describe, expect, it } from 'vitest';
import { buildLaunch } from './commands';
import { geminiParser, kimiParser, ollamaParser, opencodeParser } from './harnesses';
import { SessionManager, type SpawnFn } from './manager';

/**
 * Fixtures follow each CLI's stream format as written in its installed source (gemini 0.29.5 output/types.d.ts,
 * opencode 1.19.5 `run --format json`, kimi 2.4.1 PromptJsonWriter, ollama 0.22 `--verbose`). No CLI is run.
 */
const fx = (name: string) =>
  readFileSync(join(__dirname, '__fixtures__', name), 'utf8')
    .trim()
    .split('\n');
const all = (p: { stdout(l: string): StreamEvent[]; end?(): StreamEvent[] }, lines: string[]) => [
  ...lines.flatMap((l) => p.stdout(l)),
  ...(p.end?.() ?? []),
];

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

describe('harness parsers', () => {
  it('Gemini: session id, tools, joined deltas, cached tokens, result', () => {
    const ev = all(geminiParser(), fx('gemini-stream.jsonl'));
    expect(ev[0]).toEqual({
      kind: 'init',
      cliSessionId: '6f1c2a9e-3b7d-4e21-9a55-0c8d2b1e7f40',
      model: 'gemini-2.5-flash',
    });
    expect(ev.find((e) => e.kind === 'tool')).toEqual({
      kind: 'tool',
      name: 'read_file',
      detail: '/work/app/pubspec.yaml',
    });
    expect(ev.filter((e) => e.kind === 'text')).toEqual([{ kind: 'text', text: 'The package is pantrypal.' }]);
    expect(ev.find((e) => e.kind === 'usage')).toEqual({
      kind: 'usage',
      input: 2272,
      output: 25,
      cacheRead: 6120,
      cacheWrite: 0,
    });
    expect(ev.at(-1)).toEqual({ kind: 'result', ok: true, text: 'The package is pantrypal.' });
  });

  it('Gemini: a quota error is a 429; warnings are not errors', () => {
    const ev = all(geminiParser(), fx('gemini-quota.jsonl'));
    const errs = ev.filter((e) => e.kind === 'error');
    expect(errs.length).toBeGreaterThan(0);
    expect(errs.every((e) => e.kind === 'error' && e.status === 429)).toBe(true);
    expect(errs.some((e) => e.kind === 'error' && /Loop detected/.test(e.message))).toBe(false);
    expect(ev.at(-1)).toMatchObject({ kind: 'result', ok: false });
  });

  it('OpenCode: session id once, tool + result, per-step usage, cost on the last step only', () => {
    const ev = all(opencodeParser(), fx('opencode-run.jsonl'));
    expect(ev.filter((e) => e.kind === 'init')).toEqual([
      { kind: 'init', cliSessionId: 'ses_4f2a9c81effeWq3LkT0bRz7mYp' },
    ]);
    expect(ev.find((e) => e.kind === 'tool')).toEqual({ kind: 'tool', name: 'bash', detail: 'flutter --version' });
    expect(ev.find((e) => e.kind === 'tool_result')).toMatchObject({ isError: false });
    expect(ev.filter((e) => e.kind === 'usage')).toEqual([
      { kind: 'usage', input: 5210, output: 52, cacheRead: 0, cacheWrite: 0 },
      { kind: 'usage', input: 310, output: 9, cacheRead: 5200, cacheWrite: 0 },
    ]);
    const results = ev.filter((e) => e.kind === 'result');
    expect(results).toHaveLength(1);
    expect(results[0]).toMatchObject({ ok: true, text: 'Flutter 3.38.1 is installed.' });
    expect(results[0]!.kind === 'result' && results[0]!.costUsd).toBeCloseTo(0.002, 6);
  });

  it('OpenCode: a provider rate limit is a 429', () => {
    const ev = all(opencodeParser(), fx('opencode-error.jsonl'));
    expect(ev.find((e) => e.kind === 'error')).toMatchObject({ status: 429 });
  });

  it('Kimi: text, tool calls with parsed arguments, retries shown but not counted as a limit', () => {
    const ev = all(kimiParser(), fx('kimi-stream.jsonl'));
    expect(ev.find((e) => e.kind === 'tool')).toEqual({ kind: 'tool', name: 'Shell', detail: 'ls lib' });
    expect(ev.find((e) => e.kind === 'tool_result')).toMatchObject({ detail: 'main.dart\nscreens', isError: false });
    expect(ev.some((e) => e.kind === 'error')).toBe(false);
    expect(ev.filter((e) => e.kind === 'turn')).toHaveLength(2);
    expect(ev.at(-1)).toEqual({ kind: 'result', ok: true, text: 'lib has main.dart and a screens folder.' });
    const last = kimiParser().stdout(
      JSON.stringify({
        role: 'meta',
        type: 'turn.step.retrying',
        failed_attempt: 3,
        max_attempts: 3,
        status_code: 401,
      }),
    );
    expect(last[0]).toMatchObject({ kind: 'error', status: 401 });
  });

  it('Ollama: stdout is the answer, the --verbose report gives the tokens', () => {
    const p = ollamaParser();
    const out = fx('ollama-stdout.txt').flatMap((l) => p.stdout(l));
    expect(out).toEqual([]);
    const err = fx('ollama-stderr.txt').flatMap((l) => p.stderr!(l) ?? []);
    expect(err).toEqual([
      { kind: 'text', text: 'Pong.\nAnything else?' },
      { kind: 'usage', input: 26, output: 7, cacheRead: 0, cacheWrite: 0 },
      { kind: 'turn' },
      { kind: 'result', ok: true, text: 'Pong.\nAnything else?' },
    ]);
    expect(p.end!()).toEqual([]);
    expect(ollamaParser().stderr!("Error: model 'qwen3:8b' not found, try pulling it first")).toEqual([
      { kind: 'error', message: "model 'qwen3:8b' not found, try pulling it first" },
    ]);
    expect(ollamaParser().stderr!('something else')).toBeNull();
  });
});

describe('harness launches', () => {
  const base = { effort: 'medium' as const, cwd: '/w', sessionId: 's1', name: 'app/dev', appendSystemPrompt: 'rules' };

  it('Gemini: own login folder via GEMINI_CLI_HOME, prompt on stdin, resume by uuid, no fork', () => {
    const account = acc({ id: 'g', kind: 'gemini_login', label: 'G', configDir: '/sw/accounts/g/.gemini' });
    const l = buildLaunch({ ...base, mode: 'new', account, modelId: 'gemini-flash' });
    expect(l.bin).toBe('gemini');
    expect(l.env).toEqual({ GEMINI_CLI_HOME: '/sw/accounts/g' });
    expect(l.args).toEqual(['--output-format', 'stream-json', '--model', 'flash', '--approval-mode', 'auto_edit']);
    expect(l.promptAsArg ?? null).toBeNull();
    expect(l.promptPrefix).toContain('rules');
    const r = buildLaunch({ ...base, mode: 'resume', account, modelId: 'gemini-pro', cliSessionId: 'u-1' });
    expect(r.args.slice(-2)).toEqual(['--resume', 'u-1']);
    expect(() => buildLaunch({ ...base, mode: 'fork', account, modelId: 'gemini-pro', cliSessionId: 'u-1' })).toThrow(
      /fork/,
    );
  });

  it("Gemini: the machine's own ~/.gemini needs no env", () => {
    expect(loginEnv('gemini', '/home/u/.gemini', '/home/u')).toEqual({});
    expect(loginEnv('opencode', '/home/u/.local/share/opencode', '/home/u')).toEqual({});
    expect(loginEnv('opencode', '/sw/accounts/o/data/opencode', '/home/u')).toEqual({
      XDG_DATA_HOME: '/sw/accounts/o/data',
    });
    expect(loginEnv('kimi', '/sw/accounts/k', '/home/u')).toEqual({ KIMI_CODE_HOME: '/sw/accounts/k' });
  });

  it('OpenCode: prompt as the last argument, default model has no --model, session + fork', () => {
    const account = acc({ id: 'o', kind: 'opencode_login', label: 'O', configDir: '/sw/accounts/o/data/opencode' });
    const l = buildLaunch({ ...base, mode: 'new', account, modelId: 'opencode-default' });
    expect(l.args).toEqual(['run', '--format', 'json']);
    expect(l.promptAsArg).toBe('');
    expect(l.env).toEqual({ XDG_DATA_HOME: '/sw/accounts/o/data' });
    const f = buildLaunch({ ...base, mode: 'fork', account, modelId: 'opencode-default', cliSessionId: 'ses_1' });
    expect(f.args).toEqual(['run', '--format', 'json', '--session', 'ses_1', '--fork']);
  });

  it('Kimi: --prompt flag, own KIMI_CODE_HOME, no resume', () => {
    const account = acc({ id: 'k', kind: 'kimi_login', label: 'K', configDir: '/sw/accounts/k' });
    const l = buildLaunch({ ...base, mode: 'new', account, modelId: 'kimi-default', permissionMode: 'plan' });
    expect(l.args).toEqual(['--output-format', 'stream-json', '--plan']);
    expect(l.promptAsArg).toBe('--prompt');
    expect(() => buildLaunch({ ...base, mode: 'resume', account, modelId: 'kimi-default', cliSessionId: 'x' })).toThrow(
      /can't be resumed/,
    );
  });

  it('Ollama: local model ids, verbose run', () => {
    expect(model('ollama:qwen3:8b')).toMatchObject({ provider: 'ollama', cliAlias: 'qwen3:8b', tier: 1 });
    const account = acc({ id: 'ollama', kind: 'ollama_local', label: 'Ollama' });
    const l = buildLaunch({ ...base, mode: 'new', account, modelId: 'ollama:qwen3:8b' });
    expect(l.bin).toBe('ollama');
    expect(l.args).toEqual(['run', 'qwen3:8b', '--verbose', '--nowordwrap', '--hidethinking']);
  });
});

/** Replays a fixture on stdout/stderr like the CLI process would. */
function fakeSpawn(out: string[], err: string[] = [], exitCode = 0) {
  const calls: { bin: string; args: string[]; env: NodeJS.ProcessEnv; stdin: string }[] = [];
  const spawn: SpawnFn = (bin, args, opts) => {
    const call = { bin, args, env: opts.env, stdin: '' };
    calls.push(call);
    // biome-ignore lint/suspicious/noExplicitAny: a fake ChildProcess
    const child = new EventEmitter() as any;
    child.stdout = new PassThrough();
    child.stderr = new PassThrough();
    child.stdin = new PassThrough();
    child.stdin.on('data', (b: Buffer) => {
      call.stdin += b.toString();
    });
    child.pid = 4243;
    child.kill = () => true;
    setImmediate(() => {
      for (const l of out) child.stdout.write(`${l}\n`);
      for (const l of err) child.stderr.write(`${l}\n`);
      child.stdout.end();
      child.stderr.end();
      setTimeout(() => child.emit('exit', exitCode, null), 20);
    });
    return child;
  };
  return { spawn, calls };
}

const until = async (cond: () => boolean) => {
  for (let i = 0; i < 200 && !cond(); i++) await new Promise((r) => setTimeout(r, 5));
};

function setup(spawn: SpawnFn) {
  const store = new Store(':memory:');
  const router = new Router(store, '/nope');
  router.ensureDefaults();
  const mgr = new SessionManager({ store, router, secrets: new Secrets(memoryBackend()), spawn, pauseGraceMs: 5 });
  return { store, mgr };
}

describe('SessionManager with harness adapters', () => {
  it('runs a Gemini session end to end: tokens, session id, summary', async () => {
    const { spawn, calls } = fakeSpawn(fx('gemini-stream.jsonl'));
    const { store, mgr } = setup(spawn);
    store.upsertAccount(acc({ id: 'gem', kind: 'gemini_login', label: 'Gemini', configDir: '/sw/a/gem/.gemini' }));
    const { session } = mgr.start({
      appId: null,
      role: 'triage',
      task: 'package name',
      cwd: mkdtempSync(join(tmpdir(), 'sw-')),
      prompt: 'Reply with the package name',
      accountId: 'gem',
      modelId: 'gemini-flash',
    });
    await until(() => store.session(session.id)?.state === 'ended');
    const s = store.session(session.id)!;
    expect(s).toMatchObject({
      cli: 'gemini',
      state: 'ended',
      cliSessionId: '6f1c2a9e-3b7d-4e21-9a55-0c8d2b1e7f40',
      summary: 'The package is pantrypal.',
      cacheReadTokens: 6120,
      outputTokens: 25,
    });
    expect(calls[0]!.bin).toBe('gemini');
    expect(calls[0]!.env.GEMINI_CLI_HOME).toBe('/sw/a/gem');
    expect(calls[0]!.stdin).toContain('Reply with the package name');
  });

  it('runs an OpenCode session with the prompt as an argument', async () => {
    const { spawn, calls } = fakeSpawn(fx('opencode-run.jsonl'));
    const { store, mgr } = setup(spawn);
    store.upsertAccount(acc({ id: 'oc', kind: 'opencode_login', label: 'OpenCode' }));
    const { session } = mgr.start({
      appId: null,
      role: 'triage',
      task: 'flutter version',
      cwd: mkdtempSync(join(tmpdir(), 'sw-')),
      prompt: 'Which Flutter?',
      accountId: 'oc',
      modelId: 'opencode-default',
    });
    await until(() => store.session(session.id)?.state === 'ended');
    const s = store.session(session.id)!;
    expect(s).toMatchObject({ cli: 'opencode', cliSessionId: 'ses_4f2a9c81effeWq3LkT0bRz7mYp', turns: 2 });
    expect(s.costUsd).toBeCloseTo(0.002, 6);
    expect(calls[0]!.args.at(-1)).toContain('Which Flutter?');
    expect(calls[0]!.stdin).toBe('');
  });

  it('runs an Ollama chat and reads tokens from stderr', async () => {
    registerOllamaModel('qwen3:0.6b');
    const { spawn, calls } = fakeSpawn(fx('ollama-stdout.txt'), fx('ollama-stderr.txt'));
    const { store, mgr } = setup(spawn);
    store.upsertAccount(acc({ id: 'ollama', kind: 'ollama_local', label: 'Ollama' }));
    const { session } = mgr.start({
      appId: null,
      role: 'triage',
      task: 'pong',
      cwd: mkdtempSync(join(tmpdir(), 'sw-')),
      prompt: 'Reply pong',
      accountId: 'ollama',
      modelId: 'ollama:qwen3:0.6b',
    });
    await until(() => store.session(session.id)?.state === 'ended');
    expect(store.session(session.id)).toMatchObject({
      cli: 'ollama',
      outputTokens: 7,
      summary: 'Pong.\nAnything else?',
    });
    expect(calls[0]!.args.slice(0, 2)).toEqual(['run', 'qwen3:0.6b']);
  });

  it('a Gemini quota error cools the login', async () => {
    const { spawn } = fakeSpawn(fx('gemini-quota.jsonl'), [], 1);
    const { store, mgr } = setup(spawn);
    store.upsertAccount(acc({ id: 'gem', kind: 'gemini_login', label: 'Gemini' }));
    mgr.start({
      appId: null,
      role: 'triage',
      task: 'q',
      cwd: mkdtempSync(join(tmpdir(), 'sw-')),
      prompt: 'p',
      accountId: 'gem',
      modelId: 'gemini-pro',
    });
    await until(() => store.account('gem')?.health === 'cooling');
    expect(store.account('gem')?.health).toBe('cooling');
  });
});
