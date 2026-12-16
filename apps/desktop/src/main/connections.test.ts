import { describe, expect, it } from 'vitest';
import type { RunResult } from './backend-cli';
import { createProjectCall, supabaseApi } from './backend-supabase';
import { humanEnv, LOGIN_SPECS, parseCliLogin, ptyCommand } from './cli-login';
import { normalizeCliToken } from './connect-secrets';
import {
  CONNECTIONS,
  type ConnectionCtx,
  parseEasWhoami,
  parseFirebaseLogins,
  parseGhStatus,
  registerConnection,
} from './connections';

const r = (stdout: string, stderr = '', code = 0): RunResult => ({
  code,
  stdout,
  stderr,
  timedOut: false,
  error: null,
});

describe('Supabase account calls', () => {
  type Call = { url: string; init?: { method?: string; headers?: Record<string, string>; body?: string } };
  const fake = (calls: Call[], routes: Record<string, unknown>) =>
    (async (url: string, init?: Call['init']) => {
      calls.push({ url, init });
      const key = `${init?.method ?? 'GET'} ${new URL(url).pathname}`;
      if (!(key in routes)) return { ok: false, status: 404, json: async () => ({}), text: async () => '' };
      return { ok: true, status: 200, json: async () => routes[key], text: async () => '' };
    }) as never;

  it('lists the projects and organizations the token can see', async () => {
    const calls: Call[] = [];
    const api = supabaseApi({
      token: 'sbp_x',
      base: 'http://fake',
      fetch: fake(calls, {
        'GET /v1/projects': [
          { id: 'a', ref: 'abcdefghijklmnopqrst', name: 'LeafCheck', region: 'eu-central-1', status: 'ACTIVE_HEALTHY' },
        ],
        'GET /v1/organizations': [{ id: 'org1', slug: 'wmt', name: 'WMT' }],
      }),
    });
    expect((await api.projects())[0]!.name).toBe('LeafCheck');
    expect((await api.organizations())[0]!.slug).toBe('wmt');
    expect(calls.map((c) => c.url)).toEqual(['http://fake/v1/projects', 'http://fake/v1/organizations']);
    expect(calls.every((c) => c.init?.method === 'GET')).toBe(true);
  });

  it('creates a project with the documented body; the preview masks the password', async () => {
    const preview = createProjectCall(
      { name: 'LeafCheck', organizationSlug: 'wmt', region: 'eu-central-1' },
      'http://fake/',
    );
    expect(preview).toEqual({
      method: 'POST',
      path: '/v1/projects',
      url: 'http://fake/v1/projects',
      body: {
        name: 'LeafCheck',
        organization_slug: 'wmt',
        db_pass: '••••••••',
        region_selection: { type: 'specific', code: 'eu-central-1' },
      },
    });
    const calls: Call[] = [];
    const api = supabaseApi({
      token: 'sbp_x',
      base: 'http://fake',
      fetch: fake(calls, {
        'POST /v1/projects': {
          id: 'n',
          ref: 'zyxwvutsrqponmlkjihg',
          name: 'LeafCheck',
          region: 'eu-central-1',
          status: 'COMING_UP',
        },
      }),
    });
    const p = await api.createProject(
      { name: 'LeafCheck', organizationSlug: 'wmt', region: 'eu-central-1' },
      'S3cret-generated',
    );
    expect(p.ref).toBe('zyxwvutsrqponmlkjihg');
    expect(calls[0]!.init!.method).toBe('POST');
    expect(JSON.parse(calls[0]!.init!.body!)).toMatchObject({ organization_slug: 'wmt', db_pass: 'S3cret-generated' });
  });
});

