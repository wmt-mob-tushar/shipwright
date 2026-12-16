import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ChevronsUpDown, CircleAlert, CircleCheck, CircleX, Pause, Square, X } from 'lucide-react';
import { type ReactNode, useEffect, useState } from 'react';
import { toast } from 'sonner';
import { cx, fmtTokens } from '../lib/format';
import { useTRPC } from '../lib/trpc';
import { Avatar, Button, Tag } from './ui';

/** Screen 21: pause (finish the step, resume later) or stop (end now, work stays in the folder). */
export function PauseStopDialog({
  open,
  onClose,
  appId,
  appName,
}: {
  open: boolean;
  onClose: () => void;
  appId?: string | null;
  appName?: string;
}) {
  const trpc = useTRPC();
  const qc = useQueryClient();
  const { data: live = [] } = useQuery({
    ...trpc.sessions.list.queryOptions({ states: ['queued', 'starting', 'running', 'pausing'] }),
    enabled: open,
  });
  const { data: roles = [] } = useQuery(trpc.routing.roles.queryOptions());
  const { data: apps = [] } = useQuery({ ...trpc.apps.list.queryOptions(), enabled: open });
  const scoped = appId === undefined ? live : live.filter((s) => s.appId === appId);
  const [choice, setChoice] = useState<'pause' | 'stop'>('pause');
  useEffect(() => {
    if (open) setChoice('pause');
  }, [open]);
  const inv = () => void qc.invalidateQueries({ queryKey: trpc.sessions.pathKey() });
  const pause = useMutation(
    trpc.sessions.pauseAll.mutationOptions({
      onSuccess: (n) => {
        inv();
        toast(`Pausing ${n} session${n === 1 ? '' : 's'} after their current step`);
        onClose();
      },
      onError: (e) => toast.error(e.message),
    }),
  );
  const stop = useMutation(
    trpc.sessions.stopAll.mutationOptions({
      onSuccess: (n) => {
        inv();
        toast(`Stopped ${n} session${n === 1 ? '' : 's'}`);
        onClose();
      },
      onError: (e) => toast.error(e.message),
    }),
  );
  const lost = scoped.reduce((s, x) => s + x.freshTokens, 0);
  const n = scoped.length;
  const scope = appName ? 'app' : 'all';
  const busy = pause.isPending || stop.isPending;

  return (
    <DialogFrame open={open} onClose={onClose} width={560}>
      <header className="flex items-center gap-3 border-b border-border px-5 py-[18px]">
        <Avatar team="rivet" size={40} />
        <div className="flex min-w-0 flex-1 flex-col gap-[3px]">
          <h2 className="m-0 text-[16px] font-semibold text-ink">Pause or stop {appName ?? 'all agents'}?</h2>
          <p className="m-0 text-sm text-ink-2">
            {n} agent{n === 1 ? ' is' : 's are'} working {appName ? 'on this app ' : ''}right now
          </p>
        </div>
        <button
          type="button"
          className="shrink-0 rounded p-0.5 text-ink-3 hover:bg-sunken hover:text-ink"
          onClick={onClose}
          aria-label="Close"
        >
          <X size={16} />
        </button>
      </header>

      <div className="flex flex-col gap-[14px] p-5">
        <div className="flex flex-col rounded-xl bg-bg py-1">
          {n === 0 ? (
            <div className="px-3 py-[7px] text-sm text-ink-3">No agents are running.</div>
          ) : (
            scoped.map((s) => {
              const r = roles.find((x) => x.role === s.role);
              const app = !appName && s.appId ? apps.find((a) => a.id === s.appId)?.name : undefined;
              return (
                <div key={s.id} className="flex min-w-0 items-center gap-2.5 px-3 py-[7px]">
                  <Avatar team={r?.team ?? 'rivet'} size={28} />
                  <span className="w-[150px] shrink-0 truncate text-sm font-semibold text-ink">
                    {r?.label ?? s.role}
                  </span>
                  <span className="min-w-0 truncate text-xs text-ink-2">
                    {[app, s.task].filter(Boolean).join(' · ')}
                  </span>
                </div>
              );
            })
          )}
        </div>

        <Option
          selected={choice === 'pause'}
          onSelect={() => setChoice('pause')}
          tone="ink"
          icon={<Pause size={14} className="text-ink" />}
          title={<span className="text-ink">{scope === 'app' ? 'Pause app' : 'Pause all'}</span>}
          badge={<Tag tone="qa">Recommended</Tag>}
          body="Each agent finishes its current step, saves its session and stops."
          points={[
            [
              <CircleCheck key="i" size={13} className="text-qa" />,
              'Resumes from the same step with claude --resume and codex exec resume',
            ],
            [<CircleCheck key="i" size={13} className="text-qa" />, 'Spend stops within about 30 seconds'],
            [<CircleCheck key="i" size={13} className="text-qa" />, 'Needs you requests stay open'],
          ]}
        />
        <Option
          selected={choice === 'stop'}
          onSelect={() => setChoice('stop')}
          tone="dev"
          icon={<Square size={14} className="text-dev" />}
          title={<span className="text-dev">{scope === 'app' ? 'Stop app' : 'Stop all'}</span>}
          body={`Ends all ${n} session${n === 1 ? '' : 's'} now. Use this if an agent is doing the wrong thing.`}
          points={[
            [
              <CircleAlert key="i" size={13} className="text-research" />,
              'Unsaved work stays in each folder, not merged',
            ],
            [
              <CircleAlert key="i" size={13} className="text-research" />,
              'Tasks are marked Stopped and restart from their last checkpoint',
            ],
            [
              <CircleX key="i" size={13} className="text-dev" />,
              `About ${fmtTokens(lost)} tokens of in-progress work are lost`,
            ],
          ]}
        />

        {choice === 'pause' && (
          <div className="flex items-center gap-3">
            <span className="shrink-0 text-sm font-medium text-ink">Pause until</span>
            <div className="relative flex h-[34px] flex-1 items-center rounded-lg border border-border-strong px-2.5">
              <select
                className="h-full w-full appearance-none bg-transparent pr-5 text-sm text-ink outline-none"
                defaultValue="manual"
                aria-label="Pause until"
              >
                <option value="manual">I resume it</option>
              </select>
              <ChevronsUpDown size={13} className="pointer-events-none absolute right-2.5 text-ink-3" />
            </div>
          </div>
        )}
      </div>

      <footer className="flex items-center gap-2.5 border-t border-border bg-bg px-5 py-[14px]">
        <span className="min-w-0 truncate text-xs text-ink-3">Pause one agent from the Agents board</span>
        <span className="flex-1" />
        <Button size="md" onClick={onClose}>
          Cancel
        </Button>
        {choice === 'pause' ? (
          <Button size="md" kind="primary" onClick={() => pause.mutate({ appId })} disabled={!n || busy}>
            <Pause size={14} /> {scope === 'app' ? 'Pause app' : 'Pause all'}
          </Button>
        ) : (
          <button
            type="button"
            onClick={() => stop.mutate({ appId })}
            disabled={!n || busy}
            className="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg border border-dev bg-dev px-[14px] py-[7px] text-md font-medium text-surface hover:bg-dev/90 disabled:cursor-not-allowed disabled:opacity-50"
          >
            <Square size={14} /> {scope === 'app' ? 'Stop app' : 'Stop all'}
          </button>
        )}
      </footer>
    </DialogFrame>
  );
}

