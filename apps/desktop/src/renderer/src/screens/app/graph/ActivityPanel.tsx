import { ChevronDown, Crosshair, FileCode2, FileText } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Panel, Select, Switch } from '../../../components/ui';
import { cx } from '../../../lib/format';
import type { ActivityEvent } from './live';
import { type GraphSession, READ_COLOR, shortId, TEAM_HEX, WORKING_STATES, WROTE_COLOR } from './model';

const SHOWN = 30;

const ago = (at: number, now: number): string => {
  const s = Math.max(0, Math.round((now - at) / 1000));
  if (s < 5) return 'now';
  if (s < 60) return `${s}s ago`;
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  return `${Math.floor(s / 3600)}h ago`;
};

const STATE_WORD: Record<string, string> = {
  queued: 'queued',
  starting: 'starting',
  running: 'running',
  pausing: 'pausing',
  paused: 'paused',
  waiting: 'waiting for you',
  blocked: 'blocked',
  stopped: 'stopped',
  ended: 'finished',
  failed: 'failed',
  interrupted: 'interrupted',
};

/**
 * The live strip beside the graph: who is working now, the last file touches and state changes (newest first),
 * a "Follow activity" switch and a per-session filter. Fixed height, so streaming rows never move the layout.
 */
export function ActivityPanel({
  events,
  sessions,
  roles,
  status,
  follow,
  onFollow,
  filter,
  onFilter,
  onPick,
}: {
  events: ActivityEvent[];
  sessions: GraphSession[];
  roles: Map<string, { label: string; team: string }>;
  status: string;
  follow: boolean;
  onFollow: (v: boolean) => void;
  filter: string | null;
  onFilter: (id: string | null) => void;
  onPick: (e: ActivityEvent) => void;
}) {
  const [open, setOpen] = useState(true);
  const [now, setNow] = useState(() => Date.now());
  const ticking = open && events.length > 0;
  useEffect(() => {
    if (!ticking) return;
    setNow(Date.now());
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [ticking]);

  const working = sessions.filter((s) => WORKING_STATES.has(s.state));
  const label = (role: string) => roles.get(role)?.label ?? role;
  const colorOf = (role: string) => TEAM_HEX[roles.get(role)?.team ?? 'rivet'] ?? TEAM_HEX.rivet;

  // Filter options: sessions in the graph plus any seen only in the stream.
  const options = new Map<string, string>();
  for (const s of sessions) options.set(s.id, `${label(s.role)} · ${shortId(s.id)}`);
  for (const e of events)
    if (!options.has(e.sessionId)) options.set(e.sessionId, `${label(e.role)} · ${shortId(e.sessionId)}`);
  const rows = (filter ? events.filter((e) => e.sessionId === filter) : events).slice(0, SHOWN);
  const offline = status === 'error';

  return (
    <Panel>
      <button
        type="button"
        onClick={() => setOpen(!open)}
        aria-expanded={open}
        className="flex w-full items-center gap-2 px-4 py-3 text-left hover:bg-bg"
      >
        <span className="relative flex size-2 shrink-0">
          {working.length > 0 && !offline && (
            <span className="absolute inline-flex size-full rounded-full bg-qa opacity-60 motion-safe:animate-ping" />
          )}
          <span
            className={cx(
              'relative inline-flex size-2 rounded-full',
              offline ? 'bg-dev' : working.length ? 'bg-qa' : 'bg-border-strong',
            )}
          />
        </span>
        <span className="min-w-0 flex-1 truncate text-sm font-semibold text-ink">
          Live ·{' '}
          {offline
            ? 'reconnecting…'
            : working.length
              ? `${working.length} agent${working.length === 1 ? '' : 's'} working`
              : 'no agents working'}
        </span>
        <ChevronDown size={14} className={cx('shrink-0 text-ink-3 transition-transform', !open && '-rotate-90')} />
      </button>
      {open && (
        <>
          {working.length > 0 && (
            <div className="flex flex-wrap gap-1.5 px-4 pb-2.5">
              {working.map((s) => (
                <span
                  key={s.id}
                  className="inline-flex max-w-full items-center gap-1.5 rounded-[10px] border border-border px-2 py-0.5 text-2xs text-ink-2"
                  title={s.id}
                >
                  <span className="size-1.5 shrink-0 rounded-full" style={{ background: colorOf(s.role) }} />
                  <span className="truncate">{label(s.role)}</span>
                  <span className="font-mono text-ink-3">{shortId(s.id)}</span>
                </span>
              ))}
            </div>
          )}
          <div className="flex flex-wrap items-center gap-x-3 gap-y-2 border-y border-border px-4 py-2">
            <span className="flex items-center gap-2">
              <Switch checked={follow} onChange={onFollow} label="Follow activity" />
              <span className="flex items-center gap-1 text-xs text-ink-2">
                <Crosshair size={11} /> Follow activity
              </span>
            </span>
            <span className="flex-1" />
            <Select
              size="xs"
              wrapClassName="min-w-0 max-w-full"
              value={filter ?? ''}
              onChange={(e) => onFilter(e.target.value || null)}
              aria-label="Filter by session"
            >
              <option value="">All sessions</option>
              {[...options].map(([id, text]) => (
                <option key={id} value={id}>
                  {text}
                </option>
              ))}
            </Select>
          </div>
          <div className="h-[232px] overflow-y-auto py-1" aria-live="polite">
            {rows.length === 0 ? (
              <div className="flex h-full flex-col items-center justify-center gap-1 px-6 text-center">
                <span className="text-sm text-ink-2">Waiting for agents…</span>
                <span className="text-xs text-ink-3">
                  Files an agent reads or writes light up here and in the graph as it happens.
                </span>
              </div>
            ) : (
              rows.map((e) => {
                const fresh = now - e.at < 2500;
                const Icon = e.path?.endsWith('.md') ? FileText : FileCode2;
                return (
                  <button
                    key={e.key}
                    type="button"
                    onClick={() => onPick(e)}
                    title={e.path ?? e.sessionId}
                    className={cx(
                      'flex w-full min-w-0 items-center gap-2 px-4 py-[5px] text-left transition-colors duration-1000 hover:bg-bg',
                      fresh && 'bg-plan-soft',
                    )}
                  >
                    <span className="size-1.5 shrink-0 rounded-full" style={{ background: colorOf(e.role) }} />
                    <span className="min-w-0 flex-1 truncate text-xs text-ink-2">
                      <span className="font-medium text-ink">{label(e.role)}</span>
                      {' · '}
                      {e.type === 'touch' ? (
                        <>
                          <span style={{ color: e.kind === 'wrote' ? WROTE_COLOR : READ_COLOR }}>{e.kind}</span>{' '}
                          <Icon size={10} className="inline align-[-1px] text-ink-3" />{' '}
                          <span className="font-mono">{e.path}</span>
                          {!e.known && <span className="text-ink-3"> (new)</span>}
                        </>
                      ) : (
                        <span className={cx(e.state === 'failed' && 'text-dev')}>
                          {STATE_WORD[e.state ?? ''] ?? e.state}
                        </span>
                      )}
                    </span>
                    {e.count > 1 && <span className="shrink-0 font-mono text-2xs text-ink-3">×{e.count}</span>}
                    <span className="shrink-0 font-mono text-2xs text-ink-3">{ago(e.at, now)}</span>
                  </button>
                );
              })
            )}
          </div>
        </>
      )}
    </Panel>
  );
}
