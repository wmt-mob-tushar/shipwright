/**
 * Ideas radar (screen 11). A run has two steps:
 * 1. zero-token collectors (./radar-sources) read public APIs and feeds, cluster and score what they read, and write
 *    <SHIPWRIGHT_HOME>/radar/<date>/{signals,analysis}.json and digest.md;
 * 2. the Scout session (a light role, free providers first) gets only the digest (≤4k tokens) and writes ideas.json
 *    there; it is non-interactive: retried once, then marked failed with the reason (run.json).
 * The screen only shows what a run read or wrote. The schedule is off until the user turns it on.
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import type { ClusterLink, Competitor, SubScores } from './radar-sources/analyze';
import { type RadarAnalysis, readAnalysis } from './radar-sources/collect';
import { RADAR_SOURCES, type RadarSourceDef } from './radar-sources/registry';
import { type RunState, readRunState } from './radar-sources/scout';

/**
 * The places the radar reads live in ./radar-sources/registry (one entry per source, each with its own switch);
 * the zero-token collectors next to it read them, and the Scout only writes prose over their digest.
 */
export { RADAR_SOURCES, type RadarSourceDef };

export interface RadarSource {
  id: string;
  label: string;
  on: boolean;
  note: string;
  tone: RadarSourceDef['tone'];
  url: string | null;
  /** False = listed but never read; `reason` says why. */
  available: boolean;
  /** Keychain secrets it needs (empty = none). */
  needsKey: string[];
  reason: string | null;
  kind: NonNullable<RadarSourceDef['kind']> | null;
  docs: string | null;
}

/** 0 = Sunday … 6 = Saturday, as Date#getDay. */
export type Weekday = 0 | 1 | 2 | 3 | 4 | 5 | 6;

export interface RadarConfig {
  /** The scheduled run is on. "Run now" works either way. */
  enabled: boolean;
  /** Weekdays the run happens on (sorted, unique). */
  days: Weekday[];
  /** Wall-clock time of the run, "HH:MM" (24 h). */
  time: string;
  /** IANA time zone the days and time are in; "local" = this machine's zone. */
  tz: string;
  /** Stop the run past this spend. */
  capUsd: number;
  sources: RadarSource[];
}

const ALL_DAYS: Weekday[] = [0, 1, 2, 3, 4, 5, 6];

export const RADAR_DEFAULTS: RadarConfig = {
  enabled: false,
  days: ALL_DAYS,
  time: '07:00',
  tz: 'local',
  capUsd: 1,
  sources: RADAR_SOURCES.map((d) => ({
    id: d.id,
    label: d.label,
    on: d.available === false ? false : d.defaultOn,
    note: d.note,
    tone: d.tone,
    url: d.url ?? null,
    available: d.available !== false,
    needsKey: d.needsKey ?? [],
    reason: d.reason ?? null,
    kind: d.kind ?? null,
    docs: d.docs ?? null,
  })),
};

export const isTime = (v: unknown): v is string => typeof v === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(v);

/** A zone Intl knows, or "local". */
export function validTz(v: unknown): string {
  if (typeof v !== 'string' || !v || v === 'local') return 'local';
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: v });
    return v;
  } catch {
    return 'local';
  }
}

export function readDays(v: unknown): Weekday[] | null {
  if (!Array.isArray(v)) return null;
  return [...new Set(v.filter((d): d is Weekday => Number.isInteger(d) && d >= 0 && d <= 6))].sort((a, b) => a - b);
}

/** Settings → config. Sources follow the registry (new ones appear, removed ones drop) and keep the user's switch. */
export function readConfig(v: unknown): RadarConfig {
  const c = (v && typeof v === 'object' ? v : {}) as Partial<RadarConfig> & { hour?: unknown };
  const saved = Array.isArray(c.sources) ? c.sources : [];
  const sources = RADAR_DEFAULTS.sources.map((d) => {
    const on = saved.find((x) => x?.id === d.id)?.on;
    // An unavailable source never turns on.
    return { ...d, on: d.available && typeof on === 'boolean' ? on : d.on };
  });
  // Older settings stored a whole hour ("hour": 7): it becomes "07:00", every day.
  const hour = Number.isInteger(c.hour) && (c.hour as number) >= 0 && (c.hour as number) < 24 ? (c.hour as number) : 7;
  return {
    enabled: typeof c.enabled === 'boolean' ? c.enabled : RADAR_DEFAULTS.enabled,
    days: readDays(c.days) ?? RADAR_DEFAULTS.days,
    time: isTime(c.time) ? c.time : `${String(hour).padStart(2, '0')}:00`,
    tz: validTz(c.tz),
    capUsd: typeof c.capUsd === 'number' && c.capUsd > 0 ? c.capUsd : RADAR_DEFAULTS.capUsd,
    sources,
  };
}

