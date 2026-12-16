/**
 * 11 Ideas radar (Pencil K1SGN): what the Scout run wrote to <SHIPWRIGHT_HOME>/radar/<date>/ideas.json — posts
 * read, pain clusters, scored ideas with their source links, trending themes and breakout apps. Nothing is shown
 * that a run did not write. The schedule (days, time, zone) is off until turned on: each run spends tokens.
 * Sources come from the registry in main/radar.ts, so a new source shows up here without screen changes.
 * Data: `radar.*`.
 */
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { CalendarClock, ExternalLink, Play, Radar as RadarIcon } from 'lucide-react';
import { type ReactNode, useMemo, useState } from 'react';
import { toast } from 'sonner';
import { StickyHeader } from '../components/StickyHeader';
import { Avatar, Button, inputCls, Kpi, Select, Switch } from '../components/ui';
import { cx, fmtAgo } from '../lib/format';
import { useTRPC } from '../lib/trpc';
import { IdeaEvidence, RadarAnalytics, RadarSourcesPanel } from './radar/RadarPanels';

/** Source tone (from the registry) → dot / bar colour. Unknown sources fall back to ink-3. */
const TONE_BG: Record<string, string> = {
  dev: 'bg-dev',
  research: 'bg-research',
  plan: 'bg-plan',
  qa: 'bg-qa',
  backend: 'bg-backend',
  mkt: 'bg-mkt',
  claude: 'bg-claude',
  ink: 'bg-ink-3',
};
const FACTORS = [
  ['pain', 'Pain'],
  ['frequency', 'Frequency'],
  ['willPay', 'Will pay'],
  ['competition', 'Open market'],
  ['buildSize', 'Small build'],
] as const;
const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'] as const;
const WEEKDAYS = [1, 2, 3, 4, 5];
/** Shown first; ICU's own list may spell some of these the old way (Asia/Calcutta). */
const COMMON_ZONES = [
  'UTC',
  'America/Los_Angeles',
  'America/New_York',
  'Europe/London',
  'Europe/Berlin',
  'Asia/Dubai',
  'Asia/Kolkata',
  'Asia/Singapore',
  'Asia/Tokyo',
  'Australia/Sydney',
];
const EVERY_DAY = [0, 1, 2, 3, 4, 5, 6];

const scoreTone = (n: number) =>
  n >= 8 ? 'bg-qa-soft text-qa' : n >= 6 ? 'bg-research-soft text-research' : 'bg-sunken text-ink-2';
const barTone = (n: number) => (n >= 8 ? 'bg-qa' : n >= 6 ? 'bg-research' : 'bg-ink-3');

/** "Every day", "Weekdays", "Weekends" or "Mon, Wed, Fri". */
function daysLabel(days: number[]): string {
  const k = [...days].sort().join('');
  if (k === '0123456') return 'Every day';
  if (k === '12345') return 'Weekdays';
  if (k === '06') return 'Weekends';
  if (!days.length) return 'No days';
  return [...days]
    .sort()
    .map((d) => DAYS[d])
    .join(', ');
}

const localZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone;

function inFrom(iso: string): string {
  const ms = new Date(iso).getTime() - Date.now();
  if (ms <= 60_000) return 'now';
  const m = Math.round(ms / 60_000);
  if (m < 60) return `in ${m} min`;
  const h = Math.round(m / 60);
  return h < 48 ? `in ${h} h` : `in ${Math.round(h / 24)} days`;
}

function Section({
  title,
  aside,
  children,
  testId,
}: {
  title: ReactNode;
  aside?: ReactNode;
  children: ReactNode;
  testId?: string;
}) {
  return (
    <section data-testid={testId} className="shrink-0 overflow-hidden rounded-xl border border-border bg-surface">
      <header className="flex items-center gap-2 border-border border-b px-4 py-3">
        <div className="min-w-0 flex-1 font-semibold text-base text-ink">{title}</div>
        {aside}
      </header>
      {children}
    </section>
  );
}

