/**
 * Reddit, two ways:
 * - With REDDIT_CLIENT_ID + REDDIT_CLIENT_SECRET in the keychain: Reddit's official Data API with an app-only OAuth
 *   token (client credentials, 100 requests a minute). Free for non-commercial use.
 * - Without them (the default): Arctic Shift (github.com/ArthurHeitmann/arctic_shift), a free public archive of
 *   Reddit with its own API. reddit.com itself disallows crawling and answers 403 to scripts, so we never touch it.
 *   Arctic Shift is a volunteer service: a few requests a day, spaced out, retried politely on "slow down".
 *   Scores and comment counts there settle after about 36 hours, so fresh posts show 0-1.
 */
import { type CollectCtx, type CollectResult, clip, gather, type RadarItem } from './types';

export const REDDIT_KEYS = ['REDDIT_CLIENT_ID', 'REDDIT_CLIENT_SECRET'];
export const SUBREDDITS = ['AppIdeas', 'SomebodyMakeThis', 'androidapps', 'iosapps', 'startups', 'SideProject'];
export const COMPLAINT_SEARCHES = ['"I wish there was an app"', '"is there an app that"', '"app idea"'];

interface Child {
  data?: {
    id?: string;
    title?: string;
    selftext?: string;
    permalink?: string;
    score?: number;
    ups?: number;
    num_comments?: number;
    created_utc?: number;
    subreddit?: string;
    over_18?: boolean;
    stickied?: boolean;
  };
}

/** A listing (`/r/<sub>/top`, `/search`) to items; NSFW and pinned posts are left out. */
export function parseRedditListing(raw: unknown): RadarItem[] {
  const children = (raw as { data?: { children?: Child[] } })?.data?.children;
  if (!Array.isArray(children)) return [];
  return children
    .map((c) => c.data ?? {})
    .filter((d) => d.id && d.title && d.permalink && !d.over_18 && !d.stickied)
    .map((d) => ({
      id: `reddit:${d.id}`,
      source: 'reddit',
      kind: 'post' as const,
      title: String(d.title),
      text: clip(d.selftext ?? ''),
      url: `https://www.reddit.com${d.permalink}`,
      at: d.created_utc ? new Date(d.created_utc * 1000).toISOString() : null,
      score: d.score ?? d.ups ?? 0,
      comments: d.num_comments ?? 0,
      tags: d.subreddit ? [`r/${d.subreddit}`] : [],
    }));
}

export const ARCTIC_SHIFT = 'https://arctic-shift.photon-reddit.com';
const ARCTIC_FIELDS = 'id,title,selftext,score,num_comments,created_utc,subreddit,over_18';
/**
 * Arctic Shift's full-text search ("is there an app" in r/iosapps) times out on the archive's side with a 422
 * "Timeout. Maybe slow down a bit" even on the first request, while a plain subreddit listing answers in ~2 s.
 * So the keyless path only lists posts (paging back through the week) and finds the "is there an app" requests
 * itself (analyze.ts reads every post's text for them).
 */
export const ARCTIC_PAGES = 3;

interface ArcticPost {
  id?: string;
  title?: string;
  selftext?: string;
  score?: number;
  num_comments?: number;
  created_utc?: number;
  subreddit?: string;
  over_18?: boolean;
}

/** Arctic Shift's `{data, error}` answer to items; NSFW, removed and deleted posts are left out. */
export function parseArcticShift(raw: unknown): RadarItem[] {
  const data = (raw as { data?: ArcticPost[] | null })?.data;
  if (!Array.isArray(data)) return [];
  return data
    .filter((d) => d.id && d.title && d.subreddit && !d.over_18)
    .map((d) => {
      const body = d.selftext === '[removed]' || d.selftext === '[deleted]' ? '' : (d.selftext ?? '');
      return {
        id: `reddit:${d.id}`,
        source: 'reddit',
        kind: 'post' as const,
        title: String(d.title),
        text: clip(body),
        url: `https://www.reddit.com/r/${d.subreddit}/comments/${d.id}/`,
        at: d.created_utc ? new Date(d.created_utc * 1000).toISOString() : null,
        score: d.score ?? 0,
        comments: d.num_comments ?? 0,
        tags: [`r/${d.subreddit}`],
      };
    });
}

const defaultSleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/**
 * One Arctic Shift query. Its "Timeout. Maybe slow down a bit" (422), 429, 5xx, our own timeout and dropped
 * connections are retried twice, 5 s then 15 s later; the last try narrows to 25 posts from the last 2 days.
 */
