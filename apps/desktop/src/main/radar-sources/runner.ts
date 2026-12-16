/**
 * Runs the radar: collection (zero tokens) then the Scout (non-interactive, digest only), or a collection alone
 * ("Fetch now"). One at a time per app process; progress is in run.json so a restart picks it up (`settleAll`).
 */
import { existsSync, mkdirSync, readdirSync, renameSync } from 'node:fs';
import { join } from 'node:path';
import { collect, type RadarAnalysis, readAnalysis } from './collect';
import { createHttp, type HttpCache } from './http';
import { RADAR_SOURCES } from './registry';
import { type RunState, readRunState, type ScoutDeps, settle, startAttempt, writeRunState } from './scout';
import type { Http } from './types';

export interface RunnerDeps {
  /** <SHIPWRIGHT_HOME>/radar */
  dir: string;
  /** Source ids switched on now. */
  on: () => string[];
  secret: (name: string) => string | null;
  cache?: HttpCache | null;
  /** Starts the Scout session (role, routing) and returns its id. */
  startSession: (o: { cwd: string; prompt: string; task: string }) => string;
  /** Marks a session non-interactive (the doctor leaves it alone). */
  markNonInteractive: (id: string) => void;
  session: ScoutDeps['session'];
  today: () => string;
  now?: () => Date;
  http?: Http;
}

export interface RadarActivity {
  phase: 'collecting' | 'scouting';
  date: string;
  startedAt: string;
  sessionId: string | null;
  /** 1 = first attempt, 2 = the retry. */
  attempt: number;
}

export function createRadarRunner(d: RunnerDeps) {
  const now = d.now ?? (() => new Date());
  const http = d.http ?? createHttp({ cache: d.cache });
  let busy: { date: string; startedAt: string } | null = null;

  const scoutDeps: ScoutDeps = {
    dir: d.dir,
    now,
    session: d.session,
    start: ({ cwd, prompt, task }) => {
      const id = d.startSession({ cwd, prompt, task });
      d.markNonInteractive(id);
      return id;
    },
  };

  const collectFor = (date: string, only?: string): Promise<RadarAnalysis> =>
    collect({ dir: d.dir, date, on: d.on(), http, secret: d.secret, now: now(), ...(only ? { only } : {}) });

  /** Date folders, newest first. */
  const days = () =>
    existsSync(d.dir)
      ? readdirSync(d.dir)
          .filter((x) => /^\d{4}-\d{2}-\d{2}$/.test(x))
          .sort()
          .reverse()
      : [];
  /** Dates with a run.json, newest first. */
  const runDays = () => days().filter((x) => existsSync(join(d.dir, x, 'run.json')));

  /** Moves every scouting run on (after a session change or a restart). */
  const settleAll = () => {
    for (const date of runDays().slice(0, 3)) settle(scoutDeps, date);
  };

  const activity = (): RadarActivity | null => {
    if (busy) return { phase: 'collecting', date: busy.date, startedAt: busy.startedAt, sessionId: null, attempt: 0 };
    for (const date of runDays().slice(0, 3)) {
      const st = settle(scoutDeps, date);
      const cur = st?.attempts.at(-1);
      if (st?.phase === 'scouting' && cur)
        return {
          phase: 'scouting',
          date,
          startedAt: cur.startedAt,
          sessionId: cur.sessionId,
          attempt: st.attempts.length,
        };
    }
    return null;
  };

  /** Collection, then the Scout. Returns at once; the work goes on in the background. */
  const start = (trigger: RunState['trigger']): { date: string } => {
    if (activity()) throw new Error('A radar run is already going');
    const date = d.today();
    const day = join(d.dir, date);
    mkdirSync(day, { recursive: true });
    // A second run the same day must not count the first run's ideas as its own.
    if (existsSync(join(day, 'ideas.json'))) renameSync(join(day, 'ideas.json'), join(day, 'ideas.prev.json'));
    const startedAt = now().toISOString();
    const st: RunState = {
      date,
      phase: 'collecting',
      trigger,
      startedAt,
      finishedAt: null,
      reason: null,
      attempts: [],
    };
    writeRunState(d.dir, st);
    busy = { date, startedAt };
    void collectFor(date)
      .then((a) => {
        busy = null;
        if (a.total === 0) {
          const failed = a.sources
            .filter((s) => s.state === 'error')
            .map((s) => `${s.label}: ${s.errors[0] ?? 'failed'}`);
          writeRunState(d.dir, {
            ...st,
            phase: 'failed',
            finishedAt: now().toISOString(),
            reason: `No source returned anything, so the Scout was not started${failed.length ? ` (${failed.join('; ')})` : ' (all sources off or offline)'}.`,
          });
          return;
        }
        startAttempt(scoutDeps, st, 'full');
      })
      .catch((e) => {
        busy = null;
        writeRunState(d.dir, {
          ...st,
          phase: 'failed',
          finishedAt: now().toISOString(),
          reason: `Collection failed: ${(e as Error).message}`,
        });
      });
    return { date };
  };

  /** Collection only (no tokens), for one source or all. */
  const fetchNow = (only?: string): { date: string } => {
    if (activity()) throw new Error('A radar run is already going');
    if (only && !RADAR_SOURCES.some((s) => s.id === only)) throw new Error(`Unknown source ${only}`);
    const date = d.today();
    mkdirSync(join(d.dir, date), { recursive: true });
    const startedAt = now().toISOString();
    if (!readRunState(d.dir, date))
      writeRunState(d.dir, {
        date,
        phase: 'collecting',
        trigger: 'fetch',
        startedAt,
        finishedAt: null,
        reason: null,
        attempts: [],
      });
    busy = { date, startedAt };
    const done = (reason: string | null) => {
      busy = null;
      const st = readRunState(d.dir, date);
      if (st?.phase === 'collecting')
        writeRunState(d.dir, { ...st, phase: 'collected', finishedAt: now().toISOString(), reason });
    };
    void collectFor(date, only)
      .then(() => done(null))
      .catch((e) => done(`Collection failed: ${(e as Error).message}`));
    return { date };
  };

  /** The newest collection (for the source list's status and counts). */
  const latestAnalysis = (): RadarAnalysis | null => {
    for (const date of days().slice(0, 14)) {
      const a = readAnalysis(d.dir, date);
      if (a) return a;
    }
    return null;
  };

  return { start, fetchNow, activity, settleAll, settle: (date: string) => settle(scoutDeps, date), latestAnalysis };
}

export type RadarRunner = ReturnType<typeof createRadarRunner>;
