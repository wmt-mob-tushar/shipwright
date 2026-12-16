import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { readRun, runDates } from '../radar';
import { createHttp } from './http';
import { createRadarRunner } from './runner';
import {
  checkIdeas,
  type RunState,
  readRunState,
  retryPrompt,
  type ScoutDeps,
  scoutPrompt,
  settle,
  startAttempt,
  writeRunState,
} from './scout';
import { fakeFetch, fixture } from './testkit';

const DATE = '2026-12-10';
/** What the failing run actually ended with: its own task restated, ending in a question. */
const RESTATED =
  '## Objective\nFind mobile app ideas from today’s sources.\n## Work State\nNo sources read yet.\n## Next Move\nShould I start with Reddit and Product Hunt?';

function harness(behave: (n: number, cwd: string) => { state: string; finalText: string }) {
  const dir = mkdtempSync(join(tmpdir(), 'swscout-'));
  mkdirSync(join(dir, DATE), { recursive: true });
  writeFileSync(
    join(dir, DATE, 'digest.md'),
    'Radar digest 2026-12-10: 12 items.\nc1 "receipt · split" · score 7.1/10',
  );
  const started: { id: string; prompt: string; task: string }[] = [];
  const results = new Map<string, { state: string; finalText: string }>();
  const deps: ScoutDeps = {
    dir,
    now: () => new Date('2026-12-10T08:00:00Z'),
    start: ({ cwd, prompt, task }) => {
      const id = `ses_${started.length + 1}`;
      started.push({ id, prompt, task });
      results.set(id, behave(started.length, cwd));
      return id;
    },
    session: (id) => results.get(id) ?? null,
  };
  const st: RunState = {
    date: DATE,
    phase: 'collecting',
    trigger: 'manual',
    startedAt: '2026-12-10T08:00:00Z',
    finishedAt: null,
    reason: null,
    attempts: [],
  };
  writeRunState(dir, st);
  return { dir, deps, st, started, results };
}

describe('Scout prompt', () => {
  it('is a non-interactive task over the digest only', () => {
    const p = scoutPrompt(DATE, 'DIGEST BODY');
    expect(p).toContain('NON-INTERACTIVE TASK');
    expect(p).toMatch(/Never ask anything/);
    expect(p).toMatch(/Do not browse/);
    expect(p).toContain('DIGEST BODY');
    expect(p).toContain('./ideas.json');
    expect(p).not.toMatch(/WebSearch|WebFetch/);
    expect(retryPrompt(DATE, 'D', 'it ended asking a question')).toMatch(
      /previous attempt.*\(it ended asking a question\)/,
    );
  });
});

