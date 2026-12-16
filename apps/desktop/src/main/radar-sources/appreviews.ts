/**
 * App Store reviews and category charts from Apple's own legacy RSS feeds on itunes.apple.com: the top grossing
 * apps of a few categories (the v2 generator has no grossing or category charts) and the newest customer reviews
 * of the top ones. Reviews of 1-3 stars become pain items. Apple publishes these feeds for this use, but
 * itunes.apple.com's robots.txt lists /rss/ as disallowed for crawlers, so this source is off until turned on.
 */

import { type CollectCtx, type CollectResult, clip, type RadarItem } from './types';
import { stripTags } from './xml';

/** App Store genre ids: Productivity, Finance, Health & Fitness, Lifestyle, Utilities, Education. */
export const REVIEW_GENRES: Record<string, string> = {
  '6007': 'Productivity',
  '6015': 'Finance',
  '6013': 'Health & Fitness',
  '6012': 'Lifestyle',
  '6002': 'Utilities',
  '6017': 'Education',
};
const TOP_APPS_PER_GENRE = 3;

export const grossingUrl = (genre: string, country = 'us', n = 25) =>
  `https://itunes.apple.com/${country}/rss/topgrossingapplications/limit=${n}/genre=${genre}/json`;
export const reviewsUrl = (appId: string, country = 'us') =>
  `https://itunes.apple.com/${country}/rss/customerreviews/page=1/id=${appId}/sortby=mostrecent/json`;

type Label = { label?: string; attributes?: Record<string, string> };
interface V1Entry {
  id?: Label;
  'im:name'?: Label;
  'im:releaseDate'?: Label;
  'im:price'?: Label & { attributes?: { amount?: string } };
  category?: Label;
}
interface ReviewEntry {
  id?: Label;
  title?: Label;
  content?: Label;
  updated?: Label;
  'im:rating'?: Label;
  'im:voteSum'?: Label;
}

const one = <T>(v: T | T[] | undefined): T[] => (Array.isArray(v) ? v : v ? [v] : []);

export function parseGrossing(raw: unknown, genre: string, country = 'us'): RadarItem[] {
  const entries = one((raw as { feed?: { entry?: V1Entry | V1Entry[] } })?.feed?.entry);
  const chart = `${country}/top-grossing/${REVIEW_GENRES[genre] ?? genre}`;
  return entries
    .map((e, i) => {
      const appId = e.id?.attributes?.['im:id'] ?? '';
      return {
        id: `as:${chart}:${appId}`,
        source: 'appreviews',
        kind: 'chart' as const,
        title: e['im:name']?.label ?? '',
        text: e.category?.attributes?.label ?? '',
        url: (e.id?.label ?? '').replace(/\?uo=\d+$/, ''),
        at: e['im:releaseDate']?.label ? new Date(e['im:releaseDate'].label).toISOString() : null,
        score: 0,
        comments: 0,
        rank: i + 1,
        chart,
        appId,
        price: Number(e['im:price']?.attributes?.amount ?? 0) || 0,
        tags: [e.category?.attributes?.label ?? REVIEW_GENRES[genre] ?? ''].filter(Boolean),
      };
    })
    .filter((i) => i.appId && i.title && /^https:\/\//.test(i.url));
}

/** Customer reviews of one app; `maxStars` keeps only the unhappy ones. */
export function parseReviews(
  raw: unknown,
  app: { appId: string; title: string; url: string; genre?: string },
  maxStars = 3,
): RadarItem[] {
  const entries = one((raw as { feed?: { entry?: ReviewEntry | ReviewEntry[] } })?.feed?.entry);
  return entries
    .filter((e) => e['im:rating']?.label)
    .map((e) => ({
      id: `review:${app.appId}:${e.id?.label ?? ''}`,
      source: 'appreviews',
      kind: 'review' as const,
      title: `${app.title}: ${e.title?.label ?? ''}`,
      text: clip(stripTags(e.content?.label ?? ''), 400),
      url: app.url,
      at: e.updated?.label ? new Date(e.updated.label).toISOString() : null,
      score: Math.max(0, Number(e['im:voteSum']?.label ?? 0) || 0),
      comments: 0,
      appId: app.appId,
      rating: Number(e['im:rating']?.label),
      tags: [app.title, app.genre ?? ''].filter(Boolean),
    }))
    .filter((r) => r.rating >= 1 && r.rating <= maxStars);
}

export async function collectAppReviews(ctx: CollectCtx): Promise<CollectResult> {
  const items: RadarItem[] = [];
  const errors: string[] = [];
  for (const genre of Object.keys(REVIEW_GENRES)) {
    let chart: RadarItem[] = [];
    try {
      chart = parseGrossing(await ctx.http.json(grossingUrl(genre)), genre);
      items.push(...chart);
    } catch (e) {
      errors.push(`grossing ${REVIEW_GENRES[genre]}: ${(e as Error).message}`);
      continue;
    }
    for (const app of chart.slice(0, TOP_APPS_PER_GENRE)) {
      try {
        const g = REVIEW_GENRES[genre];
        items.push(
          ...parseReviews(await ctx.http.json(reviewsUrl(app.appId ?? '')), {
            ...app,
            appId: app.appId ?? '',
            genre: g,
          }),
        );
      } catch (e) {
        errors.push(`reviews ${app.title}: ${(e as Error).message}`);
      }
    }
  }
  return { items, errors };
}
