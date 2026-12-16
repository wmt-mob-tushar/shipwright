/**
 * Product Hunt's public Atom feed (https://www.producthunt.com/feed): today's launches with their taglines. The
 * GraphQL API (votes, comments) needs a developer token, so votes are not read; launches count as momentum only.
 */

import { type CollectCtx, type CollectResult, clip, type RadarItem } from './types';
import { attr, blocks, stripTags, tag } from './xml';

export const PH_FEED = 'https://www.producthunt.com/feed';

export function parseProductHunt(xml: string): RadarItem[] {
  return blocks(xml, 'entry')
    .map((e) => {
      const url = attr(e, 'link', 'href');
      const id = /Post\/(\d+)/.exec(tag(e, 'id'))?.[1] ?? url;
      // The content is the tagline paragraph followed by "Discussion | Link".
      const text = stripTags(tag(e, 'content')).replace(/\s*Discussion\s*\|\s*Link\s*$/i, '');
      return {
        id: `ph:${id}`,
        source: 'producthunt',
        kind: 'launch' as const,
        title: tag(e, 'title'),
        text: clip(text),
        url,
        at: tag(e, 'published') ? new Date(tag(e, 'published')).toISOString() : null,
        score: 0,
        comments: 0,
      };
    })
    .filter((i) => i.title && /^https:\/\//.test(i.url));
}

export async function collectProductHunt(ctx: CollectCtx): Promise<CollectResult> {
  try {
    return { items: parseProductHunt(await ctx.http.text(PH_FEED)), errors: [] };
  } catch (e) {
    return { items: [], errors: [`feed: ${(e as Error).message}`] };
  }
}
