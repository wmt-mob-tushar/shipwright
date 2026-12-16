/**
 * YouTube Data API v3 (https://developers.google.com/youtube/v3/docs/search/list), only with YOUTUBE_API_KEY in
 * the keychain: the most viewed videos of the last 14 days about app ideas, with view and comment counts. A search
 * costs 100 of the 10,000 free daily quota units, the statistics call 1.
 */

import { type CollectCtx, type CollectResult, clip, type RadarItem } from './types';
import { decode } from './xml';

export const YOUTUBE_KEY = 'YOUTUBE_API_KEY';
export const YOUTUBE_QUERIES = ['app ideas', 'apps I wish existed'];

interface SearchItem {
  id?: { videoId?: string };
  snippet?: { title?: string; description?: string; publishedAt?: string; channelTitle?: string };
}
interface StatItem {
  id?: string;
  statistics?: { viewCount?: string; commentCount?: string };
}

export function parseYoutube(search: unknown, stats: unknown): RadarItem[] {
  const found = (search as { items?: SearchItem[] })?.items ?? [];
  const byId = new Map(((stats as { items?: StatItem[] })?.items ?? []).map((s) => [s.id ?? '', s.statistics ?? {}]));
  return found
    .filter((v) => v.id?.videoId && v.snippet?.title)
    .map((v) => {
      const id = v.id?.videoId ?? '';
      const st = byId.get(id) ?? {};
      return {
        id: `yt:${id}`,
        source: 'youtube',
        kind: 'video' as const,
        title: decode(v.snippet?.title ?? ''),
        text: clip(decode(v.snippet?.description ?? ''), 300),
        url: `https://www.youtube.com/watch?v=${id}`,
        at: v.snippet?.publishedAt ?? null,
        score: Number(st.viewCount ?? 0) || 0,
        comments: Number(st.commentCount ?? 0) || 0,
      };
    });
}

export async function collectYoutube(ctx: CollectCtx): Promise<CollectResult> {
  const key = ctx.secret(YOUTUBE_KEY);
  if (!key) return { items: [], errors: [`needs ${YOUTUBE_KEY}`] };
  const items: RadarItem[] = [];
  const errors: string[] = [];
  const after = new Date(ctx.now.getTime() - 14 * 86_400_000).toISOString();
  for (const q of YOUTUBE_QUERIES) {
    try {
      const p = new URLSearchParams({
        part: 'snippet',
        type: 'video',
        order: 'viewCount',
        maxResults: '25',
        q,
        publishedAfter: after,
      });
      const search = await ctx.http.json<{ items?: SearchItem[] }>(
        `https://www.googleapis.com/youtube/v3/search?${p}&key=${encodeURIComponent(key)}`,
        { cacheKey: `youtube:search:${p}` },
      );
      const ids = (search.items ?? [])
        .map((v) => v.id?.videoId)
        .filter(Boolean)
        .join(',');
      const stats = ids
        ? await ctx.http.json(
            `https://www.googleapis.com/youtube/v3/videos?part=statistics&id=${ids}&key=${encodeURIComponent(key)}`,
            { cacheKey: `youtube:stats:${ids}` },
          )
        : {};
      items.push(...parseYoutube(search, stats));
    } catch (e) {
      // Never echo the request URL: it holds the key.
      errors.push(`${q}: ${(e as Error).message}`);
    }
  }
  return { items, errors };
}
