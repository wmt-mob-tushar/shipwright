/**
 * The tech lead on the Pipeline and the Build plan: the system design, the consistency audit (P3), the interface
 * freeze (P5), library notes from Context7, and every module decision (three strikes, review escalations). Plus the
 * audit chips each phase row shows (one per audit step, with its owner's verdict). Data: pipeline.view → techLead and
 * phases[].audits (apps/desktop/src/main/pipeline.ts, ./audits).
 */
import { crewProfile } from '@shipwright/shared';
import { CircleAlert, CircleCheck, CircleDashed, CircleX, Gavel } from 'lucide-react';
import { Avatar, Panel, Tag } from '../../../components/ui';
import { cx } from '../../../lib/format';
import type { Phase, View } from './model';

type Audit = Phase['audits'][number];
type TechLead = View['techLead'];

const VERDICT: Record<
  Audit['verdict'],
  { label: string; tone: 'qa' | 'research' | 'dev' | 'neutral'; icon: typeof CircleCheck; cls: string }
> = {
  pass: { label: 'pass', tone: 'qa', icon: CircleCheck, cls: 'text-qa' },
  warn: { label: 'warn', tone: 'research', icon: CircleAlert, cls: 'text-research' },
  fail: { label: 'fail', tone: 'dev', icon: CircleX, cls: 'text-dev' },
  pending: { label: 'pending', tone: 'neutral', icon: CircleDashed, cls: 'text-ink-3' },
};

/** One chip per audit of a phase: "<label> · <verdict>", the owner and summary in the tooltip. */
export function AuditChips({ audits }: { audits: Audit[] }) {
  if (!audits.length) return null;
  return (
    <div data-testid="audit-chips" className="flex flex-wrap items-center gap-1.5">
      {audits.map((a) => {
        const v = VERDICT[a.verdict];
        const Icon = v.icon;
        return (
          <span
            key={a.id}
            data-testid={`audit-${a.id}`}
            data-verdict={a.verdict}
            title={`${a.label} · owned by ${a.role} (${a.squad}, ${a.mascot})${a.summary ? `\n${a.summary}` : ''}${a.file ? `\n${a.file}` : ''}`}
            className="flex min-w-0 items-center gap-1 rounded-md border border-border bg-surface px-1.5 py-0.5 text-xs"
          >
            <Icon size={12} className={cx('shrink-0', v.cls)} />
            <span className="text-ink-2">{a.label}</span>
            <span className={cx('font-medium', v.cls)}>{v.label}</span>
            {a.verdict !== 'pending' && a.summary && (
              <span className="max-w-[260px] truncate text-ink-3">· {a.summary}</span>
            )}
          </span>
        );
      })}
    </div>
  );
}

const CHOICE: Record<string, string> = {
  retry: 'Retry with guidance',
  reassign: 'Reassign model',
  accept: 'Accepted',
  escalate: 'Escalated to you',
};

