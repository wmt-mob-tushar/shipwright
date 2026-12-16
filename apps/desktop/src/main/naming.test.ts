import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Store } from '@shipwright/store';
import { describe, expect, it } from 'vitest';
import {
  CHECKS_JSON,
  type ChecksFile,
  checkDomain,
  collisionOf,
  competitorClash,
  keywordFit,
  lengthCheck,
  type NameCandidate,
  type NameChecks,
  namesDigest,
  namesProblems,
  parseNames,
  playTitles,
  rankNames,
  renameIntake,
  runNameChecks,
  scoreName,
  WEIGHTS,
} from './naming';
import { namingRouters } from './namingapi';
import { t } from './trpc';

const cand = (name: string, s = 10, extra: Partial<NameCandidate> = {}): NameCandidate => ({
  name,
  style: 'invented',
  rationale: 'why',
  tagline: 'Water plants on time',
  positioning: 'For busy plant owners',
  scores: { memorability: s, pronounceability: s, relevance: s, distinctiveness: s },
  batch: 1,
  likeOf: null,
  ...extra,
});

const store = (status: 'clear' | 'similar' | 'taken' | 'not-checked') => ({
  status,
  hits: [],
  note: null,
  link: '',
  at: new Date().toISOString(),
});
const checks = (name: string, over: Partial<NameChecks> = {}): NameChecks => ({
  name,
  appStore: store('clear'),
  play: store('clear'),
  domains: (['com', 'app', 'io'] as const).map((tld) => ({
    tld,
    domain: `${name.toLowerCase()}.${tld}`,
    status: 'available' as const,
    note: null,
    link: '',
    at: '',
  })),
  trademark: { status: 'manual', links: [] },
  keywords: { matched: [], inName: [], score: 10 },
  length: lengthCheck(name, 'x'),
  social: [],
  competitor: null,
  ...over,
});

describe('name scoring', () => {
  it('weights add up to 100 and a perfect name scores 100', () => {
    expect(Object.values(WEIGHTS).reduce((a, b) => a + b, 0)).toBe(100);
    expect(scoreName(cand('Sprout'), checks('Sprout')).final).toBe(100);
  });

  it('scores unchecked parts as neutral (5) and an exact store collision caps at 49', () => {
    const none = scoreName(cand('Sprout'), null);
    expect(none.parts.appStore).toBe(5);
    expect(none.parts.domain).toBe(5);
    const taken = scoreName(cand('Sprout'), checks('Sprout', { play: store('taken') }));
    expect(taken.final).toBe(49);
    expect(taken.capped).toMatch(/Google Play/);
    const notChecked = scoreName(cand('Sprout'), checks('Sprout', { appStore: store('not-checked') }));
    expect(notChecked.final).toBe(94); // 12 × 5/10 lost
  });

  it('limits distinctiveness near a competitor and caps names over 30 characters', () => {
    const near = scoreName(cand('Planta'), checks('Planta', { competitor: 'Planta' }));
    expect(near.parts.distinctiveness).toBe(3);
    const long = 'A Very Long Plant Watering Reminder';
    const r = scoreName(cand(long), checks(long, { length: lengthCheck(long, '') }));
    expect(r.final).toBeLessThanOrEqual(39);
    expect(r.capped).toMatch(/30-character/);
  });

  it('ranks best first and parses the agent file leniently', () => {
    const doc = parseNames(
      JSON.stringify({
        keywords: ['plant care'],
        candidates: [
          cand('Bloomly', 6),
          cand('Sprout', 9),
          { name: 'sprout', scores: {} },
          { name: '' },
          { name: 'Leafy', style: 'weird', scores: { memorability: 42, relevance: '7' } },
        ],
        palettes: [{ name: 'Fern', mood: 'calm', colors: ['#1F6F4A', 'green', '#F4EFE6'] }],
      }),
    );
    expect(doc?.candidates.map((c) => c.name)).toEqual(['Bloomly', 'Sprout', 'Leafy']);
    expect(doc?.candidates[2]?.style).toBe('other');
    expect(doc?.candidates[2]?.scores).toEqual({
      memorability: 10,
      pronounceability: 5,
      relevance: 7,
      distinctiveness: 5,
    });
    expect(doc?.palettes[0]?.colors).toEqual(['#1F6F4A', '#F4EFE6']);
    expect(rankNames(doc!, null).map((r) => r.candidate.name)[0]).toBe('Sprout');
    expect(parseNames('{nope')).toBeNull();
  });
});

