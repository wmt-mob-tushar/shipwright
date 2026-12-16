/**
 * Settings › Keychain help: for each key Shipwright knows, what it is for, how to get one (steps and the page), and a
 * test that makes one cheap read-only call to the key's own service. A test never prints the value; it reports the
 * HTTP status and a short reason.
 */
import { execFile } from 'node:child_process';
import { FREE_PROVIDERS, type FreeProvider, modelsRequest } from '@shipwright/router';

export interface KeyGuide {
  label: string;
  usedFor: string;
  steps: string[];
  url: string | null;
  /** Shown next to Test: what the test calls, and any cost (e.g. a daily quota). */
  testNote: string | null;
  canTest: boolean;
}

export interface KeyTest {
  ok: boolean;
  status: number | null;
  detail: string;
  ms: number;
}

interface Ctx {
  /** Another secret's value (a provider's extra, e.g. an account id). */
  secret: (name: string) => string | null;
  resolveBin: (name: string) => string | null;
}

type Test = (value: string, ctx: Ctx) => Promise<KeyTest>;

const reason = (status: number, body: string) => {
  if (status === 401 || status === 403) return 'The service refused the key: it is wrong, revoked or lacks permission.';
  if (status === 429) return 'The key works but is rate-limited right now.';
  const msg = /"(?:message|error|detail)"\s*:\s*"([^"]{1,160})"/.exec(body)?.[1];
  return msg ? `HTTP ${status}: ${msg}` : `HTTP ${status}`;
};

const http = async (url: string, headers: Record<string, string> = {}, okText = 'The key works.'): Promise<KeyTest> => {
  const t0 = Date.now();
  try {
    const r = await fetch(url, { headers, signal: AbortSignal.timeout(15_000) });
    const body = r.ok ? '' : await r.text().catch(() => '');
    return {
      ok: r.ok || r.status === 429,
      status: r.status,
      detail: r.ok ? okText : reason(r.status, body),
      ms: Date.now() - t0,
    };
  } catch (e) {
    return {
      ok: false,
      status: null,
      detail: `Could not reach the service: ${(e as Error).message}`,
      ms: Date.now() - t0,
    };
  }
};

