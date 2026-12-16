/**
 * SerpApi (https://serpapi.com, SERPAPI_API_KEY in the keychain): Google results as data.
 * - Google Search: "is there an app that…" / "I wish there was an app…" pages of the past week (demand).
 * - Google Play top charts: top free and top grossing, US (50 each), the Play charts Google has no public API for.
 * About 4 searches a run; the 24 h cache answers repeats, so a daily radar stays inside the free plan (250 a month).
 */

import { type CollectCtx, type CollectResult, clip, type RadarItem } from './types';

export const SERPAPI_KEY = 'SERPAPI_API_KEY';
export const SERP_QUERIES = ['"is there an app that"', '"I wish there was an app"'];
export const PLAY_CHARTS = ['topselling_free', 'topgrossing'];

const url = (p: Record<string, string>, key: string) =>
  `https://serpapi.com/search.json?${new URLSearchParams({ ...p, api_key: key })}`;
/** Cache key without the API key in it. */
const cacheKey = (p: Record<string, string>) => `serpapi:${new URLSearchParams(p)}`;

interface Organic {
  position?: number;
  title?: string;
  link?: string;
  snippet?: string;
  source?: string;
  date?: string;
}
interface PlayApp {
  title?: string;
  link?: string;
  product_id?: string;
  description?: string;
  rating?: number;
  author?: string;
  category?: string;
}

export function parseSerpSearch(json: unknown, q: string): RadarItem[] {
  const rows = ((json as { organic_results?: Organic[] })?.organic_results ?? []).filter((r) => r.title && r.link);
  return rows.map((r) => ({
    id: `serp:${r.link}`,
    source: 'serp',
    kind: 'post' as const,
    title: r.title as string,
    text: clip(r.snippet ?? '', 400),
    url: r.link as string,
    at: null,
    // Higher on the page = more people found it; 10 for the first result, down to 1.
    score: Math.max(1, 11 - (r.position ?? 10)),
    comments: 0,
    tags: [q, ...(r.source ? [r.source] : [])],
  }));
}

export function parsePlayChart(json: unknown, chart: string, gl = 'us'): RadarItem[] {
  const apps = (json as { top_charts?: PlayApp[] })?.top_charts ?? [];
  return apps
    .filter((a) => a.title && a.product_id)
    .map((a, i) => ({
      id: `play:${gl}/${chart}:${a.product_id}`,
      source: 'googleplay',
      kind: 'chart' as const,
      title: a.title as string,
      text: clip(a.description ?? '', 300),
      url: a.link ?? `https://play.google.com/store/apps/details?id=${a.product_id}`,
      at: null,
      score: 0,
      comments: 0,
      rank: i + 1,
      chart: `play-${gl}/${chart}`,
      appId: a.product_id as string,
      ...(typeof a.rating === 'number' ? { rating: a.rating } : {}),
      tags: [chart, ...(a.category ? [a.category] : []), ...(a.author ? [a.author] : [])],
    }));
}

const failed = (json: unknown) => (json as { error?: string })?.error ?? null;

export async function collectSerpSearch(ctx: CollectCtx): Promise<CollectResult> {
  const key = ctx.secret(SERPAPI_KEY);
  if (!key) return { items: [], errors: [`needs ${SERPAPI_KEY}`] };
  const items: RadarItem[] = [];
  const errors: string[] = [];
  for (const q of SERP_QUERIES) {
    const p = { engine: 'google', q, gl: 'us', hl: 'en', tbs: 'qdr:w' };
    try {
      const json = await ctx.http.json(url(p, key), { cacheKey: cacheKey(p) });
      const err = failed(json);
      if (err && !/hasn't returned any results/i.test(err)) errors.push(`${q}: ${err}`);
      else items.push(...parseSerpSearch(json, q));
    } catch (e) {
      errors.push(`${q}: ${(e as Error).message}`);
    }
  }
  return { items, errors };
}

export async function collectPlayCharts(ctx: CollectCtx): Promise<CollectResult> {
  const key = ctx.secret(SERPAPI_KEY);
  if (!key) return { items: [], errors: [`needs ${SERPAPI_KEY}`] };
  const items: RadarItem[] = [];
  const errors: string[] = [];
  for (const chart of PLAY_CHARTS) {
    const p = { engine: 'google_play', store: 'apps', chart, gl: 'us', hl: 'en' };
    try {
      const json = await ctx.http.json(url(p, key), { cacheKey: cacheKey(p) });
      const err = failed(json);
      if (err) errors.push(`${chart}: ${err}`);
      else items.push(...parsePlayChart(json, chart));
    } catch (e) {
      errors.push(`${chart}: ${(e as Error).message}`);
    }
  }
  return { items, errors };
}
