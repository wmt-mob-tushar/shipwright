import { execFileSync } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { MODELS, Router } from '@shipwright/router';
import { memoryBackend, Secrets } from '@shipwright/secrets';
import type { Account } from '@shipwright/shared';
import { Store } from '@shipwright/store';
import { describe, expect, it } from 'vitest';
import { buildLaunch } from './commands';
import { NETWORK_ERROR, SessionManager, type SpawnFn } from './manager';
import { parseClaudeLine, parseCodexLine } from './parsers';
import { gitExcludePath, prepareContext } from './workspace';

const fx = (name: string) => readFileSync(join(__dirname, '__fixtures__', name), 'utf8');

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

describe('parsers', () => {
  it('reads MCP server status at start and links tool results to their tool', () => {
    const init = parseClaudeLine(
      JSON.stringify({
        type: 'system',
        subtype: 'init',
        session_id: 's1',
        mcp_servers: [
          { name: 'context7', status: 'connected' },
          { name: 'pencil', status: 'failed' },
        ],
      }),
    );
    expect(init[0]).toMatchObject({
      kind: 'init',
      mcp: [
        { name: 'context7', status: 'connected' },
        { name: 'pencil', status: 'failed' },
      ],
    });
    const use = parseClaudeLine(
      JSON.stringify({
        type: 'assistant',
        message: { content: [{ type: 'tool_use', id: 'tu1', name: 'mcp__context7__query-docs', input: {} }] },
      }),
    );
    expect(use[0]).toMatchObject({ kind: 'tool', id: 'tu1', name: 'mcp__context7__query-docs' });
    const res = parseClaudeLine(
      JSON.stringify({
        type: 'user',
        message: {
          content: [
            { type: 'tool_result', tool_use_id: 'tu1', is_error: true, content: 'Unauthorized: invalid API key' },
          ],
        },
      }),
    );
    expect(res[0]).toMatchObject({ kind: 'tool_result', toolUseId: 'tu1', isError: true });
  });

  it('parses a real Claude stream: init, tools, usage, rate limits, result cost', () => {
    const events = fx('claude-stream.jsonl').split('\n').flatMap(parseClaudeLine);
    expect(events[0]).toMatchObject({ kind: 'init', model: 'claude-haiku-5-5' });
    expect(events.find((e) => e.kind === 'tool')).toMatchObject({ name: 'Read', detail: '/work/app/lib/main.dart' });
    expect(events.find((e) => e.kind === 'rate_limit')).toMatchObject({
      windows: [
        { window: '5h', usedPct: 72 },
        { window: '7d', usedPct: 79 },
      ],
    });
    expect(events.at(-1)).toMatchObject({ kind: 'result', ok: true, text: 'pong', costUsd: 0.0051994, turns: 1 });
  });

  it('parses a real Codex usage-limit failure into a 429 and a reset time', () => {
    const events = fx('codex-limit.jsonl')
      .split('\n')
      .flatMap((l) => parseCodexLine(l, new Date(2026, 11, 9, 14, 0)));
    expect(events[0]).toMatchObject({ kind: 'init', cliSessionId: '01a25a14-5bc0-7451-9900-077afa19c2fb' });
    expect(events.find((e) => e.kind === 'error')).toMatchObject({ status: 429 });
    const rl = events.find((e) => e.kind === 'rate_limit');
    expect(rl && rl.kind === 'rate_limit' && new Date(rl.windows[0]!.resetsAt!).getHours()).toBe(17);
    expect(events.some((e) => e.kind === 'error' && /skills context/.test(e.message))).toBe(false);
  });

  it('parses Codex items and turn usage', () => {
    const events = fx('codex-ok.jsonl')
      .split('\n')
      .flatMap((l) => parseCodexLine(l));
    expect(events.find((e) => e.kind === 'tool_result')).toMatchObject({ isError: false });
    expect(events.find((e) => e.kind === 'usage')).toEqual({
      kind: 'usage',
      input: 7970,
      output: 11,
      cacheRead: 24000,
      cacheWrite: 0,
    });
  });
});

describe('buildLaunch', () => {
  const login = acc({ id: 'max', kind: 'claude_login', label: 'Max', configDir: '/home/u/.claude-ci' });
  it('builds a Claude command with the account folder and no secrets in the display', () => {
    const l = buildLaunch({
      mode: 'new',
      account: login,
      modelId: 'sonnet',
      effort: 'medium',
      cwd: '/w',
      sessionId: 'uuid-1',
      name: 'app/dev',
      fallbackModelId: 'opus',
      appendSystemPrompt: 'rules',
    });
    expect(l.env).toEqual({ CLAUDE_CONFIG_DIR: '/home/u/.claude-ci' });
    expect(l.args).toEqual(
      expect.arrayContaining([
        '--session-id',
        'uuid-1',
        '--model',
        'sonnet',
        '--effort',
        'medium',
        '--fallback-model',
        'opus',
        '--output-format',
        'stream-json',
      ]),
    );
    expect(l.display).toContain('CLAUDE_CONFIG_DIR=/home/u/.claude-ci claude -p');
  });
  it('uses resume and fork for Claude and Codex', () => {
    expect(
      buildLaunch({
        mode: 'fork',
        account: login,
        modelId: 'opus',
        effort: 'high',
        cwd: '/w',
        sessionId: 's',
        cliSessionId: 'c1',
        name: 'n',
      }).args,
    ).toEqual(expect.arrayContaining(['--resume', 'c1', '--fork-session']));
    const key = acc({ id: 'k', kind: 'openai_key', label: 'k', keyName: 'OPENAI_KEY_1' });
    const r = buildLaunch({
      mode: 'resume',
      account: key,
      modelId: 'gpt-6.2-sol',
      effort: 'medium',
      cwd: '/w',
      sessionId: 's',
      cliSessionId: 't1',
      name: 'n',
    });
    expect(r.args.slice(0, 2)).toEqual(['exec', 'resume']);
    expect(r.secretEnv).toEqual({ OPENAI_API_KEY: 'OPENAI_KEY_1' });
    expect(r.display).toContain('OPENAI_API_KEY=$(keychain OPENAI_KEY_1)');
  });

  it('never shows a secret value: MCP keys go by keychain name, and secret-looking plain env is hidden', () => {
    const account = acc({ id: 'b', kind: 'codex_login', label: 'B', configDir: '/h/cx' });
    const l = buildLaunch({
      mode: 'new',
      account,
      modelId: 'gpt-6.2-sol',
      effort: 'medium',
      cwd: '/w',
      sessionId: 's',
      name: 'n',
      secretEnv: { CONTEXT7_API_KEY: 'CONTEXT7_API_KEY' },
      extraEnv: { SOME_TOKEN: 'ctx7sk-real-value', SHIPWRIGHT_APP: 'app1' },
    });
    expect(l.secretEnv).toEqual({ CONTEXT7_API_KEY: 'CONTEXT7_API_KEY' });
    expect(l.display).toContain('CONTEXT7_API_KEY=$(keychain CONTEXT7_API_KEY)');
    expect(l.display).toContain('SOME_TOKEN=$(hidden)');
    expect(l.display).toContain('SHIPWRIGHT_APP=app1');
    expect(l.display).not.toContain('ctx7sk');
  });
});