const GUIDES: Record<string, KeyGuide & { test?: Test }> = {
  CONTEXT7_API_KEY: {
    label: 'Context7',
    usedFor:
      'Current library docs for developer agents (the library notes and lookups while coding). Works without a key on free limits; a key raises them.',
    steps: [
      'Sign in at context7.com (GitHub or Google).',
      'Open Dashboard › API keys and create a key (it starts with ctx7sk-).',
      'Paste it here as CONTEXT7_API_KEY and press Save, then Test.',
    ],
    url: 'https://context7.com/dashboard',
    testNote: 'Searches the Context7 library index once.',
    canTest: true,
    test: (v) =>
      http('https://context7.com/api/v2/libs/search?libraryName=react&query=hooks', { Authorization: `Bearer ${v}` }),
  },
  REVENUECAT_API_KEY: {
    label: 'RevenueCat',
    usedFor: 'Revenue, subscribers and trials in Analytics.',
    steps: [
      'Open app.revenuecat.com › your project › Project settings › API keys.',
      'Create a new secret API key (v2) with read-only access to Charts & metrics and Customer information.',
      'Paste it here as REVENUECAT_API_KEY.',
    ],
    url: 'https://app.revenuecat.com',
    testNote: 'Lists your RevenueCat projects.',
    canTest: true,
    test: (v) => http('https://api.revenuecat.com/v2/projects', { Authorization: `Bearer ${v}` }),
  },
  YOUTUBE_API_KEY: {
    label: 'YouTube Data API',
    usedFor: 'The Ideas radar YouTube source.',
    steps: [
      'Open Google Cloud console › APIs & Services, pick or create a project.',
      'Enable "YouTube Data API v3" (Library).',
      'Credentials › Create credentials › API key; restrict it to YouTube Data API v3.',
      'Paste it here as YOUTUBE_API_KEY.',
    ],
    url: 'https://console.cloud.google.com/apis/credentials',
    testNote: 'Reads one popular video id (1 quota unit of 10,000 a day).',
    canTest: true,
    test: (v) =>
      http(
        `https://www.googleapis.com/youtube/v3/videos?part=id&chart=mostPopular&maxResults=1&key=${encodeURIComponent(v)}`,
      ),
  },
  CLARITY_API_TOKEN: {
    label: 'Microsoft Clarity',
    usedFor: 'Behaviour signals (rage clicks, dead clicks, scroll depth) in Analytics.',
    steps: [
      'Open clarity.microsoft.com › your project › Settings › Data export.',
      'Generate a new API token.',
      'Paste it here as CLARITY_API_TOKEN.',
    ],
    url: 'https://clarity.microsoft.com',
    testNote: 'Uses 1 of the 10 data-export calls Clarity allows per project per day.',
    canTest: true,
    test: (v) =>
      http('https://www.clarity.ms/export-data/api/v1/project-live-insights?numOfDays=1', {
        Authorization: `Bearer ${v}`,
      }),
  },
  FIREBASE_TOKEN: {
    label: 'Firebase CLI token',
    usedFor: 'Firebase App Distribution in Release (sending builds to testers).',
    steps: [
      'Install the Firebase CLI (npm i -g firebase-tools) if needed.',
      'In a terminal run: firebase login:ci and sign in with the Google account that owns the Firebase project.',
      'Copy the token it prints and paste it here as FIREBASE_TOKEN.',
    ],
    url: 'https://firebase.google.com/docs/cli#cli-ci-systems',
    testNote: 'Runs firebase projects:list with the token (needs the Firebase CLI).',
    canTest: true,
    test: (v, ctx) =>
      new Promise((resolve) => {
        const bin = ctx.resolveBin('firebase');
        const t0 = Date.now();
        if (!bin)
          return resolve({
            ok: false,
            status: null,
            detail: 'The Firebase CLI is not installed, so it cannot be tested here.',
            ms: 0,
          });
        // The token goes in the environment, never on the command line (where other processes could read it).
        execFile(
          bin,
          ['projects:list', '--json'],
          { env: { ...process.env, FIREBASE_TOKEN: v }, timeout: 45_000 },
          (err, stdout) => {
            const ms = Date.now() - t0;
            if (err)
              return resolve({
                ok: false,
                status: null,
                detail: 'Firebase refused the token (expired or revoked?).',
                ms,
              });
            let n = 0;
            try {
              n = (JSON.parse(stdout) as { result?: unknown[] }).result?.length ?? 0;
            } catch {
              /* counted as 0 */
            }
            resolve({
              ok: true,
              status: 200,
              detail: `The token works: ${n} Firebase project${n === 1 ? '' : 's'}.`,
              ms,
            });
          },
        );
      }),
  },
};

const freeOf = (name: string): FreeProvider | undefined =>
  FREE_PROVIDERS.find((p) => p.auth.type === 'key' && p.auth.keyName === name);

/** The guide for a key name, or null when Shipwright doesn't know it (a custom one). */
export function guideOf(name: string): KeyGuide | null {
  const g = GUIDES[name];
  if (g) {
    const { test: _t, ...rest } = g;
    return rest;
  }
  const p = freeOf(name);
  if (p && p.auth.type === 'key')
    return {
      label: p.label,
      usedFor: `Free model provider for light agent roles (Settings › Providers).`,
      steps: [
        `Sign in at ${new URL(p.auth.keyPage).host} and open the API keys page.`,
        'Create a key.',
        `Paste it here as ${name}${p.auth.extra?.length ? ` (it also needs ${p.auth.extra.map((e) => e.name).join(', ')})` : ''}.`,
      ],
      url: p.auth.keyPage,
      testNote: "Lists the provider's models once.",
      canTest: true,
    };
  return null;
}

/** Tests a key against its own service. */
export async function testKey(name: string, value: string, ctx: Ctx): Promise<KeyTest> {
  const g = GUIDES[name];
  if (g?.test) return g.test(value, ctx);
  const p = freeOf(name);
  if (p && p.auth.type === 'key') {
    const vals: Record<string, string> = { [name]: value };
    for (const e of p.auth.extra ?? []) {
      const x = ctx.secret(e.name);
      if (!x) return { ok: false, status: null, detail: `It also needs ${e.name}: set that first.`, ms: 0 };
      vals[e.name] = x;
    }
    const req = modelsRequest(p, vals);
    return http(req.url, req.init.headers);
  }
  return {
    ok: false,
    status: null,
    detail: 'Shipwright has no test for this name; it is stored and passed to the tools that use it.',
    ms: 0,
  };
}
