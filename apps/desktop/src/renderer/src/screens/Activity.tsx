/**
 * Activity: everything Shipwright did, as it happens — sessions, router picks/fallbacks/waits, accounts, Needs-you,
 * the session doctor, apps and (optionally) configuration saves. Filter by app, category and text; each row opens
 * its exact page. Counts per category and a 24 h histogram at the top. Data: `activity.*` (main/activityapi).
 */
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useSubscription } from '@trpc/tanstack-react-query';
import { ArrowUpRight, Search } from 'lucide-react';
import { useMemo, useState } from 'react';
import { useOpenLink } from '../components/LiveNotifications';
import { Empty, Heading, inputCls, Panel, PanelHeader, Select, Strip, StripCell } from '../components/ui';
import { cx, fmtAgo } from '../lib/format';
import { useTRPC } from '../lib/trpc';

const CATS = [
  { id: 'sessions', label: 'Sessions' },
  { id: 'routing', label: 'Routing' },
  { id: 'accounts', label: 'Accounts' },
  { id: 'needs', label: 'Needs you' },
  { id: 'doctor', label: 'Doctor' },
  { id: 'apps', label: 'Apps' },
  { id: 'config', label: 'Settings saves' },
] as const;
type Cat = (typeof CATS)[number]['id'];
const DEFAULT_CATS: Cat[] = ['sessions', 'routing', 'accounts', 'needs', 'doctor', 'apps'];

const TONE_DOT: Record<string, string> = {
  ok: 'bg-qa',
  warn: 'bg-research',
  bad: 'bg-dev',
  info: 'bg-ink-3',
};

const clock = (iso: string) =>
  new Date(iso).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit', second: '2-digit' });
const dayOf = (iso: string) =>
  new Date(iso).toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short' });

