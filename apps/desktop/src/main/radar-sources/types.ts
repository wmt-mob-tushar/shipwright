/**
 * Shared shapes of the Ideas radar collectors. A collector reads one public source with zero tokens (official JSON
 * APIs or RSS/Atom feeds only) and returns normalized items; the analysis (./analyze) clusters and scores them.
 */

export type ItemKind = 'post' | 'launch' | 'chart' | 'review' | 'trend' | 'repo' | 'video' | 'app';

/** One thing a source said, normalized. Every item keeps the page it came from. */
export interface RadarItem {
  /** Stable within the source, e.g. "hn:50815669". */
  id: string;
  /** Registry id of the source (./registry). */
  source: string;
  kind: ItemKind;
  title: string;
  /** Body or excerpt, at most ~500 characters. */
  text: string;
  url: string;
  /** ISO time it was posted/released, when the source says. */
  at: string | null;
  /** Upvotes, points, stars or views (0 when the source has none). */
  score: number;
  comments: number;
  /** Charts: position (1 = top), the chart key ("us/top-free") and the store app id. */
  rank?: number;
  chart?: string;
  appId?: string;
  /** Reviews: stars 1-5. Apps: average rating. */
  rating?: number;
  ratingCount?: number;
  /** Apps: price in the store's currency (0 = free). */
  price?: number;
  /** Subreddit, genre, query… */
  tags?: string[];
}

export interface CollectResult {
  items: RadarItem[];
  /** One line per request that failed; the collector still returns what it got. */
  errors: string[];
}

export interface HttpResponse {
  ok: boolean;
  status: number;
  body: string;
  /** Served from the 24 h cache. */
  cached: boolean;
}

export interface GetOptions {
  /** Cache lifetime; 0 = never cache. Default 24 h. */
  ttlMs?: number;
  headers?: Record<string, string>;
  /** Cache key when the URL holds a secret (an API key). */
  cacheKey?: string;
  method?: 'GET' | 'POST';
  body?: string;
  /** Per-request timeout; default the client's (20 s). */
  timeoutMs?: number;
}

export interface Http {
  get(url: string, opts?: GetOptions): Promise<HttpResponse>;
  /** GET + JSON.parse; throws with the status on a failed request or bad JSON. */
  json<T = unknown>(url: string, opts?: GetOptions): Promise<T>;
  /** GET as text; throws with the status on a failed request. */
  text(url: string, opts?: GetOptions): Promise<string>;
}

export interface CollectCtx {
  http: Http;
  now: Date;
  /** A secret from the OS keychain, or null when not stored. */
  secret: (name: string) => string | null;
  /** Waits between retries; tests pass an instant one. */
  sleep?: (ms: number) => Promise<void>;
}

export type Collector = (ctx: CollectCtx) => Promise<CollectResult>;

/** Clips text to `n` characters on a word boundary. */
export const clip = (s: string, n = 500): string => {
  const t = s.replace(/\s+/g, ' ').trim();
  if (t.length <= n) return t;
  const cut = t.slice(0, n);
  const sp = cut.lastIndexOf(' ');
  return `${(sp > n * 0.6 ? cut.slice(0, sp) : cut).trim()}…`;
};

/** Runs requests one after another and gathers items and errors; a failed request never stops the others. */
export async function gather<T>(
  jobs: T[],
  run: (job: T) => Promise<RadarItem[]>,
  label: (job: T) => string,
): Promise<CollectResult> {
  const items: RadarItem[] = [];
  const errors: string[] = [];
  for (const j of jobs) {
    try {
      items.push(...(await run(j)));
    } catch (e) {
      errors.push(`${label(j)}: ${(e as Error).message}`);
    }
  }
  return { items, errors };
}
