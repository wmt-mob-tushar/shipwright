/**
 * Welcome step 2 · Providers and accounts: the Harnesses panel (install, sign in, limits; Settings › Harnesses)
 * with a summary on top of which providers roles can use now. Every sign-in change re-runs auto assignment.
 */
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { CircleCheck, CircleDashed, TriangleAlert } from 'lucide-react';
import { cx } from '../../lib/format';
import { useTRPC } from '../../lib/trpc';
import { HarnessesPanel } from '../settings/Harnesses';

export function ProvidersStep() {
  const trpc = useTRPC();
  const qc = useQueryClient();
  const { data: providers = [] } = useQuery({
    ...trpc.setup.providers.queryOptions(),
    refetchInterval: 5000,
    staleTime: 0,
    refetchOnMount: 'always',
  });
  const reassign = useMutation(
    trpc.setup.reassign.mutationOptions({
      onSettled: () => void qc.invalidateQueries({ queryKey: trpc.setup.pathKey() }),
    }),
  );
  const usable = providers.filter((p) => p.usable);
  // Harnesses that can run sessions; the rest appear only once signed in.
  const shown = providers.filter((p) => p.usable || p.accounts.length || ['claude', 'codex'].includes(p.provider));

  return (
    <div className="flex flex-col gap-4">
      <section className="overflow-hidden rounded-xl border border-border bg-surface" data-testid="setup-providers">
        <header className="flex flex-wrap items-center gap-2 border-b border-border px-[18px] py-[12px]">
          <h3 className="m-0 text-base font-semibold text-ink">Roles can use</h3>
          <span className="font-mono text-xs text-ink-3">
            {usable.length} harness{usable.length === 1 ? '' : 'es'} signed in
          </span>
        </header>
        <div className="flex flex-wrap gap-2 px-[18px] py-3">
          {shown.map((p) => (
            <div
              key={p.provider}
              data-testid={`provider-${p.provider}`}
              className={cx(
                'flex min-w-0 items-center gap-2 rounded-lg border px-3 py-1.5',
                p.usable ? 'border-border bg-surface' : 'border-dashed border-border-strong',
              )}
            >
              {p.usable ? (
                <CircleCheck size={14} className="shrink-0 text-qa" />
              ) : p.accounts.length ? (
                <TriangleAlert size={14} className="shrink-0 text-research" />
              ) : (
                <CircleDashed size={14} className="shrink-0 text-ink-3" />
              )}
              <span className="text-sm font-semibold text-ink">{p.harness}</span>
              <span className="truncate text-xs text-ink-3">
                {p.accounts.length
                  ? p.accounts.map((a) => (a.health === 'healthy' ? a.label : `${a.label} (${a.health})`)).join(', ')
                  : 'Not signed in'}
              </span>
            </div>
          ))}
        </div>
        <p
          className={cx(
            'm-0 border-t border-border px-[18px] py-2.5 text-sm',
            usable.length ? 'text-ink-2' : 'text-research',
          )}
        >
          {usable.length === 0
            ? 'Sign in to at least one harness below. Until then roles keep the preset and nothing can run.'
            : usable.length === 1
              ? `Only ${usable[0]!.harness} is signed in: every role runs on it, and the "different provider" rules (analyst B, test code) are relaxed until a second harness is signed in.`
              : `Roles are assigned across ${usable.map((p) => p.harness).join(' and ')}. Analyst B and test code stay on a different provider from analyst A and the code.`}
        </p>
      </section>
      <HarnessesPanel embedded onChange={() => reassign.mutate()} />
      <p className="m-0 text-xs text-ink-3">
        Supabase, GitHub, Firebase, Docker and the stores connect later, once for every app, in{' '}
        <Link to="/settings/connections" className="text-plan no-underline hover:underline">
          Settings › Connections
        </Link>
        .
      </p>
    </div>
  );
}
