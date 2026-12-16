import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate, useParams, useSearch } from '@tanstack/react-router';
import type { inferRouterOutputs } from '@trpc/server';
import { ExternalLink, Lock, Pencil, RefreshCw, ShieldCheck } from 'lucide-react';
import { type ReactNode, useState } from 'react';
import { CartesianGrid, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { toast } from 'sonner';
import { AppHeader } from '../../components/AppHeader';
import { ConnectDialog } from '../../components/ConnectDialog';
import { Button, Empty, inputCls, Kpi, Panel, PanelHeader, Pill, Switch } from '../../components/ui';
import { cx, fmtUsd } from '../../lib/format';
import { tokenVar } from '../../lib/theme';
import { type AppRouter, useTRPC } from '../../lib/trpc';
import { fmtNum } from './backend/model';

type Out = inferRouterOutputs<AppRouter>;
type Data = Out['analytics']['app'];
type Source = Data['sources'][number];
type Config = Out['adminConfig']['view'];

export const pct = (v: number | null | undefined) => (v == null ? '—' : `${Math.round(v * 100)}%`);
const axis = { fontSize: 11, fill: tokenVar('ink-3') };
const tip = {
  contentStyle: {
    background: tokenVar('surface'),
    border: `1px solid ${tokenVar('border')}`,
    borderRadius: 8,
    fontSize: 12,
    color: tokenVar('ink'),
  },
  labelStyle: { color: tokenVar('ink-2') },
};
const LINE_TOKENS = ['plan', 'qa', 'research', 'backend'] as const;

const STATE: Record<string, { tone: 'qa' | 'research' | 'neutral' | 'dev' | 'plan'; label: string }> = {
  connected: { tone: 'qa', label: 'Connected' },
  'no-project': { tone: 'research', label: 'Needs a project' },
  disconnected: { tone: 'dev', label: 'Not connected' },
  missing: { tone: 'dev', label: 'Not installed' },
  error: { tone: 'dev', label: 'Error' },
  skipped: { tone: 'neutral', label: 'Optional · skipped' },
  off: { tone: 'neutral', label: 'Off' },
};

/** Per-app Analytics (and Admin & config): dynamic by what the app has connected. */
export function Analytics() {
  const { appId } = useParams({ strict: false }) as { appId: string };
  const search = useSearch({ strict: false }) as { view?: 'config' };
  const navigate = useNavigate();
  const trpc = useTRPC();
  const qc = useQueryClient();
  const view = search.view === 'config' ? 'config' : 'overview';
  const q = useQuery({ ...trpc.analytics.app.queryOptions({ appId, fresh: false }), enabled: view === 'overview' });
  const refresh = useMutation({
    mutationFn: async () => {
      const fresh = await qc.fetchQuery(trpc.analytics.app.queryOptions({ appId, fresh: true }));
      qc.setQueryData(trpc.analytics.app.queryKey({ appId, fresh: false }), fresh);
      await qc.invalidateQueries({ queryKey: trpc.adminConfig.view.queryKey({ appId }) });
    },
  });
  const tabs = (
    <div className="flex gap-1.5" data-testid="analytics-views">
      {(
        [
          ['overview', 'Overview'],
          ['config', 'Admin & config'],
        ] as const
      ).map(([v, label]) => (
        <button
          key={v}
          type="button"
          onClick={() =>
            void navigate({
              to: '/apps/$appId/analytics',
              params: { appId },
              search: v === 'config' ? { view: 'config' } : {},
            })
          }
          className={cx(
            'rounded-lg px-3 py-1 text-sm font-medium',
            view === v ? 'bg-ink text-on-ink' : 'text-ink-2 hover:bg-sunken hover:text-ink',
          )}
        >
          {label}
        </button>
      ))}
    </div>
  );
  return (
    <div className="flex w-full flex-col gap-6">
      <AppHeader
        appId={appId}
        tab="analytics"
        sub="Users, data and money from what this app has connected. Read-only: nothing is sent to the app's backend."
        actions={
          <Button onClick={() => refresh.mutate()} disabled={refresh.isPending}>
            <RefreshCw size={14} className={cx(refresh.isPending && 'animate-spin')} /> Refresh
          </Button>
        }
        below={tabs}
      />
      {view === 'config' ? (
        <AdminConfig appId={appId} />
      ) : q.isLoading ? (
        <div className="py-16 text-center text-sm text-ink-3">Reading the connected sources…</div>
      ) : q.error ? (
        <Panel>
          <Empty title="Analytics could not load" body={q.error.message} />
        </Panel>
      ) : q.data ? (
        <Overview d={q.data} />
      ) : null}
    </div>
  );
}

function Overview({ d }: { d: Data }) {
  const sb = d.supabase;
  const u = sb?.users.ok ? sb.users.data : null;
  const rev = d.revenue?.ok ? d.revenue.data : null;
  return (
    <div className="flex flex-col gap-5" data-testid="analytics-overview">
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-3 xl:grid-cols-6" data-testid="analytics-kpis">
        <Kpi
          label="Users"
          value={u ? fmtNum(u.total) : '—'}
          sub={u ? `+${fmtNum(u.new30)} in 30 days` : sb ? sb.users.ok || sb.users.error : 'connect Supabase'}
        />
        <Kpi
          label="Monthly active"
          value={u ? fmtNum(u.mau) : '—'}
          sub={u ? `DAU ${fmtNum(u.dau)} · WAU ${fmtNum(u.wau)}` : 'from last sign-in'}
        />
        <Kpi
          label="Day-1 return"
          value={pct(u?.d1)}
          sub={u?.d1 == null ? 'nobody old enough yet' : 'came back after day 1'}
        />
        <Kpi
          label="Day-7 return"
          value={pct(u?.d7)}
          sub={u?.d7 == null ? 'nobody old enough yet' : 'came back after day 7'}
        />
        <Kpi
          label="MRR"
          value={rev?.mrr != null ? fmtUsd(rev.mrr) : '—'}
          sub={
            rev
              ? `${fmtNum(rev.activeSubscriptions ?? 0)} subscribers · ${fmtNum(rev.activeTrials ?? 0)} trials`
              : d.revenue && !d.revenue.ok
                ? d.revenue.error
                : 'connect RevenueCat'
          }
        />
        <Kpi label="Spent building it" value={fmtUsd(d.buildCostUsd)} sub="tokens, API-equivalent" />
      </div>

      <Sources appId={d.appId} sources={d.sources} />

      {sb ? (
        <div className="grid gap-4 lg:grid-cols-[3fr_2fr]">
          <Growth sb={sb} />
          <Entities sb={sb} />
        </div>
      ) : (
        <Panel>
          <Empty
            title="No user or data numbers yet"
            body={
              d.stack.backend === 'supabase'
                ? 'Connect Supabase and pick this app’s project: users, active users, its tables and its events show here, read-only.'
                : `This app's backend (${d.stack.backend ?? 'none'}) has no analytics reader in Shipwright yet. Funnel definitions are below; revenue and behaviour show when RevenueCat or Clarity are connected.`
            }
          />
        </Panel>
      )}

      <div className="grid gap-4 lg:grid-cols-2">
        <Funnels d={d} />
        <PerModule d={d} />
      </div>

      {d.clarity && <Clarity c={d.clarity} />}
    </div>
  );
}

function Sources({ appId, sources }: { appId: string; sources: Source[] }) {
  return (
    <Panel>
      <PanelHeader title="Data sources" sub="Each one is optional; numbers show only from connected ones" divider />
      <div className="flex flex-col divide-y divide-border" data-testid="analytics-sources">
        {sources.map((s) => {
          const st = STATE[s.state] ?? { tone: 'neutral' as const, label: s.state };
          return (
            <div
              key={s.id}
              data-source={s.id}
              data-state={s.state}
              className="grid items-center gap-3 px-[18px] py-2.5 sm:grid-cols-[180px_150px_1fr_auto]"
            >
              <span className="text-md font-medium text-ink">{s.label}</span>
              <span>
                <Pill tone={st.tone} dot>
                  {st.label}
                </Pill>
              </span>
              <span className="text-sm text-ink-2">{s.detail}</span>
              <span className="flex justify-end">
                <SourceAction appId={appId} s={s} />
              </span>
            </div>
          );
        })}
      </div>
    </Panel>
  );
}

/** Rows the common connect dialog handles (main/connectform.ts FORMS). */
const DIALOG_IDS = new Set(['supabase', 'firebase', 'revenuecat', 'clarity', 'app-store-connect', 'google-play']);
const BROWSER_IDS = new Set(['supabase', 'firebase']);

function SourceAction({ appId, s }: { appId: string; s: Source }) {
  const [open, setOpen] = useState(false);
  const dialog = DIALOG_IDS.has(s.id) ? (
    <>
      <button
        type="button"
        data-testid={`source-connect-${s.id}`}
        className="text-sm text-plan hover:underline"
        onClick={() => setOpen(true)}
      >
        {s.state === 'connected' ? (BROWSER_IDS.has(s.id) ? 'Change account' : 'Change key') : 'Connect'}
      </button>
      {open && <ConnectDialog id={s.id} open onClose={() => setOpen(false)} />}
    </>
  ) : null;
  if (s.id === 'supabase' && s.state === 'no-project')
    return (
      <Link
        to="/apps/$appId/workspace"
        params={{ appId }}
        search={{ view: 'services' }}
        className="text-sm text-plan no-underline hover:underline"
      >
        Pick project
      </Link>
    );
  if (s.id === 'revenuecat' && s.state === 'no-project') return <RevenueCatProject appId={appId} />;
  if (dialog) return dialog;
  if (s.state === 'connected') return null;
  return (
    <Link to="/settings/connections" className="text-sm text-plan no-underline hover:underline">
      Connect
    </Link>
  );
}

function RevenueCatProject({ appId }: { appId: string }) {
  const trpc = useTRPC();
  const qc = useQueryClient();
  const [v, setV] = useState('');
  const save = useMutation(
    trpc.analytics.setRevenueCatProject.mutationOptions({
      onSuccess: () => qc.invalidateQueries({ queryKey: trpc.analytics.app.queryKey() }),
      onError: (e) => toast.error(e.message),
    }),
  );
  return (
    <span className="flex items-center gap-2">
      <input
        className={cx(inputCls, 'h-7 w-40 font-mono text-xs')}
        placeholder="proj1a2b3c4d"
        aria-label="RevenueCat project id"
        value={v}
        onChange={(e) => setV(e.target.value)}
      />
      <Button disabled={!v.trim() || save.isPending} onClick={() => save.mutate({ appId, projectId: v.trim() })}>
        Save
      </Button>
    </span>
  );
}

function Growth({ sb }: { sb: NonNullable<Data['supabase']> }) {
  const rows = sb.growth.ok ? sb.growth.data : [];
  const names = [...new Set(rows.map((r) => r.name))];
  const byDay = new Map<string, Record<string, number | string>>();
  for (const r of rows) byDay.set(r.day, { ...(byDay.get(r.day) ?? { day: r.day }), [r.name]: r.n });
  const data = [...byDay.values()].sort((a, b) => String(a.day).localeCompare(String(b.day)));
  return (
    <Panel>
      <PanelHeader title="New rows per day" sub="The app's main tables, 30 days" divider />
      <div className="h-56 px-2 py-3" data-testid="analytics-growth">
        {data.length ? (
          <ResponsiveContainer width="100%" height="100%">
            <LineChart data={data} margin={{ left: 0, right: 12, top: 4, bottom: 0 }}>
              <CartesianGrid stroke={tokenVar('border')} vertical={false} />
              <XAxis
                dataKey="day"
                tick={axis}
                tickFormatter={(v: string) => v.slice(5)}
                minTickGap={24}
                stroke={tokenVar('border')}
              />
              <YAxis tick={axis} width={36} allowDecimals={false} stroke={tokenVar('border')} />
              <Tooltip {...tip} />
              {names.map((n, i) => (
                <Line
                  key={n}
                  dataKey={n}
                  name={n}
                  stroke={tokenVar(LINE_TOKENS[i % LINE_TOKENS.length]!)}
                  dot={false}
                  strokeWidth={2}
                  connectNulls
                  isAnimationActive={false}
                />
              ))}
            </LineChart>
          </ResponsiveContainer>
        ) : (
          <div className="flex h-full items-center justify-center px-6 text-center text-sm text-ink-3">
            {sb.growth.ok ? 'No new rows in 30 days.' : sb.growth.error}
          </div>
        )}
      </div>
      {names.length > 0 && (
        <div className="flex flex-wrap gap-3 px-4 pb-3 text-xs text-ink-2">
          {names.map((n, i) => (
            <span key={n} className="flex items-center gap-1.5">
              <span
                className="size-2 rounded-full"
                style={{ background: tokenVar(LINE_TOKENS[i % LINE_TOKENS.length]!) }}
              />
              {n}
            </span>
          ))}
        </div>
      )}
    </Panel>
  );
}

function Bars({ rows }: { rows: { label: ReactNode; value: number; right: ReactNode; sub?: ReactNode }[] }) {
  const max = Math.max(1, ...rows.map((r) => r.value));
  return (
    <div className="flex flex-col gap-2 px-[18px] py-3">
      {rows.map((r, i) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: rows have no id and never reorder within a render
        <div key={i} className="flex items-center gap-2 text-xs">
          <span className="w-32 shrink-0 truncate font-mono text-ink">{r.label}</span>
          <div className="h-2 flex-1 overflow-hidden rounded-full bg-sunken">
            <div className="h-full rounded-full bg-backend" style={{ width: `${(r.value / max) * 100}%` }} />
          </div>
          <span className="w-16 shrink-0 text-right tabular-nums text-ink-2">{r.right}</span>
          <span className="w-20 shrink-0 text-right tabular-nums text-ink-3">{r.sub}</span>
        </div>
      ))}
    </div>
  );
}

