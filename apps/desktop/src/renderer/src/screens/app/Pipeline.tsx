import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useParams, useSearch } from '@tanstack/react-router';
import { ArrowRight, CircleCheck, FolderOpen, Play } from 'lucide-react';
import { useEffect, useState } from 'react';
import { toast } from 'sonner';
import { AppHeader, useApp } from '../../components/AppHeader';
import { AppHeldBanner, AppRunControls } from '../../components/AppRunControls';
import { RequirementsStrip } from '../../components/RequirementsStrip';
import { stickyRail } from '../../components/StickyHeader';
import { Avatar, Button, Panel, PanelHeader, Switch, Tag } from '../../components/ui';
import { cx, fmtTokens, fmtUsd } from '../../lib/format';
import { useTRPC } from '../../lib/trpc';
import { ModeToggle } from '../Chat';
import { BackendNudges } from './backend/Connect';
import { LogDialog, type LogTarget } from './pipeline/LogDialog';
import {
  BACKEND,
  busy,
  day,
  dayTime,
  LIVE,
  MOBILE,
  mins,
  modulesOf,
  PHASE_TONE,
  PHASE_VERB,
  type Phase,
  type StartPhase,
  tok,
  type View,
  WEB,
} from './pipeline/model';
import { PhaseRow } from './pipeline/PhaseRow';
import { AppBudget, AwakeNow, ChangesCard, NeedsYou } from './pipeline/Rail';
import { SecurityCard } from './pipeline/SecurityCard';
import { TechLeadCard } from './pipeline/TechLead';
import { BeforeBuild } from './workspace/Keys';

function useNow(ms: number) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), ms);
    return () => clearInterval(t);
  }, [ms]);
  return now;
}

