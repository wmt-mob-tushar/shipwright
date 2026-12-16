/**
 * App Store top charts from Apple's RSS feed generator (https://rss.marketingtools.apple.com, JSON, no key): top
 * free and top paid iPhone apps in the US, UK and India. The v2 feeds have no grossing chart and no categories;
 * those come from the opt-in "App Store reviews" source (./appreviews). Ranks are kept per day, so the analysis
 * can see apps climbing between snapshots.
 */
import { type CollectCtx, type CollectResult, gather, type RadarItem } from './types';

export const CHART_COUNTRIES = ['us', 'gb', 'in'];
export const CHART_FEEDS = ['top-free', 'top-paid'];

export const chartUrl = (country: string, feed: string, n = 100) =>
  `https://rss.marketingtools.apple.com/api/v2/${country}/apps/${feed}/${n}/apps.json`;

interface V2Result {
  id?: string;
  name?: string;
  url?: string;
  releaseDate?: string;
  artistName?: string;
  genres?: { name?: string }[];
}

export function parseChartV2(raw: unknown, chart: string): RadarItem[] {
  const results = (raw as { feed?: { results?: V2Result[] } })?.feed?.results;
  if (!Array.isArray(results)) return [];
  return results
    .filter((r) => r.id && r.name && r.url)
    .map((r, i) => ({
      id: `as:${chart}:${r.id}`,
      source: 'stores',
      kind: 'chart' as const,
      title: String(r.name),
      text: r.artistName ?? '',
      url: String(r.url),
      at: r.releaseDate ? new Date(r.releaseDate).toISOString() : null,
      score: 0,
      comments: 0,
      rank: i + 1,
      chart,
      appId: String(r.id),
      tags: (r.genres ?? []).map((g) => g.name ?? '').filter(Boolean),
    }));
}

export async function collectAppStoreCharts(ctx: CollectCtx): Promise<CollectResult> {
  const jobs = CHART_COUNTRIES.flatMap((c) => CHART_FEEDS.map((f) => ({ c, f })));
  return gather(
    jobs,
    async ({ c, f }) => parseChartV2(await ctx.http.json(chartUrl(c, f)), `${c}/${f}`),
    ({ c, f }) => `${c}/${f}`,
  );
}
