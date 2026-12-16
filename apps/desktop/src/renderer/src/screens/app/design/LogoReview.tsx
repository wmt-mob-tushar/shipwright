import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Check, Loader2, RotateCcw, ThumbsUp } from 'lucide-react';
import { useState } from 'react';
import { toast } from 'sonner';
import { MadeWith } from '../../../components/MadeWith';
import { Button, PanelHeader } from '../../../components/ui';
import { cx } from '../../../lib/format';
import { useTRPC } from '../../../lib/trpc';

/**
 * Design › Logo review: the concepts the designer draws in Pencil (Plan › brand:logos), shown as soon as each is
 * exported. Approve one: it becomes the app's logo (docs/10-marketing/logo.png) and design goes on with it. Reject: they
 * are drawn again with your note. Images render as <img> (older SVG concepts too, so no scripts run).
 */
export function LogoReview({ appId }: { appId: string }) {
  const trpc = useTRPC();
  const qc = useQueryClient();
  const [rejecting, setRejecting] = useState(false);
  const [note, setNote] = useState('');
  const { data } = useQuery({
    ...trpc.naming.logos.queryOptions({ appId }),
    refetchInterval: (q) => (q.state.data?.drawing ? 4_000 : 20_000),
  });
  const refresh = () => {
    void qc.invalidateQueries({ queryKey: trpc.naming.pathKey() });
    void qc.invalidateQueries({ queryKey: trpc.pipeline.pathKey() });
  };
  const approve = useMutation(
    trpc.naming.pickLogo.mutationOptions({
      onSuccess: () => {
        toast.success('Logo approved', { description: 'Design uses it for every screen, the app icon and the store.' });
        refresh();
      },
      onError: (e) => toast.error(e.message),
    }),
  );
  const reject = useMutation(
    trpc.naming.rejectLogos.mutationOptions({
      onSuccess: () => {
        toast.success('Logos rejected', { description: 'The designer draws new ones in Pencil with your note.' });
        setRejecting(false);
        setNote('');
        refresh();
      },
      onError: (e) => toast.error(e.message),
    }),
  );
  if (data?.missing)
    return (
      <section className="w-full rounded-xl border border-research/60 bg-surface" data-testid="logo-missing">
        <PanelHeader title="Logo" count="the concepts are missing: design waits for a logo" divider />
        <div className="flex flex-wrap items-center gap-3 p-4 text-sm text-ink-2">
          <span className="min-w-0 flex-1">
            The logo concepts were removed from docs/10-marketing/logos. Draw them again in Pencil, then approve one.
          </span>
          <Button kind="primary" disabled={reject.isPending} onClick={() => reject.mutate({ appId, note: null })}>
            Draw logos again
          </Button>
        </div>
      </section>
    );
  if (!data || (!data.drawing && !data.logos.length)) return null;
  const busy = approve.isPending || reject.isPending;
  const slots = data.drawing ? Math.max(4, data.logos.length) : data.logos.length;
  return (
    <section className="w-full rounded-xl border border-border bg-surface" data-testid="logo-review">
      <PanelHeader
        title="Logo"
        count={
          data.drawing
            ? 'drawing in Pencil…'
            : data.picked
              ? 'approved'
              : 'approve one, or reject to redraw: design waits for it'
        }
        divider
        actions={
          !data.drawing && (
            <Button size="sm" kind="ghost" disabled={busy} onClick={() => setRejecting((r) => !r)}>
              <RotateCcw size={13} /> Reject all
            </Button>
          )
        }
      />
      {rejecting && (
        <div className="flex flex-col gap-2 border-b border-border p-4">
          <label htmlFor="logo-note" className="text-sm text-ink-2">
            What should change? (optional; the designer reads it)
          </label>
          <textarea
            id="logo-note"
            rows={2}
            maxLength={2000}
            value={note}
            onChange={(e) => setNote(e.target.value)}
            placeholder="e.g. calmer, rounder shapes; no leaf; try the deep green"
            className="w-full rounded-lg border border-border-strong bg-bg px-3 py-2 text-sm text-ink"
          />
          <div className="flex justify-end gap-2">
            <Button size="sm" onClick={() => setRejecting(false)}>
              Cancel
            </Button>
            <Button
              size="sm"
              kind="danger"
              disabled={busy}
              data-testid="logo-reject"
              onClick={() => reject.mutate({ appId, note: note.trim() || null })}
            >
              {reject.isPending ? 'Rejecting…' : 'Reject and redraw'}
            </Button>
          </div>
        </div>
      )}
      {data.research && (
        <div className="mx-4 mt-4 rounded-lg bg-plan-soft px-3 py-2 text-sm text-ink-2" data-testid="logo-direction">
          <span className="font-semibold text-plan">Direction from research: </span>
          {data.research}
        </div>
      )}
      <div className="grid grid-cols-[repeat(auto-fill,minmax(150px,190px))] gap-3 p-4">
        {Array.from({ length: slots }, (_, i) => {
          const l = data.logos[i];
          if (!l)
            return (
              <div
                key={`slot-${i}`}
                className="flex aspect-square flex-col items-center justify-center gap-2 rounded-xl border border-dashed border-border bg-bg text-xs text-ink-3"
              >
                <Loader2 size={16} className="animate-spin motion-reduce:animate-none" />
                Drawing concept {i + 1}…
              </div>
            );
          const on = data.picked === l.file;
          return (
            <div
              key={l.file}
              className={cx(
                'flex flex-col gap-2 rounded-xl border bg-bg p-3',
                on ? 'border-qa ring-2 ring-qa/40' : 'border-border',
              )}
            >
              <div className="relative flex aspect-square items-center justify-center overflow-hidden rounded-[22%] bg-surface">
                {l.src ? (
                  <img alt={l.concept} className="size-full object-contain" src={l.src} />
                ) : (
                  <span className="text-xs text-ink-3">not shown: failed the logo check</span>
                )}
                {on && (
                  <span className="absolute right-2 top-2 flex size-6 items-center justify-center rounded-full bg-qa text-bg">
                    <Check size={14} />
                  </span>
                )}
              </div>
              <span className="line-clamp-2 text-xs text-ink-2">{l.concept}</span>
              <MadeWith by={data.madeBy} compact />
              {l.colors.length > 0 && (
                <span className="flex gap-1">
                  {l.colors.slice(0, 4).map((c) => (
                    <span key={c} className="size-3 rounded-full border border-border" style={{ background: c }} />
                  ))}
                </span>
              )}
              {!data.drawing &&
                (on ? (
                  <span className="flex h-[28px] items-center justify-center gap-1 rounded-lg bg-qa-soft text-sm font-medium text-qa">
                    <Check size={13} /> Approved
                  </span>
                ) : (
                  <Button
                    size="sm"
                    kind="primary"
                    disabled={busy || !l.src}
                    onClick={() => approve.mutate({ appId, file: l.file })}
                  >
                    <ThumbsUp size={13} /> Approve
                  </Button>
                ))}
            </div>
          );
        })}
      </div>
    </section>
  );
}
