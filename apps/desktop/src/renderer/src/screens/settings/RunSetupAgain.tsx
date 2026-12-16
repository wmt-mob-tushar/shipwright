/** Settings: re-opens the welcome wizard from its first step (Home keeps working; setup stays marked done). */
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useNavigate } from '@tanstack/react-router';
import { Sparkles } from 'lucide-react';
import { useTRPC } from '../../lib/trpc';

export function RunSetupAgain() {
  const trpc = useTRPC();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const restart = useMutation(
    trpc.setup.restart.mutationOptions({
      onSuccess: () => {
        // The wizard resumes from the saved step: drop the cached one so it opens on the first step.
        qc.removeQueries({ queryKey: trpc.setup.state.queryKey() });
        void navigate({ to: '/setup' });
      },
    }),
  );
  return (
    <button
      type="button"
      data-testid="run-setup-again"
      disabled={restart.isPending}
      onClick={() => restart.mutate()}
      className="flex shrink-0 items-center gap-[10px] whitespace-nowrap rounded-lg border border-transparent px-[9px] py-[6px] text-md font-medium text-ink-2 hover:bg-surface/60 hover:text-ink lg:mt-2 lg:w-full"
    >
      <Sparkles size={15} strokeWidth={1.75} className="shrink-0" />
      <span className="truncate">Run setup again</span>
    </button>
  );
}
