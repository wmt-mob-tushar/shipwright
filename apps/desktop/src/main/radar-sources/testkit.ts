/** Test helpers: recorded fixtures and a fake fetch that serves them (no network in tests). */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createHttp } from './http';
import type { CollectCtx } from './types';

export const fixture = (name: string): string => readFileSync(join(import.meta.dirname, 'fixtures', name), 'utf8');

export type Route = [RegExp, string | { status: number; body?: string }];

/** A fetch that answers from routes (first match) and records every request; unknown URLs answer 404. */
export function fakeFetch(routes: Route[]) {
  const calls: { url: string; init?: RequestInit }[] = [];
  const fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    calls.push({ url, init });
    const hit = routes.find(([re]) => re.test(url))?.[1];
    if (hit === undefined) return new Response('not found', { status: 404 });
    if (typeof hit === 'string') return new Response(hit, { status: 200 });
    return new Response(hit.body ?? '', { status: hit.status });
  }) as typeof globalThis.fetch;
  return { fetch, calls };
}

export function ctxFor(routes: Route[], secrets: Record<string, string> = {}, now = new Date('2026-12-10T08:00:00Z')) {
  const f = fakeFetch(routes);
  const ctx: CollectCtx = {
    http: createHttp({ fetch: f.fetch, sleep: async () => {} }),
    now,
    secret: (n) => secrets[n] ?? null,
  };
  return { ctx, calls: f.calls };
}