function Entities({ sb }: { sb: NonNullable<Data['supabase']> }) {
  return (
    <Panel>
      <PanelHeader
        title="Main tables"
        sub={sb.requests.ok ? `${fmtNum(sb.requests.data)} API requests in 7 days` : 'rows and 30-day growth'}
        divider
      />
      <div data-testid="analytics-entities">
        {sb.entities.ok ? (
          sb.entities.data.length ? (
            <Bars
              rows={sb.entities.data.map((e) => ({
                label: e.name,
                value: e.rows,
                right: fmtNum(e.rows),
                sub: e.new30 == null ? '—' : `+${fmtNum(e.new30)} / 30d`,
              }))}
            />
          ) : (
            <div className="px-[18px] py-3 text-sm text-ink-3">No tables yet.</div>
          )
        ) : (
          <div className="px-[18px] py-3 text-sm text-ink-3">{sb.entities.error}</div>
        )}
      </div>
    </Panel>
  );
}

function Funnels({ d }: { d: Data }) {
  const eventsErr = d.supabase && !d.supabase.events.ok ? d.supabase.events.error : null;
  return (
    <Panel>
      <PanelHeader
        title="Funnels"
        sub={`${d.plan.events.length} events planned in docs/04-architecture/analytics.md`}
        divider
      />
      <div className="flex flex-col gap-4 px-[18px] py-3" data-testid="analytics-funnels">
        {!d.plan.funnels.length && (
          <span className="text-sm text-ink-3">
            No funnel yet: the architect declares events and funnels in each module contract at Plan.
          </span>
        )}
        {d.plan.funnels.map((f, i) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: funnels are a fixed list from the plan
          <div key={i} className="flex flex-col gap-1.5" data-testid="analytics-funnel">
            <span className="text-xs font-medium uppercase tracking-[0.4px] text-ink-3">{f.module}</span>
            {f.data ? (
              <Bars
                rows={f.data.map((s) => ({
                  label: s.name,
                  value: s.users,
                  right: fmtNum(s.users),
                  sub: s.rate == null ? '' : pct(s.rate),
                }))}
              />
            ) : (
              <div className="flex flex-wrap items-center gap-1.5 text-xs">
                {f.steps.map((s, j) => (
                  <span key={s} className="flex items-center gap-1.5">
                    {j > 0 && <span className="text-ink-3">→</span>}
                    <span className="rounded bg-sunken px-1.5 py-0.5 font-mono text-ink-2">{s}</span>
                  </span>
                ))}
              </div>
            )}
          </div>
        ))}
        {d.plan.funnels.length > 0 && !d.plan.funnels[0]?.data && (
          <span className="text-xs text-ink-3">
            {eventsErr ?? 'Definitions only: numbers show once the app logs its events to Supabase.'}
          </span>
        )}
      </div>
    </Panel>
  );
}

