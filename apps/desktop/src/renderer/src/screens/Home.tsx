import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate } from '@tanstack/react-router';
import {
  ArrowRight,
  Bell,
  CheckCheck,
  ChevronDown,
  ChevronUp,
  FileText,
  FolderPlus,
  Gauge,
  KeyRound,
  Pause,
  Play,
  Plus,
  RefreshCw,
  RotateCcw,
  Send,
  Split,
  Square,
  UserRound,
} from 'lucide-react';
import { type ReactNode, useState } from 'react';
import { toast } from 'sonner';
import { AddSecretDialog } from '../components/AddSecretDialog';
import { AgentText } from '../components/AgentText';
import { useAppRun } from '../components/AppRunControls';
import { needLink, noteLink, useOpenLink } from '../components/LiveNotifications';
import { NewSessionDialog } from '../components/NewSessionDialog';
import { PauseStopDialog } from '../components/PauseStopDialog';
import { RequirementsBoard } from '../components/RequirementsBoard';
import {
  Avatar,
  Button,
  Empty,
  Eyebrow,
  IconBtn,
  Panel,
  Pill,
  ProviderGlyph,
  Strip,
  StripCell,
  TableHead,
  Tag,
} from '../components/ui';
import { cx, fmtTokens, fmtUsd } from '../lib/format';
import { useTRPC } from '../lib/trpc';
import { BackendNudges } from './app/backend/Connect';

const LIVE = ['queued', 'starting', 'running', 'pausing'];

/** The eight phases of the build line (13 Home, Apps panel). Colours follow the legend. */
const PHASES = [
  { code: 'P0', name: 'Intake', color: 'var(--color-ink)' },
  { code: 'P1', name: 'Discovery', color: 'var(--color-research)' },
  { code: 'P2', name: 'Research', color: 'var(--color-research)' },
  { code: 'P3', name: 'Plan', color: 'var(--color-plan)' },
  { code: 'P4', name: 'Design', color: 'var(--color-plan)' },
  { code: 'P5', name: 'Build', color: 'var(--color-dev)' },
  { code: 'P6', name: 'Release', color: 'var(--color-ink)' },
  { code: 'P7', name: 'Store', color: 'var(--color-ink)' },
] as const;

const LEGEND = [
  ['Research', 'bg-research'],
  ['Plan & design', 'bg-plan'],
  ['Development', 'bg-dev'],
  ['QA', 'bg-qa'],
  ['Shipping', 'bg-ink'],
] as const;

/** Which phase a role's work belongs to (role ids from packages/router/src/roles.ts). */
const ROLE_PHASE: Record<string, number> = {
  'scout-sort': 2,
  'scout-shortlist': 2,
  'analyst-a': 2,
  'analyst-b': 2,
  reconcile: 2,
  pm: 3,
  architect: 3,
  'design-system': 4,
  screens: 4,
  'qa-flow': 4,
  'mobile-dev': 5,
  'backend-dev': 5,
  'web-dev': 5,
  supabase: 5,
  'qa-tests': 5,
  'qa-device': 5,
  reviewer: 5,
  debugger: 5,
  security: 5,
  devops: 6,
  marketing: 7,
};
const TEAM_PHASE: Record<string, number> = {
  product: 2,
  design: 4,
  qa: 5,
  mobile: 5,
  backend: 5,
  devops: 6,
  marketing: 7,
};

const QA = 'var(--color-qa)';
const TRACK_TODO = 'var(--color-sunken)';

/** Short "time ago": 45s, 12m, 2h, 3d. */
const ago = (iso: string): string => {
  const s = Math.max(0, (Date.now() - Date.parse(iso)) / 1000);
  if (s < 60) return `${Math.round(s)}s`;
  if (s < 3600) return `${Math.floor(s / 60)}m`;
  if (s < 86400) return `${Math.floor(s / 3600)}h`;
  return `${Math.floor(s / 86400)}d`;
};

/** Running time as in the design: "18 min". */
const runMin = (from: string, to?: string | null): string => {
  const m = Math.floor(((to ? Date.parse(to) : Date.now()) - Date.parse(from)) / 60000);
  if (m < 1) return '<1 min';
  if (m < 100) return `${m} min`;
  return `${Math.floor(m / 60)}h ${m % 60}m`;
};

