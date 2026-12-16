import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useNavigate } from '@tanstack/react-router';
import { MoreHorizontal, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { toast } from 'sonner';
import { useTRPC } from '../lib/trpc';
import { AppRunControls } from './AppRunControls';
import { Button } from './ui';

/**
 * The app's "⋯" menu: Remove from Shipwright. It stops the app's sessions and forgets it here; the folder on disk and
 * the spend history stay. Confirmed inline (no browser dialog).
 */
export function AppMenu({ appId, name }: { appId: string; name: string }) {
  const trpc = useTRPC();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const remove = useMutation(
    trpc.apps.remove.mutationOptions({
      onSuccess: (r) => {
        toast.success(`${name} removed from Shipwright`, { description: `Its folder stays at ${r.path}` });
        void qc.invalidateQueries();
        void navigate({ to: '/' });
      },
      onError: (e) => toast.error(e.message),
    }),
  );
  return (
    <span className="relative inline-flex">
      <button
        type="button"
        aria-label={`More actions for ${name}`}
        aria-expanded={open}
        onClick={() => {
          setOpen((o) => !o);
          setConfirm(false);
        }}
        className="inline-flex size-[30px] items-center justify-center rounded-lg border border-border-strong bg-surface text-ink-2 hover:bg-sunken hover:text-ink"
      >
        <MoreHorizontal size={15} />
      </button>
      {open && (
        <div className="absolute top-full right-0 z-40 mt-1 flex w-[280px] flex-col gap-2 rounded-lg border border-border bg-surface p-2 shadow-lg">
          {!confirm && <AppRunControls appId={appId} menu onDone={() => setOpen(false)} />}
          {!confirm && <div className="h-px bg-border" />}
          {!confirm ? (
            <button
              type="button"
              onClick={() => setConfirm(true)}
              className="flex items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm text-dev hover:bg-dev-soft"
            >
              <Trash2 size={14} /> Remove from Shipwright
            </button>
          ) : (
            <div className="flex flex-col gap-2 p-1">
              <span className="text-sm text-ink">Remove {name}?</span>
              <span className="text-xs text-ink-2">
                Its running agents stop and it leaves every list here. The folder on disk and the spend history stay.
              </span>
              <div className="flex justify-end gap-2">
                <Button size="sm" onClick={() => setOpen(false)}>
                  Cancel
                </Button>
                <Button
                  size="sm"
                  kind="danger"
                  disabled={remove.isPending}
                  onClick={() => remove.mutate({ id: appId })}
                >
                  {remove.isPending ? 'Removing…' : 'Remove'}
                </Button>
              </div>
            </div>
          )}
        </div>
      )}
    </span>
  );
}
