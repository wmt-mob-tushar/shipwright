/**
 * Ideas radar panels fed by the zero-token collection (main/radar-sources): the source registry with status,
 * counts, last fetch, switches, keys and "Fetch now"; analytics (run status, top clusters with their score
 * breakdown, breakout apps with rank changes, trending searches); and each idea's evidence (sub-score bars,
 * sources and App Store competitors with links). Data: `radar.sources`, `radar.run`, `radar.fetchNow`.
 */
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { inferRouterOutputs } from '@trpc/server';
import { ExternalLink, KeyRound, RefreshCw } from 'lucide-react';
import { type ReactNode, useState } from 'react';
import { toast } from 'sonner';
import { Button, inputCls, Pill, Switch } from '../../components/ui';
import { cx, fmtAgo } from '../../lib/format';
import { type AppRouter, useTRPC } from '../../lib/trpc';

type Out = inferRouterOutputs<AppRouter>;
type Run = NonNullable<Out['radar']['run']>;
type Idea = Run['ideas'][number];
type Cluster = NonNullable<Run['analysis']>['clusters'][number];
type Sub = NonNullable<Idea['sub']>;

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

/** Sub-scores in the order and words the screen shows them; weights as in main/radar-sources/analyze. */
export const SUB_SCORES: { key: keyof Sub; label: string; weight: number; hint: string }[] = [
  { key: 'demand', label: 'Demand', weight: 0.3, hint: 'mentions, upvotes and comments, more sources count more' },
  { key: 'pain', label: 'Pain', weight: 0.2, hint: 'share of items that complain or ask for an app' },
  { key: 'competition', label: 'Open market', weight: 0.2, hint: '10 = few strong apps in App Store search' },
  { key: 'momentum', label: 'Momentum', weight: 0.1, hint: 'launches, repos, videos, trending searches, breakouts' },
  { key: 'recency', label: 'Fresh', weight: 0.1, hint: 'how recent the items are (7-day half-life)' },
  { key: 'monetization', label: 'Will pay', weight: 0.1, hint: '"would pay", subscriptions, paid competitors' },
];

const STATE_PILL: Record<string, { tone: Parameters<typeof Pill>[0]['tone']; text: string }> = {
  ok: { tone: 'qa', text: 'ok' },
  partial: { tone: 'research', text: 'partly failed' },
  error: { tone: 'dev', text: 'failed' },
  'needs-key': { tone: 'research', text: 'needs a key' },
  unavailable: { tone: 'neutral', text: 'not available' },
  off: { tone: 'neutral', text: 'off' },
  never: { tone: 'outline', text: 'not fetched yet' },
};

const barTone = (n: number) => (n >= 7 ? 'bg-qa' : n >= 4 ? 'bg-research' : 'bg-ink-3');

function Box({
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
      <header className="flex flex-wrap items-center gap-2 border-border border-b px-4 py-3">
        <div className="min-w-0 flex-1 font-semibold text-base text-ink">{title}</div>
        {aside}
      </header>
      {children}
    </section>
  );
}

function ExtLink({ href, children, className }: { href: string; children: ReactNode; className?: string }) {
  return (
    <a
      href={href}
      target="_blank"
      rel="noreferrer"
      className={cx('inline-flex min-w-0 items-center gap-1 no-underline hover:underline', className)}
    >
      {children}
      <ExternalLink size={10} className="shrink-0 text-ink-3" />
    </a>
  );
}

/** Six labelled 0-10 bars; a sub-score that could not be measured says so. */
export function SubScoreBars({ sub, compact }: { sub: Sub; compact?: boolean }) {
  return (
    <div
      data-testid="radar-subscores"
      className={cx('grid gap-x-4 gap-y-1.5', compact ? 'grid-cols-3' : 'grid-cols-2 @min-[700px]:grid-cols-3')}
    >
      {SUB_SCORES.map(({ key, label, weight, hint }) => {
        const v = sub[key];
        return (
          <div key={key} className="flex min-w-0 flex-col gap-1" title={`${hint} · weight ${weight * 100}%`}>
            <div className="flex items-baseline justify-between gap-2 text-xs">
              <span className="truncate text-ink-3">{label}</span>
              <span className="font-semibold text-ink tabular-nums">{v === null ? 'n/a' : v}</span>
            </div>
            <div className="h-1 w-full rounded-xs bg-sunken">
              {v !== null && <div className={cx('h-1 rounded-xs', barTone(v))} style={{ width: `${v * 10}%` }} />}
            </div>
          </div>
        );
      })}
    </div>
  );
}