describe('connection status parsing', () => {
  it('gh auth status, old and new wording, on stdout or stderr', () => {
    expect(parseGhStatus(r('', 'github.com\n  ✓ Logged in to github.com account octocat (keyring)\n'))).toMatchObject({
      state: 'connected',
      who: 'octocat',
      detail: 'github.com',
    });
    expect(parseGhStatus(r('✓ Logged in to github.com as hubot (oauth_token)'))).toMatchObject({ who: 'hubot' });
    expect(
      parseGhStatus(r('', 'You are not logged into any GitHub hosts. To log in, run: gh auth login', 1)),
    ).toMatchObject({
      state: 'disconnected',
      detail: 'Not signed in',
    });
  });

  it('firebase login:list', () => {
    expect(parseFirebaseLogins(r('Logged in as dev@example.com\n'))).toMatchObject({
      state: 'connected',
      who: 'dev@example.com',
    });
    expect(parseFirebaseLogins(r('⚠  No authorized accounts, run "firebase login"'))).toMatchObject({
      state: 'disconnected',
    });
  });

  it('eas whoami', () => {
    expect(parseEasWhoami(r('wmt-mobile\n'))).toMatchObject({ state: 'connected', who: 'wmt-mobile' });
    expect(parseEasWhoami(r('', 'Not logged in', 1))).toMatchObject({ state: 'disconnected' });
  });
});

describe('connection rows', () => {
  const ctx = (over: Partial<ConnectionCtx> = {}): ConnectionCtx => ({
    bin: () => null,
    run: async () => r(''),
    secret: { has: () => false, get: () => null },
    setting: <T>(_k: string, f: T) => f,
    supabaseToken: () => null,
    ...over,
  });
  const row = (id: string) => CONNECTIONS.find((c) => c.id === id)!;

  it('every built-in row is there, and tools that are missing say how to install them', async () => {
    expect(CONNECTIONS.map((c) => c.id)).toEqual(
      expect.arrayContaining([
        'supabase',
        'github',
        'firebase',
        'docker',
        'expo',
        'codemagic',
        'app-store-connect',
        'google-play',
      ]),
    );
    const docker = await row('docker').check(ctx());
    expect(docker.state).toBe('missing');
    expect(docker.fix?.command).toBeTruthy();
  });

  it('Docker installed but stopped offers "Start Docker"', async () => {
    const s = await row('docker').check(
      ctx({ bin: () => '/usr/bin/docker', run: async () => r('{"ServerErrors":["down"]}', '', 1) }),
    );
    expect(s).toMatchObject({ state: 'error', fix: { label: 'Start Docker' } });
  });

  it('store rows read store.connect.* and count the keys without reading them', async () => {
    const on = await row('app-store-connect').check(
      ctx({
        setting: <T>(k: string, f: T) => (k === 'store.connect.apple' ? (true as T) : f),
        secret: { has: () => true, get: () => null },
      }),
    );
    expect(on).toMatchObject({ state: 'connected', detail: '3/3 keys in the keychain' });
    // Optional services that need a pasted key are skipped, never an error.
    const off = await row('google-play').check(ctx());
    expect(off.state).toBe('skipped');
    expect((await row('codemagic').check(ctx())).state).toBe('skipped');
    expect((await row('expo').check(ctx())).state).toBe('skipped');
  });

  it('Supabase: the CLI first (install hint when missing), then not signed in', async () => {
    expect(await row('supabase').check(ctx())).toMatchObject({
      state: 'missing',
      fix: { label: 'Install the Supabase CLI' },
    });
    expect((await row('supabase').check(ctx({ bin: () => '/bin/supabase' }))).state).toBe('disconnected');
    expect(row('supabase').browserLogin).toBe(true);
    expect(row('github').browserLogin).toBe(true);
  });

  it('other features can add a row', () => {
    registerConnection({
      id: 'test-row',
      label: 'Test',
      description: 'x',
      check: async () => ({ state: 'connected', who: null, detail: null }),
    });
    expect(CONNECTIONS.some((c) => c.id === 'test-row')).toBe(true);
    CONNECTIONS.splice(
      CONNECTIONS.findIndex((c) => c.id === 'test-row'),
      1,
    );
  });
});

