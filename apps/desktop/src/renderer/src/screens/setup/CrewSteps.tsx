/**
 * Welcome steps 3–5: Models and routing (pick a preset, preview what each role gets from the providers signed in),
 * Crew (roles → harness/account → model → team agent + skills, gaps to fill) and Meet Rivet.
 * Data: `setup.*` (apps/desktop/src/main/setupapi.ts); auto assignment is Router.autoAssign.
 */
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { inferRouterOutputs } from '@trpc/server';
import { CircleAlert, CircleCheck, Hand, RotateCcw, Search } from 'lucide-react';
import { useState } from 'react';
import { toast } from 'sonner';
import { Avatar, Button, Tag } from '../../components/ui';
import { cx } from '../../lib/format';
import { type AppRouter, useTRPC } from '../../lib/trpc';
import { ReusedFromApps } from '../Learned';
import { FindDialog } from '../settings/CrewExtras';

type Out = inferRouterOutputs<AppRouter>;
type Assigned = Out['setup']['assignment']['roles'][number];
type Gap = Out['crew']['overview']['gaps'][number];
/** Assignments follow sign-ins that change outside this screen: always re-read on open. */
const FRESH = { staleTime: 0, refetchOnMount: 'always' as const };

export type PresetId = 'thrifty' | 'balanced' | 'quality';

export const PRESETS: { id: PresetId; label: string; body: string }[] = [
  { id: 'thrifty', label: 'Thrifty', body: 'One tier down everywhere, lower effort. Stretches plan limits furthest.' },
  { id: 'balanced', label: 'Balanced', body: 'Top models where mistakes cost most, mid tier for building.' },
  { id: 'quality', label: 'Quality', body: 'One tier up, higher effort. Uses limits fastest.' },
];

const TEAMS = ['product', 'design', 'qa', 'mobile', 'backend', 'devops', 'marketing', 'rivet'];
const TEAM_LABEL: Record<string, string> = {
  product: 'Product',
  design: 'Design',
  qa: 'QA',
  mobile: 'Mobile',
  backend: 'Backend',
  devops: 'DevOps',
  marketing: 'Marketing',
  rivet: 'Rivet',
};

function StatusTag({ r }: { r: Pick<Assigned, 'status' | 'notes'> }) {
  if (r.status === 'kept')
    return (
      <Tag tone="plan" className="w-fit">
        <Hand size={11} className="mr-1" /> Kept your choice
      </Tag>
    );
  if (r.status === 'adjusted')
    return (
      <Tag tone="research" className="w-fit">
        Adjusted
      </Tag>
    );
  if (r.status === 'waiting')
    return (
      <Tag tone="dev" className="w-fit">
        Waiting for a sign-in
      </Tag>
    );
  return (
    <Tag tone="qa" className="w-fit">
      Auto
    </Tag>
  );
}

/** Model chips, harness and account for one role. */
function Runs({ r }: { r: Assigned }) {
  return (
    <div className="flex min-w-0 flex-col gap-0.5">
      <div className="flex flex-wrap items-center gap-1">
        {r.models.map((m, i) => (
          <span
            key={m.id}
            className={cx(
              'rounded-sm px-1.5 py-0.5 font-mono text-xs',
              i === 0 ? 'bg-sunken text-ink' : 'border border-border text-ink-3',
            )}
            title={i === 0 ? 'First choice' : 'Fallback'}
          >
            {m.label}
          </span>
        ))}
        <span className="text-xs text-ink-3">· {r.effort}</span>
      </div>
      <div className="truncate text-xs text-ink-3">
        {r.harness ?? 'no harness'}
        {r.account ? ` · ${r.account.label}` : r.harness ? ' · not signed in' : ''}
      </div>
    </div>
  );
}

