/**
 * The Scout's input: a compact text digest of one collection (sources, top clusters with their scores, links and
 * competitors, breakout apps, trending searches), capped at ~4k tokens (4 characters a token). Clusters are added
 * best first until the budget is spent, so a big day never makes a big prompt.
 */

import type { RadarCluster } from './analyze';
import type { RadarAnalysis } from './collect';

export const DIGEST_MAX_TOKENS = 4000;
export const approxTokens = (s: string) => Math.ceil(s.length / 4);

const SOURCE_STATE: Record<string, string> = {
  ok: 'ok',
  partial: 'partly failed',
  error: 'FAILED',
  'needs-key': 'needs an API key (skipped)',
  unavailable: 'not available',
  off: 'off',
};

const short = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

export function clusterBlock(c: RadarCluster, labels: Record<string, string>): string {
  const sub = Object.entries(c.sub)
    .map(([k, v]) => `${k} ${v === null ? 'n/a' : v}`)
    .join(', ');
  const srcs = Object.entries(c.sources)
    .map(([s, n]) => `${labels[s] ?? s} ${n}`)
    .join(', ');
  const lines = [
    `${c.id} "${c.label}" · score ${c.score}/10 (${sub}) · ${c.size} items (${srcs}) · ${c.upvotes} upvotes, ${c.comments} comments`,
    ...c.items
      .slice(0, 4)
      .map((i) => `  - ${short(i.title, 110)} [${labels[i.source] ?? i.source}, ${i.score}↑ ${i.comments}c] ${i.url}`),
  ];
  if (c.competitors.length)
    lines.push(
      `  competitors (App Store "${c.searchTerm}"): ${c.competitors
        .slice(0, 4)
        .map(
          (x) =>
            `${short(x.name, 40)} ${x.rating ?? '?'}★ ${x.ratings} ratings${x.price > 0 ? ` $${x.price}` : ''} ${x.url}`,
        )
        .join('; ')}`,
    );
  if (c.momentum.length)
    lines.push(
      `  momentum: ${c.momentum
        .slice(0, 3)
        .map((m) => `${short(m.title, 50)} (${labels[m.source] ?? m.source}) ${m.url}`)
        .join('; ')}`,
    );
  return lines.join('\n');
}

export function buildDigest(a: RadarAnalysis, maxTokens = DIGEST_MAX_TOKENS): string {
  const labels = Object.fromEntries(a.sources.map((s) => [s.id, s.label]));
  const head = [
    `Radar digest ${a.date}: ${a.total} items read from ${a.sources.filter((s) => s.items > 0).length} sources, ${a.clusters.length} clusters.`,
    `Sources: ${a.sources.map((s) => `${s.label} ${SOURCE_STATE[s.state] ?? s.state}${s.items ? ` (${s.items})` : ''}`).join(' · ')}`,
    'Clusters (id · opportunity score · sub-scores · items with links):',
  ].join('\n');
  const tail: string[] = [];
  if (a.breakout.length)
    tail.push(
      `Breakout apps: ${a.breakout
        .slice(0, 6)
        .map(
          (b) =>
            `${short(b.name, 40)} #${b.rank} ${b.chart} (${b.prevRank === null ? 'new' : `+${b.delta}`} since ${b.since}) ${b.url}`,
        )
        .join('; ')}`,
    );
  if (a.trends.length)
    tail.push(
      `Trending searches today: ${a.trends
        .slice(0, 8)
        .map((t) => `${t.title} (${t.geo})`)
        .join(', ')}`,
    );
  const tailText = tail.join('\n');
  let out = head;
  let added = 0;
  for (const c of a.clusters) {
    const block = clusterBlock(c, labels);
    if (approxTokens(`${out}\n${block}\n${tailText}`) > maxTokens) break;
    out += `\n${block}`;
    added++;
  }
  if (added < a.clusters.length) out += `\n(${a.clusters.length - added} smaller clusters left out to stay short.)`;
  if (tailText && approxTokens(`${out}\n${tailText}`) <= maxTokens) out += `\n${tailText}`;
  // A pathological header (hundreds of sources) is cut hard rather than overflowing the budget.
  return out.length > maxTokens * 4 ? out.slice(0, maxTokens * 4) : out;
}
