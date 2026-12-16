/**
 * Hacker News through the official Algolia search API (https://hn.algolia.com/api, no key, 10,000 requests an hour).
 * Ask HN and Show HN about apps, plus comments that wish for an app, from the last 14 days. (Quoted phrases
 * such as "I wish there was an app" return nothing on this index, so the comment queries are plain words.)
 */

import { type CollectCtx, type CollectResult, clip, gather, type RadarItem } from './types';
import { stripTags } from './xml';

interface Hit {
  objectID?: string;
  title?: string | null;
  /** Comments: the story they are on, and their text. */
  story_title?: string | null;
  comment_text?: string | null;
  story_text?: string | null;
  url?: string | null;
  points?: number | null;
  num_comments?: number | null;
  created_at_i?: number;
  _tags?: string[];
}

export const HN_QUERIES: { tags: string; query: string }[] = [
  { tags: 'ask_hn', query: 'app' },
  { tags: 'show_hn', query: 'app' },
  { tags: 'ask_hn', query: 'tool' },
  { tags: 'comment', query: 'wish there was app' },
  { tags: 'comment', query: 'would pay app' },
];

export function hnUrl(q: { tags: string; query: string }, now: Date, days = 14): string {
  const since = Math.floor(now.getTime() / 1000) - days * 86_400;
  const p = new URLSearchParams({
    query: q.query,
    tags: q.tags,
    numericFilters: `created_at_i>${since}`,
    hitsPerPage: '50',
  });
  return `https://hn.algolia.com/api/v1/search?${p}`;
}

export function parseHn(raw: unknown): RadarItem[] {
  const hits = (raw as { hits?: Hit[] })?.hits;
  if (!Array.isArray(hits)) return [];
  return hits
    .filter((h) => h.objectID && (h.title || (h.story_title && h.comment_text)))
    .map((h) => {
      const show = h._tags?.includes('show_hn') ?? false;
      const comment = !h.title;
      return {
        id: `hn:${h.objectID}`,
        source: 'hackernews',
        kind: show ? 'launch' : 'post',
        // A comment reads as its own words; the story title is context.
        title: comment ? clip(stripTags(h.comment_text ?? ''), 140) : String(h.title),
        text: comment ? `on “${h.story_title}”` : clip(stripTags(h.story_text ?? '')),
        url: `https://news.ycombinator.com/item?id=${h.objectID}`,
        at: h.created_at_i ? new Date(h.created_at_i * 1000).toISOString() : null,
        score: h.points ?? 0,
        comments: h.num_comments ?? 0,
        tags: (h._tags ?? []).filter((t) => t === 'ask_hn' || t === 'show_hn' || t === 'comment'),
      } satisfies RadarItem;
    });
}

export async function collectHackerNews(ctx: CollectCtx): Promise<CollectResult> {
  return gather(
    HN_QUERIES,
    async (q) => parseHn(await ctx.http.json(hnUrl(q, ctx.now))),
    (q) => `${q.tags} ${q.query}`,
  );
}