describe('name checks (pure)', () => {
  it('tells taken, similar and clear apart', () => {
    expect(collisionOf('Plantly', ['Plantly: Plant Care & Watering'])).toBe('taken');
    expect(collisionOf('Plantly', ['Plantly - AI Plant Watering'])).toBe('taken');
    expect(collisionOf('Plantly', ['Plantly Inventory'])).toBe('similar');
    expect(collisionOf('Plantly', ['Greg', 'Planta'])).toBe('clear');
  });

  it('reads Google Play search pages and refuses to guess on anything else', () => {
    expect(playTitles('<span class="DdYX5">Plantly: Plant Care &amp; Watering</span>')).toEqual([
      'Plantly: Plant Care & Watering',
    ]);
    expect(playTitles('<div>No results for <b>zzq</b></div><span class="DdYX5">Suggested</span>')).toEqual([]);
    expect(playTitles('<html>Before you continue to Google</html>')).toBeNull();
  });

  it('fits keywords (name counts double), lengths and competitors', () => {
    const k = keywordFit('PlantPal', 'Watering reminders', ['plant care', 'watering', 'garden']);
    expect(k.inName).toEqual(['plant care']);
    expect(k.matched).toEqual(['plant care', 'watering']);
    expect(k.score).toBe(7.5);
    expect(keywordFit('Zorb', 'x', []).score).toBe(5);
    expect(lengthCheck('Sprout', 'Water on time').score).toBe(10);
    expect(lengthCheck('Sprout 😀', '').charsOk).toBe(false);
    expect(competitorClash('Plantaa', ['Planta'])).toBe('Planta');
    expect(competitorClash('Greg', ['Planta', 'Blossom'])).toBeNull();
  });
});

// ---------------------------------------------------------------- checks with a fake fetch

const ITUNES = {
  resultCount: 2,
  results: [
    { trackName: 'Plantly: Plant Care', sellerName: 'Leaf Ltd', trackViewUrl: 'https://apps.apple.com/app/id1' },
    { trackName: 'Garden Diary', sellerName: 'Other', trackViewUrl: 'https://apps.apple.com/app/id2' },
  ],
};
const PLAY_HTML = '<a href="/store/apps/details?id=x"><span class="DdYX5">Sproutly Garden</span></a>';

function fakeFetch(opts: { offline?: boolean } = {}) {
  const calls: string[] = [];
  const f = async (url: string, init?: RequestInit): Promise<Response> => {
    calls.push(url);
    if (opts.offline) throw new TypeError('fetch failed');
    const u = new URL(url);
    if (u.host === 'itunes.apple.com') {
      const term = u.searchParams.get('term') ?? '';
      return Response.json(term === 'Plantly' ? ITUNES : { resultCount: 0, results: [] });
    }
    if (u.host === 'play.google.com') {
      expect(new Headers(init?.headers).get('User-Agent')).toMatch(/Shipwright/);
      return new Response(u.searchParams.get('q') === 'Sproutly' ? PLAY_HTML : '<p>No results for <b>x</b></p>');
    }
    if (u.host === 'rdap.org') {
      expect(init?.redirect).toBe('manual');
      // rdap.org answers 403 to a request without a user agent.
      if (!new Headers(init?.headers).get('user-agent')) return new Response('', { status: 403 });
      const domain = u.pathname.split('/').pop() ?? '';
      if (domain.endsWith('.io')) return Response.json({ errorCode: 404 }, { status: 404 });
      return new Response(null, { status: 302, headers: { location: `https://registry.test/rdap/domain/${domain}` } });
    }
    if (u.host === 'tmsearch.uspto.gov') {
      const q = JSON.stringify(JSON.parse(String(init?.body)).query);
      const mark = (wordmark: string, owner: string) => ({
        source: { wordmark, alive: true, ownerName: [`${owner} (company)`], internationalClass: ['IC 009'] },
      });
      if (q.includes('Plantly')) return Response.json({ hits: { hits: [mark('PLANTLY', 'Leaf Ltd')] } });
      if (q.includes('Sproutly')) return Response.json({ hits: { hits: [mark('SPROUTLY GARDEN', 'Sprout Inc')] } });
      return Response.json({ hits: { hits: [] } });
    }
    if (u.host === 'registry.test') {
      const domain = u.pathname.split('/').pop() ?? '';
      return domain.startsWith('plantly.') ? Response.json({ ldhName: domain }) : new Response('', { status: 404 });
    }
    return new Response('', { status: 500 });
  };
  return { f, calls };
}