/** Under an idea card: computed score breakdown, the posts behind it and the apps already serving it. */
export function IdeaEvidence({ idea, label }: { idea: Idea; label: (source: string) => string }) {
  const [more, setMore] = useState(false);
  if (!idea.sub && !idea.sources.length && !idea.competitors.length) return null;
  const sources = more ? idea.sources : idea.sources.slice(0, 3);
  return (
    <div className="flex flex-col gap-2.5" data-testid="radar-idea-evidence">
      {idea.sub && (
        <div className="flex flex-col gap-1.5">
          <div className="text-2xs text-ink-3">
            Opportunity score from cluster{idea.clusters.length > 1 ? 's' : ''} {idea.clusters.join(', ')} (weighted:
            demand 30%, pain 20%, open market 20%, momentum, fresh, will pay 10% each)
          </div>
          <SubScoreBars sub={idea.sub} />
        </div>
      )}
      {sources.length > 0 && (
        <div className="flex flex-col gap-1 text-xs">
          <span className="text-ink-3">Evidence</span>
          {sources.map((s) => (
            <div key={s.url + s.title} className="flex min-w-0 items-center gap-2">
              <span className="shrink-0 text-ink-3">{label(s.source)}</span>
              <ExtLink href={s.url} className="truncate text-ink-2">
                <span className="truncate">{s.title}</span>
              </ExtLink>
              <span className="ml-auto shrink-0 text-ink-3 tabular-nums">
                {s.score > 0 ? `${s.score}↑` : ''} {s.comments > 0 ? `${s.comments} comments` : ''}
              </span>
            </div>
          ))}
          {idea.sources.length > 3 && (
            <button
              type="button"
              className="self-start text-ink-3 text-xs hover:text-ink"
              onClick={() => setMore((v) => !v)}
            >
              {more ? 'Show less' : `Show all ${idea.sources.length}`}
            </button>
          )}
        </div>
      )}
      {idea.competitors.length > 0 && (
        <div className="flex flex-col gap-1 text-xs" data-testid="radar-competitors">
          <span className="text-ink-3">Competitors on the App Store</span>
          <div className="flex flex-wrap gap-1.5">
            {idea.competitors.map((c) => (
              <ExtLink
                key={c.url}
                href={c.url}
                className="rounded-sm border border-border px-1.5 py-0.5 text-ink-2 hover:border-border-strong"
              >
                <span className="max-w-[180px] truncate">{c.name}</span>
                <span className="text-ink-3 tabular-nums">
                  {c.rating != null ? `${c.rating}★` : ''} {c.ratings.toLocaleString()} ·{' '}
                  {c.price > 0 ? `$${c.price}` : 'free'}
                </span>
              </ExtLink>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

/** The registry: switch, status, items, last fetch, 14-day history, keys and "Fetch now" per source. */
export function RadarSourcesPanel({ busy }: { busy: boolean }) {
  const trpc = useTRPC();
  const qc = useQueryClient();
  const { data: sources } = useQuery(trpc.radar.sources.queryOptions(undefined, { refetchInterval: 15_000 }));
  const inv = () => void qc.invalidateQueries({ queryKey: trpc.radar.pathKey() });
  const setConfig = useMutation(
    trpc.radar.setConfig.mutationOptions({ onSettled: inv, onError: (e) => toast.error(e.message) }),
  );
  const fetchNow = useMutation(
    trpc.radar.fetchNow.mutationOptions({
      onSuccess: () => toast.success('Fetching sources (no tokens); results show in a minute'),
      onError: (e) => toast.error(e.message),
      onSettled: inv,
    }),
  );
  const saveKey = useMutation(
    trpc.secrets.save.mutationOptions({
      onSuccess: () => toast.success('Key saved to the keychain'),
      onError: (e) => toast.error(e.message),
      onSettled: inv,
    }),
  );
  const [keyFor, setKeyFor] = useState<string | null>(null);
  const [keyVal, setKeyVal] = useState('');
  if (!sources) return null;
  const on = sources.filter((s) => s.on).length;
  return (
    <Box
      testId="radar-sources"
      title="Sources"
      aside={
        <>
          <span className="text-ink-3 text-xs">
            {on} of {sources.length} on
          </span>
          <Button
            size="sm"
            disabled={busy || fetchNow.isPending}
            onClick={() => fetchNow.mutate({})}
            title="Read every source that is on; no tokens"
          >
            <RefreshCw size={12} /> Fetch now
          </Button>
        </>
      }
    >
      {sources.map((s) => {
        const pill = STATE_PILL[s.state] ?? STATE_PILL.never!;
        const peak = Math.max(1, ...s.history.map((h) => h.items));
        const missing = s.keys.filter((k) => !k.stored);
        return (
          <div
            key={s.id}
            data-testid={`radar-source-${s.id}`}
            className="flex flex-col gap-1 border-border border-b px-4 py-2.5 last:border-b-0"
          >
            <div className="flex items-center gap-2.5">
              <span className={cx('size-2 shrink-0 rounded-full', TONE_BG[s.tone] ?? 'bg-ink-3')} />
              {/* The name never breaks; in a narrow rail the status pill wraps under it instead. */}
              <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-2 gap-y-1">
                {s.url ? (
                  <ExtLink href={s.url} className="whitespace-nowrap text-ink text-sm">
                    {s.label}
                  </ExtLink>
                ) : (
                  <span className="whitespace-nowrap text-ink text-sm">{s.label}</span>
                )}
                <Pill tone={pill.tone}>{pill.text}</Pill>
              </div>
              {s.available && (
                <button
                  type="button"
                  aria-label={`Fetch ${s.label} now`}
                  title="Fetch this source now (no tokens)"
                  disabled={busy || fetchNow.isPending || !s.on || missing.length > 0}
                  onClick={() => fetchNow.mutate({ id: s.id })}
                  className="rounded p-1 text-ink-3 hover:bg-sunken hover:text-ink disabled:opacity-40"
                >
                  <RefreshCw size={12} />
                </button>
              )}
              <Switch
                label={s.label}
                checked={s.on}
                onChange={(v) => (s.available ? setConfig.mutate({ source: { id: s.id, on: v } }) : undefined)}
              />
            </div>
            <div className="flex items-center gap-3 pl-[18px] text-ink-3 text-xs">
              <span className="min-w-0 flex-1 truncate" title={s.note}>
                {s.available ? s.note : s.reason}
              </span>
              {s.history.length > 1 && (
                <span className="flex h-3 shrink-0 items-end gap-px" title="Items per day, last 14 collections">
                  {s.history.map((h) => (
                    <span
                      key={h.day}
                      className={cx('w-[3px] rounded-[1px]', TONE_BG[s.tone] ?? 'bg-ink-3')}
                      style={{ height: `${Math.max(1, (h.items / peak) * 12)}px`, opacity: h.items ? 1 : 0.25 }}
                    />
                  ))}
                </span>
              )}
              {s.available && (
                <span className="shrink-0 tabular-nums">
                  {s.items} items{s.lastFetch ? ` · ${fmtAgo(s.lastFetch)} ago` : ''}
                </span>
              )}
            </div>
            {s.errors.length > 0 && s.state !== 'needs-key' && (
              <div className="pl-[18px] text-dev text-xs" title={s.errors.join('\n')}>
                {s.errors[0]}
                {s.errors.length > 1 ? ` (+${s.errors.length - 1} more)` : ''}
              </div>
            )}
            {missing.length > 0 && s.available && (
              <div className="flex flex-col gap-1.5 pl-[18px] text-xs">
                <span className="text-ink-3">{s.reason}</span>
                {keyFor === null || !missing.some((k) => k.name === keyFor) ? (
                  <div className="flex flex-wrap gap-1.5">
                    {missing.map((k) => (
                      <Button key={k.name} size="sm" kind="ghost" onClick={() => setKeyFor(k.name)}>
                        <KeyRound size={12} /> Add {k.name}
                      </Button>
                    ))}
                  </div>
                ) : (
                  <form
                    className="flex gap-1.5"
                    onSubmit={(e) => {
                      e.preventDefault();
                      if (!keyVal.trim()) return;
                      saveKey.mutate({ name: keyFor, value: keyVal });
                      setKeyVal('');
                      setKeyFor(null);
                    }}
                  >
                    <input
                      type="password"
                      aria-label={keyFor}
                      placeholder={keyFor}
                      value={keyVal}
                      onChange={(e) => setKeyVal(e.target.value)}
                      className={cx(inputCls, 'h-7 min-w-0 flex-1 font-mono text-xs')}
                    />
                    <Button size="sm" kind="primary" type="submit">
                      Save
                    </Button>
                    <Button size="sm" kind="ghost" onClick={() => setKeyFor(null)}>
                      Cancel
                    </Button>
                  </form>
                )}
              </div>
            )}
          </div>
        );
      })}
    </Box>
  );
}

function ClusterRow({ c, label }: { c: Cluster; label: (s: string) => string }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="border-border border-b last:border-b-0" data-testid="radar-cluster">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className="flex w-full items-center gap-3 px-4 py-2 text-left hover:bg-sunken"
        aria-expanded={open}
      >
        <span className="w-7 shrink-0 font-mono text-ink-3 text-xs">{c.id}</span>
        <span className="min-w-0 flex-1 truncate text-ink text-sm">{c.label}</span>
        <span className="hidden shrink-0 text-ink-3 text-xs @min-[700px]:inline">
          {Object.entries(c.sources)
            .map(([s, n]) => `${label(s)} ${n}`)
            .join(' · ')}
        </span>
        <span className="w-14 shrink-0 text-right text-ink-3 text-xs tabular-nums">{c.size} items</span>
        <span className="flex w-24 shrink-0 items-center gap-1.5">
          <span className="h-1.5 flex-1 rounded-xs bg-sunken">
            <span className={cx('block h-1.5 rounded-xs', barTone(c.score))} style={{ width: `${c.score * 10}%` }} />
          </span>
          <span className="w-7 text-right font-semibold text-ink text-xs tabular-nums">{c.score}</span>
        </span>
      </button>
      {open && (
        <div className="flex flex-col gap-2.5 bg-sunken/40 px-4 pt-1 pb-3 text-xs">
          <SubScoreBars sub={c.sub} compact />
          <div className="flex flex-col gap-1">
            {c.items.map((i) => (
              <div key={i.url + i.title} className="flex min-w-0 items-center gap-2">
                <span className="shrink-0 text-ink-3">{label(i.source)}</span>
                <ExtLink href={i.url} className="truncate text-ink-2">
                  <span className="truncate">{i.title}</span>
                </ExtLink>
                <span className="ml-auto shrink-0 text-ink-3 tabular-nums">{i.score > 0 ? `${i.score}↑` : ''}</span>
              </div>
            ))}
          </div>
          {c.competitors.length > 0 && (
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="text-ink-3">App Store “{c.searchTerm}”:</span>
              {c.competitors.slice(0, 5).map((x) => (
                <ExtLink key={x.url} href={x.url} className="text-ink-2">
                  {x.name} {x.rating != null ? `${x.rating}★` : ''}
                </ExtLink>
              ))}
            </div>
          )}
          {c.momentum.length > 0 && (
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="text-ink-3">Momentum:</span>
              {c.momentum.map((m) => (
                <ExtLink key={m.url + m.title} href={m.url} className="text-ink-2">
                  {m.title}
                </ExtLink>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

const PHASE: Record<string, string> = {
  collecting: 'Collecting sources (no tokens)…',
  collected: 'Sources collected; the Scout has not run on them',
  scouting: 'The Scout is writing ideas from the digest…',
  done: 'Done',
  failed: 'Failed',
};

/** Run status and the collection's analytics: clusters with their scores, breakout apps, trending searches. */
export function RadarAnalytics({ run, label }: { run: Run; label: (source: string) => string }) {
  const [all, setAll] = useState(false);
  const a = run.analysis;
  const st = run.status;
  if (!a && !st) return null;
  const clusters = a ? (all ? a.clusters : a.clusters.slice(0, 8)) : [];
  return (
    <div className="flex flex-col gap-4" data-testid="radar-analytics">
      {st && (
        <div
          data-testid="radar-run-status"
          className={cx(
            'flex flex-wrap items-center gap-x-3 gap-y-1 rounded-xl border px-4 py-2.5 text-sm',
            st.phase === 'failed' ? 'border-dev-line bg-dev-soft text-ink' : 'border-border bg-surface text-ink-2',
          )}
        >
          <span className="font-semibold text-ink">{PHASE[st.phase] ?? st.phase}</span>
          {st.attempts.length > 0 && (
            <span className="text-ink-3 text-xs">
              {st.attempts.length} Scout attempt{st.attempts.length > 1 ? 's' : ''}
            </span>
          )}
          {a && (
            <span className="text-ink-3 text-xs">
              {a.total.toLocaleString()} items from {a.sources.filter((s) => s.items > 0).length} sources ·{' '}
              {fmtAgo(a.generatedAt)} ago
            </span>
          )}
          {st.reason && <span className="w-full text-xs">{st.reason}</span>}
          {run.sourcesNote && <span className="w-full text-ink-3 text-xs">Scout: {run.sourcesNote}</span>}
        </div>
      )}
      {a && a.clusters.length > 0 && (
        <Box
          testId="radar-clusters"
          title={
            <>
              Pain clusters{' '}
              <span className="font-normal text-ink-3 text-xs">
                {a.clusters.length} · scored 0-10, click for the breakdown
              </span>
            </>
          }
        >
          {clusters.map((c) => (
            <ClusterRow key={c.id} c={c} label={label} />
          ))}
          {a.clusters.length > 8 && (
            <button
              type="button"
              className="w-full px-4 py-2 text-left text-ink-3 text-xs hover:text-ink"
              onClick={() => setAll((v) => !v)}
            >
              {all ? 'Show the top 8' : `Show all ${a.clusters.length}`}
            </button>
          )}
        </Box>
      )}
      {a && (
        <div className="grid grid-cols-1 gap-4 @min-[1100px]:grid-cols-2">
          <Box
            testId="radar-breakouts"
            title={
              <>
                Climbing the charts <span className="font-normal text-ink-3 text-xs">rank change over 7 days</span>
              </>
            }
          >
            {a.breakout.length === 0 ? (
              <div className="px-4 py-3 text-ink-3 text-xs">
                {a.chartDays === 0
                  ? 'Breakouts need two days of chart snapshots: today’s ranks are saved, the comparison starts with the next collection.'
                  : 'No app climbed 10+ places or entered a top 25 this week.'}
              </div>
            ) : (
              a.breakout.slice(0, 10).map((b) => (
                <div
                  key={b.chart + b.appId}
                  className="flex items-center gap-3 border-border border-b px-4 py-2 text-xs last:border-b-0"
                >
                  <span
                    className={cx(
                      'w-12 shrink-0 font-semibold tabular-nums',
                      b.prevRank === null ? 'text-plan' : 'text-qa',
                    )}
                  >
                    {b.prevRank === null ? 'new' : `▲${b.delta}`}
                  </span>
                  <ExtLink href={b.url} className="min-w-0 flex-1 truncate text-ink text-sm">
                    <span className="truncate">{b.name}</span>
                  </ExtLink>
                  <span className="shrink-0 text-ink-3 tabular-nums">
                    #{b.rank}
                    {b.prevRank !== null ? ` (was #${b.prevRank})` : ''} · {b.chart}
                  </span>
                </div>
              ))
            )}
          </Box>
          <Box title="Trending searches today" testId="radar-trends">
            {a.trends.length === 0 ? (
              <div className="px-4 py-3 text-ink-3 text-xs">Google Trends was off or returned nothing.</div>
            ) : (
              <div className="flex flex-wrap gap-1.5 px-4 py-3">
                {a.trends.map((t) => (
                  <ExtLink
                    key={t.url}
                    href={t.url}
                    className="rounded-sm border border-border px-1.5 py-0.5 text-ink-2 text-xs"
                  >
                    {t.title}
                    <span className="text-ink-3">
                      {t.geo} {t.traffic ? `${t.traffic.toLocaleString()}+` : ''}
                    </span>
                  </ExtLink>
                ))}
              </div>
            )}
          </Box>
        </div>
      )}
    </div>
  );
}
