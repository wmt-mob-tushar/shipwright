import { Link, useNavigate } from '@tanstack/react-router';
import { ArrowRight, CircleCheck, Play, RotateCcw, Undo2 } from 'lucide-react';
import type { ReactNode } from 'react';
import { useState } from 'react';
import { LiveLog } from '../../../components/LiveLog';
import { Button, Tag } from '../../../components/ui';
import { cx, fmtUsd } from '../../../lib/format';
import { G5Card } from './G5Card';
import { BuildLanes } from './Lanes';
import {
  CURRENT,
  day,
  dayTime,
  LIVE,
  mins,
  modulesOf,
  PHASE_BG,
  PHASE_BORDER,
  PHASE_NOTE,
  PHASE_TONE,
  PHASE_VERB,
  type Phase,
  STARTABLE,
  type StartPhase,
  type Step,
  settled,
  stepState,
  type Testability,
  tok,
  type Verdict,
  type View,
} from './model';
import { StepRow } from './StepRow';
import { AuditChips } from './TechLead';

const VERDICT_LABEL: Record<string, string> = { go: 'Go', narrow: 'Narrow', 'no-go': 'No-go' };

/** Has the pipeline got as far as this phase? A skipped phase counts once a later one has started. */
export function reached(phases: Phase[], i: number): boolean {
  const p = phases[i];
  if (!p) return false;
  if (p.status === 'skipped') return phases.slice(i + 1).some((x) => x.status !== 'idle' && x.status !== 'skipped');
  return p.status !== 'idle';
}

function gateBadge(p: Phase, verdict: Verdict): { text: string; tone: 'neutral' | 'qa' | 'research' | 'plan' | 'dev' } {
  if (p.id === 'P0') return { text: 'No gate', tone: p.status === 'approved' ? 'qa' : 'neutral' };
  if (p.soon) return { text: `Coming in ${p.soon}`, tone: 'neutral' };
  const at = day(p.decision?.at);
  switch (p.status) {
    case 'skipped':
      return { text: 'Skipped', tone: 'neutral' };
    case 'running': {
      if (p.id === 'P5') {
        const mods = modulesOf(p);
        const merged = p.lanes.filter((l) => l.merged && mods.includes(l.module)).length;
        return { text: `${p.gate} · ${merged} of ${mods.length} modules merged`, tone: PHASE_TONE[p.id] ?? 'plan' };
      }
      const done = p.steps.filter((s) => settled(stepState(s))).length;
      return { text: `${p.gate} · ${done} of ${p.steps.length} steps done`, tone: PHASE_TONE[p.id] ?? 'plan' };
    }
    case 'blocked':
      return { text: `${p.gate} · blocked`, tone: 'dev' };
    case 'gate':
      return { text: `${p.gate} waiting for you`, tone: 'research' };
    case 'approved':
      if (p.id === 'P2' && verdict?.verdict) {
        const score = typeof verdict.score === 'number' ? ` · ${verdict.score} / 10` : '';
        return {
          text: `G2 ${VERDICT_LABEL[verdict.verdict] ?? verdict.verdict}${score}${at ? ` · ${at}` : ''}`,
          tone: 'qa',
        };
      }
      if (p.id === 'P3') return { text: `G3 signed off${at ? ` · ${at}` : ''}`, tone: 'qa' };
      if (p.id === 'P5') return { text: `G5 built and tested${at ? ` · ${at}` : ''}`, tone: 'qa' };
      return { text: `${p.gate} approved${at ? ` · ${at}` : ''}`, tone: 'qa' };
    case 'rejected':
      return { text: `${p.gate} rejected${at ? ` · ${at}` : ''}`, tone: 'dev' };
    default:
      return { text: `${p.gate} · not started`, tone: 'neutral' };
  }
}