describe('Scout that stops and asks', () => {
  it('is retried once with the digest only, then the run fails with the reasons (no Needs-you)', () => {
    const { dir, deps, st, started } = harness(() => ({ state: 'ended', finalText: RESTATED }));
    startAttempt(deps, st, 'full');
    expect(readRunState(dir, DATE)?.phase).toBe('scouting');
    // First attempt ends asking: a retry starts with the digest only.
    const afterFirst = settle(deps, DATE);
    expect(afterFirst?.phase).toBe('scouting');
    expect(started).toHaveLength(2);
    expect(started[1]?.task).toContain('Scout retry');
    expect(started[1]?.prompt).toContain('The previous attempt');
    expect(started[1]?.prompt).toContain('Radar digest 2026-12-10');
    expect(afterFirst?.attempts[0]?.outcome).toMatch(/ended asking a question/);
    // The retry asks too: failed, with both reasons, and no third attempt.
    const end = settle(deps, DATE);
    expect(end?.phase).toBe('failed');
    expect(end?.reason).toMatch(/after 2 attempts: 1\) it ended asking a question.*2\) it ended asking a question/);
    expect(settle(deps, DATE)?.phase).toBe('failed');
    expect(started).toHaveLength(2);
  });

  it('is done when the retry writes ideas.json', () => {
    const { deps, st } = harness((n, cwd) => {
      if (n === 2) writeFileSync(join(cwd, 'ideas.json'), JSON.stringify({ ideas: [{ title: 'Receipt splitter' }] }));
      return { state: 'ended', finalText: n === 1 ? RESTATED : 'Wrote ideas.json with 1 ideas.' };
    });
    startAttempt(deps, st, 'full');
    settle(deps, DATE);
    expect(settle(deps, DATE)).toMatchObject({ phase: 'done', reason: null });
  });

  it('waits while the session runs, and fails at once when no account can start it', () => {
    const { deps, st } = harness(() => ({ state: 'running', finalText: '' }));
    startAttempt(deps, st, 'full');
    expect(settle(deps, DATE)?.phase).toBe('scouting');
    const h = harness(() => ({ state: 'ended', finalText: '' }));
    h.deps.start = () => {
      throw new Error('No account can run "scout-shortlist" now');
    };
    expect(startAttempt(h.deps, h.st, 'full')).toMatchObject({ phase: 'failed' });
    expect(readRunState(h.dir, DATE)?.reason).toMatch(/could not start: No account/);
  });

  it('checks ideas.json for a list and reads the sources note', () => {
    const { dir } = harness(() => ({ state: 'ended', finalText: '' }));
    expect(checkIdeas(dir, DATE).reason).toBe('ended without writing ideas.json');
    writeFileSync(join(dir, DATE, 'ideas.json'), '{nope');
    expect(checkIdeas(dir, DATE).reason).toBe('ideas.json is not valid JSON');
    writeFileSync(join(dir, DATE, 'ideas.json'), JSON.stringify({ ideas: [], sourcesNote: 'Reddit needs a key' }));
    expect(checkIdeas(dir, DATE)).toMatchObject({ ok: true, count: 0, note: 'Reddit needs a key' });
  });
});

