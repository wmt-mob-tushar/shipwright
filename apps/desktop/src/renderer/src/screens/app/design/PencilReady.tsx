/**
 * Pencil status on the Design tab while P4 needs Pencil. The designers draw in the document Pencil has open: a blank
 * one is taken at once, one that already has designs waits for "Use this file", and from then on the app keeps that
 * document. The guard re-checks every 30 s and P4 starts by itself. Data: `design.pencil` (main/pencilguard).
 */
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Check, Copy, Loader2, PenTool, Play, RefreshCw } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '../../../components/ui';
import { cx } from '../../../lib/format';
import { useTRPC } from '../../../lib/trpc';

const TITLE: Record<string, string> = {
  'not-running': 'Open Pencil to start the design',
  'no-document': 'Open a document in Pencil',
  confirm: 'Design in the document Pencil has open?',
  'wrong-document': "Switch Pencil to this app's design file",
  checking: 'Checking Pencil…',
  unavailable: "Pencil isn't set up",
};

const SUB: Record<string, string> = {
  'not-running': 'Open the Pencil app with any new document (File › New). The designers start in it by themselves.',
  'no-document': 'File › New is enough. The designers start in it by themselves.',
  confirm:
    'It already has designs on it. Use it for this app, or open a new document in Pencil and the designers start there.',
  checking: 'Looking at the document Pencil has open.',
  unavailable: 'Install Pencil, or set its path in Settings › Tools.',
};

export function PencilReady({ appId, phaseStatus }: { appId: string; phaseStatus: string | undefined }) {
  const trpc = useTRPC();
  const qc = useQueryClient();
  const q = useQuery({ ...trpc.design.pencil.queryOptions({ appId }), refetchInterval: 10_000 });
  const recheck = useMutation({
    mutationFn: () => qc.fetchQuery(trpc.design.pencil.queryOptions({ appId, fresh: true })),
    onSuccess: (st) => {
      qc.setQueryData(trpc.design.pencil.queryKey({ appId }), st);
      if (st?.status === 'ok') toast.success('Pencil is ready');
    },
  });
  const use = useMutation(
    trpc.design.usePencilFile.mutationOptions({
      onSuccess: (st) => {
        qc.setQueryData(trpc.design.pencil.queryKey({ appId }), st);
        toast.success('Designing in this document');
      },
      onError: (e) => toast.error(e.message),
    }),
  );
  const start = useMutation(
    trpc.pipeline.start.mutationOptions({
      onSuccess: () => {
        toast.success('Design started');
        void qc.invalidateQueries({ queryKey: trpc.pipeline.pathKey() });
      },
      onError: (e) => toast.error(e.message),
    }),
  );
  const st = q.data;
  if (!st) return null;
  const ready = st.status === 'ok';
  // Ready and already running: nothing to say.
  if (ready && phaseStatus === 'running') return null;
  const file = st.expected.split('/').pop();
  const copy = () => {
    void navigator.clipboard.writeText(st.expected);
    toast.success('Path copied');
  };

  return (
    <section
      data-testid="pencil-ready"
      data-status={st.status}
      className={cx(
        'relative overflow-hidden rounded-xl border bg-surface',
        ready ? 'border-qa/50' : 'border-research/50',
      )}
    >
      <div className={cx('absolute inset-y-0 left-0 w-1', ready ? 'bg-qa' : 'bg-research')} />
      <div className="flex flex-wrap items-start gap-5 px-6 py-5">
        <div
          className={cx(
            'flex size-11 shrink-0 items-center justify-center rounded-xl',
            ready ? 'bg-qa-soft text-qa' : 'bg-research-soft text-research',
          )}
        >
          {st.status === 'checking' ? <Loader2 size={20} className="animate-spin" /> : <PenTool size={20} />}
        </div>
        <div className="min-w-[260px] flex-1">
          <h3 className="m-0 text-lg font-semibold text-ink">
            {ready ? 'Pencil is ready' : (TITLE[st.status] ?? 'Pencil needs you')}
          </h3>
          <p className="m-0 mt-1 text-sm text-ink-2">
            {ready
              ? phaseStatus === 'gate' || phaseStatus === 'approved'
                ? 'The design file is open in Pencil.'
                : 'Design starts by itself, or start it now.'
              : st.status === 'wrong-document'
                ? `Pencil has ${st.active?.split('/').pop() ?? 'another file'} open. This app designs in ${file}; switch Pencil to it.`
                : (SUB[st.status] ?? st.message)}
          </p>
          {(ready || st.status === 'wrong-document' || st.status === 'confirm') && (
            <button
              type="button"
              onClick={copy}
              title="Copy the path"
              className="mt-3 flex w-full max-w-[640px] items-center gap-2 rounded-md border border-border bg-bg px-2.5 py-1.5 text-left font-mono text-xs text-ink hover:border-ink-3"
            >
              <span className="text-ink-3">{st.status === 'confirm' ? 'open' : 'design file'}</span>
              <span className="min-w-0 flex-1 truncate">{st.status === 'confirm' ? st.active : st.expected}</span>
              <Copy size={12} className="shrink-0 text-ink-3" />
            </button>
          )}
        </div>
        <div className="flex shrink-0 flex-col items-end gap-2">
          {ready && phaseStatus !== 'gate' && phaseStatus !== 'approved' ? (
            <Button kind="primary" onClick={() => start.mutate({ appId, phase: 'P4' })} disabled={start.isPending}>
              <Play size={13} /> Start design
            </Button>
          ) : st.status === 'confirm' ? (
            <Button kind="primary" onClick={() => use.mutate({ appId })} disabled={use.isPending}>
              <Check size={13} /> Use this file
            </Button>
          ) : null}
          {!ready && (
            <Button onClick={() => recheck.mutate()} disabled={recheck.isPending}>
              <RefreshCw size={13} className={cx(recheck.isPending && 'animate-spin')} /> Check again
            </Button>
          )}
          {!ready && <span className="text-2xs text-ink-3">Checks by itself every 30 s</span>}
        </div>
      </div>
    </section>
  );
}
