import { describe, expect, it } from 'vitest';
import { collectAppReviews, parseGrossing, parseReviews } from './appreviews';
import { chartUrl, collectAppStoreCharts, parseChartV2 } from './appstore';
import { collectGithub, githubQueries, parseGithub } from './github';
import { collectHackerNews, HN_QUERIES, hnUrl, parseHn } from './hackernews';
import { createHttp, RADAR_UA } from './http';
import { itunesSearchUrl, parseItunesSearch } from './itunes';
import { collectProductHunt, parseProductHunt } from './producthunt';
import { collectReddit, parseArcticShift, parseRedditListing, SUBREDDITS } from './reddit';
import { RADAR_SOURCES } from './registry';
import { ctxFor, fakeFetch, fixture } from './testkit';
import { collectTrends, parseTrends } from './trends';
import { collectYoutube, parseYoutube } from './youtube';

const json = (n: string) => JSON.parse(fixture(n));
const hdr = (calls: { init?: RequestInit }[], i: number) => (calls[i]?.init?.headers ?? {}) as Record<string, string>;
const now = new Date('2026-12-10T08:00:00Z');

describe('Hacker News (Algolia)', () => {
  it('parses Ask HN hits into posts with item links', () => {
    const items = parseHn(json('hn-search.json'));
    expect(items.length).toBe(4);
    expect(items[0]).toMatchObject({
      id: 'hn:50815669',
      source: 'hackernews',
      kind: 'post',
      url: 'https://news.ycombinator.com/item?id=50815669',
      score: 5,
      comments: 10,
    });
    expect(items[0]?.at).toMatch(/^2026-12/);
    expect(parseHn({ nope: 1 })).toEqual([]);
  });

  it('reads a comment as its own words, with the story as context', () => {
    const [c] = parseHn({
      hits: [
        {
          objectID: '9',
          story_title: 'Kagi Watch',
          comment_text: 'I wish there was an app that &quot;just works&quot; for kids',
          _tags: ['comment'],
        },
      ],
    });
    expect(c).toMatchObject({ title: 'I wish there was an app that "just works" for kids', text: 'on “Kagi Watch”' });
  });

  it('marks Show HN as launches and asks for the last 14 days only', () => {
    expect(parseHn({ hits: [{ objectID: '1', title: 'Show HN: X', _tags: ['story', 'show_hn'] }] })[0]?.kind).toBe(
      'launch',
    );
    const u = new URL(hnUrl({ tags: 'ask_hn', query: 'app' }, now));
    expect(u.searchParams.get('numericFilters')).toBe(`created_at_i>${Math.floor(now.getTime() / 1000) - 14 * 86400}`);
  });

  it('collects every query and keeps going when one fails', async () => {
    const { ctx, calls } = ctxFor([
      [/show_hn/, { status: 503 }],
      [/hn\.algolia\.com/, fixture('hn-search.json')],
    ]);
    const r = await collectHackerNews(ctx);
    expect(calls).toHaveLength(HN_QUERIES.length);
    expect(r.errors).toEqual(['show_hn app: HTTP 503']);
    expect(r.items.length).toBe(4 * (HN_QUERIES.length - 1));
  });
});

