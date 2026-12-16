/**
 * One radar collection, zero tokens: runs the collectors that are on and available, writes the normalized items to
 * <radar>/<date>/signals.json, clusters and scores them (with App Store competitors for the biggest clusters and
 * breakout apps from the chart snapshots of earlier days) and writes <radar>/<date>/analysis.json and digest.md.
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  type BreakoutApp,
  type ChartSnapshot,
  clusterItems,
  detectBreakouts,
  type RadarCluster,
  scoreClusters,
  searchTermOf,
} from './analyze';
import { collectAppReviews } from './appreviews';
import { collectAppStoreCharts } from './appstore';
import { buildDigest } from './digest';
import { collectGithub } from './github';
import { collectGoogleNews } from './googlenews';
import { collectHackerNews } from './hackernews';
import { searchApps } from './itunes';
import { collectProductHunt } from './producthunt';
import { collectReddit } from './reddit';
import { RADAR_SOURCES } from './registry';
import { collectPlayCharts, collectSerpSearch } from './serpapi';
import { collectTrends } from './trends';
import type { CollectCtx, Collector, Http, RadarItem } from './types';
import { collectYoutube } from './youtube';

export const COLLECTORS: Record<string, Collector> = {
  reddit: collectReddit,
  hackernews: collectHackerNews,
  producthunt: collectProductHunt,
  stores: collectAppStoreCharts,
  appreviews: collectAppReviews,
  trends: collectTrends,
  github: collectGithub,
  youtube: collectYoutube,
  googlenews: collectGoogleNews,
  serp: collectSerpSearch,
  googleplay: collectPlayCharts,
};

/** How many of the biggest clusters get an App Store search for competitors (3 s apart: Apple's rate limit). */
export const COMPETITOR_SEARCHES = 8;

export type SourceState = 'ok' | 'partial' | 'error' | 'needs-key' | 'unavailable' | 'off';

export interface SourceStatus {
  id: string;
  label: string;
  state: SourceState;
  items: number;
  errors: string[];
  /** ISO time of the fetch (null = not fetched in this collection). */
  lastFetch: string | null;
}

export interface RadarAnalysis {
  date: string;
  generatedAt: string;
  total: number;
  counts: Record<string, number>;
  /** Items per source per day, last 14 collection days (oldest first). */
  daily: { day: string; bySource: Record<string, number> }[];
  clusters: RadarCluster[];
  breakout: BreakoutApp[];
  trends: { title: string; url: string; traffic: number; geo: string }[];
  sources: SourceStatus[];
  /** Days of chart snapshots the breakout detection compared against. */
  chartDays: number;
}

export interface CollectOptions {
  /** <SHIPWRIGHT_HOME>/radar */
  dir: string;
  date: string;
  /** Source ids switched on. */
  on: string[];
  http: Http;
  secret: (name: string) => string | null;
  now?: Date;
  /** Fetch only this source; the others keep what this date already has. */
  only?: string;
}

const readJson = <T>(p: string): T | null => {
  try {
    return JSON.parse(readFileSync(p, 'utf8')) as T;
  } catch {
    return null;
  }
};

interface SignalsFile {
  date: string;
  items: RadarItem[];
  sources: SourceStatus[];
}

const earlierDates = (dir: string, date: string, n: number) =>
  existsSync(dir)
    ? readdirSync(dir)
        .filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d) && d < date)
        .sort()
        .slice(-n)
    : [];

/** Reads every enabled source (in parallel; each host keeps its own pace) and records what each returned. */
export async function runCollectors(o: CollectOptions): Promise<{ items: RadarItem[]; sources: SourceStatus[] }> {
  const now = o.now ?? new Date();
  const ctx: CollectCtx = { http: o.http, now, secret: o.secret };
  const prev = o.only ? readJson<SignalsFile>(join(o.dir, o.date, 'signals.json')) : null;
  const results = await Promise.all(
    RADAR_SOURCES.map(async (def): Promise<{ status: SourceStatus; items: RadarItem[] }> => {
      const base = { id: def.id, label: def.label, items: 0, errors: [] as string[], lastFetch: null };
      const kept = () => {
        const p = prev?.sources.find((s) => s.id === def.id);
        return {
          status: p ?? { ...base, state: 'off' as const },
          items: prev?.items.filter((i) => i.source === def.id) ?? [],
        };
      };
      if (def.available === false) return { status: { ...base, state: 'unavailable', errors: [] }, items: [] };
      if (o.only && o.only !== def.id) return kept();
      if (!o.on.includes(def.id)) return { status: { ...base, state: 'off' }, items: [] };
      const missing = (def.needsKey ?? []).filter((k) => !o.secret(k));
      if (missing.length)
        return { status: { ...base, state: 'needs-key', errors: [`needs ${missing.join(' and ')}`] }, items: [] };
      const run = COLLECTORS[def.id];
      // Sources without a collector of their own (competitors) are read during the analysis.
      if (!run) return { status: { ...base, state: 'ok', lastFetch: now.toISOString() }, items: [] };
      try {
        const r = await run(ctx);
        const state: SourceState = r.errors.length === 0 ? 'ok' : r.items.length ? 'partial' : 'error';
        return {
          status: { ...base, state, items: r.items.length, errors: r.errors.slice(0, 6), lastFetch: now.toISOString() },
          items: r.items,
        };
      } catch (e) {
        return {
          status: { ...base, state: 'error', errors: [(e as Error).message], lastFetch: now.toISOString() },
          items: [],
        };
      }
    }),
  );
  // The same post can answer two queries of a source: keep it once.
  const seen = new Set<string>();
  const items = results.flatMap((r) => r.items).filter((i) => !seen.has(i.id) && !!seen.add(i.id));
  const sources = results.map((r) => r.status);
  for (const st of sources)
    if (COLLECTORS[st.id] && st.lastFetch) st.items = items.filter((i) => i.source === st.id).length;
  return { items, sources };
}

