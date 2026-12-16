import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { useEffect, useState } from 'react';
import { toast } from 'sonner';
import { Button, Field, inputCls, Panel, PanelHeader, Switch } from '../../components/ui';
import { cx, fmtUsd } from '../../lib/format';
import { useTRPC } from '../../lib/trpc';

const LEVEL: Record<string, string> = { ok: 'bg-qa', alert: 'bg-research', over: 'bg-dev' };

const TEXT: Record<string, string> = { ok: 'text-qa', alert: 'text-research', over: 'text-dev' };

/** A bar with its numbers: spent of cap on the left, % used and what is left on the right. */
function Meter({ spent, cap, level, alertPct }: { spent: number; cap: number; level: string; alertPct?: number }) {
  const used = cap > 0 ? (spent / cap) * 100 : 0;
  const left = cap - spent;
  return (
    <div className="flex flex-col gap-1.5" data-testid="budget-meter">
      <div className="flex items-baseline justify-between gap-3 text-xs tabular-nums">
        <span className="text-ink">
          <span className="text-sm font-semibold">{fmtUsd(spent)}</span>
          <span className="text-ink-3">{cap > 0 ? ` of ${fmtUsd(cap)}` : ' this month · no app budget'}</span>
        </span>
        {cap > 0 && (
          <span className="text-ink-3">
            <span className={cx('font-medium', TEXT[level] ?? 'text-qa')}>{Math.round(used)}% used</span>
            {' · '}
            {left >= 0 ? `${fmtUsd(left)} left` : `${fmtUsd(-left)} over`}
          </span>
        )}
      </div>
      <div className="relative h-1.5 w-full rounded-full bg-sunken">
        <div
          className={cx('h-1.5 rounded-full', LEVEL[level] ?? 'bg-qa')}
          style={{ width: `${Math.min(100, used)}%` }}
        />
        {alertPct != null && cap > 0 && (
          <div
            className="absolute -top-0.5 h-2.5 w-px bg-ink-3"
            style={{ left: `${alertPct}%` }}
            title={`Alert at ${alertPct}%`}
          />
        )}
      </div>
    </div>
  );
}