describe('Reddit (Data API, OAuth)', () => {
  it('parses a listing and drops pinned and NSFW posts', () => {
    const items = parseRedditListing(json('reddit-listing.json'));
    expect(items.map((i) => i.id)).toEqual(['reddit:1h0a1', 'reddit:1h0a3']);
    expect(items[0]).toMatchObject({
      url: 'https://www.reddit.com/r/AppIdeas/comments/1h0a1/i_wish_there_was_an_app/',
      score: 412,
      comments: 96,
      tags: ['r/AppIdeas'],
    });
  });

  it('parses Arctic Shift posts, dropping NSFW and removed text', () => {
    const items = parseArcticShift(json('arctic-shift-posts.json'));
    expect(items.map((i) => i.id)).toEqual(['reddit:1yhzi3a', 'reddit:1yhxp9v']);
    expect(items[0]).toMatchObject({
      source: 'reddit',
      url: 'https://www.reddit.com/r/AppIdeas/comments/1yhzi3a/',
      score: 14,
      comments: 9,
      tags: ['r/AppIdeas'],
    });
    expect(items[1]?.text).toBe('');
    expect(parseArcticShift({ data: null, error: 'Timeout' })).toEqual([]);
  });

  it('without Reddit keys reads through Arctic Shift, never reddit.com itself', async () => {
    const { ctx, calls } = ctxFor([
      [/arctic-shift\.photon-reddit\.com\/api\/posts\/search/, fixture('arctic-shift-posts.json')],
    ]);
    const r = await collectReddit(ctx);
    expect(calls.every((c) => c.url.startsWith('https://arctic-shift.photon-reddit.com/api/posts/search?'))).toBe(true);
    expect(calls.filter((c) => !new URL(c.url).searchParams.get('query')).length).toBe(SUBREDDITS.length);
    const u = new URL(calls[0]!.url);
    expect(u.searchParams.get('after')).toBe('2026-12-03');
    expect(u.searchParams.get('subreddit')).toBe(SUBREDDITS[0]);
    expect(r.items.length).toBe(2); // deduped across the 8 queries
    expect(r.errors).toEqual([]);
  });

  it('retries Arctic Shift "slow down" answers, then reports the query that kept failing', async () => {
    let n = 0;
    const waits: number[] = [];
    const { ctx, calls } = ctxFor([
      [/subreddit=AppIdeas&/, { status: 422, body: '{"data":null,"error":"Timeout. Maybe slow down a bit"}' }],
      [/arctic-shift/, fixture('arctic-shift-posts.json')],
    ]);
    ctx.sleep = async (ms) => {
      n++;
      waits.push(ms);
    };
    const r = await collectReddit(ctx);
    expect(waits).toEqual([5_000, 15_000]);
    const tries = calls.filter((c) => c.url.includes('subreddit=AppIdeas&')).map((c) => new URL(c.url).searchParams);
    expect(tries.map((q) => q.get('limit'))).toEqual(['100', '100', '25']);
    expect(tries[2]?.get('after')).toBe('2026-12-08');
    expect(n).toBe(2);
    expect(r.items.length).toBe(2);
    expect(r.errors[0]).toContain('r/AppIdeas');
    expect(r.errors[0]).toContain('Timeout. Maybe slow down a bit (HTTP 422)');
  });

  it('retries an Arctic Shift query that times out on our side', async () => {
    let tries = 0;
    const { ctx } = ctxFor([[/arctic-shift/, fixture('arctic-shift-posts.json')]]);
    const real = ctx.http.get;
    ctx.http = {
      ...ctx.http,
      get: async (u, o) => {
        if (u.includes('subreddit=AppIdeas&') && tries++ === 0)
          throw new Error('The operation was aborted due to timeout');
        expect(o?.timeoutMs).toBe(45_000);
        return real(u, o);
      },
    };
    ctx.sleep = async () => {};
    const r = await collectReddit(ctx);
    expect(tries).toBe(2);
    expect(r.errors).toEqual([]);
  });

  it('gets an app-only token, then reads subreddits and searches with it (deduped)', async () => {
    const { ctx, calls } = ctxFor(
      [
        [/access_token/, JSON.stringify({ access_token: 'tok', token_type: 'bearer' })],
        [/oauth\.reddit\.com/, fixture('reddit-listing.json')],
      ],
      { REDDIT_CLIENT_ID: 'id', REDDIT_CLIENT_SECRET: 'sec' },
    );
    const r = await collectReddit(ctx);
    expect(calls[0]?.init?.method).toBe('POST');
    expect(hdr(calls, 0).Authorization).toBe(`Basic ${Buffer.from('id:sec').toString('base64')}`);
    expect(hdr(calls, 1).Authorization).toBe('bearer tok');
    expect(calls.filter((c) => c.url.includes('/r/')).length).toBe(SUBREDDITS.length);
    expect(r.items.length).toBe(2);
    expect(r.errors).toEqual([]);
  });

  it('says so when the token is refused', async () => {
    const { ctx } = ctxFor([[/access_token/, { status: 401, body: '{}' }]], {
      REDDIT_CLIENT_ID: 'id',
      REDDIT_CLIENT_SECRET: 'bad',
    });
    expect((await collectReddit(ctx)).errors[0]).toContain('HTTP 401');
  });
});