/** Collect → signals.json → analysis.json + digest.md for one date. */
export async function collect(o: CollectOptions): Promise<RadarAnalysis> {
  const now = o.now ?? new Date();
  const day = join(o.dir, o.date);
  mkdirSync(day, { recursive: true });
  const { items, sources } = await runCollectors(o);
  writeFileSync(join(day, 'signals.json'), JSON.stringify({ date: o.date, items, sources } satisfies SignalsFile));

  // Breakout apps: today's chart ranks against the snapshots of the last 7 days.
  const charts = (xs: RadarItem[]) =>
    xs
      .filter((i) => i.kind === 'chart')
      .map(({ chart, appId, rank, title, url, tags }) => ({ chart, appId, rank, title, url, tags }));
  const history: ChartSnapshot[] = earlierDates(o.dir, o.date, 8)
    .map((d) => ({ date: d, items: charts(readJson<SignalsFile>(join(o.dir, d, 'signals.json'))?.items ?? []) }))
    .filter((h) => h.items.length > 0);
  const breakout = detectBreakouts({ date: o.date, items: charts(items) }, history);

  const { clusters: raw, idf } = clusterItems(items);
  const competitors = new Map<number, { term: string; apps: RadarItem[] }>();
  const compStatus = sources.find((s) => s.id === 'competitors');
  // Searches repeat on a partial fetch; the 24 h cache answers them without a request.
  if (compStatus && o.on.includes('competitors') && compStatus.state !== 'unavailable') {
    const errors: string[] = [];
    for (const [k, c] of raw.slice(0, COMPETITOR_SEARCHES).entries()) {
      const term = searchTermOf(c);
      if (!term) continue;
      try {
        competitors.set(k, { term, apps: await searchApps(o.http, term) });
      } catch (e) {
        errors.push(`${term}: ${(e as Error).message}`);
      }
    }
    compStatus.lastFetch = now.toISOString();
    compStatus.items = [...competitors.values()].reduce((a, c) => a + c.apps.length, 0);
    compStatus.errors = errors.slice(0, 6);
    compStatus.state = errors.length === 0 ? 'ok' : competitors.size ? 'partial' : raw.length ? 'error' : 'ok';
  }
  const momentum = items.filter((i) => ['launch', 'repo', 'video', 'trend'].includes(i.kind));
  const clusters = scoreClusters(raw, { idf, momentum, breakout, competitors, now });

  const counts: Record<string, number> = {};
  for (const i of items) counts[i.source] = (counts[i.source] ?? 0) + 1;
  const daily = [
    ...earlierDates(o.dir, o.date, 13)
      .map((d) => ({ day: d, bySource: readJson<RadarAnalysis>(join(o.dir, d, 'analysis.json'))?.counts ?? null }))
      .filter((d): d is { day: string; bySource: Record<string, number> } => !!d.bySource),
    { day: o.date, bySource: counts },
  ];
  const trends = items
    .filter((i) => i.kind === 'trend')
    .sort((a, b) => b.score - a.score)
    .slice(0, 15)
    .map((t) => ({ title: t.title, url: t.url, traffic: t.score, geo: t.tags?.[0] ?? '' }));

  const analysis: RadarAnalysis = {
    date: o.date,
    generatedAt: now.toISOString(),
    total: items.length,
    counts,
    daily,
    clusters,
    breakout,
    trends,
    sources,
    chartDays: history.length,
  };
  writeFileSync(join(day, 'analysis.json'), JSON.stringify(analysis));
  writeFileSync(join(day, 'digest.md'), `${buildDigest(analysis)}\n`);
  return analysis;
}

export const readAnalysis = (dir: string, date: string): RadarAnalysis | null =>
  readJson<RadarAnalysis>(join(dir, date, 'analysis.json'));
