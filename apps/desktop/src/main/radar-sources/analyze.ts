/**
 * The radar's zero-token analysis: normalized items → pain clusters (TF-IDF + greedy cosine grouping), breakout
 * apps (rank jumps between daily chart snapshots), and an opportunity score per cluster with its sub-scores and
 * every source link. The Scout model only writes prose over the result (./digest); every number here is computed.
 *
 * Opportunity score (0-10, one decimal) = weighted mean of the sub-scores that could be measured (a sub-score with
 * no data, e.g. competition when the App Store search was off, is left out and the weights renormalize):
 *
 *   demand       0.30  10·log10(1 + 5·mentions + upvotes + 2·comments) / log10(2501), +0.5 per extra source (≤10)
 *   pain         0.20  10 · share of items that complain ("I wish", "frustrating", "no app", 1-3★ reviews …)
 *   competition  0.20  10 − 2.5·strong − 1·established − 0.25·small apps found by App Store search
 *                      (strong = ≥10k ratings and ≥4.3★, established = ≥500 ratings); +1.5 when the cluster holds
 *                      unhappy reviews of existing apps (users are there but unserved); 10 = open field
 *   momentum     0.10  2·launches + 1.5·repos + 1.5·videos + 3·trending searches + 3·breakout apps that match (≤10)
 *   recency      0.10  10 · mean(e^(−age in days / 7)) over the cluster's dated items
 *   monetization 0.10  2.5·"would pay / subscription / $" mentions + 1.5·paid competitors (≤10)
 */
import type { RadarItem } from './types';

export const SCORE_WEIGHTS = {
  demand: 0.3,
  pain: 0.2,
  competition: 0.2,
  momentum: 0.1,
  recency: 0.1,
  monetization: 0.1,
} as const;
export type SubScoreKey = keyof typeof SCORE_WEIGHTS;
export type SubScores = Record<SubScoreKey, number | null>;

const STOP = new Set(
  `a about above after again against all also am an and any are aren as at be because been before being below
  between both but by can cannot could did do does doing don down during each even ever every few for from further
  get gets getting got had has have having he her here hers him his how however i if in into is isn it its itself
  just let lets like me more most my myself no nor not now of off on once only or other our ours out over own same
  she should so some such than that the their theirs them then there these they this those through to too under
  until up very was we were what when where which while who whom why will with would you your yours yourself
  app apps application applications idea ideas anyone someone something anything thing things wish wished want
  wants wanted need needs needed looking look make makes made build built building use used using uses good great
  best better new one two first really much many lot lots way ways time times day days year years people person
  know think thought feel help please thanks thank anybody everyone everything ask show hn reddit post posts
  question questions does doesn did didn isn wasn won can't don't i'm i've it's that's there's what's you're
  would've could've via per etc yes yeah maybe actually still back go going gone come take see seem seems say
  said tell try tried trying work works worked working same well sure since though ever never always often
  free paid make easy simple simply own via within without app's iphone ios android google apple store play
  somebody anyone's whatever`.split(/\s+/),
);

/** A light suffix stripper: "receipts" → "receipt", "splitting"/"splitter" → "split", "reminders" → "remind". */
export function stem(word: string): string {
  let w = word;
  if (w.length > 4 && w.endsWith('ies')) return `${w.slice(0, -3)}y`;
  if (w.endsWith('sses')) w = w.slice(0, -2);
  else if (w.length > 3 && w.endsWith('s') && !/(ss|us|is)$/.test(w)) w = w.slice(0, -1);
  for (const suf of ['ing', 'er', 'ed']) {
    if (w.endsWith(suf) && w.length - suf.length >= 4) {
      w = w.slice(0, -suf.length);
      if (/([^aeiouslz])\1$/.test(w)) w = w.slice(0, -1);
      break;
    }
  }
  return w;
}

