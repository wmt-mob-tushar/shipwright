/**
 * The radar's source registry: one entry per place it reads. The screen lists it (with a switch, status, counts
 * and last fetch), the collectors run the entries that are on and available, and the Scout's digest names them.
 * A new source is one entry here plus one collector in ./index.
 *
 * `available: false` = no lawful zero-token way to read it today (the reason says why); it is listed, never
 * faked. `needsKey` = names of OS-keychain secrets the source needs; without them it reports "needs a key".
 */
export type SourceTone = 'dev' | 'research' | 'plan' | 'qa' | 'backend' | 'mkt' | 'claude' | 'ink';

export interface RadarSourceDef {
  id: string;
  label: string;
  /** What is read there, e.g. "6 subreddits + complaint searches". */
  note: string;
  defaultOn: boolean;
  tone: SourceTone;
  /** Home page, linked from the source list. */
  url?: string;
  /** How it is read: an official API, an RSS/Atom feed, or nothing. */
  via?: 'api' | 'rss' | 'web' | 'scraper' | 'none';
  /** Demand (people asking), launches (what ships), stores (charts, reviews), momentum (trends, code, video). */
  kind?: 'demand' | 'launches' | 'stores' | 'momentum' | 'competition';
  /** Keychain secret names needed to read it. */
  needsKey?: string[];
  /** False = listed but never read (see `reason`). */
  available?: boolean;
  /** Why it is unavailable or needs a key, shown on the screen. */
  reason?: string;
  /** The provider's own docs for the endpoint used. */
  docs?: string;
}

export const RADAR_SOURCES: RadarSourceDef[] = [
  {
    id: 'reddit',
    label: 'Reddit',
    note: 'r/AppIdeas, r/SomebodyMakeThis, r/androidapps, r/iosapps, r/startups, r/SideProject + “I wish there was an app” searches',
    defaultOn: true,
    tone: 'dev',
    url: 'https://www.reddit.com',
    via: 'api',
    kind: 'demand',
    reason:
      'Read through Arctic Shift, a free public Reddit archive (reddit.com itself blocks scripts). Scores settle after ~36 h. Add REDDIT_CLIENT_ID and REDDIT_CLIENT_SECRET to use Reddit’s official API instead.',
    docs: 'https://github.com/ArthurHeitmann/arctic_shift/blob/master/api/README.md',
  },
  {
    id: 'hackernews',
    label: 'Hacker News',
    note: 'Ask HN, Show HN and “I wish there was / would pay for” stories, 14 days',
    defaultOn: true,
    tone: 'plan',
    url: 'https://news.ycombinator.com',
    via: 'api',
    kind: 'demand',
    docs: 'https://hn.algolia.com/api',
  },
  {
    id: 'producthunt',
    label: 'Product Hunt',
    note: 'today’s launches (Atom feed; votes need a developer token, not used)',
    defaultOn: true,
    tone: 'research',
    url: 'https://www.producthunt.com',
    via: 'rss',
    kind: 'launches',
    docs: 'https://www.producthunt.com/feed',
  },
  {
    id: 'stores',
    label: 'App Store charts',
    note: 'top free and top paid, US · UK · IN (rank changes day to day)',
    defaultOn: true,
    tone: 'qa',
    url: 'https://apps.apple.com/us/charts/iphone',
    via: 'api',
    kind: 'stores',
    docs: 'https://rss.marketingtools.apple.com',
  },
  {
    id: 'competitors',
    label: 'App Store search (competitors)',
    note: 'apps already serving each top cluster: rating, ratings count, price',
    defaultOn: true,
    tone: 'claude',
    url: 'https://apps.apple.com',
    via: 'api',
    kind: 'competition',
    docs: 'https://performance-partners.apple.com/search-api',
  },
  {
    id: 'appreviews',
    label: 'App Store reviews and category charts',
    note: 'top grossing in 6 categories + 1-3★ reviews of their top apps (US)',
    defaultOn: false,
    tone: 'qa',
    url: 'https://apps.apple.com',
    via: 'rss',
    kind: 'stores',
    reason:
      'Apple’s legacy RSS feeds; itunes.apple.com’s robots.txt lists /rss/ as disallowed for crawlers, so it is off until you turn it on.',
    docs: 'https://itunes.apple.com/us/rss/customerreviews/id=0/json',
  },
  {
    id: 'trends',
    label: 'Google Trends',
    note: 'trending searches today, US · UK · IN (interest over time has no public API)',
    defaultOn: true,
    tone: 'backend',
    url: 'https://trends.google.com/trending',
    via: 'rss',
    kind: 'momentum',
    docs: 'https://trends.google.com/trending/rss?geo=US',
  },
  {
    id: 'github',
    label: 'GitHub',
    note: 'new repositories of the last 7 days by stars (android, ios, apps)',
    defaultOn: true,
    tone: 'ink',
    url: 'https://github.com',
    via: 'api',
    kind: 'momentum',
    docs: 'https://docs.github.com/rest/search/search#search-repositories',
  },
  {
    id: 'youtube',
    label: 'YouTube',
    note: 'most viewed “app ideas” videos, 14 days',
    defaultOn: false,
    tone: 'mkt',
    url: 'https://www.youtube.com',
    via: 'api',
    kind: 'momentum',
    needsKey: ['YOUTUBE_API_KEY'],
    reason: 'The YouTube Data API needs an API key (free quota, Google Cloud console).',
    docs: 'https://developers.google.com/youtube/v3/docs/search/list',
  },
  {
    id: 'googlenews',
    label: 'Google News',
    note: 'app launches and app-startup funding, 7 days, US (free feed)',
    defaultOn: true,
    tone: 'research',
    url: 'https://news.google.com',
    via: 'rss',
    kind: 'momentum',
    docs: 'https://news.google.com/rss',
  },
  {
    id: 'serp',
    label: 'Google Search (SerpApi)',
    note: '“is there an app that…” and “I wish there was an app…” pages of the past week',
    defaultOn: true,
    tone: 'plan',
    url: 'https://serpapi.com',
    via: 'api',
    kind: 'demand',
    needsKey: ['SERPAPI_API_KEY'],
    reason: 'Needs a SerpApi key (free plan: 250 searches a month; about 2 a run, cached 24 h).',
    docs: 'https://serpapi.com/search-api',
  },
  {
    id: 'googleplay',
    label: 'Google Play charts (SerpApi)',
    note: 'top free and top grossing, US, 50 each (rank changes day to day)',
    defaultOn: true,
    tone: 'qa',
    url: 'https://play.google.com/store/apps',
    via: 'api',
    kind: 'stores',
    needsKey: ['SERPAPI_API_KEY'],
    reason:
      'Google Play has no public charts API; read through SerpApi with its key (about 2 searches a run, cached 24 h).',
    docs: 'https://serpapi.com/google-play-api',
  },
  {
    id: 'indiehackers',
    label: 'Indie Hackers',
    note: 'not available',
    defaultOn: false,
    tone: 'research',
    url: 'https://www.indiehackers.com',
    via: 'none',
    kind: 'demand',
    available: false,
    reason: 'No public feed: indiehackers.com answers 403 to feed requests and disallows /api/ in robots.txt.',
  },
  {
    id: 'x',
    label: 'X',
    note: 'not available',
    defaultOn: false,
    tone: 'mkt',
    url: 'https://x.com',
    via: 'none',
    kind: 'demand',
    available: false,
    reason: 'X has no free read API (search needs a paid plan).',
  },
];

export const sourceDef = (id: string) => RADAR_SOURCES.find((s) => s.id === id);
