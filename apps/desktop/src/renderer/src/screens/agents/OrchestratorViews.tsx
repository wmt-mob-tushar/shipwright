/**
 * Agents › Orchestrator (Pencil 20b Board view, 20c Graph view): Rivet's run plan across every app (or one app on its
 * Agents tab). The bar on top says what Rivet is doing and switches List · Board · Graph; Board is a kanban of the
 * current phase's steps (Queued · Running · Needs you · Done today); Graph is the dependency graph Rivet → app phase →
 * steps by order → gate, with the critical path underneath.
 */
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import type { inferRouterOutputs } from '@trpc/server';
import {
  Check,
  Columns3,
  CornerDownRight,
  Eye,
  Flag,
  KeyRound,
  List,
  Network,
  Pause,
  Play,
  Route,
  Square,
} from 'lucide-react';
import type { ReactNode } from 'react';
import { AppRunControls } from '../../components/AppRunControls';
import { FlowLink, LiveRoute } from '../../components/Flow';
import { needLink, useOpenLink } from '../../components/LiveNotifications';
import { Avatar, Button, Panel } from '../../components/ui';
import { cx } from '../../lib/format';
import { tokenVar } from '../../lib/theme';
import { type AppRouter, useTRPC } from '../../lib/trpc';

type Orch = inferRouterOutputs<AppRouter>['pipeline']['orchestrator'];
type OApp = Orch['apps'][number];
type OStep = NonNullable<OApp['current']>['steps'][number];
type ONeed = OApp['needs'][number];
export type OrchView = 'list' | 'board' | 'graph';

const LIVE = ['starting', 'running', 'pausing'];
const DONE = ['ended'];

export function useOrchestrator(scope?: string) {
  const trpc = useTRPC();
  const { data } = useQuery({ ...trpc.pipeline.orchestrator.queryOptions(), refetchInterval: 3000 });
  const { data: models = [] } = useQuery(trpc.routing.models.queryOptions());
  const apps = (data?.apps ?? []).filter((a) => !scope || a.id === scope);
  const modelLabel = (id: string) => models.find((m) => m.id === id)?.label ?? id;
  const done = (data?.doneToday ?? []).filter((d) => !scope || d.appId === scope);
  return { data, apps, done, modelLabel };
}

/** Where one step is on the board. */
function columnOf(s: OStep): 'running' | 'queued' | 'done' | 'failed' {
  if (s.session && LIVE.includes(s.session.state)) return 'running';
  if (s.session && DONE.includes(s.session.state)) return 'done';
  if (s.run && ['passed', 'skipped'].includes(s.run.status)) return 'done';
  if (s.cached) return 'done';
  if (s.session?.state === 'failed' || s.run?.status === 'failed') return 'failed';
  return 'queued';
}

const code = (a: OApp, s: OStep) => `${a.current?.id ?? ''} · ${s.id}`;
const titleOf = (s: OStep) => s.title.replace(/^[^·]*·\s*/, '');
const progress = (s: OStep) =>
  s.estimateFresh > 0 ? Math.max(4, Math.min(95, Math.round((s.fresh / s.estimateFresh) * 100))) : 10;
const mins = (from?: string | null, to?: string | null) => {
  if (!from) return '';
  const m = Math.max(1, Math.round(((to ? Date.parse(to) : Date.now()) - Date.parse(from)) / 60_000));
  return m < 60 ? `${m}m` : `${Math.floor(m / 60)}h${String(m % 60).padStart(2, '0')}`;
};

// ---------------------------------------------------------------- the bar