/** Words of 3+ letters without stop words, as [stem, the word as written]. */
export function words(text: string): [string, string][] {
  return text
    .toLowerCase()
    .replace(/https?:\/\/\S+/g, ' ')
    .replace(/[^a-z0-9'\s-]/g, ' ')
    .split(/[\s-]+/)
    .map((w) => w.replace(/^'+|'+$/g, '').replace(/'s$/, ''))
    .filter((w) => w.length >= 3 && !/^\d+$/.test(w) && !STOP.has(w))
    .map((w) => [stem(w), w] as [string, string])
    .filter(([st]) => st.length >= 3 && !STOP.has(st));
}

/** Stems of the words that carry meaning ("I wish there was an app for receipts" → ["receipt"]). */
export const tokens = (text: string): string[] => words(text).map(([st]) => st);

export const PAIN_RE =
  /\b(i wish|wish there (was|were)|is there an app|there'?s no app|no app (that|for)|can'?t find (an|a) (app|tool)|frustrat\w*|annoy\w*|terrible|broken|keeps crashing|doesn'?t work|too expensive|waste of money|unusable|struggl\w*|pain point)\b/i;
export const PAY_RE =
  /\b((would|will|happy to|willing to|i'?d) pay|subscri\w+|paywall|pricing|premium|pro version|one[- ]time (fee|purchase)|\$\s?\d+)\b/i;

type Vec = Map<string, number>;

const norm = (v: Vec): Vec => {
  let s = 0;
  for (const x of v.values()) s += x * x;
  const n = Math.sqrt(s) || 1;
  return new Map([...v].map(([k, x]) => [k, x / n]));
};
const cosine = (a: Vec, b: Vec): number => {
  const [small, big] = a.size < b.size ? [a, b] : [b, a];
  let d = 0;
  for (const [k, x] of small) d += x * (big.get(k) ?? 0);
  return d;
};

/** Inverse document frequencies over a set of documents (token lists). */
export function idfOf(docs: string[][]): (term: string) => number {
  const df = new Map<string, number>();
  for (const d of docs) for (const t of new Set(d)) df.set(t, (df.get(t) ?? 0) + 1);
  const n = docs.length;
  return (t) => Math.log((1 + n) / (1 + (df.get(t) ?? 0))) + 1;
}

/** TF-IDF vector of an item (title counts twice), the 12 heaviest terms, unit length. */
function vectorOf(item: Pick<RadarItem, 'title' | 'text'>, idf: (t: string) => number): Vec {
  const tf = new Map<string, number>();
  for (const t of [...tokens(item.title), ...tokens(item.title), ...tokens(item.text)]) tf.set(t, (tf.get(t) ?? 0) + 1);
  const w = [...tf].map(([t, c]) => [t, (1 + Math.log(c)) * idf(t)] as [string, number]);
  w.sort((a, b) => b[1] - a[1]);
  return norm(new Map(w.slice(0, 12)));
}

/** Items that say what people need or dislike (the rest is momentum, charts or competition). */
export const isPainItem = (i: RadarItem) => i.kind === 'post' || (i.kind === 'review' && (i.rating ?? 5) <= 3);

/** Words that make a general post about software people use (not careers, hiring or life advice). */
export const APP_RE =
  /\b(apps?|application|tool|software|extension|plugin|service|platform|website|saas|tracker|planner|reminder|widget|ios|android|iphone|ipad|mobile|phone)\b/i;
/** Threads that are about the forum itself. */
const META_RE =
  /\b(who is hiring|who wants to be hired|freelancer\? seeking freelancer|monthly thread|weekly thread)\b/i;
/** Subreddits where every post is an app request. */
const IDEA_PLACES = new Set(['r/AppIdeas', 'r/SomebodyMakeThis']);

/** A request for software ("is there an app", "alternative to", "I wish there was"). */
export const REQUEST_RE =
  /\b(is there (an?|any)|looking for (an?|a good|some)|recommend\w* (an?|for)|alternatives? to|wish (there was|there were|i had|someone)|would pay|somebody (make|build)|does anyone know (an?|of)|need (an?|some) (app|tool))\b/i;

/**
 * A pain item about an app: a store review, a post in an app-idea subreddit, a post whose title names software,
 * or a post that asks for software or complains and names software in its body. General threads (careers, hiring,
 * life advice) stay out even when their body mentions an app.
 */
export function isAppRelevant(i: RadarItem): boolean {
  if (META_RE.test(i.title)) return false;
  if (i.kind === 'review' || (i.tags ?? []).some((t) => IDEA_PLACES.has(t))) return true;
  if (APP_RE.test(i.title)) return true;
  const all = `${i.title} ${i.text}`;
  return APP_RE.test(all) && (REQUEST_RE.test(all) || PAIN_RE.test(all));
}
const engagement = (i: RadarItem) => i.score + 2 * i.comments;

export interface RawCluster {
  /** Stems, strongest first. */
  terms: string[];
  /** The same terms as people wrote them (most common spelling), for labels and App Store searches. */
  words: string[];
  items: RadarItem[];
  centroid: Vec;
}

export const SIMILARITY = 0.22;
const MAX_CLUSTERS = 40;

/**
 * Groups pain items: most engaged first, each joins the closest cluster (cosine to its centroid ≥ SIMILARITY) or
 * starts one. Single-item clusters stay only when the item itself drew attention (≥50 points or ≥20 comments).
 */
export function clusterItems(items: RadarItem[]): { clusters: RawCluster[]; idf: (t: string) => number } {
  const pain = items.filter((i) => isPainItem(i) && isAppRelevant(i));
  const idf = idfOf(pain.map((i) => [...tokens(i.title), ...tokens(i.text)]));
  // Most common spelling of each stem, for labels.
  const spell = new Map<string, Map<string, number>>();
  for (const i of pain)
    for (const [st, w] of words(`${i.title} ${i.text}`)) {
      const m = spell.get(st) ?? new Map<string, number>();
      m.set(w, (m.get(w) ?? 0) + 1);
      spell.set(st, m);
    }
  const spelled = (st: string) => [...(spell.get(st) ?? new Map([[st, 1]]))].sort((a, b) => b[1] - a[1])[0]?.[0] ?? st;
  const sorted = [...pain].sort((a, b) => engagement(b) - engagement(a));
  const clusters: { items: RadarItem[]; sum: Vec }[] = [];
  for (const it of sorted) {
    const v = vectorOf(it, idf);
    if (v.size === 0) continue;
    let best = -1;
    let bestSim = 0;
    clusters.forEach((c, k) => {
      const sim = cosine(v, norm(c.sum));
      if (sim > bestSim) {
        bestSim = sim;
        best = k;
      }
    });
    if (best >= 0 && bestSim >= SIMILARITY) {
      const c = clusters[best]!;
      c.items.push(it);
      for (const [t, x] of v) c.sum.set(t, (c.sum.get(t) ?? 0) + x);
    } else clusters.push({ items: [it], sum: new Map(v) });
  }
  const kept = clusters
    .filter((c) => c.items.length >= 2 || c.items.some((i) => i.score >= 50 || i.comments >= 20))
    .map((c) => {
      const centroid = norm(c.sum);
      const terms = [...centroid].sort((a, b) => b[1] - a[1]).map(([t]) => t);
      return { terms: terms.slice(0, 6), words: terms.slice(0, 6).map(spelled), items: c.items, centroid };
    })
    .sort((a, b) => b.items.length - a.items.length || sumEng(b.items) - sumEng(a.items))
    .slice(0, MAX_CLUSTERS);
  return { clusters: kept, idf };
}
const sumEng = (xs: RadarItem[]) => xs.reduce((a, i) => a + engagement(i), 0);

/* ---------------------------------------------------------------- breakout apps */

export interface ChartSnapshot {
  date: string;
  items: Pick<RadarItem, 'chart' | 'appId' | 'rank' | 'title' | 'url' | 'tags'>[];
}

export interface BreakoutApp {
  name: string;
  appId: string;
  url: string;
  chart: string;
  rank: number;
  /** Rank in the earlier snapshot; null = it was not in the chart then. */
  prevRank: number | null;
  /** Places climbed (new entries: chart size + 1 − rank). */
  delta: number;
  since: string;
  genre: string;
}

export const BREAKOUT_MIN_CLIMB = 10;
export const BREAKOUT_NEW_TOP = 25;

/**
 * Apps climbing a chart: today's rank against the oldest snapshot of the same chart in the last 7 days. A climb of
 * ≥10 places within the top 50, or a new entry in the top 25 of a chart that existed then, is a breakout.
 */
export function detectBreakouts(today: ChartSnapshot, history: ChartSnapshot[], days = 7): BreakoutApp[] {
  const from = new Date(new Date(`${today.date}T00:00:00Z`).getTime() - days * 86_400_000).toISOString().slice(0, 10);
  const window = history
    .filter((h) => h.date >= from && h.date < today.date)
    .sort((a, b) => a.date.localeCompare(b.date));
  const out: BreakoutApp[] = [];
  const charts = new Set(today.items.map((i) => i.chart).filter(Boolean) as string[]);
  for (const chart of charts) {
    const base = window.find((h) => h.items.some((i) => i.chart === chart));
    if (!base) continue;
    const before = new Map(base.items.filter((i) => i.chart === chart).map((i) => [i.appId, i.rank ?? 0]));
    const size = before.size;
    for (const i of today.items.filter((x) => x.chart === chart && x.appId && x.rank)) {
      const prev = before.get(i.appId) ?? null;
      const rank = i.rank ?? 0;
      const delta = prev === null ? size + 1 - rank : prev - rank;
      const hit = prev === null ? rank <= BREAKOUT_NEW_TOP : delta >= BREAKOUT_MIN_CLIMB && rank <= 50;
      if (hit)
        out.push({
          name: i.title ?? '',
          appId: i.appId ?? '',
          url: i.url ?? '',
          chart,
          rank,
          prevRank: prev,
          delta,
          since: base.date,
          genre: i.tags?.[0] ?? '',
        });
    }
  }
  return out.sort((a, b) => b.delta - a.delta).slice(0, 20);
}

/* ---------------------------------------------------------------- scoring */

export interface Competitor {
  name: string;
  url: string;
  rating: number | null;
  ratings: number;
  price: number;
}

export interface ClusterLink {
  source: string;
  kind: RadarItem['kind'];
  title: string;
  url: string;
  score: number;
  comments: number;
  at: string | null;
}

export interface RadarCluster {
  /** "c1" … in score order; the digest and ideas.json refer to clusters by it. */
  id: string;
  label: string;
  terms: string[];
  size: number;
  upvotes: number;
  comments: number;
  sources: Record<string, number>;
  /** The cluster's items, most engaged first (≤ 10). */
  items: ClusterLink[];
  /** Launches, repos, videos and trending searches that match it (≤ 6). */
  momentum: ClusterLink[];
  competitors: Competitor[];
  /** What the App Store was searched for (null = not searched). */
  searchTerm: string | null;
  score: number;
  sub: SubScores;
}

const r1 = (x: number) => Math.round(Math.min(10, Math.max(0, x)) * 10) / 10;
const link = (i: RadarItem): ClusterLink => ({
  source: i.source,
  kind: i.kind,
  title: i.title,
  url: i.url,
  score: i.score,
  comments: i.comments,
  at: i.at,
});

export function competitorsOf(apps: RadarItem[]): Competitor[] {
  return apps.map((a) => ({
    name: a.title,
    url: a.url,
    rating: a.rating ?? null,
    ratings: a.ratingCount ?? 0,
    price: a.price ?? 0,
  }));
}

export function subScores(
  c: { items: RadarItem[]; momentum: RadarItem[]; breakoutHits: number },
  competitors: Competitor[] | null,
  now: Date,
): SubScores {
  const n = c.items.length;
  const up = c.items.reduce((a, i) => a + i.score, 0);
  const com = c.items.reduce((a, i) => a + i.comments, 0);
  const distinct = new Set(c.items.map((i) => i.source)).size;
  const demand = (10 * Math.log10(1 + 5 * n + up + 2 * com)) / Math.log10(2501) + 0.5 * Math.max(0, distinct - 1);
  const complaints = c.items.filter((i) => i.kind === 'review' || PAIN_RE.test(`${i.title} ${i.text}`)).length;
  const pain = n ? (10 * complaints) / n : 0;
  const dated = c.items.filter((i) => i.at).map((i) => (now.getTime() - new Date(i.at ?? 0).getTime()) / 86_400_000);
  const recency = dated.length ? (10 * dated.reduce((a, d) => a + Math.exp(-Math.max(0, d) / 7), 0)) / dated.length : 5;
  let competition: number | null = null;
  if (competitors) {
    const strong = competitors.filter((x) => x.ratings >= 10_000 && (x.rating ?? 0) >= 4.3).length;
    const established = competitors.filter((x) => x.ratings >= 500).length - strong;
    const small = competitors.length - strong - established;
    const unhappy = c.items.some((i) => i.kind === 'review') ? 1.5 : 0;
    competition = 10 - 2.5 * strong - established - 0.25 * small + unhappy;
  }
  const kinds = (k: RadarItem['kind']) => c.momentum.filter((m) => m.kind === k).length;
  const momentum =
    2 * kinds('launch') + 1.5 * kinds('repo') + 1.5 * kinds('video') + 3 * kinds('trend') + 3 * c.breakoutHits;
  const pays = c.items.filter((i) => PAY_RE.test(`${i.title} ${i.text}`)).length;
  const paidApps = (competitors ?? []).filter((x) => x.price > 0).length;
  const monetization = 2.5 * pays + 1.5 * paidApps;
  return {
    demand: r1(demand),
    pain: r1(pain),
    competition: competition === null ? null : r1(competition),
    momentum: r1(momentum),
    recency: r1(recency),
    monetization: r1(monetization),
  };
}

/** Weighted mean of the measured sub-scores (see the header for the weights). */
export function opportunity(sub: SubScores): number {
  let w = 0;
  let s = 0;
  for (const [k, weight] of Object.entries(SCORE_WEIGHTS) as [SubScoreKey, number][]) {
    const v = sub[k];
    if (v === null) continue;
    w += weight;
    s += weight * v;
  }
  return w ? r1(s / w) : 0;
}

const MOMENTUM_SIM = 0.2;

/**
 * Scores clusters: attaches momentum items (launches, repos, videos, trending searches) and breakout apps by
 * similarity, applies the competitors found per cluster (by index into `clusters`), sorts best first and numbers
 * them c1…cN.
 */
export function scoreClusters(
  raw: RawCluster[],
  ctx: {
    idf: (t: string) => number;
    momentum: RadarItem[];
    breakout?: BreakoutApp[];
    competitors?: Map<number, { term: string; apps: RadarItem[] }>;
    now: Date;
  },
): RadarCluster[] {
  const momentumVecs = ctx.momentum.map((m) => ({ m, v: vectorOf(m, ctx.idf), words: new Set(tokens(m.title)) }));
  const scored = raw.map((c, k) => {
    const top = new Set(c.terms.slice(0, 4));
    const momentum = momentumVecs
      .filter(({ m, v, words }) =>
        m.kind === 'trend'
          ? words.size > 0 && [...words].every((w) => c.terms.includes(w))
          : cosine(v, c.centroid) >= MOMENTUM_SIM,
      )
      .map(({ m }) => m);
    const breakoutHits = (ctx.breakout ?? []).filter((b) => tokens(b.name).some((w) => top.has(w))).length;
    const found = ctx.competitors?.get(k) ?? null;
    const competitors = found ? competitorsOf(found.apps) : [];
    const sub = subScores({ items: c.items, momentum, breakoutHits }, found ? competitors : null, ctx.now);
    const items = [...c.items].sort((a, b) => engagement(b) - engagement(a));
    const sources: Record<string, number> = {};
    for (const i of c.items) sources[i.source] = (sources[i.source] ?? 0) + 1;
    return {
      id: '',
      label: c.words.slice(0, 3).join(' · '),
      terms: c.words,
      size: c.items.length,
      upvotes: c.items.reduce((a, i) => a + i.score, 0),
      comments: c.items.reduce((a, i) => a + i.comments, 0),
      sources,
      items: items.slice(0, 10).map(link),
      momentum: momentum.slice(0, 6).map(link),
      competitors: competitors.slice(0, 8),
      searchTerm: found?.term ?? null,
      score: opportunity(sub),
      sub,
    } satisfies RadarCluster;
  });
  return scored.sort((a, b) => b.score - a.score || b.size - a.size).map((c, i) => ({ ...c, id: `c${i + 1}` }));
}

/** The App Store search term for a cluster: its two strongest words as people write them. */
export const searchTermOf = (c: Pick<RawCluster, 'words'>) => c.words.slice(0, 2).join(' ');
