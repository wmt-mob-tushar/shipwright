import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Copy,
  Database as DbIcon,
  ExternalLink,
  GitCompare,
  KeyRound,
  Loader2,
  Play,
  RefreshCw,
  Square,
  Unplug,
} from 'lucide-react';
import { type ReactNode, useState } from 'react';
import {
  Area,
  AreaChart,
  Bar,
  BarChart,
  CartesianGrid,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { toast } from 'sonner';
import { Button, inputCls, Kpi, Panel, PanelHeader, Tag } from '../../../components/ui';
import { cx } from '../../../lib/format';
import { tokenVar } from '../../../lib/theme';
import { useTRPC } from '../../../lib/trpc';
import { SupabaseAccountGate } from './Connect';
import { type BackendOverview, type Diff, fmtBytes, fmtNum, type Remote } from './model';
import { Dot, InstallHint, JobLog, useJob } from './Services';

/** Workspace › Supabase: the local stack (CLI + Docker) and the remote project (Management API, read-only). */
export function SupabaseServices({ appId, overview }: { appId: string; overview: BackendOverview }) {
  return (
    <div className="flex flex-col gap-4">
      <LocalStack appId={appId} overview={overview} />
      <RemoteProject appId={appId} />
    </div>
  );
}

function LocalStack({ appId, overview }: { appId: string; overview: BackendOverview }) {
  const trpc = useTRPC();
  const tools = useQuery(trpc.backend.tools.queryOptions());
  const local = useQuery({ ...trpc.backend.supabaseLocal.queryOptions({ appId }), refetchInterval: 15_000 });
  const { job, run } = useJob(appId);
  const t = tools.data;
  const l = local.data;
  const busy = !!job?.running;
  const ready = !!t?.docker.running && !!t?.supabase.installed && overview.supabaseInitialized;

  return (
    <>
      {t && !t.docker.running && (
        <InstallHint what="Docker" problem={t.docker.problem ?? 'Docker is not available'} hint={t.hints.docker} />
      )}
      {t && !t.supabase.installed && (
        <InstallHint
          what="the Supabase CLI"
          problem="The Supabase CLI is not installed"
          hint={t.hints.supabase}
          install={{ busy, run: () => run.mutate({ appId, action: 'install.supabase' }) }}
        />
      )}
      <Panel>
        <PanelHeader
          title={
            <span className="flex items-center gap-2">
              Local stack
              {l?.running ? <Tag tone="qa">running</Tag> : l ? <Tag>stopped</Tag> : null}
            </span>
          }
          sub={
            !overview.supabaseInitialized
              ? 'No supabase/config.toml yet: the backend developer runs supabase init in Build.'
              : [
                  t?.supabase.version && `Supabase CLI ${t.supabase.version}`,
                  t?.docker.version && `Docker ${t.docker.version}`,
                ]
                  .filter(Boolean)
                  .join(' · ') || 'Supabase in Docker, from the app folder'
          }
          actions={
            <>
              <Button onClick={() => void local.refetch()} disabled={local.isFetching}>
                <RefreshCw size={12} className={local.isFetching ? 'animate-spin' : ''} /> Refresh
              </Button>
              {l?.running ? (
                <Button disabled={busy} onClick={() => run.mutate({ appId, action: 'supabase.stop' })}>
                  <Square size={12} /> Stop
                </Button>
              ) : (
                <Button
                  kind="primary"
                  disabled={busy || !ready}
                  onClick={() => run.mutate({ appId, action: 'supabase.start' })}
                >
                  <Play size={12} /> Start
                </Button>
              )}
            </>
          }
          divider
        />
        {local.isPending ? (
          <div className="flex items-center gap-2 px-4 py-6 text-sm text-ink-3">
            <Loader2 size={14} className="animate-spin" /> Asking the Supabase CLI…
          </div>
        ) : !l?.running ? (
          <div className="px-4 py-5 text-sm text-ink-2">
            {l?.problem ?? 'Stopped.'}
            {ready && ' Start runs supabase start in the app folder (the first run pulls the images, a few minutes).'}
          </div>
        ) : (
          <>
            <div
              className="grid grid-cols-1 divide-y divide-border md:grid-cols-2 md:divide-y-0"
              data-testid="supabase-services"
            >
              {l.services.map((s) => (
                <div key={s.key} className="flex items-center gap-3 border-border px-4 py-2.5 md:border-b">
                  <Dot ok={s.healthy} />
                  <span className="w-28 shrink-0 text-sm font-medium">{s.label}</span>
                  <span className="min-w-0 flex-1 truncate font-mono text-xs text-ink-2" title={s.url}>
                    {s.url}
                  </span>
                  {s.port && <span className="font-mono text-xs text-ink-3">:{s.port}</span>}
                </div>
              ))}
            </div>
            <div className="flex flex-wrap items-center gap-3 border-t border-border px-4 py-3">
              {l.dbUrl && (
                <span className="flex min-w-0 items-center gap-2 text-xs">
                  <DbIcon size={13} className="text-ink-3" />
                  <code className="truncate font-mono" data-testid="supabase-db-url">
                    {l.dbUrl}
                  </code>
                  <Button
                    kind="ghost"
                    title="Copy (password masked)"
                    onClick={() => {
                      void navigator.clipboard.writeText(l.dbUrl ?? '');
                      toast.success('Copied (password masked)');
                    }}
                  >
                    <Copy size={12} />
                  </Button>
                </span>
              )}
              {l.keys.length > 0 && (
                <span
                  className="flex items-center gap-1 text-xs text-ink-3"
                  title="Printed by supabase status; never shown here"
                >
                  <KeyRound size={12} /> {l.keys.length} keys kept in the CLI
                </span>
              )}
              {l.studioUrl && (
                // Studio opens in the browser: the app's content security policy keeps other origins out of its window.
                <a
                  href={l.studioUrl}
                  target="_blank"
                  rel="noreferrer"
                  className="ml-auto text-sm text-plan no-underline hover:underline"
                >
                  Open Studio <ExternalLink size={12} className="inline" />
                </a>
              )}
            </div>
          </>
        )}
      </Panel>
      <JobLog job={job} />
    </>
  );
}

// ---------- remote ----------

function RemoteProject({ appId }: { appId: string }) {
  const trpc = useTRPC();
  const status = useQuery(trpc.backend.supabase.status.queryOptions({ appId }));
  if (status.isPending) return null;
  if (!status.data?.projectRef || !status.data.hasToken) return <SupabaseAccountGate appId={appId} />;
  return <RemoteView appId={appId} projectRef={status.data.projectRef} />;
}

const SERIES = [
  { key: 'rest', label: 'REST', token: 'plan' },
  { key: 'auth', label: 'Auth', token: 'qa' },
  { key: 'storage', label: 'Storage', token: 'research' },
  { key: 'realtime', label: 'Realtime', token: 'mkt' },
] as const;

function RemoteView({ appId, projectRef }: { appId: string; projectRef: string }) {
  const trpc = useTRPC();
  const qc = useQueryClient();
  const [interval, setInterval] = useState<'1hr' | '1day' | '7day'>('7day');
  const [compare, setCompare] = useState(false);
  const remote = useQuery({
    ...trpc.backend.supabase.remote.queryOptions({ appId, interval }),
    refetchInterval: 120_000,
    retry: false,
  });
  const diff = useQuery({ ...trpc.backend.supabase.diff.queryOptions({ appId }), enabled: compare, retry: false });
  const disconnect = useMutation(
    trpc.backend.supabase.unlink.mutationOptions({
      onSuccess: () => void qc.invalidateQueries({ queryKey: trpc.backend.pathKey() }),
    }),
  );
  const r = remote.data;
  const project = r?.project.ok ? r.project.data : null;

  return (
    <>
      <Panel>
        <PanelHeader
          title={
            <span className="flex items-center gap-2">
              {project?.name ?? 'Remote project'}
              {project && (
                <Tag tone={project.status === 'ACTIVE_HEALTHY' ? 'qa' : 'research'}>
                  {project.status.toLowerCase().replace(/_/g, ' ')}
                </Tag>
              )}
            </span>
          }
          sub={
            <span className="font-mono">
              {projectRef}
              {project
                ? ` · ${project.region}${project.database?.version ? ` · Postgres ${project.database.version}` : ''}`
                : ''}
            </span>
          }
          actions={
            <>
              <select
                className={cx(inputCls, 'w-auto py-1')}
                value={interval}
                onChange={(e) => setInterval(e.target.value as typeof interval)}
                aria-label="Range"
              >
                <option value="1hr">Last hour</option>
                <option value="1day">Last day</option>
                <option value="7day">Last 7 days</option>
              </select>
              <Button onClick={() => void remote.refetch()} disabled={remote.isFetching}>
                <RefreshCw size={12} className={remote.isFetching ? 'animate-spin' : ''} /> Refresh
              </Button>
              <a
                href={`https://supabase.com/dashboard/project/${projectRef}`}
                target="_blank"
                rel="noreferrer"
                className="text-sm text-plan no-underline hover:underline"
              >
                Dashboard <ExternalLink size={12} className="inline" />
              </a>
              <Button
                kind="ghost"
                title="Unlink this project from the app (the account stays connected)"
                onClick={() => disconnect.mutate({ appId })}
              >
                <Unplug size={12} />
              </Button>
            </>
          }
          divider
        />
        {remote.isPending ? (
          <div className="flex items-center gap-2 px-4 py-6 text-sm text-ink-3">
            <Loader2 size={14} className="animate-spin" /> Reading the project…
          </div>
        ) : remote.isError ? (
          <div className="px-4 py-5 text-sm text-dev">{remote.error.message}</div>
        ) : (
          r?.health && (
            <div className="flex flex-wrap gap-2 px-4 py-3" data-testid="supabase-health">
              {r.health.ok ? (
                r.health.data.map((h) => (
                  <span
                    key={h.name}
                    className="flex items-center gap-1.5 rounded-md border border-border px-2 py-1 text-xs"
                  >
                    <Dot ok={h.status === 'ACTIVE_HEALTHY' ? true : h.status === 'COMING_UP' ? null : false} /> {h.name}
                  </span>
                ))
              ) : (
                <Failed error={r.health.error} />
              )}
            </div>
          )
        )}
      </Panel>
      {r && <Analytics r={r} />}
      {r && <Advisors r={r} />}
      {r && (
        <div className="grid gap-4 lg:grid-cols-2">
          <Panel>
            <PanelHeader title="Storage buckets" count={r.buckets.ok ? r.buckets.data.length : undefined} divider />
            <List
              res={r.buckets}
              empty="No buckets."
              row={(b) => (
                <div key={b.id} className="flex items-center gap-2 px-4 py-2 text-sm">
                  <span className="flex-1 font-mono">{b.name}</span>
                  <Tag tone={b.public ? 'research' : 'neutral'}>{b.public ? 'public' : 'private'}</Tag>
                </div>
              )}
            />
          </Panel>
          <Panel>
            <PanelHeader title="Edge functions" count={r.functions.ok ? r.functions.data.length : undefined} divider />
            <List
              res={r.functions}
              empty="No edge functions."
              row={(f) => (
                <div key={f.id ?? f.slug} className="flex items-center gap-2 px-4 py-2 text-sm">
                  <span className="flex-1 font-mono">{f.slug}</span>
                  <span className="text-xs text-ink-3">v{f.version}</span>
                  <Tag tone={f.status === 'ACTIVE' ? 'qa' : 'research'}>{f.status.toLowerCase()}</Tag>
                </div>
              )}
            />
          </Panel>
        </div>
      )}
      {r && (
        <Panel>
          <PanelHeader title="Recent API logs" sub="Edge logs, last hour" divider />
          {r.logs.ok ? (
            r.logs.data.length ? (
              <pre
                className="m-0 max-h-56 overflow-y-auto bg-night px-4 py-3 font-mono text-xs leading-relaxed text-night-ink"
                data-testid="supabase-logs"
              >
                {r.logs.data.map((l) => `${l.at.slice(11, 19)}  ${l.message}`).join('\n')}
              </pre>
            ) : (
              <div className="px-4 py-4 text-sm text-ink-3">No requests in the last hour.</div>
            )
          ) : (
            <div className="px-4 py-3">
              <Failed error={r.logs.error} />
            </div>
          )}
        </Panel>
      )}
      <Panel>
        <PanelHeader
          title="Migrations vs remote"
          sub="Tables, columns, policies and RLS that exist on only one side"
          actions={
            <Button onClick={() => (compare ? void diff.refetch() : setCompare(true))} disabled={diff.isFetching}>
              <GitCompare size={12} /> {compare ? 'Compare again' : 'Compare'}
            </Button>
          }
          divider={compare}
        />
        {compare && <DiffView diff={diff} />}
      </Panel>
    </>
  );
}

function Failed({ error }: { error: string }) {
  return <span className="text-xs text-dev">{error}</span>;
}

function List<T>({
  res,
  empty,
  row,
}: {
  res: { ok: true; data: T[] } | { ok: false; error: string };
  empty: string;
  row: (x: T) => ReactNode;
}) {
  if (!res.ok)
    return (
      <div className="px-4 py-3">
        <Failed error={res.error} />
      </div>
    );
  if (!res.data.length) return <div className="px-4 py-4 text-sm text-ink-3">{empty}</div>;
  return <div className="divide-y divide-border">{res.data.map(row)}</div>;
}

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
const shortTime = (iso: string, range: number) => {
  const d = new Date(iso);
  return range > 2 * 86_400_000
    ? d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' })
    : d.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });
};