describe('buildLaunch Codex approvals', () => {
  it('runs every Codex launch (new, resume, fork) with no approval prompts and a workspace-write sandbox', () => {
    const account = acc({ id: 'b', kind: 'codex_login', label: 'B' });
    const modelId = MODELS.find((m) => m.provider === 'codex')!.id;
    for (const mode of ['new', 'resume', 'fork'] as const) {
      const l = buildLaunch({
        mode,
        account,
        modelId,
        effort: 'high',
        cwd: '/w',
        sessionId: 's',
        cliSessionId: 't1',
        name: 'n',
        // An override that would bring approvals back must lose to Shipwright's own (last -c wins).
        codexConfig: ['approval_policy="on-request"', 'mcp_servers.x.command="x"'],
      });
      const pairs = l.args.flatMap((a, i) => (a === '-c' ? [l.args[i + 1] ?? ''] : []));
      expect(pairs.filter((p) => p.startsWith('approval_policy=')).at(-1)).toBe('approval_policy="never"');
      expect(pairs.at(-1)).toBe('sandbox_mode="workspace-write"');
      expect(l.display).toContain(`approval_policy="never"`);
    }
  });
});

describe('buildLaunch token flags', () => {
  it('adds --strict-mcp-config, --setting-sources, --exclude-dynamic-system-prompt-sections and --settings for Claude only', () => {
    const base = {
      mode: 'new' as const,
      modelId: 'sonnet',
      effort: 'medium' as const,
      cwd: '/tmp/x',
      sessionId: 's1',
      name: 'app/dev',
      mcpConfigPath: '/h/mcp/codegraph.json',
      settingsPath: '/h/claude/rtk-hook.json',
      strictMcpConfig: true,
      settingSources: 'project,local',
      excludeDynamicSections: true,
    };
    const c = buildLaunch({ ...base, account: acc({ id: 'a', kind: 'claude_login', label: 'A' }) });
    const at = (f: string) => c.args.indexOf(f);
    expect(c.args[at('--mcp-config') + 1]).toBe('/h/mcp/codegraph.json');
    expect(at('--strict-mcp-config')).toBeGreaterThan(0);
    expect(c.args[at('--settings') + 1]).toBe('/h/claude/rtk-hook.json');
    expect(c.args[at('--setting-sources') + 1]).toBe('project,local');
    expect(at('--exclude-dynamic-system-prompt-sections')).toBeGreaterThan(0);
    const x = buildLaunch({
      ...base,
      modelId: MODELS.find((m) => m.provider === 'codex')!.id,
      account: acc({ id: 'b', kind: 'codex_login', label: 'B' }),
    });
    for (const f of [
      '--strict-mcp-config',
      '--settings',
      '--setting-sources',
      '--exclude-dynamic-system-prompt-sections',
    ])
      expect(x.args).not.toContain(f);
    const plain = buildLaunch({
      ...base,
      settingsPath: null,
      strictMcpConfig: false,
      settingSources: null,
      excludeDynamicSections: false,
      account: acc({ id: 'a', kind: 'claude_login', label: 'A' }),
    });
    for (const f of [
      '--strict-mcp-config',
      '--settings',
      '--setting-sources',
      '--exclude-dynamic-system-prompt-sections',
    ])
      expect(plain.args).not.toContain(f);
  });
});

describe('model restriction notice', () => {
  it('reads the requested and the effective model from Claude', () => {
    const line = JSON.stringify({
      type: 'system',
      subtype: 'informational',
      content: 'Model "fable" is restricted by your organization\'s settings. Using claude-opus-5-5 instead.',
      model_restriction: { requested_model: 'fable', effective_model: 'claude-opus-5-5', at: 'start' },
    });
    expect(parseClaudeLine(line)).toEqual([
      { kind: 'model_restricted', requested: 'fable', effective: 'claude-opus-5-5' },
    ]);
  });
});

