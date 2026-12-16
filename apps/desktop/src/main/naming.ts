/**
 * Naming and brand (P3, right after G2): the brand namer's candidates (docs/10-marketing/names.json), the zero-token
 * checks run after it (App Store and Google Play collisions, domains over RDAP, trademark links, ASO keyword fit,
 * title limits, social handles) and the weighted final score that ranks them.
 *
 * The checks never spend tokens and never fake a result: anything that could not be checked (offline, blocked, a
 * TLD without RDAP) is "not-checked" and scores neutral. Results are cached per check for 24 h in
 * docs/10-marketing/names-checks.json, which is also what the UI reads.
 */

import { resolveNs } from 'node:dns/promises';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

export const NAMES_JSON = 'docs/10-marketing/names.json';
export const NAMES_MD = 'docs/10-marketing/names.md';
export const CHECKS_JSON = 'docs/10-marketing/names-checks.json';
export const CHECK_LOG = '.shipwright/logs/brand_check.log';
/** A check result is reused for this long (not-checked results are always retried). */
export const CHECK_TTL_MS = 24 * 3_600_000;
/** App Store app name and Google Play title limits (characters). */
export const TITLE_MAX = { appStore: 30, play: 30 } as const;
export const MIN_CANDIDATES = 10;

// ---------------------------------------------------------------- the agent's file

export const STYLES = ['descriptive', 'invented', 'compound', 'metaphor', 'evocative', 'acronym', 'other'] as const;
export type NameStyle = (typeof STYLES)[number];

export interface AgentScores {
  memorability: number;
  pronounceability: number;
  relevance: number;
  distinctiveness: number;
}

export interface NameCandidate {
  name: string;
  style: NameStyle;
  rationale: string;
  tagline: string;
  /** "<Name>: <benefit>", the store title that carries the keywords (≤ 30 characters). */
  storeTitle?: string;
  positioning: string;
  scores: AgentScores;
  /** 1 for the pipeline's run, 2+ for "Generate more like this". */
  batch: number;
  likeOf: string | null;
}

export interface Palette {
  name: string;
  mood: string;
  colors: string[];
}

export interface NamesDoc {
  generatedAt: string | null;
  keywords: string[];
  candidates: NameCandidate[];
  palettes: Palette[];
  iconBrief: string | null;
}

/** Lowercase letters and digits only: the key names are compared and cached by. */
export const norm = (s: string): string =>
  s
    .normalize('NFKD')
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '');

const str = (v: unknown, max = 600): string => (typeof v === 'string' ? v.trim().slice(0, max) : '');
const score10 = (v: unknown): number => {
  const n = typeof v === 'number' ? v : Number.parseFloat(String(v ?? ''));
  return Number.isFinite(n) ? Math.max(0, Math.min(10, Math.round(n * 10) / 10)) : 5;
};

