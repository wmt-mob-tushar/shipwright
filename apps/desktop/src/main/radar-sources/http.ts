/**
 * The radar's polite HTTP client: one honest User-Agent, a minimum gap between requests to the same host (each
 * host's published rate limit), a 20 s timeout, and a 24 h cache (Shipwright's SQLite cache) so a second run the
 * same day costs the sources nothing. Only successful responses are cached.
 */
import type { GetOptions, Http, HttpResponse } from './types';

export const RADAR_UA = 'ShipwrightRadar/1.0 (+desktop app; reads public feeds once a day)';
export const DAY_MS = 86_400_000;

/**
 * Minimum gap between two requests to a host, from each provider's docs:
 * Apple's iTunes Search API "approximately 20 calls per minute"; GitHub search without a token 10 a minute;
 * Reddit's Data API 100 a minute (OAuth); Arctic Shift one every 2 s; Algolia (HN) 10,000 an hour; the rest one a second to be polite.
 */
export const HOST_GAP_MS: Record<string, number> = {
  'itunes.apple.com': 3_100,
  'rss.marketingtools.apple.com': 1_000,
  'api.github.com': 6_100,
  'oauth.reddit.com': 700,
  'www.reddit.com': 1_000,
  // Arctic Shift asks for "a couple of requests per second" at most; it is a free volunteer service.
  'arctic-shift.photon-reddit.com': 2_000,
  'hn.algolia.com': 400,
  'www.googleapis.com': 300,
};
const DEFAULT_GAP_MS = 1_000;

export interface HttpCache {
  peek<T>(key: string): T | null;
  put(key: string, value: unknown, opts?: { ttlMs?: number; tags?: string[] }): void;
}

export interface HttpDeps {
  fetch?: typeof fetch;
  cache?: HttpCache | null;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
  gaps?: Record<string, number>;
  timeoutMs?: number;
}

export function createHttp(deps: HttpDeps = {}): Http {
  const doFetch = deps.fetch ?? globalThis.fetch;
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const now = deps.now ?? Date.now;
  const gaps = { ...HOST_GAP_MS, ...deps.gaps };
  /** Per host: when the next request may start (a promise chain keeps concurrent callers in line). */
  const queue = new Map<string, Promise<void>>();
  const last = new Map<string, number>();

  const slot = (host: string): Promise<void> => {
    const prev = queue.get(host) ?? Promise.resolve();
    const next = prev.then(async () => {
      const gap = gaps[host] ?? DEFAULT_GAP_MS;
      const wait = (last.get(host) ?? 0) + gap - now();
      if (wait > 0) await sleep(wait);
      last.set(host, now());
    });
    queue.set(
      host,
      next.catch(() => undefined),
    );
    return next;
  };

  const get = async (url: string, opts: GetOptions = {}): Promise<HttpResponse> => {
    const ttl = opts.ttlMs ?? DAY_MS;
    const key = `radar:http:${opts.method ?? 'GET'}:${opts.cacheKey ?? url}`;
    if (ttl > 0) {
      const hit = deps.cache?.peek<string>(key);
      if (typeof hit === 'string') return { ok: true, status: 200, body: hit, cached: true };
    }
    const host = new URL(url).host;
    await slot(host);
    const timeout = opts.timeoutMs ?? deps.timeoutMs ?? 20_000;
    const once = (ms: number) =>
      doFetch(url, {
        method: opts.method ?? 'GET',
        headers: {
          'User-Agent': RADAR_UA,
          Accept: 'application/json, application/xml, text/xml, */*',
          ...opts.headers,
        },
        ...(opts.body !== undefined ? { body: opts.body } : {}),
        signal: AbortSignal.timeout(ms),
      });
    // A timeout or a dropped connection gets one more try with twice the time (slow chart feeds); an answer such as
    // 404 or 429 is never retried here.
    let res: Response;
    try {
      res = await once(timeout);
    } catch (e) {
      const name = (e as Error).name;
      if (
        name !== 'TimeoutError' &&
        name !== 'AbortError' &&
        !/fetch failed|ECONNRESET|socket/i.test(String((e as Error).message))
      )
        throw e;
      await slot(host);
      res = await once(timeout * 2);
    }
    const body = await res.text();
    if (res.ok && ttl > 0) deps.cache?.put(key, body, { ttlMs: ttl, tags: ['radar'] });
    return { ok: res.ok, status: res.status, body, cached: false };
  };

  const text = async (url: string, opts?: GetOptions) => {
    const r = await get(url, opts);
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    return r.body;
  };

  return {
    get,
    text,
    json: async <T>(url: string, opts?: GetOptions) => {
      const body = await text(url, opts);
      try {
        return JSON.parse(body) as T;
      } catch {
        throw new Error('the response was not JSON');
      }
    },
  };
}