function seedApp(names: string[]) {
  const dir = mkdtempSync(join(tmpdir(), 'names-'));
  mkdirSync(join(dir, 'docs', '10-marketing'), { recursive: true });
  mkdirSync(join(dir, 'docs', '02-research'), { recursive: true });
  writeFileSync(
    join(dir, 'docs/00-intake.md'),
    '---\nstatus: approved\nowner: you\n---\n# LeafCheck · intake\n\nIdea.\n',
  );
  writeFileSync(
    join(dir, 'docs/02-research/verdict.json'),
    JSON.stringify({ competitors: [{ app: 'Planta' }, { app: 'Greg' }] }),
  );
  writeFileSync(
    join(dir, 'docs/10-marketing/names.json'),
    JSON.stringify({ keywords: ['plant care', 'watering'], candidates: names.map((n) => cand(n, 8)) }),
  );
  return dir;
}

/** DNS for .io (no RDAP service): plantly.io is registered, the rest are not in DNS. */
const resolveNs = async (domain: string) => {
  if (domain === 'plantly.io') return ['ns1.registry.test'];
  throw Object.assign(new Error(`queryNs ENOTFOUND ${domain}`), { code: 'ENOTFOUND' });
};
const FAST = { gapMs: { itunes: 0, play: 0, rdap: 0, uspto: 0 }, sleep: async () => undefined, resolveNs };

describe('runNameChecks', () => {
  it('checks the App Store, Google Play and domains, and writes the ranked results', async () => {
    const dir = seedApp(['Plantly', 'Sproutly', 'Fernwise']);
    const { f } = fakeFetch();
    const r = await runNameChecks(dir, { ...FAST, fetch: f });
    expect(r.ok).toBe(true);
    const file = JSON.parse(readFileSync(join(dir, CHECKS_JSON), 'utf8')) as ChecksFile;
    const p = file.results.plantly!;
    expect(p.appStore.status).toBe('taken');
    expect(p.appStore.hits[0]).toMatchObject({ title: 'Plantly: Plant Care', by: 'Leaf Ltd' });
    expect(p.play.status).toBe('clear');
    expect(p.domains.map((d) => `${d.tld}:${d.status}`)).toEqual(['com:taken', 'app:taken', 'io:taken']);
    expect(p.domains[2]?.note).toMatch(/DNS name servers/);
    expect(file.results.fernwise?.domains.map((d) => d.status)).toEqual(['available', 'available', 'available']);
    // US trademarks from the USPTO search: an exact live mark is taken (and caps the score), a close one similar.
    expect(p.trademark).toMatchObject({ status: 'taken', hits: [{ mark: 'PLANTLY', owner: 'Leaf Ltd' }] });
    expect(file.results.sproutly?.trademark.status).toBe('similar');
    expect(file.results.fernwise?.trademark.status).toBe('clear');
    expect(file.results.sproutly?.play.status).toBe('similar');
    expect(file.results.fernwise?.domains[0]?.status).toBe('available');
    // The tagline ("Water plants on time") fits both keywords; the name fits neither.
    expect(file.results.fernwise?.keywords).toMatchObject({ matched: ['plant care', 'watering'], inName: [] });
    expect(file.results.plantly?.keywords.inName).toEqual(['plant care']);
    expect(readFileSync(join(dir, '.shipwright/logs/brand_check.log'), 'utf8')).toMatch(/Final score/);
    expect(r.summary).toMatch(/top: Fernwise/);
  });

  it('reuses checks for 24 h, retries what could not be checked and never fakes results offline', async () => {
    const dir = seedApp(['Fernwise']);
    let now = Date.parse('2026-12-10T10:00:00Z');
    const off = fakeFetch({ offline: true });
    await runNameChecks(dir, { ...FAST, fetch: off.f, now: () => now });
    const first = JSON.parse(readFileSync(join(dir, CHECKS_JSON), 'utf8')) as ChecksFile;
    expect(first.results.fernwise?.appStore).toMatchObject({ status: 'not-checked', note: 'offline' });
    expect(first.results.fernwise?.domains.every((d) => d.status === 'not-checked')).toBe(true);

    const on = fakeFetch();
    await runNameChecks(dir, { ...FAST, fetch: on.f, now: () => now });
    const n1 = on.calls.length;
    expect(n1).toBeGreaterThan(0); // not-checked is retried
    now += 3_600_000;
    await runNameChecks(dir, { ...FAST, fetch: on.f, now: () => now });
    expect(on.calls.length - n1).toBe(0); // everything was checked, so all of it comes from the cache
    now += 25 * 3_600_000;
    await runNameChecks(dir, { ...FAST, fetch: on.f, now: () => now });
    expect(on.calls.length - n1).toBeGreaterThan(4);
  });

  it('waits and retries when the domain lookup is rate-limited, then falls back to DNS', async () => {
    const waits: number[] = [];
    let n = 0;
    const limited = async (url: string): Promise<Response> => {
      n++;
      if (new URL(url).host === 'rdap.org')
        return new Response('', { status: 302, headers: { location: 'https://registry.test/rdap/domain/x.com' } });
      return new Response('', { status: 429, headers: { 'retry-after': '2' } });
    };
    const d = await checkDomain('fernwise', 'com', limited, 'now', 1000, resolveNs, async (ms) => {
      waits.push(ms);
    });
    expect(waits).toEqual([2000]);
    expect(n).toBe(3);
    expect(d).toMatchObject({ status: 'available', note: expect.stringMatching(/not in DNS/) });
  });

  it('flags a short names file', () => {
    const dir = seedApp(['One', 'Two']);
    expect(namesProblems(dir)[0]).toMatch(/2 candidates, at least 10/);
  });
});

