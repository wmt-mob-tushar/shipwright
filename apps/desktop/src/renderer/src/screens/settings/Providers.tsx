import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate } from '@tanstack/react-router';
import { useSubscription } from '@trpc/tanstack-react-query';
import { Activity, CircleCheck, CircleX, Plus, TriangleAlert, X } from 'lucide-react';
import { useState } from 'react';
import { toast } from 'sonner';
import type { ProviderCard, ProvidersOverview, RequestRow } from '../../../../main/providers';
import { StickyHeader } from '../../components/StickyHeader';
import { Avatar, Button, Meter, Panel, PanelHeader, Pill, Switch, Tag } from '../../components/ui';
import { cx, fmtTokens } from '../../lib/format';
import { appTone } from '../../lib/theme';
import { useTRPC } from '../../lib/trpc';
import { FreeLocalPanel } from './providers/FreeLocal';
import { CELL, ProviderBadge, STATUS_DOT, statusOf } from './providers/parts';
import { RoutingFlow } from './providers/RoutingFlow';

const fmtSec = (ms: number | null) => (ms == null ? '—' : `${(ms / 1000).toFixed(1)} s`);
const fmtPct = (p: number | null) => (p == null ? '—' : p === 0 ? '0%' : `${p < 10 ? p.toFixed(1) : Math.round(p)}%`);
const clock = (iso: string) =>
  new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false });

/** Settings › Providers: every model provider, its health, and how traffic flows to it (frames etsqD / W5ubWy). */
export function Providers() {
  const trpc = useTRPC();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const [windowMin, setWindowMin] = useState(60);
  const overview = useQuery({
    ...trpc.providers.overview.queryOptions({ windowMin }),
    // Faster while calls run, so the live routes follow them.
    refetchInterval: (q) => (q.state.data?.live ? 3_000 : 15_000),
  });
  useSubscription(
    trpc.providers.onChange.subscriptionOptions(undefined, {
      onData: () => void qc.invalidateQueries({ queryKey: trpc.providers.overview.pathKey() }),
    }),
  );
  const [results, setResults] = useState<{ id: string; label: string; status: string; line: string }[] | null>(null);
  const test = useMutation(
    trpc.providers.test.mutationOptions({
      onSuccess: (r) => {
        setResults(r);
        const bad = r.filter((x) => x.status === 'fail').length;
        if (bad) toast.error(`${bad} provider check${bad === 1 ? '' : 's'} failed`);
        else toast.success(`All ${r.length} provider checks passed`);
        void qc.invalidateQueries({ queryKey: trpc.providers.overview.pathKey() });
      },
      onError: (e) => toast.error(e.message),
    }),
  );
  const pause = useMutation(
    trpc.accounts.setPaused.mutationOptions({
      onSuccess: () => {
        void qc.invalidateQueries({ queryKey: trpc.providers.overview.pathKey() });
        void qc.invalidateQueries({ queryKey: trpc.accounts.pathKey() });
      },
      onError: (e) => toast.error(e.message),
    }),
  );

  const d = overview.data;
  return (
    <div className="flex flex-col gap-5" data-testid="providers-page">
      <StickyHeader className="flex flex-wrap items-start justify-between gap-4 pb-3">
        <div className="flex flex-col gap-2.5">
          <h1 className="m-0 text-2xl font-semibold text-ink">Providers</h1>
          {d && (
            <div className="flex flex-wrap items-center gap-2" data-testid="provider-pills">
              <Pill dot>{d.summary.connected} connected</Pill>
              <Pill tone="qa" dot>
                {d.summary.healthy} healthy
              </Pill>
              {d.summary.cooling > 0 && (
                <Pill tone="research" dot>
                  {d.summary.cooling} cooling down
                </Pill>
              )}
              {d.summary.notConnected > 0 && (
                <Pill tone="dev" dot>
                  {d.summary.notConnected} not connected
                </Pill>
              )}
              <Pill tone="plan" dot>
                router {d.summary.routerMs == null ? '—' : `${d.summary.routerMs} ms`} p50
              </Pill>
            </div>
          )}
        </div>
        <div className="flex items-center gap-3">
          <Button size="md" onClick={() => test.mutate()} disabled={test.isPending}>
            <Activity size={15} className={cx(test.isPending && 'animate-pulse')} />{' '}
            {test.isPending ? 'Testing…' : 'Test all'}
          </Button>
          <Button size="md" kind="primary" onClick={() => void navigate({ to: '/settings/accounts' })}>
            <Plus size={15} /> Add provider
          </Button>
        </div>
      </StickyHeader>

      {results && <TestResults results={results} onClose={() => setResults(null)} />}

      {overview.isError && (
        <Panel className="px-[18px] py-4 text-sm text-dev">Could not read providers: {overview.error.message}</Panel>
      )}
      {!d && overview.isLoading && <Panel className="px-[18px] py-6 text-sm text-ink-3">Reading providers…</Panel>}

      {d && (
        <>
          <Panel>
            <PanelHeader
              title="Live routing"
              sub={
                <span className="font-mono">
                  last {windowMin === 60 ? '60 minutes' : '24 hours'} · apps → agents → router → providers
                </span>
              }
              actions={
                <>
                  <Legend />
                  <fieldset aria-label="Window" className="m-0 flex gap-px rounded-lg border-0 bg-sunken p-[2px]">
                    {[
                      [60, '1 h'],
                      [1440, '24 h'],
                    ].map(([m, l]) => (
                      <button
                        key={m}
                        type="button"
                        aria-pressed={windowMin === m}
                        onClick={() => setWindowMin(m as number)}
                        className={cx(
                          'rounded-md px-2 py-0.5 text-xs font-medium',
                          windowMin === m
                            ? 'border border-border bg-surface text-ink'
                            : 'border border-transparent text-ink-2',
                        )}
                      >
                        {l}
                      </button>
                    ))}
                  </fieldset>
                </>
              }
            />
            <div className="px-[18px] pb-[18px]">
              <RoutingFlow data={d} />
            </div>
          </Panel>

          <div
            className="grid grid-cols-1 gap-3 md:grid-cols-2 lg:grid-cols-3 min-[1400px]:grid-cols-4"
            data-testid="provider-cards"
          >
            {d.providers.map((p) => (
              <ProviderCardView
                key={p.id}
                p={p}
                onToggle={(on) => p.accountId && pause.mutate({ id: p.accountId, paused: !on })}
              />
            ))}
          </div>

          <FreeLocalPanel />

          <div className="grid grid-cols-1 items-start gap-5 xl:grid-cols-[minmax(0,1fr)_380px]">
            <LiveRequests rows={d.requests} live={d.live} />
            <div className="xl:sticky xl:top-[calc(var(--sticky-h,0px)_+_12px)]">
              <HealthGrid providers={d.providers} />
            </div>
          </div>
        </>
      )}
    </div>
  );
}

