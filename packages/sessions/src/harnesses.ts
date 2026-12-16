/**
 * Headless adapters for the harnesses beyond Claude Code and Codex: Gemini CLI, OpenCode, Kimi and Ollama.
 * Each one builds the exact command + env for one login folder (never shared or copied between people) and
 * turns the CLI's output into Shipwright's StreamEvents (text, tools, tokens, limits, auth failures).
 *
 * Formats, checked against the CLIs on this machine:
 * - gemini 0.29 `--output-format stream-json`: init, message (assistant deltas), tool_use, tool_result, error,
 *   result {status, stats: {input_tokens, output_tokens, cached, input}}. Resumes with `--resume <uuid>`.
 * - opencode 1.19 `run --format json`: {type, sessionID, part} for step_start, text, tool_use, step_finish
 *   {tokens: {input, output, reasoning, cache: {read, write}}, cost}, and error. Resumes with `--session <id>`.
 * - kimi 2.4 `-p … --output-format stream-json`: OpenAI-style messages {role: assistant, content, tool_calls},
 *   {role: tool, tool_call_id, content}, {role: meta, type: turn.step.retrying, status_code}. No session id and
 *   no token counts in the stream, so a Kimi session can't be resumed and reports no tokens.
 * - ollama 0.22 `run <model> --verbose`: the answer as plain text on stdout, the timing report on stderr
 *   ("prompt eval count: N token(s)", "eval count: N token(s)"). Chat only: no tools, no resume.
 */
import { homedir } from 'node:os';
import { FREE_KEY_ENV, isFreeModelId, model, opencodeConfig } from '@shipwright/router';
import { loginEnv, type Provider, type StreamEvent } from '@shipwright/shared';
import type { Launch, LaunchSpec } from './commands';

export interface StreamParser {
  stdout(line: string): StreamEvent[];
  /** Events from a stderr line, or null when the line is not the CLI's report (shown as stderr). */
  stderr?(line: string): StreamEvent[] | null;
  /** Called once when stdout closes, to flush buffered text. */
  end?(): StreamEvent[];
}