/** Settings › Budgets: the monthly cap, each app's budget, the alert line and the stop at 100%. */
export function Budgets() {
  const trpc = useTRPC();
  const qc = useQueryClient();
  const { data } = useQuery({ ...trpc.budgets.state.queryOptions(), refetchInterval: 30_000 });
  const [cap, setCap] = useState('');
  const [alertPct, setAlertPct] = useState('');
  const [apps, setApps] = useState<Record<string, string>>({});
  useEffect(() => {
    if (!data) return;
    setCap(String(data.rules.monthUsd));
    setAlertPct(String(data.rules.alertPct));
    setApps(Object.fromEntries(data.apps.map((a) => [a.id, String(a.budget)])));
  }, [data]);
  const done = () => {
    void qc.invalidateQueries({ queryKey: trpc.budgets.pathKey() });
    void qc.invalidateQueries({ queryKey: trpc.spend.pathKey() });
  };
  const rules = useMutation(
    trpc.budgets.setRules.mutationOptions({
      onSuccess: () => {
        toast.success('Budget saved');
        done();
      },
      onError: (e) => toast.error(e.message),
    }),
  );
  const appBudget = useMutation(
    trpc.budgets.setAppBudget.mutationOptions({
      onSuccess: () => {
        toast.success('App budget saved');
        done();
      },
      onError: (e) => toast.error(e.message),
    }),
  );
  if (!data) return null;
  const t = data.total;
  return (
    <div className="flex flex-col gap-4" data-testid="settings-budgets">
      <div className="flex flex-col gap-1">
        <h1 className="m-0 text-xl font-semibold text-ink">Budgets</h1>
        <p className="m-0 max-w-[680px] text-sm text-ink-2">
          What Shipwright may spend each calendar month. Plan logins (Claude, ChatGPT) count at their API price so you
          can compare; API keys are what you actually pay. Per-task caps (turns, tokens, minutes) are on{' '}
          <Link to="/settings/models" className="text-ink underline">
            Models and routing
          </Link>
          .
        </p>
      </div>

      <Panel className="shrink-0">
        <PanelHeader divider title="All apps" sub={data.month} />
        <div className="flex flex-col gap-4 p-4">
          <Meter spent={t.spent} cap={t.cap} level={t.level} alertPct={data.rules.alertPct} />
          <div className="flex flex-col gap-1.5">
            <div className="flex flex-wrap items-end gap-3">
              <Field label="Monthly cap">
                <span className="relative">
                  <span className="pointer-events-none absolute top-1/2 left-2.5 -translate-y-1/2 text-sm text-ink-3">
                    $
                  </span>
                  <input
                    className={cx(inputCls, 'w-[140px] pl-6 tabular-nums')}
                    inputMode="decimal"
                    value={cap}
                    onChange={(e) => setCap(e.target.value.replace(/[^\d.]/g, ''))}
                  />
                </span>
              </Field>
              <Field label="Alert at">
                <span className="relative">
                  <input
                    className={cx(inputCls, 'w-[90px] pr-7 tabular-nums')}
                    inputMode="numeric"
                    value={alertPct}
                    onChange={(e) => setAlertPct(e.target.value.replace(/\D/g, '').slice(0, 2))}
                  />
                  <span className="pointer-events-none absolute top-1/2 right-2.5 -translate-y-1/2 text-sm text-ink-3">
                    %
                  </span>
                </span>
              </Field>
              <Button
                kind="primary"
                disabled={
                  rules.isPending ||
                  !Number(cap) ||
                  !Number(alertPct) ||
                  (Number(cap) === data.rules.monthUsd && Number(alertPct) === data.rules.alertPct)
                }
                onClick={() => rules.mutate({ monthUsd: Number(cap), alertPct: Number(alertPct) })}
              >
                Save
              </Button>
            </div>
            <span className="text-2xs text-ink-3">
              One notification a month when spend crosses the alert line, and one at the cap.
            </span>
          </div>
          <div className="flex items-center justify-between gap-4 rounded-lg border border-border px-3 py-2.5">
            <span className="flex flex-col gap-0.5">
              <span className="text-sm font-medium text-ink">Stop at 100%</span>
              <span className="text-xs text-ink-2">
                {data.rules.stopAtCap
                  ? 'At a reached cap no new pipeline step starts; running ones finish. Raise the budget and they start at once.'
                  : 'Over the cap you are only notified; the pipeline keeps going.'}
              </span>
            </span>
            <Switch
              checked={data.rules.stopAtCap}
              onChange={(v) => rules.mutate({ stopAtCap: v })}
              label="Stop at 100%"
            />
          </div>
        </div>
      </Panel>

      <Panel className="shrink-0">
        <PanelHeader divider title="Per app" sub="0 means no app budget: only the monthly cap applies" />
        <div className="flex flex-col">
          {data.apps.length === 0 && <span className="px-4 py-3 text-sm text-ink-3">No apps yet</span>}
          {data.apps.map((a) => (
            <div
              key={a.id}
              className="grid grid-cols-[minmax(160px,1fr)_minmax(220px,2fr)_auto] items-center gap-6 border-b border-border px-4 py-3 last:border-b-0"
            >
              <span className="flex min-w-0 items-center gap-2 text-sm text-ink">
                <span className="size-2 shrink-0 rounded-full" style={{ background: a.color }} />
                <span className="truncate">{a.name}</span>
              </span>
              <Meter spent={a.spent} cap={a.budget} level={a.level} />
              <span className="flex items-center gap-2">
                <span className="relative">
                  <span className="pointer-events-none absolute top-1/2 left-2.5 -translate-y-1/2 text-sm text-ink-3">
                    $
                  </span>
                  <input
                    aria-label={`${a.name} monthly budget`}
                    className={cx(inputCls, 'w-[100px] pl-6 tabular-nums')}
                    inputMode="decimal"
                    value={apps[a.id] ?? ''}
                    onChange={(e) => setApps((v) => ({ ...v, [a.id]: e.target.value.replace(/[^\d.]/g, '') }))}
                  />
                </span>
                <Button
                  disabled={appBudget.isPending || String(a.budget) === (apps[a.id] ?? '')}
                  onClick={() => appBudget.mutate({ appId: a.id, usd: Number(apps[a.id] || 0) })}
                >
                  Save
                </Button>
              </span>
            </div>
          ))}
        </div>
      </Panel>
    </div>
  );
}