export interface RadarIdea {
  title: string;
  summary: string;
  score: number;
  signals: { source: string; text: string; url: string | null }[];
  /** Pages the idea came from (threads, launches, store listings). */
  links: { label: string; url: string }[];
  scores: Partial<Record<'pain' | 'frequency' | 'willPay' | 'competition' | 'buildSize', number>>;
  estimate: string | null;
  note: string | null;
  /** Cluster ids (from the run's analysis) the idea rests on. */
  clusters: string[];
  /** The evidence in one line, as the Scout wrote it. */
  why: string | null;
  /** Computed sub-scores of its best cluster (null when it names no known cluster). */
  sub: SubScores | null;
  /** Where `score` comes from: the computed opportunity score of its clusters, or the Scout's own number. */
  scoreFrom: 'clusters' | 'scout';
  /** The posts, reviews and launches behind it, with links. */
  sources: ClusterLink[];
  /** Apps already serving it (App Store search). */
  competitors: Competitor[];
}

export interface RadarRun {
  date: string;
  path: string;
  stats: { postsRead: number | null; painClusters: number | null; breakoutApps: number | null };
  daily: { day: string; bySource: Record<string, number> }[];
  ideas: RadarIdea[];
  themes: { name: string; changePct: number }[];
  breakout: {
    name: string;
    category: string;
    launched: string;
    rating: string;
    rank: string;
    working: string;
    gap: string;
  }[];
  /** The zero-token collection of that day (null for a run without one). */
  analysis: RadarAnalysis | null;
  /** Progress and outcome of the run (null for runs written before run.json existed). */
  status: RunState | null;
  /** What the Scout noted about its sources. */
  sourcesNote: string | null;
}

const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const s = (v: unknown): string => (typeof v === 'string' ? v : '');
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
/** Only web links: anything else (file:, javascript:) is dropped. */
const url = (v: unknown): string | null => {
  const t = s(v).trim();
  if (!/^https?:\/\/\S+$/i.test(t)) return null;
  try {
    return new URL(t).href;
  } catch {
    return null;
  }
};
/** A web link written inside the text ("… https://reddit.com/r/x/comments/…"): split it out. */
const splitUrl = (text: string): { text: string; url: string | null } => {
  const m = /\s*\(?(https?:\/\/[^\s)]+)\)?\.?\s*$/i.exec(text);
  const u = m ? url(m[1]) : null;
  return u ? { text: text.slice(0, m!.index).trim(), url: u } : { text, url: null };
};
/** Compares links the way people mean them: no www., no trailing slash, query or hash. */
export const sameUrlKey = (u: string): string => {
  try {
    const x = new URL(u);
    return `${x.hostname.replace(/^(www|old|m)\./, '')}${x.pathname.replace(/\/+$/, '')}`.toLowerCase();
  } catch {
    return u;
  }
};
const obj = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' ? (v as Record<string, unknown>) : {});

