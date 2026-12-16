import { describe, expect, it } from 'vitest';
import {
  clusterItems,
  detectBreakouts,
  opportunity,
  SCORE_WEIGHTS,
  scoreClusters,
  searchTermOf,
  subScores,
  tokens,
} from './analyze';
import type { RadarAnalysis } from './collect';
import { approxTokens, buildDigest, DIGEST_MAX_TOKENS } from './digest';
import type { RadarItem } from './types';

const now = new Date('2026-12-10T08:00:00Z');
let n = 0;
const item = (over: Partial<RadarItem>): RadarItem => ({
  id: `t:${++n}`,
  source: 'reddit',
  kind: 'post',
  title: '',
  text: '',
  url: `https://example.com/${n}`,
  at: '2026-12-09T08:00:00Z',
  score: 10,
  comments: 2,
  // Posts from an app-idea subreddit count as app requests whatever their words.
  tags: ['r/AppIdeas'],
  ...over,
});

const receipts = [
  item({ title: 'I wish there was an app to split restaurant receipts by item', score: 400, comments: 90 }),
  item({ title: 'Splitting receipts with friends is so frustrating', text: 'receipt photo split bill' }),
  item({ title: 'Receipt splitter that reads the bill photo?', text: 'I would pay $3 for a receipt split app' }),
  item({ source: 'hackernews', title: 'Ask HN: best way to split a group dinner receipt' }),
];
const pets = [
  item({ title: 'Pet medication reminders shared with the vet', text: 'dog medication dose reminders' }),
  item({ title: 'Somebody make a dog medication tracker for the vet', text: 'missed medication doses' }),
];

describe('tokens', () => {
  it('drops stop words, urls and numbers, and folds plurals and -ing/-er forms', () => {
    expect(tokens('splitting splitter splits reminders')).toEqual(['split', 'split', 'split', 'remind']);
    expect(tokens('I wish there was an app for Receipts! https://x.y/z 2026 batteries')).toEqual([
      'receipt',
      'battery',
    ]);
  });
});

describe('clustering', () => {
  it('groups items about the same pain and labels clusters by their strongest words', () => {
    const { clusters } = clusterItems([...receipts, ...pets, item({ title: 'Random unrelated thought', score: 1 })]);
    expect(clusters).toHaveLength(2);
    expect(clusters[0]?.items).toHaveLength(4);
    expect(clusters[0]?.terms.slice(0, 2).sort()).toEqual(['receipt', 'split']);
    expect(clusters[1]?.terms).toContain('medication');
    // A lone low-engagement post is not a cluster.
    expect(clusters.flatMap((c) => c.items).some((i) => i.title.startsWith('Random'))).toBe(false);
    expect(searchTermOf(clusters[1]!)).toMatch(/medication/);
  });

  it('leaves out general threads that are not about an app', () => {
    const { clusters } = clusterItems([
      item({ tags: [], title: 'Ask HN: Is learning a waste of time?', score: 900, comments: 400 }),
      item({ tags: [], title: 'Ask HN: Who is hiring? (December 2026)', text: 'apps', score: 900, comments: 900 }),
      item({ tags: [], title: 'Is there an app that tracks dog medication?', score: 900 }),
    ]);
    expect(clusters.map((c) => c.items[0]?.title)).toEqual(['Is there an app that tracks dog medication?']);
  });

  it('keeps a single post that drew a crowd', () => {
    const { clusters } = clusterItems([item({ title: 'Offline maps for hikers', score: 900, comments: 300 })]);
    expect(clusters).toHaveLength(1);
  });

  it('counts launches, momentum and only 1-3★ reviews', () => {
    const { clusters } = clusterItems([
      item({ kind: 'review', rating: 5, title: 'Tab: love the receipt split', source: 'appreviews' }),
      item({ kind: 'launch', title: 'Receipt split launch', source: 'producthunt' }),
    ]);
    expect(clusters).toHaveLength(0);
  });
});