describe('agent folders stay out of git', () => {
  it('excludes .agents/ and .codex/ in the app repo and in a module worktree (whose .git is a file)', () => {
    const app = mkdtempSync(join(tmpdir(), 'sw-repo-'));
    const git = (cwd: string, ...a: string[]) => execFileSync('git', a, { cwd, stdio: 'pipe' }).toString();
    git(app, 'init', '-q', '-b', 'main');
    writeFileSync(join(app, 'a.txt'), 'a');
    git(app, 'add', '-A');
    git(app, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'init');
    mkdirSync(join(app, '.shipwright', 'worktrees'), { recursive: true });
    const wt = join(app, '.shipwright', 'worktrees', 'credits');
    git(app, 'worktree', 'add', '-q', '-b', 'module/credits', wt);
    expect(gitExcludePath(wt)).toBe(join(app, '.git', 'info', 'exclude'));
    const store = new Store(':memory:');
    const router = new Router(store, '/nope');
    router.ensureDefaults();
    prepareContext({ cwd: wt, sessionName: 'app/dev#1', role: router.role('mobile-dev'), task: 'x' });
    // What Codex mirrors into a project: it must never reach a commit.
    mkdirSync(join(wt, '.agents', 'skills', 'wmt'), { recursive: true });
    writeFileSync(join(wt, '.agents', 'skills', 'wmt', 'SKILL.md'), '# skill');
    git(wt, 'add', '-A');
    expect(git(wt, 'diff', '--cached', '--name-only')).not.toContain('.agents');
    expect(readFileSync(join(app, '.git', 'info', 'exclude'), 'utf8')).toMatch(/^\.agents\/$/m);
  });
});

describe('prepareContext', () => {
  it('writes QA guides with a line-number index for QA roles', () => {
    const cwd = mkdtempSync(join(tmpdir(), 'sw-'));
    const store = new Store(':memory:');
    const router = new Router(store, '/nope');
    router.ensureDefaults();
    const ctx = prepareContext({
      cwd,
      sessionName: 'app/qa-device#1',
      role: router.role('qa-device'),
      task: 'scanner',
    });
    expect(ctx.guideFiles).toHaveLength(2);
    expect(ctx.systemPrompt).toMatch(/qa-guide\.md\n(- .+\n)*- sw-device-qa: offset \d+, limit \d+/);
    expect(ctx.systemPrompt).toMatch(/L001/);
    const dev = prepareContext({ cwd, sessionName: 'app/dev#1', role: router.role('mobile-dev'), task: 'x' });
    expect(dev.guideFiles).toHaveLength(0);
  });

  it('keeps the system prompt identical across tasks of a role (prompt cache); per-task text goes to the prompt', () => {
    const store = new Store(':memory:');
    const router = new Router(store, '/nope');
    router.ensureDefaults();
    const common = {
      role: router.role('qa-device'),
      crewIndex: 'Skills installed: flutter-testing',
      agentInstructions: 'Be the QA the WMT way.',
      promptRules: ['## Output style: terse', '## Shell output (rtk)'],
    };
    const a = prepareContext({
      ...common,
      cwd: mkdtempSync(join(tmpdir(), 'sw-')),
      sessionName: 'app1/qa#1',
      task: 'P5 Build · Device QA (MobPilot)',
      contextPack: '## Context pack · app one\nnotes A',
    });
    const b = prepareContext({
      ...common,
      cwd: mkdtempSync(join(tmpdir(), 'sw-')),
      sessionName: 'app2/qa#7',
      task: 'P4 Design · QA review (attempt 2)',
      contextPack: '## Context pack · app two\nnotes B',
    });
    expect(a.systemPrompt).toBe(b.systemPrompt);
    expect(a.systemPrompt.length).toBeGreaterThan(2000);
    // Stable parts come in order: rules, terse/RTK, crew, role instructions, guide index.
    const at = (t: string) => a.systemPrompt.indexOf(t);
    expect(at('## Untrusted content')).toBeLessThan(at('## Output style: terse'));
    expect(at('## Output style: terse')).toBeLessThan(at('## Team crew'));
    expect(at('## Team crew')).toBeLessThan(at('## Role instructions'));
    expect(at('## Role instructions')).toBeLessThan(at('## Guide index'));
    expect(a.systemPrompt).not.toContain('Device QA');
    expect(a.taskPreamble).toBe('## Context pack · app one\nnotes A\n\n## Task\nP5 Build · Device QA (MobPilot)\n\n');
    expect(b.taskPreamble).toContain('notes B');
  });
});

/** A fake CLI process that replays a fixture. */
function fakeSpawn(
  lines: string[],
  exitCode = 0,
): { spawn: SpawnFn; calls: { bin: string; args: string[]; env: NodeJS.ProcessEnv }[] } {
  const calls: { bin: string; args: string[]; env: NodeJS.ProcessEnv }[] = [];
  const spawn: SpawnFn = (bin, args, opts) => {
    calls.push({ bin, args, env: opts.env });
    const child = new EventEmitter() as any;
    child.stdout = new PassThrough();
    child.stderr = new PassThrough();
    child.stdin = new PassThrough();
    child.pid = 4242;
    child.kill = (sig: string) => {
      setImmediate(() => {
        child.stdout.end();
        child.emit('exit', null, sig);
      });
      return true;
    };
    setImmediate(() => {
      for (const l of lines) child.stdout.write(`${l}\n`);
      child.stdout.end();
      setImmediate(() => child.emit('exit', exitCode, null));
    });
    return child;
  };
  return { spawn, calls };
}

const until = async (cond: () => boolean) => {
  for (let i = 0; i < 100 && !cond(); i++) await new Promise((r) => setTimeout(r, 5));
};

function setup(spawn: SpawnFn, capAutoExtend = 0) {
  const store = new Store(':memory:');
  const router = new Router(store, '/nope');
  router.ensureDefaults();
  const secrets = new Secrets(memoryBackend());
  const mgr = new SessionManager({ store, router, secrets, spawn, pauseGraceMs: 5, capAutoExtend });
  return { store, router, secrets, mgr };
}

