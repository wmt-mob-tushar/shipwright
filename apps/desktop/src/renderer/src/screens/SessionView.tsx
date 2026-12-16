import { useQuery } from '@tanstack/react-query';
import { useParams } from '@tanstack/react-router';
import { ArrowLeft, Gauge, GitFork, PanelRightClose, PanelRightOpen, Pause, Play, Square } from 'lucide-react';
import { type ReactNode, useEffect, useState } from 'react';
import { LiveLog } from '../components/LiveLog';
import {
  ChangeModelMenu,
  RESUMABLE,
  SessionRail,
  StateDot,
  shortId,
  stateOf,
  useNow,
  useSessionActions,
} from '../components/SessionDetail';
import { SessionFiles, SessionTerminal, useSessionLines } from '../components/SessionPanels';
import { useSessionNav } from '../components/SessionTabs';
import { Avatar, Button, Panel, Tag } from '../components/ui';
import { cx, fmtTokens } from '../lib/format';
import { fileTouches, shellRuns } from '../lib/sessionLog';
import { closeSessionTab, lastListOf, openSessionTab, scopeKey } from '../lib/sessionTabs';
import { useTRPC } from '../lib/trpc';
import { AgentsHeader, AppChip, EmptyLine, Seg } from './AgentsBoard';

type Pane = 'log' | 'terminal' | 'files';

/** Rail open or closed for this run: open by default on wide windows (≥1440px), then whatever the user picked. */
let railChoice: boolean | null = null;
const railDefault = () => railChoice ?? window.matchMedia('(min-width: 1440px)').matches;

/** 75s → "1m 15s", 4000s → "1h 06m". */
function dur(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  if (s < 60) return `${s}s`;
  if (s < 3600) return `${Math.floor(s / 60)}m ${String(s % 60).padStart(2, '0')}s`;
  return `${Math.floor(s / 3600)}h ${String(Math.floor((s % 3600) / 60)).padStart(2, '0')}m`;
}

/**
 * One session, full width: /agents/session/$sessionId or /apps/$appId/agents/session/$sessionId (`appId`, under the
 * app's header). A compact header strip with the figures and actions, then Log · Terminal · Files filling the window,
 * and a collapsible right rail (lineage, command, context pack, result). Opening it adds it to the session tabs; Esc
 * goes back to the list it came from.
 */