export function OrchestratorBar({
  scope,
  view,
  onView,
  onPause,
  canPause,
  actions,
}: {
  scope?: string;
  view: OrchView;
  onView: (v: OrchView) => void;
  onPause: () => void;
  canPause: boolean;
  actions?: ReactNode;
}) {
  const { apps, done } = useOrchestrator(scope);
  const trpc = useTRPC();
  const qc = useQueryClient();
  const resumeAll = useMutation(
    trpc.sessions.resumeAll.mutationOptions({ onSuccess: () => void qc.invalidateQueries() }),
  );
  const steps = apps.flatMap((a) => (a.current?.steps ?? []).map((s) => ({ a, s })));
  const running = steps.filter(({ s }) => columnOf(s) === 'running').length;
  const queued = steps.filter(({ s }) => columnOf(s) === 'queued').length;
  const needs = apps.reduce((n, a) => n + a.needs.length, 0);
  const inPhase = apps.filter((a) => a.current);
  const gate = inPhase.find((a) => a.current?.gate && a.current.status !== 'approved');
  return (
    <Panel className="shrink-0" data-testid="orchestrator-bar">
      <div className="flex flex-wrap items-center gap-x-5 gap-y-3 px-4 py-3">
        <div className="flex min-w-[260px] flex-1 items-center gap-3">
          <Avatar team="rivet" size={40} />
          <div className="flex min-w-0 flex-col">
            <span className="text-md font-semibold text-ink">
              {inPhase.length
                ? `Rivet is orchestrating ${inPhase.length} app${inPhase.length === 1 ? '' : 's'} · ${steps.length} tasks`
                : 'Rivet is idle: no app is in a phase'}
            </span>
            <span className="truncate text-sm text-ink-3">
              {gate?.current
                ? `${gate.current.name} · gate ${gate.current.gate} for ${gate.name}${gate.current.status === 'gate' ? ': waiting for you' : ''}`
                : 'Runs each phase in order and stops at the gates for you'}
            </span>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-4 text-sm text-ink-2">
          <Count dot="bg-plan" n={running} label="running" />
          <Count dot="bg-research" n={needs} label="need you" />
          <Count dot="bg-ink-3" n={queued} label="queued" />
          <Count dot="bg-qa" n={done.length} label="done" />
        </div>
        <div role="tablist" aria-label="View" className="flex rounded-lg bg-sunken p-0.5">
          {(
            [
              ['list', 'List', <List key="l" size={13} />],
              ['board', 'Board', <Columns3 key="b" size={13} />],
              ['graph', 'Graph', <Network key="g" size={13} />],
            ] as const
          ).map(([id, label, icon]) => (
            <button
              key={id}
              type="button"
              role="tab"
              aria-selected={view === id}
              onClick={() => onView(id)}
              className={cx(
                'flex items-center gap-1.5 rounded-md px-3 py-1 text-sm',
                view === id ? 'bg-surface font-semibold text-ink shadow-sm' : 'text-ink-2 hover:text-ink',
              )}
            >
              {icon} {label}
            </button>
          ))}
        </div>
        <div className="flex items-center gap-2">
          {actions}
          {scope ? (
            <AppRunControls appId={scope} />
          ) : (
            <>
              {apps.some((a) => a.hold) && (
                <Button kind="primary" disabled={resumeAll.isPending} onClick={() => resumeAll.mutate({})}>
                  <Play size={14} /> Resume all
                </Button>
              )}
              <Button onClick={onPause} disabled={!canPause}>
                <Pause size={14} /> Pause all
              </Button>
              <Button kind="danger" className="text-dev!" onClick={onPause} disabled={!canPause}>
                <Square size={14} /> Stop all
              </Button>
            </>
          )}
        </div>
      </div>
    </Panel>
  );
}

function Count({ dot, n, label }: { dot: string; n: number; label: string }) {
  return (
    <span className="flex items-center gap-1.5 whitespace-nowrap">
      <span className={cx('size-2 rounded-full', dot)} />
      {n} {label}
    </span>
  );
}

// ---------------------------------------------------------------- board

function AppTag({ a, right }: { a: OApp; right?: string }) {
  return (
    <div className="flex items-center gap-1.5 text-xs text-ink-2">
      <span className="size-2 shrink-0 rounded-full" style={{ background: a.color }} />
      <span className="min-w-0 flex-1 truncate">{a.name}</span>
      {right && <span className="shrink-0 font-mono text-2xs text-ink-3">{right}</span>}
    </div>
  );
}