export function ActivityScreen() {
  const trpc = useTRPC();
  const qc = useQueryClient();
  const openLink = useOpenLink();
  const [appId, setAppId] = useState<string>('all');
  const [cats, setCats] = useState<Cat[]>(DEFAULT_CATS);
  const [q, setQ] = useState('');
  const { data: apps = [] } = useQuery(trpc.apps.list.queryOptions());
  const scope = appId === 'all' ? null : appId;

  const stats = useQuery(trpc.activity.stats.queryOptions({ appId: scope, hours: 24 }));
  const [limit, setLimit] = useState(100);
  const list = useQuery({
    ...trpc.activity.list.queryOptions({ appId: scope, categories: cats, q: q.trim() || undefined, limit }),
    placeholderData: (prev) => prev,
  });
  useSubscription(
    trpc.activity.onChange.subscriptionOptions(undefined, {
      onData: () => void qc.invalidateQueries({ queryKey: trpc.activity.pathKey() }),
    }),
  );

  const items: Item[] = useMemo(() => list.data?.items ?? [], [list.data]);
  const appName = (id: string | null) => (id ? (apps.find((a) => a.id === id)?.name ?? id) : null);
  const s = stats.data;
  const peak = Math.max(1, ...(s?.byHour ?? []).map((h) => h.count));
  const toggle = (c: Cat) => setCats((v) => (v.includes(c) ? v.filter((x) => x !== c) : [...v, c]));

  // Group rows by day for readable scanning.
  let lastDay = '';
  return (
    <div className="flex w-full flex-col gap-4" data-testid="activity">
      <Heading
        sticky
        title="Activity"
        sub="Sessions, router picks and fallbacks, accounts, Needs-you items and the session doctor, live. Click a row to open it."
        actions={
          <Select value={appId} onValue={setAppId} aria-label="App">
            <option value="all">All apps</option>
            {apps.map((a) => (
              <option key={a.id} value={a.id}>
                {a.name}
              </option>
            ))}
          </Select>
        }
      >
        <div className="flex flex-wrap items-center gap-2" data-testid="activity-filters">
          {CATS.map((c) => {
            const on = cats.includes(c.id);
            return (
              <button
                key={c.id}
                type="button"
                aria-pressed={on}
                onClick={() => toggle(c.id)}
                className={cx(
                  'rounded-full border px-2.5 py-1 text-xs font-medium',
                  on ? 'border-ink bg-ink text-bg' : 'border-border text-ink-2 hover:text-ink',
                )}
              >
                {c.label}
                <span className="ml-1.5 font-mono opacity-70">{s?.byCategory?.[c.id] ?? 0}</span>
              </button>
            );
          })}
          <label className="relative ml-auto w-full max-w-[260px]">
            <Search size={13} className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-ink-3" />
            <input
              value={q}
              onChange={(e) => setQ(e.target.value)}
              placeholder="Search agent, task, model, account…"
              aria-label="Search activity"
              className={cx(inputCls, 'pl-8')}
            />
          </label>
        </div>
      </Heading>

      <Strip className="grid-cols-2 md:grid-cols-6">
        <StripCell size="md" label="Sessions started" value={s?.started ?? '–'} sub="last 24 h" />
        <StripCell
          size="md"
          label="Failed"
          value={s?.failed ?? '–'}
          tone={s?.failed ? 'dev' : undefined}
          sub="last 24 h"
        />
        <StripCell
          size="md"
          label="Fallbacks"
          value={s?.fallbacks ?? '–'}
          tone={s?.fallbacks ? 'research' : undefined}
          sub="handoffs + reroutes"
        />
        <StripCell size="md" label="Router waits" value={s?.waits ?? '–'} sub="no account free" />
        <StripCell
          size="md"
          label="Needs you"
          value={s?.needs ?? '–'}
          tone={s?.needs ? 'research' : undefined}
          sub="opened"
        />
        <StripCell size="md" label="Doctor actions" value={s?.doctor ?? '–'} sub="fixed live" />
      </Strip>

      <Panel>
        <PanelHeader title="Last 24 hours" sub="events per hour · amber = problems" divider />
        <div className="flex h-[88px] items-end gap-[3px] px-[18px] pb-3 pt-3" data-testid="activity-hours">
          {(s?.byHour ?? []).map((h) => (
            <div
              key={h.hour}
              className="flex h-full min-w-0 flex-1 flex-col justify-end"
              title={`${new Date(h.hour).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })} · ${h.count} events, ${h.problems} problems`}
            >
              <div
                className="w-full rounded-t-[2px] bg-plan/70"
                style={{ height: `${((h.count - h.problems) / peak) * 100}%` }}
              />
              <div className="w-full bg-research" style={{ height: `${(h.problems / peak) * 100}%` }} />
            </div>
          ))}
        </div>
      </Panel>

      <Panel>
        {list.isLoading ? (
          <div className="px-[18px] py-6 text-sm text-ink-3">Loading…</div>
        ) : items.length === 0 ? (
          <div className="p-6">
            <Empty
              title="Nothing here yet"
              body="Start a session or an app's pipeline and every step shows up here, live."
            />
          </div>
        ) : (
          <ol className="m-0 list-none p-0" data-testid="activity-list">
            {items.map((i) => {
              const d = dayOf(i.at);
              const showDay = d !== lastDay;
              lastDay = d;
              const name = appName(i.appId);
              return (
                <li key={i.seq}>
                  {showDay && (
                    <div className="border-b border-border bg-bg px-[18px] py-1.5 text-2xs font-semibold uppercase tracking-wide text-ink-3">
                      {d}
                    </div>
                  )}
                  <button
                    type="button"
                    disabled={!i.link}
                    onClick={() => i.link && openLink(i.link)}
                    data-testid="activity-row"
                    className="group flex w-full items-start gap-3 border-b border-border px-[18px] py-2.5 text-left last:border-b-0 enabled:hover:bg-sunken/60"
                  >
                    <span className="w-[66px] shrink-0 pt-px font-mono text-2xs tabular-nums text-ink-3" title={i.at}>
                      {clock(i.at)}
                    </span>
                    <span className={cx('mt-[5px] size-2 shrink-0 rounded-full', TONE_DOT[i.tone])} />
                    <span className="min-w-0 flex-1">
                      <span className="flex flex-wrap items-center gap-x-2">
                        <span className="text-sm font-medium text-ink">{i.title}</span>
                        {name && <span className="rounded-sm bg-sunken px-1.5 py-px text-2xs text-ink-2">{name}</span>}
                        <span className="font-mono text-2xs text-ink-3">{i.type}</span>
                      </span>
                      {i.detail && <span className="mt-0.5 block truncate text-xs text-ink-2">{i.detail}</span>}
                    </span>
                    <span className="shrink-0 pt-px text-2xs text-ink-3">{fmtAgo(i.at)}</span>
                    {i.link && (
                      <ArrowUpRight size={13} className="mt-px shrink-0 text-ink-3 opacity-0 group-hover:opacity-100" />
                    )}
                  </button>
                </li>
              );
            })}
          </ol>
        )}
        {list.data?.next && limit < 500 && (
          <div className="border-t border-border px-[18px] py-2.5">
            <button
              type="button"
              onClick={() => setLimit((n) => Math.min(500, n + 100))}
              disabled={list.isFetching}
              className="text-xs font-medium text-plan hover:underline"
            >
              {list.isFetching ? 'Loading…' : 'Show older'}
            </button>
          </div>
        )}
      </Panel>
    </div>
  );
}

type Item = {
  seq: number;
  at: string;
  type: string;
  category: string;
  appId: string | null;
  subject: string | null;
  role: string | null;
  title: string;
  detail: string;
  tone: string;
  link: string | null;
};
