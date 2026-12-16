import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { toast } from 'sonner';
import { Button, Field, inputCls, Panel, PanelHeader, Switch } from '../../components/ui';
import { cx } from '../../lib/format';
import { useTRPC } from '../../lib/trpc';

const MODES = [
  ['all', 'Everything', 'Every notification also pops up on the desktop'],
  ['important', 'Only what needs you', 'Gates, Needs you, failures, limits and budgets'],
  ['off', 'Off', 'In-app feed only'],
] as const;

/** Settings › Notifications: which notifications pop up on the desktop, quiet hours and sound. */
export function Notifications() {
  const trpc = useTRPC();
  const qc = useQueryClient();
  const { data } = useQuery(trpc.notifications.prefs.queryOptions());
  const [quietOn, setQuietOn] = useState(false);
  const [from, setFrom] = useState('22:00');
  const [to, setTo] = useState('08:00');
  useEffect(() => {
    if (!data) return;
    setQuietOn(!!data.quiet);
    if (data.quiet) {
      setFrom(data.quiet.from);
      setTo(data.quiet.to);
    }
  }, [data]);
  const save = useMutation(
    trpc.notifications.setPrefs.mutationOptions({
      onSuccess: () => {
        toast.success('Saved');
        void qc.invalidateQueries({ queryKey: trpc.notifications.prefs.queryKey() });
      },
      onError: (e) => toast.error(e.message),
    }),
  );
  const test = useMutation(trpc.notifications.test.mutationOptions());
  if (!data) return null;
  const put = (p: Partial<typeof data>) =>
    save.mutate({
      desktop: data.desktop,
      quiet: quietOn ? { from, to } : null,
      silent: data.silent,
      ...p,
    });
  return (
    <div className="flex flex-col gap-4" data-testid="settings-notifications">
      <div className="flex flex-col gap-1">
        <h1 className="m-0 text-xl font-semibold text-ink">Notifications</h1>
        <p className="m-0 max-w-[680px] text-sm text-ink-2">
          The bell in the top bar always shows everything. These settings decide what also pops up on your desktop.
        </p>
      </div>
      <Panel className="shrink-0">
        <PanelHeader divider title="Desktop alerts" />
        <div className="flex flex-col">
          {MODES.map(([id, label, body]) => (
            <button
              key={id}
              type="button"
              aria-pressed={data.desktop === id}
              onClick={() => put({ desktop: id })}
              className={cx(
                'flex flex-col gap-0.5 border-b border-border px-4 py-2.5 text-left last:border-b-0',
                data.desktop === id ? 'bg-sunken/60' : 'hover:bg-sunken/40',
              )}
            >
              <span className="text-sm font-medium text-ink">{label}</span>
              <span className="text-xs text-ink-2">{body}</span>
            </button>
          ))}
        </div>
      </Panel>
      <Panel className="shrink-0">
        <PanelHeader divider title="Quiet hours and sound" />
        <div className="flex flex-col gap-4 p-4">
          <div className="flex flex-wrap items-end gap-4">
            <Switch
              checked={quietOn}
              onChange={(v) => {
                setQuietOn(v);
                save.mutate({ desktop: data.desktop, quiet: v ? { from, to } : null, silent: data.silent });
              }}
              label="Quiet hours"
            />
            <Field label="From">
              <input
                type="time"
                className={cx(inputCls, 'w-[120px]')}
                value={from}
                disabled={!quietOn}
                onChange={(e) => setFrom(e.target.value)}
              />
            </Field>
            <Field label="To">
              <input
                type="time"
                className={cx(inputCls, 'w-[120px]')}
                value={to}
                disabled={!quietOn}
                onChange={(e) => setTo(e.target.value)}
              />
            </Field>
            <Button disabled={!quietOn || save.isPending} onClick={() => put({ quiet: { from, to } })}>
              Save hours
            </Button>
          </div>
          <div className="flex items-center justify-between gap-4 rounded-lg border border-border px-3 py-2.5">
            <span className="text-sm text-ink">Alerts without sound</span>
            <Switch checked={data.silent} onChange={(v) => put({ silent: v })} label="Alerts without sound" />
          </div>
          <div>
            <Button onClick={() => test.mutate()} disabled={test.isPending}>
              Send a test notification
            </Button>
          </div>
        </div>
      </Panel>
    </div>
  );
}