describe('scoring', () => {
  it('weights add up to 1 and a measured sub-score set gives the weighted mean', () => {
    expect(Object.values(SCORE_WEIGHTS).reduce((a, b) => a + b, 0)).toBeCloseTo(1);
    expect(opportunity({ demand: 10, pain: 10, competition: 10, momentum: 10, recency: 10, monetization: 10 })).toBe(
      10,
    );
    // Competition not measured: (0.3·8 + 0.2·6 + 0.1·0 + 0.1·10 + 0.1·0) / 0.8 = 5.75
    expect(
      opportunity({ demand: 8, pain: 6, competition: null, momentum: 0, recency: 10, monetization: 0 }),
    ).toBeCloseTo(5.75, 0);
  });

  it('computes sub-scores from demand, complaints, competitors, momentum, age and pay hints', () => {
    const strong = { name: 'Big', url: 'https://a', rating: 4.7, ratings: 50_000, price: 0 };
    const paid = { name: 'Paid', url: 'https://b', rating: 3.9, ratings: 800, price: 2.99 };
    const sub = subScores(
      {
        items: receipts,
        momentum: [item({ kind: 'launch' }), item({ kind: 'trend' })],
        breakoutHits: 0,
      },
      [strong, paid],
      now,
    );
    expect(sub.pain).toBe(5); // 2 of 4 items complain
    expect(sub.competition).toBe(6.5); // 10 − 2.5 (strong) − 1 (established)
    expect(sub.momentum).toBe(5); // 2 (launch) + 3 (trend)
    expect(sub.monetization).toBe(4); // 2.5 (one "would pay") + 1.5 (one paid app)
    expect(sub.recency).toBeCloseTo(10 * Math.exp(-1 / 7), 1);
    expect(sub.demand).toBeGreaterThan(7);
    expect(subScores({ items: receipts, momentum: [], breakoutHits: 0 }, null, now).competition).toBeNull();
  });

  it('scores clusters best first, numbers them and attaches competitors and momentum', () => {
    const items = [...receipts, ...pets];
    const { clusters: raw, idf } = clusterItems(items);
    const comp = new Map([
      [
        1,
        {
          term: 'medication',
          apps: [
            {
              ...item({ kind: 'app', source: 'competitors', title: 'PetMeds', url: 'https://apps.apple.com/x' }),
              rating: 4.8,
              ratingCount: 90_000,
              price: 0,
            },
          ],
        },
      ],
    ]);
    const scored = scoreClusters(raw, {
      idf,
      now,
      competitors: comp,
      momentum: [item({ kind: 'launch', source: 'producthunt', title: 'Receipt split by photo' })],
    });
    expect(scored.map((c) => c.id)).toEqual(['c1', 'c2']);
    expect(scored[0]!.score).toBeGreaterThanOrEqual(scored[1]!.score);
    const r = scored.find((c) => c.terms.includes('receipt'))!;
    expect(r.momentum.map((m) => m.title)).toEqual(['Receipt split by photo']);
    expect(r.items[0]?.score).toBe(400);
    expect(r.sources).toEqual({ reddit: 3, hackernews: 1 });
    const p = scored.find((c) => c.terms.includes('medication'))!;
    expect(p.competitors[0]).toMatchObject({ name: 'PetMeds', ratings: 90_000 });
    expect(p.searchTerm).toBe('medication');
  });
});

describe('breakout apps', () => {
  const snap = (date: string, ranks: [string, number][], chart = 'us/top-free') => ({
    date,
    items: ranks.map(([appId, rank]) => ({ chart, appId, rank, title: appId, url: `https://apps.apple.com/${appId}` })),
  });

  it('finds climbers and new entries against the oldest snapshot of the week', () => {
    const today = snap('2026-12-10', [
      ['a', 1],
      ['climber', 5],
      ['new', 8],
      ['slow', 40],
      ['newlow', 60],
    ]);
    const history = [
      snap('2026-12-01', [['climber', 99]]), // older than 7 days: ignored
      snap('2026-12-04', [
        ['a', 1],
        ['climber', 30],
        ['slow', 45],
        ['newlow', 200],
      ]),
      snap('2026-12-08', [['climber', 10]]),
    ];
    const b = detectBreakouts(today, history);
    expect(b.map((x) => x.appId)).toEqual(['climber', 'new']);
    expect(b[0]).toMatchObject({ rank: 5, prevRank: 30, delta: 25, since: '2026-12-04' });
    expect(b[1]).toMatchObject({ prevRank: null, rank: 8 });
  });

  it('needs an earlier snapshot of the same chart', () => {
    expect(detectBreakouts(snap('2026-12-10', [['x', 1]]), [snap('2026-12-09', [['x', 50]], 'gb/top-paid')])).toEqual(
      [],
    );
  });
});

describe('digest', () => {
  it('stays under the 4k-token cap on a huge day and keeps the best clusters', () => {
    const many: RadarItem[] = [];
    for (let k = 0; k < 60; k++)
      for (let j = 0; j < 5; j++)
        many.push(
          item({
            title: `topic${k}word alpha${k} beta${k} gamma${k} request number ${j} with a long description of the problem`,
            url: `https://www.reddit.com/r/AppIdeas/comments/${k}_${j}/a_rather_long_permalink_slug_for_the_post/`,
          }),
        );
    const { clusters: raw, idf } = clusterItems(many);
    const clusters = scoreClusters(raw, { idf, now, momentum: [] });
    const a: RadarAnalysis = {
      date: '2026-12-10',
      generatedAt: now.toISOString(),
      total: many.length,
      counts: { reddit: many.length },
      daily: [],
      clusters,
      breakout: [],
      trends: [{ title: 'weather', url: 'https://trends.google.com/x', traffic: 500, geo: 'US' }],
      sources: [
        { id: 'reddit', label: 'Reddit', state: 'ok', items: many.length, errors: [], lastFetch: null },
        { id: 'x', label: 'X', state: 'unavailable', items: 0, errors: [], lastFetch: null },
      ],
      chartDays: 0,
    };
    const d = buildDigest(a);
    expect(approxTokens(d)).toBeLessThanOrEqual(DIGEST_MAX_TOKENS);
    expect(d).toContain('c1 "');
    expect(d).toContain('X not available');
    expect(d).toMatch(/smaller clusters left out/);
    expect(approxTokens(buildDigest(a, 600))).toBeLessThanOrEqual(600);
  });
});
