import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Pause, Play, RotateCcw, Square } from 'lucide-react';
import { useState } from 'react';
import { toast } from 'sonner';
import { cx } from '../lib/format';
import { useTRPC } from '../lib/trpc';
import { Button } from './ui';

type Action = 'pause' | 'stop' | 'resume' | 'restart';

/** The app's hold state and the one switch (apps.run) for Pause · Stop · Resume · Restart. */
export function useAppRun(appId: string) {
  const trpc = useTRPC();
  const qc = useQueryClient();
  const view = useQuery({ ...trpc.pipeline.view.queryOptions({ appId }), refetchInterval: 5_000 });
  const run = useMutation(
    trpc.apps.run.mutationOptions({
      onSuccess: (r, v) => {
        const what: Record<Action, string> = {
          pause: 'Paused: sessions finish their current step and wait',
          stop: 'Stopped: nothing runs; the work stays in the folder',
          resume: r.sessions ? `Resumed: ${r.sessions} session(s) continue where they stopped` : 'Resumed',
          restart: `Restarted${r.phase ? ` ${r.phase}` : ''} from scratch`,
        };
        toast.success(what[v.action]);
        void qc.invalidateQueries();
      },
      onError: (e) => toast.error(e.message),
    }),
  );
  const phase = view.data?.phases.find((p) => ['running', 'gate', 'blocked'].includes(p.status));
  return {
    held: !!view.data?.hold,
    /** paused (sessions finish their step) or stopped (ended now); null while the app runs. */
    holdKind: (view.data?.holdKind ?? null) as 'pause' | 'stop' | null,
    phase: phase ? { id: phase.id, name: phase.name } : null,
    act: (action: Action) => run.mutate({ appId, action }),
    pending: run.isPending,
  };
}

/**
 * While the app is paused or stopped: a full-width bar at the top of its Pipeline saying so, with Resume. Nothing of
 * the app starts by itself until then (no new steps, no retries).
 */
export function AppHeldBanner({ appId, name }: { appId: string; name: string }) {
  const { held, holdKind, act, pending } = useAppRun(appId);
  if (!held) return null;
  const stopped = holdKind === 'stop';
  return (
    <div
      className={cx(
        'flex flex-wrap items-center gap-3 rounded-xl border px-4 py-3',
        stopped ? 'border-dev/40 bg-dev-soft' : 'border-research/40 bg-research-soft',
      )}
      data-testid="app-held"
      data-held={holdKind ?? 'pause'}
    >
      {stopped ? <Square size={16} className="text-dev" /> : <Pause size={16} className="text-research" />}
      <div className="flex min-w-0 flex-1 flex-col">
        <span className="font-semibold text-ink text-sm">
          {name} is {stopped ? 'stopped' : 'paused'}
        </span>
        <span className="text-ink-2 text-xs">
          {stopped
            ? 'Every agent of this app was ended; nothing runs or retries. The work stays in the folder.'
            : 'Agents finish their current step and wait; nothing new starts or retries.'}{' '}
          Resume continues each one where it stopped.
        </span>
      </div>
      <Button kind="primary" disabled={pending} onClick={() => act('resume')}>
        <Play size={14} /> {pending ? 'Resuming…' : 'Resume app'}
      </Button>
    </div>
  );
}

/**
 * Pause · Stop · Resume · Restart for one app (the app's Orchestrator bar and its ⋯ menu). Pause lets sessions finish
 * their step; Stop ends them now; both hold the pipeline. Resume continues every paused or stopped session in place.
 * Restart stops everything and runs the current phase again from scratch (asked first).
 */
export function AppRunControls({ appId, menu, onDone }: { appId: string; menu?: boolean; onDone?: () => void }) {
  const { held, holdKind, phase, act, pending } = useAppRun(appId);
  const [confirm, setConfirm] = useState(false);
  const go = (a: Action) => {
    act(a);
    setConfirm(false);
    onDone?.();
  };
  if (confirm)
    return (
      <div className={cx('flex flex-col gap-2', menu ? 'p-1' : 'rounded-lg border border-border bg-surface p-2')}>
        <span className="text-sm text-ink">Restart {phase?.name ?? 'the current phase'} from scratch?</span>
        <span className="text-xs text-ink-2">
          Running sessions stop, and every step of this phase runs again from its inputs. Earlier phases keep their
          work.
        </span>
        <div className="flex justify-end gap-2">
          <Button size="sm" onClick={() => setConfirm(false)}>
            Cancel
          </Button>
          <Button
            size="sm"
            kind="primary"
            disabled={pending}
            onClick={() => go('restart')}
            data-testid="app-restart-confirm"
          >
            <RotateCcw size={13} /> Restart
          </Button>
        </div>
      </div>
    );
  const item = 'flex items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm hover:bg-sunken disabled:opacity-50';
  if (menu)
    return (
      <div className="flex flex-col">
        {held ? (
          <button type="button" className={cx(item, 'text-qa')} disabled={pending} onClick={() => go('resume')}>
            <Play size={14} /> Resume
          </button>
        ) : (
          <>
            <button type="button" className={cx(item, 'text-ink')} disabled={pending} onClick={() => go('pause')}>
              <Pause size={14} /> Pause
            </button>
            <button type="button" className={cx(item, 'text-dev')} disabled={pending} onClick={() => go('stop')}>
              <Square size={14} /> Stop
            </button>
          </>
        )}
        <button
          type="button"
          className={cx(item, 'text-ink')}
          disabled={pending || !phase}
          onClick={() => setConfirm(true)}
          title={phase ? `Run ${phase.name} again from scratch` : 'No phase in progress'}
        >
          <RotateCcw size={14} /> Restart {phase?.name ?? 'phase'}
        </button>
      </div>
    );
  return (
    <div className="flex items-center gap-2" data-testid="app-run-controls" data-held={holdKind ?? 'running'}>
      {held ? (
        <Button kind="primary" disabled={pending} onClick={() => go('resume')}>
          <Play size={14} /> {pending ? 'Resuming…' : 'Resume app'}
        </Button>
      ) : (
        <>
          <Button disabled={pending} onClick={() => go('pause')}>
            <Pause size={14} /> Pause app
          </Button>
          <Button kind="danger" className="text-dev!" disabled={pending} onClick={() => go('stop')}>
            <Square size={14} /> Stop app
          </Button>
        </>
      )}
      <Button
        disabled={pending || !phase}
        onClick={() => setConfirm(true)}
        title={phase ? `Run ${phase.name} again from scratch` : 'No phase in progress'}
      >
        <RotateCcw size={14} /> Restart
      </Button>
    </div>
  );
}
