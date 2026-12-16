import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { CircleCheck, Eye, EyeOff, KeyRound, Lock, Play, Shield, X } from 'lucide-react';
import { type ReactNode, useEffect, useRef, useState } from 'react';
import { toast } from 'sonner';
import { cx } from '../lib/format';
import { useTRPC } from '../lib/trpc';
import { Button } from './ui';

type SecretNeed = {
  id: string;
  secretName: string | null;
  title: string;
  detail: string;
  appId?: string | null;
  blocksSession?: string | null;
};

/** Screen 14: a missing secret paused one task. Save it to the keychain and that task resumes. */
export function AddSecretDialog({ need, onClose }: { need: SecretNeed | null; onClose: () => void }) {
  const trpc = useTRPC();
  const qc = useQueryClient();
  const [value, setValue] = useState('');
  const [show, setShow] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (need) inputRef.current?.focus();
  }, [need]);
  const fmt = useQuery({ ...trpc.secrets.detect.queryOptions({ value }), enabled: value.length > 4 });
  const { data: apps = [] } = useQuery({ ...trpc.apps.list.queryOptions(), enabled: !!need });
  const { data: roles = [] } = useQuery({ ...trpc.routing.roles.queryOptions(), enabled: !!need });
  const blocked = useQuery({
    ...trpc.sessions.get.queryOptions({ id: need?.blocksSession ?? '' }),
    enabled: !!need?.blocksSession,
  });
  const save = useMutation(
    trpc.needs.saveSecret.mutationOptions({
      onSuccess: (r) => {
        toast.success(r.resumed ? 'Saved. The paused task resumed.' : 'Saved to the keychain.');
        for (const k of [trpc.needs.pathKey(), trpc.sessions.pathKey(), trpc.notifications.pathKey()])
          void qc.invalidateQueries({ queryKey: k });
        setValue('');
        setShow(false);
        onClose();
      },
      onError: (e) => toast.error(e.message),
    }),
  );
  const appName = need?.appId ? apps.find((a) => a.id === need.appId)?.name : undefined;
  const s = blocked.data?.session;
  const roleLabel = s ? (roles.find((r) => r.role === s.role)?.label ?? s.role) : null;
  const submit = () =>
    need?.secretName && value && !save.isPending && save.mutate({ id: need.id, name: need.secretName, value });

  return (
    <DialogFrame open={!!need} onClose={onClose} width={500}>
      <header className="flex items-start gap-3 border-b border-border px-5 py-[18px]">
        <span className="flex size-9 shrink-0 items-center justify-center rounded-xl bg-dev-soft text-dev">
          <KeyRound size={17} />
        </span>
        <div className="flex min-w-0 flex-1 flex-col gap-[3px]">
          <h2 className="m-0 text-[16px] font-semibold text-ink">{need?.title}</h2>
          <p className="m-0 text-sm text-ink-2">{[appName, need?.detail].filter(Boolean).join(' · ')}</p>
        </div>
        <CloseBtn onClose={onClose} />
      </header>

      <form
        className="flex flex-col gap-4 p-5"
        onSubmit={(e) => {
          e.preventDefault();
          submit();
        }}
      >
        <div className="flex flex-col gap-1.5">
          <span className="text-sm font-semibold text-ink">Variable name</span>
          <div className="flex h-[38px] items-center gap-2 rounded-lg border border-border-strong bg-bg px-3">
            <span className="min-w-0 flex-1 truncate font-mono text-md text-ink-2">{need?.secretName}</span>
            <Lock size={15} className="shrink-0 text-ink-3" />
          </div>
          <span className="text-xs text-ink-3">Agents and contracts only ever see this name.</span>
        </div>

        <label className="flex flex-col gap-1.5">
          <span className="text-sm font-semibold text-ink">Value</span>
          <div className="flex h-[38px] items-center gap-2 rounded-lg border border-border-strong bg-surface px-3 focus-within:border-plan focus-within:ring-1 focus-within:ring-plan">
            <input
              className="min-w-0 flex-1 bg-transparent font-mono text-md text-ink outline-none placeholder:text-ink-3"
              type={show ? 'text' : 'password'}
              ref={inputRef}
              placeholder="Paste the key here"
              value={value}
              onChange={(e) => setValue(e.target.value)}
            />
            <button
              type="button"
              className="shrink-0 text-ink-3 hover:text-ink"
              onClick={() => setShow((v) => !v)}
              aria-label={show ? 'Hide value' : 'Show value'}
            >
              {show ? <EyeOff size={15} /> : <Eye size={15} />}
            </button>
          </div>
          {fmt.data ? (
            <span className="flex items-center gap-1.5 text-xs text-qa">
              <CircleCheck size={13} className="shrink-0" /> Looks like {/^[aeiou]/i.test(fmt.data) ? 'an' : 'a'}{' '}
              {fmt.data}.
            </span>
          ) : (
            <span className="text-xs text-ink-3">Masked. Paste the key here.</span>
          )}
        </label>

        <div className="flex flex-col gap-2">
          <span className="text-sm font-semibold text-ink">Use for</span>
          <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
            <ScopeOption
              selected={false}
              disabled
              title={`${appName ?? 'This app'} only`}
              sub="Per-app entries are not available yet"
            />
            <ScopeOption selected title="All apps" sub="Shared keychain entry" />
          </div>
        </div>

        <div className="flex gap-2.5 rounded-xl bg-bg p-3">
          <Shield size={15} className="mt-px shrink-0 text-ink-2" />
          <span className="text-sm leading-[18px] text-ink-2">
            Saved to the OS keychain, never to a file or a prompt. Scripts inject the value at build time.
          </span>
        </div>

        {s && (
          <div className="flex items-center gap-2">
            <Play size={13} className="shrink-0 text-qa" />
            <span className="text-sm text-ink">
              After saving, the paused {roleLabel} session resumes {s.task}.
            </span>
          </div>
        )}
        <button type="submit" hidden />
      </form>

      <footer className="flex items-center gap-2.5 border-t border-border bg-bg px-5 py-[14px]">
        <span className="text-xs text-ink-3">Esc to close</span>
        <span className="flex-1" />
        <Button size="md" onClick={onClose}>
          Cancel
        </Button>
        <Button size="md" kind="primary" disabled={!value || !need?.secretName || save.isPending} onClick={submit}>
          {need?.blocksSession ? 'Save and resume' : 'Save to keychain'}
        </Button>
      </footer>
    </DialogFrame>
  );
}

function ScopeOption({
  selected,
  disabled,
  title,
  sub,
}: {
  selected: boolean;
  disabled?: boolean;
  title: string;
  sub: string;
}) {
  return (
    <div
      aria-disabled={disabled}
      className={cx(
        'flex min-w-0 items-center gap-2.5 rounded-lg px-3 py-2.5',
        selected ? 'shadow-[0_0_0_1.5px_var(--color-ink)]' : 'border border-border',
        disabled && 'opacity-60',
      )}
    >
      <span
        className={cx(
          'size-3.5 shrink-0 rounded-full',
          selected ? 'bg-ink' : 'bg-surface shadow-[inset_0_0_0_1.5px_var(--color-border-strong)]',
        )}
      />
      <span className="flex min-w-0 flex-col gap-px">
        <span className="truncate text-sm font-medium text-ink">{title}</span>
        <span className="truncate text-xs text-ink-3">{sub}</span>
      </span>
    </div>
  );
}

function CloseBtn({ onClose }: { onClose: () => void }) {
  return (
    <button
      type="button"
      className="shrink-0 rounded p-0.5 text-ink-3 hover:bg-sunken hover:text-ink"
      onClick={onClose}
      aria-label="Close"
    >
      <X size={16} />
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