/** Parses a run file; anything malformed is dropped, never invented. */
export function parseRun(date: string, path: string, text: string): RadarRun | null {
  let raw: Record<string, unknown>;
  try {
    raw = obj(JSON.parse(text));
  } catch {
    return null;
  }
  const st = obj(raw.stats);
  return {
    date,
    path,
    stats: { postsRead: num(st.postsRead), painClusters: num(st.painClusters), breakoutApps: num(st.breakoutApps) },
    daily: arr(raw.daily)
      .map(obj)
      .map((d) => ({
        day: s(d.day),
        bySource: Object.fromEntries(
          Object.entries(obj(d.bySource)).filter((e): e is [string, number] => typeof e[1] === 'number'),
        ),
      }))
      .filter((d) => d.day),
    ideas: arr(raw.ideas)
      .map(obj)
      .filter((i) => s(i.title))
      .map((i) => ({
        title: s(i.title),
        summary: s(i.summary),
        score: num(i.score) ?? 0,
        signals: arr(i.signals)
          .map(obj)
          .map((x) => {
            // Scouts sometimes put the source link at the end of the text instead of in `url`.
            const inText = splitUrl(s(x.text));
            return { source: s(x.source), text: inText.text, url: url(x.url) ?? inText.url };
          })
          .filter((x) => x.text),
        links: arr(i.links)
          .map((x) => (typeof x === 'string' ? { label: '', url: x } : obj(x)))
          .map((x) => ({ url: url(x.url), label: s(x.label) }))
          .filter((x): x is { url: string; label: string } => !!x.url)
          .map((x) => ({ url: x.url, label: x.label || new URL(x.url).hostname.replace(/^www\./, '') }))
          .slice(0, 12),
        scores: Object.fromEntries(
          Object.entries(obj(i.scores)).filter((e): e is [string, number] => typeof e[1] === 'number'),
        ),
        estimate: s(i.estimate) || null,
        note: s(i.note) || null,
        clusters: arr(i.clusters)
          .map(s)
          .filter((c) => /^c\d+$/.test(c)),
        why: s(i.why) || null,
        sub: null,
        scoreFrom: 'scout' as const,
        sources: [],
        competitors: [],
      }))
      .sort((a, b) => b.score - a.score),
    themes: arr(raw.themes)
      .map(obj)
      .map((t) => ({ name: s(t.name), changePct: num(t.changePct) ?? 0 }))
      .filter((t) => t.name),
    breakout: arr(raw.breakout)
      .map(obj)
      .map((b) => ({
        name: s(b.name),
        category: s(b.category),
        launched: s(b.launched),
        rating: s(b.rating),
        rank: s(b.rank),
        working: s(b.working),
        gap: s(b.gap),
      }))
      .filter((b) => b.name),
    analysis: null,
    status: null,
    sourcesNote: s(raw.sourcesNote) || null,
  };
}

/** Every URL the collection read (items, momentum, competitors, breakout apps, trends). */
function knownUrls(a: RadarAnalysis): Set<string> {
  const u = new Set<string>();
  for (const c of a.clusters) for (const x of [...c.items, ...c.momentum, ...c.competitors]) u.add(x.url);
  for (const b of a.breakout) u.add(b.url);
  for (const t of a.trends) u.add(t.url);
  return u;
}

/**
 * Joins the Scout's ideas with the computed analysis: an idea that names clusters takes their opportunity score,
 * sub-scores, source links and competitors; links the Scout wrote that the collection never read are dropped.
 */
export function enrichRun(run: RadarRun, a: RadarAnalysis | null): RadarRun {
  if (!a) return run;
  const byId = new Map(a.clusters.map((c) => [c.id, c]));
  const knownKeys = new Set([...knownUrls(a)].map(sameUrlKey));
  const known = { has: (u: string) => knownKeys.has(sameUrlKey(u)) };
  const ideas = run.ideas
    .map((i) => {
      const cs = i.clusters.map((id) => byId.get(id)).filter((c): c is NonNullable<typeof c> => !!c);
      const links = i.links.filter((l) => known.has(l.url));
      const signals = i.signals.map((x) => ({ ...x, url: x.url && known.has(x.url) ? x.url : null }));
      if (!cs.length) return { ...i, links, signals };
      const best = cs.reduce((m, c) => (c.score > m.score ? c : m));
      const dedupe = <T extends { url: string }>(xs: T[]) =>
        xs.filter((x, k) => xs.findIndex((y) => y.url === x.url) === k);
      return {
        ...i,
        links,
        signals,
        score: best.score,
        sub: best.sub,
        scoreFrom: 'clusters' as const,
        sources: dedupe(cs.flatMap((c) => c.items)).slice(0, 8),
        competitors: dedupe(cs.flatMap((c) => c.competitors)).slice(0, 6),
      };
    })
    .sort((x, y) => y.score - x.score);
  return {
    ...run,
    ideas,
    stats: {
      postsRead: run.stats.postsRead ?? a.total,
      painClusters: run.stats.painClusters ?? a.clusters.length,
      breakoutApps: run.stats.breakoutApps ?? a.breakout.length,
    },
    daily: run.daily.length ? run.daily : a.daily,
    analysis: a,
  };
}

