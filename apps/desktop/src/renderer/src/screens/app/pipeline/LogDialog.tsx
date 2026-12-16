import { useMutation } from '@tanstack/react-query';
import { Loader2 } from 'lucide-react';
import { useEffect, useRef } from 'react';
import { Button, Modal } from '../../../components/ui';
import { useTRPC } from '../../../lib/trpc';
import type { StartPhase, Step } from './model';
import { stepTitle } from './StepRow';

export type LogTarget = { phase: StartPhase; step: Step } | null;

/** A script step's log file (.shipwright/logs/<step>.log), read through a path-checked mutation. */
export function LogDialog({ appId, target, onClose }: { appId: string; target: LogTarget; onClose: () => void }) {
  const trpc = useTRPC();
  const read = useMutation(trpc.pipeline.log.mutationOptions());
  const pre = useRef<HTMLPreElement>(null);
  const { mutate, reset } = read;
  const phase = target?.phase;
  const id = target?.step.id;

  useEffect(() => {
    if (!phase || !id || (phase !== 'P4' && phase !== 'P5')) return;
    reset();
    mutate({ appId, phase, step: id });
  }, [appId, phase, id, mutate, reset]);

  // The tail is what matters: open at the bottom.
  useEffect(() => {
    if (read.data?.text && pre.current) pre.current.scrollTop = pre.current.scrollHeight;
  }, [read.data]);

  if (!target) return null;
  const path = read.data?.path ?? target.step.run?.log ?? '';
  return (
    <Modal
      open
      onClose={onClose}
      width={880}
      title={`${stepTitle(target.step)} · log`}
      sub={<span className="font-mono">{path}</span>}
      footer={
        <>
          <span className="text-xs text-ink-3">
            {read.data?.truncated ? 'Showing the last 256 kB. ' : ''}Only files in .shipwright/logs are read here.
          </span>
          <Button className="ml-auto" onClick={onClose}>
            Close
          </Button>
        </>
      }
    >
      {read.isPending ? (
        <div className="flex items-center gap-2 py-6 text-sm text-ink-3">
          <Loader2 size={14} className="animate-spin" /> Reading the log…
        </div>
      ) : read.isError ? (
        <div className="py-4 text-sm text-dev">{read.error.message}</div>
      ) : read.data && read.data.text === null ? (
        <div className="py-4 text-sm text-ink-2">
          The log is gone: a merged module's worktree is removed with its logs. The result above is what the run
          recorded.
        </div>
      ) : (
        <pre
          ref={pre}
          data-testid="step-log"
          className="m-0 max-h-[60vh] overflow-auto whitespace-pre-wrap break-all rounded-md bg-bg px-3 py-2.5 font-mono text-xs leading-relaxed text-ink"
        >
          {read.data?.text || '(empty)'}
        </pre>
      )}
    </Modal>
  );
}