describe('Product Hunt (Atom feed)', () => {
  it('parses launches with taglines and product links', async () => {
    const items = parseProductHunt(fixture('producthunt-feed.xml'));
    expect(items).toHaveLength(3);
    expect(items[0]).toMatchObject({
      id: 'ph:1352551',
      kind: 'launch',
      title: 'Encore',
      text: 'Let your agent ship to production in your own cloud',
      url: 'https://www.producthunt.com/products/encore-3',
    });
    const { ctx } = ctxFor([[/producthunt/, { status: 500 }]]);
    expect(await collectProductHunt(ctx)).toEqual({ items: [], errors: ['feed: HTTP 500'] });
  });
});

describe('App Store charts (RSS generator v2)', () => {
  it('parses ranks, ids and listing links', () => {
    const items = parseChartV2(json('appstore-top-free-us.json'), 'us/top-free');
    expect(items).toHaveLength(5);
    expect(items[0]).toMatchObject({ kind: 'chart', rank: 1, chart: 'us/top-free', appId: '6753807741' });
    expect(items[4]?.rank).toBe(5);
    expect(items[0]?.url).toMatch(/^https:\/\/apps\.apple\.com\//);
  });

  it('reads free and paid for US, UK and India', async () => {
    const { ctx, calls } = ctxFor([[/marketingtools/, fixture('appstore-top-free-us.json')]]);
    const r = await collectAppStoreCharts(ctx);
    expect(calls.map((c) => c.url)).toContain(chartUrl('in', 'top-paid'));
    expect(calls).toHaveLength(6);
    expect(new Set(r.items.map((i) => i.chart))).toEqual(
      new Set(['us/top-free', 'us/top-paid', 'gb/top-free', 'gb/top-paid', 'in/top-free', 'in/top-paid']),
    );
  });
});

describe('App Store search (competitors)', () => {
  it('parses apps with rating, count and price; drops the uo parameter', () => {
    const apps = parseItunesSearch(json('itunes-search.json'), 'receipt splitter');
    expect(apps[0]).toMatchObject({
      kind: 'app',
      title: 'Tab - The simple bill splitter',
      url: 'https://apps.apple.com/us/app/tab-the-simple-bill-splitter/id595068606',
      rating: 4.2,
      ratingCount: 1161,
      price: 0,
    });
    expect(itunesSearchUrl('a b')).toBe('https://itunes.apple.com/search?term=a+b&country=us&entity=software&limit=10');
  });
});

describe('App Store reviews and category charts (legacy RSS)', () => {
  it('parses a grossing chart and keeps only 1-3★ reviews', () => {
    const chart = parseGrossing(json('appstore-grossing.json'), '6015');
    expect(chart[0]).toMatchObject({ chart: 'us/top-grossing/Finance', rank: 1, appId: '578830929' });
    const reviews = parseReviews(json('appstore-reviews.json'), {
      appId: '595068606',
      title: 'Tab',
      url: 'https://apps.apple.com/us/app/id595068606',
    });
    expect(reviews.map((r) => r.rating)).toEqual([3, 2, 1]);
    expect(reviews[0]?.kind).toBe('review');
  });

  it('reads the top apps of each category', async () => {
    const { ctx, calls } = ctxFor([
      [/topgrossing/, fixture('appstore-grossing.json')],
      [/customerreviews/, fixture('appstore-reviews.json')],
    ]);
    const r = await collectAppReviews(ctx);
    expect(calls.filter((c) => c.url.includes('customerreviews')).length).toBe(6 * 3);
    expect(r.items.filter((i) => i.kind === 'review').length).toBe(6 * 3 * 3);
  });
});

describe('Google Trends (RSS)', () => {
  it('parses trending searches with traffic and an explore link', async () => {
    const items = parseTrends(fixture('trends-us.xml'), 'US');
    expect(items[0]).toMatchObject({ kind: 'trend', title: 'weather today', score: 500, tags: ['US'] });
    expect(items[0]?.url).toContain('trends.google.com/trends/explore?q=weather+today');
    const { ctx, calls } = ctxFor([[/trending\/rss/, fixture('trends-us.xml')]]);
    await collectTrends(ctx);
    expect(calls.map((c) => new URL(c.url).searchParams.get('geo'))).toEqual(['US', 'GB', 'IN']);
  });
});

describe('GitHub (search API)', () => {
  it('parses repositories by stars and dedupes across queries', async () => {
    expect(parseGithub(json('github-search.json'))[0]).toMatchObject({ kind: 'repo', score: 14830 });
    expect(githubQueries(now)[0]).toBe('created:>2026-12-03 topic:android');
    const { ctx } = ctxFor([[/api\.github\.com/, fixture('github-search.json')]]);
    expect((await collectGithub(ctx)).items).toHaveLength(3);
  });
});

describe('YouTube (Data API, key)', () => {
  it('needs a key and never puts it in the cache key or errors', async () => {
    expect((await collectYoutube(ctxFor([]).ctx)).errors).toEqual(['needs YOUTUBE_API_KEY']);
    const items = parseYoutube(json('youtube-search.json'), json('youtube-videos.json'));
    expect(items[0]).toMatchObject({
      title: '10 App Ideas Nobody Has Built & You Can',
      url: 'https://www.youtube.com/watch?v=abc123XYZ00',
      score: 125000,
      comments: 830,
    });
    const { ctx } = ctxFor([[/googleapis/, { status: 403 }]], { YOUTUBE_API_KEY: 'SECRET' });
    const r = await collectYoutube(ctx);
    expect(r.errors.join(' ')).not.toContain('SECRET');
  });
});

describe('registry', () => {
  it('lists unavailable sources with a reason and never a collector', () => {
    for (const s of RADAR_SOURCES.filter((x) => x.available === false)) {
      expect(s.reason).toBeTruthy();
      expect(s.defaultOn).toBe(false);
    }
    expect(RADAR_SOURCES.map((s) => s.id)).toEqual(
      expect.arrayContaining(['reddit', 'hackernews', 'producthunt', 'stores', 'trends', 'github', 'googleplay', 'x']),
    );
  });
});

describe('polite http', () => {
  it('sends its user agent, spaces requests per host and caches successes for a day', async () => {
    const f = fakeFetch([
      [/a\.test/, 'A'],
      [/b\.test/, { status: 500 }],
    ]);
    const waits: number[] = [];
    let t = 1_000_000;
    const store = new Map<string, unknown>();
    const http = createHttp({
      fetch: f.fetch,
      now: () => t,
      sleep: async (ms) => {
        waits.push(ms);
        t += ms;
      },
      gaps: { 'a.test': 3000 },
      cache: { peek: <T>(k: string) => (store.get(k) as T) ?? null, put: (k, v) => void store.set(k, v) },
    });
    await http.text('https://a.test/1');
    await http.text('https://a.test/2');
    expect(waits).toEqual([3000]);
    expect(hdr(f.calls, 0)['User-Agent']).toBe(RADAR_UA);
    // Second read of the same URL: from the cache, no request.
    expect(await http.get('https://a.test/1')).toMatchObject({ cached: true, body: 'A' });
    expect(f.calls).toHaveLength(2);
    await expect(http.text('https://b.test/x')).rejects.toThrow('HTTP 500');
    expect([...store.keys()].some((k) => k.includes('b.test'))).toBe(false);
  });
});
