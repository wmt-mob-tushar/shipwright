/**
 * GitHub's REST search API (https://docs.github.com/rest/search, no token: 10 searches a minute): repositories
 * created in the last 7 days, most starred first — what developers are building right now (momentum, not demand).
 */
import { type CollectCtx, type CollectResult, clip, gather, type RadarItem } from './types';

export const githubQueries = (now: Date): string[] => {
  const since = new Date(now.getTime() - 7 * 86_400_000).toISOString().slice(0, 10);
  return [
    `created:>${since} topic:android`,
    `created:>${since} topic:ios`,
    `created:>${since} app in:description stars:>20`,
  ];
};

export const githubUrl = (q: string) =>
  `https://api.github.com/search/repositories?${new URLSearchParams({ q, sort: 'stars', order: 'desc', per_page: '30' })}`;

interface Repo {
  full_name?: string;
  html_url?: string;
  description?: string | null;
  stargazers_count?: number;
  forks_count?: number;
  created_at?: string;
  topics?: string[];
  language?: string | null;
}

export function parseGithub(raw: unknown): RadarItem[] {
  const items = (raw as { items?: Repo[] })?.items;
  if (!Array.isArray(items)) return [];
  return items
    .filter((r) => r.full_name && r.html_url)
    .map((r) => ({
      id: `gh:${r.full_name}`,
      source: 'github',
      kind: 'repo' as const,
      title: String(r.full_name),
      text: clip(r.description ?? '', 300),
      url: String(r.html_url),
      at: r.created_at ?? null,
      score: r.stargazers_count ?? 0,
      comments: r.forks_count ?? 0,
      tags: [...(r.topics ?? []), r.language ?? ''].filter(Boolean),
    }));
}

export async function collectGithub(ctx: CollectCtx): Promise<CollectResult> {
  const r = await gather(
    githubQueries(ctx.now),
    async (q) => parseGithub(await ctx.http.json(githubUrl(q), { headers: { Accept: 'application/vnd.github+json' } })),
    (q) => q,
  );
  const seen = new Set<string>();
  return { ...r, items: r.items.filter((i) => !seen.has(i.id) && !!seen.add(i.id)) };
}