export function ModelsStep({ preset, onPreset }: { preset: PresetId; onPreset: (p: PresetId) => void }) {
  const trpc = useTRPC();
  const qc = useQueryClient();
  const { data } = useQuery({ ...trpc.setup.assignment.queryOptions({ preset }), ...FRESH });
  const reset = useMutation(
    trpc.setup.resetRole.mutationOptions({
      onSuccess: () => void qc.invalidateQueries({ queryKey: trpc.setup.pathKey() }),
      onError: (e) => toast.error(e.message),
    }),
  );
  const roles = data?.roles ?? [];
  const adjusted = roles.filter((r) => r.status === 'adjusted').length;
  const kept = roles.filter((r) => r.status === 'kept').length;

  return (
    <div className="flex flex-col gap-4">
      <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
        {PRESETS.map((p) => (
          <button
            key={p.id}
            type="button"
            aria-pressed={preset === p.id}
            data-testid={`preset-${p.id}`}
            onClick={() => onPreset(p.id)}
            className={cx(
              'flex flex-col gap-1 rounded-xl border bg-surface px-4 py-3 text-left transition-colors',
              preset === p.id ? 'border-ink ring-1 ring-ink' : 'border-border hover:border-border-strong',
            )}
          >
            <span className="flex items-center gap-2 text-md font-semibold text-ink">
              {p.label}
              {data?.current === p.id && <Tag>current</Tag>}
            </span>
            <span className="text-sm text-ink-2">{p.body}</span>
          </button>
        ))}
      </div>

      <section className="overflow-hidden rounded-xl border border-border bg-surface" data-testid="assignment">
        <header className="flex flex-wrap items-center justify-between gap-3 border-b border-border px-[18px] py-[14px]">
          <div className="flex min-w-0 items-center gap-2">
            <h3 className="m-0 text-base font-semibold text-ink">What each role gets</h3>
            <span className="truncate font-mono text-xs text-ink-3">
              {roles.length} roles · {adjusted} adjusted · {kept} kept
            </span>
          </div>
          <span className="text-xs text-ink-3">
            From{' '}
            {data?.providers.length ? data.providers.map((p) => p.harness).join(' + ') : 'no signed-in harness yet'}
          </span>
        </header>
        <div className="grid grid-cols-[minmax(160px,1.1fr)_minmax(200px,1.4fr)_minmax(180px,1.6fr)] gap-x-4 border-b border-border bg-bg px-[18px] py-1.5 text-xs font-medium text-ink-3">
          <span>Role</span>
          <span>Model · harness</span>
          <span>Why</span>
        </div>
        {roles.map((r) => (
          <div
            key={r.role}
            data-testid={`assign-${r.role}`}
            className="grid grid-cols-[minmax(160px,1.1fr)_minmax(200px,1.4fr)_minmax(180px,1.6fr)] items-center gap-x-4 border-b border-border px-[18px] py-2 last:border-b-0"
          >
            <div className="flex min-w-0 items-center gap-2">
              <Avatar team={r.team} size={24} />
              <span className="truncate text-sm font-medium text-ink">{r.label}</span>
            </div>
            <Runs r={r} />
            <div className="flex min-w-0 flex-wrap items-center gap-1.5">
              <StatusTag r={r} />
              {r.notes
                .filter((n) => n !== 'Kept your choice')
                .map((n) => (
                  <span key={n} className="text-xs text-ink-2">
                    {n}
                  </span>
                ))}
              {r.status === 'kept' && (
                <Button
                  kind="ghost"
                  size="sm"
                  disabled={reset.isPending}
                  onClick={() => reset.mutate({ role: r.role })}
                  title="Let auto assignment pick for this role again"
                >
                  <RotateCcw size={12} /> Use auto
                </Button>
              )}
            </div>
          </div>
        ))}
      </section>
    </div>
  );
}

export function CrewStep() {
  const trpc = useTRPC();
  const qc = useQueryClient();
  const { data } = useQuery({ ...trpc.setup.crew.queryOptions({}), ...FRESH });
  const { data: overview } = useQuery(trpc.crew.overview.queryOptions({ appId: null }));
  const [open, setOpen] = useState<Gap | null>(null);
  const roles = data?.roles ?? [];
  const gapOf = (kind: string, name: string): Gap =>
    overview?.gaps.find((g) => g.kind === kind && g.name === name) ??
    ({ kind, name, roles: roles.filter((r) => r.missing.some((m) => m.name === name)).map((r) => r.role) } as Gap);
  const missing = data?.gaps.length ?? 0;
  const leads = roles.filter((r) => r.lead).length;
  const skills = new Set(roles.flatMap((r) => r.skills)).size;

  return (
    <div className="flex flex-col gap-4">
      <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
        {[
          [roles.length, 'Roles'],
          [leads, 'With a team agent'],
          [skills, 'Team skills'],
          [missing, 'Missing'],
        ].map(([v, l]) => (
          <div key={l} className="flex flex-col gap-0.5 rounded-xl border border-border bg-surface px-4 py-3">
            <span
              className={cx('text-[22px] font-semibold tabular-nums', l === 'Missing' && v ? 'text-dev' : 'text-ink')}
            >
              {v}
            </span>
            <span className="text-xs text-ink-3">{l}</span>
          </div>
        ))}
      </div>
      {data && !data.libraryRoot && (
        <p className="m-0 rounded-lg border border-border bg-research-tint px-3 py-2 text-sm text-research">
          The team library is not synced yet, so agents get Shipwright role prompts only. Sync it in Settings › Team
          agent files.
        </p>
      )}
      <ReusedFromApps />
      <section className="overflow-hidden rounded-xl border border-border bg-surface" data-testid="crew">
        {TEAMS.map((team) => {
          const rows = roles.filter((r) => r.team === team);
          if (!rows.length) return null;
          return (
            <div key={team}>
              <div className="flex items-center gap-2 border-b border-border bg-bg px-[18px] py-1.5">
                <Avatar team={team} size={20} />
                <span className="text-xs font-semibold uppercase tracking-[0.6px] text-ink-3">{TEAM_LABEL[team]}</span>
              </div>
              {rows.map((r) => (
                <div
                  key={r.role}
                  data-testid={`crew-${r.role}`}
                  className={cx(
                    'grid grid-cols-[minmax(150px,1fr)_minmax(190px,1.2fr)_minmax(220px,2fr)] items-start gap-x-4 border-b border-border px-[18px] py-2.5 last:border-b-0',
                    r.missing.length > 0 && 'bg-dev-tint',
                  )}
                >
                  <div className="flex min-w-0 flex-col gap-1">
                    <span className="truncate text-sm font-medium text-ink">{r.label}</span>
                    <StatusTag r={r} />
                  </div>
                  <Runs r={r} />
                  <div className="flex min-w-0 flex-col gap-1">
                    <span className="truncate text-xs text-ink-2">
                      {r.lead ? `Team agent ${r.lead}` : 'Shipwright role prompt'}
                      {r.helpers.length ? ` · helpers ${r.helpers.join(', ')}` : ''}
                    </span>
                    <div className="flex flex-wrap gap-1">
                      {r.skills.map((s) => (
                        <Tag key={s} tone="outline" className="font-mono">
                          {s}
                        </Tag>
                      ))}
                      {r.missing.map((m) => (
                        <button
                          key={`${m.kind}:${m.name}`}
                          type="button"
                          data-testid={`missing-${m.name}`}
                          onClick={() => setOpen(gapOf(m.kind, m.name))}
                          className="inline-flex items-center gap-1 rounded-sm bg-dev-soft px-1.5 py-0.5 font-mono text-xs font-medium text-dev hover:underline"
                          title="Missing: find it in a library or generate it"
                        >
                          <Search size={11} /> {m.name}
                        </button>
                      ))}
                      {!r.skills.length && !r.missing.length && <span className="text-xs text-ink-3">no skills</span>}
                    </div>
                  </div>
                </div>
              ))}
            </div>
          );
        })}
      </section>
      {open && (
        <FindDialog
          gap={open}
          onClose={() => setOpen(null)}
          onDone={() => {
            void qc.invalidateQueries({ queryKey: trpc.setup.pathKey() });
            void qc.invalidateQueries({ queryKey: trpc.crew.pathKey() });
          }}
        />
      )}
    </div>
  );
}

