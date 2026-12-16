/**
 * Marketplace › Connectors: third-party services an app is built with (Supabase, RevenueCat, Stripe, Firebase…),
 * the way Claude's connector directory, Cursor's MCP list and Lovable/Bolt's integrations work: a catalogue, one
 * install per service (its keys go to the OS keychain), and per app the ones it needs, found in its own documents.
 *
 * An installed connector is used where it is needed, with nothing more to set up:
 * - its MCP server (local command or the vendor's remote URL) is attached to the agent roles that work with that
 *   service, for the apps that use it (engine › launchExtras via connectorServers);
 * - every session of such an app is told what is connected and what is not (connectorBrief, in the context pack),
 *   so agents use the tools and keys, or mocks for what is missing;
 * - keys are stored under the names the app's own key list uses (readiness.json), so the Pipeline's "needs keys"
 *   check sees them too.
 * Keys never leave the keychain except into a session's environment at spawn; tRPC returns names and states only.
 */

import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { AppStack } from '@shipwright/library';
import { TRPCError } from '@trpc/server';
import { z } from 'zod';
import { cliToken, secretStore } from './connect-secrets';
import { type ConnectForm, checkValue, connectorForm, FORMS } from './connectform';
import { checkConnection, connectionCtx } from './connections';
import type { Engine } from './engine';
import type { McpServer } from './tools';
import { t } from './trpc';

export type ConnectorCategory =
  | 'Backend'
  | 'Payments'
  | 'Analytics'
  | 'AI'
  | 'Messaging'
  | 'Stores'
  | 'Dev tools'
  | 'Testing'
  | 'Workspace'
  | 'Maps';

export interface ConnectorKey {
  /** Keychain name, and the env variable the app and the MCP server read. */
  name: string;
  /** The same value under other names (an app's key list may name it differently); stored under each too. */
  aliases?: string[];
  label: string;
  /** Where to get it (a page in the vendor's console). */
  where: string;
}

export interface ConnectorDef {
  id: string;
  name: string;
  vendor: string;
  category: ConnectorCategory;
  /** What agents can do with it, in one line. */
  description: string;
  docs: string;
  keys: ConnectorKey[];
  /** The MCP server agents get: a local command, or the vendor's remote server with a bearer key. */
  mcp?: { command: string; args: string[]; passEnv?: string[] } | { url: string; bearerEnv: string };
  /** Agent roles that get its MCP tools (where the work with this service happens). */
  roles: string[];
  /** How Shipwright tells an app needs it: the stack, and words in its documents, dependencies or key list. */
  signals: { stack?: (s: AppStack) => boolean; text?: RegExp; deps?: RegExp };
  /**
   * Sign in with the browser through the service's own CLI (./cli-login LOGIN_SPECS id) instead of pasting a key.
   * After it, the CLI's token is stored under the connector's key name (adoptLogin), so agents get it the same way.
   */
  browser?: 'supabase' | 'github' | 'firebase';
  /** Built into Shipwright (listed for completeness; nothing to install). */
  builtIn?: boolean;
  /** Added by you (Add custom connector). */
  custom?: boolean;
}

const BACKEND_ROLES = ['supabase', 'backend-dev', 'db-designer', 'architect', 'tech-lead', 'debugger', 'security'];
const APP_ROLES = ['mobile-dev', 'web-dev', 'debugger', 'reviewer'];

