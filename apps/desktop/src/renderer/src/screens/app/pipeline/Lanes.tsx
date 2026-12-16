import { Ban, Bug, Check, ChevronRight, CircleDashed, CircleSlash, Clock3, GitBranch, X } from 'lucide-react';
import { Fragment, type ReactNode, useState } from 'react';
import { LiveLog } from '../../../components/LiveLog';
import { Tag } from '../../../components/ui';
import { cx } from '../../../lib/format';
import {
  dependsOf,
  elapsed,
  type Lane,
  MAX_STRIKES,
  modulesOf,
  type Phase,
  type StageState,
  type Step,
  settled,
  stepState,
} from './model';
import { StepRow, stepTitle } from './StepRow';

type Stage = { step: Step; label: string } | '→' | '∥';

const CHIP: Record<StageState, string> = {
  pending: 'border-border bg-surface text-ink-3',
  waiting: 'border-research/30 bg-research-soft text-research',
  running: 'border-plan/30 bg-plan-soft text-plan',
  done: 'border-qa/25 bg-qa-soft text-qa',
  skipped: 'border-border bg-sunken text-ink-2',
  failed: 'border-dev-line bg-dev-soft text-dev',
  blocked: 'border-dev bg-dev text-on-ink',
};

const ICON: Record<StageState, ReactNode> = {
  pending: <CircleDashed size={11} />,
  waiting: <Clock3 size={11} />,
  running: <span className="mx-0.5 size-1.5 animate-pulse rounded-full bg-plan" />,
  done: <Check size={11} strokeWidth={2.5} />,
  skipped: <CircleSlash size={11} />,
  failed: <X size={11} strokeWidth={2.5} />,
  blocked: <Ban size={11} strokeWidth={2.5} />,
};

/**
 * P5 as lanes: the foundation, one compact lane per module (dev → tests → check → review → merge, each in its own
 * worktree on module/<m>), then the scans, security review and device QA once every module is merged. A chip opens
 * its step: the agent's session with the live log, or a script's result with its log file.
 */
export function BuildLanes({
  phase,
  now,
  modelLabel,
  watching,
  onWatch,
  onLog,
}: {
  phase: Phase;
  now: number;
  modelLabel: (id: string) => string;
  watching: (id: string) => boolean;
  onWatch: (id: string, open: boolean) => void;
  onLog: (step: Step) => void;
}) {
  const byId = (id: string) => phase.steps.find((s) => s.id === id);
  const lanes = new Map(phase.lanes.map((l) => [l.module, l]));
  const mods = modulesOf(phase);
  const merged = mods.filter((m) => lanes.get(m)?.merged).length;
  const [open, setOpen] = useState<Record<string, string | null>>({});

  const stages = (pairs: [string, string][]): Stage[] =>
    pairs.flatMap(([id, label], i): Stage[] => {
      if (id === '→' || id === '∥') return [id];
      const step = byId(id);
      if (!step) return [];
      const prev = pairs[i - 1]?.[0];
      return prev && prev !== '→' && prev !== '∥' ? ['→', { step, label }] : [{ step, label }];
    });

  const common = {
    now,
    modelLabel,
    watching,
    onWatch,
    onLog,
    steps: phase.steps,
    phaseStatus: phase.status,
  };
  const foundation = lanes.get('foundation');
  const post = stages([
    ['scan:secrets', 'secrets'],
    ['∥', ''],
    ['scan:deps', 'deps'],
    ['→', ''],
    ['security', 'security'],
    ['∥', ''],
    ['qa-device', 'device QA'],
  ]).filter((x, i, a) => !(x === '∥' && a[i + 1] === '→'));

  return (
    <div className="flex flex-col gap-1.5" data-testid="build-lanes">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 px-0.5 text-xs text-ink-3">
        <span className="font-medium text-ink-2">
          {mods.length} module{mods.length === 1 ? '' : 's'} · {merged} merged
        </span>
        <span>Each module builds in its own worktree once the modules it depends on are merged.</span>
      </div>
      <LaneRow
        name="foundation"
        sub="the project skeleton every module builds on"
        lane={foundation}
        stages={stages([
          ['foundation', foundation?.debugger ? 'debugger' : 'skeleton'],
          ['check:foundation', 'check'],
        ])}
        open={open.foundation}
        onOpen={(id) => setOpen((o) => ({ ...o, foundation: id }))}
        {...common}
      />
      {mods.map((m) => {
        const lane = lanes.get(m);
        const dev = byId(`dev:${m}`);
        return (
          <LaneRow
            key={m}
            name={m}
            depends={dependsOf(phase, m)}
            mergedDeps={(d) => !!lanes.get(d)?.merged}
            branch={`module/${m}`}
            lane={lane}
            stages={stages([
              [`dev:${m}`, dev?.agentRole === 'debugger' ? 'debugger' : 'dev'],
              [`tests:${m}`, 'tests'],
              [`check:${m}`, 'check'],
              [`review:${m}`, 'review'],
              [`merge:${m}`, 'merge'],
            ])}
            open={open[m]}
            onOpen={(id) => setOpen((o) => ({ ...o, [m]: id }))}
            {...common}
          />
        );
      })}
      {post.length > 0 && (
        <LaneRow
          name="after the build"
          sub="scans, security review and device QA, once every module is merged"
          stages={post}
          open={open.post}
          onOpen={(id) => setOpen((o) => ({ ...o, post: id }))}
          {...common}
        />
      )}
    </div>
  );
}