/** "docs/03-prd.md · docs/05-modules/" → "03-prd.md · 05-modules/ (8)", counting files in each folder. */
function outputsOf(p: Phase, files: { path: string; dir: boolean }[]): string {
  if (p.id === 'P5') return p.output;
  return p.output
    .split(' · ')
    .map((part) => {
      const rel = part.replace(/^docs\//, '');
      if (!part.endsWith('/')) return rel;
      const n = files.filter((f) => !f.dir && f.path.startsWith(part)).length;
      return n ? `${rel} (${n})` : rel;
    })
    .join(' · ');
}

/** Nothing has run yet: every phase after the intake is idle or skipped and no gate has been decided. */
const fresh = (v: View) =>
  v.phases.every((p) => p.id === 'P0' || (['idle', 'skipped'].includes(p.status) && !p.decision && p.attempt === 0));

export function Pipeline() {
  const { appId } = useParams({ strict: false }) as { appId: string };
  const trpc = useTRPC();
  const qc = useQueryClient();
  const now = useNow(30_000);
  const { app } = useApp(appId);
  const { gate } = useSearch({ strict: false }) as { gate?: string };
  const [log, setLog] = useState<LogTarget>(null);

  const viewQ = useQuery({
    ...trpc.pipeline.view.queryOptions({ appId }),
    refetchInterval: (q) => (q.state.data && busy(q.state.data) ? 5_000 : 30_000),
  });
  const view = viewQ.data;
  const running = !!view && busy(view);
  const { data: stack } = useQuery(trpc.library.stack.queryOptions({ appId }));
  const { data: intake } = useQuery(trpc.docs.read.queryOptions({ appId, path: 'docs/00-intake.md' }));
  const { data: tree } = useQuery({ ...trpc.docs.tree.queryOptions({ appId }), refetchInterval: 30_000 });
  const { data: needs = [] } = useQuery({
    ...trpc.needs.list.queryOptions(),
    refetchInterval: running ? 5_000 : 30_000,
  });
  const { data: live = [] } = useQuery({
    ...trpc.sessions.list.queryOptions({ appId, states: LIVE }),
    refetchInterval: running ? 5_000 : 30_000,
  });
  const { data: roles = [] } = useQuery(trpc.routing.roles.queryOptions());
  const { data: models = [] } = useQuery(trpc.routing.models.queryOptions());

  const invalidate = () => {
    for (const k of [trpc.pipeline.pathKey(), trpc.sessions.pathKey(), trpc.needs.pathKey(), trpc.apps.pathKey()])
      void qc.invalidateQueries({ queryKey: k });
  };
  const start = useMutation(
    trpc.pipeline.start.mutationOptions({
      onSuccess: (_v, input) => {
        toast.success(`${PHASE_VERB[input.phase] ?? input.phase} started`);
        invalidate();
      },
      onError: (e) => toast.error(e.message),
    }),
  );
  const setMode = useMutation(
    trpc.pipeline.setMode.mutationOptions({
      onSuccess: (r) => {
        void qc.invalidateQueries({ queryKey: trpc.pipeline.pathKey() });
        if (r.approved.length) toast.success(`Autopilot approved ${r.approved.join(', ')}`);
      },
      onError: (e) => toast.error(e.message),
    }),
  );
  const setDiscovery = useMutation(
    trpc.pipeline.setDiscovery.mutationOptions({
      onSuccess: () => void qc.invalidateQueries({ queryKey: trpc.pipeline.pathKey() }),
      onError: (e) => toast.error(e.message),
    }),
  );
  const openFolder = useMutation(
    trpc.docs.open.mutationOptions({
      onSuccess: (ok) => !ok && toast.error('Could not open the folder'),
      onError: (e) => toast.error(e.message),
    }),
  );

  const name = view?.app.name ?? app?.name ?? 'App';
  const modelLabel = (id: string) => models.find((m) => m.id === id)?.label ?? id;
  const roleOf = (role: string) => {
    const r = roles.find((x) => x.role === role);
    return { label: r?.label ?? role, team: r?.team ?? 'rivet' };
  };

  // Header: phase tag and the sub line (stack · platforms · started · path).
  const currentPhase = view?.phases.find((p) => p.id === view.current) ?? null;
  const lastDone = view ? [...view.phases].reverse().find((p) => p.status === 'approved') : undefined;
  const tagPhase = currentPhase ?? lastDone ?? null;
  const stackText = stack
    ? [MOBILE[stack.mobile ?? ''], BACKEND[stack.backend ?? ''], stack.web ? WEB[stack.web] : null]
        .filter(Boolean)
        .join(' · ')
    : '';
  const rawPlatforms = intake?.props.platforms;
  const platforms = (Array.isArray(rawPlatforms) ? rawPlatforms : rawPlatforms ? [rawPlatforms] : [])
    .map((x) => x.trim())
    .filter((x) => x && x !== 'none yet')
    .join(', ');
  const startedAt =
    view?.phases
      .map((p) => p.startedAt)
      .filter((x): x is string => !!x)
      .sort()[0] ?? null;
  const path = view?.app.path ?? app?.path ?? '';
  const sub = [stackText, platforms, startedAt ? `started ${day(startedAt)}` : 'not started', path]
    .filter(Boolean)
    .join(' · ');
  const intakeIdea = intake?.body ? (/\*\*Idea\.\*\*\s*(.+)/.exec(intake.body)?.[1]?.trim() ?? null) : null;

  const appNeeds = needs.filter((n) => n.appId === appId && n.status === 'open');
  const agentMinutes = view?.phases.reduce((n, p) => n + p.spend.minutes, 0) ?? 0;
  const files = tree?.files ?? [];
  const isFresh = !!view && fresh(view);
  const p2 = view?.phases.find((p) => p.id === 'P2');
  const discoveryEditable = !!p2 && ['idle', 'skipped'].includes(p2.status) && p2.attempt === 0;
  const budgetPhase = currentPhase ?? lastDone ?? null;

  return (
    <div className="flex w-full flex-col gap-6">
      <AppHeader
        appId={appId}
        tab="pipeline"
        tag={tagPhase && <Tag tone={PHASE_TONE[tagPhase.id] ?? 'neutral'}>{`${tagPhase.id} ${tagPhase.name}`}</Tag>}
        sub={<span title={path}>{sub || 'Loading…'}</span>}
        actions={
          <>
            {view && <ModeToggle mode={view.mode} onChange={(mode) => setMode.mutate({ appId, mode })} />}
            <Button onClick={() => openFolder.mutate({ appId })}>
              <FolderOpen size={14} />
              Open folder
            </Button>
            {/* Pause app · Stop app while it runs; Resume app while it is paused or stopped (one toggle). */}
            <AppRunControls appId={appId} />
          </>
        }
      />

      <AppHeldBanner appId={appId} name={name} />
      {/* What waits on you comes first, above the phases (questions, keys, sign-offs), not in the side rail. */}
      {appNeeds.length > 0 && <NeedsYou appId={appId} appName={name} needs={appNeeds} />}
      {view?.phases.find((p) => p.id === 'P5')?.status === 'approved' && <BuiltBanner view={view} />}
      <BackendNudges appId={appId} />
      {view?.next && <RequirementsStrip appId={appId} phase={view.next} />}
      <BeforeBuild appId={appId} />

      <div className="flex w-full flex-col gap-6 xl:flex-row xl:items-start">
        <Panel className="flex-1">
          <header className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 border-b border-border px-[18px] py-[14px]">
            <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
              <h3 className="m-0 text-base font-semibold text-ink">Phases</h3>
              {view && (
                <span className="font-mono text-xs text-ink-3">
                  {tok(view.totals.freshTokens)} tokens · {fmtUsd(view.totals.usd)} · {mins(agentMinutes)} agent time
                </span>
              )}
            </div>
            <span className="text-xs text-qa">QA runs beside every phase from Plan on</span>
          </header>

          {viewQ.isError && <div className="px-[18px] py-6 text-sm text-dev">{viewQ.error.message}</div>}
          {!view && !viewQ.isError && <div className="px-[18px] py-6 text-sm text-ink-3">Loading the pipeline…</div>}

          {view && isFresh && (
            <EmptyStart
              view={view}
              name={name}
              starting={start.isPending}
              onStart={(phase) => start.mutate({ appId, phase })}
              discoveryEditable={discoveryEditable}
              onDiscovery={(on) => setDiscovery.mutate({ appId, on })}
              discoveryBusy={setDiscovery.isPending}
            />
          )}

          {view?.phases.map((p, i) => (
            <PhaseRow
              key={p.id}
              view={view}
              index={i}
              appId={appId}
              now={now}
              outputs={outputsOf(p, files)}
              intakeIdea={intakeIdea}
              hideStart={isFresh}
              onStart={(phase) => start.mutate({ appId, phase })}
              starting={start.isPending}
              modelLabel={modelLabel}
              files={files}
              focusGate={gate === p.id.replace('P', 'g')}
              onLog={(phase, step) => setLog({ phase, step })}
            />
          ))}
        </Panel>

        <aside className={cx('flex w-full shrink-0 flex-col gap-4 xl:w-[320px]', stickyRail)}>
          <ChangesCard appId={appId} />
          <TechLeadCard lead={view?.techLead} />
          <SecurityCard appId={appId} build={view?.phases.find((p) => p.id === 'P5')} />
          <ModuleTokens view={view} />
          <AppBudget
            budgetUsd={app?.budgetUsd ?? 0}
            spend={app?.spend ?? null}
            phase={budgetPhase ? { name: budgetPhase.name, usd: budgetPhase.spend.usd } : null}
          />
          <AwakeNow sessions={live} roleOf={roleOf} modelLabel={modelLabel} now={now} appName={name} />
        </aside>
      </div>

      <LogDialog appId={appId} target={log} onClose={() => setLog(null)} />
    </div>
  );
}

/** G5 is approved: the app is built and tested; Release (P6) and Store (P7) publish it. */
function BuiltBanner({ view }: { view: View }) {
  const p5 = view.phases.find((p) => p.id === 'P5');
  const mods = p5 ? modulesOf(p5).length : 0;
  const at = p5?.decision?.at;
  return (
    <div
      className="flex w-full flex-wrap items-center gap-4 rounded-xl border border-qa/40 bg-surface px-5 py-4"
      data-testid="built-banner"
    >
      <div className="flex size-10 shrink-0 items-center justify-center rounded-xl bg-qa-soft text-qa">
        <CircleCheck size={20} />
      </div>
      <div className="flex min-w-[260px] flex-1 flex-col gap-[3px]">
        <h2 className="m-0 text-[17px] font-semibold tracking-[-0.2px] text-ink">Built and tested</h2>
        <p className="m-0 text-sm text-ink-2">
          {view.app.name} passed G5{at ? ` on ${dayTime(at)}` : ''}: {mods} module{mods === 1 ? '' : 's'} merged into
          main, checks and security reviewed, device QA run.{' '}
          {view.done ? 'Released and signed off for the stores.' : 'Release (P6) and Store (P7) come next.'}
        </p>
      </div>
      <Link
        to="/apps/$appId/docs"
        params={{ appId: view.app.id }}
        className="inline-flex items-center gap-1 text-sm font-medium text-ink-2 hover:text-ink"
      >
        Documents <ArrowRight size={13} />
      </Link>
    </div>
  );
}

/** Nothing has started: say what comes next, one primary action, and the Discovery switch. */
function EmptyStart({
  view,
  name,
  starting,
  onStart,
  discoveryEditable,
  onDiscovery,
  discoveryBusy,
}: {
  view: View;
  name: string;
  starting: boolean;
  onStart: (phase: StartPhase) => void;
  discoveryEditable: boolean;
  onDiscovery: (on: boolean) => void;
  discoveryBusy: boolean;
}) {
  const research = view.discovery;
  const phaseId = research ? 'P2' : 'P3';
  const phase = view.phases.find((p) => p.id === phaseId);
  const estimate = phase?.steps.reduce((n, s) => n + s.estimate.usd, 0) ?? 0;
  const intake = view.phases.find((p) => p.id === 'P0')?.status === 'approved';
  const canStart = view.next === phaseId && intake;
  return (
    <div className="flex flex-col items-center gap-2 border-b border-border bg-hover px-[18px] py-8 text-center">
      <Avatar team="rivet" size={52} />
      <div className="text-md font-semibold text-ink">
        {intake ? `Next for ${name}: ${research ? 'Research' : 'Plan'}` : `${name} has no intake yet`}
      </div>
      <p className="m-0 max-w-[520px] text-sm leading-[17px] text-ink-2">
        {!intake
          ? 'The pipeline starts from docs/00-intake.md: the idea, the stack and the references. Add it to the app folder, then come back here.'
          : research
            ? 'Two analysts study the market and the references in your intake on their own, then a third reconciles them into a go / no-go verdict. You decide at G2 before any planning starts.'
            : 'Discovery is off, so planning starts from your intake: the PM writes the PRD, the architect splits it into modules and QA checks every acceptance criterion is testable. You sign at G3.'}
      </p>
      <div className="flex flex-wrap items-center justify-center gap-3 pt-2">
        <Button kind="primary" size="md" disabled={!canStart || starting} onClick={() => onStart(phaseId)}>
          <Play size={14} />
          {starting ? 'Starting…' : `Start ${research ? 'Research' : 'Plan'}`}
        </Button>
        {estimate > 0 && <span className="font-mono text-xs text-ink-3">≈ {fmtUsd(estimate)} estimated</span>}
        <Link
          to="/apps/$appId/plan"
          params={{ appId: view.app.id }}
          className="inline-flex items-center gap-1 text-sm font-medium text-ink-2 hover:text-ink"
        >
          Review build plan <ArrowRight size={13} />
        </Link>
      </div>
      {discoveryEditable && (
        <div className="mt-2 flex items-center gap-2.5 rounded-lg border border-border bg-surface px-3 py-2 text-left">
          <Switch checked={view.discovery} onChange={(on) => !discoveryBusy && onDiscovery(on)} label="Discovery" />
          <div className="flex flex-col">
            <span className="text-sm font-medium text-ink">Discovery {view.discovery ? 'on' : 'off'}</span>
            <span className="text-xs text-ink-3">
              {view.discovery ? 'Research the market first (Research, gate G2)' : 'Skip Research: you brought the idea'}
            </span>
          </div>
        </div>
      )}
    </div>
  );
}

/** Tokens and cost per module across every phase (design screens, build lanes, bug rounds), biggest first. */
function ModuleTokens({ view }: { view: View | undefined }) {
  const rows = new Map<string, { module: string; tokens: number; cache: number; usd: number; sessions: number }>();
  for (const p of view?.phases ?? [])
    for (const m of p.moduleSpend ?? []) {
      const c = rows.get(m.module) ?? { module: m.module, tokens: 0, cache: 0, usd: 0, sessions: 0 };
      c.tokens += m.tokens;
      c.cache += m.cache;
      c.usd += m.usd;
      c.sessions += m.sessions;
      rows.set(m.module, c);
    }
  const list = [...rows.values()].sort((a, b) => b.tokens - a.tokens);
  if (!list.length) return null;
  const max = Math.max(1, ...list.map((r) => r.tokens));
  const total = list.reduce((n, r) => n + r.tokens, 0);
  return (
    <Panel>
      <PanelHeader
        title="Tokens by module"
        count={`${fmtTokens(total)} · ${total ? Math.round((list.reduce((n, r) => n + r.cache, 0) / total) * 100) : 0}% cache`}
        divider
      />
      <ul className="m-0 flex list-none flex-col gap-2.5 p-[18px] pt-3" data-testid="module-tokens">
        {list.map((r) => (
          <li key={r.module} className="flex flex-col gap-1">
            <div className="flex items-baseline gap-2 text-xs">
              <span className="min-w-0 flex-1 truncate font-medium text-ink">{r.module}</span>
              <span className="font-mono tabular-nums text-ink-2">{fmtTokens(r.tokens)}</span>
              <span className="w-[52px] text-right font-mono tabular-nums text-ink-3">{fmtUsd(r.usd)}</span>
            </div>
            <div
              className="flex h-1.5 overflow-hidden rounded-full bg-sunken"
              title={`${r.sessions} session${r.sessions === 1 ? '' : 's'} · ${r.tokens ? Math.round((r.cache / r.tokens) * 100) : 0}% from cache`}
            >
              <span className="bg-qa/70" style={{ width: `${(r.cache / max) * 100}%` }} />
              <span className="bg-plan" style={{ width: `${((r.tokens - r.cache) / max) * 100}%` }} />
            </div>
          </li>
        ))}
      </ul>
    </Panel>
  );
}
