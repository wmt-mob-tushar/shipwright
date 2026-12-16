import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  isDue,
  localDate,
  nextRun,
  parseRun,
  RADAR_DEFAULTS,
  RADAR_SOURCES,
  type RadarConfig,
  readConfig,
  readRun,
  runDates,
  sameUrlKey,
  scheduleDay,
  zoned,
} from './radar';

describe('radar config', () => {
  it('is off by default and keeps user changes per source', () => {
    expect(readConfig(undefined)).toEqual(RADAR_DEFAULTS);
    const c = readConfig({
      enabled: true,
      time: '09:30',
      days: [5, 1, 1, 9],
      sources: [
        { id: 'youtube', on: true },
        { id: 'x', on: true },
      ],
    });
    expect(c.enabled).toBe(true);
    expect(c.time).toBe('09:30');
    expect(c.days).toEqual([1, 5]);
    expect(c.sources.find((s) => s.id === 'youtube')?.on).toBe(true);
    // X has no free API: listed, never on.
    expect(c.sources.find((s) => s.id === 'x')).toMatchObject({ on: false, available: false });
    expect(c.sources.find((s) => s.id === 'reddit')?.on).toBe(true);
    expect(readConfig({ time: '25:00', capUsd: -1, tz: 'Mars/Base' })).toMatchObject({
      time: '07:00',
      capUsd: 1,
      tz: 'local',
    });
  });

  it('migrates the old whole-hour setting', () => {
    expect(readConfig({ enabled: true, hour: 9 })).toMatchObject({ time: '09:00', days: [0, 1, 2, 3, 4, 5, 6] });
  });

  it('follows the source registry: new sources appear, unknown ones drop', () => {
    const c = readConfig({
      sources: [
        { id: 'gone', on: true },
        { id: 'reddit', on: false },
      ],
    });
    expect(c.sources.map((s) => s.id)).toEqual(RADAR_SOURCES.map((s) => s.id));
    expect(c.sources.find((s) => s.id === 'reddit')).toMatchObject({ on: false, label: 'Reddit', tone: 'dev' });
  });
});

describe('radar schedule', () => {
  const utc = (iso: string) => new Date(iso);
  const cfg = (over: Partial<RadarConfig>): RadarConfig => ({ ...RADAR_DEFAULTS, enabled: true, tz: 'UTC', ...over });

  it('reads wall-clock parts in a zone', () => {
    expect(zoned(utc('2026-12-07T23:30:00Z'), 'UTC')).toEqual({ date: '2026-12-07', dow: 1, minutes: 1410 });
    // Kolkata is +05:30: 23:30 UTC Monday is 05:00 Tuesday there.
    expect(zoned(utc('2026-12-07T23:30:00Z'), 'Asia/Kolkata')).toEqual({ date: '2026-12-08', dow: 2, minutes: 300 });
  });

  it('is due once a day after the run time, only on run days and only when on', () => {
    const c = cfg({ time: '07:15' });
    expect(isDue(c, utc('2026-12-07T07:14:00Z'), null)).toBe(false);
    expect(isDue(c, utc('2026-12-07T07:15:00Z'), null)).toBe(true);
    expect(isDue(c, utc('2026-12-07T08:00:00Z'), '2026-12-07')).toBe(false);
    expect(isDue({ ...c, enabled: false }, utc('2026-12-07T08:00:00Z'), null)).toBe(false);
    // 2026-12-07 is a Monday.
    expect(isDue(cfg({ days: [2, 3] }), utc('2026-12-07T08:00:00Z'), null)).toBe(false);
    expect(isDue(cfg({ days: [] }), utc('2026-12-07T08:00:00Z'), null)).toBe(false);
    expect(scheduleDay(c, utc('2026-12-07T08:00:00Z'))).toBe('2026-12-07');
    expect(localDate(new Date(2026, 11, 7, 8))).toBe('2026-12-07');
  });

  it('finds the next run later today, on the next run day, or now when overdue', () => {
    const c = cfg({ time: '07:00' });
    expect(nextRun(c, utc('2026-12-07T06:00:00Z'))?.toISOString()).toBe('2026-12-07T07:00:00.000Z');
    // Ran today already: tomorrow.
    expect(nextRun(c, utc('2026-12-07T08:00:00Z'), '2026-12-07')?.toISOString()).toBe('2026-12-08T07:00:00.000Z');
    // Overdue (app was closed at 07:00): now.
    const now = utc('2026-12-07T08:00:00Z');
    expect(nextRun(c, now, '2026-12-06')).toBe(now);
    // Weekdays only, asked on Friday evening: Monday.
    const wk = cfg({ days: [1, 2, 3, 4, 5], time: '09:30' });
    expect(nextRun(wk, utc('2026-12-11T20:00:00Z'), '2026-12-11')?.toISOString()).toBe('2026-12-14T09:30:00.000Z');
    expect(nextRun({ ...c, enabled: false }, now)).toBeNull();
    expect(nextRun(cfg({ days: [] }), now)).toBeNull();
  });

  it('lands on the wall-clock time in another zone, across a DST change', () => {
    // 09:00 in Kolkata (+05:30) is 03:30 UTC.
    const k = cfg({ tz: 'Asia/Kolkata', time: '09:00' });
    expect(nextRun(k, utc('2026-12-07T00:00:00Z'))?.toISOString()).toBe('2026-12-07T03:30:00.000Z');
    // New York leaves DST on 2026-11-01: 07:00 is 11:00Z on Saturday and 12:00Z on Sunday.
    const ny = cfg({ tz: 'America/New_York', time: '07:00' });
    expect(nextRun(ny, utc('2026-10-31T12:00:00Z'), '2026-10-31')?.toISOString()).toBe('2026-11-01T12:00:00.000Z');
  });
});

