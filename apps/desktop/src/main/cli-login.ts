/**
 * Browser sign-ins through each tool's own CLI (Settings › Connections, Workspace › Supabase): `supabase login`,
 * `gh auth login --web`, `firebase login`. The CLI prints a link (opened in the browser for the person) and stores its
 * own credentials; Shipwright never sees a password. The CLIs only prompt on a terminal, so they run under a
 * pseudo-terminal (`script`) where one is available; prompts they ask are answered from `answers`, and a code the
 * browser shows (Supabase's verification code) is typed back from the dialog.
 */
import { type ChildProcessWithoutNullStreams, spawn } from 'node:child_process';
import { hostname } from 'node:os';

export interface LoginSpec {
  id: string;
  bin: string;
  args: string[];
  /** Replies to prompts, sent once each when the text first appears. */
  answers?: { when: RegExp; send: string }[];
  /** The CLI waits for a code shown in the browser (typed back through `code`). */
  codePrompt?: RegExp;
  /** Printed on success (exit 0 counts too). */
  done?: RegExp;
}

export const LOGIN_SPECS: Record<string, Omit<LoginSpec, 'bin'> & { tool: string }> = {
  supabase: {
    id: 'supabase',
    tool: 'supabase',
    // --no-browser: print the link instead of asking "Press Enter to open browser"; Shipwright opens it.
    args: [
      'login',
      '--no-browser',
      '--name',
      `shipwright-${
        hostname()
          .replace(/[^\w-]/g, '')
          .slice(0, 30) || 'desktop'
      }`,
    ],
    codePrompt: /verification code/i,
    done: /You are now logged in/i,
  },
  github: {
    id: 'github',
    tool: 'gh',
    args: ['auth', 'login', '--web', '--hostname', 'github.com', '--git-protocol', 'https', '--skip-ssh-key'],
    answers: [{ when: /Press Enter to open/i, send: '\n' }],
    done: /Logged in as/i,
  },
  firebase: {
    id: 'firebase',
    tool: 'firebase',
    args: ['login'],
    answers: [{ when: /collect CLI.*usage|Enable Gemini|\(Y\/n\)/i, send: 'n\n' }],
    done: /Success! Logged in as|Already logged in as/i,
  },
  // Change account: sign in again even when a login exists (the browser lets you pick another Google account).
  'firebase-reauth': {
    id: 'firebase-reauth',
    tool: 'firebase',
    args: ['login', '--reauth'],
    answers: [{ when: /collect CLI.*usage|Enable Gemini|\(Y\/n\)/i, send: 'n\n' }],
    done: /Success! Logged in as|Already logged in as/i,
  },
};

const quote = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;

/**
 * The environment for a sign-in, without the markers that tell a CLI it runs inside an AI agent (Claude Code, Codex,
 * Cursor…): the Supabase CLI then switches to JSON output and refuses to ask for the browser code ("Cannot prompt
 * for input in JSON output mode"). The person signs in here, so the CLI must stay interactive.
 */
export const AGENT_ENV =
  /^(CLAUDECODE|CLAUDE_CODE_.*|CLAUDE_PID|CLAUDE_EFFORT|AI_AGENT|CURSOR_AGENT|CURSOR_TRACE_ID|CODEX_SANDBOX.*|CODEX_THREAD_ID|GEMINI_CLI|OPENCODE)$/;
export function humanEnv(env: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  return Object.fromEntries(Object.entries(env).filter(([k]) => !AGENT_ENV.test(k)));
}

/** How to run `bin args` on a terminal: `script` gives it one on Linux and macOS; elsewhere it runs as is. */
export function ptyCommand(
  bin: string,
  args: string[],
  platform = process.platform,
  script: string | null = '/usr/bin/script',
) {
  if (!script) return { cmd: bin, args };
  if (platform === 'linux') return { cmd: script, args: ['-qfec', [bin, ...args].map(quote).join(' '), '/dev/null'] };
  if (platform === 'darwin') return { cmd: script, args: ['-q', '/dev/null', bin, ...args] };
  return { cmd: bin, args };
}

// biome-ignore lint/suspicious/noControlCharactersInRegex: strips terminal colour and cursor codes
const ANSI = /\x1b\[[0-9;?]*[A-Za-z]|\x1b\][^\x07]*\x07|\r/g;

export interface LoginView {
  /** The page to open in the browser. */
  url: string | null;
  /** A code to type in the browser (GitHub's device code). */
  userCode: string | null;
  /** The CLI waits for a code from the browser. */
  needsCode: boolean;
  done: boolean;
  /** How many times the CLI has asked for the code (a wrong code asks again). */
  prompts: number;
}

