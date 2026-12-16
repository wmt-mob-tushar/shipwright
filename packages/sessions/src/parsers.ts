import { claudeWindows, parseTryAgainAt } from '@shipwright/router';
import type { StreamEvent } from '@shipwright/shared';

const short = (v: unknown, n = 160): string => {
  const s = typeof v === 'string' ? v : JSON.stringify(v ?? '');
  return s.length > n ? `${s.slice(0, n - 1)}…` : s;
};

function toolDetail(name: string, input: Record<string, unknown> = {}): string {
  const path = input.file_path ?? input.path ?? input.notebook_path;
  if (typeof path === 'string') return path;
  if (typeof input.command === 'string') return input.command;
  if (typeof input.pattern === 'string') return input.pattern;
  if (typeof input.url === 'string') return input.url;
  return short(input);
}

/**
 * Normalizes one line of `claude -p --output-format stream-json --verbose`.
 * Verified against claude 2.1.340: system/init, assistant (content + usage), user (tool_result),
 * rate_limit_event (unifiedWindows), result (total_cost_usd, num_turns).
 */
export function parseClaudeLine(line: string): StreamEvent[] {
  let d: Record<string, any>;
  try {
    d = JSON.parse(line);
  } catch {
    return [];
  }
  const out: StreamEvent[] = [];
  switch (d.type) {
    case 'system':
      if (d.model_restriction?.requested_model)
        out.push({
          kind: 'model_restricted',
          requested: String(d.model_restriction.requested_model),
          effective: String(d.model_restriction.effective_model ?? ''),
        });
      if (d.subtype === 'init' && d.session_id)
        out.push({
          kind: 'init',
          cliSessionId: d.session_id,
          model: d.model,
          ...(Array.isArray(d.mcp_servers)
            ? {
                mcp: d.mcp_servers
                  .filter((x: any) => typeof x?.name === 'string')
                  .map((x: any) => ({ name: String(x.name), status: String(x.status ?? 'unknown') })),
              }
            : {}),
        });
      break;
    case 'assistant': {
      const m = d.message ?? {};
      for (const c of m.content ?? []) {
        if (c.type === 'text' && c.text?.trim()) out.push({ kind: 'text', text: c.text });
        else if (c.type === 'tool_use')
          out.push({
            kind: 'tool',
            name: c.name,
            detail: toolDetail(c.name, c.input),
            ...(c.id ? { id: String(c.id) } : {}),
          });
      }
      const u = m.usage;
      if (u) {
        out.push({
          kind: 'usage',
          ...(m.id ? { messageId: String(m.id) } : {}),
          input: u.input_tokens ?? 0,
          output: u.output_tokens ?? 0,
          cacheRead: u.cache_read_input_tokens ?? 0,
          cacheWrite: u.cache_creation_input_tokens ?? 0,
          ...(u.cache_creation ? { cacheWrite1h: u.cache_creation.ephemeral_1h_input_tokens ?? 0 } : {}),
        });
        out.push({ kind: 'turn' });
      }
      break;
    }
    case 'user':
      for (const c of d.message?.content ?? []) {
        if (c.type === 'tool_result') {
          const text = Array.isArray(c.content) ? c.content.map((x: any) => x.text ?? '').join(' ') : c.content;
          out.push({
            kind: 'tool_result',
            detail: short(text),
            isError: !!c.is_error,
            ...(c.tool_use_id ? { toolUseId: String(c.tool_use_id) } : {}),
          });
        }
      }
      break;
    case 'rate_limit_event': {
      const windows = claudeWindows(d.rate_limit_info);
      if (windows.length) out.push({ kind: 'rate_limit', windows });
      const status = d.rate_limit_info?.status;
      if (status === 'rejected' || status === 'blocked')
        out.push({ kind: 'error', message: 'Claude plan limit reached', status: 429 });
      break;
    }
    case 'result': {
      const ok = d.subtype === 'success' && !d.is_error;
      if (
        !ok &&
        /rate.?limit|usage limit|429|hit your .*limit|out of (extra usage|credits)/i.test(
          `${d.result ?? ''} ${d.subtype ?? ''}`,
        )
      )
        out.push({ kind: 'error', message: String(d.result ?? 'rate limited'), status: 429 });
      out.push({
        kind: 'result',
        ok,
        text: String(d.result ?? d.subtype ?? ''),
        costUsd: typeof d.total_cost_usd === 'number' ? d.total_cost_usd : undefined,
        turns: typeof d.num_turns === 'number' ? d.num_turns : undefined,
        ...(typeof d.usage?.output_tokens === 'number' ? { outputTotal: d.usage.output_tokens } : {}),
      });
      break;
    }
  }
  return out;
}

