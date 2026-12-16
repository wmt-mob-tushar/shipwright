/**
 * Apple's iTunes Search API (https://performance-partners.apple.com/search-api, no key, about 20 calls a minute):
 * the apps already serving an idea, with their rating, rating count and price. Used for the competition sub-score
 * and the "Competitors" list on each idea.
 */
import type { Http, RadarItem } from './types';

export const itunesSearchUrl = (term: string, country = 'us', limit = 10) =>
  `https://itunes.apple.com/search?${new URLSearchParams({ term, country, entity: 'software', limit: String(limit) })}`;

interface SearchResult {
  trackId?: number;
  trackName?: string;
  trackViewUrl?: string;
  averageUserRating?: number;
  userRatingCount?: number;
  price?: number;
  primaryGenreName?: string;
  releaseDate?: string;
  sellerName?: string;
  description?: string;
}

export function parseItunesSearch(raw: unknown, term: string): RadarItem[] {
  const results = (raw as { results?: SearchResult[] })?.results;
  if (!Array.isArray(results)) return [];
  return results
    .filter((r) => r.trackId && r.trackName && r.trackViewUrl)
    .map((r) => ({
      id: `itunes:${r.trackId}`,
      source: 'competitors',
      kind: 'app' as const,
      title: String(r.trackName),
      text: r.sellerName ?? '',
      // Apple appends an affiliate-style "?uo=4"; the plain listing URL is enough.
      url: String(r.trackViewUrl).replace(/\?uo=\d+$/, ''),
      at: r.releaseDate ?? null,
      score: r.userRatingCount ?? 0,
      comments: 0,
      appId: String(r.trackId),
      rating: typeof r.averageUserRating === 'number' ? Math.round(r.averageUserRating * 10) / 10 : undefined,
      ratingCount: r.userRatingCount ?? 0,
      price: r.price ?? 0,
      tags: [r.primaryGenreName ?? '', `q:${term}`].filter(Boolean),
    }));
}

export async function searchApps(http: Http, term: string, country = 'us'): Promise<RadarItem[]> {
  return parseItunesSearch(await http.json(itunesSearchUrl(term, country)), term);
}
