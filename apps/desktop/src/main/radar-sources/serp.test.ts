import { describe, expect, it } from 'vitest';
import { newsUrl, parseGoogleNews } from './googlenews';
import { collectPlayCharts, collectSerpSearch, parsePlayChart, parseSerpSearch, SERPAPI_KEY } from './serpapi';
import type { CollectCtx, Http } from './types';

const NEWS = `<?xml version="1.0"?><rss><channel>
<item><title>Acme launches Roomy, an AI room planner - TechCrunch</title><link>https://news.google.com/rss/articles/abc</link>
<pubDate>Mon, 14 Dec 2026 09:00:00 GMT</pubDate><description>&lt;a href="x"&gt;Acme launches Roomy&lt;/a&gt;</description><source url="https://techcrunch.com">TechCrunch</source></item>
</channel></rss>`;

// Shapes as SerpApi answered them live (2026-12-15): organic_results for engine=google, top_charts for google_play.
const SEARCH = {
  organic_results: [
    {
      position: 1,
      title: 'Is there an app that finds anything I saved?',
      link: 'https://example.com/a',
      snippet: 'I keep losing screenshots',
      source: 'Instagram',
    },
    { position: 3, title: 'no link' },
  ],
};
const CHART = {
  top_charts: [
    {
      title: 'Muse from Meta',
      link: 'https://play.google.com/store/apps/details?id=com.facebook.aura',
      product_id: 'com.facebook.aura',
      description: 'Your AI agent',
      rating: 4.4,
      category: 'Productivity',
    },
    { title: 'Second', product_id: 'com.two' },
  ],
};

const ctx = (answers: Record<string, unknown>, key: string | null = 'k'): CollectCtx & { urls: string[] } => {
  const urls: string[] = [];
  const http = {
    json: async (u: string) => {
      urls.push(u);
      const hit = Object.entries(answers).find(([k]) => u.includes(k));
      return hit?.[1] ?? {};
    },
  } as unknown as Http;
  return { http, now: new Date('2026-12-15T00:00:00Z'), secret: (n) => (n === SERPAPI_KEY ? key : null), urls };
};

describe('Google News (free RSS)', () => {
  it('reads headlines without the publisher suffix, with source and date', () => {
    const [i] = parseGoogleNews(NEWS, '"launches" app when:7d');
    expect(i).toMatchObject({
      source: 'googlenews',
      kind: 'launch',
      title: 'Acme launches Roomy, an AI room planner',
      url: 'https://news.google.com/rss/articles/abc',
      at: '2026-12-14T09:00:00.000Z',
      tags: ['"launches" app'],
    });
    expect(i?.text).toMatch(/^TechCrunch: /);
    expect(newsUrl('x when:7d')).toBe('https://news.google.com/rss/search?q=x+when%3A7d&hl=en-US&gl=US&ceid=US%3Aen');
  });
});

describe('SerpApi', () => {
  it('turns Google results into demand posts ranked by position', () => {
    const items = parseSerpSearch(SEARCH, '"is there an app that"');
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({
      source: 'serp',
      kind: 'post',
      score: 10,
      tags: ['"is there an app that"', 'Instagram'],
    });
  });

  it('reads the Google Play top chart in rank order with the package id', () => {
    const items = parsePlayChart(CHART, 'topselling_free');
    expect(items.map((i) => [i.rank, i.appId, i.chart])).toEqual([
      [1, 'com.facebook.aura', 'play-us/topselling_free'],
      [2, 'com.two', 'play-us/topselling_free'],
    ]);
    expect(items[0]).toMatchObject({ kind: 'chart', source: 'googleplay', rating: 4.4 });
    expect(items[1]?.url).toBe('https://play.google.com/store/apps/details?id=com.two');
  });

  it('asks for the key when none is stored, and never puts the key in the cache key', async () => {
    expect((await collectSerpSearch(ctx({}, null))).errors).toEqual([`needs ${SERPAPI_KEY}`]);
    const c = ctx({ 'engine=google_play': CHART });
    const r = await collectPlayCharts(c);
    expect(r.items).toHaveLength(4); // two charts, two apps each
    expect(c.urls.every((u) => u.includes('api_key=k'))).toBe(true);
  });

  it('reports a SerpApi error per search', async () => {
    const r = await collectSerpSearch(ctx({ 'engine=google': { error: 'Invalid API key.' } }));
    expect(r.errors).toEqual([
      '"is there an app that": Invalid API key.',
      '"I wish there was an app": Invalid API key.',
    ]);
  });
});