const quote = (a: string): string => (/^[\w@%+=:,./-]+$/.test(a) ? a : `'${a.replace(/'/g, `'\\''`)}'`);

const short = (v: unknown, n = 160): string => {
  const s = typeof v === 'string' ? v : JSON.stringify(v ?? '');
  return s.length > n ? `${s.slice(0, n - 1)}…` : s;
};

function detail(input: unknown): string {
  const o = (input && typeof input === 'object' ? input : {}) as Record<string, unknown>;
  for (const k of ['file_path', 'filePath', 'absolute_path', 'path', 'command', 'pattern', 'url', 'query'])
    if (typeof o[k] === 'string') return o[k] as string;
  return short(input);
}

const LIMITED = /rate.?limit|usage limit|quota|resource.?exhausted|too many requests|\b429\b/i;
const AUTH = /\b401\b|unauthori[sz]ed|invalid api key|not logged in|please (log|sign) ?in|authenticat/i;

function errorEvent(message: string, status?: number): StreamEvent {
  if (status === 429 || LIMITED.test(message)) return { kind: 'error', message, status: 429 };
  if (status === 401 || AUTH.test(message)) return { kind: 'error', message: `Not logged in: ${message}`, status: 401 };
  return { kind: 'error', message, ...(status ? { status } : {}) };
}

// biome-ignore lint/suspicious/noExplicitAny: CLI JSON lines, read field by field
const json = (line: string): Record<string, any> | null => {
  try {
    const d = JSON.parse(line);
    return d && typeof d === 'object' ? d : null;
  } catch {
    return null;
  }
};

/* ---------- Gemini CLI ---------- */

export function geminiParser(): StreamParser {
  let text = '';
  let all = '';
  const flush = (): StreamEvent[] => {
    if (!text.trim()) return [];
    const t = text;
    all += t;
    text = '';
    return [{ kind: 'text', text: t }];
  };
  return {
    stdout(line) {
      const d = json(line);
      if (!d) return [];
      const out: StreamEvent[] = [];
      switch (d.type) {
        case 'init':
          if (d.session_id) out.push({ kind: 'init', cliSessionId: String(d.session_id), model: d.model });
          break;
        case 'message':
          if (d.role === 'assistant' && typeof d.content === 'string') {
            if (d.delta) text += d.content;
            else {
              out.push(...flush());
              text = d.content;
              out.push(...flush());
            }
          }
          break;
        case 'tool_use':
          out.push(...flush(), { kind: 'tool', name: String(d.tool_name ?? 'tool'), detail: detail(d.parameters) });
          break;
        case 'tool_result':
          out.push(...flush(), {
            kind: 'tool_result',
            detail: short(d.status === 'error' ? (d.error?.message ?? d.output) : d.output),
            isError: d.status === 'error',
          });
          break;
        case 'error':
          out.push(...flush());
          if (d.severity !== 'warning') out.push(errorEvent(String(d.message ?? 'Gemini error')));
          break;
        case 'result': {
          out.push(...flush());
          const st = d.stats ?? {};
          const cached = Number(st.cached ?? 0);
          const input = Number(st.input ?? Math.max(0, Number(st.input_tokens ?? 0) - cached));
          if (st.input_tokens !== undefined || st.output_tokens !== undefined) {
            out.push({ kind: 'usage', input, output: Number(st.output_tokens ?? 0), cacheRead: cached, cacheWrite: 0 });
            out.push({ kind: 'turn' });
          }
          const ok = d.status === 'success';
          if (!ok && d.error?.message) out.push(errorEvent(String(d.error.message)));
          out.push({ kind: 'result', ok, text: ok ? all : String(d.error?.message ?? 'Gemini run failed') });
          break;
        }
      }
      return out;
    },
    end: flush,
  };
}

/* ---------- OpenCode ---------- */

export function opencodeParser(): StreamParser {
  let session: string | null = null;
  let cost = 0;
  let last = '';
  return {
    stdout(line) {
      const d = json(line);
      if (!d) return [];
      const out: StreamEvent[] = [];
      if (d.sessionID && d.sessionID !== session) {
        session = String(d.sessionID);
        out.push({ kind: 'init', cliSessionId: session });
      }
      const p = d.part ?? {};
      switch (d.type) {
        case 'text':
          if (typeof p.text === 'string' && p.text.trim()) {
            last = p.text;
            out.push({ kind: 'text', text: p.text });
          }
          break;
        case 'tool_use': {
          const st = p.state ?? {};
          out.push({ kind: 'tool', name: String(p.tool ?? 'tool'), detail: detail(st.input) });
          if (st.status === 'completed' || st.status === 'error')
            out.push({
              kind: 'tool_result',
              detail: short(st.status === 'error' ? st.error : (st.title ?? st.output)),
              isError: st.status === 'error',
            });
          break;
        }
        case 'step_finish': {
          const t = p.tokens ?? {};
          out.push({
            kind: 'usage',
            input: Number(t.input ?? 0),
            output: Number(t.output ?? 0) + Number(t.reasoning ?? 0),
            cacheRead: Number(t.cache?.read ?? 0),
            cacheWrite: Number(t.cache?.write ?? 0),
          });
          out.push({ kind: 'turn' });
          if (typeof p.cost === 'number') cost += p.cost;
          // A step that ends in tool calls is followed by another step; only the last one is the result.
          if (p.reason !== 'tool-calls') out.push({ kind: 'result', ok: true, text: last, costUsd: cost || undefined });
          break;
        }
        case 'error': {
          const e = d.error ?? {};
          const message = String(e.data?.message ?? e.message ?? e.name ?? 'OpenCode error');
          const status = Number(e.data?.statusCode ?? e.statusCode ?? 0) || undefined;
          out.push(errorEvent(message, status));
          break;
        }
      }
      return out;
    },
  };
}

/* ---------- Kimi ---------- */

export function kimiParser(): StreamParser {
  let last = '';
  return {
    stdout(line) {
      const d = json(line);
      if (!d) return [];
      const out: StreamEvent[] = [];
      if (d.role === 'assistant') {
        if (typeof d.content === 'string' && d.content.trim()) {
          last = d.content;
          out.push({ kind: 'text', text: d.content });
        }
        for (const c of Array.isArray(d.tool_calls) ? d.tool_calls : []) {
          let args: unknown = c.function?.arguments;
          try {
            args = JSON.parse(String(args));
          } catch {
            /* keep the raw string */
          }
          out.push({ kind: 'tool', name: String(c.function?.name ?? 'tool'), detail: detail(args) });
        }
        // Kimi writes no usage; each assistant message is one model turn.
        out.push({ kind: 'turn' });
      } else if (d.role === 'tool') {
        const content = typeof d.content === 'string' ? d.content : JSON.stringify(d.content ?? '');
        out.push({
          kind: 'tool_result',
          detail: short(content),
          isError: /^error\b|"is_error":\s*true/i.test(content),
        });
      } else if (d.role === 'meta' && d.type === 'turn.step.retrying') {
        const status = Number(d.status_code ?? 0) || undefined;
        const msg = `${d.error_message ?? d.error_name ?? 'Request failed'} (attempt ${d.failed_attempt}/${d.max_attempts})`;
        // Only the last failed attempt counts as a limit or auth failure; earlier ones are retried by Kimi.
        if (d.failed_attempt >= d.max_attempts) out.push(errorEvent(msg, status));
        else out.push({ kind: 'tool_result', detail: `Retrying: ${msg}`, isError: true });
      }
      return out;
    },
    end: () => (last ? [{ kind: 'result', ok: true, text: last }] : []),
  };
}

/* ---------- Ollama ---------- */

const ANSI =
  // biome-ignore lint/suspicious/noControlCharactersInRegex: strips terminal codes ollama may print
  /\x1b\[[0-9;?]*[A-Za-z]|[⠀-⣿]/g;

export function ollamaParser(): StreamParser {
  let text = '';
  let promptTokens = 0;
  let reported = false;
  const flush = (): StreamEvent[] => {
    const t = text.trim();
    text = '';
    return t ? [{ kind: 'text', text: t }] : [];
  };
  let all = '';
  return {
    stdout(line) {
      const l = line.replace(ANSI, '');
      text += `${l}\n`;
      all += `${l}\n`;
      return [];
    },
    stderr(line) {
      const l = line.replace(ANSI, '').trim();
      if (!l) return [];
      const n = (re: RegExp) => Number(l.match(re)?.[1] ?? Number.NaN);
      const pe = n(/^prompt eval count:\s*(\d+)/i);
      if (!Number.isNaN(pe)) {
        promptTokens = pe;
        return [];
      }
      const ev = n(/^eval count:\s*(\d+)/i);
      if (!Number.isNaN(ev)) {
        reported = true;
        return [
          ...flush(),
          { kind: 'usage', input: promptTokens, output: ev, cacheRead: 0, cacheWrite: 0 },
          { kind: 'turn' },
          { kind: 'result', ok: true, text: all.trim() },
        ];
      }
      if (/^(total|load|prompt eval|eval) (duration|rate)/i.test(l)) return [];
      if (/^error:/i.test(l)) return [errorEvent(l.replace(/^error:\s*/i, ''))];
      return null;
    },
    end: () => (reported ? [] : flush()),
  };
}

export function parserFor(cli: Provider): StreamParser | null {
  switch (cli) {
    case 'gemini':
      return geminiParser();
    case 'opencode':
      return opencodeParser();
    case 'kimi':
      return kimiParser();
    case 'ollama':
      return ollamaParser();
    default:
      return null;
  }
}

/** Harness names for messages. */
const NAME: Partial<Record<Provider, string>> = {
  gemini: 'Gemini CLI',
  opencode: 'OpenCode',
  kimi: 'Kimi',
  ollama: 'Ollama',
};

/** Builds the command for a Gemini, OpenCode, Kimi or Ollama session (see buildLaunch for Claude and Codex). */
export function buildHarnessLaunch(spec: LaunchSpec, home = homedir()): Launch {
  const m = model(spec.modelId);
  const p = m.provider;
  const env: Record<string, string> = {
    ...loginEnv(p, spec.account.configDir, home),
    ...(spec.extraEnv ?? {}),
  };
  const secretEnv = { ...(spec.secretEnv ?? {}) };
  if (p === 'kimi' || p === 'ollama') throwIfResume(spec, NAME[p]!);
  const resumeId = spec.mode === 'new' ? null : spec.cliSessionId;
  if (spec.mode !== 'new' && !resumeId) throw new Error(`Cannot ${spec.mode}: no ${NAME[p] ?? p} session id recorded`);
  const prefix = spec.appendSystemPrompt ? `${spec.appendSystemPrompt}\n\n---\n\n` : '';
  const perm = spec.permissionMode ?? 'acceptEdits';
  let bin: string;
  let args: string[];
  let promptAsArg: string | null = null;
  switch (p) {
    case 'gemini':
      if (spec.mode === 'fork') throw new Error('Cannot fork: Gemini CLI has no fork; start a new session instead');
      bin = 'gemini';
      // Piped stdin makes gemini non-interactive; it reads the whole prompt from stdin.
      args = ['--output-format', 'stream-json', '--model', m.cliAlias];
      args.push('--approval-mode', perm === 'plan' ? 'plan' : perm === 'acceptEdits' ? 'auto_edit' : 'yolo');
      if (resumeId) args.push('--resume', resumeId);
      break;
    case 'opencode':
      bin = 'opencode';
      args = ['run', '--format', 'json'];
      if (m.cliAlias) args.push('--model', m.cliAlias);
      if (isFreeModelId(spec.modelId)) {
        // Free & local provider: an OpenAI-compatible provider for this process only (no config file is written);
        // its key comes from the keychain into an env var the config references.
        const free = opencodeConfig(spec.modelId);
        env.OPENCODE_CONFIG_CONTENT = JSON.stringify(free.config);
        Object.assign(secretEnv, free.secretEnv);
        if (spec.account.keyName && secretEnv[FREE_KEY_ENV]) secretEnv[FREE_KEY_ENV] = spec.account.keyName;
      }
      if (perm === 'plan') args.push('--agent', 'plan');
      else if (perm === 'auto' || perm === 'dontAsk') args.push('--auto');
      if (resumeId) args.push('--session', resumeId, ...(spec.mode === 'fork' ? ['--fork'] : []));
      promptAsArg = '';
      break;
    case 'kimi':
      bin = 'kimi';
      args = ['--output-format', 'stream-json'];
      if (m.cliAlias) args.push('--model', m.cliAlias);
      args.push(perm === 'plan' ? '--plan' : perm === 'acceptEdits' ? '--yolo' : '--auto');
      promptAsArg = '--prompt';
      break;
    case 'ollama':
      bin = 'ollama';
      args = ['run', m.cliAlias, '--verbose', '--nowordwrap', '--hidethinking'];
      break;
    default:
      throw new Error(`No harness adapter for ${p}`);
  }
  const shown = [
    ...args.map(quote),
    ...(promptAsArg === null ? [] : promptAsArg ? [promptAsArg, '"<prompt>"'] : ['"<prompt>"']),
  ];
  return {
    bin,
    args,
    env,
    secretEnv,
    promptPrefix: prefix,
    promptAsArg,
    display: [
      ...Object.entries(env).map(([k, v]) => `${k}=${quote(v)}`),
      ...Object.keys(secretEnv).map((k) => `${k}=$(keychain ${secretEnv[k]})`),
      bin,
      ...shown,
    ].join(' '),
  };
}

function throwIfResume(spec: LaunchSpec, name: string): void {
  if (spec.mode !== 'new') throw new Error(`Cannot ${spec.mode}: ${name} sessions can't be resumed; start a new one`);
}