describe('radar runs', () => {
  it('parses what the Scout wrote and drops malformed parts', () => {
    const r = parseRun(
      '2026-12-07',
      '/x',
      JSON.stringify({
        stats: { postsRead: 4812, painClusters: 'many' },
        ideas: [
          {
            title: 'Pet meds',
            score: 7.6,
            signals: [
              { source: 'reddit', text: '188 posts', url: 'https://www.reddit.com/r/pets' },
              { source: 'x' },
              { source: 'hn', text: 'thread', url: 'javascript:alert(1)' },
            ],
            links: ['https://www.producthunt.com/posts/petpal', { label: 'bad', url: 'file:///etc/passwd' }],
          },
          { title: 'Receipt splitter', score: 8.1, scores: { pain: 8, willPay: 'yes' } },
          { summary: 'no title' },
        ],
        themes: [{ name: 'Receipts', changePct: 212 }],
        breakout: [{ name: 'Tally Trip', category: 'Travel' }],
      }),
    );
    expect(r?.stats).toEqual({ postsRead: 4812, painClusters: null, breakoutApps: null });
    expect(r?.ideas.map((i) => i.title)).toEqual(['Receipt splitter', 'Pet meds']);
    expect(r?.ideas[0]?.scores).toEqual({ pain: 8 });
    expect(r?.ideas[1]?.signals).toEqual([
      { source: 'reddit', text: '188 posts', url: 'https://www.reddit.com/r/pets' },
      { source: 'hn', text: 'thread', url: null },
    ]);
    expect(r?.ideas[1]?.links).toEqual([{ label: 'producthunt.com', url: 'https://www.producthunt.com/posts/petpal' }]);
    expect(r?.breakout[0]?.name).toBe('Tally Trip');
    expect(parseRun('d', '/x', 'not json')).toBeNull();
  });

  it('takes a source link the Scout wrote at the end of the text, and matches known links loosely', () => {
    const run = parseRun(
      '2026-12-10',
      '/x/ideas.json',
      JSON.stringify({
        ideas: [
          {
            title: 'Renewal inbox',
            score: 7,
            signals: [
              { source: 'reddit', text: 'Tracker needs a subscription. https://www.reddit.com/r/x/comments/1a/b/' },
              { source: 'reddit', text: 'No link here' },
              { source: 'web', text: 'Bad scheme javascript:alert(1)' },
            ],
          },
        ],
      }),
    );
    const sig = run!.ideas[0]!.signals;
    expect(sig[0]).toMatchObject({
      text: 'Tracker needs a subscription.',
      url: 'https://www.reddit.com/r/x/comments/1a/b/',
    });
    expect(sig[1]?.url).toBeNull();
    expect(sig[2]?.url).toBeNull();
    expect(sameUrlKey('https://old.reddit.com/r/x/comments/1a/b')).toBe(
      sameUrlKey('https://www.reddit.com/r/x/comments/1a/b/?utm=1'),
    );
  });

  it('lists run dates newest first and reads a run', () => {
    const home = mkdtempSync(join(tmpdir(), 'swradar-'));
    for (const d of ['2026-12-05', '2026-12-07']) {
      mkdirSync(join(home, 'radar', d), { recursive: true });
      writeFileSync(join(home, 'radar', d, 'ideas.json'), JSON.stringify({ ideas: [{ title: d, score: 5 }] }));
    }
    mkdirSync(join(home, 'radar', '2026-12-08'), { recursive: true });
    expect(runDates(home)).toEqual(['2026-12-07', '2026-12-05']);
    expect(readRun(home, '2026-12-07')?.ideas[0]?.title).toBe('2026-12-07');
    expect(runDates(join(home, 'none'))).toEqual([]);
  });
});