export function RivetStep() {
  const trpc = useTRPC();
  const { data: providers = [] } = useQuery({ ...trpc.setup.providers.queryOptions(), ...FRESH });
  const { data: assign } = useQuery({ ...trpc.setup.assignment.queryOptions({}), ...FRESH });
  const { data: crew } = useQuery({ ...trpc.setup.crew.queryOptions({}), ...FRESH });
  const usable = providers.filter((p) => p.usable);
  const roles = assign?.roles ?? [];
  const rows: [string, string, boolean][] = [
    ['Harnesses', usable.length ? usable.map((p) => p.harness).join(', ') : 'none signed in yet', usable.length > 0],
    ['Preset', PRESETS.find((p) => p.id === assign?.current)?.label ?? '—', true],
    [
      'Roles',
      `${roles.length} assigned · ${roles.filter((r) => r.status === 'adjusted').length} adjusted to what's signed in · ${roles.filter((r) => r.status === 'kept').length} kept your choice`,
      !roles.some((r) => r.status === 'waiting'),
    ],
    [
      'Crew',
      crew
        ? `${crew.roles.filter((r) => r.lead).length} team agents · ${new Set(crew.roles.flatMap((r) => r.skills)).size} skills · ${crew.gaps.length} missing`
        : '—',
      !crew?.gaps.length,
    ],
  ];

  return (
    <div className="flex flex-col gap-4" data-testid="meet-rivet">
      <section className="flex flex-col gap-4 rounded-xl border border-border bg-surface p-5">
        <div className="flex items-center gap-4">
          <Avatar team="rivet" size={96} />
          <div className="flex flex-col gap-1">
            <div className="text-lg font-semibold text-ink">Rivet runs the crew</div>
            <div className="max-w-[520px] text-sm text-ink-2">
              One character, seven team outfits. Every agent shows Rivet in its team's colours, with the role name next
              to it. When a sign-in is added, removed or runs out, I move roles to what can still run and update every
              app's crew.
            </div>
          </div>
        </div>
        <div className="flex flex-wrap gap-3">
          {TEAMS.filter((t) => t !== 'rivet').map((t) => (
            <div key={t} className="flex flex-col items-center gap-1">
              <Avatar team={t} size={40} />
              <span className="text-xs text-ink-2">{TEAM_LABEL[t]}</span>
            </div>
          ))}
        </div>
      </section>
      <section className="overflow-hidden rounded-xl border border-border bg-surface">
        {rows.map(([k, v, ok]) => (
          <div key={k} className="flex items-center gap-3 border-b border-border px-[18px] py-3 last:border-b-0">
            {ok ? (
              <CircleCheck size={16} className="shrink-0 text-qa" />
            ) : (
              <CircleAlert size={16} className="shrink-0 text-research" />
            )}
            <span className="w-[110px] shrink-0 text-sm font-semibold text-ink">{k}</span>
            <span className="min-w-0 flex-1 text-sm text-ink-2">{v}</span>
          </div>
        ))}
      </section>
    </div>
  );
}
