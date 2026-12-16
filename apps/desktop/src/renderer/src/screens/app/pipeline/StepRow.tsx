import { Link, useParams } from '@tanstack/react-router';
import { ArrowUpRight, ChevronDown, FileText, SquareTerminal } from 'lucide-react';
import type { ReactNode } from 'react';
import { Avatar } from '../../../components/ui';
import { cx, fmtTokens, fmtUsd } from '../../../lib/format';
import { dayTime, elapsed, LIVE, type PhaseId, runText, type Step, settled, stepState } from './model';
import { RerunStep } from './RerunStep';

/** "Build · Develop · auth" → "Develop · auth". */
export const stepTitle = (s: Step) => s.title.replace(/^[^·]*·\s*/, '');

/** One step: who (avatar and role of the step's agent role), what, which model, its state, and its log. */
export function StepRow({
  step,
  steps,
  phaseStatus,
  now,
  modelLabel,
  watching,
  onWatch,
  onLog,
  phase,
}: {
  /** The step's phase: shows "Run again" once the step has finished. */
  phase?: PhaseId;
  step: Step;
  steps: Step[];
  phaseStatus: string;
  now: number;
  modelLabel: (id: string) => string;
  watching: boolean;
  onWatch: () => void;
  /** Script steps: opens the run's log file. */
  onLog?: () => void;
}) {
  const s = step.session;
  const byId = (id: string) => steps.find((x) => x.id === id);
  const waiting = step.after.filter((id) => {
    const x = byId(id);
    return x && !settled(stepState(x));
  });
  const labelOf = (id: string) => {
    const x = byId(id);
    return x ? stepTitle(x) : id;
  };
  const script = step.kind !== 'agent' && !s;
  const { appId } = useParams({ strict: false }) as { appId?: string };
  const firebaseOff = step.id === 'distribute' && /^Firebase not connected/.test(step.run?.reason ?? '');

  let state: ReactNode;
  if (s) {
    const m = elapsed(s, now);
    if (LIVE.includes(s.state))
      state = (
        <span className="inline-flex items-center gap-1.5 font-medium text-plan">
          <span className="size-1.5 animate-pulse rounded-full bg-plan" />
          {s.state === 'running' ? 'live' : s.state} · {m} min
        </span>
      );
    else if (s.state === 'ended') state = <span className="font-medium text-qa">done · {m} min</span>;
    else if (['failed', 'stopped', 'interrupted'].includes(s.state))
      state = <span className="font-medium text-dev">{s.state}</span>;
    else state = <span className="font-medium text-research">{s.state}</span>;
  } else if (step.run && step.run.status !== 'pending') {
    const st = stepState(step);
    const tone =
      st === 'done'
        ? 'text-qa'
        : st === 'failed' || st === 'blocked'
          ? 'text-dev'
          : st === 'running'
            ? 'text-plan'
            : st === 'waiting'
              ? 'text-research'
              : 'text-ink-2';
    state = (
      <span className={cx('inline-flex min-w-0 items-center gap-1.5 font-medium', tone)}>
        {st === 'running' && <span className="size-1.5 animate-pulse rounded-full bg-plan" />}
        <span className="truncate" title={runText(step) ?? undefined}>
          {step.kind === 'merge' && step.run.status === 'done' ? 'merged' : runText(step)}
        </span>
        {st !== 'running' && <span className="shrink-0 font-normal text-ink-3">· {dayTime(step.run.at)}</span>}
      </span>
    );
  } else if (step.atGate) {
    state = <span className="text-ink-3">runs when you approve the gate</span>;
  } else if (waiting.length) {
    state = <span className="text-ink-3">waits for {waiting.map(labelOf).join(' and ')}</span>;
  } else {
    state = <span className="text-ink-3">{phaseStatus === 'running' ? 'starting' : 'not started'}</span>;
  }

  return (
    <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 rounded-lg border border-border bg-surface px-2 py-1.5">
      <Avatar team={step.team} size={24} />
      <span className="text-sm font-medium text-ink">{step.label}</span>
      <span className="truncate text-xs text-ink-3">{stepTitle(step)}</span>
      {!script && (
        <span className="text-xs text-ink-3">
          · {s ? modelLabel(s.model) : `${step.estimate.modelLabel} (planned)`}
        </span>
      )}
      {script && step.kind === 'script' && <span className="text-xs text-ink-3">· script, no tokens</span>}
      <span className="h-px min-w-2 flex-1" />
      {step.usage.tokens > 0 && (
        <span
          className="font-mono text-2xs tabular-nums text-ink-3"
          title={`${fmtTokens(step.usage.fresh)} fresh · ${fmtTokens(step.usage.cache)} from cache · ${fmtTokens(step.usage.output)} out · ${step.usage.sessions} session${step.usage.sessions === 1 ? '' : 's'}`}
          data-testid="step-tokens"
        >
          {fmtTokens(step.usage.tokens)} · {fmtUsd(step.usage.usd)}
        </span>
      )}
      <span className="min-w-0 text-xs">{state}</span>
      {step.cached && (
        <span className="text-xs text-qa" title="Inputs unchanged since it last finished: served from the step cache">
          cached
        </span>
      )}
      {step.handoffs > 0 && (
        <span className="text-xs text-ink-3">
          {step.handoffs} handoff{step.handoffs === 1 ? '' : 's'}
        </span>
      )}
      {firebaseOff && appId && (
        <Link
          to="/apps/$appId/releases"
          params={{ appId }}
          className="inline-flex items-center gap-0.5 text-xs font-medium text-ink-2 hover:text-ink"
        >
          Connect <ArrowUpRight size={12} />
        </Link>
      )}
      {onLog && step.run?.log && (
        <button
          type="button"
          onClick={onLog}
          className="inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-xs font-medium text-ink-2 hover:bg-sunken hover:text-ink"
        >
          <FileText size={12} />
          View log
        </button>
      )}
      {s && (
        <button
          type="button"
          onClick={onWatch}
          aria-expanded={watching}
          className={cx(
            'inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-xs font-medium',
            watching ? 'bg-ink text-on-ink hover:bg-ink/90' : 'text-ink-2 hover:bg-sunken hover:text-ink',
          )}
        >
          <SquareTerminal size={12} />
          {watching ? 'Hide log' : 'Watch'}
          <ChevronDown size={11} className={cx('transition-transform', watching && 'rotate-180')} />
        </button>
      )}
      {phase &&
        appId &&
        step.kind === 'agent' &&
        (['done', 'failed'].includes(stepState(step)) || step.cached || step.run?.status === 'skipped') && (
          <RerunStep appId={appId} phase={phase} step={step} />
        )}
      {s && (
        <Link
          to="/agents/sessions"
          search={{ id: s.id }}
          className="inline-flex items-center gap-0.5 text-xs font-medium text-ink-2 hover:text-ink"
        >
          Session <ArrowUpRight size={12} />
        </Link>
      )}
    </div>
  );
}