/** Reads names.json leniently: bad entries are dropped, scores clamped to 0–10, duplicates (same letters) merged. */
export function parseNames(text: string): NamesDoc | null {
  let raw: Record<string, unknown>;
  try {
    raw = JSON.parse(text) as Record<string, unknown>;
  } catch {
    return null;
  }
  if (!raw || typeof raw !== 'object') return null;
  const seen = new Set<string>();
  const candidates: NameCandidate[] = [];
  for (const c of Array.isArray(raw.candidates) ? (raw.candidates as Record<string, unknown>[]) : []) {
    const name = str(c?.name, 60);
    const key = norm(name);
    if (!name || !key || seen.has(key)) continue;
    seen.add(key);
    const s = (c.scores ?? {}) as Record<string, unknown>;
    const style = str(c.style, 30).toLowerCase() as NameStyle;
    candidates.push({
      name,
      style: STYLES.includes(style) ? style : 'other',
      rationale: str(c.rationale),
      tagline: str(c.tagline, 120),
      ...(str(c.storeTitle, 60) ? { storeTitle: str(c.storeTitle, 60) } : {}),
      positioning: str(c.positioning, 300),
      scores: {
        memorability: score10(s.memorability),
        pronounceability: score10(s.pronounceability),
        relevance: score10(s.relevance),
        distinctiveness: score10(s.distinctiveness),
      },
      batch: typeof c.batch === 'number' && c.batch >= 1 ? Math.floor(c.batch) : 1,
      likeOf: str(c.likeOf, 60) || null,
    });
  }
  const palettes = (Array.isArray(raw.palettes) ? (raw.palettes as Record<string, unknown>[]) : [])
    .map((p) => ({
      name: str(p?.name, 60),
      mood: str(p?.mood, 200),
      colors: (Array.isArray(p?.colors) ? (p.colors as unknown[]) : [])
        .map((x) => str(x, 9))
        .filter((x) => /^#[0-9a-f]{6}$/i.test(x))
        .slice(0, 6),
    }))
    .filter((p) => p.name && p.colors.length)
    .slice(0, 5);
  return {
    generatedAt: str(raw.generatedAt, 40) || null,
    keywords: (Array.isArray(raw.keywords) ? (raw.keywords as unknown[]) : [])
      .map((k) => str(k, 60))
      .filter(Boolean)
      .slice(0, 20),
    candidates,
    palettes,
    iconBrief: str(raw.iconBrief, 2000) || null,
  };
}

const readText = (p: string): string | null => {
  try {
    return existsSync(p) ? readFileSync(p, 'utf8') : null;
  } catch {
    return null;
  }
};

export function readNames(appPath: string): NamesDoc | null {
  const t = readText(join(appPath, NAMES_JSON));
  return t === null ? null : parseNames(t);
}

/** What is wrong with the agent's names.json (the step re-runs on these). */
export function namesProblems(appPath: string): string[] {
  const t = readText(join(appPath, NAMES_JSON));
  if (t === null) return [];
  const doc = parseNames(t);
  if (!doc) return [`${NAMES_JSON} (not valid JSON)`];
  if (doc.candidates.length < MIN_CANDIDATES)
    return [`${NAMES_JSON} (${doc.candidates.length} candidates, at least ${MIN_CANDIDATES} needed)`];
  // Short brand names, not phrases: a list of mostly long names is sent back (NAME_STYLE).
  const long = doc.candidates.filter((c) => !shortName(c.name)).map((c) => c.name);
  if (long.length > 2)
    return [
      `${NAMES_JSON} (${long.length} names are phrases, not short brand names: ${long.slice(0, 5).join(', ')}. Use one word or two short words joined, at most 14 characters; at most 2 longer ones)`,
    ];
  return [];
}

/** A modern app name: at most 2 words and 14 characters. */
export const shortName = (name: string): boolean => {
  const t = name.trim();
  return t.length <= 14 && t.split(/\s+/).length <= 2;
};

/** Competitor app names from the research verdict. */
export function competitorsOf(appPath: string): string[] {
  try {
    const v = JSON.parse(readText(join(appPath, 'docs/02-research/verdict.json')) ?? '{}') as {
      competitors?: { app?: unknown }[];
    };
    return (v.competitors ?? []).map((c) => str(c?.app, 80)).filter(Boolean);
  } catch {
    return [];
  }
}

/** Keywords to fit: the names file's own list plus the ASO keyword table when the listing step wrote one. */
export function keywordsOf(appPath: string, doc: NamesDoc | null): string[] {
  const out = [...(doc?.keywords ?? [])];
  try {
    const aso = JSON.parse(readText(join(appPath, 'docs/10-marketing/aso-keywords.json')) ?? '{}') as {
      keywords?: { keyword?: unknown; placedIn?: unknown }[];
    };
    for (const k of aso.keywords ?? []) if (k?.placedIn !== 'Skip') out.push(str(k?.keyword, 60));
  } catch {
    /* no table yet */
  }
  const seen = new Set<string>();
  return out.filter((k) => k && !seen.has(k.toLowerCase()) && seen.add(k.toLowerCase()));
}

// ---------------------------------------------------------------- zero-token checks

export type StoreStatus = 'clear' | 'similar' | 'taken' | 'not-checked';
export type DomainStatus = 'available' | 'taken' | 'not-checked';
export const TLDS = ['com', 'app', 'io'] as const;
export type Tld = (typeof TLDS)[number];

export interface StoreCheck {
  status: StoreStatus;
  /** The closest titles found (up to 5). */
  hits: { title: string; by: string | null; url: string | null }[];
  note: string | null;
  link: string;
  at: string;
}

export interface DomainCheck {
  tld: Tld;
  domain: string;
  status: DomainStatus;
  note: string | null;
  link: string;
  at: string;
}

export interface NameChecks {
  name: string;
  appStore: StoreCheck;
  play: StoreCheck;
  domains: DomainCheck[];
  /**
   * US trademarks from the USPTO search: taken (a live mark with this exact name), similar (live marks close to
   * it), clear (none live in the US), manual (the search could not run). EU and WIPO stay as links.
   */
  trademark: {
    status: 'clear' | 'similar' | 'taken' | 'manual';
    links: { label: string; url: string }[];
    hits?: { mark: string; owner: string | null; classes: string[]; status: string | null }[];
    note?: string | null;
    at?: string;
  };
  keywords: { matched: string[]; inName: string[]; score: number };
  length: {
    chars: number;
    appStoreOk: boolean;
    playOk: boolean;
    charsOk: boolean;
    /** "Name: tagline" fits a 30-character title. */
    titleFits: boolean;
    score: number;
    notes: string[];
  };
  social: { label: string; url: string }[];
  /** The competitor name this one is too close to, if any. */
  competitor: string | null;
}

export interface ChecksFile {
  checkedAt: string;
  results: Record<string, NameChecks>;
}

/** The part of a store title before its subtitle ("Plantly: Plant Care" → "Plantly"). */
const titleBase = (t: string) => t.split(/\s*[:|–—]\s*|\s+-\s+/)[0] ?? t;

/** Whether store titles collide with a name: the same name ("taken"), or one that contains it ("similar"). */
export function collisionOf(name: string, titles: string[]): Exclude<StoreStatus, 'not-checked'> {
  const n = norm(name);
  if (!n) return 'clear';
  let similar = false;
  for (const t of titles) {
    const base = norm(titleBase(t));
    const full = norm(t);
    if (base === n || full === n) return 'taken';
    if ((n.length >= 4 && full.includes(n)) || (base.length >= 5 && n.includes(base))) similar = true;
  }
  return similar ? 'similar' : 'clear';
}

/** Edit distance (small strings only). */
export function distance(a: string, b: string): number {
  if (a === b) return 0;
  const row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    let prev = row[0] as number;
    row[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const cur = row[j] as number;
      row[j] = Math.min((row[j] as number) + 1, (row[j - 1] as number) + 1, prev + (a[i - 1] === b[j - 1] ? 0 : 1));
      prev = cur;
    }
  }
  return row[b.length] as number;
}

