import { useQuery } from '@tanstack/react-query';
import { Link, Outlet, useRouterState } from '@tanstack/react-router';
import { Check, ChevronDown, Pause, Play, Plus, RefreshCw, Square } from 'lucide-react';
import type { MouseEvent, ReactNode } from 'react';
import { useEffect, useState } from 'react';
import { AppHeader } from '../components/AppHeader';
import { FlowLink } from '../components/Flow';
import { NewSessionDialog } from '../components/NewSessionDialog';
import { PauseStopDialog } from '../components/PauseStopDialog';
import { hhmm, modelTone, Popover, StateDot, stateOf, useNow, useSessionActions } from '../components/SessionDetail';
import { SessionTabs, useSessionNav } from '../components/SessionTabs';
import { StickyHeader } from '../components/StickyHeader';
import { Avatar, Button, IconBtn, Panel } from '../components/ui';
import { cx, fmtTokens } from '../lib/format';
import { rememberList, scopeKey } from '../lib/sessionTabs';
import { tokenVar } from '../lib/theme';
import { useTRPC } from '../lib/trpc';
import { BoardView, GraphView, OrchestratorBar, type OrchView } from './agents/OrchestratorViews';

const TABS: {
  to?: '/agents' | '/agents/sessions' | '/agents/usage';
  label: string;
  soon?: string;
}[] = [
  { to: '/agents', label: 'Orchestrator' },
  { to: '/agents/sessions', label: 'Sessions' },
  { to: '/agents/usage', label: 'Model usage' },
];

/** /agents, /agents/sessions and /agents/usage. Each screen draws its own tab row so it can put its controls beside it. */
export function AgentsLayout() {
  return <Outlet />;
}

/** Sub-tabs (frames 16, 19): 13px labels 22px apart on a hairline; the active one semibold with a 2px ink rule. */
export function AgentsTabs({ actions }: { actions?: ReactNode }) {
  const path = useRouterState({ select: (s) => s.location.pathname });
  const isActive = (to: string) => (to === '/agents' ? path === '/agents' || path === '/agents/' : path.startsWith(to));
  return (
    <StickyHeader className="flex flex-wrap items-end gap-3">
      <nav aria-label="Agents" className="flex min-w-[300px] flex-1 items-end gap-[22px] border-b border-border">
        {TABS.map((t) =>
          t.to ? (
            <Link
              key={t.label}
              to={t.to}
              className={cx(
                '-mb-px shrink-0 whitespace-nowrap pb-[10px] text-md no-underline',
                isActive(t.to)
                  ? 'border-b-2 border-ink font-semibold text-ink'
                  : 'border-b-2 border-transparent font-medium text-ink-2 hover:text-ink',
              )}
            >
              {t.label}
            </Link>
          ) : (
            <span
              key={t.label}
              title={`${t.label} arrives in ${t.soon}`}
              className="-mb-px shrink-0 cursor-default whitespace-nowrap border-b-2 border-transparent pb-[10px] text-md font-medium text-ink-2"
            >
              {t.label}
            </span>
          ),
        )}
        <SessionTabs look="underline" />
      </nav>
      {actions && <div className="flex flex-wrap items-center gap-3">{actions}</div>}
    </StickyHeader>
  );
}

const APP_TABS = [
  { to: '/apps/$appId/agents', label: 'Orchestrator' },
  { to: '/apps/$appId/agents/sessions', label: 'Sessions' },
  { to: '/apps/$appId/agents/usage', label: 'Usage' },
] as const;

/**
 * The Agents page header. Across all apps it is the sub-tab row above; scoped to one app (`/apps/$appId/agents*`)
 * it is that app's header with the Agents tab on (Tokens for usage) and a smaller "Live board · Sessions · Usage"
 * row inside the same sticky header.
 */
export function AgentsHeader({ appId, actions }: { appId?: string; actions?: ReactNode }) {
  return appId ? <AppAgentsHeader appId={appId} actions={actions} /> : <AgentsTabs actions={actions} />;
}

