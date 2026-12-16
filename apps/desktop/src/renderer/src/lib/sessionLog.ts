/**
 * Pure readers over a session's stored log lines (`sessions.lines`): the shell commands it ran (Terminal tab) and
 * the files it read or wrote (Files tab). Lines are what packages/sessions/src/parsers.ts stores:
 *   tool    `<name> <detail>`  Claude `Bash <command>`, Codex `shell <command>` (item.started)
 *   result  Claude tool_result text; Codex `<command> → exit <n>: <output>` (item.completed)
 *   error   the same for a failed tool (is_error / non-zero exit)
 */
export type LogLine = { seq: number; kind: string; text: string; at: string };

export type ShellRun = {
  seq: number;
  command: string;
  /** null while the command still runs (no result line yet). */
  output: string | null;
  /** Exit code when the CLI reports one (Codex); Claude only says ok or not. */
  exit: number | null;
  ok: boolean | null;
  startedAt: string;
  endedAt: string | null;
};

const SHELL_TOOLS = /^(Bash|shell|exec_command|exec|local_shell)$/;
const READ_TOOLS = /^(Read|NotebookRead|view)$/;
const WRITE_TOOLS = /^(Write|Edit|MultiEdit|NotebookEdit|edit|apply_patch)$/;

const split = (text: string): [string, string] => {
  const sp = text.indexOf(' ');
  return sp < 0 ? [text, ''] : [text.slice(0, sp), text.slice(sp + 1)];
};

