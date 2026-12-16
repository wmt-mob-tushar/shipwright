import { useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { ShieldAlert, ShieldCheck, ShieldQuestion } from 'lucide-react';
import { PanelHeader } from '../../../components/ui';
import { cx } from '../../../lib/format';
import { useTRPC } from '../../../lib/trpc';
import { modulesOf, type Phase, runText, securityCounts } from './model';

type ModState = 'risk' | 'clear' | 'waiting' | 'later';
const STATE: Record<ModState, { label: string; cls: string }> = {
  risk: { label: 'at risk', cls: 'bg-dev-soft text-dev' },
  clear: { label: 'clear', cls: 'bg-qa-soft text-qa' },
  waiting: { label: 'awaiting review', cls: 'bg-sunken text-ink-2' },
  later: { label: 'not built yet', cls: 'bg-sunken text-ink-3' },
};

/**
 * The security agent's overview of the whole app, beside the pipeline: it is one agent in the process, not a tab.
 * Threat model (Plan), the zero-token scanners and the review (Build), and per module whether anything is open.
 */
export function SecurityCard({ appId, build }: { appId: string; build: Phase | undefined }) {
  const trpc = useTRPC();
  const review = useQuery(trpc.docs.read.queryOptions({ appId, path: 'docs/09-security.md' }));
  const threat = useQuery(trpc.docs.read.queryOptions({ appId, path: 'docs/09-threat-model.md' }));
  const bugs = useQuery({ ...trpc.publish.bugs.queryOptions({ appId }), refetchInterval: 30_000 });
  const counts = review.data ? securityCounts(review.data.body) : null;
  const secBugs = (bugs.data ?? []).filter((b) => b.open && (/-security-/.test(b.path) || b.severity === 'high'));
  const lanes = new Map((build?.lanes ?? []).map((l) => [l.module, l]));
  const mods = build ? modulesOf(build) : [];
  const rows = mods.map((m) => {
    const open = secBugs.filter((b) => b.module === m).length;
    const state: ModState = open
      ? 'risk'
      : counts && lanes.get(m)?.merged
        ? 'clear'
        : lanes.get(m)?.merged
          ? 'waiting'
          : 'later';
    return { m, open, state };
  });
  const scans = (build?.steps ?? []).filter((s) => s.id.startsWith('scan:'));
  const atRisk = rows.filter((r) => r.state === 'risk').length;
  const Icon = atRisk || counts?.high ? ShieldAlert : counts ? ShieldCheck : ShieldQuestion;
  const tone = atRisk || counts?.high ? 'text-dev' : counts ? 'text-qa' : 'text-ink-3';

  return (
    <section className="min-w-0 overflow-hidden rounded-xl border border-border bg-surface" data-testid="security-card">
      <PanelHeader
        title="Security"
        count={counts ? `${counts.high} high · ${counts.medium} med · ${counts.low} low` : 'agent in Plan and Build'}
        divider
      />
      <div className="flex items-center gap-3 border-b border-border px-[18px] py-3">
        <Icon size={20} className={tone} />
        <div className="flex min-w-0 flex-1 flex-col">
          <span className="text-sm font-medium text-ink">
            {atRisk
              ? `${atRisk} module${atRisk === 1 ? '' : 's'} at risk`
              : counts
                ? 'No open security findings'
                : 'Not reviewed yet'}
          </span>
          <span className="text-xs text-ink-3">
            {[
              threat.data ? 'threat model ✓' : 'threat model at Plan',
              ...scans.map((s) => `${s.id.replace('scan:', '')}: ${runText(s) ?? 'not run'}`),
            ].join(' · ')}
          </span>
        </div>
      </div>
      {rows.length > 0 && (
        <ul className="m-0 flex list-none flex-col p-0" data-testid="security-modules">
          {rows.map((r) => (
            <li key={r.m} className="flex items-center gap-2 border-b border-border px-[18px] py-2 last:border-b-0">
              <span className="min-w-0 flex-1 truncate font-mono text-xs text-ink">{r.m}</span>
              <span className={cx('rounded px-1.5 py-0.5 text-xs font-medium', STATE[r.state].cls)}>
                {r.open ? `${r.open} open` : STATE[r.state].label}
              </span>
            </li>
          ))}
        </ul>
      )}
      {(review.data || threat.data) && (
        <div className="flex gap-3 border-t border-border px-[18px] py-2.5 text-xs">
          {threat.data && (
            <Link to="/apps/$appId/docs" params={{ appId }} search={{ file: 'docs/09-threat-model.md' }}>
              Threat model
            </Link>
          )}
          {review.data && (
            <Link to="/apps/$appId/docs" params={{ appId }} search={{ file: 'docs/09-security.md' }}>
              Security review
            </Link>
          )}
        </div>
      )}
    </section>
  );
}