function AppAgentsHeader({ appId, actions }: { appId: string; actions?: ReactNode }) {
  const trpc = useTRPC();
  const path = useRouterState({ select: (s) => s.location.pathname });
  const { data: all = [] } = useQuery({ ...trpc.sessions.list.queryOptions({}), refetchInterval: 5000 });
  const { data: apps = [] } = useQuery(trpc.apps.list.queryOptions());
  const name = apps.find((a) => a.id === appId)?.name ?? 'this app';
  const mine = all.filter((s) => s.appId === appId);
  const live = mine.filter((s) => RUNNING.includes(s.state) || s.state === 'queued').length;
  const base = `/apps/${appId}/agents`;
  const isActive = (to: string) => {
    const p = to.replace('$appId', appId);
    return p === base ? path === base || path === `${base}/` : path.startsWith(p);
  };
  return (
    <AppHeader
      appId={appId}
      tab={path.startsWith(`${base}/usage`) ? 'tokens' : 'agents'}
      sub={
        mine.length === 0
          ? `No agents have worked on ${name} yet`
          : `${live} live · ${mine.length} session${mine.length === 1 ? '' : 's'} on ${name}`
      }
      actions={
        <Link to="/agents" className="text-sm font-medium text-ink-2 no-underline hover:text-ink">
          All apps' agents →
        </Link>
      }
      below={
        <div className="flex flex-wrap items-center gap-3">
          <nav aria-label="Agents" className="flex min-w-[240px] flex-1 items-center gap-[18px]">
            {APP_TABS.map((t) => (
              <Link
                key={t.to}
                to={t.to}
                params={{ appId }}
                className={cx(
                  'shrink-0 whitespace-nowrap rounded-md px-2 py-[5px] text-sm no-underline',
                  isActive(t.to)
                    ? 'bg-sunken font-semibold text-ink'
                    : 'font-medium text-ink-2 hover:bg-sunken/60 hover:text-ink',
                )}
              >
                {t.label}
              </Link>
            ))}
            <SessionTabs appId={appId} look="pill" />
          </nav>
          {actions && <div className="flex flex-wrap items-center gap-3">{actions}</div>}
        </div>
      }
    />
  );
}

/** The app a session belongs to, as a small tinted chip (rows that list every app's sessions). */
export function AppChip({ name, color, className }: { name: string; color?: string; className?: string }) {
  return (
    <span
      title={name}
      className={cx(
        'inline-flex max-w-[160px] min-w-0 shrink-0 items-center gap-1 rounded-full border border-border bg-bg px-[7px] py-px text-xs font-medium text-ink-2',
        className,
      )}
    >
      <span className="size-1.5 shrink-0 rounded-full" style={{ background: color ?? tokenVar('ink-3') }} />
      <span className="truncate">{name}</span>
    </span>
  );
}

/** Grey segmented control with a white active segment (status filters, period). */
export function Seg<T extends string | number>({
  value,
  onChange,
  items,
  tall,
}: {
  value: T;
  onChange: (v: T) => void;
  items: { id: T; label: ReactNode }[];
  tall?: boolean;
}) {
  return (
    <div className="flex shrink-0 gap-[2px] rounded-lg bg-sunken p-[2px]">
      {items.map((i) => (
        <button
          key={String(i.id)}
          type="button"
          onClick={() => onChange(i.id)}
          className={cx(
            'whitespace-nowrap rounded-sm px-[10px] text-sm font-medium',
            tall ? 'py-[5px]' : 'py-1',
            value === i.id ? 'bg-surface text-ink shadow-xs' : 'text-ink-2 hover:text-ink',
          )}
        >
          {i.label}
        </button>
      ))}
    </div>
  );
}

