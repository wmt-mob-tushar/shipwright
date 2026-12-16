/**
 * The Scout step of a radar run, as a non-interactive task: the model gets the collection's digest (≤4k tokens)
 * and must write ./ideas.json; it is never asked to browse and never expected to ask. The session doctor's
 * "ended with a question" rule is turned off for these sessions (`session.<id>.nonInteractive`): instead, a run
 * that ends without a valid ideas.json is retried once with the digest only, then marked failed with the reason.
 * The run's progress lives in <radar>/<date>/run.json.
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { asksUser } from '../doctor';

export type RunPhase = 'collecting' | 'collected' | 'scouting' | 'done' | 'failed';

export interface ScoutAttempt {
  sessionId: string;
  kind: 'full' | 'digest-only';
  startedAt: string;
  /** Why it did not produce ideas.json (null while running or when it did). */
  outcome: string | null;
}

export interface RunState {
  date: string;
  phase: RunPhase;
  trigger: 'schedule' | 'manual' | 'fetch';
  startedAt: string;
  finishedAt: string | null;
  /** Why the run failed, or what it noted (e.g. "no ideas: sources thin"). */
  reason: string | null;
  attempts: ScoutAttempt[];
}

export const MAX_SCOUT_ATTEMPTS = 2;
const SETTLED = ['ended', 'failed', 'stopped'];

export const runPath = (dir: string, date: string) => join(dir, date, 'run.json');

export function readRunState(dir: string, date: string): RunState | null {
  try {
    const r = JSON.parse(readFileSync(runPath(dir, date), 'utf8')) as RunState;
    return r && typeof r.phase === 'string' ? { ...r, attempts: Array.isArray(r.attempts) ? r.attempts : [] } : null;
  } catch {
    return null;
  }
}

export const writeRunState = (dir: string, st: RunState) =>
  writeFileSync(runPath(dir, st.date), JSON.stringify(st, null, 1));

const IDEAS_SHAPE = {
  ideas: [
    {
      title: 'Short name of the app (≤ 60 characters)',
      summary: 'Who has the problem and what the app does, 1-2 sentences.',
      clusters: ['c1'],
      why: 'The evidence in one line (counts, a quote), from the digest.',
      links: [{ label: 'r/AppIdeas thread', url: 'https://… (copied from the digest)' }],
      note: null,
    },
  ],
  sourcesNote: 'Which sources failed or were thin, or null.',
};

const RULES = [
  'NON-INTERACTIVE TASK. Nobody reads your messages until it is finished and nobody will answer a question.',
  '- Never ask anything, never wait for a confirmation, never end with a question.',
  '- Do not restate or summarise this task and do not write a plan or status report (no "Objective / Work State / Next Move").',
  '- Do not browse: everything you may use is in the digest below.',
  '- Your only deliverable is the file ./ideas.json in the current folder. Write it now with your file-writing tool, then reply with exactly one line: "Wrote ideas.json with N ideas."',
  '- If a source failed or needs a key, say so in "sourcesNote" and carry on with the rest. If the digest is thin, write the ideas it supports; an empty "ideas" list with the reason in "sourcesNote" is a valid result.',
];

const SHAPE_RULES = [
  'ideas.json shape (JSON, no comments):',
  JSON.stringify(IDEAS_SHAPE),
  'At most 10 ideas, best first. Each idea is a mobile app someone could build, rests on one or more cluster ids from the digest ("clusters"), and every link is a URL copied from the digest. Do not invent numbers or URLs: scores come from the clusters.',
];

/** The first attempt: the full task with the digest. */
export function scoutPrompt(date: string, digest: string): string {
  return [
    `Ideas radar, ${date}. Turn today's collected signals into a shortlist of mobile app ideas people would pay for.`,
    ...RULES,
    ...SHAPE_RULES,
    '--- DIGEST ---',
    digest,
    '--- END OF DIGEST ---',
    'Now write ./ideas.json.',
  ].join('\n');
}

/** The retry: the digest and the file, nothing else. */
export function retryPrompt(date: string, digest: string, why: string): string {
  return [
    `The previous attempt for ${date} ended without a valid ./ideas.json (${why}). Write ./ideas.json now from the digest below. Do not ask, do not explain, do not browse.`,
    ...SHAPE_RULES,
    '--- DIGEST ---',
    digest,
    '--- END OF DIGEST ---',
    'Write ./ideas.json now, then reply "Wrote ideas.json with N ideas."',
  ].join('\n');
}