// ---------------------------------------------------------------- picking a name

describe('picking a name', () => {
  it('rewrites the intake front matter and title', () => {
    const t1 = renameIntake(
      '---\nstatus: approved\n---\n# LeafCheck · intake\n\nBody LeafCheck\n',
      'Sprout',
      'LeafCheck',
    );
    expect(t1).toBe('---\nstatus: approved\nname: Sprout\n---\n# Sprout · intake\n\nBody LeafCheck\n');
    expect(renameIntake('---\nname: Old\n---\n# Old\n', 'New', 'Old')).toBe('---\nname: New\n---\n# New\n');
    expect(renameIntake('# Draft: intake\n', 'New', null)).toBe('---\nname: New\n---\n# New: intake\n');
  });

  it('pick sets the brand name, the intake and the display name; shortlist and skip work', async () => {
    const dir = seedApp(['Fernwise', 'Sproutly']);
    const db = new Store(join(mkdtempSync(join(tmpdir(), 'nm-')), 'db.sqlite'));
    const app = db.registerApp({ name: 'LeafCheck', path: dir });
    const advanced: string[] = [];
    const sessions = { start: () => ({ session: { id: 'ses_x' }, decision: null }) };
    // biome-ignore lint/suspicious/noExplicitAny: a partial engine is enough here
    const reruns: string[] = [];
    const routers = namingRouters({ store: db, sessions } as any, {
      advance: (id) => advanced.push(id),
      // biome-ignore lint/suspicious/noExplicitAny: only the call is checked
      rerun: ((appId: string, phase: string, step: string) => (reruns.push(`${appId}:${phase}:${step}`), {})) as any,
      redo: async (appId, step) => {
        reruns.push(`${appId}:P4:${step}:redo`);
        return false;
      },
    });
    const caller = t.createCallerFactory(t.router(routers))({});

    await expect(caller.naming.pick({ appId: app.id, name: 'Nope' })).rejects.toThrow(/not one of the candidates/);
    const r = await caller.naming.pick({ appId: app.id, name: 'sproutly' });
    expect(r).toMatchObject({ name: 'Sproutly', prev: 'LeafCheck', intake: true });
    expect(db.getSetting(`app.${app.id}.brandName`, null)).toBe('Sproutly');
    expect(db.apps().find((a) => a.id === app.id)?.name).toBe('Sproutly');
    expect(readFileSync(join(dir, 'docs/00-intake.md'), 'utf8')).toMatch(/^name: Sproutly$[\s\S]*# Sproutly · intake/m);

    expect(await caller.naming.shortlist({ appId: app.id, name: 'Fernwise', on: true })).toEqual(['Fernwise']);
    const v = await caller.naming.view({ appId: app.id });
    expect(v.picked).toBe('Sproutly');
    expect(v.shortlist).toEqual(['Fernwise']);
    expect(v.ranked).toHaveLength(2);
    expect(v.unchecked).toBe(2);

    const more = await caller.naming.more({ appId: app.id, like: 'Fernwise', note: 'shorter' });
    expect(more).toEqual({ session: 'ses_x', batch: 2 });

    await caller.naming.setNaming({ appId: app.id, on: false });
    expect(db.getSetting(`app.${app.id}.naming`, true)).toBe(false);
    expect(advanced).toEqual([app.id]);
  });

  it('digests the top names for Ask Rivet', () => {
    const names = JSON.stringify({ candidates: [cand('Sprout', 9), cand('Bloomly', 5)] });
    const c: ChecksFile = { checkedAt: '2026-12-10T00:00:00Z', results: { sprout: checks('Sprout') } };
    const d = namesDigest(names, JSON.stringify(c), 1);
    expect(d?.candidates).toBe(2);
    expect(d?.top).toEqual([expect.objectContaining({ name: 'Sprout', appStore: 'clear', score: expect.any(Number) })]);
    expect(namesDigest(null, null)).toBeNull();
  });
});

// ---------------------------------------------------------------- Ask Rivet: suggest_names

describe('suggest_names (Ask Rivet)', () => {
  const rivet = async () => {
    const { ChatStore } = await import('./chat');
    const { applyProposal, runTool } = await import('./control');
    const db = new Store(join(mkdtempSync(join(tmpdir(), 'sn-')), 'db.sqlite'));
    const chats = new ChatStore(db, mkdtempSync(join(tmpdir(), 'chats-')));
    const calls: unknown[] = [];
    const api = {
      apps: { list: async () => db.apps().map((a) => ({ ...a, running: 0, spend: { costUsd: 0 } })) },
      naming: {
        generate: async (i: unknown) => {
          calls.push(['generate', i]);
          return { session: 'ses_n' };
        },
        check: async (i: unknown) => {
          calls.push(['check', i]);
          return { started: true };
        },
        pick: async (i: { appId: string; name: string }) => ({ name: i.name, prev: 'Old' }),
      },
    };
    // biome-ignore lint/suspicious/noExplicitAny: the tool uses only these parts of the deps
    const deps = { store: db, chats, api } as any;
    return { db, chats, deps, calls, runTool, applyProposal };
  };
  const seedChecks = (dir: string, names: string[]) => {
    const results = Object.fromEntries(names.map((n) => [n.toLowerCase(), checks(n)]));
    writeFileSync(join(dir, CHECKS_JSON), JSON.stringify({ checkedAt: new Date().toISOString(), results }));
  };

  it('starts the brand namer from a new-app brief, then shows ranked cards with a pick button each', async () => {
    const { chats, deps, calls, runTool, applyProposal } = await rivet();
    const c = chats.create({ scope: 'all' });
    chats.mergeBrief(c.id, { idea: 'Remind people to water plants', audience: 'Busy plant owners' });
    const first = await runTool(deps, 'suggest_names', {}, { chatId: c.id });
    expect(first.isError).toBeFalsy();
    expect(calls[0]).toEqual([
      'generate',
      expect.objectContaining({
        appId: null,
        chatId: c.id,
        brief: expect.objectContaining({ idea: 'Remind people to water plants' }),
      }),
    ]);

    const dir = chats.folder(c.id);
    mkdirSync(join(dir, 'docs/10-marketing'), { recursive: true });
    writeFileSync(
      join(dir, 'docs/10-marketing/names.json'),
      JSON.stringify({ candidates: [cand('Sprout', 9), cand('Bloomly', 6)] }),
    );
    seedChecks(dir, ['Sprout', 'Bloomly']);
    const r = await runTool(deps, 'suggest_names', { top: 2 }, { chatId: c.id });
    expect(JSON.parse(r.text).top[0].name).toBe('Sprout');
    const part = chats
      .messages(c.id)
      .at(-1)
      ?.parts.find((p) => p.type === 'names');
    expect(part?.type === 'names' && part.items.map((i) => [i.name, i.appStore])).toEqual([
      ['Sprout', 'clear'],
      ['Bloomly', 'clear'],
    ]);
    if (part?.type !== 'names') throw new Error('no names part');
    await applyProposal(deps, part.items[1]!.proposalId);
    expect(chats.get(c.id)?.brief.name).toBe('Bloomly');
    expect(chats.proposal(part.items[0]!.proposalId)?.status).toBe('dismissed');
  });

  it('for an app: reads its names, starts unchecked checks and picks through the naming API', async () => {
    const { db, chats, deps, calls, runTool, applyProposal } = await rivet();
    const dir = seedApp(['Fernwise', 'Sproutly']);
    const app = db.registerApp({ name: 'LeafCheck', path: dir });
    const c = chats.create({ scope: `app:${app.id}` });
    await runTool(deps, 'suggest_names', {}, { chatId: c.id });
    expect(calls).toEqual([['check', { appId: app.id }]]);
    const part = chats
      .messages(c.id)
      .at(-1)
      ?.parts.find((p) => p.type === 'names');
    if (part?.type !== 'names') throw new Error('no names part');
    expect(part.checking).toBe(true);
    expect(part.items).toHaveLength(2);
    const done = await applyProposal(deps, part.items[0]!.proposalId);
    expect(done.items[0]?.text).toMatch(/is now/);
  });
});