function Legend() {
  return (
    <div className="flex items-center gap-3 text-xs text-ink-2">
      {(['healthy', 'cooling', 'down', 'standby'] as const).map((s) => (
        <span key={s} className="flex items-center gap-1.5">
          <span className={cx('h-[3px] w-3.5 rounded-full', STATUS_DOT[s].bg)} />
          {s}
        </span>
      ))}
      <span className="flex items-center gap-1.5" title="A call running now, moving toward its provider">
        <svg width={22} height={6} aria-hidden className="text-qa">
          <line x1={1} y1={3} x2={21} y2={3} stroke="currentColor" strokeWidth={1.5} strokeOpacity={0.4} />
          <line
            x1={1}
            y1={3}
            x2={21}
            y2={3}
            pathLength={100}
            stroke="currentColor"
            strokeWidth={2.5}
            strokeLinecap="round"
            strokeDasharray="30 82"
            className="sw-comet"
          />
        </svg>
        running now
      </span>
    </div>
  );
}

function TestResults({
  results,
  onClose,
}: {
  results: { id: string; label: string; status: string; line: string }[];
  onClose: () => void;
}) {
  const icon = (s: string) =>
    s === 'ok' ? (
      <CircleCheck size={14} className="text-qa" />
    ) : s === 'fail' ? (
      <CircleX size={14} className="text-dev" />
    ) : (
      <TriangleAlert size={14} className="text-research" />
    );
  return (
    <Panel>
      <PanelHeader
        title="Test all"
        count={`${results.length} checks`}
        actions={
          <>
            <Link to="/startup" className="text-sm text-plan no-underline hover:underline">
              Full startup check →
            </Link>
            <button type="button" aria-label="Close" onClick={onClose} className="text-ink-3 hover:text-ink">
              <X size={15} />
            </button>
          </>
        }
        divider
      />
      <ul
        className="m-0 flex list-none flex-col gap-1 bg-sunken px-[18px] py-3 font-mono text-sm"
        data-testid="test-results"
      >
        {results.map((r) => (
          <li key={r.id} className="flex items-center gap-2 text-ink-2">
            {icon(r.status)}
            <span className="truncate">{r.line}</span>
          </li>
        ))}
      </ul>
    </Panel>
  );
}