/**
 * Normalizes one line of `codex exec --json`. Verified events: thread.started, turn.started, item.completed
 * (error items), error, turn.failed ("You've hit your usage limit … try again at 5:23 PM"). Item types
 * agent_message, reasoning, command_execution, file_change, mcp_tool_call and turn.completed usage follow
 * the Codex exec JSON format.
 */
export function parseCodexLine(line: string, now = new Date()): StreamEvent[] {
  let d: Record<string, any>;
  try {
    d = JSON.parse(line);
  } catch {
    return [];
  }
  const out: StreamEvent[] = [];
  switch (d.type) {
    case 'thread.started':
      if (d.thread_id) out.push({ kind: 'init', cliSessionId: d.thread_id });
      break;
    case 'item.started':
    case 'item.completed': {
      const it = d.item ?? {};
      const done = d.type === 'item.completed';
      if (it.type === 'agent_message' && done && it.text) out.push({ kind: 'text', text: it.text });
      else if (it.type === 'command_execution') {
        if (!done) out.push({ kind: 'tool', name: 'shell', detail: short(it.command) });
        else
          out.push({
            kind: 'tool_result',
            detail: `${short(it.command, 80)} → exit ${it.exit_code ?? '?'}: ${short(it.aggregated_output, 120)}`,
            isError: typeof it.exit_code === 'number' && it.exit_code !== 0,
          });
      } else if (it.type === 'file_change' && done)
        out.push({ kind: 'tool', name: 'edit', detail: short((it.changes ?? []).map((c: any) => c.path).join(', ')) });
      else if (it.type === 'mcp_tool_call' && done)
        out.push({ kind: 'tool', name: `${it.server}:${it.tool}`, detail: short(it.arguments) });
      else if (it.type === 'web_search' && done)
        out.push({ kind: 'tool', name: 'web_search', detail: short(it.query) });
      else if (it.type === 'error' && done && !/skills context budget/i.test(it.message ?? ''))
        out.push({ kind: 'error', message: String(it.message) });
      break;
    }
    case 'turn.completed': {
      const u = d.usage ?? {};
      const cached = u.cached_input_tokens ?? 0;
      out.push({
        kind: 'usage',
        input: Math.max(0, (u.input_tokens ?? 0) - cached),
        output: u.output_tokens ?? 0,
        cacheRead: cached,
        cacheWrite: 0,
      });
      out.push({ kind: 'turn' });
      out.push({ kind: 'result', ok: true, text: '' });
      break;
    }
    case 'error':
    case 'turn.failed': {
      const message = String(d.message ?? d.error?.message ?? 'Codex error');
      // "Your workspace is out of credits…" (a ChatGPT Business workspace) is a limit too: the task moves to another login.
      const limited = /usage limit|rate limit|too many requests|429|out of credits|refill|hit your .*limit/i.test(
        message,
      );
      if (d.type === 'error') {
        out.push({ kind: 'error', message, status: limited ? 429 : undefined });
        const resetsAt = limited ? parseTryAgainAt(message, now) : null;
        if (resetsAt) out.push({ kind: 'rate_limit', windows: [{ window: '5h', usedPct: 100, resetsAt }] });
      } else out.push({ kind: 'result', ok: false, text: message });
      break;
    }
  }
  return out;
}

/**
 * A "summary" that is really the CLI's limit or billing notice ("You've hit your usage limit…"): it says nothing
 * about the work, so a session that continues the task must not take it as the last summary.
 */
export const isLimitNotice = (text: string | null | undefined): boolean =>
  !!text &&
  text.length < 600 &&
  /usage limit|rate.?limit|too many requests|out of (credits|extra usage)|hit your .*limit|purchase more credits|try again at/i.test(
    text,
  );