/** The tech lead's card: what it froze, what it found, and what it decided. */
export function TechLeadCard({ lead, compact = false }: { lead: TechLead | undefined; compact?: boolean }) {
  if (!lead) return null;
  const started = lead.systemDesign || lead.consistency || lead.freeze || lead.decisions.length || lead.pending.length;
  const p = crewProfile('tech-lead');
  const c = lead.consistency;
  return (
    <div data-testid="tech-lead-card" className={cx(compact && 'w-full')}>
      <Panel>
        <header className="flex items-center gap-2.5 border-border border-b px-[14px] py-[12px]">
          <Avatar team="mobile" size={28} />
          <div className="flex min-w-0 flex-1 flex-col gap-px">
            <div className="font-semibold text-ink text-sm">Tech lead</div>
            <div className="truncate text-ink-3 text-xs" title={p.remit}>
              {p.mascot} · {p.squad} · {p.remit}
            </div>
          </div>
          {lead.pending.length > 0 && <Tag tone="research">{lead.pending.length} deciding</Tag>}
        </header>
        {!started ? (
          <div className="px-[14px] py-3 text-ink-3 text-xs">
            Plan (P3): writes the system design and audits the plan for consistency. Build (P5): freezes the interfaces,
            decides review escalations and three-strike handoffs.
          </div>
        ) : (
          <div className="flex flex-col gap-2 px-[14px] py-3 text-xs">
            <Row ok={!!lead.systemDesign} label="System design" detail={lead.systemDesign ?? 'not written yet'} />
            <Row
              ok={c ? c.verdict === 'pass' : null}
              label="Consistency audit"
              detail={
                c
                  ? `${c.verdict === 'pass' ? 'pass' : 'changes'} · ${c.blocking} blocking, ${c.minor} minor${c.rounds ? ` · ${c.rounds} redo round` : ''}`
                  : 'waiting'
              }
            />
            {c && c.issues.length > 0 && !compact && (
              <ul className="m-0 flex list-none flex-col gap-1 pl-5">
                {c.issues.slice(0, 4).map((i) => (
                  <li key={`${i.role}:${i.issue}`} className="text-ink-2">
                    <span className={cx('font-medium', i.severity === 'blocking' ? 'text-dev' : 'text-ink-3')}>
                      {i.role}
                    </span>{' '}
                    {i.issue}
                  </li>
                ))}
              </ul>
            )}
            <Row
              ok={lead.freeze ? true : null}
              label="Interface freeze"
              detail={lead.freeze ?? 'at the start of Build'}
            />
            <Row
              ok={lead.libdocs.length ? true : null}
              label="Library notes"
              detail={lead.libdocs.length ? lead.libdocs.slice(0, 5).join(', ') : 'from Context7 at Plan'}
            />
            {(lead.decisions.length > 0 || lead.pending.length > 0) && (
              <div data-testid="tech-lead-decisions" className="flex flex-col gap-1 border-border border-t pt-2">
                <div className="flex items-center gap-1.5 font-semibold text-2xs text-ink-3 uppercase tracking-[0.6px]">
                  <Gavel size={11} /> Decisions
                </div>
                {lead.pending.map((d) => (
                  <div key={`p-${d.module}`} className="flex items-center gap-1.5 text-ink-2">
                    <CircleDashed size={12} className="text-research" />
                    <span className="font-mono">{d.module}</span>
                    <span className="text-ink-3">
                      {d.kind === 'strikes' ? 'three strikes: deciding the handoff' : 'review escalation: deciding'}
                    </span>
                  </div>
                ))}
                {lead.decisions
                  .slice(-6)
                  .reverse()
                  .map((d) => (
                    <div key={`${d.module}-${d.at}`} className="flex min-w-0 items-start gap-1.5 text-ink-2">
                      {d.decision === 'escalate' ? (
                        <CircleAlert size={12} className="mt-px shrink-0 text-dev" />
                      ) : (
                        <CircleCheck size={12} className="mt-px shrink-0 text-qa" />
                      )}
                      <span className="font-mono">{d.module}</span>
                      <span className="min-w-0">
                        {CHOICE[d.decision] ?? d.decision}
                        {d.model ? ` → ${d.model}` : ''}
                        <span className="text-ink-3"> · {d.kind === 'strikes' ? 'after 3 strikes' : 'escalation'}</span>
                        {d.guidance && !compact && <span className="block truncate text-ink-3">“{d.guidance}”</span>}
                      </span>
                    </div>
                  ))}
              </div>
            )}
          </div>
        )}
      </Panel>
    </div>
  );
}

function Row({ ok, label, detail }: { ok: boolean | null; label: string; detail: string }) {
  const Icon = ok === null ? CircleDashed : ok ? CircleCheck : CircleAlert;
  return (
    <div className="flex min-w-0 items-center gap-1.5">
      <Icon size={12} className={cx('shrink-0', ok === null ? 'text-ink-3' : ok ? 'text-qa' : 'text-research')} />
      <span className="shrink-0 text-ink">{label}</span>
      <span className="min-w-0 truncate font-mono text-ink-3" title={detail}>
        {detail}
      </span>
    </div>
  );
}