function LaneRow({
  name,
  sub,
  depends,
  mergedDeps,
  branch,
  lane,
  stages,
  open,
  onOpen,
  steps,
  phaseStatus,
  now,
  modelLabel,
  watching,
  onWatch,
  onLog,
}: {
  name: string;
  sub?: string;
  depends?: string[];
  mergedDeps?: (m: string) => boolean;
  branch?: string;
  lane?: Lane;
  stages: Stage[];
  /** The chip whose step is open; undefined = choose by itself (a blocked lane's stopped step). */
  open: string | null | undefined;
  onOpen: (id: string | null) => void;
  steps: Step[];
  phaseStatus: string;
  now: number;
  modelLabel: (id: string) => string;
  watching: (id: string) => boolean;
  onWatch: (id: string, open: boolean) => void;
  onLog: (step: Step) => void;
}) {
  const merged = !!lane?.merged;
  const items = stages.filter((x): x is { step: Step; label: string } => typeof x === 'object');
  const states = new Map(items.map((x) => [x.step.id, stepState(x.step, merged)]));
  const blocked = !!lane?.blocked;
  const running = items.find((x) => states.get(x.step.id) === 'running');
  const stopped = items.find((x) => ['blocked', 'failed'].includes(states.get(x.step.id) ?? ''));
  // Only a blocked lane opens by itself (its stopped step, with the log); live steps open on a click.
  const auto = blocked ? stopped : undefined;
  const openId = open === undefined ? (auto?.step.id ?? null) : open;
  const picked = items.find((x) => x.step.id === openId)?.step;
  const unmergedDeps = (depends ?? []).filter((d) => !mergedDeps?.(d));
  const allDone = items.length > 0 && items.every((x) => settled(states.get(x.step.id) ?? 'pending'));
  const started = items.some((x) => states.get(x.step.id) !== 'pending');
  const next = items.find((x) => !settled(states.get(x.step.id) ?? 'pending'));

  let tag: ReactNode;
  if (merged) tag = <Tag tone="qa">merged · {lane?.merged?.slice(0, 7)}</Tag>;
  else if (blocked) tag = <Tag tone="dev">blocked</Tag>;
  else if (running) tag = <Tag tone="plan">in {running.label}</Tag>;
  else if (allDone) tag = <Tag tone="qa">done</Tag>;
  else if (!started && unmergedDeps.length) tag = <Tag className="text-ink-3">waits for {unmergedDeps.join(', ')}</Tag>;
  else if (!started) tag = <Tag className="text-ink-3">not started</Tag>;
  else if (stopped) tag = <Tag tone="dev">{stopped.label} failed</Tag>;
  else if (next) tag = <Tag className="text-ink-2">next: {next.label}</Tag>;

  return (
    <div
      className={cx('overflow-hidden rounded-lg border bg-surface', blocked ? 'border-dev-line' : 'border-border')}
      data-testid={`lane-${name}`}
    >
      <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 px-2.5 pt-[7px] pb-1">
        <span className="font-mono text-sm font-medium text-ink">{name}</span>
        <span className="min-w-0 truncate text-xs text-ink-3" title={sub ?? depends?.join(', ')}>
          {sub ??
            (depends?.length ? (
              <>
                after{' '}
                {depends.map((d, i) => (
                  <Fragment key={d}>
                    {i > 0 && ', '}
                    <span className={mergedDeps?.(d) ? undefined : 'font-medium text-ink-2'}>{d}</span>
                  </Fragment>
                ))}
              </>
            ) : (
              'no dependencies'
            ))}
        </span>
        {branch && !merged && started && (
          <span className="inline-flex items-center gap-1 font-mono text-2xs text-ink-3" title="Worktree branch">
            <GitBranch size={11} />
            {branch}
          </span>
        )}
        <span className="h-px min-w-2 flex-1" />
        {lane && (lane.strikes > 0 || lane.debugger) && <Strikes lane={lane} />}
        {!!lane?.rounds && (
          <span className="text-xs text-research" title="Bugs from device QA or security sent this module back">
            bug round {lane.rounds} of 2
          </span>
        )}
        {tag}
      </div>
      <div className="flex flex-wrap items-center gap-1 px-2.5 pb-2">
        {stages.map((x, i) =>
          x === '→' ? (
            // biome-ignore lint/suspicious/noArrayIndexKey: separators have no identity of their own
            <ChevronRight key={`s${i}`} size={12} className="shrink-0 text-ink-3" />
          ) : x === '∥' ? (
            // biome-ignore lint/suspicious/noArrayIndexKey: separators have no identity of their own
            <span key={`s${i}`} className="mx-1 h-4 w-px shrink-0 bg-border-strong" />
          ) : (
            <Chip
              key={x.step.id}
              step={x.step}
              label={x.label}
              state={states.get(x.step.id) ?? 'pending'}
              now={now}
              selected={openId === x.step.id}
              onClick={() => onOpen(openId === x.step.id ? null : x.step.id)}
            />
          ),
        )}
      </div>
      {blocked && (
        <div className="border-t border-dev-line bg-dev-soft/40 px-2.5 py-1.5 text-xs text-dev">
          Blocked: {lane?.blocked}. Other modules go on; retrying gives this module a fresh loop from its developer.
        </div>
      )}
      {picked && (
        <div className="flex flex-col gap-1.5 border-t border-border bg-bg px-2.5 py-2" data-testid="lane-step">
          <StepRow
            step={picked}
            phase="P5"
            steps={steps}
            phaseStatus={phaseStatus}
            now={now}
            modelLabel={modelLabel}
            watching={!!picked.session && watching(picked.id)}
            onWatch={() => onWatch(picked.id, !watching(picked.id))}
            onLog={picked.kind === 'script' ? () => onLog(picked) : undefined}
          />
          {picked.session && watching(picked.id) && (
            <LiveLog sessionId={picked.session.id} follow compact height={260} />
          )}
        </div>
      )}
    </div>
  );
}