export function Home() {
  const trpc = useTRPC();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const { data: live = [] } = useQuery({ ...trpc.sessions.list.queryOptions({ states: LIVE }), refetchInterval: 5000 });
  const { data: all = [] } = useQuery(trpc.sessions.list.queryOptions({}));
  const { data: roles = [] } = useQuery(trpc.routing.roles.queryOptions());
  const { data: models = [] } = useQuery(trpc.routing.models.queryOptions());
  const { data: needs = [] } = useQuery(trpc.needs.list.queryOptions());
  const { data: notes = [] } = useQuery(trpc.notifications.list.queryOptions());
  const openLink = useOpenLink();
  const { data: spend } = useQuery({ ...trpc.spend.summary.queryOptions(), refetchInterval: 10_000 });
  const { data: apps = [] } = useQuery(trpc.apps.list.queryOptions());
  const { data: accounts = [] } = useQuery(trpc.accounts.list.queryOptions());
  const [secretNeed, setSecretNeed] = useState<(typeof needs)[number] | null>(null);
  const [newOpen, setNewOpen] = useState(false);
  const [pause, setPause] = useState<{ appId?: string | null; appName?: string } | null>(null);
  const [open, setOpen] = useState<Record<string, boolean>>({});

  const inv = () => void qc.invalidateQueries({ queryKey: trpc.needs.pathKey() });
  const invSessions = () => void qc.invalidateQueries({ queryKey: trpc.sessions.pathKey() });
  const onErr = (e: { message: string }) => toast.error(e.message);
  const snooze = useMutation(trpc.needs.snooze.mutationOptions({ onSuccess: inv }));
  const resolve = useMutation(trpc.needs.resolve.mutationOptions({ onSuccess: inv }));
  const resume = useMutation(
    trpc.sessions.resume.mutationOptions({ onSuccess: () => toast.success('Resumed'), onError: onErr }),
  );
  const pauseOne = useMutation(
    trpc.sessions.pause.mutationOptions({
      onSuccess: () => {
        invSessions();
        toast('Pausing after the current step');
      },
      onError: onErr,
    }),
  );
  const stopOne = useMutation(
    trpc.sessions.stop.mutationOptions({
      onSuccess: () => {
        invSessions();
        toast('Stopped');
      },
      onError: onErr,
    }),
  );
  const fork = useMutation(
    trpc.sessions.fork.mutationOptions({
      onSuccess: () => {
        invSessions();
        toast.success('Re-running as a new session');
      },
      onError: onErr,
    }),
  );
  const markRead = useMutation(
    trpc.notifications.markAllRead.mutationOptions({
      onSuccess: () => void qc.invalidateQueries({ queryKey: trpc.notifications.pathKey() }),
    }),
  );
  const openPath = useMutation(trpc.shell.openPath.mutationOptions({ onError: onErr }));
  const pickFolder = useMutation(trpc.apps.pickFolder.mutationOptions());
  const register = useMutation(
    trpc.apps.register.mutationOptions({
      onSuccess: (a) => {
        void qc.invalidateQueries({ queryKey: trpc.apps.pathKey() });
        toast.success(`${a.name} added`);
      },
      onError: onErr,
    }),
  );
  const addFolder = async () => {
    const p = await pickFolder.mutateAsync();
    if (p) register.mutate({ path: p });
  };

  const role = (id: string) => roles.find((r) => r.role === id);
  const appName = (id: string | null) => (id ? apps.find((a) => a.id === id)?.name : undefined);
  const modelLabel = (id: string) => models.find((m) => m.id === id)?.label ?? id;
  const openNeeds = needs.filter((n) => n.status === 'open');
  const blocking = openNeeds.filter((n) => n.blocksSession).length;
  const lanes = {
    claude: live.filter((s) => s.cli === 'claude').length,
    codex: live.filter((s) => s.cli === 'codex').length,
  };
  const slots = (p: 'claude' | 'codex') => {
    const acc = accounts.filter((a) => a.provider === p);
    return `${acc.reduce((s, a) => s + a.running, 0)}/${acc.reduce((s, a) => s + a.slotsMax, 0)}`;
  };
  const capPct = Math.round(((spend?.monthUsd ?? 0) / (spend?.monthCapUsd || 150)) * 100);
  const now = new Date();
  const prevMonth = new Date(now.getFullYear(), now.getMonth() - 1, 1).toLocaleString('en', { month: 'short' });
  const byNewest = [...all].sort((a, b) => b.startedAt.localeCompare(a.startedAt));

  return (
    <div className="flex flex-col gap-6">
      <Strip className="grid-cols-2 md:grid-cols-3 xl:grid-cols-5 [&>*]:-mr-px [&>*]:-mb-px">
        <StripCell label="Agents running" value={live.length} sub={`${lanes.claude} Claude · ${lanes.codex} Codex`} />
        <StripCell
          label="Need you"
          value={openNeeds.length}
          tone={openNeeds.length ? 'dev' : undefined}
          sub={
            blocking
              ? `${blocking} block${blocking === 1 ? 's' : ''} a build`
              : openNeeds.length
                ? 'None block a build'
                : 'Nothing waiting'
          }
        />
        <StripCell
          label="Tokens today"
          value={fmtTokens(spend?.todayTokens ?? 0)}
          sub={`${Math.round(spend?.todayCachePct ?? 0)}% served from cache`}
        />
        <StripCell label="This month" value={fmtUsd(spend?.monthUsd ?? 0)} sub={`API-equivalent · ${capPct}% of cap`} />
        <StripCell label={`Earned · ${prevMonth}`} value="—" sub="net · no store data connected yet" />
      </Strip>

      <div className="flex flex-col gap-6 xl:flex-row xl:items-start">
        {/* Main column */}
        <div className="flex min-w-0 flex-1 flex-col gap-6">
          <Panel>
            <header className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 px-[18px] py-[14px]">
              <div className="flex items-center gap-2">
                <h3 className="m-0 text-base font-semibold text-ink">Apps</h3>
                <span className="font-mono text-xs text-ink-3">{apps.length}</span>
              </div>
              <div className="flex flex-wrap items-center gap-[14px]">
                {LEGEND.map(([label, bg]) => (
                  <span key={label} className="flex items-center gap-1.5 text-xs text-ink-2">
                    <span className={cx('h-[3px] w-[14px] rounded-xs', bg)} />
                    {label}
                  </span>
                ))}
              </div>
            </header>
            {apps.length === 0 ? (
              <div className="border-t border-border">
                <Empty
                  title="No apps yet"
                  body="Describe an idea and Shipwright sets up the folder, the documents and every agent it needs. Or add a folder you already have."
                  action={
                    <div className="flex gap-2">
                      <Button kind="primary" onClick={() => void navigate({ to: '/apps/new' })}>
                        <Plus size={13} /> New app
                      </Button>
                      <Button onClick={() => void addFolder()} disabled={pickFolder.isPending || register.isPending}>
                        <FolderPlus size={13} /> Add a folder
                      </Button>
                    </div>
                  }
                />
              </div>
            ) : (
              <div className="overflow-x-auto">
                <div className="min-w-[620px]">
                  <TableHead className="h-[43px]">
                    <span className="w-[140px] shrink-0 min-[1400px]:w-[168px]">App</span>
                    <div className="flex min-w-0 flex-1">
                      {PHASES.map((p) => (
                        <div
                          key={p.code}
                          className="flex min-w-0 flex-1 flex-col items-center gap-px px-0.5"
                          title={`${p.code} ${p.name}`}
                        >
                          <span className="font-mono text-2xs font-normal text-ink-3">{p.code}</span>
                          <span className="max-w-full truncate text-xs font-medium text-ink-2">{p.name}</span>
                        </div>
                      ))}
                    </div>
                    <span className="w-20 shrink-0 text-right">Spend</span>
                    <span className="w-[26px] shrink-0" />
                    <span className="w-4 shrink-0" />
                  </TableHead>
                  {apps.map((a) => {
                    const mine = byNewest.filter((s) => s.appId === a.id);
                    const latest = mine.find(
                      (s) => (ROLE_PHASE[s.role] ?? TEAM_PHASE[role(s.role)?.team ?? '']) !== undefined,
                    );
                    const cur = latest
                      ? (ROLE_PHASE[latest.role] ?? TEAM_PHASE[role(latest.role)?.team ?? ''] ?? 0)
                      : 0;
                    const failed = mine.find((s) => s.state === 'failed');
                    const phase = PHASES[cur]!;
                    const status = latest
                      ? `${phase.name} · ${role(latest.role)?.label ?? latest.role}: ${latest.task}${a.running ? ` · ${a.running} running` : ''}`
                      : mine.length
                        ? `${phase.name} · ${mine.length} session${mine.length === 1 ? '' : 's'}${a.running ? ` · ${a.running} running` : ''}`
                        : `${phase.name} · no sessions yet`;
                    const expanded = !!open[a.id];
                    return (
                      <div key={a.id} className={cx('border-b border-border last:border-0', expanded && 'bg-hover')}>
                        {/* biome-ignore lint/a11y/useSemanticElements: the row holds its own buttons, so it cannot be a <button> */}
                        <div
                          className="flex cursor-pointer items-center gap-4 px-[18px] py-[14px]"
                          onClick={() => setOpen((o) => ({ ...o, [a.id]: !o[a.id] }))}
                          onKeyDown={(e) =>
                            e.key === 'Enter' &&
                            e.target === e.currentTarget &&
                            setOpen((o) => ({ ...o, [a.id]: !o[a.id] }))
                          }
                          role="button"
                          tabIndex={0}
                          aria-expanded={expanded}
                        >
                          <div className="flex w-[140px] min-w-0 shrink-0 min-[1400px]:w-[168px] flex-col gap-[3px]">
                            <span className="flex min-w-0 items-center gap-1.5">
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  void navigate({ to: '/apps/$appId', params: { appId: a.id } });
                                }}
                                className="truncate text-left text-base font-semibold text-ink hover:underline"
                                title={`Open ${a.name}`}
                              >
                                {a.name}
                              </button>
                              {a.running > 0 && (
                                <button
                                  type="button"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    void navigate({ to: '/apps/$appId/agents', params: { appId: a.id } });
                                  }}
                                  className="flex shrink-0 items-center gap-1 rounded-full bg-qa-soft px-1.5 py-px font-mono text-2xs font-medium text-qa hover:brightness-95"
                                  title={`See the ${a.running} running agent${a.running === 1 ? '' : 's'}`}
                                >
                                  <span className="size-1.5 animate-pulse rounded-full bg-qa motion-reduce:animate-none" />
                                  {a.running} live
                                </button>
                              )}
                            </span>
                            <span className="truncate text-xs text-ink-3" title={a.path}>
                              {a.path}
                            </span>
                          </div>
                          <div className="flex min-w-0 flex-1 flex-col gap-1">
                            <PhaseTrack cur={cur} />
                            <QaTrack cur={cur} />
                            <div className="flex min-w-0 items-center gap-1.5 pt-1">
                              <span className="size-1.5 shrink-0 rounded-full" style={{ background: phase.color }} />
                              <span className="truncate text-sm text-ink-2">{status}</span>
                            </div>
                          </div>
                          <div className="flex w-20 shrink-0 flex-col gap-[3px] text-right font-mono">
                            <span className="text-md font-medium text-ink">{fmtUsd(a.spend.costUsd)}</span>
                            <span className="text-xs text-ink-3">
                              {fmtTokens(a.spend.freshTokens + a.spend.cacheTokens)} tok
                            </span>
                          </div>
                          <AppRowToggle
                            appId={a.id}
                            name={a.name}
                            running={a.running}
                            onPause={() => setPause({ appId: a.id, appName: a.name })}
                          />
                          {expanded ? (
                            <ChevronUp size={16} className="shrink-0 text-ink" />
                          ) : (
                            <ChevronDown size={16} className="shrink-0 text-ink-3" />
                          )}
                        </div>
                        {expanded && (
                          <div className="flex flex-col gap-3 px-[18px] pb-4">
                            {failed && (
                              <div className="flex items-center gap-2.5 rounded-lg bg-dev-soft px-3 py-[9px]">
                                <RotateCcw size={15} className="shrink-0 text-dev" />
                                <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                                  <span className="text-sm font-semibold text-dev-ink">
                                    {role(failed.role)?.label ?? failed.role} failed: {failed.task}
                                  </span>
                                  <span className="line-clamp-2 text-xs text-dev-ink">
                                    {failed.summary ||
                                      `Failed ${ago(failed.lastEventAt)} ago. Open the session to read its log.`}
                                  </span>
                                </div>
                                <button
                                  type="button"
                                  className="shrink-0 whitespace-nowrap rounded-lg border border-dev-line bg-surface px-[11px] py-[5px] text-sm font-medium text-ink hover:bg-dev-soft"
                                  onClick={() => void navigate({ to: '/agents/sessions', search: { id: failed.id } })}
                                >
                                  Open session
                                </button>
                              </div>
                            )}
                            <div className="flex items-center justify-between gap-3">
                              <Eyebrow>Documents</Eyebrow>
                              <button
                                type="button"
                                className="flex items-center gap-1 whitespace-nowrap text-sm font-medium text-ink hover:underline"
                                onClick={() => void navigate({ to: '/agents/sessions' })}
                              >
                                Open {a.name} <ArrowRight size={13} />
                              </button>
                            </div>
                            <AppDocs appId={a.id} onOpen={(abs) => openPath.mutate({ path: abs })} />
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              </div>
            )}
          </Panel>

          <Panel>
            <header className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 px-[18px] py-[14px]">
              <div className="flex items-center gap-2">
                <h3 className="m-0 text-base font-semibold text-ink">Running now</h3>
                <Pill tone="qa" dot>
                  {live.length} live
                </Pill>
              </div>
              <div className="flex flex-wrap items-center gap-3">
                <span className="whitespace-nowrap font-mono text-xs text-ink-2">Claude {slots('claude')} slots</span>
                <span className="whitespace-nowrap font-mono text-xs text-ink-2">Codex {slots('codex')} slots</span>
                <Button onClick={() => setPause({})} disabled={!live.length}>
                  <Pause size={14} className="text-ink" /> Pause all
                </Button>
                <Button onClick={() => void navigate({ to: '/agents' })}>Agents board</Button>
              </div>
            </header>
            {live.length === 0 ? (
              <div className="border-t border-border">
                <Empty
                  title="Nothing running"
                  body="Agents show up here while they work."
                  action={
                    <Button kind="primary" onClick={() => setNewOpen(true)}>
                      Start a session
                    </Button>
                  }
                />
              </div>
            ) : (
              <div className="overflow-x-auto">
                <div className="min-w-[680px]">
                  <TableHead>
                    <span className="w-[140px] shrink-0 min-[1400px]:w-[168px]">Agent</span>
                    <span className="min-w-0 flex-1">App and task</span>
                    <span className="w-[170px] shrink-0">Model</span>
                    <span className="w-16 shrink-0 text-right">Tokens</span>
                    <span className="w-14 shrink-0 text-right">Time</span>
                    <span className="w-[92px] shrink-0" />
                  </TableHead>
                  {live.map((s) => {
                    const r = role(s.role);
                    const app = appName(s.appId);
                    return (
                      // biome-ignore lint/a11y/useSemanticElements: the row holds its own buttons, so it cannot be a <button>
                      <div
                        key={s.id}
                        className="group flex cursor-pointer items-center gap-4 border-b border-border px-[18px] py-2.5 last:border-0 hover:bg-hover"
                        onClick={() => void navigate({ to: '/agents', search: { id: s.id } })}
                        onKeyDown={(e) =>
                          e.key === 'Enter' &&
                          e.target === e.currentTarget &&
                          void navigate({ to: '/agents', search: { id: s.id } })
                        }
                        role="button"
                        tabIndex={0}
                      >
                        <div className="flex w-[140px] min-w-0 shrink-0 min-[1400px]:w-[168px] items-center gap-2">
                          <Avatar team={r?.team ?? 'rivet'} size={28} />
                          <span className="truncate text-sm font-medium text-ink">{r?.label ?? s.role}</span>
                        </div>
                        <div className="flex min-w-0 flex-1 items-center gap-1.5 text-sm">
                          {app && (
                            <>
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  if (s.appId) void navigate({ to: '/apps/$appId/agents', params: { appId: s.appId } });
                                }}
                                className="shrink-0 text-ink hover:underline"
                                title={`Open ${app}'s agents`}
                              >
                                {app}
                              </button>
                              <span className="shrink-0 text-ink-3">·</span>
                            </>
                          )}
                          <span className="truncate text-ink-2">{s.task}</span>
                        </div>
                        <div className="flex w-[170px] min-w-0 shrink-0 items-center gap-1.5">
                          <ProviderGlyph provider={s.cli} />
                          <span className="truncate text-sm text-ink">{modelLabel(s.model)}</span>
                          <span className="shrink-0 text-xs text-ink-3">{s.effort}</span>
                        </div>
                        <span className="w-16 shrink-0 text-right font-mono text-sm text-ink">
                          {fmtTokens(s.freshTokens + s.cacheReadTokens)}
                        </span>
                        <span className="w-14 shrink-0 whitespace-nowrap text-right font-mono text-sm text-ink-2">
                          {runMin(s.startedAt)}
                        </span>
                        <div className="flex w-[92px] shrink-0 justify-end gap-1">
                          <IconBtn
                            label="Pause"
                            disabled={s.state === 'pausing' || pauseOne.isPending}
                            onClick={(e) => {
                              e.stopPropagation();
                              pauseOne.mutate({ id: s.id });
                            }}
                          >
                            <Pause size={12} />
                          </IconBtn>
                          <RowAction
                            label="Re-run on…"
                            disabled={fork.isPending}
                            onClick={() => fork.mutate({ id: s.id })}
                            icon={<RefreshCw size={13} />}
                          />
                          <RowAction
                            label="Stop"
                            disabled={stopOne.isPending}
                            onClick={() => stopOne.mutate({ id: s.id })}
                            icon={<Square size={13} />}
                          />
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            )}
          </Panel>
        </div>

        {/* Right rail: on xl it stays in view and scrolls on its own while the apps column scrolls the page. */}
        <div className="flex shrink-0 flex-col gap-6 [&>*]:shrink-0 xl:sticky xl:top-0 xl:max-h-[calc(100vh_-_56px_-_48px)] xl:w-[288px] xl:overflow-y-auto min-[1400px]:w-[320px] xl:overscroll-contain xl:[scrollbar-width:thin]">
          {/* Supabase apps missing their account, Docker or the CLI (./app/backend/Connect). */}
          <BackendNudges />
          {/* What every app still needs on this machine (required first; optional folded away). */}
          <RequirementsBoard />
          <Panel>
            <header className="flex items-center justify-between gap-3 border-b border-border px-4 py-[14px]">
              <div className="flex shrink-0 items-center gap-2">
                <Link to="/about/rivet" title="Meet Rivet and the crew" className="flex">
                  <Avatar team="rivet" size={28} />
                </Link>
                <h3 className="m-0 text-base font-semibold text-ink">Needs you</h3>
                {openNeeds.length > 0 && (
                  <span className="rounded-xl bg-dev px-1.5 py-px font-mono text-2xs font-semibold text-on-ink">
                    {openNeeds.length}
                  </span>
                )}
              </div>
              <span className="truncate text-xs text-ink-3">Only these tasks are paused</span>
            </header>
            {openNeeds.length === 0 ? (
              <div className="px-4 py-[14px] text-sm text-ink-3">Nothing needs you right now. Agents keep working.</div>
            ) : (
              openNeeds.map((n) => {
                const k = NEED_KIND[n.type];
                const app = appName(n.appId);
                return (
                  <div
                    key={n.id}
                    className={cx(
                      'flex gap-3 border-b border-border px-4 py-[14px] last:border-0',
                      n.type === 'SECRET' && 'bg-dev-tint',
                    )}
                  >
                    <span className={cx('flex size-7 shrink-0 items-center justify-center rounded-lg', k.soft, k.text)}>
                      {k.icon}
                    </span>
                    <div className="flex min-w-0 flex-1 flex-col gap-1">
                      <div className="flex items-center justify-between gap-2">
                        <span className={cx('text-2xs font-semibold tracking-[0.5px]', k.text)}>
                          {n.type.replace('_', '-')}
                        </span>
                        {n.type === 'SECRET' && n.blocksSession ? (
                          <span className="shrink-0 text-xs font-medium text-dev">Blocking</span>
                        ) : (
                          <span className="shrink-0 text-xs text-ink-3">Waiting {ago(n.createdAt)}</span>
                        )}
                      </div>
                      <div className="text-md font-semibold text-ink">{n.title}</div>
                      <AgentText prefix={app} text={n.detail} className="text-sm leading-[17px] text-ink-2" />
                      {n.type === 'SECRET' && n.secretName && (
                        <div className="break-all font-mono text-2xs text-ink-3">
                          Injected at build as {n.secretName}
                        </div>
                      )}
                      <div className="flex flex-wrap items-center gap-2 pt-1.5">
                        {n.type !== 'SECRET' && needLink(n) && (
                          <Button kind="primary" onClick={() => openLink(needLink(n) as string)}>
                            Open
                          </Button>
                        )}
                        {n.type === 'SECRET' && (
                          <Button kind="primary" onClick={() => setSecretNeed(n)}>
                            Add to keychain
                          </Button>
                        )}
                        {n.type === 'APPROVAL' && n.blocksSession && (
                          <Button
                            onClick={() => {
                              resume.mutate({
                                id: n.blocksSession!,
                                prompt: 'You have more room now. Continue the task from where you stopped.',
                              });
                              resolve.mutate({ id: n.id, note: 'Approved more room' });
                            }}
                          >
                            Give more room
                          </Button>
                        )}
                        {n.type !== 'SECRET' && (
                          <Button onClick={() => resolve.mutate({ id: n.id, note: 'Done' })}>Mark done</Button>
                        )}
                        <button
                          type="button"
                          className="px-1 text-sm font-medium text-ink-2 hover:text-ink"
                          onClick={() => snooze.mutate({ id: n.id, minutes: 60 })}
                        >
                          Snooze
                        </button>
                      </div>
                    </div>
                  </div>
                );
              })
            )}
          </Panel>

          <section className="flex flex-col gap-0.5">
            <header className="flex items-center justify-between px-0.5 pb-2">
              <h3 className="m-0 text-base font-semibold text-ink">Notifications</h3>
              <button
                type="button"
                className="text-sm font-medium text-ink-2 hover:text-ink disabled:opacity-50"
                disabled={!notes.some((n) => !n.read)}
                onClick={() => markRead.mutate()}
              >
                Mark all read
              </button>
            </header>
            {notes.length === 0 ? (
              <div className="flex items-center gap-2.5 border-t border-border px-0.5 py-2.5 text-sm text-ink-3">
                <Avatar team="rivet" size={28} /> No notifications yet.
              </div>
            ) : (
              notes.slice(0, 8).map((n) => {
                const app = appName(n.appId);
                return (
                  <button
                    key={n.id}
                    type="button"
                    onClick={() => {
                      const link = noteLink(n);
                      if (link) openLink(link);
                    }}
                    className="flex w-full gap-2.5 border-t border-border px-0.5 py-2.5 text-left hover:bg-sunken/60"
                  >
                    <span className="mt-px shrink-0">{noteIcon(n.source, n.text)}</span>
                    <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                      <AgentText
                        text={n.text}
                        className={cx('text-sm leading-4', n.read ? 'text-ink-2' : 'font-medium text-ink')}
                      />
                      <span className="truncate text-xs text-ink-3">{[n.source, app].filter(Boolean).join(' · ')}</span>
                    </div>
                    <div className="flex shrink-0 items-center gap-1.5 self-start">
                      <span className="font-mono text-2xs text-ink-3">{ago(n.at)}</span>
                      <span className={cx('size-1.5 rounded-full', n.read ? 'bg-transparent' : 'bg-plan')} />
                    </div>
                  </button>
                );
              })
            )}
          </section>
        </div>
      </div>

      <AddSecretDialog need={secretNeed} onClose={() => setSecretNeed(null)} />
      <NewSessionDialog open={newOpen} onClose={() => setNewOpen(false)} />
      <PauseStopDialog open={!!pause} onClose={() => setPause(null)} appId={pause?.appId} appName={pause?.appName} />
    </div>
  );
}

const NEED_KIND: Record<
  'SECRET' | 'APPROVAL' | 'DECISION' | 'HUMAN_ONLY',
  { icon: ReactNode; soft: string; text: string }
> = {
  SECRET: { icon: <KeyRound size={14} />, soft: 'bg-dev-soft', text: 'text-dev' },
  APPROVAL: { icon: <CheckCheck size={14} />, soft: 'bg-plan-soft', text: 'text-plan' },
  DECISION: { icon: <Split size={14} />, soft: 'bg-research-soft', text: 'text-research' },
  HUMAN_ONLY: { icon: <UserRound size={14} />, soft: 'bg-sunken', text: 'text-ink-2' },
};

function noteIcon(source: string, text: string): ReactNode {
  const s = `${source} ${text}`.toLowerCase();
  if (/fail|error|loop/.test(s)) return <RotateCcw size={14} className="text-dev" />;
  if (/keychain|secret|key saved/.test(s)) return <KeyRound size={14} className="text-qa" />;
  if (/release|sent to|testers|store/.test(s)) return <Send size={14} className="text-qa" />;
  if (/router|cap|cooling|limit|budget|cost/.test(s)) return <Gauge size={14} className="text-research" />;
  return <Bell size={14} className="text-ink-3" />;
}

/** Ghost 26px row action that gains an outline on row hover (Running now: re-run, stop). */
function RowAction({
  label,
  icon,
  onClick,
  disabled,
}: {
  label: string;
  icon: ReactNode;
  onClick: () => void;
  disabled?: boolean;
}) {
  return (
    <button
      type="button"
      title={label}
      aria-label={label}
      disabled={disabled}
      onClick={(e) => {
        e.stopPropagation();
        onClick();
      }}
      className="inline-flex size-[26px] shrink-0 items-center justify-center rounded-md border border-transparent text-ink-3 hover:bg-sunken hover:text-ink disabled:opacity-40 group-hover:border-border-strong group-hover:bg-surface group-hover:text-ink"
    >
      {icon}
    </button>
  );
}

/** Metro-style main track: one station per phase, done / current / todo. */
function PhaseTrack({ cur }: { cur: number }) {
  return (
    <div className="flex w-full">
      {PHASES.map((p, i) => {
        const inColor = i === 0 ? 'transparent' : i <= cur ? p.color : TRACK_TODO;
        const outColor = i === PHASES.length - 1 ? 'transparent' : i + 1 <= cur ? PHASES[i + 1]!.color : TRACK_TODO;
        const state = i < cur ? 'done' : i === cur ? 'current' : 'todo';
        return (
          <div key={p.code} className="flex h-4 min-w-0 flex-1 items-center" title={`${p.code} ${p.name} · ${state}`}>
            <span className="h-[3px] flex-1" style={{ background: inColor }} />
            {state === 'current' ? (
              <span
                className="size-[14px] shrink-0 rounded-full bg-surface"
                style={{ outline: `3px solid ${p.color}` }}
              />
            ) : state === 'done' ? (
              <span className="size-2.5 shrink-0 rounded-full" style={{ background: p.color }} />
            ) : (
              <span
                className="size-2.5 shrink-0 rounded-full bg-surface"
                style={{ outline: '1.5px solid var(--color-border-strong)' }}
              />
            )}
            <span className="h-[3px] flex-1" style={{ background: outColor }} />
          </div>
        );
      })}
    </div>
  );
}

/** Thin QA track under the main one: runs from Plan to Store, solid up to the current phase. */
function QaTrack({ cur }: { cur: number }) {
  const seg = (from: number) =>
    from < 3 || from >= PHASES.length - 1
      ? 'transparent'
      : from + 1 <= cur
        ? QA
        : 'color-mix(in srgb, var(--color-qa) 20%, transparent)';
  return (
    <div className="flex w-full">
      {PHASES.map((p, i) => (
        <div key={p.code} className="flex h-1 min-w-0 flex-1 items-center">
          <span className="h-0.5 flex-1" style={{ background: i === 0 ? 'transparent' : seg(i - 1) }} />
          <span className="h-0.5 flex-1" style={{ background: seg(i) }} />
        </div>
      ))}
    </div>
  );
}

/** Markdown files of one app, from docs/ and .shipwright/context/. Click opens the file. */
function AppDocs({ appId, onOpen }: { appId: string; onOpen: (abs: string) => void }) {
  const trpc = useTRPC();
  const { data: docs, isLoading } = useQuery(trpc.apps.docs.queryOptions({ id: appId }));
  if (isLoading) return <div className="text-xs text-ink-3">Loading documents…</div>;
  if (!docs?.length)
    return <div className="text-xs text-ink-3">No markdown documents in docs/ or .shipwright/context/ yet.</div>;
  return (
    <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 2xl:grid-cols-3">
      {docs.map((d) => (
        <button
          key={d.abs}
          type="button"
          title={d.abs}
          onClick={() => onOpen(d.abs)}
          className="flex min-w-0 items-center gap-2 rounded-lg border border-border bg-surface px-2.5 py-[7px] text-left hover:border-border-strong"
        >
          <FileText size={13} className="shrink-0 text-ink-3" />
          <span className="min-w-0 flex-1 truncate font-mono text-xs text-ink">{d.path}</span>
          {d.root !== 'docs' && <Tag>context</Tag>}
        </button>
      ))}
    </div>
  );
}

/** Pause (or stop) while the app runs; Resume while it is paused or stopped: one icon that follows its state. */
function AppRowToggle({
  appId,
  name,
  running,
  onPause,
}: {
  appId: string;
  name: string;
  running: number;
  onPause: () => void;
}) {
  const { held, holdKind, act, pending } = useAppRun(appId);
  if (held)
    return (
      <IconBtn
        label={`Resume ${name} (${holdKind === 'stop' ? 'stopped' : 'paused'})`}
        className="text-plan!"
        disabled={pending}
        onClick={(e) => {
          e.stopPropagation();
          act('resume');
        }}
      >
        <Play size={12} />
      </IconBtn>
    );
  return (
    <IconBtn
      label={`Pause or stop ${name}`}
      disabled={!running}
      onClick={(e) => {
        e.stopPropagation();
        onPause();
      }}
    >
      <Pause size={12} />
    </IconBtn>
  );
}
