import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate } from '@tanstack/react-router';
import { Check, FileText } from 'lucide-react';
import { useState } from 'react';
import { toast } from 'sonner';
import { Button } from '../../../components/ui';
import { useTRPC } from '../../../lib/trpc';

/**
 * G4 on the Design tab, while P4 waits at its gate: approve the designs (Build starts) or send them back with a
 * comment (the designers run again from it). Mirrors the G2 banner and the G3 sign-off.
 */
export function G4Bar({
  appId,
  name,
  attempt,
  screens,
  modules,
  review,
}: {
  appId: string;
  name: string;
  attempt: number;
  screens: number;
  modules: number;
  /** docs/06-design/review.md, when QA wrote it. */
  review: boolean;
}) {
  const trpc = useTRPC();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const [rejecting, setRejecting] = useState(false);
  const [comment, setComment] = useState('');

  const decide = useMutation(
    trpc.pipeline.decide.mutationOptions({
      onSuccess: (_r, v) => {
        for (const k of [trpc.pipeline.pathKey(), trpc.needs.pathKey(), trpc.design.pathKey()])
          void qc.invalidateQueries({ queryKey: k });
        if (v.decision === 'approved') {
          toast.success('G4 approved: Build is starting from these designs');
          void navigate({ to: '/apps/$appId', params: { appId } });
        } else {
          toast('Designs sent back', { description: 'The designers start again from your note.' });
          setRejecting(false);
          setComment('');
        }
      },
      onError: (e) => toast.error(e.message),
    }),
  );
  const busy = decide.isPending;

  return (
    <div
      className="flex w-full flex-col gap-3 rounded-xl border border-research bg-surface px-5 py-3.5"
      data-testid="g4-bar"
    >
      <div className="flex w-full flex-wrap items-center gap-4">
        <div className="flex size-10 shrink-0 items-center justify-center rounded-xl bg-research-soft font-mono text-md font-semibold text-research">
          G4
        </div>
        <div className="flex min-w-[260px] flex-1 flex-col gap-[3px]">
          <h2 className="m-0 text-[15px] font-semibold tracking-[-0.1px] text-ink">
            Approve the designs for {name}
            {attempt > 1 && <span className="ml-2 text-xs font-normal text-ink-3">attempt {attempt}</span>}
          </h2>
          <p className="m-0 text-sm leading-[17px] text-ink-2">
            {screens} screen{screens === 1 ? '' : 's'} across {modules} module{modules === 1 ? '' : 's'}
            {review ? ', checked by QA' : ''}. Approve to start Build from them; request changes and the designers start
            again from your note.
          </p>
        </div>
        {!rejecting && (
          <div className="flex flex-wrap items-center gap-2">
            {review && (
              <Link
                to="/apps/$appId/docs"
                params={{ appId }}
                search={{ file: 'docs/06-design/review.md' }}
                className="inline-flex items-center gap-1.5 rounded-lg px-2 py-[7px] text-md font-medium text-ink-2 hover:bg-sunken hover:text-ink"
              >
                <FileText size={14} /> Design review
              </Link>
            )}
            <Button size="md" onClick={() => setRejecting(true)} disabled={busy}>
              Request changes
            </Button>
            <Button
              size="md"
              kind="primary"
              disabled={busy}
              onClick={() => decide.mutate({ appId, phase: 'P4', decision: 'approved', comment: null })}
            >
              <Check size={14} /> Approve designs
            </Button>
          </div>
        )}
      </div>
      {rejecting && (
        <div className="flex flex-col gap-2 pl-14">
          <textarea
            // biome-ignore lint/a11y/noAutofocus: the box opens on the user's click
            autoFocus
            value={comment}
            onChange={(e) => setComment(e.target.value)}
            rows={3}
            maxLength={4000}
            placeholder="What should change? Name the screens and states. The designers start again from your note."
            className="w-full resize-y rounded-lg border border-border-strong bg-surface px-2.5 py-2 text-sm leading-[17px] text-ink outline-none placeholder:text-ink-3 focus:border-plan"
          />
          <div className="flex flex-wrap items-center gap-2">
            <Button
              kind="danger"
              disabled={!comment.trim() || busy}
              onClick={() => decide.mutate({ appId, phase: 'P4', decision: 'rejected', comment: comment.trim() })}
            >
              Send back to design
            </Button>
            <Button kind="ghost" onClick={() => setRejecting(false)}>
              Cancel
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}