export const radarDir = (home: string) => join(home, 'radar');

const RUN_FILES = ['ideas.json', 'analysis.json', 'run.json'];

/** Run dates (newest first) with something to show: the Scout's ideas.json, a collection, or a run record. */
export function runDates(home: string): string[] {
  const dir = radarDir(home);
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d) && RUN_FILES.some((f) => existsSync(join(dir, d, f))))
    .sort()
    .reverse();
}

/** One day: the Scout's ideas (if it wrote them) joined with that day's collection and run record. */
export function readRun(home: string, date: string): RadarRun | null {
  const dir = radarDir(home);
  const p = join(dir, date, 'ideas.json');
  const analysis = readAnalysis(dir, date);
  const status = readRunState(dir, date);
  let run: RadarRun | null = null;
  try {
    run = parseRun(date, p, readFileSync(p, 'utf8'));
  } catch {
    run = null;
  }
  if (!run && !analysis && !status) return null;
  const base: RadarRun = run ?? {
    date,
    path: p,
    stats: { postsRead: null, painClusters: null, breakoutApps: null },
    daily: [],
    ideas: [],
    themes: [],
    breakout: [],
    analysis: null,
    status: null,
    sourcesNote: null,
  };
  return { ...enrichRun(base, analysis), status };
}

const DOW: Record<string, Weekday> = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };

/** Wall-clock parts of an instant in a zone ("local" = the machine's). */
export function zoned(now: Date, tz: string): { date: string; dow: Weekday; minutes: number } {
  const parts = new Intl.DateTimeFormat('en-US', {
    ...(tz === 'local' ? {} : { timeZone: tz }),
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    weekday: 'short',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(now);
  const p = (t: string) => parts.find((x) => x.type === t)?.value ?? '';
  return {
    date: `${p('year')}-${p('month')}-${p('day')}`,
    dow: DOW[p('weekday')] ?? 0,
    minutes: Number(p('hour')) * 60 + Number(p('minute')),
  };
}

const toMinutes = (t: string) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));

/** The schedule's calendar day for `now` (the key "already ran today" is checked against). */
export const scheduleDay = (cfg: Pick<RadarConfig, 'tz'>, now: Date) => zoned(now, cfg.tz).date;

/** Due when the schedule is on, today is a run day, the run time has passed, and no run started this day. */
export function isDue(cfg: RadarConfig, now: Date, lastStart: string | null): boolean {
  if (!cfg.enabled || cfg.days.length === 0) return false;
  const z = zoned(now, cfg.tz);
  return cfg.days.includes(z.dow) && z.minutes >= toMinutes(cfg.time) && lastStart !== z.date;
}

/**
 * When the next scheduled run starts, or null when the schedule is off or has no days. A run that is due but has
 * not started yet (the app was closed at the time) is "now".
 */
export function nextRun(cfg: RadarConfig, now: Date, lastStart: string | null = null): Date | null {
  if (!cfg.enabled || cfg.days.length === 0) return null;
  if (isDue(cfg, now, lastStart)) return now;
  const at = toMinutes(cfg.time);
  // Walk forward minute-exact in the zone: jump to each later day's run time, adjusting for the zone's offset
  // (so DST changes land on the right wall-clock time).
  for (let k = 0; k <= 8; k++) {
    const probe = new Date(now.getTime() + k * 86_400_000);
    const z = zoned(probe, cfg.tz);
    if (!cfg.days.includes(z.dow)) continue;
    let t = probe.getTime() + (at - z.minutes) * 60_000;
    for (let i = 0; i < 2; i++) {
      const c = zoned(new Date(t), cfg.tz);
      const drift = (c.date === z.date ? 0 : c.date > z.date ? 1440 : -1440) + c.minutes - at;
      if (drift === 0) break;
      t -= drift * 60_000;
    }
    const cand = new Date(Math.floor(t / 60_000) * 60_000);
    if (cand.getTime() > now.getTime() && !(zoned(cand, cfg.tz).date === lastStart)) return cand;
  }
  return null;
}

export const localDate = (d: Date) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