/** What a sign-in has printed so far. Tokens never appear in this output (the CLIs don't print them). */
export function parseCliLogin(raw: string, spec: Pick<LoginSpec, 'codePrompt' | 'done'>, codesSent = 0): LoginView {
  const text = raw.replace(ANSI, '');
  const url = text.match(/https:\/\/[^\s"'<>]+/)?.[0]?.replace(/[)\].,]+$/, '') ?? null;
  const userCode = text.match(/one-time code:\s*([A-Z0-9]{4}-[A-Z0-9]{4})/i)?.[1] ?? null;
  // Newer CLIs draw prompts a character at a time (Supabase 3.x: "◆ Enter your verification code:" with cursor codes
  // between letters), so the words are matched with every space and line break removed too.
  const flat = text.replace(/\s+/g, '');
  const squeeze = (re: RegExp) => new RegExp(re.source.replace(/\\s[*+?]?| /g, ''), 'gi');
  const count = (re: RegExp) =>
    Math.max(text.match(new RegExp(re.source, 'gi'))?.length ?? 0, flat.match(squeeze(re))?.length ?? 0);
  const prompts = spec.codePrompt ? count(spec.codePrompt) : 0;
  const done = !!spec.done && (spec.done.test(text) || squeeze(spec.done).test(flat));
  return { url, userCode, needsCode: prompts > codesSent && !done, done, prompts };
}

export interface LoginState extends LoginView {
  id: string;
  running: boolean;
  ok: boolean | null;
  /** Last lines of output, for the dialog. */
  tail: string;
  error: string | null;
}

/** One sign-in per connection at a time. */
export function loginRunner(opts: {
  resolveBin: (n: string) => string | null;
  script?: string | null;
  onDone?: (id: string, ok: boolean) => void;
}) {
  const runs = new Map<
    string,
    {
      child: ChildProcessWithoutNullStreams;
      out: string;
      state: LoginState;
      spec: LoginSpec;
      sent: Set<number>;
      codes: number;
    }
  >();
  const view = (id: string): LoginState | null => runs.get(id)?.state ?? null;

  const start = (id: string): LoginState => {
    const base = LOGIN_SPECS[id];
    if (!base) throw new Error('This connection has no browser sign-in');
    const bin = opts.resolveBin(base.tool);
    if (!bin) throw new Error(`${base.tool} is not installed`);
    runs.get(id)?.child.kill();
    const spec: LoginSpec = { ...base, bin };
    const p = ptyCommand(
      bin,
      spec.args,
      process.platform,
      opts.script === undefined ? opts.resolveBin('script') : opts.script,
    );
    const child = spawn(p.cmd, p.args, {
      env: { ...humanEnv(), TERM: 'dumb', NO_COLOR: '1', BROWSER: 'true' },
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    const run = {
      child,
      out: '',
      spec,
      sent: new Set<number>(),
      codes: 0,
      state: {
        id,
        running: true,
        ok: null,
        tail: '',
        error: null,
        url: null,
        userCode: null,
        needsCode: false,
        done: false,
        prompts: 0,
      } as LoginState,
    };
    runs.set(id, run);
    const update = (chunk: string) => {
      run.out = (run.out + chunk).slice(-20_000);
      const v = parseCliLogin(run.out, spec, run.codes);
      spec.answers?.forEach((a, i) => {
        if (!run.sent.has(i) && a.when.test(run.out.replace(ANSI, ''))) {
          run.sent.add(i);
          child.stdin.write(a.send);
        }
      });
      run.state = {
        ...run.state,
        ...v,
        tail: run.out
          .replace(ANSI, '')
          .split('\n')
          .filter((l) => l.trim())
          .slice(-8)
          .join('\n'),
      };
    };
    child.stdout.on('data', (d) => update(String(d)));
    child.stderr.on('data', (d) => update(String(d)));
    const timer = setTimeout(() => child.kill(), 10 * 60_000);
    child.on('error', (e) => {
      clearTimeout(timer);
      run.state = { ...run.state, running: false, ok: false, error: e.message };
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      const ok = code === 0 || run.state.done;
      run.state = {
        ...run.state,
        running: false,
        ok,
        needsCode: false,
        error: ok ? null : (run.state.tail.split('\n').at(-1) ?? `Exited with ${code}`),
      };
      opts.onDone?.(id, ok);
    });
    return run.state;
  };

  /** Types the code the browser showed into the waiting CLI. */
  const code = (id: string, value: string) => {
    const run = runs.get(id);
    if (!run?.state.running) throw new Error('No sign-in is waiting');
    run.codes++;
    run.state = { ...run.state, needsCode: false };
    // Enter is a carriage return on a terminal; line-based prompts take it too.
    run.child.stdin.write(`${value.trim()}\r`);
  };

  const cancel = (id: string) => {
    const run = runs.get(id);
    run?.child.kill();
    runs.delete(id);
  };

  return { start, code, cancel, view };
}
