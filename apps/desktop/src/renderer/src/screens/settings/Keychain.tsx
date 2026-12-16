import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { CheckCircle2, ChevronDown, ExternalLink, KeyRound, Trash2, XCircle } from 'lucide-react';
import { useState } from 'react';
import { toast } from 'sonner';
import { Button, Field, inputCls, Panel, PanelHeader, Tag } from '../../components/ui';
import { cx } from '../../lib/format';
import { useTRPC } from '../../lib/trpc';

const ago = (iso: string) => {
  const m = Math.round((Date.now() - new Date(iso).getTime()) / 60_000);
  return m < 1
    ? 'just now'
    : m < 60
      ? `${m} min ago`
      : m < 1440
        ? `${Math.round(m / 60)} h ago`
        : `${Math.round(m / 1440)} d ago`;
};

/**
 * Settings › Keychain: every secret name Shipwright knows, whether it is stored in the OS keychain, what uses it, how
 * to get it, and a Test that makes one read-only call to its service. Values are never shown or sent back; agents
 * only ever see the names.
 */
export function Keychain() {
  const trpc = useTRPC();
  const qc = useQueryClient();
  const { data: items = [] } = useQuery(trpc.keychain.list.queryOptions());
  const [editing, setEditing] = useState<string | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const [name, setName] = useState('');
  const [value, setValue] = useState('');
  const refresh = () => void qc.invalidateQueries({ queryKey: trpc.keychain.pathKey() });
  const test = useMutation(
    trpc.keychain.test.mutationOptions({
      onSuccess: (r, v) => {
        (r.ok ? toast.success : toast.error)(`${v.name}: ${r.detail}`);
        refresh();
      },
      onError: (e) => toast.error(e.message),
    }),
  );
  const save = useMutation(
    trpc.keychain.save.mutationOptions({
      onSuccess: (r, v) => {
        toast.success(`${v.name} saved to the keychain`, r.format ? { description: r.format } : undefined);
        setEditing(null);
        setName('');
        setValue('');
        refresh();
        // Test it at once when Shipwright knows how.
        if (items.find((i) => i.name === v.name)?.guide?.canTest) test.mutate({ name: v.name });
      },
      onError: (e) => toast.error(e.message),
    }),
  );
  const remove = useMutation(
    trpc.keychain.remove.mutationOptions({
      onSuccess: (_, v) => {
        toast(`${v.name} removed`);
        refresh();
      },
      onError: (e) => toast.error(e.message),
    }),
  );
  const target = editing ?? name.trim().toUpperCase();
  const valid = /^[A-Z][A-Z0-9_]{1,63}$/.test(target);
  const guideOfEditing = editing ? items.find((i) => i.name === editing)?.guide : null;
  return (
    <div className="flex flex-col gap-4" data-testid="settings-keychain">
      <div className="flex flex-col gap-1">
        <h1 className="m-0 text-xl font-semibold text-ink">Keychain</h1>
        <p className="m-0 max-w-[720px] text-sm text-ink-2">
          API keys and tokens live in your OS keychain, not in Shipwright's database. Agents get a value only as an
          environment variable for the one process that needs it, and only ever see the name. Open a key for how to get
          it; Test makes one read-only call to its service and never shows the value.
        </p>
      </div>
      <Panel className="shrink-0">
        <PanelHeader divider title="Secrets" count={items.filter((i) => i.stored).length} sub="Stored · known names" />
        <div className="flex flex-col">
          {items.length === 0 && <span className="px-4 py-3 text-sm text-ink-3">No secrets yet</span>}
          {items.map((i) => {
            const t = i.lastTest;
            const expanded = open === i.name;
            const testing = test.isPending && test.variables?.name === i.name;
            return (
              <div key={i.name} className="border-b border-border last:border-b-0" data-testid="keychain-row">
                <div className="flex flex-wrap items-center gap-3 px-4 py-2.5">
                  <KeyRound size={14} className={i.stored ? 'text-qa' : 'text-ink-3'} />
                  <button
                    type="button"
                    aria-expanded={expanded}
                    onClick={() => setOpen(expanded ? null : i.name)}
                    className="flex min-w-0 items-center gap-1.5 text-left"
                  >
                    <span className="font-mono text-sm text-ink">{i.name}</span>
                    <ChevronDown
                      size={13}
                      className={cx('text-ink-3 transition-transform', expanded && 'rotate-180')}
                    />
                  </button>
                  <Tag>{i.stored ? 'stored' : 'not set'}</Tag>
                  {i.stored && t && (
                    <span
                      className={cx('flex items-center gap-1 text-xs', t.ok ? 'text-qa' : 'text-dev')}
                      title={t.detail}
                      data-testid="keychain-test-result"
                    >
                      {t.ok ? <CheckCircle2 size={13} /> : <XCircle size={13} />}
                      {t.ok ? 'Works' : 'Failed'} · {ago(t.at)}
                    </span>
                  )}
                  <span className="min-w-0 flex-1 truncate text-xs text-ink-3">
                    {i.guide?.label ? `${i.guide.label} · ` : ''}
                    {i.usedBy.join(' · ')}
                  </span>
                  {i.stored && i.guide?.canTest && (
                    <Button
                      disabled={testing}
                      onClick={() => test.mutate({ name: i.name })}
                      title={i.guide.testNote ?? undefined}
                    >
                      {testing ? 'Testing…' : 'Test'}
                    </Button>
                  )}
                  <Button
                    onClick={() => {
                      setEditing(i.name);
                      setValue('');
                      setOpen(i.name);
                    }}
                  >
                    {i.stored ? 'Replace' : 'Set'}
                  </Button>
                  {i.stored && (
                    <Button
                      aria-label={`Remove ${i.name}`}
                      disabled={remove.isPending}
                      onClick={() => remove.mutate({ name: i.name })}
                    >
                      <Trash2 size={13} />
                    </Button>
                  )}
                </div>
                {expanded && (
                  <div
                    className="flex flex-col gap-2 border-t border-border bg-bg px-4 py-3 pl-[42px]"
                    data-testid="keychain-guide"
                  >
                    {i.guide ? (
                      <>
                        <span className="text-sm text-ink-2">{i.guide.usedFor}</span>
                        <ol className="m-0 flex list-decimal flex-col gap-1 pl-5 text-sm text-ink">
                          {i.guide.steps.map((s) => (
                            <li key={s}>{s}</li>
                          ))}
                        </ol>
                        <div className="flex flex-wrap items-center gap-3 text-xs text-ink-3">
                          {i.guide.url && (
                            <a
                              href={i.guide.url}
                              target="_blank"
                              rel="noreferrer"
                              className="inline-flex items-center gap-1 font-medium text-plan no-underline hover:underline"
                            >
                              <ExternalLink size={12} /> Get the key
                            </a>
                          )}
                          {i.guide.testNote && <span>Test: {i.guide.testNote}</span>}
                        </div>
                      </>
                    ) : (
                      <span className="text-sm text-ink-2">
                        A custom name: Shipwright stores it and passes it to whatever asks for {i.name}. It has no test
                        for it.
                      </span>
                    )}
                    {t && <span className={cx('text-xs', t.ok ? 'text-qa' : 'text-dev')}>Last test: {t.detail}</span>}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </Panel>
      <Panel className="shrink-0">
        <PanelHeader divider title={editing ? `Set ${editing}` : 'Add a secret'} />
        <form
          className="flex flex-col gap-3 p-4"
          onSubmit={(e) => {
            e.preventDefault();
            if (valid && value) save.mutate({ name: target, value });
          }}
        >
          <div className="flex flex-wrap items-end gap-3">
            {!editing && (
              <Field label="Name">
                <input
                  className={cx(inputCls, 'w-[240px] font-mono')}
                  placeholder="YOUTUBE_API_KEY"
                  value={name}
                  onChange={(e) => setName(e.target.value.toUpperCase().replace(/[^A-Z0-9_]/g, ''))}
                />
              </Field>
            )}
            <Field label="Value">
              <input
                type="password"
                autoComplete="off"
                className={cx(inputCls, 'w-[320px] font-mono')}
                value={value}
                onChange={(e) => setValue(e.target.value)}
              />
            </Field>
            <Button kind="primary" type="submit" disabled={!valid || !value || save.isPending}>
              {guideOfEditing?.canTest ? 'Save and test' : 'Save'}
            </Button>
            {editing && (
              <Button type="button" onClick={() => setEditing(null)}>
                Cancel
              </Button>
            )}
          </div>
          <span className="text-xs text-ink-3">
            Names are UPPER_SNAKE_CASE. The value goes straight to the OS keychain and is never shown again.
          </span>
        </form>
      </Panel>
    </div>
  );
}