export function SessionView({ appId: scope }: { appId?: string }) {
  const { sessionId: id } = useParams({ strict: false }) as { sessionId: string };
  const trpc = useTRPC();
  const { data, error } = useQuery({
    ...trpc.sessions.get.queryOptions({ id }),
    refetchInterval: (q) => (q.state.data?.live ? 2000 : 5000),
    retry: false,
  });
  const { data: roles = [] } = useQuery(trpc.routing.roles.queryOptions());
  const { data: models = [] } = useQuery(trpc.routing.models.queryOptions());
  const { data: apps = [] } = useQuery(trpc.apps.list.queryOptions());
  const act = useSessionActions();
  const now = useNow(1000);
  const { toSession, toList } = useSessionNav(scope);
  const [pane, setPane] = useState<Pane>('log');
  const [rail, setRail] = useState(railDefault);
  const scopeId = scopeKey(scope);

  useEffect(() => openSessionTab(scopeId, id), [scopeId, id]);

  // Esc goes back to the list, unless a dialog, menu or field has it.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented) return;
      const t = e.target as HTMLElement | null;
      if (t?.closest('input, textarea, select, [contenteditable="true"]')) return;
      if (document.querySelector('[role="dialog"], [aria-expanded="true"]')) return;
      toList(lastListOf(scopeId));
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [toList, scopeId]);

  const toggleRail = () =>
    setRail((v) => {
      railChoice = !v;
      return !v;
    });

  const frame = (body: ReactNode) => (
    <div className="flex h-[calc(100vh_-_104px)] min-h-[620px] flex-col gap-4">
      <AgentsHeader appId={scope} />
      {body}
    </div>
  );

  if (error)
    return frame(
      <Panel>
        <EmptyLine
          action={
            <Button
              onClick={() => {
                const next = closeSessionTab(scopeId, id);
                if (next) toSession(next);
                else toList('board');
              }}
            >
              Close this tab
            </Button>
          }
        >
          Session {shortId(id)} no longer exists.
        </EmptyLine>
      </Panel>,
    );
  if (!data)
    return frame(
      <div className="flex items-center gap-3 px-1 text-sm text-ink-3">
        <Button size="sm" onClick={() => toList(lastListOf(scopeId))}>
          <ArrowLeft size={13} /> Back
        </Button>
        Loading…
      </div>,
    );

  const s = data.session;
  const role = roles.find((r) => r.role === s.role);
  const model = models.find((m) => m.id === s.model);
  const app = apps.find((a) => a.id === s.appId);
  const [stateLabel, , stateTone] = stateOf(s.state);
  const total = s.freshTokens + s.cacheReadTokens;
  const capPct = role ? (s.freshTokens / role.capFreshTokens) * 100 : 0;
  const hot = capPct >= 90;
  const canResume = RESUMABLE.includes(s.state) && !!s.cliSessionId;
  const done = ['ended', 'stopped'].includes(s.state);
  const parts = s.task.split(' · ');
  const phase = parts.length > 1 && /^P\d/.test(parts[0] ?? '') ? parts[0] : null;
  const task = phase ? parts.slice(1).join(' · ') : s.task;
  const elapsed = (data.live ? now : Date.parse(s.lastEventAt)) - Date.parse(s.startedAt);

  const stats: [string, ReactNode, string?][] = [
    [
      'State',
      <span key="st" className="flex items-center gap-1.5">
        <StateDot state={s.state} />
        <span className={stateTone}>{stateLabel}</span>
      </span>,
    ],
    ['Model', `${model?.label ?? s.model}${['high', 'xhigh', 'max'].includes(s.effort) ? ` · ${s.effort}` : ''}`],
    ['Account', data.account?.label ?? s.accountId],
    ['Elapsed', dur(elapsed), 'font-mono'],
    ['Turns', role ? `${s.turns} / ${role.capTurns}` : String(s.turns), 'font-mono'],
    [
      'Fresh',
      role ? `${fmtTokens(s.freshTokens)} / ${fmtTokens(role.capFreshTokens)}` : fmtTokens(s.freshTokens),
      cx('font-mono', hot && 'text-research'),
    ],
    ['Session tokens', fmtTokens(total), 'font-mono'],
    ['Cache', total ? `${Math.round((s.cacheReadTokens / total) * 100)}%` : '—', 'font-mono'],
    ['Cost', `$${s.costUsd.toFixed(2)}`, 'font-mono'],
  ];

  return frame(
    <>
      <Panel className="shrink-0 overflow-visible!">
        <div className="flex flex-wrap items-center gap-x-4 gap-y-3 px-4 py-3">
          <div className="flex min-w-[260px] flex-1 items-center gap-3">
            <button
              type="button"
              onClick={() => toList(lastListOf(scopeId))}
              aria-label="Back to the list"
              title="Back to the list (Esc)"
              data-testid="session-back"
              className="flex size-8 shrink-0 items-center justify-center rounded-lg border border-border-strong bg-surface text-ink-2 hover:bg-sunken hover:text-ink"
            >
              <ArrowLeft size={15} />
            </button>
            <Avatar team={role?.team ?? 'rivet'} size={36} />
            <div className="flex min-w-0 flex-col gap-[3px]">
              <div className="flex min-w-0 items-center gap-2">
                <h2 className="m-0 truncate text-[15px] font-semibold text-ink">{role?.label ?? s.role}</h2>
                <span className="shrink-0 font-mono text-xs text-ink-3">{shortId(s.id)}</span>
                {s.lineage !== 'new' && <Tag tone="plan">{s.lineage}</Tag>}
              </div>
              <div className="flex min-w-0 items-center gap-1.5 text-sm text-ink-2">
                {app && <AppChip name={app.name} color={app.color} />}
                {phase && <Tag>{phase}</Tag>}
                <span className="truncate" title={s.task}>
                  {task}
                </span>
              </div>
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <ChangeModelMenu s={s} />
            {data.live ? (
              <Button onClick={() => act.pause.mutate({ id })} disabled={s.state === 'pausing'}>
                <Pause size={14} /> Pause
              </Button>
            ) : (
              <Button onClick={() => act.resume.mutate({ id })} disabled={!canResume}>
                <Play size={14} /> Resume
              </Button>
            )}
            <Button onClick={() => act.fork.mutate({ id })} disabled={!s.cliSessionId}>
              <GitFork size={14} /> Fork
            </Button>
            <Button kind="danger" className="text-dev!" onClick={() => act.stop.mutate({ id })} disabled={done}>
              <Square size={14} /> Stop
            </Button>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-x-6 gap-y-2 border-t border-border bg-bg/60 px-4 py-2 rounded-b-xl">
          {stats.map(([label, value, cls]) => (
            <div key={label} className="flex min-w-0 items-baseline gap-1.5">
              <span className="text-xs text-ink-3">{label}</span>
              <span className={cx('truncate text-sm font-medium text-ink tabular-nums', cls)}>{value}</span>
            </div>
          ))}
          {role && capPct >= 75 && (
            <span
              className={cx(
                'ml-auto flex items-center gap-1.5 rounded-md px-2 py-0.5 text-xs',
                capPct >= 100 ? 'bg-dev-soft text-dev-ink' : 'bg-research-soft text-research-ink',
              )}
            >
              <Gauge size={13} className={capPct >= 100 ? 'text-dev' : 'text-research'} />
              {Math.round(capPct)}% of this task's cap
            </span>
          )}
        </div>
      </Panel>

      <div className="flex min-h-0 flex-1 gap-4">
        <div data-testid="session-main" className="flex min-w-0 flex-1 flex-col gap-2.5">
          <div className="flex shrink-0 items-center gap-3">
            <PaneTabs id={id} cli={s.cli} cwd={s.cwd} value={pane} onChange={setPane} />
            <span className="flex-1" />
            <span className="hidden text-xs text-ink-3 md:inline">
              <kbd className="rounded-sm border border-border-strong bg-surface px-1 font-mono text-2xs">Esc</kbd> back
              to the list
            </span>
            <Button
              kind="ghost"
              onClick={toggleRail}
              aria-pressed={rail}
              title={rail ? 'Hide details' : 'Show details'}
            >
              {rail ? <PanelRightClose size={14} /> : <PanelRightOpen size={14} />} Details
            </Button>
          </div>
          <div className="min-h-0 flex-1">
            {pane === 'log' ? (
              <LiveLog key={id} sessionId={id} follow height={null} className="h-full" />
            ) : pane === 'terminal' ? (
              <SessionTerminal key={id} session={s} live={data.live} />
            ) : (
              <SessionFiles key={id} session={s} />
            )}
          </div>
        </div>
        {rail && (
          <Panel className="w-[320px] shrink-0 overflow-y-auto! min-[1600px]:w-[360px]">
            <div data-testid="session-rail">
              <SessionRail id={id} onPick={toSession} />
            </div>
          </Panel>
        )}
      </div>
    </>,
  );
}

/** Log · Terminal · Files, with counts from the stored lines. */
function PaneTabs({
  id,
  cli,
  cwd,
  value,
  onChange,
}: {
  id: string;
  cli: string;
  cwd: string;
  value: Pane;
  onChange: (p: Pane) => void;
}) {
  const lines = useSessionLines(id);
  const cmds = shellRuns(lines, cli).length;
  const files = fileTouches(lines, cwd).length;
  const count = (n: number) => <span className="ml-1 font-mono text-2xs text-ink-3">{n}</span>;
  return (
    <Seg
      tall
      value={value}
      onChange={onChange}
      items={[
        { id: 'log', label: <>Log{count(lines.length)}</> },
        { id: 'terminal', label: <>Terminal{count(cmds)}</> },
        { id: 'files', label: <>Files{count(files)}</> },
      ]}
    />
  );
}