function phaseNote(p: Phase, verdict: Verdict, intakeIdea: string | null): string {
  if (p.id === 'P0')
    return p.status === 'approved' ? (intakeIdea ?? PHASE_NOTE.P0!) : 'No intake yet: docs/00-intake.md is missing';
  if (p.status === 'skipped') return 'Discovery is off: you brought the idea, the PM plans straight from the intake';
  if (p.id === 'P2' && verdict && ['approved', 'gate'].includes(p.status)) {
    const claims = verdict.claimsChecked ?? [];
    if (claims.length) {
      const ok = claims.filter((c) => c.status === 'verified').length;
      return `Analysts A and B reconciled: ${ok} of ${claims.length} claims verified`;
    }
    if (verdict.summary) return verdict.summary;
  }
  if (p.soon) return `${PHASE_NOTE[p.id]} (comes in ${p.soon})`;
  return PHASE_NOTE[p.id] ?? '';
}

export function PhaseRow({
  view,
  index,
  appId,
  now,
  outputs,
  intakeIdea,
  hideStart,
  onStart,
  starting,
  modelLabel,
  files,
  focusGate,
  onLog,
}: {
  view: View;
  index: number;
  appId: string;
  now: number;
  outputs: string;
  intakeIdea: string | null;
  hideStart: boolean;
  onStart: (phase: StartPhase) => void;
  starting: boolean;
  modelLabel: (id: string) => string;
  /** docs/ files (front matter status), for the G5 bug list. */
  files: { path: string; dir: boolean; status: string | null }[];
  /** Scroll to this phase's gate card (G5) when it shows. */
  focusGate: boolean;
  onLog: (phase: StartPhase, step: Step) => void;
}) {
  const navigate = useNavigate();
  const p = view.phases[index]!;
  const verdict = view.verdict as Verdict;
  const testability = view.testability as Testability;
  const current = CURRENT.includes(p.status);
  const quiet = ['idle', 'skipped'].includes(p.status) || !!p.soon;
  const first = index === 0;
  const last = index === view.phases.length - 1;
  const lineIn = !first && reached(view.phases, index) ? PHASE_BG[p.id] : 'bg-sunken';
  const next = view.phases[index + 1];
  const lineOut = next && reached(view.phases, index + 1) ? PHASE_BG[next.id] : 'bg-sunken';
  const badge = gateBadge(p, verdict);
  const spent = p.spend.freshTokens > 0 || p.spend.usd > 0;
  const startable = STARTABLE.includes(p.id) && view.next === p.id;
  const label = PHASE_VERB[p.id] ?? p.name;
  const estimate = p.steps.reduce((n, s) => n + s.estimate.usd, 0);
  // Logs open by choice; while the phase runs, the first two live steps open on their own.
  const [watch, setWatch] = useState<Record<string, boolean>>({});
  const autoWatch =
    p.status === 'running'
      ? p.steps
          .filter((s) => s.session && LIVE.includes(s.session.state))
          .slice(0, 2)
          .map((s) => s.id)
      : [];
  const watching = (id: string) => watch[id] ?? autoWatch.includes(id);
  const lanes = p.id === 'P5' && p.steps.length > 0;

  return (
    <div className={cx('flex gap-4 border-b border-border px-[18px] last:border-b-0', current && 'bg-hover')}>
      <div className="flex w-[14px] shrink-0 flex-col items-center self-stretch">
        <div className={cx('h-4 w-[3px] shrink-0', first ? 'bg-transparent' : lineIn)} />
        <Station phase={p} current={current} />
        <div className={cx('w-[3px] flex-1', last ? 'bg-transparent' : lineOut)} />
      </div>

      <div className="flex min-w-0 flex-1 flex-col gap-1.5 py-[14px]">
        <div className="flex w-full flex-wrap items-center gap-2">
          <span className="font-mono text-xs text-ink-3">{p.id}</span>
          <span className={cx('text-base font-semibold', quiet ? 'text-ink-2' : 'text-ink')}>{p.name}</span>
          <Tag tone={badge.tone} className={badge.tone === 'neutral' ? 'text-ink-3' : undefined}>
            {badge.text}
          </Tag>
          {p.attempt > 1 && <span className="text-xs text-ink-3">attempt {p.attempt}</span>}
          <span className="h-px min-w-2 flex-1" />
          {spent && (
            <span className="flex items-center gap-2.5">
              <span className="font-mono text-xs text-ink-2">
                {tok(p.spend.freshTokens)} · {fmtUsd(p.spend.usd)}
              </span>
              <span className="font-mono text-xs text-ink-3">{mins(p.spend.minutes)}</span>
            </span>
          )}
        </div>

        <div className="truncate text-sm text-ink-2">{phaseNote(p, verdict, intakeIdea)}</div>
        {outputs && <div className="truncate font-mono text-xs text-ink-3">{outputs}</div>}
        {!quiet && <AuditChips audits={p.audits} />}

        {p.id === 'P3' && testability && typeof testability.checked === 'number' && (
          <QaLine>
            QA · {testability.testable ?? 0} of {testability.checked} criteria testable ·{' '}
            {testability.sentBack?.length ?? 0} sent back to the PM
          </QaLine>
        )}

        {p.decision?.decision === 'approved' && (
          <div className="flex flex-wrap items-center gap-1.5 text-xs text-ink-3">
            <CircleCheck size={12} className="text-qa" />
            <span>
              Approved by you · {dayTime(p.decision.at)}
              {p.decision.commit && (
                <>
                  {' · '}
                  <span className="font-mono">{p.decision.commit.slice(0, 7)}</span>
                </>
              )}
            </span>
            {p.decision.comment && <span className="text-ink-2">“{p.decision.comment}”</span>}
          </div>
        )}
        {p.decision?.decision === 'rejected' && (
          <div className="flex flex-wrap items-center gap-1.5 text-xs text-ink-3">
            <Undo2 size={12} className="text-dev" />
            <span>Rejected by you · {dayTime(p.decision.at)}</span>
            {p.decision.comment && <span className="text-ink-2">“{p.decision.comment}”</span>}
          </div>
        )}
        {!p.decision && p.attempt > 1 && p.comment && (
          <div className="flex min-w-0 items-start gap-1.5 text-xs text-ink-3">
            <Undo2 size={12} className="mt-px shrink-0 text-research" />
            <span className="min-w-0">
              You rejected attempt {p.attempt - 1}; this run starts from your note:{' '}
              <span className="text-ink-2">“{p.comment}”</span>
            </span>
          </div>
        )}

        {p.id === 'P5' && p.status === 'gate' && (
          <div className="pt-1.5">
            <G5Card
              appId={appId}
              name={view.app.name}
              phase={p}
              files={files}
              focus={focusGate}
              onLog={(s) => onLog('P5', s)}
            />
          </div>
        )}

        {current && p.steps.length > 0 && (
          <div className="flex flex-col gap-2 pt-1.5">
            {p.status === 'blocked' && (
              <BlockedLine phase={p} onRetry={() => onStart(p.id as StartPhase)} busy={starting} />
            )}
            {lanes ? (
              <BuildLanes
                phase={p}
                now={now}
                modelLabel={modelLabel}
                watching={watching}
                onWatch={(id, open) => setWatch((w) => ({ ...w, [id]: open }))}
                onLog={(s) => onLog('P5', s)}
              />
            ) : (
              p.steps.map((s) => {
                const open = !!s.session && watching(s.id);
                return (
                  <div key={s.id} className="flex flex-col gap-1.5">
                    <StepRow
                      step={s}
                      phase={p.id}
                      steps={p.steps}
                      phaseStatus={p.status}
                      now={now}
                      modelLabel={modelLabel}
                      watching={open}
                      onWatch={() => setWatch((w) => ({ ...w, [s.id]: !open }))}
                      onLog={s.kind === 'script' ? () => onLog(p.id as StartPhase, s) : undefined}
                    />
                    {open && s.session && <LiveLog sessionId={s.session.id} follow compact height={280} />}
                  </div>
                );
              })
            )}
          </div>
        )}

        {startable && p.status === 'idle' && !hideStart && (
          <div className="flex flex-wrap items-center gap-3 pt-1.5">
            <Button kind="primary" onClick={() => onStart(p.id as StartPhase)} disabled={starting}>
              <Play size={13} />
              {starting ? 'Starting…' : `Start ${label}`}
            </Button>
            {estimate > 0 && <span className="font-mono text-xs text-ink-3">≈ {fmtUsd(estimate)} estimated</span>}
            <Link
              to="/apps/$appId/plan"
              params={{ appId }}
              className="inline-flex items-center gap-1 text-sm font-medium text-ink-2 hover:text-ink"
            >
              Review build plan <ArrowRight size={13} />
            </Link>
          </div>
        )}

        {p.status === 'gate' && (p.id === 'P6' || p.id === 'P7') && (
          <div className="flex flex-wrap items-center gap-3 pt-1.5">
            <Button
              kind="primary"
              onClick={() =>
                void navigate({ to: p.id === 'P6' ? '/apps/$appId/releases' : '/apps/$appId/store', params: { appId } })
              }
            >
              {p.id === 'P6' ? 'Review the release at G6' : 'Review the store pack at G7'}
              <ArrowRight size={13} />
            </Button>
            <span className="text-xs text-ink-3">
              {p.id === 'P6'
                ? 'Approving sends the build to testers when Firebase is connected, then starts Store.'
                : 'Approving signs off the listing and pre-check. Submission needs Store connect, which is off.'}
            </span>
          </div>
        )}

        {p.status === 'gate' && (p.id === 'P2' || p.id === 'P3' || p.id === 'P4') && (
          <div className="flex flex-wrap items-center gap-3 pt-1.5">
            <Button
              kind="primary"
              onClick={() =>
                p.id === 'P2'
                  ? void navigate({ to: '/apps/$appId/gate/g2', params: { appId } })
                  : p.id === 'P3'
                    ? void navigate({ to: '/apps/$appId/docs', params: { appId } })
                    : void navigate({ to: '/apps/$appId/design', params: { appId } })
              }
            >
              {p.id === 'P2' ? 'Review G2' : p.id === 'P3' ? 'Review and sign at G3' : 'Review designs at G4'}
              <ArrowRight size={13} />
            </Button>
            <span className="text-xs text-ink-3">
              {p.id === 'P2'
                ? 'Go starts Plan; reject with a note and the analysts run again from it.'
                : p.id === 'P3'
                  ? 'Signing commits docs/ in git; reject with a note and the planners run again.'
                  : 'Approving starts Build; request changes with a note and the designers run again.'}
            </span>
          </div>
        )}
      </div>
    </div>
  );
}

