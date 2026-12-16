import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import type { UsageWindow } from '@shipwright/shared';

export interface WindowReading {
  window: UsageWindow;
  usedPct: number;
  resetsAt: string | null;
}

const epoch = (s: unknown): string | null => (typeof s === 'number' && s > 0 ? new Date(s * 1000).toISOString() : null);

/**
 * Claude Code emits `{"type":"rate_limit_event","rate_limit_info":{…,"unifiedWindows":{"five_hour":{"utilization":0.72,
 * "resetsAt":…},"seven_day":{…}}}}` in stream-json (verified with claude 2.1.340). Utilization is 0..1.
 */
export function claudeWindows(info: unknown): WindowReading[] {
  const i = (info ?? {}) as Record<string, unknown>;
  const out: WindowReading[] = [];
  const w = (i.unifiedWindows ?? {}) as Record<string, { utilization?: number; resetsAt?: number }>;
  const map: Record<string, UsageWindow> = {
    five_hour: '5h',
    seven_day: '7d',
    seven_day_opus: '7d_opus',
    seven_day_sonnet: '7d_sonnet',
  };
  for (const [k, v] of Object.entries(w)) {
    const window = map[k];
    if (window && typeof v?.utilization === 'number')
      out.push({ window, usedPct: Math.round(v.utilization * 1000) / 10, resetsAt: epoch(v.resetsAt) });
  }
  if (!out.length && typeof i.utilization === 'number' && typeof i.rateLimitType === 'string') {
    const window = map[i.rateLimitType];
    if (window) out.push({ window, usedPct: Math.round(i.utilization * 1000) / 10, resetsAt: epoch(i.resetsAt) });
  }
  return out;
}

/** Codex `rate_limits` from a token_count event: primary = 300-minute window, secondary = 10,080-minute (weekly). */
export function codexWindows(rateLimits: unknown): WindowReading[] {
  const r = (rateLimits ?? {}) as Record<
    string,
    { used_percent?: number; window_minutes?: number; resets_at?: number }
  >;
  const out: WindowReading[] = [];
  for (const k of ['primary', 'secondary']) {
    const v = r[k];
    if (!v || typeof v.used_percent !== 'number') continue;
    const window: UsageWindow = (v.window_minutes ?? 0) >= 10_000 ? '7d' : '5h';
    out.push({ window, usedPct: v.used_percent, resetsAt: epoch(v.resets_at) });
  }
  return out;
}

/** Latest `rate_limits` in a Codex rollout file (`$CODEX_HOME/sessions/YYYY/MM/DD/rollout-…-<thread>.jsonl`). */
export function codexWindowsFromRollout(text: string): WindowReading[] {
  let last: WindowReading[] = [];
  for (const line of text.split('\n')) {
    if (!line.includes('"rate_limits"')) continue;
    try {
      const d = JSON.parse(line);
      const w = codexWindows(d?.payload?.rate_limits ?? d?.rate_limits);
      if (w.length) last = w;
    } catch {
      /* partial line */
    }
  }
  return last;
}

/** Finds the newest rollout file in a CODEX_HOME (optionally for one thread id). */
export function newestRollout(codexHome: string, threadId?: string): string | undefined {
  const root = join(codexHome, 'sessions');
  if (!existsSync(root)) return undefined;
  const files: { p: string; t: number }[] = [];
  const walk = (dir: string, depth: number) => {
    for (const name of readdirSync(dir)) {
      const p = join(dir, name);
      if (depth < 3) {
        try {
          if (statSync(p).isDirectory()) walk(p, depth + 1);
        } catch {
          /* vanished */
        }
      } else if (name.endsWith('.jsonl') && (!threadId || name.includes(threadId))) {
        files.push({ p, t: statSync(p).mtimeMs });
      }
    }
  };
  walk(root, 0);
  return files.sort((a, b) => b.t - a.t)[0]?.p;
}

/** Reads the current Codex plan windows for an account. */
export function readCodexUsage(codexHome: string, threadId?: string): WindowReading[] {
  const f = newestRollout(codexHome, threadId);
  if (!f) return [];
  try {
    return codexWindowsFromRollout(readFileSync(f, 'utf8'));
  } catch {
    return [];
  }
}

/**
 * Codex reports a hit limit as text: "…try again at 5:23 PM." Returns the next occurrence of that local time.
 */
export function parseTryAgainAt(message: string, now = new Date()): string | null {
  const m = /try again at (\d{1,2}):(\d{2})\s*(AM|PM)?/i.exec(message);
  if (!m) return null;
  let h = Number(m[1]);
  const min = Number(m[2]);
  const ap = m[3]?.toUpperCase();
  if (ap === 'PM' && h < 12) h += 12;
  if (ap === 'AM' && h === 12) h = 0;
  const d = new Date(now);
  d.setHours(h, min, 0, 0);
  if (d.getTime() <= now.getTime()) d.setDate(d.getDate() + 1);
  return d.toISOString();
}
