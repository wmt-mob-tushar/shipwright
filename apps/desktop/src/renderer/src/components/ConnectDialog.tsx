/**
 * The one connect dialog (Analytics › Data sources, Marketplace › Connectors, …). The server describes the service
 * (main/connectform.ts); this draws it: "Sign in with browser" (or "Change account" once signed in) when the
 * service has a CLI sign-in, an input for each value, and a drop zone for each file (.p8 key, service-account .json).
 * Values go to the OS keychain and never come back: a stored one shows as "stored", and typing replaces it.
 */
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Check, ExternalLink, FileUp, Globe, KeyRound, Loader2 } from 'lucide-react';
import { type DragEvent, useRef, useState } from 'react';
import { toast } from 'sonner';
import { cx } from '../lib/format';
import { useTRPC } from '../lib/trpc';
import { BrowserLoginDialog } from '../screens/app/backend/Connect';
import { Button, Field, inputCls, Modal, Tag } from './ui';

type FormField = {
  name: string;
  label: string;
  kind: 'secret' | 'text' | 'file';
  accept?: string;
  where?: string;
  optional?: boolean;
  stored: boolean;
};

const MAX_FILE = 60_000;

/** A drop zone for a key file: drop it or click to choose; the text is read here and sent on Save. */
export function FileDrop({
  field,
  value,
  onValue,
}: {
  field: Pick<FormField, 'name' | 'label' | 'accept' | 'stored'>;
  value: string;
  onValue: (text: string, fileName: string | null) => void;
}) {
  const input = useRef<HTMLInputElement>(null);
  const [over, setOver] = useState(false);
  const [file, setFile] = useState<string | null>(null);
  const read = (f: File | undefined) => {
    if (!f) return;
    if (f.size > MAX_FILE) {
      toast.error(`${f.name} is too large for a key file`);
      return;
    }
    void f.text().then((t) => {
      setFile(f.name);
      onValue(t, f.name);
    });
  };
  const drop = (e: DragEvent) => {
    e.preventDefault();
    setOver(false);
    read(e.dataTransfer.files[0]);
  };
  return (
    <button
      type="button"
      data-testid={`drop-${field.name}`}
      onClick={() => input.current?.click()}
      onDragOver={(e) => {
        e.preventDefault();
        setOver(true);
      }}
      onDragLeave={() => setOver(false)}
      onDrop={drop}
      className={cx(
        'flex w-full flex-col items-center gap-1 rounded-lg border border-dashed px-4 py-4 text-center',
        over ? 'border-plan bg-plan-soft' : 'border-border-strong hover:border-plan',
      )}
    >
      <FileUp size={18} className="text-ink-3" />
      {value && file ? (
        <span className="text-ink text-sm">
          <Check size={12} className="inline text-qa" /> {file} ready
        </span>
      ) : (
        <span className="text-ink-2 text-sm">
          Drop the file here or <span className="text-plan">choose it</span>
          {field.stored ? ' to replace the stored one' : ''}
        </span>
      )}
      {field.accept && <span className="text-2xs text-ink-3">{field.accept.split(',')[0]}</span>}
      <input ref={input} type="file" hidden accept={field.accept} onChange={(e) => read(e.target.files?.[0])} />
    </button>
  );
}