function Option({
  selected,
  onSelect,
  tone,
  icon,
  title,
  badge,
  body,
  points,
}: {
  selected: boolean;
  onSelect: () => void;
  tone: 'ink' | 'dev';
  icon: ReactNode;
  title: ReactNode;
  badge?: ReactNode;
  body: string;
  points: [ReactNode, string][];
}) {
  const ring = selected
    ? tone === 'dev'
      ? 'shadow-[0_0_0_1.5px_var(--color-dev)]'
      : 'shadow-[0_0_0_1.5px_var(--color-ink)]'
    : tone === 'dev'
      ? 'border border-dev-line'
      : 'border border-border';
  return (
    <button
      type="button"
      aria-pressed={selected}
      onClick={onSelect}
      className={cx('flex w-full gap-3 rounded-xl bg-surface p-[14px] text-left', ring)}
    >
      <span
        className={cx(
          'mt-0.5 size-4 shrink-0 rounded-full',
          selected
            ? tone === 'dev'
              ? 'bg-dev'
              : 'bg-ink'
            : 'bg-surface shadow-[inset_0_0_0_1.5px_var(--color-border-strong)]',
        )}
      />
      <span className="flex min-w-0 flex-1 flex-col gap-1.5">
        <span className="flex flex-wrap items-center gap-2">
          {icon}
          <span className="text-base font-semibold">{title}</span>
          {badge}
        </span>
        <span className="text-sm leading-[17px] text-ink-2">{body}</span>
        {points.map(([ic, text]) => (
          <span key={text} className="flex items-start gap-[7px] text-sm text-ink">
            <span className="mt-px shrink-0">{ic}</span>
            {text}
          </span>
        ))}
      </span>
    </button>
  );
}

/** Dialog shell from the Pencil frames: dimmed page, white card, radius 12, header / body / grey footer. */
function DialogFrame({
  open,
  onClose,
  width,
  children,
}: {
  open: boolean;
  onClose: () => void;
  width: number;
  children: ReactNode;
}) {
  useEffect(() => {
    if (!open) return;
    const h = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', h);
    return () => window.removeEventListener('keydown', h);
  }, [open, onClose]);
  if (!open) return null;
  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: clicking the dimmed backdrop closes the dialog (Esc does too)
    <div
      className="fixed inset-0 z-50 flex items-start justify-center overflow-y-auto bg-scrim p-3 sm:items-center sm:p-6"
      onMouseDown={onClose}
    >
      <div
        className="w-full overflow-hidden rounded-[12px] border border-border bg-surface shadow-2xl"
        style={{ maxWidth: width }}
        role="dialog"
        aria-modal="true"
        onMouseDown={(e) => e.stopPropagation()}
      >
        {children}
      </div>
    </div>
  );
}
