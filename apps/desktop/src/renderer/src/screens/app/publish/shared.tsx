import { useQuery } from '@tanstack/react-query';
import { useParams } from '@tanstack/react-router';
import type { inferRouterOutputs } from '@trpc/server';
import { CircleCheck, CircleDashed, CircleMinus, CircleX, TriangleAlert } from 'lucide-react';
import { Tag } from '../../../components/ui';
import { cx } from '../../../lib/format';
import { type AppRouter, useTRPC } from '../../../lib/trpc';
import { PHASE_TONE } from '../pipeline/model';

type Out = inferRouterOutputs<AppRouter>['publish'];
export type Precheck = Out['precheck'];
export type Check = Precheck['checks'][number];
export type ReleaseData = Out['release'];
export type MarketingData = Out['marketing'];

export const useAppId = () => (useParams({ strict: false }) as { appId: string }).appId;

/** The app's current (or last signed-off) phase as the header tag, like the Pipeline's. */
export function usePhaseTag(appId: string) {
  const trpc = useTRPC();
  const { data: view } = useQuery(trpc.pipeline.view.queryOptions({ appId }));
  const cur =
    view?.phases.find((p) => p.id === view.current) ??
    [...(view?.phases ?? [])].reverse().find((p) => p.status === 'approved');
  return { view, tag: cur ? <Tag tone={PHASE_TONE[cur.id] ?? 'neutral'}>{`${cur.id} ${cur.name}`}</Tag> : null };
}

/** Role id → its label ("mobile-dev" → "Mobile developer"); 'you' → "You". */
export function useRoleLabel() {
  const trpc = useTRPC();
  const { data: roles = [] } = useQuery(trpc.routing.roles.queryOptions());
  return (role: string | null | undefined) =>
    !role ? '' : role === 'you' ? 'You' : (roles.find((r) => r.role === role)?.label ?? role);
}

export const RESULT: Record<
  string,
  { label: string; text: string; dot: string; icon: typeof CircleCheck; ring: string }
> = {
  fail: { label: 'Fail', text: 'text-dev', dot: 'bg-dev', icon: CircleX, ring: 'var(--color-dev)' },
  warning: {
    label: 'Warning',
    text: 'text-research',
    dot: 'bg-research',
    icon: TriangleAlert,
    ring: 'var(--color-research)',
  },
  manual: { label: 'Manual', text: 'text-plan', dot: 'bg-plan', icon: CircleDashed, ring: 'var(--color-plan)' },
  pass: { label: 'Pass', text: 'text-qa', dot: 'bg-qa', icon: CircleCheck, ring: 'var(--color-qa)' },
  unchecked: {
    label: 'Not checked',
    text: 'text-ink-3',
    dot: 'bg-border-strong',
    icon: CircleMinus,
    ring: 'var(--color-sunken)',
  },
};

export function ResultBadge({ result, className }: { result: string; className?: string }) {
  const r = RESULT[result] ?? RESULT.unchecked!;
  const Icon = r.icon;
  return (
    <span className={cx('inline-flex items-center gap-1 text-sm font-medium', r.text, className)}>
      <Icon size={13} />
      {r.label}
    </span>
  );
}

/** A donut of segments (value, colour) with a label in the middle. */
export function Ring({
  segments,
  size = 128,
  stroke = 12,
  children,
}: {
  segments: { value: number; color: string }[];
  size?: number;
  stroke?: number;
  children?: React.ReactNode;
}) {
  const r = (size - stroke) / 2;
  const c = 2 * Math.PI * r;
  const total = segments.reduce((n, s) => n + s.value, 0) || 1;
  const gap = segments.filter((s) => s.value > 0).length > 1 ? 4 : 0;
  let at = 0;
  return (
    <div className="relative shrink-0" style={{ width: size, height: size }}>
      <svg width={size} height={size} className="-rotate-90" aria-hidden>
        <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke="var(--color-sunken)" strokeWidth={stroke} />
        {segments.map((s, i) => {
          const len = (s.value / total) * c;
          const el =
            s.value > 0 ? (
              <circle
                // biome-ignore lint/suspicious/noArrayIndexKey: fixed order of segments
                key={i}
                cx={size / 2}
                cy={size / 2}
                r={r}
                fill="none"
                stroke={s.color}
                strokeWidth={stroke}
                strokeDasharray={`${Math.max(0, len - gap)} ${c}`}
                strokeDashoffset={-at}
              />
            ) : null;
          at += len;
          return el;
        })}
      </svg>
      <div className="absolute inset-0 flex items-center justify-center">{children}</div>
    </div>
  );
}

/** "29 Nov". */
export const shortDay = (iso: string | null | undefined) =>
  iso ? new Date(iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: undefined }) : '';

/** "1 Dec 2026" from "2026-12-01". */
export const longDay = (iso: string | null | undefined) =>
  iso ? new Date(iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' }) : '';

/** 48_200_000 → "48.2 MB". */
export const bytes = (n: number) =>
  n >= 1_000_000 ? `${(n / 1_000_000).toFixed(1)} MB` : n >= 1000 ? `${Math.round(n / 1000)} kB` : `${n} B`;

/** A Panel that takes a test id (same look as ui Panel). */
export function Box({ children, className, ...rest }: React.HTMLAttributes<HTMLElement> & { 'data-testid'?: string }) {
  return (
    <section className={cx('min-w-0 overflow-hidden rounded-xl border border-border bg-surface', className)} {...rest}>
      {children}
    </section>
  );
}