function PerModule({ d }: { d: Data }) {
  const byModule = new Map<string, number>();
  for (const e of d.plan.events) byModule.set(e.module, (byModule.get(e.module) ?? 0) + 1);
  return (
    <Panel>
      <PanelHeader title="Per-module usage" sub="Events in 30 days, by the module that logs them" divider />
      <div data-testid="analytics-modules">
        {d.perModule.length ? (
          <Bars
            rows={d.perModule.map((m) => ({
              label: m.module,
              value: m.events,
              right: fmtNum(m.events),
              sub: `${fmtNum(m.users)} users`,
            }))}
          />
        ) : (
          <div className="flex flex-col gap-1.5 px-[18px] py-3 text-sm text-ink-3">
            <span>No events logged yet. Planned per module:</span>
            <span className="text-xs">
              {[...byModule.entries()].map(([m, n]) => `${m} (${n})`).join(' · ') || 'none yet'}
            </span>
          </div>
        )}
      </div>
    </Panel>
  );
}

function Clarity({ c }: { c: NonNullable<Data['clarity']> }) {
  return (
    <Panel>
      <PanelHeader
        title="Microsoft Clarity"
        sub={c.ok ? `last 3 days · read ${new Date(c.at).toLocaleString()}` : ''}
        divider
      />
      {c.ok ? (
        <div className="grid grid-cols-2 gap-3 p-[18px] lg:grid-cols-6">
          <Kpi label="Sessions" value={c.data.sessions == null ? '—' : fmtNum(c.data.sessions)} />
          <Kpi label="Users" value={c.data.users == null ? '—' : fmtNum(c.data.users)} />
          <Kpi label="Rage taps" value={c.data.rageClicks == null ? '—' : fmtNum(c.data.rageClicks)} />
          <Kpi label="Dead clicks" value={c.data.deadClicks == null ? '—' : fmtNum(c.data.deadClicks)} />
          <Kpi label="Quick backs" value={c.data.quickBacks == null ? '—' : fmtNum(c.data.quickBacks)} />
          <Kpi label="Scroll depth" value={c.data.scrollDepth == null ? '—' : `${Math.round(c.data.scrollDepth)}%`} />
        </div>
      ) : (
        <div className="px-[18px] py-3 text-sm text-ink-3">{c.error}</div>
      )}
    </Panel>
  );
}