function Stat({ value, label, tone }: { value: string; label: string; tone?: string }) {
  return (
    <div className="flex min-w-0 flex-col gap-0.5 rounded-md bg-sunken px-2 py-1.5">
      <span className={cx('truncate font-mono text-base font-semibold', tone ?? 'text-ink')}>{value}</span>
      <span className="truncate text-2xs text-ink-3">{label}</span>
    </div>
  );
}

function ProviderCardView({ p, onToggle }: { p: ProviderCard; onToggle: (on: boolean) => void }) {
  const s = statusOf(p);
  const nc = p.status === 'not-connected';
  return (
    <section
      className={cx(
        // Hairline: 1px at reduced contrast so a grid of cards reads as one surface, not boxed-in tiles.
        'flex min-w-0 flex-col gap-2.5 rounded-xl border bg-surface p-3.5',
        nc ? 'border-dev/45' : 'border-border/70',
      )}
      data-testid={`provider-card-${p.id}`}
      aria-label={p.name}
    >
      <div className="flex items-start gap-3">
        <ProviderBadge p={p} size={34} />
        <div className="min-w-0 flex-1">
          <div className="truncate text-lg font-semibold text-ink">{p.name}</div>
          <div className="truncate text-xs text-ink-3">{p.kindLabel}</div>
        </div>
        {p.canToggle ? (
          <Switch checked={p.enabled} onChange={onToggle} label={`${p.name} on`} />
        ) : (
          <span title={nc ? 'Sign in under Settings › Harnesses' : 'Not available yet'}>
            <Switch checked={false} onChange={() => {}} label={`${p.name} on`} />
          </span>
        )}
      </div>
      <div className="flex items-center justify-between gap-2">
        <span className={cx('flex min-w-0 items-center gap-1.5 truncate text-sm font-semibold', STATUS_DOT[s].text)}>
          <span className={cx('size-1.5 shrink-0 rounded-full', STATUS_DOT[s].bg)} />
          {p.statusText}
        </span>
        <span className="shrink-0 font-mono text-2xs text-ink-3">
          {p.priority != null ? `priority ${p.priority}` : nc ? 'not set up' : p.accountId ? 'priority —' : 'off'}
        </span>
      </div>
      {!p.accountId && p.status === 'off' && p.id.startsWith('cli:') ? (
        <p className="m-0 text-sm leading-[18px] text-ink-3">
          {p.statusText.includes('Harnesses')
            ? 'Installed on this machine. Shipwright can run it once a login is added in Settings › Harnesses.'
            : 'Installed on this machine. Shipwright has no connector for it yet, so the router never sends it work.'}
        </p>
      ) : (
        <div className="grid grid-cols-[1fr_1fr_1.3fr] gap-1.5">
          <Stat value={fmtSec(p.firstTokenMs)} label="first token" />
          <Stat value={fmtPct(p.errorPct)} label="errors" tone={(p.errorPct ?? 0) >= 5 ? 'text-research' : undefined} />
          <Stat value={p.requestsToday.toLocaleString()} label="requests today" />
        </div>
      )}
      {p.meter && (
        <div className="flex flex-col gap-1.5">
          <div className="flex items-center justify-between gap-2 text-xs">
            <span className="truncate text-ink-2">{p.meter.label}</span>
            <span className="shrink-0 font-mono font-semibold text-ink">{p.meter.right}</span>
          </div>
          <Meter pct={p.meter.pct} tone={p.meter.pct >= 75 ? 'auto' : nc ? 'dev' : undefined} />
        </div>
      )}
      {p.models.length > 0 && (
        <div className="flex flex-wrap gap-1.5">
          {p.models.slice(0, 3).map((m) => (
            <Tag key={m}>{m}</Tag>
          ))}
        </div>
      )}
    </section>
  );
}