export const CONNECTORS: ConnectorDef[] = [
  {
    id: 'supabase',
    name: 'Supabase',
    vendor: 'Supabase',
    category: 'Backend',
    description: 'Read the project: tables, RLS policies, logs, advisors, edge functions, docs (read-only).',
    docs: 'https://supabase.com/docs/guides/getting-started/mcp',
    keys: [
      {
        name: 'SUPABASE_ACCESS_TOKEN',
        label: 'Personal access token',
        where: 'https://supabase.com/dashboard/account/tokens',
      },
    ],
    // Read-only: schema changes go through migrations and the Supabase CLI, reviewed like code.
    mcp: {
      command: 'npx',
      args: ['-y', '@supabase/mcp-server-supabase@latest', '--read-only'],
      passEnv: ['SUPABASE_ACCESS_TOKEN'],
    },
    roles: [...BACKEND_ROLES, 'mobile-dev', 'web-dev', 'reviewer'],
    browser: 'supabase',
    signals: { stack: (s) => s.backend === 'supabase', text: /\bsupabase\b/i, deps: /supabase_flutter|@supabase\// },
  },
  {
    id: 'firebase',
    name: 'Firebase',
    vendor: 'Google',
    category: 'Backend',
    description: 'Firestore, Auth, Storage, Remote Config, Crashlytics and FCM through the Firebase CLI sign-in.',
    docs: 'https://firebase.google.com/docs/cli/mcp-server',
    keys: [],
    mcp: { command: 'npx', args: ['-y', 'firebase-tools@latest', 'mcp'] },
    browser: 'firebase',
    roles: [...BACKEND_ROLES, 'mobile-dev', 'devops', 'release', 'debugger'],
    signals: {
      stack: (s) => s.backend === 'firebase',
      text: /\bfirebase\b|crashlytics|\bFCM\b|cloud messaging|remote config/i,
      deps: /firebase_core|firebase_analytics|firebase_crashlytics|firebase_messaging|"firebase"/,
    },
  },
  {
    id: 'revenuecat',
    name: 'RevenueCat',
    vendor: 'RevenueCat',
    category: 'Payments',
    description: 'Products, offerings, entitlements, paywalls and customers of the in-app purchase setup.',
    docs: 'https://www.revenuecat.com/docs/tools/mcp',
    keys: [
      {
        name: 'REVENUECAT_API_KEY_V2',
        label: 'Secret API key (v2)',
        where: 'https://app.revenuecat.com › Project settings › API keys',
      },
    ],
    mcp: { url: 'https://mcp.revenuecat.ai/mcp', bearerEnv: 'REVENUECAT_API_KEY_V2' },
    roles: [...APP_ROLES, 'backend-dev', 'store', 'qa-device'],
    signals: { text: /revenuecat/i, deps: /purchases_flutter|react-native-purchases/ },
  },
  {
    id: 'google-play',
    name: 'Google Play Console',
    vendor: 'Google',
    category: 'Stores',
    description:
      'Server-side purchase verification, real-time developer notifications, voided purchases, reviews and releases (Play Developer API).',
    docs: 'https://developers.google.com/android-publisher/getting_started',
    keys: [
      {
        // The name Shipwright's store connect reads (./publish); apps often call it GOOGLE_PLAY_SERVICE_ACCOUNT_JSON.
        name: 'PLAY_SERVICE_ACCOUNT_JSON',
        aliases: ['GOOGLE_PLAY_SERVICE_ACCOUNT_JSON'],
        label: 'Service account JSON',
        where: 'Google Cloud console › IAM › Service accounts, then Play Console › Users and permissions',
      },
    ],
    roles: ['backend-dev', 'supabase', 'store', 'release'],
    signals: {
      text: /google play (billing|developer api|integrity)|play billing|purchase verification|\bRTDN\b|voided purchases/i,
      deps: /in_app_purchase|play_integrity/,
    },
  },
  {
    id: 'app-store-connect',
    name: 'App Store Connect',
    vendor: 'Apple',
    category: 'Stores',
    description: 'TestFlight builds, App Store metadata, reviews and in-app purchase setup (App Store Connect API).',
    docs: 'https://developer.apple.com/documentation/appstoreconnectapi',
    keys: [
      { name: 'ASC_KEY_ID', label: 'Key ID', where: 'App Store Connect › Users and Access › Integrations › Keys' },
      { name: 'ASC_ISSUER_ID', label: 'Issuer ID', where: 'Same page, above the key list' },
      { name: 'ASC_PRIVATE_KEY', label: 'Private key (.p8 contents)', where: 'Downloaded once when the key is made' },
    ],
    roles: ['store', 'release', 'devops'],
    signals: { text: /app store connect|testflight/i },
  },
  {
    id: 'stripe',
    name: 'Stripe',
    vendor: 'Stripe',
    category: 'Payments',
    description: 'Customers, products, prices, payment links, subscriptions and refunds for web payments.',
    docs: 'https://docs.stripe.com/mcp',
    keys: [
      {
        name: 'STRIPE_SECRET_KEY',
        label: 'Secret key (use a test or restricted key)',
        where: 'https://dashboard.stripe.com/apikeys',
      },
    ],
    mcp: { command: 'npx', args: ['-y', '@stripe/mcp', '--tools=all'], passEnv: ['STRIPE_SECRET_KEY'] },
    roles: ['web-dev', 'backend-dev', 'supabase', 'debugger', 'reviewer'],
    signals: { text: /\bstripe\b/i, deps: /stripe/ },
  },
  {
    id: 'posthog',
    name: 'PostHog',
    vendor: 'PostHog',
    category: 'Analytics',
    description: 'Events, funnels, insights, feature flags and experiments.',
    docs: 'https://posthog.com/docs/model-context-protocol',
    keys: [
      {
        name: 'POSTHOG_PERSONAL_API_KEY',
        label: 'Personal API key',
        where: 'PostHog › Settings › Personal API keys',
      },
    ],
    mcp: { url: 'https://mcp.posthog.com/mcp', bearerEnv: 'POSTHOG_PERSONAL_API_KEY' },
    roles: [...APP_ROLES, 'pm', 'feature-scout', 'marketing'],
    signals: { text: /posthog/i, deps: /posthog/ },
  },
  {
    id: 'github',
    name: 'GitHub',
    vendor: 'GitHub',
    category: 'Dev tools',
    description: 'Issues, pull requests, Actions runs and code search on the app’s repository.',
    docs: 'https://github.com/github/github-mcp-server',
    keys: [
      {
        name: 'GITHUB_PERSONAL_ACCESS_TOKEN',
        label: 'Fine-grained personal access token',
        where: 'https://github.com/settings/personal-access-tokens',
      },
    ],
    mcp: { url: 'https://api.githubcopilot.com/mcp/', bearerEnv: 'GITHUB_PERSONAL_ACCESS_TOKEN' },
    browser: 'github',
    roles: ['devops', 'release', 'reviewer', 'tech-lead', 'debugger'],
    signals: { text: /github actions|github\.com\//i },
  },
  {
    id: 'playwright',
    name: 'Playwright browser',
    vendor: 'Microsoft',
    category: 'Testing',
    description: 'Drives a real browser: test the web admin panel and web screens, read the console and network.',
    docs: 'https://github.com/microsoft/playwright-mcp',
    keys: [],
    mcp: { command: 'npx', args: ['-y', '@playwright/mcp@latest', '--headless', '--isolated'] },
    roles: ['web-dev', 'qa-flow', 'qa-tests', 'reviewer', 'debugger'],
    signals: { stack: (s) => !!s.web, text: /admin (panel|console|dashboard)|next\.js|web app/i },
  },
  {
    id: 'resend',
    name: 'Resend',
    vendor: 'Resend',
    category: 'Messaging',
    description: 'Send and check transactional email: domains, templates, delivery logs.',
    docs: 'https://resend.com/docs/mcp-server',
    keys: [{ name: 'RESEND_API_KEY', label: 'API key', where: 'https://resend.com/api-keys' }],
    mcp: { command: 'npx', args: ['-y', 'resend-mcp'], passEnv: ['RESEND_API_KEY'] },
    roles: ['backend-dev', 'supabase', 'marketing', 'debugger'],
    signals: { text: /\bresend\b|transactional e-?mail|magic link|e-?mail (receipt|verification)/i },
  },
  {
    id: 'notion',
    name: 'Notion',
    vendor: 'Notion',
    category: 'Workspace',
    description: 'Read and write your Notion pages and databases: specs, roadmaps, research notes.',
    docs: 'https://developers.notion.com/docs/mcp',
    keys: [
      {
        name: 'NOTION_TOKEN',
        label: 'Internal integration token',
        where: 'https://www.notion.so/profile/integrations',
      },
    ],
    mcp: { command: 'npx', args: ['-y', '@notionhq/notion-mcp-server'], passEnv: ['NOTION_TOKEN'] },
    roles: ['pm', 'feature-scout', 'marketing', 'rivet'],
    signals: { text: /\bnotion\b/i },
  },
  {
    id: 'openai',
    name: 'OpenAI API',
    vendor: 'OpenAI',
    category: 'AI',
    description: 'The app’s own AI features (image generation and editing, text, speech) on the backend.',
    docs: 'https://platform.openai.com/docs',
    keys: [{ name: 'OPENAI_API_KEY', label: 'API key', where: 'https://platform.openai.com/api-keys' }],
    roles: ['backend-dev', 'supabase'],
    signals: { text: /\bopenai\b|gpt-image|dall-?e|whisper api/i },
  },
  {
    id: 'gemini',
    name: 'Gemini API',
    vendor: 'Google',
    category: 'AI',
    description: 'The app’s own AI features on Gemini and Imagen (image generation and editing, text, vision).',
    docs: 'https://ai.google.dev/gemini-api/docs',
    keys: [{ name: 'GEMINI_API_KEY', label: 'API key', where: 'https://aistudio.google.com/apikey' }],
    roles: ['backend-dev', 'supabase'],
    signals: { text: /\bgemini\b|\bimagen\b|vertex ai|nano banana/i },
  },
  {
    id: 'replicate',
    name: 'Replicate',
    vendor: 'Replicate',
    category: 'AI',
    description:
      'Hosted image and video models (SDXL, Flux, ControlNet, interior-design models) for the app’s backend.',
    docs: 'https://replicate.com/docs',
    keys: [{ name: 'REPLICATE_API_TOKEN', label: 'API token', where: 'https://replicate.com/account/api-tokens' }],
    roles: ['backend-dev', 'supabase'],
    signals: { text: /\breplicate\b|controlnet|stable diffusion|\bflux\b/i },
  },
  {
    id: 'fal',
    name: 'fal.ai',
    vendor: 'fal',
    category: 'AI',
    description: 'Fast hosted image models (Flux, image-to-image, inpainting) for the app’s backend.',
    docs: 'https://docs.fal.ai',
    keys: [{ name: 'FAL_KEY', label: 'API key', where: 'https://fal.ai/dashboard/keys' }],
    roles: ['backend-dev', 'supabase'],
    signals: { text: /\bfal\.ai\b|\bfal_key\b/i },
  },
  {
    id: 'google-maps',
    name: 'Google Maps Platform',
    vendor: 'Google',
    category: 'Maps',
    description: 'Maps, places search, geocoding and routes in the app.',
    docs: 'https://developers.google.com/maps',
    keys: [
      { name: 'GOOGLE_MAPS_API_KEY', label: 'API key', where: 'Google Cloud console › APIs & Services › Credentials' },
    ],
    roles: ['mobile-dev', 'web-dev', 'backend-dev'],
    signals: { text: /google maps|places api|geocod|directions api/i, deps: /google_maps_flutter|@googlemaps/ },
  },
  // Research: live search and page reading for the research, scouting, naming and design roles (and Ask Rivet).
  {
    id: 'serpapi',
    name: 'SerpApi (Google, News, Play, Trends)',
    vendor: 'SerpApi',
    category: 'AI',
    description: 'Google Search, Google News, Google Play charts and Google Trends results as data (one search tool).',
    docs: 'https://serpapi.com/mcp',
    keys: [{ name: 'SERPAPI_API_KEY', label: 'API key', where: 'https://serpapi.com/manage-api-key' }],
    mcp: { url: 'https://mcp.serpapi.com/mcp', bearerEnv: 'SERPAPI_API_KEY' },
    roles: ['analyst-a', 'analyst-b', 'reconcile', 'scout-shortlist', 'feature-scout', 'pm', 'marketing', 'brand-namer', 'design-system', 'architect', 'rivet'],
    signals: {},
  },
  {
    id: 'brave-search',
    name: 'Brave Search',
    vendor: 'Brave',
    category: 'AI',
    description: 'Independent web, news and local search for agents.',
    docs: 'https://github.com/brave/brave-search-mcp-server',
    keys: [{ name: 'BRAVE_API_KEY', label: 'API key', where: 'https://api-dashboard.search.brave.com/app/keys' }],
    mcp: { command: 'npx', args: ['-y', '@brave/brave-search-mcp-server'], passEnv: ['BRAVE_API_KEY'] },
    roles: ['analyst-a', 'analyst-b', 'reconcile', 'scout-shortlist', 'feature-scout', 'pm', 'marketing', 'brand-namer', 'design-system', 'architect', 'rivet'],
    signals: {},
  },
  {
    id: 'tavily',
    name: 'Tavily',
    vendor: 'Tavily',
    category: 'AI',
    description: 'Search and extract built for agents: answers with sources, page extraction.',
    docs: 'https://docs.tavily.com/documentation/mcp',
    keys: [{ name: 'TAVILY_API_KEY', label: 'API key', where: 'https://app.tavily.com' }],
    mcp: { command: 'npx', args: ['-y', 'tavily-mcp'], passEnv: ['TAVILY_API_KEY'] },
    roles: ['analyst-a', 'analyst-b', 'reconcile', 'scout-shortlist', 'feature-scout', 'pm', 'marketing', 'brand-namer', 'design-system', 'architect', 'rivet'],
    signals: {},
  },
  {
    id: 'exa',
    name: 'Exa',
    vendor: 'Exa',
    category: 'AI',
    description: 'Neural web search: similar companies and apps, research papers, competitor pages.',
    docs: 'https://docs.exa.ai/reference/exa-mcp',
    keys: [{ name: 'EXA_API_KEY', label: 'API key', where: 'https://dashboard.exa.ai/api-keys' }],
    mcp: { command: 'npx', args: ['-y', 'exa-mcp-server'], passEnv: ['EXA_API_KEY'] },
    roles: ['analyst-a', 'analyst-b', 'reconcile', 'scout-shortlist', 'feature-scout', 'pm', 'marketing', 'brand-namer', 'design-system', 'architect', 'rivet'],
    signals: {},
  },
  {
    id: 'firecrawl',
    name: 'Firecrawl',
    vendor: 'Firecrawl',
    category: 'AI',
    description: 'Reads whole sites as clean text: competitor pages, pricing, docs, store listings.',
    docs: 'https://docs.firecrawl.dev/mcp-server',
    keys: [{ name: 'FIRECRAWL_API_KEY', label: 'API key', where: 'https://www.firecrawl.dev/app/api-keys' }],
    mcp: { command: 'npx', args: ['-y', 'firecrawl-mcp'], passEnv: ['FIRECRAWL_API_KEY'] },
    roles: ['analyst-a', 'analyst-b', 'reconcile', 'scout-shortlist', 'feature-scout', 'pm', 'marketing', 'brand-namer', 'design-system', 'architect', 'rivet'],
    signals: {},
  },
  // Built into Shipwright: shown so the list is complete; they are set up in Settings › Crew setup.
  ...(
    [
      ['codegraph', 'CodeGraph', 'Code map for every role: symbols, callers, blast radius.'],
      ['context7', 'Context7', 'Current library docs for developer roles.'],
      ['pencil', 'Pencil', 'The design file, for the designers.'],
      ['device', 'Device lab', 'Drives your connected phone for device QA.'],
    ] as const
  ).map(
    ([id, name, description]): ConnectorDef => ({
      id,
      name,
      vendor: 'Shipwright',
      category: 'Dev tools',
      description,
      docs: '',
      keys: [],
      roles: [],
      signals: {},
      builtIn: true,
    }),
  ),
];

/** Services that only sign in through a browser (OAuth): background agents can't use them yet. */
export const OAUTH_ONLY = ['Vercel', 'Figma', 'Linear', 'Notion (hosted)'];

// ---------- recommendations: what this app needs, from its own documents ----------

export interface Recommendation {
  id: string;
  /** needed: its stack or its key list asks for it; suggested: its documents mention it. */
  level: 'needed' | 'suggested';
  reasons: string[];
}

const DOCS = [
  'docs/00-intake.md',
  'docs/03-prd.md',
  'docs/04-architecture.md',
  'docs/11-technical/decisions.md',
  'docs/12-dependencies.md',
  'docs/03-features/backlog.md',
];
const DEP_FILES = ['pubspec.yaml', 'package.json', 'admin/package.json'];

function readSome(path: string, max = 300_000): string {
  try {
    return readFileSync(path, 'utf8').slice(0, max);
  } catch {
    return '';
  }
}

/** The app's documents (named ones plus docs/04-architecture/*.md and docs/05-modules/*.md), dependencies and key names. */
export function appEvidence(appPath: string): { docs: [string, string][]; deps: string; keys: string[] } {
  const docs: [string, string][] = DOCS.map((d) => [d, readSome(join(appPath, d))] as [string, string]).filter(
    ([, x]) => x,
  );
  for (const dir of ['docs/04-architecture', 'docs/05-modules']) {
    const abs = join(appPath, dir);
    if (!existsSync(abs)) continue;
    for (const f of readdirSync(abs)
      .filter((x) => x.endsWith('.md'))
      .slice(0, 40))
      docs.push([`${dir}/${f}`, readSome(join(abs, f), 120_000)]);
  }
  const deps = DEP_FILES.map((f) => readSome(join(appPath, f), 60_000)).join('\n');
  let keys: string[] = [];
  try {
    const r = JSON.parse(readSome(join(appPath, 'docs/11-technical/readiness.json'))) as {
      keys?: { name?: string }[];
    };
    keys = (r.keys ?? []).map((k) => String(k.name ?? '')).filter(Boolean);
  } catch {
    keys = [];
  }
  return { docs, deps, keys };
}

export function recommend(
  stack: AppStack,
  ev: { docs: [string, string][]; deps: string; keys: string[] },
  catalog = CONNECTORS,
): Recommendation[] {
  const out: Recommendation[] = [];
  for (const c of catalog) {
    if (c.builtIn) continue;
    const reasons: string[] = [];
    let needed = false;
    if (c.signals.stack?.(stack)) {
      reasons.push('the app’s stack uses it');
      needed = true;
    }
    const inKeys = c.keys.flatMap((k) => [k.name, ...(k.aliases ?? [])]).filter((n) => ev.keys.includes(n));
    if (inKeys.length) {
      reasons.push(`its key list names ${inKeys.join(', ')}`);
      needed = true;
    }
    if (c.signals.deps?.test(ev.deps)) {
      reasons.push('a dependency of the app uses it');
      needed = true;
    }
    if (c.signals.text) {
      const hits = ev.docs.filter(([, text]) => c.signals.text?.test(text)).map(([f]) => f);
      if (hits.length)
        reasons.push(
          `mentioned in ${hits.slice(0, 3).join(', ')}${hits.length > 3 ? ` and ${hits.length - 3} more` : ''}`,
        );
    }
    if (reasons.length) out.push({ id: c.id, level: needed ? 'needed' : 'suggested', reasons });
  }
  return out.sort((a, b) => (a.level === b.level ? 0 : a.level === 'needed' ? -1 : 1));
}

// ---------- installed state ----------

export interface Installed {
  at: string;
  /** Apps where it is turned on or off by hand; otherwise it is on where the app needs or mentions it. */
  apps?: Record<string, boolean>;
}

export interface ConnectorState {
  installed: Record<string, Installed>;
  custom: ConnectorDef[];
}

const INSTALLED = 'connectors.installed';
const CUSTOM = 'connectors.custom';

export interface ConnectorDeps {
  setting: <T>(key: string, fallback: T) => T;
  setSetting: (key: string, value: unknown) => void;
  hasSecret: (name: string) => boolean;
  /** The app folder and stack, for recommendations. */
  app: (appId: string) => { path: string; stack: AppStack } | null;
}

type CustomStored = Omit<ConnectorDef, 'signals'>;

export function catalogOf(deps: Pick<ConnectorDeps, 'setting'>): ConnectorDef[] {
  const custom = deps.setting<CustomStored[]>(CUSTOM, []).map((c) => ({ ...c, signals: {}, custom: true }));
  return [...CONNECTORS, ...custom];
}

const recCache = new Map<string, { at: number; recs: Recommendation[] }>();

export function recommendationsFor(appId: string, deps: ConnectorDeps, fresh = false): Recommendation[] {
  const hit = recCache.get(appId);
  if (!fresh && hit && Date.now() - hit.at < 60_000) return hit.recs;
  const app = deps.app(appId);
  const recs = app && existsSync(app.path) ? recommend(app.stack, appEvidence(app.path), catalogOf(deps)) : [];
  recCache.set(appId, { at: Date.now(), recs });
  return recs;
}

/** Installed and on for this app: turned on by hand, or (not turned off and) the app needs or mentions it. */
export function onForApp(id: string, appId: string | null, deps: ConnectorDeps): boolean {
  const inst = deps.setting<Record<string, Installed>>(INSTALLED, {})[id];
  if (!inst) return false;
  if (!appId) return false;
  const byHand = inst.apps?.[appId];
  if (byHand !== undefined) return byHand;
  const c = catalogOf(deps).find((x) => x.id === id);
  // A custom connector has no signals: it is on for every app until you turn it off for one.
  // A research tool (no app-specific signals) is for every app once installed.
  if (c?.custom || (c && !c.signals.stack && !c.signals.text && !c.signals.deps)) return true;
  return recommendationsFor(appId, deps).some((r) => r.id === id);
}

/** MCP servers of installed connectors for this role and app; one whose keys are missing is left out. */
export function connectorServers(role: string, appId: string | null, deps: ConnectorDeps): McpServer[] {
  const out: McpServer[] = [];
  for (const c of catalogOf(deps)) {
    if (!c.mcp || !c.roles.includes(role) || !onForApp(c.id, appId, deps)) continue;
    if (c.keys.some((k) => !deps.hasSecret(k.name))) continue;
    const name = `cx-${c.id}`.replace(/[^\w-]/g, '-');
    if ('url' in c.mcp)
      out.push({ name, command: '', args: [], url: c.mcp.url, bearerEnv: c.mcp.bearerEnv, passEnv: [c.mcp.bearerEnv] });
    else out.push({ name, command: c.mcp.command, args: c.mcp.args, passEnv: c.mcp.passEnv ?? [] });
  }
  return out;
}

/** What a session of this app is told: connected services (tools and key names) and needed ones that are not. */
export function connectorBrief(appId: string | null, role: string, deps: ConnectorDeps): string | null {
  if (!appId) return null;
  const recs = recommendationsFor(appId, deps);
  if (!recs.length) return null;
  const cat = catalogOf(deps);
  const lines: string[] = [];
  const missing: string[] = [];
  for (const r of recs) {
    const c = cat.find((x) => x.id === r.id);
    if (!c) continue;
    const keysOk = c.keys.every((k) => deps.hasSecret(k.name));
    if (onForApp(c.id, appId, deps) && keysOk) {
      const tools = c.mcp && c.roles.includes(role) ? ` MCP tools: \`cx-${c.id}\` (${c.description})` : '';
      const keys = c.keys.length
        ? ` Keys in the keychain (read from env, never hard-code): ${c.keys.map((k) => k.name).join(', ')}.`
        : '';
      lines.push(`- ${c.name}: connected.${tools}${keys}`);
    } else if (r.level === 'needed') {
      missing.push(
        `- ${c.name}: not connected${c.keys.length ? ` (${c.keys.map((k) => k.name).join(', ')})` : ''}. Build against a fake or mock and keep it switchable; the owner connects it in Marketplace › Connectors.`,
      );
    }
  }
  if (!lines.length && !missing.length) return null;
  return [
    '## Connected services (Marketplace › Connectors)',
    ...lines,
    ...(missing.length ? ['', 'Needed but not connected yet:', ...missing] : []),
  ].join('\n');
}

// ---------- test a connector ----------

export async function testConnector(
  c: ConnectorDef,
  deps: { secret: (name: string) => string | null; resolveBin: (n: string) => string | null; fetch?: typeof fetch },
): Promise<{ ok: boolean; detail: string }> {
  const missing = c.keys.filter((k) => !deps.secret(k.name)).map((k) => k.name);
  if (missing.length) return { ok: false, detail: `Missing ${missing.join(', ')}` };
  if (!c.mcp) return { ok: true, detail: 'Keys are stored; the app reads them from its environment.' };
  if ('command' in c.mcp)
    return deps.resolveBin(c.mcp.command)
      ? { ok: true, detail: `Runs with ${c.mcp.command} ${c.mcp.args.join(' ')}` }
      : { ok: false, detail: `${c.mcp.command} is not installed on this computer` };
  const f = deps.fetch ?? fetch;
  try {
    const res = await f(c.mcp.url, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
        authorization: `Bearer ${deps.secret(c.mcp.bearerEnv) ?? ''}`,
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'shipwright', version: '1' } },
      }),
      signal: AbortSignal.timeout(15_000),
    });
    if (res.ok) return { ok: true, detail: `${c.name} answered: the key works` };
    if (res.status === 401 || res.status === 403)
      return { ok: false, detail: `${c.name} refused the key (HTTP ${res.status})` };
    return { ok: false, detail: `${c.name} answered HTTP ${res.status}` };
  } catch (e) {
    return { ok: false, detail: `Could not reach ${c.name}: ${(e as Error).message}` };
  }
}