function Agent({ team, label, model, right }: { team: string; label: string; model: string; right?: ReactNode }) {
  return (
    <div className="flex items-center gap-2">
      <Avatar team={team as never} size={28} />
      <div className="flex min-w-0 flex-1 flex-col">
        <span className="truncate text-sm text-ink">{label}</span>
        <span className="truncate text-xs text-ink-3">{model}</span>
      </div>
      {right}
    </div>
  );
}

const card = 'flex flex-col gap-2.5 rounded-xl border border-border bg-surface p-3 shadow-xs';

function Column({
  title,
  dot,
  n,
  children,
  foot,
  testId,
}: {
  title: string;
  dot: string;
  n: number;
  children: ReactNode;
  foot?: ReactNode;
  testId: string;
}) {
  return (
    <section className="flex min-w-[250px] flex-1 flex-col gap-2.5 rounded-xl bg-sunken/70 p-2.5" data-testid={testId}>
      <header className="flex items-center gap-2 px-1 py-1">
        <span className={cx('size-2 rounded-full', dot)} />
        <span className="text-sm font-semibold text-ink">{title}</span>
        <span className="rounded-md bg-surface px-1.5 font-mono text-2xs text-ink-3">{n}</span>
      </header>
      {children}
      {foot}
    </section>
  );
}

export function BoardView({ scope }: { scope?: string }) {
  const { apps, done, modelLabel } = useOrchestrator(scope);
  const steps = apps.flatMap((a) => (a.current?.steps ?? []).map((s) => ({ a, s })));
  const running = steps.filter(({ s }) => columnOf(s) === 'running');
  const queued = steps.filter(({ s }) => ['queued', 'failed'].includes(columnOf(s)));
  const needs = apps.flatMap((a) => a.needs.map((n) => ({ a, n })));
  const appOf = (id: string | null) => apps.find((a) => a.id === id);
  return (
    <div className="flex gap-3 overflow-x-auto pb-2" data-testid="orchestrator-board">
      <Column
        title="Queued"
        dot="bg-ink-3"
        n={queued.length}
        testId="col-queued"
        foot={
          queued.length > 0 && (
            <div className="rounded-lg border border-dashed border-border px-3 py-2 text-xs text-ink-3">
              Rivet starts these when their inputs land
            </div>
          )
        }
      >
        {queued.map(({ a, s }) => (
          <div key={`${a.id}:${s.id}`} className={card}>
            <AppTag a={a} right={code(a, s)} />
            <span className="text-sm font-semibold text-ink">{titleOf(s)}</span>
            {s.after.length > 0 && (
              <span className="flex items-center gap-1 text-xs text-ink-3">
                <CornerDownRight size={12} /> after {s.after.join(', ')}
              </span>
            )}
            <Agent
              team={s.team}
              label={s.label}
              model={s.kind === 'agent' ? 'picked when it starts' : 'script · no tokens'}
              right={
                <span className={cx('font-mono text-2xs', columnOf(s) === 'failed' ? 'text-dev' : 'text-ink-3')}>
                  {columnOf(s) === 'failed' ? 'failed' : s.blocked ? 'blocked' : 'waiting'}
                </span>
              }
            />
          </div>
        ))}
      </Column>
      <Column title="Running" dot="bg-plan" n={running.length} testId="col-running">
        {running.map(({ a, s }) => (
          <Link
            key={`${a.id}:${s.id}`}
            to="/agents/sessions"
            search={{ id: s.session?.id }}
            className={cx(card, 'no-underline hover:border-border-strong')}
          >
            <AppTag a={a} right={code(a, s)} />
            <span className="text-sm font-semibold text-ink">{titleOf(s)}</span>
            <div className="flex items-center gap-2">
              <div className="h-1 flex-1 overflow-hidden rounded-full bg-sunken">
                <div className="h-full rounded-full bg-plan" style={{ width: `${progress(s)}%` }} />
              </div>
              <span className="font-mono text-2xs text-ink-3">{progress(s)}%</span>
            </div>
            <Agent
              team={s.team}
              label={s.label}
              model={modelLabel(s.session?.model ?? '')}
              right={
                <span className="flex items-center gap-1 font-mono text-2xs text-ink-3">
                  <FlowLink active width={18} /> {mins(s.session?.startedAt)}
                </span>
              }
            />
          </Link>
        ))}
      </Column>
      <Column title="Needs you" dot="bg-research" n={needs.length} testId="col-needs">
        {needs.map(({ a, n }) => (
          <NeedCard key={n.id} a={a} n={n} />
        ))}
      </Column>
      <Column title="Done today" dot="bg-qa" n={done.length} testId="col-done">
        {done.slice(0, 12).map((d) => {
          const a = appOf(d.appId);
          return (
            <Link
              key={d.id}
              to="/agents/sessions"
              search={{ id: d.id }}
              className={cx(card, 'no-underline hover:border-border-strong')}
            >
              {a && <AppTag a={a} />}
              <span className="text-sm font-semibold text-ink">{d.task.replace(/^P\d\s+/, '')}</span>
              <Agent
                team="rivet"
                label={d.role}
                model={modelLabel(d.model)}
                right={
                  <span className="flex items-center gap-1 font-mono text-2xs text-qa">
                    <Check size={12} /> {mins(d.startedAt, d.lastEventAt)}
                  </span>
                }
              />
            </Link>
          );
        })}
        {done.length > 12 && <span className="px-2 text-xs text-ink-3">and {done.length - 12} more</span>}
      </Column>
    </div>
  );
}