export function ConnectDialog({ id, open, onClose }: { id: string; open: boolean; onClose: () => void }) {
  const trpc = useTRPC();
  const qc = useQueryClient();
  const form = useQuery({ ...trpc.connect.form.queryOptions({ id }), enabled: open });
  const [vals, setVals] = useState<Record<string, string>>({});
  const [browser, setBrowser] = useState<string | null>(null);
  const refresh = () => {
    for (const k of [
      trpc.connect.pathKey(),
      trpc.connections.pathKey(),
      trpc.connectors.pathKey(),
      trpc.analytics.pathKey(),
    ])
      void qc.invalidateQueries({ queryKey: k });
  };
  const save = useMutation(
    trpc.connect.save.mutationOptions({
      onSuccess: (r) => {
        toast.success(r.missing.length ? `Saved; still needed: ${r.missing.join(', ')}` : 'Connected');
        setVals({});
        refresh();
        if (!r.missing.length) onClose();
      },
      onError: (e) => toast.error(e.message),
    }),
  );
  const f = form.data;
  const connected = f?.status?.state === 'connected';
  const filled = Object.values(vals).some((v) => v.trim());

  return (
    <>
      <Modal
        open={open && !browser}
        onClose={onClose}
        width={560}
        title={f ? (connected ? f.title : `Connect ${f.title}`) : 'Connect'}
        sub={f?.description}
        footer={
          <div className="flex w-full items-center gap-2">
            {f?.docs && (
              <a
                href={f.docs}
                target="_blank"
                rel="noreferrer"
                className="inline-flex items-center gap-1 text-plan text-sm"
              >
                Docs <ExternalLink size={11} />
              </a>
            )}
            <Button kind="ghost" className="ml-auto" onClick={onClose}>
              {filled ? 'Cancel' : 'Close'}
            </Button>
            {(f?.fields.length ?? 0) > 0 && (
              <Button
                kind="primary"
                disabled={!filled || save.isPending}
                onClick={() => save.mutate({ id, values: vals })}
              >
                Save
              </Button>
            )}
          </div>
        }
      >
        <div className="flex flex-col gap-4" data-testid="connect-dialog">
          {!f ? (
            <div className="flex items-center gap-2 text-ink-3 text-sm">
              <Loader2 size={14} className="animate-spin" /> Checking…
            </div>
          ) : (
            <>
              {f.status && (
                <div className="flex items-center gap-2 text-sm">
                  <Tag tone={connected ? 'qa' : 'outline'}>{connected ? 'Connected' : 'Not connected'}</Tag>
                  <span className="min-w-0 truncate text-ink-2">{f.status.who ?? f.status.detail ?? ''}</span>
                </div>
              )}
              {f.browser && (
                <div className="flex flex-col gap-2 rounded-lg border border-border p-3" data-testid="connect-browser">
                  <div className="flex flex-wrap items-center gap-2">
                    <Button
                      kind={connected ? 'secondary' : 'primary'}
                      onClick={() => setBrowser(connected ? (f.browser?.reauth ?? null) : (f.browser?.login ?? null))}
                    >
                      <Globe size={13} /> {connected ? 'Change account' : 'Sign in with browser'}
                    </Button>
                    <span className="text-ink-3 text-xs">{f.browser.note}</span>
                  </div>
                  {f.fields.length > 0 && (
                    <div className="text-2xs text-ink-3 uppercase tracking-[0.6px]">or paste a key</div>
                  )}
                </div>
              )}
              {f.fields.map((x) => (
                <Field
                  key={x.name}
                  label={`${x.label}${x.optional ? ' (optional)' : ''}`}
                  hint={
                    <span>
                      {x.stored ? (
                        <span className="text-qa">
                          <KeyRound size={11} className="inline" /> Stored in the keychain.{' '}
                        </span>
                      ) : null}
                      {x.where ? `Where: ${x.where}` : ''}
                    </span>
                  }
                >
                  {x.kind === 'file' ? (
                    <FileDrop
                      field={x}
                      value={vals[x.name] ?? ''}
                      onValue={(t) => setVals((v) => ({ ...v, [x.name]: t }))}
                    />
                  ) : (
                    <input
                      type={x.kind === 'secret' ? 'password' : 'text'}
                      autoComplete="off"
                      aria-label={x.label}
                      className={cx(inputCls, 'w-full font-mono')}
                      placeholder={x.stored ? '•••• stored: type to replace' : x.name}
                      value={vals[x.name] ?? ''}
                      onChange={(e) => setVals((v) => ({ ...v, [x.name]: e.target.value }))}
                    />
                  )}
                </Field>
              ))}
              {f.fields.length === 0 && !f.browser && <div className="text-ink-3 text-sm">Nothing to set up.</div>}
            </>
          )}
        </div>
      </Modal>
      {browser && (
        <BrowserLoginDialog
          id={browser}
          open
          onClose={() => {
            setBrowser(null);
            refresh();
            void form.refetch();
          }}
        />
      )}
    </>
  );
}