describe('SessionManager', () => {
  it('runs a Claude session end to end and records tokens, cost and limits', async () => {
    const { spawn, calls } = fakeSpawn(fx('claude-stream.jsonl').trim().split('\n'));
    const { store, mgr } = setup(spawn);
    store.upsertAccount(
      acc({ id: 'max', kind: 'claude_login', label: 'Claude Max', configDir: '/home/u/.claude', slotsMax: 4 }),
    );
    const cwd = mkdtempSync(join(tmpdir(), 'sw-'));
    const { session, decision } = mgr.start({
      appId: null,
      role: 'triage',
      task: 'say pong',
      cwd,
      prompt: 'Reply pong',
    });
    expect(decision?.picked?.accountId).toBe('max');
    await until(() => store.session(session.id)?.state === 'ended');
    const s = store.session(session.id)!;
    expect(s).toMatchObject({ state: 'ended', turns: 2, summary: 'pong' });
    expect(s.costUsd).toBeCloseTo(0.0051994, 6);
    // One message repeated on two blocks counts once (4), plus the tool message (40).
    expect(s.outputTokens).toBe(44);
    expect(calls[0]!.env.CLAUDE_CONFIG_DIR).toBe('/home/u/.claude');
    expect(calls[0]!.env.ANTHROPIC_API_KEY).toBeUndefined();
    expect(
      store
        .usage('max')
        .map((u) => u.window)
        .sort(),
    ).toEqual(['5h', '7d']);
    expect(store.lines(session.id).map((l) => l.kind)).toContain('tool');
  });

  it("counts a message's output as it grows across its content blocks, input and cache once", async () => {
    const msg = (output: number, block: string) =>
      JSON.stringify({
        type: 'assistant',
        message: {
          id: 'msg_long',
          model: 'claude-sonnet',
          content: [{ type: block, text: 'x' }],
          usage: {
            input_tokens: 10,
            output_tokens: output,
            cache_read_input_tokens: 1000,
            cache_creation_input_tokens: 200,
          },
        },
      });
    const result = JSON.stringify({
      type: 'result',
      subtype: 'success',
      result: 'done',
      num_turns: 1,
      usage: { output_tokens: 3 },
    });
    const { spawn } = fakeSpawn([msg(2, 'text'), msg(900, 'text'), msg(1500, 'tool_use'), result]);
    const { store, mgr } = setup(spawn);
    store.upsertAccount(acc({ id: 'max', kind: 'claude_login', label: 'Max', slotsMax: 4 }));
    const { session } = mgr.start({
      appId: null,
      role: 'triage',
      task: 't',
      cwd: mkdtempSync(join(tmpdir(), 'sw-')),
      prompt: 'p',
    });
    await until(() => store.session(session.id)?.state === 'ended');
    const s = store.session(session.id)!;
    expect(s.outputTokens).toBe(1500);
    expect(s.cacheReadTokens).toBe(1000);
    expect(s.freshTokens).toBe(10 + 200 + 1500);
    expect(s.turns).toBe(1);
  });

  it('offline, a failed session waits for the network (no retries, no handoff) and resumes when it is back', async () => {
    let n = 0;
    const ok = fx('claude-stream.jsonl').trim().split('\n');
    const spawn: SpawnFn = (bin, args, opts) => {
      n++;
      // The first run dies on the network; the second (after the network is back) finishes.
      return fakeSpawn(n === 1 ? [] : ok, n === 1 ? 1 : 0).spawn(bin, args, opts);
    };
    let online = false;
    const store = new Store(':memory:');
    const router = new Router(store, '/nope');
    router.ensureDefaults();
    const mgr = new SessionManager({
      store,
      router,
      secrets: new Secrets(memoryBackend()),
      spawn,
      pauseGraceMs: 5,
      retryDelaysMs: [5, 5],
      online: () => online,
    });
    store.upsertAccount(acc({ id: 'max', kind: 'claude_login', label: 'Max', slotsMax: 4 }));
    const { session } = mgr.start({
      appId: 'app_x',
      role: 'triage',
      task: 'net',
      cwd: mkdtempSync(join(tmpdir(), 'sw-')),
      prompt: 'p',
    });
    await until(() => store.session(session.id)?.state === 'waiting');
    expect(store.getSetting(`session.${session.id}.wait`, null)).toMatchObject({ reason: 'network' });
    expect(store.getSetting(`session.${session.id}.retries`, null)).toBeNull();
    mgr.recheck(); // still offline: stays put
    expect(store.session(session.id)?.state).toBe('waiting');
    expect(n).toBe(1);
    online = true;
    expect(mgr.networkBack()).toBe(1);
    await until(() => store.session(session.id)?.state === 'ended');
    expect(store.session(session.id)?.state).toBe('ended');
    expect(n).toBe(2);
    expect(store.lines(session.id).some((l) => /network is back; resuming/.test(l.text))).toBe(true);
  });

  it('a waiting session of an app on hold (paused or stopped) does not start again until the app resumes', async () => {
    let n = 0;
    const ok = fx('claude-stream.jsonl').trim().split('\n');
    const spawn: SpawnFn = (bin, args, opts) => {
      n++;
      return fakeSpawn(n === 1 ? ['{"type":"result","is_error":true,"result":"boom"}'] : ok, n === 1 ? 1 : 0).spawn(
        bin,
        args,
        opts,
      );
    };
    let held = true;
    const store = new Store(':memory:');
    const router = new Router(store, '/nope');
    router.ensureDefaults();
    const mgr = new SessionManager({
      store,
      router,
      secrets: new Secrets(memoryBackend()),
      spawn,
      pauseGraceMs: 5,
      retryDelaysMs: [5, 5],
      held: (appId) => appId === 'app_x' && held,
    });
    store.upsertAccount(acc({ id: 'max', kind: 'claude_login', label: 'Max', slotsMax: 4 }));
    const { session } = mgr.start({
      appId: 'app_x',
      role: 'triage',
      task: 't',
      cwd: mkdtempSync(join(tmpdir(), 'sw-')),
      prompt: 'p',
    });
    await until(() => store.session(session.id)?.state === 'waiting');
    await new Promise((r) => setTimeout(r, 20));
    mgr.recheck(); // the retry is due, but the app is held
    expect(store.session(session.id)?.state).toBe('waiting');
    expect(n).toBe(1);
    held = false;
    mgr.recheck();
    await until(() => store.session(session.id)?.state === 'ended');
    expect(n).toBe(2);
  });

  it('knows a network error from a task error', () => {
    expect(NETWORK_ERROR.test('API Error: Connection error. (fetch failed)')).toBe(true);
    expect(NETWORK_ERROR.test('getaddrinfo ENOTFOUND api.anthropic.com')).toBe(true);
    expect(NETWORK_ERROR.test('stream disconnected before completion')).toBe(true);
    expect(NETWORK_ERROR.test('TypeError: x is undefined')).toBe(false);
  });

  it('a session killed from outside (SIGTERM) is interrupted and resumes by itself, not failed', async () => {
    let n = 0;
    const lines = fx('claude-stream.jsonl').trim().split('\n');
    const spawn: SpawnFn = (bin, args, opts) => {
      n++;
      const first = n === 1;
      const { spawn: inner } = fakeSpawn(first ? [] : lines);
      const child = inner(bin, args, opts) as any;
      if (first) {
        // The first run dies from a signal before it writes anything.
        child.removeAllListeners?.();
        setImmediate(() => child.emit('exit', null, 'SIGTERM'));
      }
      return child;
    };
    const store = new Store(':memory:');
    const router = new Router(store, '/nope');
    router.ensureDefaults();
    const mgr = new SessionManager({
      store,
      router,
      secrets: new Secrets(memoryBackend()),
      spawn,
      pauseGraceMs: 5,
      retryDelaysMs: [5, 5],
    });
    store.upsertAccount(acc({ id: 'max', kind: 'claude_login', label: 'Max', slotsMax: 4 }));
    const { session } = mgr.start({
      appId: 'app_x',
      role: 'triage',
      task: 'killed',
      cwd: mkdtempSync(join(tmpdir(), 'sw-')),
      prompt: 'p',
    });
    await until(() => store.lines(session.id).some((l) => /Stopped from outside \(SIGTERM\)/.test(l.text)));
    await until(() => store.session(session.id)?.state === 'ended');
    expect(store.session(session.id)?.state).toBe('ended');
    expect(n).toBe(2);
    expect(store.lines(session.id).some((l) => /Exited with SIGTERM/.test(l.text))).toBe(false);
  });

  it('stops at a cap, and a resume gets a fresh allowance instead of stopping again at once', async () => {
    const { spawn } = fakeSpawn(fx('claude-stream.jsonl').trim().split('\n'));
    const { store, router, mgr } = setup(spawn);
    store.upsertAccount(acc({ id: 'max', kind: 'claude_login', label: 'Max', slotsMax: 4 }));
    store.setRole({ ...router.role('triage'), capTurns: 2 });
    const { session } = mgr.start({
      appId: null,
      role: 'triage',
      task: 'capped',
      cwd: mkdtempSync(join(tmpdir(), 'sw-')),
      prompt: 'p',
    });
    await until(() => store.needs().some((n) => /reached its cap/.test(n.title)));
    await until(() => !['running', 'starting'].includes(store.session(session.id)?.state ?? ''));
    const capLines = () => store.lines(session.id).filter((l) => /Cap reached/.test(l.text));
    expect(capLines()[0]?.text).toMatch(/2 turns of 2/);
    const before = store.session(session.id)!.turns;
    mgr.resume(session.id);
    await until(
      () => capLines().length > 1 || !['running', 'starting'].includes(store.session(session.id)?.state ?? ''),
    );
    await until(() => !['running', 'starting'].includes(store.session(session.id)?.state ?? ''));
    // The resumed run counted its own turns from where the first stopped, not the session's whole total.
    expect(store.session(session.id)!.turns).toBeGreaterThan(before);
    for (const l of capLines().slice(1)) expect(l.text).toMatch(/Cap reached \(2 turns of 2\)/);
  });

  it('continues once by itself at a cap (fresh allowance, a notification), then stops and asks', async () => {
    const { spawn } = fakeSpawn(fx('claude-stream.jsonl').trim().split('\n'));
    const { store, router, mgr } = setup(spawn, 1);
    store.upsertAccount(acc({ id: 'max', kind: 'claude_login', label: 'Max', slotsMax: 4 }));
    store.setRole({ ...router.role('triage'), capTurns: 1 });
    const { session } = mgr.start({
      appId: null,
      role: 'triage',
      task: 'capped',
      cwd: mkdtempSync(join(tmpdir(), 'sw-')),
      prompt: 'p',
    });
    await until(() => !['running', 'starting', 'queued'].includes(store.session(session.id)?.state ?? ''));
    const capLines = store.lines(session.id).filter((l) => /Cap reached/.test(l.text));
    expect(capLines[0]?.text).toMatch(/Continuing with a fresh allowance \(automatic 1 of 1\)/);
    expect(store.notifications(10).some((n) => /continued with a fresh allowance/.test(n.text))).toBe(true);
    // The second time it stops and asks.
    expect(capLines[1]?.text).toMatch(/Stopping after this step/);
    expect(store.needs().some((n) => /reached its cap/.test(n.title))).toBe(true);
  });

  it('applies per-session launch overrides (a read-only plan session) over launchExtras', async () => {
    const { spawn, calls } = fakeSpawn(fx('claude-stream.jsonl').trim().split('\n'));
    const store = new Store(':memory:');
    const router = new Router(store, '/nope');
    router.ensureDefaults();
    const mgr = new SessionManager({
      store,
      router,
      secrets: new Secrets(memoryBackend()),
      spawn,
      launchExtras: () => ({ permissionMode: 'auto', allowedTools: ['Edit', 'Write'] }),
    });
    store.upsertAccount(acc({ id: 'max', kind: 'claude_login', label: 'Max', slotsMax: 4 }));
    const { session } = mgr.start({
      appId: null,
      role: 'triage',
      task: 'read only',
      cwd: mkdtempSync(join(tmpdir(), 'sw-')),
      prompt: 'p',
      overrides: { permissionMode: 'plan', allowedTools: ['Read', 'Glob', 'Grep'] },
    });
    await until(() => store.session(session.id)?.state === 'ended');
    const args = calls[0]!.args;
    expect(args[args.indexOf('--permission-mode') + 1]).toBe('plan');
    expect(args[args.indexOf('--allowedTools') + 1]).toBe('Read,Glob,Grep');
  });

  it('blocks on a missing secret and resumes after it is saved', async () => {
    const { spawn, calls } = fakeSpawn(fx('claude-stream.jsonl').trim().split('\n'));
    const { store, secrets, mgr } = setup(spawn);
    store.upsertAccount(acc({ id: 'max', kind: 'claude_login', label: 'Max', slotsMax: 4 }));
    const cwd = mkdtempSync(join(tmpdir(), 'sw-'));
    // An app secret (not a model key): the task needs RevenueCat, so only this task waits for it.
    const { session } = mgr.start({
      appId: null,
      role: 'triage',
      task: 't',
      cwd,
      prompt: 'p',
      secretEnv: { REVENUECAT_API_KEY: 'REVENUECAT_API_KEY' },
    });
    expect(store.session(session.id)?.state).toBe('blocked');
    const need = store.needs()[0]!;
    expect(need).toMatchObject({ type: 'SECRET', secretName: 'REVENUECAT_API_KEY', blocksSession: session.id });
    secrets.set('REVENUECAT_API_KEY', 'appl_test_123');
    mgr.unblock(session.id);
    await until(() => store.session(session.id)?.state === 'ended');
    expect(calls[0]!.env.REVENUECAT_API_KEY).toBe('appl_test_123');
  });

  it('hands off to the next account when Codex hits its usage limit', async () => {
    const limit = fx('codex-limit.jsonl').trim().split('\n');
    const ok = fx('claude-stream.jsonl').trim().split('\n');
    let n = 0;
    const calls: string[] = [];
    const spawn: SpawnFn = (bin, args, opts) => {
      calls.push(bin);
      return fakeSpawn(n++ === 0 ? limit : ok, n === 1 ? 1 : 0).spawn(bin, args, opts);
    };
    const { store, mgr } = setup(spawn);
    store.upsertAccount(acc({ id: 'codex', kind: 'codex_login', label: 'Codex Plus', configDir: '/home/u/.codex' }));
    store.upsertAccount(acc({ id: 'max', kind: 'claude_login', label: 'Claude Max', slotsMax: 4 }));
    const cwd = mkdtempSync(join(tmpdir(), 'sw-'));
    const { session } = mgr.start({
      appId: null,
      role: 'qa-tests',
      task: 'tests',
      cwd,
      prompt: 'p',
      accountId: 'codex',
      modelId: 'gpt-6.2-sol',
    });
    await until(() => store.sessions().some((s) => s.lineage === 'handoff' && s.state === 'ended'));
    expect(store.account('codex')?.health).toBe('cooling');
    const child = store.sessions().find((s) => s.lineage === 'handoff')!;
    expect(child).toMatchObject({ parentId: session.id, cli: 'claude', accountId: 'max' });
    // The old session keeps its own summary; the handoff is in the lineage and the log.
    expect(store.session(session.id)).toMatchObject({ state: 'ended' });
    expect(store.session(session.id)?.summary).not.toContain('Handed off');
    expect(store.lines(session.id).some((l) => l.text.startsWith(`Handed off to ${child.id}`))).toBe(true);
    expect(calls).toEqual(['codex', 'claude']);
  });

  it('adds the team crew to the prompt and refreshes the same session when the context gets large', async () => {
    const lines = fx('claude-stream.jsonl').trim().split('\n');
    const small = lines.filter((l) => !l.includes('"usage"'));
    let n = 0;
    const args: string[][] = [];
    const spawn: SpawnFn = (bin, a, opts) => {
      args.push(a);
      return fakeSpawn(n++ === 0 ? lines : small).spawn(bin, a, opts);
    };
    const store = new Store(':memory:');
    const router = new Router(store, '/nope');
    router.ensureDefaults();
    const mgr = new SessionManager({
      store,
      router,
      secrets: new Secrets(memoryBackend()),
      spawn,
      pauseGraceMs: 5,
      contextHandoffTokens: 1000,
      crew: ({ role }) => ({
        instructions: `Be the ${role} the WMT way.`,
        index: 'Skills installed for this task: flutter-architecture.',
      }),
    });
    store.upsertAccount(acc({ id: 'max', kind: 'claude_login', label: 'Max', slotsMax: 4 }));
    const cwd = mkdtempSync(join(tmpdir(), 'sw-'));
    const { session } = mgr.start({ appId: null, role: 'mobile-dev', task: 'scanner', cwd, prompt: 'p' });
    await until(() => args.length === 2 && store.session(session.id)?.state === 'ended');
    const prompt = args[0]![args[0]!.indexOf('--append-system-prompt') + 1]!;
    expect(prompt).toContain('## Team crew\nSkills installed for this task: flutter-architecture.');
    expect(prompt).toContain('Be the mobile-dev the WMT way.');
    // Same session row, new CLI conversation with the crew prompt again.
    expect(store.sessions()).toHaveLength(1);
    const idOf = (a: string[]) => a[a.indexOf('--session-id') + 1];
    expect(idOf(args[1]!)).toBeTruthy();
    expect(idOf(args[1]!)).not.toBe(idOf(args[0]!));
    expect(args[1]![args[1]!.indexOf('--append-system-prompt') + 1]).toContain('Be the mobile-dev the WMT way.');
    expect(store.session(session.id)).toMatchObject({ accountId: 'max', lineage: 'new', parentId: null });
    expect(
      store
        .lines(session.id)
        .map((l) => l.text)
        .join('\n'),
    ).toMatch(/Context reached \d+k tokens[\s\S]*Fresh context/);
  });

  it('starts from a context pack, sets per-role env, records usage and refreshes in place when the cache is cold', async () => {
    const lines = fx('claude-stream.jsonl').trim().split('\n');
    const calls: { args: string[]; env: NodeJS.ProcessEnv }[] = [];
    const spawn: SpawnFn = (bin, a, opts) => {
      calls.push({ args: a, env: opts.env });
      return fakeSpawn(lines).spawn(bin, a, opts);
    };
    const store = new Store(':memory:');
    const router = new Router(store, '/nope');
    router.ensureDefaults();
    const settled: string[] = [];
    let usage = 0;
    const mgr = new SessionManager({
      store,
      router,
      secrets: new Secrets(memoryBackend()),
      spawn,
      pauseGraceMs: 5,
      contextHandoffTokens: 0,
      contextPack: ({ task }) => `## Context pack · ${task}\nscanner.md`,
      launchExtras: () => ({ env: { ENABLE_PROMPT_CACHING_1H: '1' } }),
      resumeWarm: () => false,
      onSettled: (s) => settled.push(`${s.id}:${s.state}`),
      onUsage: (_s, u) => {
        usage += u.cacheRead;
      },
    });
    store.upsertAccount(acc({ id: 'max', kind: 'claude_login', label: 'Max', slotsMax: 4 }));
    const cwd = mkdtempSync(join(tmpdir(), 'sw-'));
    const { session } = mgr.start({ appId: null, role: 'mobile-dev', task: 'scan-017 retry', cwd, prompt: 'p' });
    await until(() => store.session(session.id)?.state === 'ended');
    const system = calls[0]!.args[calls[0]!.args.indexOf('--append-system-prompt') + 1]!;
    // The pack and task are per task: they lead the first user message, never the (cached) system prompt.
    expect(system).not.toContain('## Context pack');
    expect(system).not.toContain('scan-017');
    const launch = store.getSetting<{ prompt: string; brief: string }>(`session.${session.id}.launch`, {
      prompt: '',
      brief: '',
    });
    expect(launch.prompt).toMatch(/^## Context pack · scan-017 retry[\s\S]*## Task\nscan-017 retry\n\np$/);
    expect(launch.brief).toBe('p');
    expect(calls[0]!.env.ENABLE_PROMPT_CACHING_1H).toBe('1');
    expect(store.session(session.id)!.command).toContain('ENABLE_PROMPT_CACHING_1H=1');
    expect(usage).toBeGreaterThan(0);
    expect(settled).toContain(`${session.id}:ended`);

    const before = store.session(session.id)!.cliSessionId;
    const next = mgr.resume(session.id);
    expect(next.id).toBe(session.id);
    expect(store.sessions()).toHaveLength(1);
    expect(calls[1]!.args).toContain('--session-id');
    expect(calls[1]!.args).not.toContain('--resume');
    expect(store.session(session.id)!.cliSessionId).not.toBe(before);
  });

  it('switches model in the same session: resumes its transcript on the new model', async () => {
    const lines = fx('claude-stream.jsonl').trim().split('\n');
    const calls: string[][] = [];
    const spawn: SpawnFn = (bin, a, opts) => {
      calls.push(a);
      return fakeSpawn(lines).spawn(bin, a, opts);
    };
    const { store, mgr } = setup(spawn);
    store.upsertAccount(acc({ id: 'max', kind: 'claude_login', label: 'Max', slotsMax: 4 }));
    const cwd = mkdtempSync(join(tmpdir(), 'sw-'));
    const { session } = mgr.start({ appId: null, role: 'triage', task: 't', cwd, prompt: 'p' });
    await until(() => store.session(session.id)?.state === 'ended');
    const other = MODELS.find((m) => m.provider === 'claude' && m.id !== store.session(session.id)!.model)!;
    const same = mgr.switchModel(session.id, other.id);
    expect(same.id).toBe(session.id);
    expect(store.sessions()).toHaveLength(1);
    expect(store.session(session.id)!.model).toBe(other.id);
    expect(calls[1]).toContain('--resume');
    expect(calls[1]![calls[1]!.indexOf('--model') + 1]).toBe(other.cliAlias);
    await until(() => store.session(session.id)?.state === 'ended');
  });

  it('retries a failed run by itself in the same session, then succeeds', async () => {
    const lines = fx('claude-stream.jsonl').trim().split('\n');
    const codes = [1, 1, 0];
    const calls: string[][] = [];
    const spawn: SpawnFn = (bin, a, opts) => {
      calls.push(a);
      const code = codes[calls.length - 1] ?? 0;
      return fakeSpawn(code === 0 ? lines : [], code).spawn(bin, a, opts);
    };
    const store = new Store(':memory:');
    const router = new Router(store, '/nope');
    router.ensureDefaults();
    const mgr = new SessionManager({
      store,
      router,
      secrets: new Secrets(memoryBackend()),
      spawn,
      pauseGraceMs: 5,
      retryDelaysMs: [5, 5],
    });
    store.upsertAccount(acc({ id: 'max', kind: 'claude_login', label: 'Max', slotsMax: 4 }));
    const cwd = mkdtempSync(join(tmpdir(), 'sw-'));
    const { session } = mgr.start({ appId: null, role: 'triage', task: 't', cwd, prompt: 'p' });
    await until(() => calls.length === 3 && store.session(session.id)?.state === 'ended');
    expect(store.session(session.id)?.state).toBe('ended');
    expect(store.sessions()).toHaveLength(1);
    // The run failed before any turn, so it restarts as it was first started (same instructions).
    expect(calls[1]).toContain('--append-system-prompt');
    const log = store
      .lines(session.id)
      .map((l) => l.text)
      .join('\n');
    expect(log).toMatch(/Retrying by itself in 0 s \(try 1 of 2\)/);
    expect(log).toMatch(/try 2 of 2/);
  });

  it('moves a task that keeps failing to the next account in the fallback chain', async () => {
    const lines = fx('claude-stream.jsonl').trim().split('\n');
    const dirs: string[] = [];
    const spawn: SpawnFn = (bin, a, opts) => {
      const dir = String(opts.env.CLAUDE_CONFIG_DIR);
      dirs.push(dir);
      return dir === '/m' ? fakeSpawn([], 1).spawn(bin, a, opts) : fakeSpawn(lines).spawn(bin, a, opts);
    };
    const store = new Store(':memory:');
    const router = new Router(store, '/nope');
    router.ensureDefaults();
    const mgr = new SessionManager({
      store,
      router,
      secrets: new Secrets(memoryBackend()),
      spawn,
      pauseGraceMs: 5,
      retryDelaysMs: [5, 5],
    });
    store.upsertAccount(acc({ id: 'max', kind: 'claude_login', label: 'Max', configDir: '/m', slotsMax: 4 }));
    store.upsertAccount(acc({ id: 'team', kind: 'claude_login', label: 'Team', configDir: '/t', slotsMax: 4 }));
    router.ensureChains();
    const cwd = mkdtempSync(join(tmpdir(), 'sw-'));
    const { session } = mgr.start({
      appId: null,
      role: 'triage',
      task: 't',
      cwd,
      prompt: 'p',
      accountId: 'max',
      modelId: 'haiku',
    });
    await until(() => store.sessions().some((x) => x.lineage === 'handoff' && x.state === 'ended'));
    const next = store.sessions().find((x) => x.lineage === 'handoff')!;
    expect(next).toMatchObject({ parentId: session.id, accountId: 'team', state: 'ended' });
    expect(dirs.filter((d) => d === '/m')).toHaveLength(3);
    expect(store.session(session.id)?.state).toBe('ended');
  });

  it('resumes a session waiting on a limit once its account has cooled down', async () => {
    const { spawn, calls } = fakeSpawn(fx('claude-stream.jsonl').trim().split('\n'));
    const { store, mgr } = setup(spawn);
    store.upsertAccount(acc({ id: 'max', kind: 'claude_login', label: 'Max', slotsMax: 4 }));
    const cwd = mkdtempSync(join(tmpdir(), 'sw-'));
    const { session } = mgr.start({ appId: null, role: 'triage', task: 't', cwd, prompt: 'p' });
    await until(() => store.session(session.id)?.state === 'ended');
    store.updateSession(session.id, { state: 'waiting' });
    store.setSetting(`session.${session.id}.wait`, { reason: 'limit', since: new Date().toISOString() });
    store.setAccountHealth('max', 'cooling', new Date(Date.now() - 1000).toISOString(), 1);
    mgr.recheck();
    expect(calls[1]!.args).toContain('--resume');
    await until(() => store.session(session.id)?.state === 'ended');
    expect(store.session(session.id)?.state).toBe('ended');
    expect(store.sessions()).toHaveLength(1);
  });

  it('pauses and resumes the same session', async () => {
    const lines = fx('claude-stream.jsonl').trim().split('\n');
    const { spawn, calls } = fakeSpawn([]);
    let first = true;
    const slow: SpawnFn = (bin, args, opts) => {
      if (!first) return fakeSpawn(lines).spawn(bin, args, opts);
      first = false;
      const c = spawn(bin, args, opts) as any;
      c.removeAllListeners('exit');
      const realEmit = c.emit.bind(c);
      c.emit = (ev: string, ...a: unknown[]) =>
        ev === 'exit' && a[1] === null && a[0] === 0 ? false : realEmit(ev, ...a);
      return c;
    };
    const { store, mgr } = setup(slow);
    store.upsertAccount(acc({ id: 'max', kind: 'claude_login', label: 'Max', slotsMax: 4 }));
    const cwd = mkdtempSync(join(tmpdir(), 'sw-'));
    const { session } = mgr.start({ appId: null, role: 'triage', task: 't', cwd, prompt: 'p' });
    await until(() => store.session(session.id)?.state === 'running');
    mgr.pause(session.id);
    await until(() => store.session(session.id)?.state === 'paused');
    expect(store.session(session.id)?.state).toBe('paused');
    mgr.resume(session.id);
    await until(() => store.session(session.id)?.state === 'ended');
    expect(store.session(session.id)?.state).toBe('ended');
    expect(calls.length).toBeGreaterThan(0);
  });
});

describe('Codex limit messages', () => {
  it('treats a Business workspace out of credits as a limit (so the task moves to another login)', () => {
    for (const message of [
      'Your workspace is out of credits. Ask your workspace owner to refill in order to continue.',
      "You've hit your usage limit. Try again at 5:23 PM.",
    ]) {
      const ev = parseCodexLine(JSON.stringify({ type: 'error', message }));
      expect(ev[0]).toMatchObject({ kind: 'error', status: 429 });
    }
    expect(parseCodexLine(JSON.stringify({ type: 'error', message: 'sandbox denied' }))[0]).toMatchObject({
      kind: 'error',
      status: undefined,
    });
  });
});