function NeedCard({ a, n }: { a: OApp; n: ONeed }) {
  const secret = n.type === 'SECRET';
  const openLink = useOpenLink();
  return (
    <div className={cx(card, 'border-research/60')}>
      <AppTag a={a} right={n.type.replace('_', '-').toLowerCase()} />
      <span className="text-sm font-semibold text-ink">{n.title}</span>
      {n.detail && (
        <span className="line-clamp-3 rounded-lg bg-research-soft px-2.5 py-1.5 text-xs text-research">{n.detail}</span>
      )}
      <div className="flex justify-end">
        {secret ? (
          <Link
            to="/settings/keychain"
            className="inline-flex items-center gap-1.5 rounded-lg bg-ink px-3 py-1.5 text-sm font-medium text-on-ink no-underline"
          >
            <KeyRound size={13} /> Add key
          </Link>
        ) : (
          <Button kind="primary" onClick={() => openLink(needLink({ ...n, appId: a.id }) ?? `/apps/${a.id}`)}>
            <Eye size={13} /> Review
          </Button>
        )}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- graph

/** The current phase's steps in columns by order: a step sits one column after the last step it waits for. */
function layers(steps: OStep[]): OStep[][] {
  const depth = new Map<string, number>();
  const ids = new Set(steps.map((s) => s.id));
  const d = (s: OStep, seen = new Set<string>()): number => {
    if (depth.has(s.id)) return depth.get(s.id) as number;
    if (seen.has(s.id)) return 0;
    seen.add(s.id);
    const deps = s.after.filter((x) => ids.has(x)).map((x) => steps.find((y) => y.id === x) as OStep);
    const v = deps.length ? Math.max(...deps.map((x) => d(x, seen))) + 1 : 0;
    depth.set(s.id, v);
    return v;
  };
  for (const s of steps) d(s);
  const out: OStep[][] = [];
  for (const s of steps) {
    const i = depth.get(s.id) ?? 0;
    out[i] = [...(out[i] ?? []), s];
  }
  return out.filter(Boolean);
}

const STATE_BORDER: Record<string, string> = {
  running: 'border-plan',
  queued: 'border-border',
  done: 'border-qa/50 bg-qa-soft/40',
  failed: 'border-dev',
};

function GraphNode({ s, a, modelLabel }: { s: OStep; a: OApp; modelLabel: (id: string) => string }) {
  const col = columnOf(s);
  const need = a.needs.some((n) => n.blocksSession && n.blocksSession === s.session?.id);
  return (
    <div
      className={cx(
        'flex h-full w-[200px] flex-col justify-between gap-1.5 rounded-xl border-[1.5px] bg-surface p-2.5',
        need ? 'border-research' : STATE_BORDER[col],
      )}
      data-testid={`gnode-${s.id}`}
    >
      <div className="flex items-center gap-2">
        <Avatar team={s.team as never} size={28} />
        <div className="flex min-w-0 flex-col">
          <span className="truncate text-sm font-semibold text-ink" title={s.title}>
            {titleOf(s)}
          </span>
          <span className="truncate text-xs text-ink-3">
            {s.label}
            {s.session ? ` · ${modelLabel(s.session.model)}` : ''}
          </span>
        </div>
      </div>
      <div className="flex items-center justify-between">
        <span
          className={cx(
            'rounded-md px-1.5 py-px text-2xs font-medium',
            need
              ? 'bg-research-soft text-research'
              : col === 'running'
                ? 'bg-plan-soft text-plan'
                : col === 'done'
                  ? 'bg-qa-soft text-qa'
                  : col === 'failed'
                    ? 'bg-dev-soft text-dev'
                    : 'bg-sunken text-ink-3',
          )}
        >
          {need ? 'Needs you' : col === 'queued' ? 'Queued' : col[0]?.toUpperCase() + col.slice(1)}
        </span>
        {col === 'running' && <FlowLink active width={18} />}
        <span className="font-mono text-2xs text-ink-3">{s.id}</span>
      </div>
    </div>
  );
}

// ---------- graph canvas: the same look as the provider routing tree (nodes over one SVG of curves) ----------

const NODE_W = 200;
const NODE_H = 76;
const GAP_Y = 12;
const COL_GAP = 64;
const RIVET_W = 140;
const RIVET_H = 128;
const APP_W = 150;
const APP_H = 54;
const GATE_W = 132;
const GATE_H = 30;
const PAD = 16;
const TOP = 30;
const BLOCK_GAP = 28;

const curve = (x1: number, y1: number, x2: number, y2: number) => {
  const mx = (x1 + x2) / 2;
  return `M${x1},${y1} C${mx},${y1} ${mx},${y2} ${x2},${y2}`;
};

/**
 * Rivet → each app's phase → its steps by dependency → the gate, laid out as columns with curved links along the
 * real `after` edges. A link into a step that runs now carries a moving pulse (LiveRoute); links into finished
 * steps are green; the rest are quiet lines.
 */
function DependencyCanvas({ apps, modelLabel }: { apps: OApp[]; modelLabel: (id: string) => string }) {
  type Box = { x: number; y: number; w: number; h: number };
  const appX = PAD + RIVET_W + 56;
  const col0 = appX + APP_W + COL_GAP;
  const blocks: {
    a: OApp;
    app: Box;
    nodes: Map<string, Box>;
    cols: OStep[][];
    gate: Box | null;
  }[] = [];
  let top = TOP;
  let width = col0;
  for (const a of apps) {
    const cols = layers(a.current?.steps ?? []);
    const tallest = Math.max(1, ...cols.map((c) => c.length));
    const blockH = Math.max(APP_H, tallest * (NODE_H + GAP_Y) - GAP_Y);
    const nodes = new Map<string, Box>();
    cols.forEach((c, i) => {
      const colH = c.length * (NODE_H + GAP_Y) - GAP_Y;
      c.forEach((st, k) => {
        nodes.set(st.id, {
          x: col0 + i * (NODE_W + COL_GAP),
          y: top + (blockH - colH) / 2 + k * (NODE_H + GAP_Y),
          w: NODE_W,
          h: NODE_H,
        });
      });
    });
    const gateX = col0 + cols.length * (NODE_W + COL_GAP);
    const gate = a.current?.gate ? { x: gateX, y: top + (blockH - GATE_H) / 2, w: GATE_W, h: GATE_H } : null;
    width = Math.max(width, gate ? gateX + GATE_W : gateX - COL_GAP);
    blocks.push({ a, cols, nodes, gate, app: { x: appX, y: top + (blockH - APP_H) / 2, w: APP_W, h: APP_H } });
    top += blockH + BLOCK_GAP;
  }
  const H = Math.max(top - BLOCK_GAP + PAD, RIVET_H + TOP + PAD);
  const W = width + PAD;
  const rivet: Box = { x: PAD, y: TOP + (H - TOP - PAD - RIVET_H) / 2, w: RIVET_W, h: RIVET_H };
  const right = (b: Box) => [b.x + b.w, b.y + b.h / 2] as const;
  const left = (b: Box) => [b.x, b.y + b.h / 2] as const;

  type Edge = { key: string; d: string; state: 'live' | 'done' | 'idle' };
  const edges: Edge[] = [];
  const stateOf = (st: OStep): Edge['state'] =>
    columnOf(st) === 'running' ? 'live' : columnOf(st) === 'done' ? 'done' : 'idle';
  for (const b of blocks) {
    const steps = b.a.current?.steps ?? [];
    const live = steps.some((st) => columnOf(st) === 'running');
    edges.push({ key: `r-${b.a.id}`, d: curve(...right(rivet), ...left(b.app)), state: live ? 'live' : 'idle' });
    for (const st of steps) {
      const to = b.nodes.get(st.id);
      if (!to) continue;
      const deps = st.after.filter((x) => b.nodes.has(x));
      if (!deps.length)
        edges.push({ key: `a-${b.a.id}-${st.id}`, d: curve(...right(b.app), ...left(to)), state: stateOf(st) });
      for (const dep of deps)
        edges.push({
          key: `${b.a.id}-${dep}-${st.id}`,
          d: curve(...right(b.nodes.get(dep) as Box), ...left(to)),
          state: stateOf(st),
        });
    }
    if (b.gate)
      for (const st of b.cols.at(-1) ?? []) {
        const from = b.nodes.get(st.id);
        if (from)
          edges.push({
            key: `g-${b.a.id}-${st.id}`,
            d: curve(...right(from), ...left(b.gate)),
            state: columnOf(st) === 'done' ? 'done' : 'idle',
          });
      }
  }
  const labels: [string, number][] = [
    ['Orchestrator', PAD],
    ['App phase', appX],
    ...(blocks.some((b) => b.cols.length) ? ([['Steps, by dependency', col0]] as [string, number][]) : []),
  ];

  return (
    <div className="relative rounded-lg bg-sunken" style={{ width: W, height: H }} data-testid="orchestrator-canvas">
      <svg className="pointer-events-none absolute inset-0" width={W} height={H} aria-hidden>
        {edges
          .filter((e) => e.state !== 'live')
          .map((e) => (
            <path
              key={e.key}
              d={e.d}
              fill="none"
              stroke={tokenVar(e.state === 'done' ? 'qa' : 'border-strong')}
              strokeWidth={1.5}
              strokeOpacity={e.state === 'done' ? 0.6 : 0.9}
            />
          ))}
        {edges
          .filter((e) => e.state === 'live')
          .map((e, i) => (
            <LiveRoute key={e.key} d={e.d} color={tokenVar('plan')} delay={i * 0.45} />
          ))}
      </svg>
      {labels.map(([l, x]) => (
        <span
          key={l}
          className="absolute top-2.5 font-mono text-2xs font-semibold uppercase tracking-[0.6px] text-ink-3"
          style={{ left: x }}
        >
          {l}
        </span>
      ))}
      <div
        className="absolute flex flex-col items-center justify-center gap-1.5 rounded-xl border-[1.5px] border-ink bg-surface"
        style={{ left: rivet.x, top: rivet.y, width: rivet.w, height: rivet.h }}
      >
        <Avatar team="rivet" size={52} />
        <span className="text-md font-semibold text-ink">Rivet</span>
        <span className="text-xs text-ink-3">Orchestrator</span>
      </div>
      {blocks.map((b) => (
        <div key={b.a.id} data-testid={`grow-${b.a.id}`}>
          <Link
            to="/apps/$appId"
            params={{ appId: b.a.id }}
            className="absolute flex flex-col justify-center rounded-lg border border-border/70 border-l-[3px] bg-surface px-3 no-underline shadow-xs"
            style={{ left: b.app.x, top: b.app.y, width: b.app.w, height: b.app.h, borderLeftColor: b.a.color }}
          >
            <span className="truncate text-sm font-semibold text-ink">{b.a.name}</span>
            <span className="truncate text-xs text-ink-3">{b.a.current?.name} phase</span>
          </Link>
          {(b.a.current?.steps ?? []).map((st) => {
            const box = b.nodes.get(st.id);
            return box ? (
              <div key={st.id} className="absolute" style={{ left: box.x, top: box.y, width: box.w, height: box.h }}>
                <GraphNode s={st} a={b.a} modelLabel={modelLabel} />
              </div>
            ) : null;
          })}
          {b.gate && (
            <span
              className="absolute flex items-center justify-center gap-1.5 rounded-full border border-border bg-surface px-3 text-xs text-ink-2"
              style={{ left: b.gate.x, top: b.gate.y, width: b.gate.w, height: b.gate.h }}
            >
              <Flag size={12} /> {b.a.current?.gate} · {b.a.current?.name}
            </span>
          )}
        </div>
      ))}
    </div>
  );
}

export function GraphView({ scope }: { scope?: string }) {
  const { apps, modelLabel } = useOrchestrator(scope);
  const inPhase = apps.filter((a) => a.current);
  const blocked = inPhase.flatMap((a) => a.needs.map((n) => ({ a, n })));
  const first = blocked[0];
  return (
    <Panel className="shrink-0" data-testid="orchestrator-graph">
      <div className="flex flex-wrap items-center gap-3 border-b border-border px-4 py-3">
        <span className="text-md font-semibold text-ink">Dependency graph</span>
        <span className="text-xs text-ink-3">laid out by Rivet · updates live</span>
        <span className="flex-1" />
        {(
          [
            ['border-plan', 'Running'],
            ['border-research', 'Needs you'],
            ['border-border', 'Queued'],
            ['border-qa/50 bg-qa-soft/40', 'Done'],
          ] as const
        ).map(([c, l]) => (
          <span key={l} className="flex items-center gap-1.5 text-xs text-ink-2">
            <span className={cx('size-3 rounded-[4px] border-[1.5px]', c)} /> {l}
          </span>
        ))}
      </div>
      <div className="overflow-x-auto p-5">
        {inPhase.length === 0 ? (
          <div className="py-10 text-center text-sm text-ink-3">No app is in a phase right now.</div>
        ) : (
          <DependencyCanvas apps={inPhase} modelLabel={modelLabel} />
        )}
      </div>
      <div className="flex flex-wrap items-center gap-3 border-t border-border px-4 py-3">
        <Route size={14} className="text-ink-3" />
        <span className="text-sm font-semibold text-ink">Critical path</span>
        <span className="min-w-0 flex-1 truncate text-sm text-ink-2">
          {first
            ? `${first.a.name}: "${first.n.title}" waits for you → ${first.a.current?.gate ?? 'next gate'}`
            : inPhase.length
              ? inPhase
                  .map(
                    (a) =>
                      `${a.name}: ${(a.current?.steps ?? []).filter((s) => columnOf(s) !== 'done').length} step(s) left → ${a.current?.gate ?? 'done'}`,
                  )
                  .join(' · ')
              : 'Nothing is running'}
        </span>
        {first && (
          <Link
            to={/logo/i.test(first.n.title) ? '/apps/$appId/design' : '/apps/$appId'}
            params={{ appId: first.a.id }}
            className="inline-flex items-center gap-1.5 rounded-lg bg-ink px-3 py-1.5 text-sm font-medium text-on-ink no-underline"
          >
            Unblock
          </Link>
        )}
      </div>
    </Panel>
  );
}
