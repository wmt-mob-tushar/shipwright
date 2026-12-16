import { useQueryClient } from '@tanstack/react-query';
import { useSubscription } from '@trpc/tanstack-react-query';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useTRPC } from '../../../lib/trpc';
import type { LiveSession, LiveTouch, LoadedGraph } from './model';

/** One row of the live activity panel (repeats of the same touch fold into one row with a count). */
export interface ActivityEvent {
  key: number;
  type: 'touch' | 'session';
  sessionId: string;
  role: string;
  at: number;
  path?: string;
  kind?: 'read' | 'wrote';
  known?: boolean;
  state?: string;
  count: number;
}

type Raw =
  | { type: 'touch'; sessionId: string; role: string; path: string; kind: 'read' | 'wrote'; known: boolean; at: string }
  | { type: 'session'; sessionId: string; role: string; state: string; at: string };

const MAX_EVENTS = 80;
const MAX_TOUCHES = 800;
/** Batch the stream so a burst of tool lines is one render and one layout nudge. */
const FLUSH_MS = 220;
const TERMINAL = new Set(['ended', 'failed', 'stopped', 'interrupted']);

const ms = (iso: string): number => {
  const t = Date.parse(iso);
  return Number.isNaN(t) ? Date.now() : t;
};

/**
 * Streams `vault.onActivity` for one app: the latest state of each session, every file touch, and a short
 * newest-first event log. Refetches the graph (debounced) when the stream shows something the graph doesn't
 * know yet: a new session, a file outside the index, or a written note whose links may have changed.
 */
export function useLiveActivity(appId: string, data: LoadedGraph, onTouches: (touches: LiveTouch[]) => void) {
  const trpc = useTRPC();
  const qc = useQueryClient();
  const [sessions, setSessions] = useState<Map<string, LiveSession>>(() => new Map());
  const [touches, setTouches] = useState<LiveTouch[]>([]);
  const [events, setEvents] = useState<ActivityEvent[]>([]);
  const [now, setNow] = useState(() => Date.now());

  const buffer = useRef<Raw[]>([]);
  const flushTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const refetch = useRef<{ timer: ReturnType<typeof setTimeout>; due: number } | null>(null);
  const seq = useRef(0);
  const latest = useRef({ data, onTouches });
  latest.current = { data, onTouches };

  /** Refetch the graph within `delay` ms; a pending earlier refetch is kept, so a busy stream still refetches. */
  const schedule = useCallback(
    (delay: number) => {
      const due = Date.now() + delay;
      if (refetch.current && refetch.current.due <= due) return;
      if (refetch.current) clearTimeout(refetch.current.timer);
      refetch.current = {
        due,
        timer: setTimeout(() => {
          refetch.current = null;
          void qc.invalidateQueries(trpc.vault.pathFilter());
        }, delay),
      };
    },
    [qc, trpc],
  );

  const flush = useCallback(() => {
    flushTimer.current = null;
    const batch = buffer.current;
    buffer.current = [];
    if (!batch.length) return;
    const { data: g, onTouches: cb } = latest.current;
    const known = new Set(g.sessions.map((s) => s.id));
    const notes = new Set(g.notes.map((n) => n.id));

    const states = batch.filter((e) => e.type === 'session');
    const fresh: LiveTouch[] = [];
    for (const e of batch)
      if (e.type === 'touch')
        fresh.push({ sessionId: e.sessionId, role: e.role, path: e.path, kind: e.kind, known: e.known, at: ms(e.at) });

    if (states.length)
      setSessions((prev) => {
        const next = new Map(prev);
        for (const e of states) next.set(e.sessionId, { id: e.sessionId, role: e.role, state: e.state, at: ms(e.at) });
        return next;
      });
    if (fresh.length) setTouches((prev) => [...prev, ...fresh].slice(-MAX_TOUCHES));

    setEvents((prev) => {
      let list = prev;
      for (const e of batch) {
        const at = ms(e.at);
        const head = list[0];
        const same =
          head &&
          head.type === e.type &&
          head.sessionId === e.sessionId &&
          (e.type === 'touch' ? head.path === e.path && head.kind === e.kind : head.state === e.state);
        if (same && at - head.at < 30_000) {
          list = [{ ...head, at, count: head.count + 1 }, ...list.slice(1)];
          continue;
        }
        seq.current += 1;
        const row: ActivityEvent =
          e.type === 'touch'
            ? {
                key: seq.current,
                type: 'touch',
                sessionId: e.sessionId,
                role: e.role,
                at,
                count: 1,
                path: e.path,
                kind: e.kind,
                known: e.known,
              }
            : { key: seq.current, type: 'session', sessionId: e.sessionId, role: e.role, at, count: 1, state: e.state };
        list = [row, ...list];
      }
      return list.slice(0, MAX_EVENTS);
    });

    for (const e of states) {
      if (!known.has(e.sessionId)) schedule(600);
      else if (TERMINAL.has(e.state)) schedule(1500);
    }
    for (const t of fresh) {
      if (!t.known || !notes.has(t.path) || !known.has(t.sessionId)) schedule(2000);
      else if (t.kind === 'wrote' && t.path.endsWith('.md')) schedule(2500);
    }
    if (fresh.length) cb(fresh);
    setNow(Date.now());
  }, [schedule]);

  const sub = useSubscription(
    trpc.vault.onActivity.subscriptionOptions(
      { appId },
      {
        onData: (e) => {
          buffer.current.push(e as Raw);
          if (!flushTimer.current) flushTimer.current = setTimeout(flush, FLUSH_MS);
        },
      },
    ),
  );

  // A slow clock so temp nodes expire and "12s ago" style labels in the graph stay honest.
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(t);
  }, []);

  useEffect(
    () => () => {
      if (flushTimer.current) clearTimeout(flushTimer.current);
      if (refetch.current) clearTimeout(refetch.current.timer);
    },
    [],
  );

  return { sessions, touches, events, now, status: sub.status };
}