/** The competitor name a candidate is too close to (same letters, one inside the other, or 1–2 edits away). */
export function competitorClash(name: string, competitors: string[]): string | null {
  const n = norm(name);
  if (n.length < 3) return null;
  for (const c of competitors) {
    const k = norm(titleBase(c));
    if (k.length < 3) continue;
    if (k === n) return c;
    if (Math.min(k.length, n.length) >= 4 && (k.includes(n) || n.includes(k))) return c;
    const len = Math.max(k.length, n.length);
    if (len >= 5 && distance(k, n) <= (len >= 8 ? 2 : 1)) return c;
  }
  return null;
}

const stem = (w: string) => (w.length > 5 ? w.slice(0, w.length - 2) : w);
const wordsOf = (s: string) =>
  s
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((w) => w.length >= 3);

/**
 * ASO keyword fit, 0–10: 2 points for each keyword whose stem is in the name, 1 for one only in the tagline;
 * 4 points is a full score. No keywords to compare with: a neutral 5.
 */
export function keywordFit(
  name: string,
  tagline: string,
  keywords: string[],
): { matched: string[]; inName: string[]; score: number } {
  if (!keywords.length) return { matched: [], inName: [], score: 5 };
  const n = norm(name);
  const tag = wordsOf(tagline);
  const inName: string[] = [];
  const matched: string[] = [];
  for (const k of keywords) {
    const ws = wordsOf(k).map(stem);
    if (!ws.length) continue;
    if (ws.some((w) => n.includes(w))) {
      inName.push(k);
      matched.push(k);
    } else if (ws.some((w) => tag.some((t) => t.startsWith(w) || w.startsWith(stem(t))))) matched.push(k);
  }
  const points = inName.length * 2 + (matched.length - inName.length);
  return { matched, inName, score: Math.min(10, Math.round((points / 4) * 100) / 10) };
}