function Analytics({ r }: { r: Remote }) {
  const s = r.stats.ok ? r.stats.data : null;
  const counts = r.apiCounts.ok ? r.apiCounts.data : [];
  const range = counts.length > 1 ? Date.parse(counts.at(-1)!.at) - Date.parse(counts[0]!.at) : 0;
  const total = counts.reduce((a, c) => a + c.rest + c.auth + c.storage + c.realtime, 0);
  const history = r.history.map((h) => ({ ...h, dbMb: h.dbBytes / 1e6, storageMb: h.storageBytes / 1e6 }));
  return (
    <div
      className="flex flex-col gap-4"
      data-testid="supabase-analytics"
      style={{ scrollMarginTop: 'calc(var(--sticky-h, 0px) + 16px)' }}
    >
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-5">
        <Kpi
          label="API requests"
          value={r.apiCounts.ok ? fmtNum(total) : '—'}
          sub={r.apiCounts.ok ? 'in the range' : r.apiCounts.error}
        />
        <Kpi label="Database size" value={s ? fmtBytes(s.dbBytes) : '—'} sub={r.stats.ok ? undefined : r.stats.error} />
        <Kpi label="Auth users" value={s ? fmtNum(s.users) : '—'} />
        <Kpi label="Monthly active" value={s ? fmtNum(s.mau) : '—'} sub="signed in, last 30 days" />
        <Kpi
          label="Storage"
          value={s ? fmtBytes(s.storageBytes) : '—'}
          sub={s ? `${fmtNum(s.objects)} objects` : undefined}
        />
      </div>
      <div className="grid gap-4 lg:grid-cols-[2fr_1fr]">
        <Panel>
          <PanelHeader title="API requests" sub="By service" divider />
          <div className="h-56 px-2 py-3">
            {counts.length ? (
              <ResponsiveContainer width="100%" height="100%">
                <AreaChart data={counts} margin={{ left: 0, right: 12, top: 4, bottom: 0 }}>
                  <CartesianGrid stroke={tokenVar('border')} vertical={false} />
                  <XAxis
                    dataKey="at"
                    tick={axis}
                    tickFormatter={(v: string) => shortTime(v, range)}
                    minTickGap={32}
                    stroke={tokenVar('border')}
                  />
                  <YAxis tick={axis} width={40} allowDecimals={false} stroke={tokenVar('border')} />
                  <Tooltip {...tip} labelFormatter={(v) => new Date(String(v)).toLocaleString()} />
                  {SERIES.map((x) => (
                    <Area
                      key={x.key}
                      type="monotone"
                      dataKey={x.key}
                      name={x.label}
                      stackId="1"
                      stroke={tokenVar(x.token)}
                      fill={tokenVar(x.token)}
                      fillOpacity={0.25}
                      isAnimationActive={false}
                    />
                  ))}
                </AreaChart>
              </ResponsiveContainer>
            ) : (
              <div className="flex h-full items-center justify-center text-sm text-ink-3">
                {r.apiCounts.ok ? 'No requests in this range.' : r.apiCounts.error}
              </div>
            )}
          </div>
          <div className="flex gap-3 px-4 pb-3 text-xs text-ink-2">
            {SERIES.map((x) => (
              <span key={x.key} className="flex items-center gap-1.5">
                <span className="size-2 rounded-full" style={{ background: tokenVar(x.token) }} /> {x.label}
              </span>
            ))}
          </div>
        </Panel>
        <Panel>
          <PanelHeader title="Sign-ups" sub="New auth users per day, 30 days" divider />
          <div className="h-56 px-2 py-3">
            {r.signups.ok && r.signups.data.length ? (
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={r.signups.data} margin={{ left: 0, right: 8, top: 4, bottom: 0 }}>
                  <CartesianGrid stroke={tokenVar('border')} vertical={false} />
                  <XAxis
                    dataKey="day"
                    tick={axis}
                    tickFormatter={(v: string) => v.slice(5)}
                    minTickGap={16}
                    stroke={tokenVar('border')}
                  />
                  <YAxis tick={axis} width={32} allowDecimals={false} stroke={tokenVar('border')} />
                  <Tooltip {...tip} cursor={{ fill: tokenVar('sunken') }} />
                  <Bar
                    dataKey="n"
                    name="Sign-ups"
                    fill={tokenVar('qa')}
                    radius={[3, 3, 0, 0]}
                    isAnimationActive={false}
                  />
                </BarChart>
              </ResponsiveContainer>
            ) : (
              <div className="flex h-full items-center justify-center text-sm text-ink-3">
                {r.signups.ok ? 'No sign-ups yet.' : r.signups.error}
              </div>
            )}
          </div>
        </Panel>
      </div>
      <div className="grid gap-4 lg:grid-cols-2">
        <Panel>
          <PanelHeader
            title="Size over time"
            sub="Database and storage, one point per hour you look (the API keeps no history)"
            divider
          />
          <div className="h-48 px-2 py-3">
            {history.length > 1 ? (
              <ResponsiveContainer width="100%" height="100%">
                <LineChart data={history} margin={{ left: 0, right: 12, top: 4, bottom: 0 }}>
                  <CartesianGrid stroke={tokenVar('border')} vertical={false} />
                  <XAxis
                    dataKey="at"
                    tick={axis}
                    tickFormatter={(v: string) => shortTime(v, 3 * 86_400_000)}
                    minTickGap={32}
                    stroke={tokenVar('border')}
                  />
                  <YAxis
                    tick={axis}
                    width={44}
                    tickFormatter={(v: number) => `${Math.round(v)}M`}
                    stroke={tokenVar('border')}
                  />
                  <Tooltip
                    {...tip}
                    formatter={(v) => `${Number(v).toFixed(1)} MB`}
                    labelFormatter={(v) => new Date(String(v)).toLocaleString()}
                  />
                  <Line
                    dataKey="dbMb"
                    name="Database"
                    stroke={tokenVar('backend')}
                    dot={false}
                    strokeWidth={2}
                    isAnimationActive={false}
                  />
                  <Line
                    dataKey="storageMb"
                    name="Storage"
                    stroke={tokenVar('research')}
                    dot={false}
                    strokeWidth={2}
                    isAnimationActive={false}
                  />
                </LineChart>
              </ResponsiveContainer>
            ) : (
              <div className="flex h-full items-center justify-center px-6 text-center text-sm text-ink-3">
                The line starts with the next reading, an hour from now.
              </div>
            )}
          </div>
        </Panel>
        <Panel>
          <PanelHeader title="Largest tables" sub="public schema, data and indexes" divider />
          {r.tableSizes.ok ? (
            <div className="flex flex-col gap-1.5 px-4 py-3">
              {r.tableSizes.data.map((t) => {
                const max = Math.max(1, ...(r.tableSizes.ok ? r.tableSizes.data.map((x) => x.bytes) : [1]));
                return (
                  <div key={t.name} className="flex items-center gap-2 text-xs">
                    <span className="w-28 shrink-0 truncate font-mono">{t.name}</span>
                    <div className="h-2 flex-1 overflow-hidden rounded-full bg-sunken">
                      <div className="h-full rounded-full bg-backend" style={{ width: `${(t.bytes / max) * 100}%` }} />
                    </div>
                    <span className="w-16 shrink-0 text-right tabular-nums text-ink-2">{fmtBytes(t.bytes)}</span>
                    <span className="w-16 shrink-0 text-right tabular-nums text-ink-3">~{fmtNum(t.rows)} rows</span>
                  </div>
                );
              })}
              {!r.tableSizes.data.length && <span className="text-sm text-ink-3">No tables yet.</span>}
            </div>
          ) : (
            <div className="px-4 py-3">
              <Failed error={r.tableSizes.error} />
            </div>
          )}
        </Panel>
      </div>
    </div>
  );
}