describe('browser sign-in through the CLI', () => {
  it('runs the CLI on a terminal via script on Linux and macOS', () => {
    expect(ptyCommand('/bin/supabase', ['login', '--no-browser'], 'linux', '/usr/bin/script')).toEqual({
      cmd: '/usr/bin/script',
      args: ['-qfec', "'/bin/supabase' 'login' '--no-browser'", '/dev/null'],
    });
    expect(ptyCommand('/bin/gh', ['auth', 'login'], 'darwin', '/usr/bin/script').args).toEqual([
      '-q',
      '/dev/null',
      '/bin/gh',
      'auth',
      'login',
    ]);
    expect(ptyCommand('gh', ['x'], 'win32', null)).toEqual({ cmd: 'gh', args: ['x'] });
  });

  it('supabase login: the link, then the verification code prompt, then done', () => {
    const spec = LOGIN_SPECS.supabase!;
    const out =
      'Here is your login link, open it in the browser https://supabase.com/dashboard/cli/login?session_id=abc&token_name=shipwright&public_key=04ff\n\nEnter your verification code: ';
    expect(parseCliLogin(out, spec)).toMatchObject({
      url: 'https://supabase.com/dashboard/cli/login?session_id=abc&token_name=shipwright&public_key=04ff',
      needsCode: true,
      done: false,
    });
    // After a code is typed the prompt is answered; a wrong code asks again.
    expect(parseCliLogin(out, spec, 1).needsCode).toBe(false);
    expect(parseCliLogin(`${out}x\nInvalid code\nRetry (1/2): Enter your verification code: `, spec, 1).needsCode).toBe(
      true,
    );
    expect(parseCliLogin(`${out}12345678\nYou are now logged in. Happy coding!\n`, spec, 1)).toMatchObject({
      needsCode: false,
      done: true,
    });
  });

  it('gh auth login --web: the one-time code and the device page', () => {
    const v = parseCliLogin(
      '! First copy your one-time code: 1A2B-3C4D\nPress Enter to open https://github.com/login/device in your browser...\n',
      LOGIN_SPECS.github!,
    );
    expect(v).toMatchObject({ userCode: '1A2B-3C4D', url: 'https://github.com/login/device', needsCode: false });
  });

  it('reads the CLI token from its file, decoding the go-keyring prefix', () => {
    expect(normalizeCliToken(`go-keyring-base64:${Buffer.from('sbp_abc').toString('base64')}`)).toBe('sbp_abc');
    expect(normalizeCliToken('sbp_plain\n')).toBe('sbp_plain');
    expect(normalizeCliToken('')).toBeNull();
  });
});

describe('browser sign-in environment', () => {
  it('drops the markers that make a CLI think an AI agent runs it (Supabase would refuse to ask for the code)', () => {
    const env = humanEnv({
      PATH: '/usr/bin',
      HOME: '/home/u',
      CLAUDECODE: '1',
      CLAUDE_CODE_ENTRYPOINT: 'cli',
      AI_AGENT: 'claude-code',
      CURSOR_AGENT: '1',
      SUPABASE_PROFILE: 'supabase',
    });
    expect(env).toEqual({ PATH: '/usr/bin', HOME: '/home/u', SUPABASE_PROFILE: 'supabase' });
  });
});

describe('Supabase CLI 3 sign-in prompt', () => {
  it('sees the code prompt drawn a letter at a time, and counts a second prompt after a wrong code', () => {
    const esc = (t: string) => [...t].map((c) => `\x1b[1C${c}`).join('\n');
    const raw = `Here is your login link, open it in the browser https://supabase.com/dashboard/cli/login?session_id=x\n◆ ${esc('Enter your verification code:')}`;
    const v = parseCliLogin(raw, LOGIN_SPECS.supabase!);
    expect(v).toMatchObject({
      needsCode: true,
      prompts: 1,
      url: 'https://supabase.com/dashboard/cli/login?session_id=x',
    });
    const again = `${raw}\nError status 404: Retry (1/2):\n◆ ${esc('Enter your verification code:')}`;
    expect(parseCliLogin(again, LOGIN_SPECS.supabase!, 1)).toMatchObject({ needsCode: true, prompts: 2 });
    expect(
      parseCliLogin(`${again}\n${esc('You are now logged in. Happy coding!')}`, LOGIN_SPECS.supabase!, 2).done,
    ).toBe(true);
  });
});