/** "All apps" picker: a small secondary button that opens the app list. */
export function AppFilter({
  value,
  onChange,
}: {
  value: string | undefined;
  onChange: (id: string | undefined) => void;
}) {
  const trpc = useTRPC();
  const { data: apps = [] } = useQuery(trpc.apps.list.queryOptions());
  const [open, setOpen] = useState(false);
  const current = apps.find((a) => a.id === value);
  const pick = (id: string | undefined) => {
    onChange(id);
    setOpen(false);
  };
  const item = (id: string | undefined, label: string, color?: string) => (
    <button
      key={id ?? 'all'}
      type="button"
      onClick={() => pick(id)}
      className="flex items-center gap-2 rounded-md px-2 py-[7px] text-left text-sm text-ink hover:bg-sunken"
    >
      {color ? (
        <span className="size-2 shrink-0 rounded-full" style={{ background: color }} />
      ) : (
        <span className="size-2 shrink-0" />
      )}
      <span className="min-w-0 flex-1 truncate">{label}</span>
      {value === id && <Check size={13} className="shrink-0" />}
    </button>
  );
  return (
    <div className="relative">
      <Button onClick={() => setOpen((v) => !v)} aria-expanded={open}>
        <ChevronDown size={14} /> {current?.name ?? 'All apps'}
      </Button>
      <Popover open={open} onClose={() => setOpen(false)} className="left-0 w-[200px]">
        {item(undefined, 'All apps')}
        {apps.map((a) => item(a.id, a.name, a.color))}
      </Popover>
    </div>
  );
}

/** Rivet + one line, the empty state used inside panels. */
export function EmptyLine({ children, action }: { children: ReactNode; action?: ReactNode }) {
  return (
    <div className="flex flex-wrap items-center justify-center gap-x-3 gap-y-2 px-[18px] py-10 text-sm text-ink-2">
      <Avatar team="rivet" size={28} />
      <span>{children}</span>
      {action}
    </div>
  );
}

const RUNNING = ['starting', 'running', 'pausing'];
const WAITING = ['paused', 'waiting', 'blocked', 'interrupted'];
const DONE = ['ended', 'stopped', 'failed'];
type Filter = 'running' | 'waiting' | 'queued' | 'done';

const minutes = (fromIso: string, toMs: number) => {
  const m = Math.max(0, Math.round((toMs - Date.parse(fromIso)) / 60_000));
  return m < 60 ? `${Math.max(1, m)} min` : `${Math.floor(m / 60)}h ${String(m % 60).padStart(2, '0')}`;
};