async function arcticQuery(ctx: CollectCtx, params: Record<string, string>): Promise<RadarItem[]> {
  const sleep = ctx.sleep ?? defaultSleep;
  // Busy subreddits time out on the archive's side; its docs say to narrow those, so the last try asks for less.
  const narrow = {
    ...params,
    limit: '25',
    after: new Date(ctx.now.getTime() - 2 * 86_400_000).toISOString().slice(0, 10),
  };
  let last = '';
  for (const [wait, p] of [
    [0, params],
    [5_000, params],
    [15_000, narrow],
  ] as const) {
    if (wait) await sleep(wait);
    const url = `${ARCTIC_SHIFT}/api/posts/search?${new URLSearchParams(p)}`;
    let r: Awaited<ReturnType<typeof ctx.http.get>>;
    try {
      // Its queries can take 10-30 s when the archive is busy.
      r = await ctx.http.get(url, { timeoutMs: 45_000 });
    } catch (e) {
      // A client timeout or a dropped connection: worth another try.
      last = e instanceof Error ? e.message : String(e);
      continue;
    }
    let parsed: { data?: unknown; error?: string | null } | null = null;
    try {
      parsed = JSON.parse(r.body) as { data?: unknown; error?: string | null };
    } catch {
      parsed = null;
    }
    if (r.ok && parsed && Array.isArray(parsed.data)) return parseArcticShift(parsed);
    last = parsed?.error ? `${parsed.error} (HTTP ${r.status})` : `HTTP ${r.status}`;
    if (r.status !== 422 && r.status !== 429 && r.status < 500) break;
  }
  throw new Error(`Arctic Shift: ${last}`);
}

/** One subreddit's week, newest first, paging back with `before` (up to ARCTIC_PAGES × 100 posts). */
async function arcticWeek(ctx: CollectCtx, subreddit: string, after: string): Promise<RadarItem[]> {
  const out: RadarItem[] = [];
  let before: string | null = null;
  for (let page = 0; page < ARCTIC_PAGES; page++) {
    const params: Record<string, string> = { subreddit, after, sort: 'desc', limit: '100', fields: ARCTIC_FIELDS };
    if (before) params.before = before;
    let items: RadarItem[];
    try {
      items = await arcticQuery(ctx, params);
    } catch (e) {
      // A later page failing keeps what the earlier pages found.
      if (out.length) break;
      throw e;
    }
    out.push(...items);
    const oldest = items.at(-1)?.at;
    if (items.length < 100 || !oldest) break;
    before = String(Math.floor(new Date(oldest).getTime() / 1000));
  }
  return out;
}

/** The keyless path: the six subreddits' last 7 days through Arctic Shift (requests for apps are found locally). */
export async function collectArcticShift(ctx: CollectCtx): Promise<CollectResult> {
  const after = new Date(ctx.now.getTime() - 7 * 86_400_000).toISOString().slice(0, 10);
  const r = await gather(
    SUBREDDITS,
    (subreddit) => arcticWeek(ctx, subreddit, after),
    (subreddit) => `r/${subreddit}`,
  );
  const seen = new Set<string>();
  return { ...r, items: r.items.filter((i) => !seen.has(i.id) && !!seen.add(i.id)) };
}

export async function collectReddit(ctx: CollectCtx): Promise<CollectResult> {
  const id = ctx.secret('REDDIT_CLIENT_ID');
  const secret = ctx.secret('REDDIT_CLIENT_SECRET');
  if (!id || !secret) return collectArcticShift(ctx);
  const tok = await ctx.http.get('https://www.reddit.com/api/v1/access_token', {
    method: 'POST',
    ttlMs: 0,
    headers: {
      Authorization: `Basic ${Buffer.from(`${id}:${secret}`).toString('base64')}`,
      'Content-Type': 'application/x-www-form-urlencoded',
    },
    body: 'grant_type=client_credentials',
  });
  let token = '';
  try {
    token = String((JSON.parse(tok.body) as { access_token?: string }).access_token ?? '');
  } catch {
    token = '';
  }
  if (!tok.ok || !token) return { items: [], errors: [`OAuth token refused (HTTP ${tok.status})`] };
  const headers = { Authorization: `bearer ${token}` };
  const urls = [
    ...SUBREDDITS.map((s) => `https://oauth.reddit.com/r/${s}/top?t=week&limit=50&raw_json=1`),
    ...COMPLAINT_SEARCHES.map(
      (q) =>
        `https://oauth.reddit.com/search?${new URLSearchParams({ q, sort: 'top', t: 'week', limit: '50', type: 'link', raw_json: '1' })}`,
    ),
  ];
  const r = await gather(
    urls,
    async (u) => parseRedditListing(await ctx.http.json(u, { headers })),
    (u) => new URL(u).pathname,
  );
  // The same post can come from a subreddit and a search.
  const seen = new Set<string>();
  return { ...r, items: r.items.filter((i) => !seen.has(i.id) && !!seen.add(i.id)) };
}