function Station({ phase, current }: { phase: Phase; current: boolean }) {
  if (current)
    return <div className={cx('size-3.5 shrink-0 rounded-full border-[3px] bg-surface', PHASE_BORDER[phase.id])} />;
  if (phase.status === 'approved') return <div className={cx('size-3 shrink-0 rounded-full', PHASE_BG[phase.id])} />;
  return (
    <div
      className={cx(
        'shrink-0 rounded-full border-[1.5px] border-border-strong bg-surface',
        phase.status === 'skipped' ? 'my-px size-2.5' : 'size-3',
      )}
    />
  );
}

function QaLine({ children }: { children: ReactNode }) {
  return (
    <div className="flex items-center gap-1.5">
      <span className="h-[3px] w-2.5 shrink-0 rounded-[2px] bg-qa" />
      <span className="truncate text-xs font-medium text-qa">{children}</span>
    </div>
  );
}

function BlockedLine({ phase, onRetry, busy }: { phase: Phase; onRetry: () => void; busy: boolean }) {
  const blocked = phase.lanes.filter((l) => l.blocked).map((l) => l.module);
  const bad = phase.steps.filter((s) => s.session && ['failed', 'stopped', 'interrupted'].includes(s.session.state));
  const what = blocked.length
    ? `Blocked: ${blocked.join(', ')}. Nothing else can move until ${blocked.length === 1 ? 'it is' : 'they are'} fixed`
    : bad.length
      ? bad.map((s) => `${s.label} ${s.session?.state === 'failed' ? 'failed' : 'was stopped'}`).join(', ')
      : 'A step could not start';
  return (
    <div className="flex flex-wrap items-center gap-3 rounded-lg border border-dev-line bg-dev-soft/40 px-2.5 py-2">
      <span className="min-w-0 flex-1 text-sm text-dev">
        {what}.{' '}
        {blocked.length
          ? 'Merged modules are kept; each blocked module starts a fresh loop from its developer.'
          : 'Finished steps are kept; only the failed ones run again.'}
      </span>
      <Button kind="primary" onClick={onRetry} disabled={busy}>
        <RotateCcw size={13} />
        {busy ? 'Starting…' : blocked.length ? 'Retry blocked modules' : 'Retry failed steps'}
      </Button>
    </div>
  );
}
