/**
 * Google Trends' public "Trending now" RSS (https://trends.google.com/trending/rss?geo=US) for the US, UK and India:
 * what people search for today, with approximate traffic. Interest over time has no public API, so trend momentum
 * is "a cluster's words are trending today", never a curve.
 */

import { type CollectCtx, type CollectResult, gather, type RadarItem } from './types';
import { blocks, tag } from './xml';

export const TREND_GEOS = ['US', 'GB', 'IN'];
export const trendsUrl = (geo: string) => `https://trends.google.com/trending/rss?geo=${geo}`;

/** "200,000+" → 200000. */
const traffic = (s: string) => Number(s.replace(/[^\d]/g, '')) || 0;

export function parseTrends(xml: string, geo: string): RadarItem[] {
  return blocks(xml, 'item')
    .map((it) => {
      const title = tag(it, 'title');
      const news = blocks(it, 'ht:news_item').map((n) => tag(n, 'ht:news_item_title'));
      const pub = tag(it, 'pubDate');
      return {
        id: `trend:${geo}:${title.toLowerCase()}`,
        source: 'trends',
        kind: 'trend' as const,
        title,
        text: news.slice(0, 2).join(' · '),
        url: `https://trends.google.com/trends/explore?${new URLSearchParams({ q: title, geo, date: 'now 7-d' })}`,
        at: pub ? new Date(pub).toISOString() : null,
        score: traffic(tag(it, 'ht:approx_traffic')),
        comments: 0,
        tags: [geo],
      };
    })
    .filter((i) => i.title);
}

export async function collectTrends(ctx: CollectCtx): Promise<CollectResult> {
  return gather(
    TREND_GEOS,
    async (g) => parseTrends(await ctx.http.text(trendsUrl(g)), g),
    (g) => g,
  );
}