// ---------- Admin & config ----------

const show = (v: unknown) => (v === null || v === undefined ? '—' : typeof v === 'string' ? v : JSON.stringify(v));

function AdminConfig({ appId }: { appId: string }) {
  const trpc = useTRPC();
  const q = useQuery(trpc.adminConfig.view.queryOptions({ appId }));
  const [editing, setEditing] = useState(false);
  if (q.isLoading) return <div className="py-16 text-center text-sm text-ink-3">Reading config…</div>;
  if (q.error)
    return (
      <Panel>
        <Empty title="Config could not load" body={q.error.message} />
      </Panel>
    );
  const c = q.data!;
  return (
    <div className="flex flex-col gap-5" data-testid="admin-config">
      <AdminPanelCard c={c} />
      <Panel>
        <PanelHeader
          title="Config and feature flags"
          count={c.keys.length}
          sub={c.store.detail}
          divider
          actions={
            c.writable ? (
              <span className="flex items-center gap-2 text-sm text-ink-2">
                {editing ? <Pencil size={13} /> : <Lock size={13} />}
                Allow edits
                <Switch checked={editing} onChange={setEditing} label="Allow edits" />
              </span>
            ) : (
              <Pill tone="neutral">
                <Lock size={11} /> Read-only
              </Pill>
            )
          }
        />
        {c.keys.length ? (
          <div className="overflow-x-auto">
            <table className="w-full text-sm" data-testid="config-table">
              <thead>
                <tr className="border-b border-border bg-bg text-left text-xs font-medium text-ink-3">
                  <th className="px-[18px] py-2 font-medium">Key</th>
                  <th className="px-3 py-2 font-medium">Type</th>
                  <th className="px-3 py-2 font-medium">Module</th>
                  {c.envs.map((env) => (
                    <th key={env} className="px-3 py-2 font-medium capitalize">
                      {env}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {c.keys.map((k) => (
                  <tr key={k.key} data-key={k.key}>
                    <td className="px-[18px] py-2 align-top">
                      <div className="font-mono text-xs text-ink">{k.key}</div>
                      {k.description && <div className="text-xs text-ink-3">{k.description}</div>}
                    </td>
                    <td className="px-3 py-2 align-top text-xs text-ink-2">{k.flag ? 'flag' : k.type}</td>
                    <td className="px-3 py-2 align-top text-xs text-ink-2">{k.module}</td>
                    {c.envs.map((env) => (
                      <td key={env} className="px-3 py-2 align-top" data-env={env}>
                        <ConfigCell
                          appId={appId}
                          k={k.key}
                          env={env}
                          type={k.type}
                          v={k.values[env]}
                          editing={editing && c.writable}
                        />
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <Empty
            title="No config keys declared"
            body="Module contracts declare config keys and feature flags under admin: config at Plan; they show here with their values per environment."
          />
        )}
        {c.undeclared.length > 0 && (
          <div className="border-t border-border px-[18px] py-2 text-xs text-ink-3">
            In the table but not declared by a module: {c.undeclared.join(', ')}
          </div>
        )}
      </Panel>
      {c.audit.length > 0 && (
        <Panel>
          <PanelHeader title="Changes from Shipwright" count={c.audit.length} divider />
          <div className="flex flex-col divide-y divide-border" data-testid="config-audit">
            {c.audit.slice(0, 20).map((a) => (
              <div key={`${a.at}${a.key}${a.env}`} className="flex flex-wrap gap-3 px-[18px] py-2 text-xs">
                <span className="text-ink-3">{new Date(a.at).toLocaleString()}</span>
                <span className="font-mono text-ink">{a.key}</span>
                <span className="text-ink-2">{a.env}</span>
                <span className="text-ink-2">
                  {show(a.from)} → <span className="text-ink">{show(a.to)}</span>
                </span>
              </div>
            ))}
          </div>
        </Panel>
      )}
    </div>
  );
}

function ConfigCell({
  appId,
  k,
  env,
  type,
  v,
  editing,
}: {
  appId: string;
  k: string;
  env: 'development' | 'production';
  type: string;
  v: { value: unknown; set: boolean; updatedAt: string | null };
  editing: boolean;
}) {
  const trpc = useTRPC();
  const qc = useQueryClient();
  const [draft, setDraft] = useState<string | null>(null);
  const [confirming, setConfirming] = useState(false);
  const save = useMutation(
    trpc.adminConfig.set.mutationOptions({
      onSuccess: (r) => {
        toast.success(`${r.key} (${r.env}) is now ${show(r.value)}`);
        setDraft(null);
        setConfirming(false);
        void qc.invalidateQueries({ queryKey: trpc.adminConfig.view.queryKey({ appId }) });
      },
      onError: (e) => toast.error(e.message),
    }),
  );
  const value = (
    <span className={cx('font-mono text-xs', v.set ? 'text-ink' : 'text-ink-3')} title={v.set ? undefined : 'default'}>
      {show(v.value)}
      {!v.set && <span className="ml-1 font-sans text-2xs">default</span>}
    </span>
  );
  if (!editing) return value;
  if (draft === null)
    return (
      <span className="flex items-center gap-2">
        {value}
        <button
          type="button"
          className="text-xs text-plan hover:underline"
          onClick={() => setDraft(typeof v.value === 'string' ? v.value : JSON.stringify(v.value ?? ''))}
        >
          Edit
        </button>
      </span>
    );
  return (
    <span className="flex flex-col gap-1.5">
      <input
        className={cx(inputCls, 'h-7 w-44 font-mono text-xs')}
        aria-label={`${k} ${env}`}
        value={draft}
        placeholder={type === 'bool' ? 'true or false' : type}
        onChange={(e) => {
          setDraft(e.target.value);
          setConfirming(false);
        }}
      />
      {confirming ? (
        <span className="flex flex-wrap items-center gap-1.5 text-xs text-ink-2" data-testid="config-confirm">
          Write to {env}?
          <Button
            kind={env === 'production' ? 'danger' : 'primary'}
            disabled={save.isPending}
            onClick={() => save.mutate({ appId, key: k, env, value: draft, confirm: true })}
          >
            Confirm write
          </Button>
          <Button kind="ghost" onClick={() => setConfirming(false)}>
            Cancel
          </Button>
        </span>
      ) : (
        <span className="flex gap-1.5">
          <Button onClick={() => setConfirming(true)}>Save</Button>
          <Button kind="ghost" onClick={() => setDraft(null)}>
            Cancel
          </Button>
        </span>
      )}
    </span>
  );
}

function AdminPanelCard({ c }: { c: Config }) {
  const trpc = useTRPC();
  const qc = useQueryClient();
  const [url, setUrl] = useState(c.admin.deployedUrl ?? '');
  const save = useMutation(
    trpc.adminConfig.setUrl.mutationOptions({
      onSuccess: () => {
        toast.success('Saved');
        void qc.invalidateQueries({ queryKey: trpc.adminConfig.view.queryKey({ appId: c.appId }) });
      },
      onError: (e) => toast.error(e.message),
    }),
  );
  const a = c.admin;
  const open = a.running && a.localUrl ? a.localUrl : a.deployedUrl;
  return (
    <Panel>
      <PanelHeader
        title="Admin panel"
        divider
        actions={
          open ? (
            <a
              href={open}
              target="_blank"
              rel="noreferrer"
              data-testid="open-admin"
              className="inline-flex items-center gap-1.5 rounded-lg border border-border-strong bg-surface px-[11px] py-[5px] text-sm font-medium text-ink no-underline hover:bg-sunken"
            >
              <ExternalLink size={13} /> Open admin panel
            </a>
          ) : null
        }
      />
      <div className="grid gap-4 px-[18px] py-3 lg:grid-cols-[1fr_1fr]" data-testid="admin-panel">
        <div className="flex flex-col gap-1.5 text-sm">
          <span className="flex items-center gap-2">
            <ShieldCheck size={15} className={a.decision.needed ? 'text-qa' : 'text-ink-3'} />
            <span className="font-medium text-ink">
              {a.decision.needed ? 'This app gets an admin panel' : 'No admin panel'}
            </span>
          </span>
          <span className="text-ink-2">
            {a.decision.reasons.length ? `Because: ${a.decision.reasons.join(', ')}.` : 'No module needs one yet.'}
          </span>
          <span className="text-xs text-ink-3">
            Contract {a.contract ? 'docs/05-modules/admin.md' : 'not written yet (Plan writes it)'} · code{' '}
            {a.folder ? 'admin/' : 'not built yet (Build)'}
            {a.localUrl && ` · local ${a.localUrl} ${a.running ? '(running)' : '(not running)'}`}
          </span>
        </div>
        <div className="flex flex-col gap-1.5">
          <span className="text-xs font-medium text-ink-2">Deployed admin URL</span>
          <span className="flex gap-2">
            <input
              className={cx(inputCls, 'h-8 flex-1 font-mono text-xs')}
              placeholder="https://admin.example.com"
              value={url}
              onChange={(e) => setUrl(e.target.value)}
            />
            <Button disabled={save.isPending} onClick={() => save.mutate({ appId: c.appId, url: url.trim() })}>
              Save
            </Button>
          </span>
        </div>
      </div>
    </Panel>
  );
}