function Chip({
  step,
  label,
  state,
  now,
  selected,
  onClick,
}: {
  step: Step;
  label: string;
  state: StageState;
  now: number;
  selected: boolean;
  onClick: () => void;
}) {
  const s = step.session;
  const meta =
    state === 'running'
      ? s
        ? `${s.state === 'running' ? 'live' : s.state} ${elapsed(s, now)}m`
        : 'running'
      : state === 'waiting'
        ? (step.run?.reason ?? 'waiting')
        : state === 'failed' || state === 'blocked' || state === 'skipped'
          ? state
          : null;
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={selected}
      data-testid={`stage-${step.id}`}
      data-state={state}
      title={`${stepTitle(step)} · ${state}${step.run?.reason ? ` · ${step.run.reason}` : ''}`}
      className={cx(
        'inline-flex max-w-[220px] shrink-0 items-center gap-1 rounded-md border px-1.5 py-[3px] text-xs font-medium transition-shadow',
        CHIP[state],
        selected ? 'shadow-[0_0_0_1.5px_var(--color-ink)]' : 'hover:shadow-[0_0_0_1px_var(--color-border-strong)]',
      )}
    >
      {ICON[state]}
      <span>{label}</span>
      {meta && <span className="truncate font-normal opacity-80">· {meta}</span>}
    </button>
  );
}

/** Strikes 1-2 re-run the developer; strike 3 hands the module to the debugger. */
function Strikes({ lane }: { lane: Lane }) {
  if (lane.debugger)
    return (
      <span
        className="inline-flex items-center gap-1 rounded-sm bg-dev-soft px-1.5 py-0.5 text-xs font-medium text-dev"
        title={`${MAX_STRIKES} strikes: the debugger took over`}
      >
        <Bug size={11} />
        debugger
      </span>
    );
  return (
    <span
      className="inline-flex items-center gap-1.5 text-xs text-ink-2"
      title="Failed checks or review: strikes 1 and 2 re-run the developer, strike 3 goes to the debugger"
    >
      <span className="flex gap-0.5">
        {Array.from({ length: MAX_STRIKES }, (_, i) => (
          <span
            // biome-ignore lint/suspicious/noArrayIndexKey: fixed-length meter
            key={i}
            className={cx('h-2 w-1 rounded-[1px]', i < lane.strikes ? 'bg-dev' : 'bg-border-strong')}
          />
        ))}
      </span>
      strike {lane.strikes}/{MAX_STRIKES}
    </span>
  );
}