const LEVEL: Record<string, 'dev' | 'research' | 'neutral'> = { ERROR: 'dev', WARN: 'research', INFO: 'neutral' };

function Advisors({ r }: { r: Remote }) {
  const groups = [
    { title: 'Security', res: r.advisors.security },
    { title: 'Performance', res: r.advisors.performance },
  ];
  return (
    <div className="grid gap-4 lg:grid-cols-2" data-testid="supabase-advisors">
      {groups.map((g) => (
        <Panel key={g.title}>
          <PanelHeader
            title={`${g.title} advisor`}
            count={g.res.ok ? g.res.data.length : undefined}
            sub={g.res.ok && !g.res.data.length ? 'No issues found' : undefined}
            divider
          />
          {!g.res.ok ? (
            <div className="px-4 py-3">
              <Failed error={g.res.error} />
            </div>
          ) : (
            <div className="divide-y divide-border">
              {[...g.res.data]
                .sort((a, b) => ['ERROR', 'WARN', 'INFO'].indexOf(a.level) - ['ERROR', 'WARN', 'INFO'].indexOf(b.level))
                .slice(0, 12)
                .map((l, i) => (
                  <div key={l.cache_key ?? `${l.name}${i}`} className="flex flex-col gap-1 px-4 py-2.5">
                    <div className="flex items-center gap-2">
                      <Tag tone={LEVEL[l.level] ?? 'neutral'}>{l.level.toLowerCase()}</Tag>
                      <span className="min-w-0 flex-1 truncate text-sm font-medium">{l.title}</span>
                      {l.metadata?.name && <span className="font-mono text-xs text-ink-3">{l.metadata.name}</span>}
                    </div>
                    {l.detail && <div className="text-xs text-ink-2">{l.detail.replace(/\\`/g, '`')}</div>}
                    {l.remediation && (
                      <a
                        href={l.remediation}
                        target="_blank"
                        rel="noreferrer"
                        className="text-xs text-plan no-underline hover:underline"
                      >
                        How to fix <ExternalLink size={10} className="inline" />
                      </a>
                    )}
                  </div>
                ))}
            </div>
          )}
        </Panel>
      ))}
    </div>
  );
}

type DiffRes = { data?: Diff; isPending: boolean; isError: boolean; error: { message: string } | null };

function DiffView({ diff }: { diff: DiffRes }) {
  if (diff.isPending)
    return (
      <div className="flex items-center gap-2 px-4 py-5 text-sm text-ink-3">
        <Loader2 size={14} className="animate-spin" /> Reading the remote schema…
      </div>
    );
  if (diff.isError || !diff.data) return <div className="px-4 py-4 text-sm text-dev">{diff.error?.message}</div>;
  const d = diff.data;
  if (d.same) return <div className="px-4 py-4 text-sm text-qa">The migrations and the remote schema match.</div>;
  return (
    <div className="divide-y divide-border" data-testid="supabase-diff">
      <div className="grid grid-cols-[160px_1fr_1fr] gap-3 px-4 py-2 text-2xs font-semibold uppercase tracking-wide text-ink-3">
        <span />
        <span>Only in migrations</span>
        <span>Only on the remote</span>
      </div>
      {(d.onlyLocal.length > 0 || d.onlyRemote.length > 0) && (
        <Row label="Tables" local={d.onlyLocal} remote={d.onlyRemote} />
      )}
      {d.columns.map((c) => (
        <Row key={`c${c.table}`} label={`${c.table} columns`} local={c.onlyLocal} remote={c.onlyRemote} />
      ))}
      {d.policies.map((c) => (
        <Row key={`p${c.table}`} label={`${c.table} policies`} local={c.onlyLocal} remote={c.onlyRemote} />
      ))}
      {d.rls.map((x) => (
        <Row
          key={`r${x.table}`}
          label={`${x.table} RLS`}
          local={[x.local ? 'on' : 'off']}
          remote={[x.remote ? 'on' : 'off']}
        />
      ))}
    </div>
  );
}

function Row({ label, local, remote }: { label: string; local: string[]; remote: string[] }) {
  return (
    <div className="grid grid-cols-[160px_1fr_1fr] gap-3 px-4 py-2 text-xs">
      <span className="font-mono font-medium">{label}</span>
      <span className="text-plan">{local.length ? local.join(', ') : '—'}</span>
      <span className="text-research">{remote.length ? remote.join(', ') : '—'}</span>
    </div>
  );
}
