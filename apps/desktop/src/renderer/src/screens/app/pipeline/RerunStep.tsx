import { useMutation, useQueryClient } from '@tanstack/react-query';
import { RotateCcw } from 'lucide-react';
import { useState } from 'react';
import { toast } from 'sonner';
import { Button } from '../../../components/ui';
import { cx } from '../../../lib/format';
import { useTRPC } from '../../../lib/trpc';
import type { PhaseId, Step } from './model';

/**
 * "Run again" for a finished agent step you are not happy with: it and the steps after it in its phase start over
 * (no step cache), with what you want changed. A phase at its gate, or already decided, waits for you again.
 */
export function RerunStep({ appId, phase, step }: { appId: string; phase: PhaseId; step: Step }) {
  const trpc = useTRPC();
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  const [note, setNote] = useState('');
  const rerun = useMutation(
    trpc.pipeline.rerun.mutationOptions({
      onSuccess: () => {
        void qc.invalidateQueries({ queryKey: trpc.pipeline.view.queryKey({ appId }) });
        toast.success(`${step.label} runs again`, {
          description: note.trim()
            ? `With your note: "${note.trim().slice(0, 80)}"`
            : 'From its inputs, without the cache.',
        });
        setOpen(false);
        setNote('');
      },
      onError: (e) => toast.error(e.message),
    }),
  );
  if (phase === 'P0') return null; // the intake is yours, not an agent's
  const gated = phase;
  return (
    <span className="relative inline-flex">
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        aria-expanded={open}
        data-testid={`rerun-${step.id}`}
        title="Not happy with it? Run this step (and the steps after it) again"
        className={cx(
          'inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-xs font-medium',
          open ? 'bg-sunken text-ink' : 'text-ink-2 hover:bg-sunken hover:text-ink',
        )}
      >
        <RotateCcw size={12} />
        Run again
      </button>
      {open && (
        <div className="absolute top-full right-0 z-30 mt-1 flex w-[320px] flex-col gap-2 rounded-lg border border-border bg-surface p-3 shadow-lg">
          <span className="text-sm font-medium text-ink">Run {step.label} again</span>
          <textarea
            // biome-ignore lint/a11y/noAutofocus: the popover opens for this input
            autoFocus
            className="h-20 resize-none rounded-md border border-border bg-bg px-2 py-1.5 text-sm text-ink outline-none focus:border-border-strong"
            placeholder="What should change? (optional) e.g. Look at pricing in India too"
            value={note}
            maxLength={4000}
            onChange={(e) => setNote(e.target.value)}
          />
          <span className="text-2xs text-ink-3">
            Steps after it in this phase run again too. Finished phases after it keep their results.
          </span>
          <div className="flex justify-end gap-2">
            <Button size="sm" onClick={() => setOpen(false)}>
              Cancel
            </Button>
            <Button
              size="sm"
              kind="primary"
              disabled={rerun.isPending}
              onClick={() => rerun.mutate({ appId, phase: gated, step: step.id, note: note.trim() || null })}
            >
              {rerun.isPending ? 'Starting…' : 'Run again'}
            </Button>
          </div>
        </div>
      )}
    </span>
  );
}