/** The live board: every app's sessions at /agents, or one app's at /apps/$appId/agents (`appId`, no app picker). */
export function AgentsBoard({ appId: scope }: { appId?: string }) {
  const trpc = useTRPC();
  const { data: all = [] } = useQuery({ ...trpc.sessions.list.queryOptions({}), refetchInterval: 5000 });
  const { data: roles = [] } = useQuery(trpc.routing.roles.queryOptions());
  const { data: models = [] } = useQuery(trpc.routing.models.queryOptions());
  const { data: apps = [] } = useQuery(trpc.apps.list.queryOptions());
  const { data: accounts = [] } = useQuery(trpc.accounts.list.queryOptions());
  const { data: needs = [] } = useQuery(trpc.needs.list.queryOptions());
  const [picked, setPicked] = useState<string | undefined>();
  const appId = scope ?? picked;
  const [filter, setFilter] = useState<Filter | null>(null);
  const [newOpen, setNewOpen] = useState(false);
  const [pauseOpen, setPauseOpen] = useState(false);
  const act = useSessionActions();
  const now = useNow(15_000);
  const { toSession } = useSessionNav(scope);
  useEffect(() => rememberList(scopeKey(scope), 'board'), [scope]);
  const [view, setViewState] = useState<OrchView>(() => {
    const v = localStorage.getItem('sw.orchestrator.view');
    return v === 'list' || v === 'graph' ? v : 'board';
  });
  const setView = (v: OrchView) => {
    setViewState(v);
    localStorage.setItem('sw.orchestrator.view', v);
  };

  const today = new Date(now).toDateString();
  const scoped = appId ? all.filter((s) => s.appId === appId) : all;
  const groups: Record<Filter, typeof all> = {
    running: scoped.filter((s) => RUNNING.includes(s.state)),
    waiting: scoped.filter((s) => WAITING.includes(s.state)),
    queued: scoped.filter((s) => s.state === 'queued'),
    done: scoped.filter((s) => DONE.includes(s.state) && new Date(s.lastEventAt).toDateString() === today),
  };
  const active: Filter =
    filter ?? (['running', 'waiting', 'queued', 'done'] as const).find((k) => groups[k].length) ?? 'running';
  const rows = groups[active];
  const live = scoped.filter((s) => RUNNING.includes(s.state) || s.state === 'queued').length;
  const appName = apps.find((a) => a.id === appId)?.name;
  const stop = (e: MouseEvent, f: () => void) => {
    e.stopPropagation();
    f();
  };

  return (
    <div className="flex flex-col gap-6">
      <AgentsHeader
        appId={scope}
        actions={
          <Button kind="primary" onClick={() => setNewOpen(true)}>
            <Plus size={14} /> New session
          </Button>
        }
      />
      <OrchestratorBar
        scope={scope}
        view={view}
        onView={setView}
        onPause={() => setPauseOpen(true)}
        canPause={live > 0}
      />
      {view === 'board' && <BoardView scope={scope} />}
      {view === 'graph' && <GraphView scope={scope} />}
      {view === 'list' && (
        <Panel className="min-w-0 overflow-visible!" data-testid="orchestrator-list">
          <div className="flex flex-wrap items-center gap-[10px] border-b border-border px-[18px] py-3">
            <Seg
              value={active}
              onChange={setFilter}
              items={[
                { id: 'running', label: `Running ${groups.running.length}` },
                { id: 'waiting', label: `Waiting ${groups.waiting.length}` },
                { id: 'queued', label: `Queued ${groups.queued.length}` },
                { id: 'done', label: `Done today ${groups.done.length}` },
              ]}
            />
            {!scope && <AppFilter value={appId} onChange={setPicked} />}
            <div className="flex-1" />
            <span className="hidden text-xs text-ink-3 lg:inline">Click a session to open it in a tab</span>
          </div>
          <div className="overflow-x-auto rounded-b-xl">
            <div className={scope ? 'min-w-[900px]' : 'min-w-[1020px]'}>
              <div className="flex gap-[10px] border-b border-border bg-bg px-[18px] py-2 text-xs font-medium text-ink-3">
                <span className="w-[180px] shrink-0">Agent</span>
                {!scope && <span className="w-[140px] shrink-0">App</span>}
                <span className="min-w-[140px] flex-1">Task</span>
                <span className="w-[84px] shrink-0">State</span>
                <span className="w-[130px] shrink-0">Model · account</span>
                <span className="w-[96px] shrink-0">Fresh / cap</span>
                <span className="w-[44px] shrink-0 text-right">Cache</span>
                <span className="w-[52px] shrink-0 text-right">Cost</span>
                <span className="w-[48px] shrink-0">Time</span>
                <span className="w-[88px] shrink-0" />
              </div>
              {rows.length === 0 ? (
                (scope ? scoped : all).length === 0 ? (
                  <EmptyLine
                    action={
                      <Button kind="primary" onClick={() => setNewOpen(true)}>
                        <Plus size={14} /> New session
                      </Button>
                    }
                  >
                    {scope
                      ? `No agents have worked on ${appName ?? 'this app'} yet. Start one to see it stream here.`
                      : 'No sessions yet. Start one to see it stream here.'}
                  </EmptyLine>
                ) : (
                  <EmptyLine>
                    {active === 'done' ? 'Nothing finished today' : `No ${active} sessions`}
                    {appName ? ` in ${appName}` : ''}.
                  </EmptyLine>
                )
              ) : (
                rows.map((s) => {
                  const r = roles.find((x) => x.role === s.role);
                  const m = models.find((x) => x.id === s.model);
                  const app = apps.find((a) => a.id === s.appId);
                  const acc = accounts.find((a) => a.id === s.accountId);
                  const need = needs.find((n) => n.blocksSession === s.id && n.status !== 'resolved');
                  const pct = r ? (s.freshTokens / r.capFreshTokens) * 100 : 0;
                  const hot = pct >= 90;
                  const isLive = RUNNING.includes(s.state);
                  const isWaiting = WAITING.includes(s.state);
                  const limited = s.state === 'waiting' && acc?.health === 'cooling';
                  const total = s.freshTokens + s.cacheReadTokens;
                  const cachePct = total ? Math.round((s.cacheReadTokens / total) * 100) : null;
                  const [stateLabel, , stateTone] = stateOf(s.state);
                  const note: [string, string] | null =
                    s.state === 'paused'
                      ? [`Paused at ${hhmm(s.lastEventAt)} · resumes from the same step`, 'text-plan']
                      : s.state === 'pausing'
                        ? ['Pausing after the current step', 'text-plan']
                        : s.state === 'interrupted'
                          ? [`Interrupted at ${hhmm(s.lastEventAt)} · resume continues the transcript`, 'text-plan']
                          : s.state === 'blocked'
                            ? [`Waiting on ${need?.secretName ?? need?.title ?? 'you'} · in Needs you`, 'text-research']
                            : limited
                              ? [
                                  `Rate limited on ${acc.label}${acc.coolingUntil ? ` · resumes after ${hhmm(acc.coolingUntil)}` : ''}`,
                                  'text-dev',
                                ]
                              : s.state === 'waiting'
                                ? ['Waiting for a free account', 'text-research']
                                : s.state === 'failed'
                                  ? [s.summary || 'Failed', 'text-dev']
                                  : s.state === 'queued'
                                    ? ['Queued · starts when a slot frees up', 'text-ink-3']
                                    : null;
                  const tint =
                    limited || s.state === 'failed'
                      ? 'bg-dev-tint hover:bg-dev-tint'
                      : s.state === 'paused' || s.state === 'interrupted'
                        ? 'bg-plan-tint hover:bg-plan-tint'
                        : 'hover:bg-hover';
                  const time = isLive
                    ? minutes(s.startedAt, now)
                    : s.state === 'paused' || s.state === 'interrupted' || s.state === 'blocked'
                      ? 'paused'
                      : s.state === 'queued'
                        ? 'queued'
                        : s.state === 'waiting'
                          ? '—'
                          : minutes(s.startedAt, Date.parse(s.lastEventAt));
                  const open = () => toSession(s.id);
                  return (
                    // biome-ignore lint/a11y/useSemanticElements: a table row that holds its own buttons
                    <div
                      key={s.id}
                      role="button"
                      tabIndex={0}
                      data-session-row={s.id}
                      onClick={open}
                      onKeyDown={(e) => (e.key === 'Enter' || e.key === ' ') && open()}
                      className={cx(
                        'flex cursor-pointer items-center gap-[10px] border-b border-border px-[18px] py-[10px] last:border-b-0',
                        tint,
                      )}
                    >
                      <div className="flex w-[180px] shrink-0 items-center gap-2">
                        <Avatar team={r?.team ?? 'rivet'} size={28} />
                        <span className="truncate text-sm font-medium text-ink">{r?.label ?? s.role}</span>
                      </div>
                      {!scope && (
                        <div className="flex w-[140px] min-w-0 shrink-0 overflow-hidden pr-3">
                          {app && <AppChip name={app.name} color={app.color} className="max-w-full shrink" />}
                        </div>
                      )}
                      <div className="flex min-w-[140px] flex-1 flex-col gap-[2px]">
                        <span className="min-w-0 truncate text-sm text-ink" title={s.task}>
                          {s.task}
                        </span>
                        {note && <span className={cx('truncate text-xs', note[1])}>{note[0]}</span>}
                      </div>
                      <span className="flex w-[84px] shrink-0 items-center gap-[6px]">
                        <StateDot state={s.state} />
                        <span className={cx('truncate text-xs font-medium', stateTone)}>{stateLabel}</span>
                      </span>
                      <FlowLink
                        active={['starting', 'running'].includes(s.state)}
                        title={['starting', 'running'].includes(s.state) ? `Calling ${m?.label ?? s.model}` : undefined}
                        className="-ml-1"
                      />
                      <div className="flex w-[130px] shrink-0 flex-col gap-px">
                        <span className={cx('truncate text-sm', modelTone(m?.provider ?? s.cli))}>
                          {m?.label ?? s.model}
                          {['high', 'xhigh', 'max'].includes(s.effort) ? ` · ${s.effort}` : ''}
                        </span>
                        <span className="truncate text-xs text-ink-3" title={acc?.label ?? s.accountId}>
                          {acc?.label ?? s.accountId.replace(/^acc_/, '')}
                        </span>
                      </div>
                      <div className="flex w-[96px] shrink-0 flex-col gap-1">
                        <span className={cx('font-mono text-xs', hot ? 'text-research' : 'text-ink')}>
                          {fmtTokens(s.freshTokens)} / {r ? fmtTokens(r.capFreshTokens) : '—'}
                        </span>
                        <div className="h-1 w-full rounded-xs bg-sunken">
                          <div
                            className={cx('h-1 rounded-xs', pct >= 100 ? 'bg-dev' : hot ? 'bg-research' : 'bg-ink-2')}
                            style={{ width: `${Math.min(100, pct)}%` }}
                          />
                        </div>
                      </div>
                      <span className="w-[44px] shrink-0 text-right font-mono text-xs text-ink-2">
                        {cachePct === null ? '—' : `${cachePct}%`}
                      </span>
                      <span className="w-[52px] shrink-0 text-right font-mono text-xs text-ink">
                        ${s.costUsd.toFixed(2)}
                      </span>
                      <div
                        className={cx(
                          'w-[48px] shrink-0 whitespace-nowrap font-mono text-xs',
                          s.state === 'paused' || s.state === 'interrupted' ? 'text-plan' : 'text-ink-2',
                        )}
                      >
                        {time}
                      </div>
                      <div className="flex w-[88px] shrink-0 justify-end gap-1">
                        {isLive && (
                          <IconBtn
                            label="Pause after this step"
                            disabled={s.state === 'pausing'}
                            onClick={(e) => stop(e, () => act.pause.mutate({ id: s.id }))}
                          >
                            <Pause size={12} />
                          </IconBtn>
                        )}
                        {isWaiting && (
                          <IconBtn
                            label="Resume"
                            className={s.state === 'paused' ? 'text-plan!' : undefined}
                            onClick={(e) => stop(e, () => act.resume.mutate({ id: s.id }))}
                          >
                            <Play size={12} />
                          </IconBtn>
                        )}
                        {(isLive || DONE.includes(s.state)) && (
                          <IconBtn
                            label="Re-run as a new session"
                            disabled={!s.cliSessionId}
                            onClick={(e) => stop(e, () => act.fork.mutate({ id: s.id }))}
                          >
                            <RefreshCw size={12} />
                          </IconBtn>
                        )}
                        {!DONE.includes(s.state) && (
                          <IconBtn label="Stop" onClick={(e) => stop(e, () => act.stop.mutate({ id: s.id }))}>
                            <Square size={12} />
                          </IconBtn>
                        )}
                      </div>
                    </div>
                  );
                })
              )}
            </div>
          </div>
        </Panel>
      )}
      <NewSessionDialog open={newOpen} onClose={() => setNewOpen(false)} appId={scope} />
      <PauseStopDialog open={pauseOpen} onClose={() => setPauseOpen(false)} appId={appId} appName={appName} />
    </div>
  );
}