/** Codex wraps commands as `bash -lc '…'`; show the inner command. */
export function unwrapShell(cmd: string): string {
  return cmd
    .trim()
    .replace(/^(?:\/\S*\/)?(?:ba|z)?sh\s+-l?c\s+(['"])([\s\S]*)\1$/, '$2')
    .trim();
}

/**
 * Pairs each shell tool line with its result. Claude answers every tool_use with a tool_result, in order, so results
 * pop the oldest pending tool of any kind. Codex only reports a result for command executions, so there results pop
 * the oldest pending shell command.
 */
export function shellRuns(lines: LogLine[], cli: string): ShellRun[] {
  const runs: ShellRun[] = [];
  const pending: (ShellRun | null)[] = [];
  for (const l of lines) {
    if (l.kind === 'tool') {
      const [name, detail] = split(l.text);
      const shell = SHELL_TOOLS.test(name);
      if (shell) {
        const run: ShellRun = {
          seq: l.seq,
          command: unwrapShell(detail),
          output: null,
          exit: null,
          ok: null,
          startedAt: l.at,
          endedAt: null,
        };
        runs.push(run);
        pending.push(run);
      } else if (cli !== 'codex') pending.push(null);
    } else if (l.kind === 'result' || l.kind === 'error') {
      if (!pending.length) continue;
      const run = pending.shift();
      if (!run) continue;
      const ok = l.kind === 'result';
      run.ok = ok;
      run.endedAt = l.at;
      const m = /→ exit (-?\d+|\?): ([\s\S]*)$/.exec(l.text);
      if (m) {
        run.exit = m[1] === '?' ? null : Number(m[1]);
        run.output = m[2] ?? '';
        if (run.exit !== null) run.ok = run.exit === 0;
      } else run.output = l.text;
    }
  }
  return runs;
}

export type FileTouch = { path: string; kind: 'read' | 'wrote'; times: number; lastAt: string };

/** Files a session read or wrote, newest first; a file both read and written counts as written. */
export function fileTouches(lines: LogLine[], cwd: string): FileTouch[] {
  const out = new Map<string, FileTouch>();
  const root = cwd.replace(/\/+$/, '');
  const rel = (p: string): string | null => {
    const t = p.trim().replace(/^['"]|['"]$/g, '');
    if (!t || t.startsWith('-')) return null;
    if (t.startsWith(`${root}/`)) return t.slice(root.length + 1);
    return t.replace(/^\.\//, '');
  };
  for (const l of lines) {
    if (l.kind !== 'tool') continue;
    const [name, detail] = split(l.text);
    let kind: 'read' | 'wrote' | null = null;
    let paths: string[] = [];
    if (READ_TOOLS.test(name)) {
      kind = 'read';
      paths = [detail];
    } else if (WRITE_TOOLS.test(name)) {
      kind = 'wrote';
      paths = detail.split(/,\s*/);
    } else if (SHELL_TOOLS.test(name)) {
      const m = /^(?:cat|head|tail|less|bat|nl -ba|sed -n \S+)\s+(.+)$/.exec(unwrapShell(detail));
      if (m) {
        kind = 'read';
        paths = (m[1] ?? '').split(/\s+/).filter((x) => !x.startsWith('-') && !/^\d+$/.test(x));
      }
    }
    if (!kind) continue;
    for (const p of paths) {
      const r = rel(p);
      if (!r || r.endsWith('…') || /[|&;<>$*]/.test(r)) continue;
      const prev = out.get(r);
      out.set(r, {
        path: r,
        kind: prev?.kind === 'wrote' || kind === 'wrote' ? 'wrote' : 'read',
        times: (prev?.times ?? 0) + 1,
        lastAt: l.at,
      });
    }
  }
  return [...out.values()].sort((a, b) => b.lastAt.localeCompare(a.lastAt));
}

// ---------- ANSI (SGR colours only) ----------

export type AnsiSpan = { text: string; cls?: string };

/**
 * The terminal palette: the log always sits on the dark code surface, in both themes. The eight base colours use the
 * term-* tokens; magenta, cyan and the bright variants have no token (only ANSI output uses them).
 */
const FG: Record<number, string> = {
  30: 'text-term-faint',
  31: 'text-term-red',
  32: 'text-term-green',
  33: 'text-term-amber',
  34: 'text-term-blue',
  35: 'text-[#D7A6F5]', // raw-colour: ANSI magenta on the always-dark log
  36: 'text-[#7FD4D9]', // raw-colour: ANSI cyan
  37: 'text-term-ink',
  90: 'text-term-ink-3',
  91: 'text-term-red-2',
  92: 'text-[#B5E8C6]', // raw-colour: ANSI bright green
  93: 'text-[#F0C674]', // raw-colour: ANSI bright yellow
  94: 'text-[#BFD0FA]', // raw-colour: ANSI bright blue
  95: 'text-[#E6C6FA]', // raw-colour: ANSI bright magenta
  96: 'text-[#A8E8EC]', // raw-colour: ANSI bright cyan
  97: 'text-term-bright',
};

/** Splits text on ANSI SGR codes into styled spans; other escape sequences are dropped. */
export function ansiSpans(input: string): AnsiSpan[] {
  const out: AnsiSpan[] = [];
  let fg: string | undefined;
  let bold = false;
  let dim = false;
  const cls = () => [fg, bold && 'font-semibold', dim && 'opacity-60'].filter(Boolean).join(' ') || undefined;
  // biome-ignore lint/suspicious/noControlCharactersInRegex: matching terminal escape sequences is the point
  const re = /\u001b\[([0-9;]*)([A-Za-z])|\u001b\][^\u0007]*\u0007|\u001b[()][A-Za-z0-9]/g;
  let last = 0;
  for (let m = re.exec(input); m; m = re.exec(input)) {
    if (m.index > last) out.push({ text: input.slice(last, m.index), cls: cls() });
    last = m.index + m[0].length;
    if (m[2] !== 'm') continue;
    const codes = (m[1] || '0').split(';').map(Number);
    for (const c of codes) {
      if (c === 0) {
        fg = undefined;
        bold = false;
        dim = false;
      } else if (c === 1) bold = true;
      else if (c === 2) dim = true;
      else if (c === 22) {
        bold = false;
        dim = false;
      } else if (c === 39) fg = undefined;
      else if (FG[c]) fg = FG[c];
    }
  }
  if (last < input.length) out.push({ text: input.slice(last), cls: cls() });
  return out;
}
