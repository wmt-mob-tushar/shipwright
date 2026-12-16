/** Welcome step 1 · Machine check: the CLIs and tools found on this machine (design 01 · First run). */
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { CircleCheck, CircleX, RefreshCw, TriangleAlert } from 'lucide-react';
import { toast } from 'sonner';
import { Avatar, Button } from '../../components/ui';
import { cx } from '../../lib/format';
import { useTRPC } from '../../lib/trpc';

/** What each tool is for (design copy), by check id. */
const USE: Record<string, string> = {
  claude: 'Lane 1 · agents for planning, design, build, review',
  codex: 'Lane 1 · analyst B, test code, device runs',
  firebase: 'Release · App Distribution uploads',
  android: 'Device lab · QA device runs',
  maestro: 'QA · flows re-run free on every build',
  ios: 'Add a Mac build agent or Codemagic before iOS release',
  pencil: 'Design · screens and QA flow review',
};

const installCmd = (detail: string) => /Run: (.+)$/.exec(detail)?.[1] ?? null;

export function MachineStep({ onAccounts }: { onAccounts: () => void }) {
  const trpc = useTRPC();
  const qc = useQueryClient();
  const checks = useQuery(trpc.machine.check.queryOptions());
  const fix = useMutation(
    trpc.machine.fix.mutationOptions({
      onSuccess: () => {
        toast.success('PATH fixed from your login shell');
        void qc.invalidateQueries({ queryKey: trpc.machine.check.queryKey() });
      },
      onError: (e) => toast.error(e.message),
    }),
  );
  // Agents run only on the agent CLIs, so the old API-key router check is not shown.
  const list = (checks.data ?? []).filter((c) => c.id !== 'router');
  const attention = list.filter((c) => c.status !== 'ok').length;

  return (
    <section className="overflow-hidden rounded-xl border border-border bg-surface" data-testid="machine-tools">
      <header className="flex items-center justify-between gap-4 border-b border-border px-[18px] py-[14px]">
        <div className="flex min-w-0 items-center gap-2">
          <h3 className="m-0 text-base font-semibold text-ink">Tools</h3>
          <span className="truncate font-mono text-xs text-ink-3">
            {checks.isLoading
              ? 'checking…'
              : `${list.length} checked · ${attention} need${attention === 1 ? 's' : ''} attention`}
          </span>
        </div>
        <Button onClick={() => void checks.refetch()} disabled={checks.isFetching}>
          <RefreshCw size={14} className={cx(checks.isFetching && 'animate-spin')} /> Re-check
        </Button>
      </header>
      {checks.isLoading && (
        <div className="flex items-center gap-3 px-[18px] py-6 text-sm text-ink-2">
          <Avatar team="rivet" size={28} /> Rivet is checking the tools on this machine…
        </div>
      )}
      {checks.isError && (
        <div className="flex items-center gap-3 px-[18px] py-6 text-sm text-dev">
          <Avatar team="rivet" size={28} /> The machine check failed: {checks.error.message}
        </div>
      )}
      {list.map((c) => {
        const cmd = c.status === 'missing' ? installCmd(c.detail) : null;
        const detail = [c.version ? `v${c.version}` : null, cmd ? c.detail.replace(/\.?\s*Run: .+$/, '') : c.detail]
          .filter(Boolean)
          .join(' · ');
        return (
          <div
            key={c.id}
            className={cx(
              'flex items-center gap-[14px] border-b border-border px-[18px] py-3 last:border-b-0',
              (c.status === 'missing' || c.status === 'error') && 'bg-dev-tint',
            )}
          >
            {c.status === 'ok' ? (
              <CircleCheck size={18} className="shrink-0 text-qa" />
            ) : c.status === 'warn' ? (
              <TriangleAlert size={18} className="shrink-0 text-research" />
            ) : (
              <CircleX size={18} className="shrink-0 text-dev" />
            )}
            <div className="flex w-[240px] shrink-0 flex-col gap-0.5 lg:w-[280px]">
              <div className="text-md font-semibold text-ink">{c.label}</div>
              <div
                className={cx(
                  'break-words font-mono text-xs',
                  c.status === 'ok' ? 'text-ink-3' : c.status === 'warn' ? 'text-research' : 'text-dev',
                )}
              >
                {detail}
              </div>
            </div>
            <div className="min-w-0 flex-1 text-sm text-ink-2">{USE[c.id] ?? ''}</div>
            <div className="flex w-[120px] shrink-0 justify-end">
              {c.fix?.id === 'fix-path' && (
                <Button onClick={() => fix.mutate({ id: 'fix-path' })} disabled={fix.isPending}>
                  {c.fix.label}
                </Button>
              )}
              {c.fix?.id === 'open-accounts' && c.status !== 'ok' && (
                <Button onClick={onAccounts}>{c.fix.label}</Button>
              )}
              {cmd && (
                <Button
                  kind="primary"
                  title={cmd}
                  onClick={() => {
                    void navigator.clipboard.writeText(cmd);
                    toast('Install command copied. Run it in a terminal, then Re-check.');
                  }}
                >
                  Install
                </Button>
              )}
            </div>
          </div>
        );
      })}
    </section>
  );
}