export function IdeasRadar() {
  const trpc = useTRPC();
  const qc = useQueryClient();
  const { data } = useQuery(trpc.radar.get.queryOptions(undefined, { refetchInterval: 15_000 }));
  const [date, setDate] = useState<string | null>(null);
  const shown = date ?? data?.dates[0] ?? null;
  const { data: run } = useQuery({
    ...trpc.radar.run.queryOptions({ date: shown ?? '2000-01-01' }),
    enabled: !!shown,
  });
  const inv = () => void qc.invalidateQueries({ queryKey: trpc.radar.pathKey() });
  const setConfig = useMutation(
    trpc.radar.setConfig.mutationOptions({ onSettled: inv, onError: (e) => toast.error(e.message) }),
  );
  const runNow = useMutation(
    trpc.radar.runNow.mutationOptions({
      onSuccess: () => toast.success('The Scout is reading today’s sources'),
      onError: (e) => toast.error(e.message),
      onSettled: inv,
    }),
  );
  const zones = useMemo(() => {
    try {
      return (Intl as unknown as { supportedValuesOf?: (k: string) => string[] }).supportedValuesOf?.('timeZone') ?? [];
    } catch {
      return [];
    }
  }, []);
  if (!data) return null;
  const cfg = data.config;
  const onCount = cfg.sources.filter((s) => s.on).length;
  const label = (id: string) => cfg.sources.find((x) => x.id === id)?.label ?? id;
  const tone = (id: string) => TONE_BG[cfg.sources.find((x) => x.id === id)?.tone ?? 'ink'] ?? 'bg-ink-3';
  const zoneName = cfg.tz === 'local' ? localZone() : cfg.tz;
  const scheduleLine = cfg.enabled
    ? `${daysLabel(cfg.days)} · ${cfg.time} · ${zoneName}`
    : `Off · ${daysLabel(cfg.days)} at ${cfg.time}`;

  const header = (
    <StickyHeader className="flex flex-wrap items-end gap-3 pb-4">
      <div className="flex min-w-[260px] flex-1 flex-col gap-1">
        <h1 className="m-0 font-semibold text-ink text-xl">Ideas from {onCount} platforms</h1>
        <div className="flex flex-wrap items-center gap-2 text-ink-2 text-sm">
          {run ? (
            <>
              <span>Scout run</span>
              {data.dates.length > 1 ? (
                <Select size="xs" aria-label="Run date" value={shown ?? ''} onValue={setDate} className="font-mono">
                  {data.dates.map((d) => (
                    <option key={d} value={d}>
                      {d}
                    </option>
                  ))}
                </Select>
              ) : (
                <span className="font-mono">{run.date}</span>
              )}
            </>
          ) : null}
          <span className="w-full">
            The Scout reads complaints, launches and store charts, and scores ideas with their sources.
          </span>
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-3">
        <span
          data-testid="radar-schedule-chip"
          className={cx(
            'flex h-8 items-center gap-1.5 rounded-lg border px-2.5 text-sm',
            cfg.enabled ? 'border-qa-line bg-qa-soft text-qa-ink' : 'border-border text-ink-2',
          )}
          title="Edit the schedule in the panel on the right"
        >
          <CalendarClock size={14} />
          {scheduleLine}
          {cfg.enabled && data.nextRunAt && <span className="text-ink-3">· next {inFrom(data.nextRunAt)}</span>}
        </span>
        <Button kind="primary" size="md" disabled={!!data.running || runNow.isPending} onClick={() => runNow.mutate()}>
          <Play size={14} />{' '}
          {data.running ? (data.running.phase === 'collecting' ? 'Collecting…' : 'Scout running…') : 'Run now'}
        </Button>
      </div>
    </StickyHeader>
  );

  const toggleDay = (d: number) => {
    const next = cfg.days.includes(d as never) ? cfg.days.filter((x) => x !== d) : [...cfg.days, d];
    setConfig.mutate({ days: next });
  };

  const schedulePanel = (
    <Section
      testId="radar-schedule"
      title="Schedule"
      aside={
        <Switch label="Scheduled Scout run" checked={cfg.enabled} onChange={(v) => setConfig.mutate({ enabled: v })} />
      }
    >
      <div className="flex flex-col gap-3 px-4 py-3">
        <div className="flex flex-col gap-1.5">
          <div className="flex items-center justify-between">
            <span className="font-medium text-ink-2 text-xs">Days</span>
            <span className="flex gap-2 text-2xs">
              <button
                type="button"
                className="text-ink-3 hover:text-ink"
                onClick={() => setConfig.mutate({ days: EVERY_DAY })}
              >
                Every day
              </button>
              <button
                type="button"
                className="text-ink-3 hover:text-ink"
                onClick={() => setConfig.mutate({ days: WEEKDAYS })}
              >
                Weekdays
              </button>
            </span>
          </div>
          <fieldset className="m-0 grid grid-cols-7 gap-1 border-0 p-0" aria-label="Run days">
            {DAYS.map((d, i) => {
              const on = cfg.days.includes(i as never);
              return (
                <button
                  key={d}
                  type="button"
                  aria-pressed={on}
                  title={d}
                  onClick={() => toggleDay(i)}
                  className={cx(
                    'h-7 rounded-md border font-medium text-xs transition-colors',
                    on
                      ? 'border-ink bg-ink text-on-ink'
                      : 'border-border-strong bg-surface text-ink-2 hover:border-ink-3 hover:text-ink',
                  )}
                >
                  {d.slice(0, 2)}
                </button>
              );
            })}
          </fieldset>
        </div>
        <div className="grid grid-cols-[96px_minmax(0,1fr)] gap-2">
          <label className="flex flex-col gap-1">
            <span className="font-medium text-ink-2 text-xs">Time</span>
            <input
              type="time"
              aria-label="Run time"
              value={cfg.time}
              onChange={(e) => {
                if (/^\d{2}:\d{2}$/.test(e.target.value)) setConfig.mutate({ time: e.target.value });
              }}
              className={cx(inputCls, 'w-full font-mono')}
            />
          </label>
          <label className="flex min-w-0 flex-col gap-1">
            <span className="font-medium text-ink-2 text-xs">Time zone</span>
            <Select aria-label="Time zone" value={cfg.tz} onValue={(tz) => setConfig.mutate({ tz })}>
              <option value="local">This computer ({localZone()})</option>
              <optgroup label="Common">
                {COMMON_ZONES.map((z) => (
                  <option key={z} value={z}>
                    {z}
                  </option>
                ))}
              </optgroup>
              <optgroup label="All zones">
                {[...new Set([...zones, ...(cfg.tz === 'local' ? [] : [cfg.tz])])]
                  .filter((z) => !COMMON_ZONES.includes(z))
                  .sort()
                  .map((z) => (
                    <option key={z} value={z}>
                      {z}
                    </option>
                  ))}
              </optgroup>
            </Select>
          </label>
        </div>
        <div className="text-ink-3 text-xs" data-testid="radar-next-run">
          {!cfg.enabled
            ? 'Scheduled runs are off. Run now still works.'
            : !cfg.days.length
              ? 'Pick at least one day.'
              : data.nextRunAt
                ? `Next run ${new Date(data.nextRunAt).toLocaleString([], {
                    weekday: 'short',
                    day: 'numeric',
                    month: 'short',
                    hour: '2-digit',
                    minute: '2-digit',
                  })} (${inFrom(data.nextRunAt)}) · cap $${cfg.capUsd.toFixed(2)} a run`
                : ''}
        </div>
      </div>
    </Section>
  );

  // The source registry with status, counts, last fetch, keys and Fetch now (./radar/RadarPanels).
  const sourcesPanel = <RadarSourcesPanel busy={!!data.running} />;

  // The rail stays in view under the sticky header on wide windows and scrolls on its own.
  const railCls =
    'flex w-full min-w-0 flex-col gap-4 @min-[960px]:sticky @min-[960px]:top-[calc(var(--sticky-h,0px)_+_16px)] @min-[960px]:max-h-[calc(100vh_-_56px_-_var(--sticky-h,0px)_-_40px)] @min-[960px]:overflow-y-auto @min-[960px]:overscroll-contain';

  if (!run)
    return (
      <div className="@container flex min-w-0 flex-col gap-5">
        {header}
        <div className="grid grid-cols-1 items-start gap-4 @min-[960px]:grid-cols-[minmax(0,1fr)_300px] @min-[1200px]:grid-cols-[minmax(0,1fr)_340px]">
          <section
            data-testid="radar-empty"
            className="flex items-start gap-4 rounded-xl border border-border bg-surface p-[18px]"
          >
            <Avatar team="product" size={52} />
            <div className="flex flex-col gap-1.5">
              <div className="font-semibold text-ink">No Scout run yet</div>
              <div className="max-w-[640px] text-ink-2 text-sm">
                {data.running
                  ? `The Scout started ${fmtAgo(data.running.startedAt)} ago; ideas show here when it writes ideas.json.`
                  : 'Nothing is shown until a run reads real posts. Run it now, or set a schedule (each run spends up to its cap).'}
              </div>
            </div>
          </section>
          <aside className={railCls}>
            {schedulePanel}
            {sourcesPanel}
          </aside>
        </div>
      </div>
    );

  const days = run.daily.slice(-14);
  const total = (d: (typeof days)[number]) => Object.values(d.bySource).reduce((a, b) => a + b, 0);
  const max = Math.max(1, ...days.map(total));
  const sourceIds = [...new Set(days.flatMap((d) => Object.keys(d.bySource)))];

  return (
    <div className="@container flex min-w-0 flex-col gap-5">
      {header}
      <div className="grid grid-cols-2 gap-3 @min-[900px]:grid-cols-5" data-testid="radar-kpis">
        <Kpi label="Posts and reviews read" value={run.stats.postsRead?.toLocaleString() ?? '—'} />
        <Kpi label="Pain clusters" value={run.stats.painClusters ?? '—'} />
        <Kpi label="New ideas" value={run.ideas.length} sub="scored, with sources" />
        <Kpi
          label="Breakout apps"
          value={run.stats.breakoutApps ?? run.breakout.length}
          sub="launched in the last 60 days"
        />
        <Kpi
          label="Scout cost"
          value={data.lastCostUsd != null ? `$${data.lastCostUsd.toFixed(2)}` : '—'}
          sub={`cap $${cfg.capUsd.toFixed(2)} a run`}
        />
      </div>

      <div className="grid grid-cols-1 items-start gap-4 @min-[960px]:grid-cols-[minmax(0,1fr)_300px] @min-[1200px]:grid-cols-[minmax(0,1fr)_340px]">
        <div className="flex min-w-0 flex-col gap-4">
          {days.length > 0 && (
            <section className="rounded-xl border border-border bg-surface p-4" data-testid="radar-chart">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="font-semibold text-base text-ink">
                  Pain signals per day <span className="font-normal text-ink-3 text-xs">last {days.length} days</span>
                </div>
                <div className="flex flex-wrap gap-3 text-ink-2 text-xs">
                  {sourceIds.map((s) => (
                    <span key={s} className="flex items-center gap-1.5">
                      <span className={cx('size-2 rounded-full', tone(s))} />
                      {label(s)}
                    </span>
                  ))}
                </div>
              </div>
              <div className="mt-3 flex h-[132px] items-stretch gap-1.5">
                {days.map((d) => (
                  <div
                    key={d.day}
                    className="flex min-w-0 flex-1 flex-col items-center gap-1"
                    title={`${d.day} · ${total(d)} signals`}
                  >
                    <div className="flex w-full flex-1 flex-col justify-end">
                      <div
                        className="flex w-full flex-col-reverse overflow-hidden rounded-xs"
                        style={{ height: `${(total(d) / max) * 100}%` }}
                      >
                        {sourceIds.map((s) => (
                          <div key={s} className={tone(s)} style={{ flexGrow: d.bySource[s] ?? 0 }} />
                        ))}
                      </div>
                    </div>
                    <span className="text-2xs text-ink-3 tabular-nums">{d.day.slice(8)}</span>
                  </div>
                ))}
              </div>
            </section>
          )}

          <RadarAnalytics run={run} label={label} />

          <section className="flex flex-col gap-3" data-testid="radar-ideas">
            <div className="font-semibold text-base text-ink">
              Top ideas <span className="font-normal text-ink-3 text-xs">{run.ideas.length} from this run</span>
            </div>
            {run.ideas.length === 0 && <div className="text-ink-3 text-sm">The run wrote no ideas.</div>}
            {run.ideas.map((i) => {
              const idea = [i.title, i.summary, i.links.length ? `Sources: ${i.links.map((l) => l.url).join(' ')}` : '']
                .filter(Boolean)
                .join('\n\n')
                .slice(0, 1200);
              return (
                <article
                  key={i.title}
                  data-testid="radar-idea"
                  className="flex gap-4 rounded-xl border border-border bg-surface p-4"
                >
                  <div
                    className={cx(
                      'flex size-[60px] shrink-0 flex-col items-center justify-center rounded-lg',
                      scoreTone(i.score),
                    )}
                    title="Overall score out of 10"
                  >
                    <span className="font-semibold text-[22px] leading-none tabular-nums">{i.score.toFixed(1)}</span>
                    <span className="mt-0.5 text-2xs opacity-80">/ 10</span>
                  </div>
                  <div className="flex min-w-0 flex-1 flex-col gap-2.5">
                    <div className="flex flex-col gap-1">
                      <div className="font-semibold text-ink">{i.title}</div>
                      {i.summary && <div className="text-ink-2 text-sm">{i.summary}</div>}
                    </div>
                    {Object.keys(i.scores).length > 0 && (
                      <div className="grid grid-cols-2 gap-x-4 gap-y-1.5 @min-[700px]:grid-cols-5">
                        {FACTORS.filter(([k]) => i.scores[k] != null).map(([k, name]) => {
                          const v = Math.max(0, Math.min(10, i.scores[k] ?? 0));
                          return (
                            <div key={k} className="flex flex-col gap-1">
                              <div className="flex items-baseline justify-between text-xs">
                                <span className="text-ink-3">{name}</span>
                                <span className="font-semibold text-ink tabular-nums">{v}</span>
                              </div>
                              <div className="h-1 w-full rounded-xs bg-sunken">
                                <div className={cx('h-1 rounded-xs', barTone(v))} style={{ width: `${v * 10}%` }} />
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    )}
                    {i.signals.length > 0 && (
                      <div className="flex flex-wrap gap-1.5">
                        {i.signals.map((s) => {
                          const body = (
                            <>
                              <span className={cx('size-1.5 shrink-0 rounded-full', tone(s.source))} />
                              {label(s.source)} · {s.text}
                              {s.url && <ExternalLink size={10} className="text-ink-3" />}
                            </>
                          );
                          const cls =
                            'inline-flex items-center gap-1.5 rounded-sm border border-border px-1.5 py-0.5 text-ink-2 text-xs no-underline';
                          return s.url ? (
                            <a
                              key={`${s.source}${s.text}`}
                              href={s.url}
                              target="_blank"
                              rel="noreferrer"
                              className={cx(cls, 'hover:border-border-strong hover:text-ink')}
                            >
                              {body}
                            </a>
                          ) : (
                            <span key={`${s.source}${s.text}`} className={cls}>
                              {body}
                            </span>
                          );
                        })}
                      </div>
                    )}
                    {i.links.length > 0 && (
                      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs">
                        <span className="text-ink-3">Sources</span>
                        {i.links.map((l) => (
                          <a
                            key={l.url}
                            href={l.url}
                            target="_blank"
                            rel="noreferrer"
                            className="inline-flex items-center gap-1 text-plan no-underline hover:underline"
                          >
                            {l.label} <ExternalLink size={10} />
                          </a>
                        ))}
                      </div>
                    )}
                    {i.note && <div className="text-research text-xs">{i.note}</div>}
                    <IdeaEvidence idea={i} label={label} />
                    <div className="flex flex-wrap items-center justify-between gap-2 border-border border-t pt-2.5">
                      <span className="text-ink-3 text-xs">{i.estimate ?? ''}</span>
                      <Link
                        to="/apps/new"
                        search={{ idea }}
                        className="inline-flex items-center gap-1.5 rounded-lg border border-ink bg-ink px-[11px] py-[5px] font-medium text-on-ink text-sm no-underline hover:bg-ink/90"
                      >
                        Start research
                      </Link>
                    </div>
                  </div>
                </article>
              );
            })}
          </section>
        </div>

        <aside className={railCls}>
          {schedulePanel}
          {run.themes.length > 0 && (
            <Section title="Trending themes" aside={<span className="text-ink-3 text-xs">week over week</span>}>
              {run.themes.map((t) => (
                <div
                  key={t.name}
                  className="flex items-center justify-between gap-3 border-border border-b px-4 py-2 text-sm last:border-b-0"
                >
                  <span className="text-ink">{t.name}</span>
                  <span className={cx('tabular-nums', t.changePct >= 0 ? 'text-qa' : 'text-dev')}>
                    {t.changePct >= 0 ? '+' : ''}
                    {t.changePct}%
                  </span>
                </div>
              ))}
            </Section>
          )}
          {run.breakout.length > 0 && (
            <Section title="Breakout apps" aside={<span className="text-ink-3 text-xs">launched &lt; 60 days</span>}>
              {run.breakout.map((b) => (
                <div
                  key={b.name}
                  className="flex flex-col gap-0.5 border-border border-b px-4 py-2.5 text-xs last:border-b-0"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-semibold text-ink text-sm">{b.name}</span>
                    <span className="text-ink-3">{[b.category, b.launched].filter(Boolean).join(' · ')}</span>
                  </div>
                  <div className="text-ink-2">{[b.rank, b.rating].filter(Boolean).join(' · ')}</div>
                  {b.working && <div className="text-ink-2">Working: {b.working}</div>}
                  {b.gap && <div className="text-research">Gap: {b.gap}</div>}
                </div>
              ))}
            </Section>
          )}
          {sourcesPanel}
          <div className="flex items-center gap-2 break-all font-mono text-2xs text-ink-3">
            <RadarIcon size={12} className="shrink-0" /> {run.path}
          </div>
        </aside>
      </div>
    </div>
  );
}
