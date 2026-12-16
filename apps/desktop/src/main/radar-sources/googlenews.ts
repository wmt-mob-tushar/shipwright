/**
 * Google News search RSS (https://news.google.com/rss/search, free, no key): app launches and app-startup funding
 * from the last 7 days, US. News is momentum, not demand: what ships and what gets funded around a cluster.
 */

import { type CollectCtx, type CollectResult, clip, gather, type RadarItem } from './types';
import { blocks, decode, stripTags, tag } from './xml';

export const NEWS_QUERIES = ['"launches" app when:7d', 'app startup raises funding when:7d', '"new app" users when:7d'];
export const newsUrl = (q: string) =>
  `https://news.google.com/rss/search?${new URLSearchParams({ q, hl: 'en-US', gl: 'US', ceid: 'US:en' })}`;

export function parseGoogleNews(xml: string, q: string): RadarItem[] {
  return blocks(xml, 'item')
    .map((it) => {
      const link = tag(it, 'link');
      const pub = tag(it, 'pubDate');
      const source = decode(stripTags(tag(it, 'source')));
      // Titles end with " - <publisher>"; keep the headline.
      const title = decode(tag(it, 'title')).replace(
        new RegExp(` - ${source.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`),
        '',
      );
      return {
        id: `news:${link}`,
        source: 'googlenews',
        kind: 'launch' as const,
        title,
        text: clip(
          source
            ? `${source}: ${decode(stripTags(tag(it, 'description')))}`
            : decode(stripTags(tag(it, 'description'))),
          300,
        ),
        url: link,
        at: pub ? new Date(pub).toISOString() : null,
        score: 0,
        comments: 0,
        tags: [q.replace(/ when:\d+d$/, '')],
      };
    })
    .filter((i) => i.title && i.url);
}

export async function collectGoogleNews(ctx: CollectCtx): Promise<CollectResult> {
  return gather(
    NEWS_QUERIES,
    async (q) => parseGoogleNews(await ctx.http.text(newsUrl(q)), q),
    (q) => `news "${q}"`,
  );
}