/** Store title limits and characters, 0–10: fits both stores (6), plus 4 for 4–12 characters or 2 for 13–18. */
export function lengthCheck(name: string, tagline: string): NameChecks['length'] {
  const chars = [...name].length;
  const appStoreOk = chars <= TITLE_MAX.appStore && chars >= 2;
  const playOk = chars <= TITLE_MAX.play && chars >= 2;
  const charsOk = /^[\p{L}\p{N}][\p{L}\p{N} &'.!+-]*$/u.test(name) && name === name.trim();
  const titleFits = !!tagline && [...`${name}: ${tagline}`].length <= TITLE_MAX.appStore;
  const notes: string[] = [];
  if (!appStoreOk) notes.push(`App Store name limit is ${TITLE_MAX.appStore}`);
  if (!playOk) notes.push(`Google Play title limit is ${TITLE_MAX.play}`);
  if (!charsOk) notes.push('Use letters, digits and spaces only');
  // Short brand names score best (one word of 4-10 letters); phrases of 3+ words score low (NAME_STYLE).
  const words = name.trim().split(/\s+/).length;
  if (words > 2) notes.push('A phrase, not a brand name: use one or two short words');
  let score =
    appStoreOk && playOk
      ? words === 1 && chars >= 4 && chars <= 10
        ? 10
        : words <= 2 && chars >= 4 && chars <= 12
          ? 8
          : words <= 2 && chars <= 18
            ? 5
            : 2
      : 0;
  if (!charsOk) score = Math.max(0, score - 3);
  return { chars, appStoreOk, playOk, charsOk, titleFits, score, notes };
}

export function trademarkLinks(name: string): NameChecks['trademark'] {
  const q = encodeURIComponent(name);
  return {
    status: 'manual',
    links: [
      { label: 'USPTO', url: `https://tmsearch.uspto.gov/search/search-results?query=${q}&section=default` },
      { label: 'EUIPO', url: `https://euipo.europa.eu/eSearch/#basic/1+1+1+1/100+100+100+100/${q}` },
      { label: 'WIPO', url: `https://branddb.wipo.int/en/quicksearch?by=brandName&v=${q}` },
    ],
  };
}

export function socialLinks(name: string): NameChecks['social'] {
  const h = norm(name);
  return [
    { label: `@${h} · Instagram`, url: `https://www.instagram.com/${h}/` },
    { label: `@${h} · X`, url: `https://x.com/${h}` },
    { label: `@${h} · TikTok`, url: `https://www.tiktok.com/@${h}` },
  ];
}

export const appStoreLink = (name: string) => `https://apps.apple.com/us/search?term=${encodeURIComponent(name)}`;
export const playLink = (name: string) =>
  `https://play.google.com/store/search?q=${encodeURIComponent(name)}&c=apps&hl=en&gl=US`;
const itunesUrl = (name: string) =>
  `https://itunes.apple.com/search?term=${encodeURIComponent(name)}&entity=software&limit=10&country=us`;
const rdapUrl = (domain: string) => `https://rdap.org/domain/${domain}`;

/** Identifies the client; Google Play serves its search page to it. */
export const USER_AGENT = 'Mozilla/5.0 (compatible; Shipwright/0.1; app name check)';

type Fetch = (url: string, init?: RequestInit) => Promise<Response>;

export interface CheckDeps {
  fetch?: Fetch;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  /** Milliseconds between requests to one service. iTunes allows about 20 calls a minute. */
  gapMs?: Partial<Record<'itunes' | 'play' | 'rdap' | 'uspto', number>>;
  /** DNS name servers of a domain (for TLDs without an RDAP service, e.g. .io). */
  resolveNs?: (domain: string) => Promise<string[]>;
  timeoutMs?: number;
}

const GAPS = { itunes: 3200, play: 1500, rdap: 1500, uspto: 1200 };
/** Defaults under any call's own deps (tests set a no-wait sleep here for the pipeline step). */
export const checkDefaults: CheckDeps = {};

/** Runs calls one at a time with a gap between them (one limiter per service). */
function limiter(gap: number, sleep: (ms: number) => Promise<void>) {
  let tail: Promise<unknown> = Promise.resolve();
  let first = true;
  return <T>(fn: () => Promise<T>): Promise<T> => {
    const run = tail.then(async () => {
      if (!first && gap > 0) await sleep(gap);
      first = false;
      return fn();
    });
    tail = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  };
}

const why = (e: unknown) => {
  const m = (e as Error)?.message ?? String(e);
  return /abort|timeout/i.test(m)
    ? 'timed out'
    : /fetch failed|ENOTFOUND|EAI_AGAIN|ECONN|network/i.test(m)
      ? 'offline'
      : m.slice(0, 80);
};

const decode = (s: string) =>
  s
    .replace(/&amp;/g, '&')
    .replace(/&#39;|&#x27;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>');

/** Titles on a Google Play search page; null when the page isn't one (consent wall, captcha, new markup). */
export function playTitles(html: string): string[] | null {
  const titles = [...html.matchAll(/class="DdYX5">([^<]+)</g)].map((m) => decode(m[1] ?? '').trim()).filter(Boolean);
  if (/No results for/.test(html)) return [];
  return titles.length ? titles : null;
}

export async function checkAppStore(name: string, f: Fetch, at: string, timeoutMs: number): Promise<StoreCheck> {
  const base = { link: appStoreLink(name), at };
  try {
    const r = await f(itunesUrl(name), { signal: AbortSignal.timeout(timeoutMs) });
    if (!r.ok) return { ...base, status: 'not-checked', hits: [], note: `iTunes Search answered ${r.status}` };
    const j = (await r.json()) as { results?: { trackName?: string; sellerName?: string; trackViewUrl?: string }[] };
    const list = (j.results ?? []).filter((x) => typeof x.trackName === 'string');
    const status = collisionOf(
      name,
      list.map((x) => x.trackName as string),
    );
    const hits = list
      .filter((x) => collisionOf(name, [x.trackName as string]) !== 'clear')
      .slice(0, 5)
      .map((x) => ({ title: x.trackName as string, by: x.sellerName ?? null, url: x.trackViewUrl ?? null }));
    return { ...base, status, hits, note: `${list.length} apps for "${name}" in the US store` };
  } catch (e) {
    return { ...base, status: 'not-checked', hits: [], note: why(e) };
  }
}

export async function checkPlay(name: string, f: Fetch, at: string, timeoutMs: number): Promise<StoreCheck> {
  const base = { link: playLink(name), at };
  try {
    const r = await f(playLink(name), {
      signal: AbortSignal.timeout(timeoutMs),
      headers: { 'User-Agent': USER_AGENT, 'Accept-Language': 'en-US,en;q=0.8' },
    });
    if (!r.ok) return { ...base, status: 'not-checked', hits: [], note: `Google Play answered ${r.status}` };
    const titles = playTitles(await r.text());
    if (titles === null)
      return { ...base, status: 'not-checked', hits: [], note: 'Google Play did not return a search page' };
    return {
      ...base,
      status: collisionOf(name, titles),
      hits: titles
        .filter((t) => collisionOf(name, [t]) !== 'clear')
        .slice(0, 5)
        .map((title) => ({ title, by: null, url: null })),
      note: `${titles.length} apps on the first results page`,
    };
  } catch (e) {
    return { ...base, status: 'not-checked', hits: [], note: why(e) };
  }
}

/**
 * RDAP through rdap.org: it redirects to the registry's RDAP server, which answers 200 (registered) or 404 (no
 * such domain, so likely available). rdap.org itself answering 404 means it knows no RDAP server for the TLD
 * (.io today): not checked.
 */
export async function checkDomain(
  label: string,
  tld: Tld,
  f: Fetch,
  at: string,
  timeoutMs: number,
  ns: (domain: string) => Promise<string[]> = resolveNs,
  sleep: (ms: number) => Promise<void> = (ms) => new Promise((r) => setTimeout(r, ms)),
): Promise<DomainCheck> {
  const domain = `${label}.${tld}`;
  const base = { tld, domain, at, link: `https://lookup.icann.org/en/lookup?name=${domain}` };
  if (!label || label.length > 63) return { ...base, status: 'not-checked', note: 'not a valid domain label' };
  try {
    // rdap.org refuses (403) a client without a user agent, which is every plain fetch.
    const headers = { 'user-agent': USER_AGENT, accept: 'application/rdap+json' };
    // Too many requests (429): wait as long as the server asks (at most 10 s) and try once more.
    const get = async (url: string, init: RequestInit) => {
      const r = await f(url, { ...init, headers, signal: AbortSignal.timeout(timeoutMs) });
      if (r.status !== 429) return r;
      const after = Number(r.headers.get('retry-after'));
      await sleep(Math.min(10_000, Number.isFinite(after) && after > 0 ? after * 1000 : 3000));
      return f(url, { ...init, headers, signal: AbortSignal.timeout(timeoutMs) });
    };
    const r = await get(rdapUrl(domain), { redirect: 'manual' });
    let final = r;
    if (r.status >= 300 && r.status < 400) {
      const loc = r.headers.get('location');
      if (!loc) return await dnsCheck(domain, base, ns);
      final = await get(loc, {});
    } else if (r.status === 404) return await dnsCheck(domain, base, ns);
    if (final.status === 200) return { ...base, status: 'taken', note: 'registered' };
    if (final.status === 404) return { ...base, status: 'available', note: 'not registered (likely available)' };
    // Still refused or failing: DNS tells registered from free without the registry.
    return await dnsCheck(domain, base, ns);
  } catch (e) {
    // No network (or a timeout): nothing is known, so nothing is claimed.
    return { ...base, status: 'not-checked', note: why(e) };
  }
}

/**
 * For a TLD with no RDAP service (.io): a registered domain has name servers in DNS; no such domain in DNS means
 * it is very likely free (a registered domain without DNS is rare), so it says to confirm at a registrar.
 */
async function dnsCheck(
  domain: string,
  base: Pick<DomainCheck, 'tld' | 'domain' | 'at' | 'link'>,
  ns: (domain: string) => Promise<string[]>,
): Promise<DomainCheck> {
  try {
    const servers = await ns(domain);
    return servers.length
      ? { ...base, status: 'taken', note: 'registered (it has DNS name servers)' }
      : { ...base, status: 'available', note: 'no name servers in DNS (likely available; confirm at a registrar)' };
  } catch (e) {
    const code = (e as { code?: string }).code;
    if (code === 'ENOTFOUND' || code === 'ENODATA')
      return { ...base, status: 'available', note: 'not in DNS (likely available; confirm at a registrar)' };
    return { ...base, status: 'not-checked', note: `DNS lookup failed (${code ?? why(e)})` };
  }
}

const usptoUrl = 'https://tmsearch.uspto.gov/prod-stage-v1-0-0/tmsearch';

/**
 * US trademarks for a name from the USPTO trademark search (the same search its website runs): live marks only.
 * An exact live word mark is taken, other live marks matching the words are similar, none is clear.
 */
export async function checkTrademark(
  name: string,
  f: Fetch,
  at: string,
  timeoutMs: number,
): Promise<NameChecks['trademark']> {
  const links = trademarkLinks(name).links;
  try {
    const r = await f(usptoUrl, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'user-agent': USER_AGENT },
      body: JSON.stringify({
        query: {
          bool: {
            must: [
              { term: { alive: true } },
              {
                bool: {
                  should: [
                    { match_phrase: { WM: { query: name, boost: 5 } } },
                    { match_phrase: { WM: { query: norm(name), boost: 5 } } },
                    { match: { WM: { query: name, operator: 'and' } } },
                  ],
                },
              },
            ],
          },
        },
        size: 10,
        _source: { includes: ['wordmark', 'alive', 'ownerName', 'internationalClass', 'statusDescription'] },
      }),
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!r.ok) return { status: 'manual', links, note: `USPTO answered ${r.status}`, at };
    const body = (await r.json()) as { hits?: { hits?: { source?: Record<string, unknown> }[] } };
    const hits = (body.hits?.hits ?? [])
      .map((h) => h.source ?? {})
      .filter((x) => x.alive !== false && typeof x.wordmark === 'string')
      .map((x) => ({
        mark: x.wordmark as string,
        owner: Array.isArray(x.ownerName) ? String(x.ownerName[0] ?? '').replace(/\s*\(.*$/, '') || null : null,
        classes: Array.isArray(x.internationalClass) ? (x.internationalClass as string[]).slice(0, 4) : [],
        status: typeof x.statusDescription === 'string' ? x.statusDescription : null,
      }));
    const exact = hits.filter((h) => norm(h.mark) === norm(name));
    if (exact.length)
      return { status: 'taken', links, hits: exact.slice(0, 5), note: `live US mark: ${exact[0]!.mark}`, at };
    if (hits.length)
      return { status: 'similar', links, hits: hits.slice(0, 5), note: `${hits.length} similar live US marks`, at };
    return { status: 'clear', links, hits: [], note: 'no live US mark with these words (EU and WIPO: see links)', at };
  } catch (e) {
    return { status: 'manual', links, note: why(e), at };
  }
}

const fresh = (at: string | undefined, now: number) => !!at && now - Date.parse(at) < CHECK_TTL_MS;

export function readChecks(appPath: string): ChecksFile | null {
  try {
    const j = JSON.parse(readText(join(appPath, CHECKS_JSON)) ?? 'null') as ChecksFile | null;
    return j && typeof j === 'object' && j.results ? j : null;
  } catch {
    return null;
  }
}

/**
 * Checks every candidate in names.json (reusing results younger than 24 h that were checked), writes
 * names-checks.json and a log. Network calls are rate-limited per service.
 */
export async function runNameChecks(
  appPath: string,
  deps: CheckDeps = {},
): Promise<{ ok: boolean; summary: string; log: string; checked: number; reused: number; notChecked: number }> {
  deps = { ...checkDefaults, ...deps };
  const f: Fetch = deps.fetch ?? ((u, i) => fetch(u, i));
  const now = deps.now ?? Date.now;
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const timeoutMs = deps.timeoutMs ?? 12_000;
  const gaps = { ...GAPS, ...deps.gapMs };
  const lim = {
    itunes: limiter(gaps.itunes, sleep),
    play: limiter(gaps.play, sleep),
    rdap: limiter(gaps.rdap, sleep),
    uspto: limiter(gaps.uspto, sleep),
  };
  const ns = deps.resolveNs ?? resolveNs;
  const doc = readNames(appPath);
  const log: string[] = [];
  const writeLog = () => {
    mkdirSync(join(appPath, '.shipwright', 'logs'), { recursive: true });
    writeFileSync(join(appPath, CHECK_LOG), `${log.join('\n')}\n`);
  };
  if (!doc?.candidates.length) {
    log.push(`No candidates: ${NAMES_JSON} is missing or empty.`);
    writeLog();
    return { ok: false, summary: 'No name candidates to check', log: CHECK_LOG, checked: 0, reused: 0, notChecked: 0 };
  }
  const prev = readChecks(appPath)?.results ?? {};
  const keywords = keywordsOf(appPath, doc);
  const competitors = competitorsOf(appPath);
  const t = now();
  const at = new Date(t).toISOString();
  let reused = 0;
  let checked = 0;
  const results: Record<string, NameChecks> = {};
  await Promise.all(
    doc.candidates.map(async (c) => {
      const key = norm(c.name);
      const old = prev[key];
      const keep = <T extends { status: string; at: string }>(x: T | undefined) =>
        x && x.status !== 'not-checked' && fresh(x.at, t) ? x : undefined;
      const oldApple = keep(old?.appStore);
      const oldPlay = keep(old?.play);
      const oldTm =
        old?.trademark && old.trademark.status !== 'manual' && fresh(old.trademark.at, t) ? old.trademark : undefined;
      const [appStore, play, trademark, ...domains] = await Promise.all([
        oldApple ?? lim.itunes(() => checkAppStore(c.name, f, at, timeoutMs)),
        oldPlay ?? lim.play(() => checkPlay(c.name, f, at, timeoutMs)),
        oldTm ?? lim.uspto(() => checkTrademark(c.name, f, at, timeoutMs)),
        ...TLDS.map((tld) => {
          const o = keep(old?.domains?.find((d) => d.tld === tld));
          return o ?? lim.rdap(() => checkDomain(key, tld, f, at, timeoutMs, ns, sleep));
        }),
      ]);
      const fromCache = [oldApple, oldPlay].filter(Boolean).length;
      reused += fromCache;
      checked += 2 - fromCache;
      results[key] = {
        name: c.name,
        appStore: appStore as StoreCheck,
        play: play as StoreCheck,
        domains: domains as DomainCheck[],
        trademark: trademark as NameChecks['trademark'],
        keywords: keywordFit(c.name, c.tagline, keywords),
        length: lengthCheck(c.name, c.tagline),
        social: socialLinks(c.name),
        competitor: competitorClash(c.name, competitors),
      };
    }),
  );
  const file: ChecksFile = { checkedAt: at, results };
  mkdirSync(dirname(join(appPath, CHECKS_JSON)), { recursive: true });
  writeFileSync(join(appPath, CHECKS_JSON), `${JSON.stringify(file, null, 2)}\n`);
  const notChecked = Object.values(results).reduce(
    (n, r) =>
      n +
      [r.appStore, r.play, ...r.domains].filter((x) => x.status === 'not-checked').length +
      (r.trademark.status === 'manual' ? 1 : 0),
    0,
  );
  const ranked = rankNames(doc, file);
  log.push(
    `Name checks · ${at}`,
    `${doc.candidates.length} candidates · keywords: ${keywords.join(', ') || 'none'} · competitors: ${competitors.join(', ') || 'none'}`,
    `Store lookups: ${checked} new, ${reused} from the 24 h cache · ${notChecked} checks could not run (marked not checked)`,
    '',
    ...ranked.map(
      (r) =>
        `${String(r.final).padStart(3)}  ${r.candidate.name.padEnd(24)} App Store ${r.checks?.appStore.status ?? '-'} · Play ${r.checks?.play.status ?? '-'} · ${(r.checks?.domains ?? []).map((d) => `${d.domain} ${d.status}`).join(' · ')} · US trademark ${r.checks?.trademark.status ?? '-'}${r.capped ? ` · capped: ${r.capped}` : ''}`,
    ),
    '',
    FORMULA_TEXT,
  );
  writeLog();
  const top = ranked[0];
  return {
    ok: true,
    summary: `${ranked.length} names checked${top ? `; top: ${top.candidate.name} (${top.final})` : ''}${notChecked ? `; ${notChecked} not checked` : ''}`,
    log: CHECK_LOG,
    checked,
    reused,
    notChecked,
  };
}

// ---------------------------------------------------------------- final score

/** Weights of the final score (sum 100). Each part is 0–10 and counts weight × part / 10. */
export const WEIGHTS = {
  memorability: 15,
  pronounceability: 10,
  relevance: 15,
  distinctiveness: 10,
  appStore: 12,
  play: 12,
  domain: 10,
  keywords: 8,
  length: 8,
} as const;
export type Part = keyof typeof WEIGHTS;

const STORE_VALUE: Record<StoreStatus, number> = { clear: 10, similar: 5, taken: 0, 'not-checked': 5 };
const DOMAIN_VALUE: Record<Tld, number> = { com: 6, app: 2.5, io: 1.5 };

export const FORMULA_TEXT = `Final score (0-100) = sum of weight x part / 10, each part 0-10:
memorability 15, pronounceability 10, relevance 15, distinctiveness 10 (the namer's own scores; distinctiveness at most 3 when the name is close to a competitor's),
App Store 12 and Google Play 12 (clear 10, similar 5, taken 0, not checked 5),
domains 10 (.com 6, .app 2.5, .io 1.5 when likely available; half when not checked),
ASO keyword fit 8, length and characters 8 (one word of 4-10 letters 10, two short words 8, longer 5, a phrase of 3+ words 2).
Caps: the same name already on either store, or a live US trademark with the same name, caps the score at 49; a name over the 30-character title limit caps it at 39.`;

export interface RankedName {
  candidate: NameCandidate;
  checks: NameChecks | null;
  parts: Record<Part, number>;
  final: number;
  capped: string | null;
}

/** Final score of one candidate. Without checks, the check parts score neutral (5). */
export function scoreName(c: NameCandidate, k: NameChecks | null): Omit<RankedName, 'candidate' | 'checks'> {
  const domain = k
    ? k.domains.reduce(
        (n, d) => n + (d.status === 'available' ? 1 : d.status === 'not-checked' ? 0.5 : 0) * DOMAIN_VALUE[d.tld],
        0,
      )
    : 5;
  const parts: Record<Part, number> = {
    memorability: c.scores.memorability,
    pronounceability: c.scores.pronounceability,
    relevance: c.scores.relevance,
    distinctiveness: k?.competitor ? Math.min(3, c.scores.distinctiveness) : c.scores.distinctiveness,
    appStore: k ? STORE_VALUE[k.appStore.status] : 5,
    play: k ? STORE_VALUE[k.play.status] : 5,
    domain,
    keywords: k ? k.keywords.score : 5,
    length: k ? k.length.score : lengthCheck(c.name, c.tagline).score,
  };
  let final = Math.round((Object.keys(WEIGHTS) as Part[]).reduce((n, p) => n + (WEIGHTS[p] * parts[p]) / 10, 0));
  let capped: string | null = null;
  const len = k?.length ?? lengthCheck(c.name, c.tagline);
  if (k && (k.appStore.status === 'taken' || k.play.status === 'taken') && final > 49) {
    final = 49;
    capped = `already on ${k.appStore.status === 'taken' ? 'the App Store' : 'Google Play'}`;
  }
  if (k?.trademark.status === 'taken' && final > 49) {
    final = 49;
    capped = `a live US trademark (${k.trademark.hits?.[0]?.mark ?? k.trademark.note ?? 'USPTO'})`;
  }
  if ((!len.appStoreOk || !len.playOk) && final > 39) {
    final = 39;
    capped = 'over the 30-character title limit';
  }
  return { parts, final, capped };
}

/** Candidates with their checks and final score, best first. */
export function rankNames(doc: NamesDoc, checks: ChecksFile | null): RankedName[] {
  return doc.candidates
    .map((c) => {
      const k = checks?.results[norm(c.name)] ?? null;
      return { candidate: c, checks: k, ...scoreName(c, k) };
    })
    .sort((a, b) => b.final - a.final || a.candidate.name.localeCompare(b.candidate.name));
}

/** Everything the Name and brand section and Ask Rivet read: ranked names, palettes, the icon brief. */
export function namesView(appPath: string) {
  const doc = readNames(appPath);
  const checks = readChecks(appPath);
  const ranked = doc ? rankNames(doc, checks) : [];
  return {
    exists: doc !== null,
    generatedAt: doc?.generatedAt ?? null,
    checkedAt: checks?.checkedAt ?? null,
    keywords: doc ? keywordsOf(appPath, doc) : [],
    competitors: competitorsOf(appPath),
    ranked,
    unchecked: ranked.filter((r) => !r.checks).length,
    palettes: doc?.palettes ?? [],
    iconBrief: doc?.iconBrief ?? null,
    weights: WEIGHTS,
    formula: FORMULA_TEXT,
  };
}

/** A short digest of the top names (Ask Rivet's read tool), from the two files' text. */
export function namesDigest(namesText: string | null, checksText: string | null, top = 3) {
  const doc = namesText ? parseNames(namesText) : null;
  if (!doc) return null;
  let checks: ChecksFile | null = null;
  try {
    checks = checksText ? (JSON.parse(checksText) as ChecksFile) : null;
  } catch {
    checks = null;
  }
  const ranked = rankNames(doc, checks);
  return {
    candidates: ranked.length,
    checkedAt: checks?.checkedAt ?? null,
    top: ranked.slice(0, top).map((r) => ({
      name: r.candidate.name,
      score: r.final,
      tagline: r.candidate.tagline,
      positioning: r.candidate.positioning,
      appStore: r.checks?.appStore.status ?? 'not-checked',
      play: r.checks?.play.status ?? 'not-checked',
      domains: (r.checks?.domains ?? []).map((d) => `${d.domain} ${d.status}`),
      capped: r.capped,
    })),
  };
}

// ---------------------------------------------------------------- picking a name

/** The intake with its name set: front matter `name:` and the H1 ("# Old · intake" → "# New · intake"). */
export function renameIntake(text: string, name: string, prev: string | null): string {
  const clean = name.replace(/[\r\n]/g, ' ').trim();
  let out = text;
  const fm = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/.exec(out);
  if (fm) {
    const body = fm[1] ?? '';
    const next = /^name:.*$/m.test(body) ? body.replace(/^name:.*$/m, `name: ${clean}`) : `${body}\nname: ${clean}`;
    out = `---\n${next}\n---\n${out.slice(fm[0].length)}`;
  } else out = `---\nname: ${clean}\n---\n${out}`;
  out = out.replace(/^#\s+(.+)$/m, (line, title: string) => {
    if (prev && title.includes(prev)) return `# ${title.replace(prev, clean)}`;
    const m = /^(.*?)(\s*(?:·|:|-)\s*intake.*)$/i.exec(title);
    return m ? `# ${clean}${m[2]}` : line;
  });
  return out;
}

export function writeIntakeName(appPath: string, name: string, prev: string | null): boolean {
  const p = join(appPath, 'docs', '00-intake.md');
  const text = readText(p);
  if (text === null) return false;
  writeFileSync(p, renameIntake(text, name, prev));
  return true;
}

// ---------------------------------------------------------------- prompts

const SHAPE = `{"generatedAt": "<ISO time>", "keywords": ["5-10 store search keywords from the research"],
 "candidates": [{"name": "…", "style": "descriptive" | "invented" | "compound" | "metaphor" | "evocative" | "acronym", "rationale": "why it fits, citing the research", "tagline": "≤ 30 characters", "storeTitle": "<Name>: <3-5 word benefit>, ≤ 30 characters", "positioning": "one line: for whom, what, unlike which competitor", "scores": {"memorability": 0-10, "pronounceability": 0-10, "relevance": 0-10, "distinctiveness": 0-10}}],
 "palettes": [{"name": "…", "mood": "…", "colors": ["#RRGGBB", "… 5 colours"]}],
 "iconBrief": "one paragraph: the app icon concept (shape, symbol, colours, what to avoid)"}`;

/**
 * What a modern app name looks like (2025-2026 store leaders: Lensa, Remini, Canva, Picsart, Notion, Calm, Duolingo,
 * Arc, Linear): short, ownable, a brand rather than a sentence. The store title carries the keywords instead.
 */
export const NAME_STYLE = `What makes a good name here (the owner found long descriptive names weak):
- One word, or two short words joined into one (Roomify-style compounds are fine, "Same Room New Look" is not). 4 to 10 letters is the sweet spot; never more than 2 words or 14 characters.
- A brand, not a description: ownable, easy to say on first sight, works as an app icon label (under 12 characters shows in full on a phone home screen) and as a .com or .app domain.
- Modern feel: invented words with a real root (Latin, Greek, a sound), clipped words, a vivid metaphor, or a verb that becomes the action ("Canva", "Lensa", "Calm", "Arc"). No dated tricks: no "-ly"/"-ify"/"-ster" pile-ups, no dropped vowels (Flickr-style), no "My…", "…App", "…Pro", "AI …" prefixes, no full sentences.
- At most 2 of the candidates may be descriptive; the rest invented, compound, metaphor or evocative.
- Put the keywords in the store title instead: give each a "storeTitle" of the form "<Name>: <3-5 word benefit>" (at most 30 characters), e.g. "Lumo: AI Room Makeover".`;

/** The brand namer's task in P3, right after G2. */
export function namesPrompt(app: string): string {
  return `You are the brand namer for ${app}. Read docs/00-intake.md, docs/02-research/verdict.json (competitors, audience, SWOT, market) and docs/02-research/verdict.md, and docs/10-marketing/aso-keywords.json, each if present.

Suggest 12 candidate names (10 to 15) for the app. Each name: letters and digits only (one space at most), easy to say and spell, nothing that copies or nearly copies a competitor in verdict.json. Score each yourself, honestly, 0-10: memorability, pronounceability, relevance to the category and its keywords, distinctiveness against the competitors' names.
${NAME_STYLE}
Do not search the stores, domains or trademarks yourself: a script checks every name after you, with no tokens.

Write docs/10-marketing/names.json, valid JSON (no comments, no trailing commas), exactly this shape:
${SHAPE}
Give 3 palettes and the icon brief (text only, no images).
Write docs/10-marketing/names.md (front matter status: draft, owner: brand-namer, summary: one line) for people: the candidates in a table (name, style, tagline, why), your top three first, then the palettes and the icon brief.`;
}

/** "Generate more like this": more candidates in the spirit of one name, added to the same file. */
export function moreNamesPrompt(app: string, like: string, note: string | null, batch: number): string {
  return `You are the brand namer for ${app}. The owner likes the candidate "${like}" in docs/10-marketing/names.json and wants more names like it.${note ? `\nTheir note: ${note}` : ''}

Read docs/10-marketing/names.json, docs/02-research/verdict.json and docs/00-intake.md. Add 5 new candidates in the spirit of "${like}" to the "candidates" array, each with "batch": ${batch} and "likeOf": "${like.replace(/"/g, '')}", the same fields and honest scores as the others.
${NAME_STYLE} Keep every existing entry exactly as it is; do not repeat a name already in the file. Keep the JSON valid (no comments, no trailing commas). Add the new names to docs/10-marketing/names.md.
Do not check stores or domains yourself: a script does that. When done, reply with a three-line summary.`;
}

/** Ask Rivet, before the app exists: names from the chat's brief, written into the chat's working folder. */
export function briefNamesPrompt(
  brief: {
    name?: string;
    idea?: string;
    audience?: string;
    mustHave?: string[];
    money?: string;
  },
  note: string | null,
): string {
  const lines = [
    brief.name && `Working name: ${brief.name}`,
    brief.idea && `Idea: ${brief.idea}`,
    brief.audience && `Audience: ${brief.audience}`,
    brief.mustHave?.length && `Must-have: ${brief.mustHave.join('; ')}`,
    brief.money && `Money: ${brief.money}`,
  ].filter(Boolean);
  return `You are the brand namer for a new mobile app that does not exist yet. The brief:
${lines.join('\n') || '(no brief yet: ask nothing, name it from the files in ./files)'}${note ? `\nThe owner's note: ${note}` : ''}

Files the owner attached are in ./files; read them if any. Find the main competitors in this category from what you know (name them; no invented numbers).

Suggest 12 candidate names (10 to 15). Each name: letters and digits only (one space at most), easy to say and spell, not a copy of a competitor. Score each yourself, honestly, 0-10: memorability, pronounceability, relevance, distinctiveness against the competitors.
${NAME_STYLE}
Do not search the stores, domains or trademarks yourself: a script checks every name after you, with no tokens.

Write docs/10-marketing/names.json in this folder, valid JSON (no comments, no trailing commas), exactly this shape:
${SHAPE}
Write nothing else. When done, reply with a three-line summary.`;
}