const TONE_TEXT: Record<RequestRow['result']['tone'], { text: string; dot: string }> = {
  qa: { text: 'text-qa', dot: 'bg-qa' },
  research: { text: 'text-research', dot: 'bg-research' },
  dev: { text: 'text-dev', dot: 'bg-dev' },
  plan: { text: 'text-plan', dot: 'bg-plan' },
  neutral: { text: 'text-ink-2', dot: 'bg-ink-3' },
};

const COLS =
  'grid grid-cols-[64px_minmax(0,0.9fr)_minmax(0,1.3fr)_minmax(0,0.9fr)_minmax(0,1.1fr)_52px_minmax(0,1.2fr)] gap-3';

function LiveRequests({ rows, live }: { rows: ProvidersOverview['requests']; live: number }) {
  return (
    <Panel>
      <PanelHeader
        title="Live requests"
        actions={
          <Pill tone={live ? 'qa' : 'neutral'} dot>
            {live ? 'streaming' : 'idle'}
          </Pill>
        }
      />
      {/* Scrolls on its own with the column heads pinned, so a long log never pushes the page. */}
      <div className="max-h-[520px] overflow-auto" data-testid="live-requests-scroll">
        <div className="min-w-[720px]">
          <div
            className={cx(
              COLS,
              'sticky top-0 z-[1] border-y border-border bg-bg/95 px-[18px] py-2 text-xs font-medium text-ink-3 backdrop-blur',
            )}
          >
            <span>Time</span>
            <span>App</span>
            <span>Agent</span>
            <span>Model</span>
            <span>Provider</span>
            <span>Tokens</span>
            <span>Result</span>
          </div>
          {rows.length === 0 && <div className="px-[18px] py-6 text-sm text-ink-3">No requests yet.</div>}
          {rows.map((r) => (
            <div
              key={r.id}
              className={cx(
                COLS,
                'items-center border-b border-border px-[18px] py-2.5 text-md last:border-b-0',
                r.result.tone === 'dev' && 'bg-dev-tint',
              )}
              data-testid="request-row"
            >
              <span className="font-mono text-sm text-ink-3">{clock(r.at)}</span>
              <span className="flex min-w-0 items-center gap-2 text-ink">
                <span className="size-2 shrink-0 rounded-full" style={{ background: appTone(r.appColor).fg }} />
                <span className="truncate">{r.appName ?? 'Shipwright'}</span>
              </span>
              <span className="flex min-w-0 items-center gap-2 text-ink">
                <Avatar team={r.team} size={26} />
                <span className="truncate">{r.agent}</span>
              </span>
              <span className={cx('truncate', r.claude ? 'text-claude' : 'text-ink-2')}>{r.model}</span>
              <span className="truncate text-ink-2">{r.provider}</span>
              <span className="font-mono text-sm text-ink">{r.tokens == null ? '—' : fmtTokens(r.tokens)}</span>
              <span className={cx('flex min-w-0 items-center gap-1.5 text-sm', TONE_TEXT[r.result.tone].text)}>
                <span className={cx('size-1.5 shrink-0 rounded-full', TONE_TEXT[r.result.tone].dot)} />
                <span className="line-clamp-2">{r.result.text}</span>
              </span>
            </div>
          ))}
        </div>
      </div>
    </Panel>
  );
}

function HealthGrid({ providers }: { providers: ProviderCard[] }) {
  const rows = providers.filter((p) => p.accountId || p.status === 'not-connected');
  return (
    <Panel>
      <PanelHeader title="Health · last 24 hours" divider />
      <div className="flex flex-col gap-2.5 px-[18px] py-4" data-testid="health-grid">
        {rows.map((p) => (
          <div key={p.id} className="grid grid-cols-[104px_minmax(0,1fr)] items-center gap-3">
            <span className="truncate text-sm text-ink-2">{p.name}</span>
            <div className="flex gap-[3px]">
              {p.hours.map((h, i) => (
                // biome-ignore lint/suspicious/noArrayIndexKey: one cell per hour, fixed order
                <span key={i} title={`${23 - i} h ago · ${h}`} className={cx('h-3.5 flex-1 rounded-xs', CELL[h])} />
              ))}
            </div>
          </div>
        ))}
        <div className="grid grid-cols-[104px_minmax(0,1fr)] gap-3">
          <span />
          <div className="flex justify-between text-2xs text-ink-3">
            <span>24 h ago</span>
            <span>12 h</span>
            <span>now</span>
          </div>
        </div>
      </div>
    </Panel>
  );
}