describe('radar runner (collect → Scout → enriched run)', () => {
  it('collects every source from fixtures, gives the Scout the digest, and joins its ideas with the scores', async () => {
    const home = mkdtempSync(join(tmpdir(), 'swrun-'));
    const dir = join(home, 'radar');
    const hn = JSON.stringify({
      hits: [
        {
          objectID: '1',
          title: 'Ask HN: I wish there was an app to split receipts by item',
          points: 120,
          num_comments: 40,
          created_at_i: 1796860800,
          _tags: ['ask_hn'],
        },
        {
          objectID: '2',
          title: 'Ask HN: splitting a restaurant receipt with friends in an app is frustrating',
          points: 30,
          num_comments: 12,
          created_at_i: 1796860800,
          _tags: ['ask_hn'],
        },
        {
          objectID: '3',
          title: 'Ask HN: receipt split app that reads the photo? I would pay',
          points: 15,
          num_comments: 9,
          created_at_i: 1796860800,
          _tags: ['ask_hn'],
        },
      ],
    });
    const f = fakeFetch([
      [/hn\.algolia/, hn],
      [/producthunt/, fixture('producthunt-feed.xml')],
      [/marketingtools/, fixture('appstore-top-free-us.json')],
      [/itunes\.apple\.com\/search/, fixture('itunes-search.json')],
      [/trending\/rss/, fixture('trends-us.xml')],
      [/api\.github\.com/, fixture('github-search.json')],
    ]);
    const prompts: string[] = [];
    const nonInteractive: string[] = [];
    const runner = createRadarRunner({
      dir,
      on: () => ['reddit', 'hackernews', 'producthunt', 'stores', 'competitors', 'trends', 'github'],
      secret: () => null,
      http: createHttp({ fetch: f.fetch, sleep: async () => {} }),
      today: () => DATE,
      now: () => new Date('2026-12-10T08:00:00Z'),
      startSession: ({ cwd, prompt }) => {
        prompts.push(prompt);
        writeFileSync(
          join(cwd, 'ideas.json'),
          JSON.stringify({
            ideas: [
              {
                title: 'Receipt splitter for group dinners',
                summary: 'Snap the receipt, split by item.',
                clusters: ['c1'],
                links: [
                  { label: 'Ask HN', url: 'https://news.ycombinator.com/item?id=1' },
                  { label: 'made up', url: 'https://example.com/invented' },
                ],
              },
            ],
            sourcesNote: 'Reddit needs a key.',
          }),
        );
        return 'ses_1';
      },
      markNonInteractive: (id) => nonInteractive.push(id),
      session: () => ({ state: 'ended', finalText: 'Wrote ideas.json with 1 ideas.' }),
    });
    runner.start('manual');
    expect(runner.activity()?.phase).toBe('collecting');
    expect(() => runner.start('manual')).toThrow(/already going/);
    for (let i = 0; i < 100 && runner.activity()?.phase === 'collecting'; i++)
      await new Promise((r) => setTimeout(r, 5));
    runner.settleAll();

    expect(nonInteractive).toEqual(['ses_1']);
    expect(prompts[0]).toContain('Reddit FAILED');
    expect(prompts[0]).toContain('https://news.ycombinator.com/item?id=1');
    for (const file of ['signals.json', 'analysis.json', 'digest.md', 'ideas.json', 'run.json'])
      expect(existsSync(join(dir, DATE, file))).toBe(true);
    expect(runDates(home)).toEqual([DATE]);

    const run = readRun(home, DATE)!;
    expect(run.status?.phase).toBe('done');
    expect(run.analysis?.sources.find((s) => s.id === 'reddit')?.state).toBe('error'); // Arctic Shift not routed here
    // Google Play charts read through SerpApi now (off here: not switched on in this test); Indie Hackers has no way in.
    expect(run.analysis?.sources.find((s) => s.id === 'googleplay')?.state).not.toBe('unavailable');
    expect(run.analysis?.sources.find((s) => s.id === 'indiehackers')?.state).toBe('unavailable');
    expect(run.analysis?.counts).toMatchObject({ hackernews: 3, producthunt: 3, stores: 30, trends: 9, github: 3 });
    const c1 = run.analysis!.clusters[0]!;
    expect(c1.terms).toEqual(expect.arrayContaining(['receipt']));
    expect(c1.competitors[0]?.name).toBe('Tab - The simple bill splitter');
    const idea = run.ideas[0]!;
    expect(idea).toMatchObject({ scoreFrom: 'clusters', score: c1.score, clusters: ['c1'] });
    expect(idea.sub).toEqual(c1.sub);
    expect(idea.links.map((l) => l.url)).toEqual(['https://news.ycombinator.com/item?id=1']);
    expect(idea.sources[0]?.url).toMatch(/news\.ycombinator\.com/);
    expect(idea.competitors.length).toBeGreaterThan(0);
    expect(run.stats.postsRead).toBe(run.analysis?.total);
    expect(run.sourcesNote).toBe('Reddit needs a key.');
    // Polite: nothing was fetched from reddit.com itself (Reddit is read through Arctic Shift without keys).
    expect(f.calls.some((c) => /\/\/(www|oauth)\.reddit\.com/.test(c.url))).toBe(false);
    expect(f.calls.some((c) => c.url.startsWith('https://arctic-shift.photon-reddit.com/'))).toBe(true);
  });

  it('fetches one source without starting the Scout', async () => {
    const home = mkdtempSync(join(tmpdir(), 'swfetch-'));
    const f = fakeFetch([[/producthunt/, fixture('producthunt-feed.xml')]]);
    let sessions = 0;
    const runner = createRadarRunner({
      dir: join(home, 'radar'),
      on: () => ['producthunt'],
      secret: () => null,
      http: createHttp({ fetch: f.fetch, sleep: async () => {} }),
      today: () => DATE,
      startSession: () => `ses_${++sessions}`,
      markNonInteractive: () => {},
      session: () => null,
    });
    runner.fetchNow('producthunt');
    for (let i = 0; i < 100 && runner.activity(); i++) await new Promise((r) => setTimeout(r, 5));
    expect(sessions).toBe(0);
    expect(readRun(home, DATE)?.status?.phase).toBe('collected');
    expect(readRun(home, DATE)?.analysis?.counts).toEqual({ producthunt: 3 });
    expect(() => runner.fetchNow('nope')).toThrow(/Unknown source/);
  });
});
