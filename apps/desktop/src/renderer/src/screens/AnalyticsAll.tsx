import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { RefreshCw } from 'lucide-react';
import { useState } from 'react';
import { Button, Empty, Heading, Kpi, Panel, PanelHeader, Pill } from '../components/ui';
import { cx, fmtUsd } from '../lib/format';
import { appTone } from '../lib/theme';
import { useTRPC } from '../lib/trpc';
import { pct } from './app/Analytics';
import { fmtNum } from './app/backend/model';

/** Global Analytics ("Users and money"): every app side by side, from what each one has connected. */
export function AnalyticsAll() {
  const trpc = useTRPC();
  const qc = useQueryClient();
  const [busy, setBusy] = useState(false);
  const q = useQuery(trpc.analytics.overview.queryOptions({ fresh: false }));
  const apps = q.data?.apps ?? [];
  const sum = (f: (a: (typeof apps)[number]) => number | null | undefined) => apps.reduce((n, a) => n + (f(a) ?? 0), 0);
  const withUsers = apps.filter((a) => a.users).length;
  const withRevenue = apps.filter((a) => a.revenue).length;
  const refresh = async () => {
    setBusy(true);
    try {
      const fresh = await qc.fetchQuery(trpc.analytics.overview.queryOptions({ fresh: true }));
      qc.setQueryData(trpc.analytics.overview.queryKey({ fresh: false }), fresh);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="flex w-full flex-col gap-6" data-testid="analytics-all">
      <Heading
        sticky
        title="Analytics"
        sub="Users from each app's Supabase project, money from RevenueCat, behaviour from Microsoft Clarity. Only connected sources count; the rest say so."
        actions={
          <Button onClick={() => void refresh()} disabled={busy}>
            <RefreshCw size={14} className={cx(busy && 'animate-spin')} /> Refresh
          </Button>
        }
      />
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-5">
        <Kpi
          label="MRR"
          value={withRevenue ? fmtUsd(sum((a) => a.revenue?.mrr)) : '—'}
          sub={withRevenue ? `${withRevenue} app${withRevenue === 1 ? '' : 's'} on RevenueCat` : 'connect RevenueCat'}
        />
        <Kpi
          label="Paying users"
          value={withRevenue ? fmtNum(sum((a) => a.revenue?.activeSubscriptions)) : '—'}
          sub="active subscriptions"
        />
        <Kpi
          label="Monthly active users"
          value={withUsers ? fmtNum(sum((a) => a.users?.mau)) : '—'}
          sub={withUsers ? `in ${withUsers} app${withUsers === 1 ? '' : 's'} with Supabase` : 'connect Supabase'}
        />
        <Kpi
          label="Users"
          value={withUsers ? fmtNum(sum((a) => a.users?.total)) : '—'}
          sub={withUsers ? `+${fmtNum(sum((a) => a.users?.new30))} in 30 days` : undefined}
        />
        <Kpi label="Spent building them" value={fmtUsd(sum((a) => a.buildCostUsd))} sub="tokens, API-equivalent" />
      </div>
      <Panel>
        <PanelHeader title="Apps" sub="click an app for its analytics" divider />
        {q.isLoading ? (
          <div className="px-[18px] py-6 text-sm text-ink-3">Reading every app…</div>
        ) : !apps.length ? (
          <Empty title="No apps yet" body="Create an app; its analytics show here once it has users." />
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm" data-testid="analytics-apps">
              <thead>
                <tr className="border-b border-border bg-bg text-left text-xs text-ink-3">
                  {['App', 'Data', 'Users', 'MAU', 'New · 30d', 'Day-7 return', 'MRR', 'Build cost', 'Admin'].map(
                    (h) => (
                      <th key={h} className={cx('px-3 py-2 font-medium', h === 'App' && 'pl-[18px]')}>
                        {h}
                      </th>
                    ),
                  )}
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {apps.map((a) => {
                  const tone = appTone(a.color);
                  return (
                    <tr key={a.id} data-app={a.name} className="hover:bg-sunken/50">
                      <td className="py-2.5 pl-[18px] pr-3">
                        <Link
                          to="/apps/$appId/analytics"
                          params={{ appId: a.id }}
                          className="flex items-center gap-2.5 text-ink no-underline"
                        >
                          <span
                            className="flex size-7 shrink-0 items-center justify-center rounded-lg text-sm font-bold"
                            style={{ background: tone.soft, color: tone.fg }}
                          >
                            {a.name.slice(0, 1).toUpperCase()}
                          </span>
                          <span className="font-medium">{a.name}</span>
                        </Link>
                      </td>
                      <td className="px-3 py-2.5">
                        {a.supabase === 'connected' ? (
                          a.usersError ? (
                            <span title={a.usersError}>
                              <Pill tone="dev">Error</Pill>
                            </span>
                          ) : (
                            <Pill tone="qa" dot>
                              Supabase
                            </Pill>
                          )
                        ) : a.supabase === 'no-project' ? (
                          <Pill tone="research">No project</Pill>
                        ) : a.supabase === 'disconnected' ? (
                          <Pill tone="dev">Not connected</Pill>
                        ) : (
                          <span className="text-xs text-ink-3">{a.backend ?? 'no backend'}</span>
                        )}
                      </td>
                      <Num v={a.users?.total} />
                      <Num v={a.users?.mau} />
                      <Num v={a.users?.new30} />
                      <td className="px-3 py-2.5 tabular-nums text-ink-2">{a.users ? pct(a.users.d7) : '—'}</td>
                      <td className="px-3 py-2.5 tabular-nums text-ink-2">
                        {a.revenue?.mrr != null ? fmtUsd(a.revenue.mrr) : '—'}
                      </td>
                      <td className="px-3 py-2.5 tabular-nums text-ink-2">{fmtUsd(a.buildCostUsd)}</td>
                      <td className="px-3 py-2.5">
                        {a.admin ? (
                          <Link
                            to="/apps/$appId/analytics"
                            params={{ appId: a.id }}
                            search={{ view: 'config' }}
                            className="text-xs text-plan no-underline hover:underline"
                          >
                            Admin & config
                          </Link>
                        ) : (
                          <span className="text-xs text-ink-3">—</span>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </Panel>
      <p className="m-0 text-xs text-ink-3">
        Read-only keys live in the OS keychain (Settings › Connections). Agents see numbers, never the keys.
        {q.data && ` Read ${new Date(q.data.at).toLocaleTimeString()}.`}
      </p>
    </div>
  );
}

function Num({ v }: { v: number | null | undefined }) {
  return <td className="px-3 py-2.5 tabular-nums text-ink-2">{v == null ? '—' : fmtNum(v)}</td>;
}