/** Whether the Scout produced a usable ideas.json; the reason when not. */
export function checkIdeas(
  dir: string,
  date: string,
): { ok: boolean; count: number; note: string | null; reason: string | null } {
  const p = join(dir, date, 'ideas.json');
  if (!existsSync(p)) return { ok: false, count: 0, note: null, reason: 'ended without writing ideas.json' };
  try {
    const raw = JSON.parse(readFileSync(p, 'utf8')) as { ideas?: unknown; sourcesNote?: unknown };
    if (!Array.isArray(raw.ideas)) return { ok: false, count: 0, note: null, reason: 'ideas.json has no "ideas" list' };
    return {
      ok: true,
      count: raw.ideas.length,
      note: typeof raw.sourcesNote === 'string' && raw.sourcesNote ? raw.sourcesNote : null,
      reason: null,
    };
  } catch {
    return { ok: false, count: 0, note: null, reason: 'ideas.json is not valid JSON' };
  }
}

export interface ScoutDeps {
  /** <SHIPWRIGHT_HOME>/radar */
  dir: string;
  /** Starts a session in <dir>/<date> and returns its id (throws when no account can run it). */
  start: (o: { date: string; cwd: string; prompt: string; task: string }) => string;
  /** State and final text of a session. */
  session: (id: string) => { state: string; finalText: string } | null;
  now?: () => Date;
}

const readDigest = (dir: string, date: string) => {
  try {
    return readFileSync(join(dir, date, 'digest.md'), 'utf8').trim();
  } catch {
    return '';
  }
};

/** Starts a Scout attempt and records it; a start that fails marks the run failed. */
export function startAttempt(deps: ScoutDeps, st: RunState, kind: ScoutAttempt['kind'], why = ''): RunState {
  const now = (deps.now ?? (() => new Date()))();
  const digest = readDigest(deps.dir, st.date);
  const prompt = kind === 'full' ? scoutPrompt(st.date, digest) : retryPrompt(st.date, digest, why);
  try {
    const sessionId = deps.start({
      date: st.date,
      cwd: join(deps.dir, st.date),
      prompt,
      task: `Ideas radar · Scout ${kind === 'full' ? 'run' : 'retry'} ${st.date}`,
    });
    const next: RunState = {
      ...st,
      phase: 'scouting',
      attempts: [...st.attempts, { sessionId, kind, startedAt: now.toISOString(), outcome: null }],
    };
    writeRunState(deps.dir, next);
    return next;
  } catch (e) {
    const next: RunState = {
      ...st,
      phase: 'failed',
      finishedAt: now.toISOString(),
      reason: `The Scout could not start: ${(e as Error).message}`,
    };
    writeRunState(deps.dir, next);
    return next;
  }
}

/** Why a settled attempt produced nothing, in words for the screen. */
export function attemptReason(state: string, finalText: string, check: ReturnType<typeof checkIdeas>): string {
  const tail = finalText
    .replace(/[#*`]+/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(-140);
  if (state === 'failed') return `the session failed${tail ? `: ${tail}` : ''}`;
  if (state === 'stopped') return 'the session was stopped';
  if (asksUser(finalText)) return `it ended asking a question instead of writing ideas.json ("${tail}")`;
  return check.reason ?? 'no ideas.json';
}

/**
 * Moves a scouting run on once its current attempt has settled: ideas.json → done; otherwise one retry with the
 * digest only; after that → failed with the reasons. Idempotent (safe from every session change and every read).
 */
export function settle(deps: ScoutDeps, date: string): RunState | null {
  const st = readRunState(deps.dir, date);
  if (st?.phase !== 'scouting') return st;
  const cur = st.attempts.at(-1);
  if (!cur) return st;
  const s = deps.session(cur.sessionId);
  if (s && !SETTLED.includes(s.state)) return st;
  const now = (deps.now ?? (() => new Date()))();
  const check = checkIdeas(deps.dir, date);
  if (check.ok) {
    const next: RunState = {
      ...st,
      phase: 'done',
      finishedAt: now.toISOString(),
      reason: check.count === 0 ? `The Scout found no ideas${check.note ? `: ${check.note}` : ''}` : check.note,
    };
    writeRunState(deps.dir, next);
    return next;
  }
  const why = s ? attemptReason(s.state, s.finalText, check) : 'the session is gone';
  const attempts = st.attempts.map((a, i) => (i === st.attempts.length - 1 ? { ...a, outcome: why } : a));
  const marked: RunState = { ...st, attempts };
  if (attempts.length < MAX_SCOUT_ATTEMPTS) return startAttempt(deps, marked, 'digest-only', why);
  const next: RunState = {
    ...marked,
    phase: 'failed',
    finishedAt: now.toISOString(),
    reason: `The Scout wrote no ideas.json after ${attempts.length} attempts: ${attempts.map((a, i) => `${i + 1}) ${a.outcome}`).join('; ')}`,
  };
  writeRunState(deps.dir, next);
  return next;
}