// ---------- tRPC ----------

export function connectorDeps(engine: Engine): ConnectorDeps {
  const sec = secretStore(engine);
  return {
    setting: (k, f) => engine.store.getSetting(k, f),
    setSetting: (k, v) => engine.store.setSetting(k, v),
    hasSecret: (n) => sec.has(n),
    app: (appId) => {
      const a = engine.store.apps().find((x) => x.id === appId);
      return a ? { path: a.path, stack: engine.stackOf(appId) } : null;
    },
  };
}

const KEY_NAME = /^[A-Z][A-Z0-9_]{1,63}$/;

export function connectorsRouters(engine: Engine) {
  const sec = secretStore(engine);
  const deps = connectorDeps(engine);
  const view = (c: ConnectorDef, appId: string | null) => {
    const inst = deps.setting<Record<string, Installed>>(INSTALLED, {})[c.id] ?? null;
    return {
      id: c.id,
      name: c.name,
      vendor: c.vendor,
      category: c.category,
      description: c.description,
      docs: c.docs,
      builtIn: !!c.builtIn,
      custom: !!c.custom,
      kind: (c.mcp ? ('url' in c.mcp ? 'remote' : 'local') : 'keys') as 'remote' | 'local' | 'keys',
      roles: c.roles,
      browser: c.browser ?? null,
      keys: c.keys.map((k) => ({ ...k, stored: sec.has(k.name) })),
      installed: !!inst,
      onForApp: appId ? onForApp(c.id, appId, deps) : null,
    };
  };
  /** The common connect dialog's form: a built-in connection by id, or a connector as `cx:<id>`. */
  const formOf = (id: string): ConnectForm | null => {
    if (id.startsWith('cx:')) {
      const c = catalogOf(deps).find((x) => x.id === id.slice(3));
      return c && !c.builtIn ? connectorForm(c) : null;
    }
    return FORMS[id] ?? null;
  };
  const ctx = connectionCtx(engine);
  return {
    connect: t.router({
      /** What a service needs (browser sign-in, values, files), whether each is stored, and who is signed in. */
      form: t.procedure.input(z.object({ id: z.string().max(80) })).query(async ({ input }) => {
        const f = formOf(input.id);
        if (!f) throw new TRPCError({ code: 'NOT_FOUND', message: `Nothing to connect for ${input.id}` });
        const status = input.id.startsWith('cx:') ? null : await checkConnection(input.id, ctx);
        return {
          ...f,
          fields: f.fields.map((x) => ({ ...x, stored: sec.has(x.name) })),
          status: status ? { state: status.state, who: status.who, detail: status.detail } : null,
        };
      }),
      /** Stores the values given (empty ones keep what is stored); checks files; turns store connect on when complete. */
      save: t.procedure
        .input(z.object({ id: z.string().max(80), values: z.record(z.string(), z.string().max(60_000)) }))
        .mutation(({ input }) => {
          const f = formOf(input.id);
          if (!f) throw new TRPCError({ code: 'NOT_FOUND', message: `Nothing to connect for ${input.id}` });
          const problems = f.fields.map((x) => checkValue(x, input.values[x.name] ?? '')).filter(Boolean);
          if (problems.length) throw new TRPCError({ code: 'BAD_REQUEST', message: problems.join('; ') });
          for (const x of f.fields) {
            const v = input.values[x.name]?.trim();
            if (v) for (const n of [x.name, ...(x.aliases ?? [])]) sec.set(n, v);
          }
          const missing = f.fields.filter((x) => !x.optional && !sec.has(x.name)).map((x) => x.name);
          if (f.enable && !missing.length) deps.setSetting(f.enable, true);
          if (input.id.startsWith('cx:')) {
            const all = deps.setting<Record<string, Installed>>(INSTALLED, {});
            const cid = input.id.slice(3);
            deps.setSetting(INSTALLED, { ...all, [cid]: { at: new Date().toISOString(), apps: all[cid]?.apps } });
            recCache.clear();
          }
          return { missing };
        }),
    }),
    connectors: t.router({
      catalog: t.procedure.input(z.object({ appId: z.string().nullable() }).optional()).query(({ input }) => ({
        items: catalogOf(deps).map((c) => view(c, input?.appId ?? null)),
        oauthOnly: OAUTH_ONLY,
      })),
      recommend: t.procedure
        .input(z.object({ appId: z.string(), fresh: z.boolean().optional() }))
        .query(({ input }) => {
          const cat = catalogOf(deps);
          return recommendationsFor(input.appId, deps, input.fresh).map((r) => {
            const c = cat.find((x) => x.id === r.id) as ConnectorDef;
            return { ...r, connector: view(c, input.appId) };
          });
        }),
      install: t.procedure
        .input(z.object({ id: z.string(), keys: z.record(z.string(), z.string().max(20_000)).default({}) }))
        .mutation(({ input }) => {
          const c = catalogOf(deps).find((x) => x.id === input.id);
          if (!c || c.builtIn) throw new TRPCError({ code: 'BAD_REQUEST', message: 'Unknown connector' });
          for (const k of c.keys) {
            const v = input.keys[k.name]?.trim();
            if (v) for (const n of [k.name, ...(k.aliases ?? [])]) sec.set(n, v);
          }
          const all = deps.setting<Record<string, Installed>>(INSTALLED, {});
          deps.setSetting(INSTALLED, { ...all, [c.id]: { at: new Date().toISOString(), apps: all[c.id]?.apps } });
          recCache.clear();
          const missing = c.keys.filter((k) => !sec.has(k.name)).map((k) => k.name);
          return { ok: true, missing };
        }),
      uninstall: t.procedure
        .input(z.object({ id: z.string(), removeKeys: z.boolean().default(false) }))
        .mutation(({ input }) => {
          const all = { ...deps.setting<Record<string, Installed>>(INSTALLED, {}) };
          delete all[input.id];
          deps.setSetting(INSTALLED, all);
          const c = catalogOf(deps).find((x) => x.id === input.id);
          if (input.removeKeys) for (const k of c?.keys ?? []) sec.delete(k.name);
          if (c?.custom)
            deps.setSetting(
              CUSTOM,
              deps.setting<CustomStored[]>(CUSTOM, []).filter((x) => x.id !== input.id),
            );
          return { ok: true };
        }),
      setApp: t.procedure
        .input(z.object({ id: z.string(), appId: z.string(), on: z.boolean().nullable() }))
        .mutation(({ input }) => {
          const all = deps.setting<Record<string, Installed>>(INSTALLED, {});
          const inst = all[input.id];
          if (!inst) throw new TRPCError({ code: 'BAD_REQUEST', message: 'Install it first' });
          const apps = { ...(inst.apps ?? {}) };
          if (input.on === null) delete apps[input.appId];
          else apps[input.appId] = input.on;
          deps.setSetting(INSTALLED, { ...all, [input.id]: { ...inst, apps } });
          return { ok: true };
        }),
      addCustom: t.procedure
        .input(
          z.object({
            name: z.string().min(2).max(40),
            url: z.string().url().optional(),
            command: z.string().max(200).optional(),
            args: z.array(z.string().max(300)).max(30).default([]),
            keyName: z.string().regex(KEY_NAME).optional(),
            keyValue: z.string().max(20_000).optional(),
            roles: z.array(z.string()).min(1),
          }),
        )
        .mutation(({ input }) => {
          if (!input.url === !input.command)
            throw new TRPCError({ code: 'BAD_REQUEST', message: 'Give a server URL or a command, not both' });
          if (input.url && !input.keyName)
            throw new TRPCError({ code: 'BAD_REQUEST', message: 'A remote server needs the name of its key' });
          const id = `custom-${input.name
            .toLowerCase()
            .replace(/[^a-z0-9]+/g, '-')
            .replace(/^-|-$/g, '')}`;
          const def: CustomStored = {
            id,
            name: input.name,
            vendor: 'Custom',
            category: 'Dev tools',
            description: input.url ? `Remote MCP server ${input.url}` : `Local MCP server: ${input.command}`,
            docs: input.url ?? '',
            keys: input.keyName ? [{ name: input.keyName, label: input.keyName, where: 'From the service' }] : [],
            mcp: input.url
              ? { url: input.url, bearerEnv: input.keyName as string }
              : { command: input.command as string, args: input.args, passEnv: input.keyName ? [input.keyName] : [] },
            roles: input.roles,
            custom: true,
          };
          deps.setSetting(CUSTOM, [...deps.setting<CustomStored[]>(CUSTOM, []).filter((x) => x.id !== id), def]);
          if (input.keyName && input.keyValue?.trim()) sec.set(input.keyName, input.keyValue.trim());
          const all = deps.setting<Record<string, Installed>>(INSTALLED, {});
          deps.setSetting(INSTALLED, { ...all, [id]: { at: new Date().toISOString() } });
          return { id };
        }),
      /**
       * After a browser sign-in (connections.login): takes the CLI's token into the keychain under the connector's
       * key name (Supabase: the CLI access token; GitHub: `gh auth token`; Firebase needs none) and installs it.
       */
      adoptLogin: t.procedure.input(z.object({ id: z.string() })).mutation(({ input }) => {
        const c = catalogOf(deps).find((x) => x.id === input.id);
        if (!c?.browser) throw new TRPCError({ code: 'BAD_REQUEST', message: 'No browser sign-in for this connector' });
        let token: string | null = null;
        if (c.browser === 'supabase') token = cliToken();
        else if (c.browser === 'github') {
          const gh = engine.resolveBin('gh');
          try {
            token = gh
              ? execFileSync(gh, ['auth', 'token'], {
                  encoding: 'utf8',
                  timeout: 15_000,
                  stdio: ['ignore', 'pipe', 'ignore'],
                }).trim() || null
              : null;
          } catch {
            token = null;
          }
        }
        const key = c.keys[0];
        if (key && !token) return { ok: false, detail: `Not signed in to ${c.name} yet` };
        if (key && token) sec.set(key.name, token);
        const all = deps.setting<Record<string, Installed>>(INSTALLED, {});
        deps.setSetting(INSTALLED, { ...all, [c.id]: { at: new Date().toISOString(), apps: all[c.id]?.apps } });
        recCache.clear();
        return { ok: true, detail: `${c.name} connected through the browser` };
      }),
      test: t.procedure.input(z.object({ id: z.string() })).mutation(({ input }) => {
        const c = catalogOf(deps).find((x) => x.id === input.id);
        if (!c) throw new TRPCError({ code: 'BAD_REQUEST', message: 'Unknown connector' });
        return testConnector(c, { secret: (n) => sec.get(n), resolveBin: (n) => engine.resolveBin(n) });
      }),
    }),
  };
}
