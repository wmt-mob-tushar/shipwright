/**
 * Before Build: what the owner must decide and provide, and where every key goes.
 *
 * The tech lead writes docs/11-technical/readiness.json with the plan (decisions with options, the keys the app reads,
 * the accounts it needs). Developers add keys their code needs to docs/11-technical/keys/<module>.json (one file per
 * module, so parallel lanes never conflict); Shipwright reads those from the app and from every module worktree.
 *
 * Keys are kept in the OS keychain under app-scoped names, one per environment (`APP_<id>__DEV__NAME`), so two apps'
 * SUPABASE_URL never collide. `writeEnvFiles` writes .env.example (names only, committed) and .env.development /
 * .env.production (values, gitignored) for the app and its Docker Compose services.
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { z } from 'zod';

export const READINESS_JSON = 'docs/11-technical/readiness.json';
export const KEYS_DIR = 'docs/11-technical/keys';
export const DECISIONS_MD = 'docs/11-technical/decisions.md';
export const ENVS = ['development', 'production'] as const;
export type Env = (typeof ENVS)[number];

const Option = z.object({ id: z.string().min(1), label: z.string().min(1), effect: z.string().default('') });
const Decision = z.object({
  id: z.string().min(1),
  question: z.string().min(1),
  options: z.array(Option).min(2),
  recommended: z.string().nullable().default(null),
  why: z.string().default(''),
  /** What the answer is used for, in one or two plain sentences. */
  usedFor: z.string().default(''),
  /** false: Build doesn't wait for it (it can be answered later, e.g. before Release). */
  required: z.boolean().default(true),
  /** Module ids (docs/05-modules) the answer affects; inferred from the text when left out. */
  modules: z.array(z.string()).default([]),
});
const Key = z.object({
  name: z.string().regex(/^[A-Z][A-Z0-9_]{1,38}$/),
  holds: z.string().default(''),
  /** client: the app build (.env, dart-define); server: the backend (Docker Compose env_file, function secrets); ci. */
  target: z.enum(['client', 'server', 'ci']).default('server'),
  envs: z.array(z.enum(ENVS)).default(['development', 'production']),
  /** false for public values (a URL, an anon key): still stored here, shown in clear in .env files. */
  secret: z.boolean().default(true),
  required: z.boolean().default(true),
  how: z.string().default(''),
  url: z.string().nullable().default(null),
  module: z.string().nullable().default(null),
  modules: z.array(z.string()).default([]),
  /**
   * When it is asked: build (when the module that uses it starts) or release (store, signing and console keys: asked
   * at the release build, with the production value; development runs without them, the code uses a mock).
   * Inferred from the name when left out.
   */
  stage: z.enum(['build', 'release']).nullable().default(null),
  /** Only with these answers, e.g. {"backend": ["supabase"]}: asked once the decision is answered with one of them. */
  when: z.record(z.string(), z.array(z.string())).nullable().default(null),
  /**
   * A file rather than a value (google-services.json, a service-account JSON, a keystore): you pick the file. With
   * dest it is written there in the app (gitignored; {env} becomes development or production) and the env value is
   * that path; without dest the env value is the file in base64.
   */
  file: z
    .object({ dest: z.string().nullable().default(null), accept: z.string().default('') })
    .nullable()
    .default(
      null,
    ) /** A setting with a fixed set of values (a provider, a mode, true/false): shown as buttons, not a paste field. */,
  options: z.array(z.string()).default([]),
  /** The value to use, per environment (a string means both): marked Recommended, one click saves it. */
  recommended: z.preprocess(
    (v) => (typeof v === 'string' ? { development: v, production: v } : v),
    z.object({ development: z.string().optional(), production: z.string().optional() }).nullable().default(null),
  ),
  /** Same value as another key (NEXT_PUBLIC_SUPABASE_URL = SUPABASE_URL): one click copies it. */
  sameAs: z.string().nullable().default(null),
});
const Account = z.object({
  name: z.string().min(1),
  why: z.string().default(''),
  url: z.string().nullable().default(null),
});

export type ReadinessDecision = z.infer<typeof Decision>;
export type ReadinessKey = z.infer<typeof Key>;
export type ReadinessAccount = z.infer<typeof Account>;
export interface Readiness {
  decisions: ReadinessDecision[];
  keys: ReadinessKey[];
  accounts: ReadinessAccount[];
}

const items = <T>(schema: z.ZodType<T>, raw: unknown): T[] =>
  Array.isArray(raw) ? raw.flatMap((x) => (schema.safeParse(x).success ? [schema.parse(x)] : [])) : [];

const readJson = (p: string): Record<string, unknown> | null => {
  try {
    const v = JSON.parse(readFileSync(p, 'utf8'));
    return v && typeof v === 'object' ? (v as Record<string, unknown>) : null;
  } catch {
    return null;
  }
};

/** Key files of the app folder and of every module worktree (lanes declare keys before they merge). */
function keyFiles(appPath: string): string[] {
  const dirs = [join(appPath, KEYS_DIR)];
  const wt = join(appPath, '.shipwright', 'worktrees');
  if (existsSync(wt)) for (const m of readdirSync(wt)) dirs.push(join(wt, m, KEYS_DIR));
  return dirs.flatMap((d) =>
    existsSync(d)
      ? readdirSync(d)
          .filter((f) => f.endsWith('.json'))
          .map((f) => join(d, f))
      : [],
  );
}

export interface ModuleRef {
  id: string;
  title: string;
}

/** The app's modules (docs/05-modules/*.md): id from the file name, title from the first heading. */
export function moduleRefs(appPath: string): ModuleRef[] {
  const dir = join(appPath, 'docs', '05-modules');
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((f) => f.endsWith('.md') && !f.startsWith('_'))
    .sort()
    .map((f) => {
      const id = f.replace(/\.md$/, '');
      let title = id;
      try {
        title = /^#\s+(.+)$/m.exec(readFileSync(join(dir, f), 'utf8'))?.[1]?.trim() ?? id;
      } catch {
        /* id only */
      }
      return { id, title };
    });
}

const PAYMENT =
  /\b(purchase|purchases|billing|subscription|subscriptions|paywall|payment|payments|rtdn|revenuecat|play products?|in-app|iap|price|prices|pricing|refund|entitlement)/i;
const PAYMENT_MODULE = /^(credits|paywall|payments?|billing|subscriptions?|monetization|purchases?|wallet)$/;
const escapeRe = (w: string) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Module ids a piece of text is about: a module id or title named in it, and payment words for the payment module. */
export function inferModules(text: string, modules: ModuleRef[]): string[] {
  const t = text.toLowerCase();
  const out = modules
    .filter((m) =>
      [m.id, m.id.replace(/[-_]/g, ' '), m.title.toLowerCase()]
        .filter((w) => w.length > 2)
        .some((w) => new RegExp(`\\b${escapeRe(w)}\\b`).test(t)),
    )
    .map((m) => m.id);
  if (PAYMENT.test(text)) for (const m of modules) if (PAYMENT_MODULE.test(m.id) && !out.includes(m.id)) out.push(m.id);
  return out;
}

const FILE_NAME = /_(JSON|FILE|KEYSTORE|JKS|P8|P12|PLIST|PEM)$/;
const FILE_HOLDS =
  /\b(google-services\.json|GoogleService-Info\.plist|keystore|\.jks|\.p8|\.p12|json key file|service[- ]account (json|key file))\b/i;
/** A key that is a file, for a list written before the plan said so. */
/** Values that only mention a file (its password, alias, an id, or the file already in base64) are not files. */
const VALUE_NAME = /_(PASSWORD|PASS|ALIAS|BASE64|B64|ID|URL|KEY|TOKEN|SECRET)$/;
export const looksLikeFile = (k: { name: string; holds: string }) =>
  FILE_NAME.test(k.name) || (!VALUE_NAME.test(k.name) && FILE_HOLDS.test(k.holds));

/** A picked file as stored in the keychain: its name and its bytes in base64. */
export const FILE_PREFIX = 'swfile:v1:';
export const encodeFile = (name: string, base64: string) => `${FILE_PREFIX}${name.replace(/[:\n]/g, '_')}:${base64}`;
export function decodeFile(v: string): { name: string; base64: string } | null {
  if (!v.startsWith(FILE_PREFIX)) return null;
  const rest = v.slice(FILE_PREFIX.length);
  const i = rest.indexOf(':');
  return i < 0 ? null : { name: rest.slice(0, i), base64: rest.slice(i + 1) };
}

/** The plan's readiness list plus the keys developers declared; null before the tech lead wrote it. */
export function readReadiness(appPath: string): Readiness | null {
  const base = readJson(join(appPath, READINESS_JSON));
  if (!base) return null;
  const mods = moduleRefs(appPath);
  const keys = items(Key, base.keys);
  for (const f of keyFiles(appPath)) {
    const j = readJson(f);
    const module =
      f
        .split('/')
        .at(-1)
        ?.replace(/\.json$/, '') ?? null;
    for (const k of items(Key, Array.isArray(j) ? j : j?.keys))
      if (!keys.some((x) => x.name === k.name)) keys.push({ ...k, module: k.module ?? module });
  }
  const known = new Set(mods.map((m) => m.id));
  const ok = (m: string) => known.has(m) || mods.length === 0;
  const decisions = items(Decision, base.decisions).map((d) => ({
    ...d,
    modules: d.modules.length
      ? d.modules.filter(ok)
      : inferModules([d.question, d.why, d.usedFor, ...d.options.map((o) => `${o.label} ${o.effect}`)].join(' '), mods),
  }));
  for (const k of keys) {
    if (!k.file && looksLikeFile(k)) k.file = { dest: null, accept: '' };
    if (!k.stage) k.stage = isReleaseKey(k) ? 'release' : 'build';
    // A list written before keys said which answer they belong to: Supabase's own keys go with a Supabase backend.
    if (!k.when && /(^|_)SUPABASE_/.test(k.name) && decisions.some((d) => d.id === 'backend'))
      k.when = { backend: ['supabase'] };
    const declared = [...k.modules, ...(k.module ? [k.module] : [])].filter(ok);
    k.modules = declared.length
      ? [...new Set(declared)]
      : inferModules(`${k.name.replace(/_/g, ' ')} ${k.holds} ${k.how}`, mods);
  }
  return { decisions, keys, accounts: items(Account, base.accounts) };
}

/** Problems with readiness.json (for the tech-docs step's check). */
export function readinessProblems(appPath: string): string[] {
  const j = readJson(join(appPath, READINESS_JSON));
  if (!j) return [`${READINESS_JSON} is missing or not valid JSON`];
  const out: string[] = [];
  const d = items(Decision, j.decisions);
  if (!d.some((x) => x.id === 'backend')) out.push(`${READINESS_JSON} has no "backend" decision`);
  if (!Array.isArray(j.keys)) out.push(`${READINESS_JSON} has no "keys" list`);
  return out;
}

/** The keychain name of one app key in one environment. */
export const appSecretName = (appId: string, env: Env, name: string) =>
  `${appId.toUpperCase()}__${env === 'development' ? 'DEV' : 'PROD'}__${name}`;
export const isAppSecretName = (name: string) => /^APP_[A-Z0-9]+__(DEV|PROD)__/.test(name);

export interface SecretAccess {
  has(name: string): boolean;
  read(name: string): string | null;
}

export interface ReadinessState {
  file: boolean;
  /** answer: an option id, or 'other' with the owner's own words in note. */
  decisions: (ReadinessDecision & { answer: string | null; note: string | null })[];
  modules: ModuleRef[];
  /**
   * active: the key applies with the answers so far (a `when` the answers rule out, or one still unanswered, makes it
   * inactive: it is not asked, counted or written). inactiveWhy says why, in words.
   */
  keys: (ReadinessKey & {
    stored: Record<Env, boolean>;
    skipped: boolean;
    active: boolean;
    inactiveWhy: string | null;
  })[];
  accounts: (ReadinessAccount & { done: boolean })[];
  missing: { decisions: number; keys: number };
  ready: boolean;
}

export function readinessState(
  appId: string,
  appPath: string,
  setting: <T>(key: string, fallback: T) => T,
  secrets: Pick<SecretAccess, 'has'>,
): ReadinessState {
  const r = readReadiness(appPath);
  const answers = setting<Record<string, string>>(`app.${appId}.decisions`, {});
  const skipped = setting<Record<string, boolean>>(`app.${appId}.keys.skip`, {});
  const done = setting<Record<string, boolean>>(`app.${appId}.accounts.done`, {});
  const notes = setting<Record<string, string>>(`app.${appId}.decisions.notes`, {});
  const decisions = (r?.decisions ?? []).map((d) => ({
    ...d,
    answer: answers[d.id] ?? null,
    note: answers[d.id] === 'other' ? (notes[d.id] ?? null) : null,
  }));
  const why = (k: ReadinessKey): string | null => {
    for (const [id, options] of Object.entries(k.when ?? {})) {
      const d = decisions.find((x) => x.id === id);
      if (!d) continue;
      const label = (o: string) => d.options.find((x) => x.id === o)?.label ?? o;
      if (!d.answer) return `Asked once "${d.question}" is answered (only for ${options.map(label).join(' or ')})`;
      if (!options.includes(d.answer))
        return `Not used: you chose ${d.answer === 'other' ? 'your own answer' : label(d.answer)} for "${d.question}"`;
    }
    return null;
  };
  const keys = (r?.keys ?? []).map((k) => {
    const inactiveWhy = why(k);
    return {
      ...k,
      ...choicesOf(k),
      stored: Object.fromEntries(ENVS.map((e) => [e, secrets.has(appSecretName(appId, e, k.name))])) as Record<
        Env,
        boolean
      >,
      skipped: !!skipped[k.name],
      active: !inactiveWhy,
      inactiveWhy,
    };
  });
  const accounts = (r?.accounts ?? []).map((a) => ({ ...a, done: !!done[a.name] }));
  // Every question is answered before any module is built (optional ones too: "required" only says what the
  // owner can't skip with an own answer of "later"). Keys are asked when a step needs them (keysMissing).
  const missingKeys = keysMissing({ keys }, '*').length;
  const missingDecisions = decisions.filter((d) => !d.answer).length;
  return {
    file: !!r,
    decisions,
    modules: moduleRefs(appPath),
    keys,
    accounts,
    missing: { decisions: missingDecisions, keys: missingKeys },
    ready: !!r && missingDecisions === 0,
  };
}

/**
 * Options, recommended values and a same-as key for plans written before these fields existed, read from the key's
 * own text: true/false flags, "X or Y" choices, "Production must be Y", "Same value as OTHER_KEY". A secret never
 * gets options (its value is never one of a few words).
 */
export function choicesOf(k: ReadinessKey): Pick<ReadinessKey, 'options' | 'recommended' | 'sameAs'> {
  const text = `${k.holds} ${k.how}`;
  const sameAs = k.sameAs ?? /\bSame value as ([A-Z][A-Z0-9_]{1,38})\b/.exec(text)?.[1] ?? null;
  let options = k.options;
  if (!options.length && !k.secret && !k.file) {
    if (
      /\btrue\b[^.]*\bfalse\b|\bfalse\b[^.]*\btrue\b/i.test(text) ||
      /(^|_)(ENABLED|DISABLED)$|^(ENABLE|DISABLE|USE|IS)_/.test(k.name)
    )
      options = ['true', 'false'];
    else {
      const after = k.holds
        .split(':')
        .slice(1)
        .join(':')
        .replace(/\([^)]*\)/g, '');
      const m = /^\s*((?:[a-z][\w-]*\s*,\s*)*[a-z][\w-]*)\s*,?\s+or\s+([a-z][\w-]*)\b/.exec(after);
      if (m) options = [...(m[1] ?? '').split(/\s*,\s*/), m[2] ?? ''].filter(Boolean);
    }
  }
  let recommended = k.recommended;
  if (!recommended && options.length) {
    const prod = /\bproduction (?:must be|uses|is) ([a-z][\w-]*)\b/i.exec(text)?.[1];
    const dev = /\bdevelopment (?:must be|uses|is) ([a-z][\w-]*)\b/i.exec(text)?.[1];
    // A value whose note says it is for development (a fake or mock provider) is the development pick.
    const devOnly = options.find((o) => new RegExp(`\\b${o}\\s*\\([^)]*development`, 'i').test(k.holds));
    const pick = {
      ...(dev && options.includes(dev) ? { development: dev } : devOnly ? { development: devOnly } : {}),
      ...(prod && options.includes(prod) ? { production: prod } : {}),
    };
    recommended = Object.keys(pick).length ? pick : null;
  }
  return { options, recommended, sameAs };
}

/**
 * Keys that hold the same value as another key (sameAs, e.g. NEXT_PUBLIC_SUPABASE_URL = SUPABASE_URL) are kept equal
 * to it, per environment: filled when missing and updated when the source changes, so the owner gives each value
 * once. Values move keychain to keychain only. Returns the keys it wrote.
 */
export function syncSameAs(
  appId: string,
  appPath: string,
  secrets: SecretAccess & { set(name: string, value: string): unknown },
): string[] {
  const r = readReadiness(appPath);
  const wrote: string[] = [];
  for (const k of r?.keys ?? []) {
    const from = choicesOf(k).sameAs;
    if (!from || from === k.name) continue;
    for (const env of k.envs) {
      const src = secrets.read(appSecretName(appId, env, from));
      if (!src) continue;
      const name = appSecretName(appId, env, k.name);
      if (secrets.read(name) === src) continue;
      secrets.set(name, src);
      wrote.push(`${k.name} (${env})`);
    }
  }
  return wrote;
}

/** Store, console and signing keys: needed for the release build and the stores, never for development. */
const RELEASE_NAME =
  /^(GOOGLE_PLAY|PLAY_|APP_STORE|APPSTORE|ASC_|APPLE_|IOS_(DIST|SIGN|PROVISION|CERT)|ANDROID_(KEYSTORE|KEY_|UPLOAD|SIGN)|FASTLANE|MATCH_|CODEMAGIC|STORE_|FIREBASE_APP_DISTRIBUTION|APP_DISTRIBUTION)/;
const RELEASE_TEXT =
  /\b(Play Console|Google Play Developer API|App Store Connect|upload key|keystore|signing (key|certificate)|provisioning profile)\b/i;
export const isReleaseKey = (k: { name: string; holds?: string }) =>
  RELEASE_NAME.test(k.name) || RELEASE_TEXT.test(k.holds ?? '');

/**
 * Required keys still missing for one scope. A module id: that module's build keys (development value). '*': every
 * build key (the app runs on a device). 'release': the release keys (production value; development value when the
 * key has no production one). Inactive keys (ruled out by an answer) never count.
 */
export function keysMissing(
  s: { keys: ReadinessState['keys'] },
  scope: string | '*' | 'release',
): ReadinessState['keys'] {
  return s.keys.filter((k) => {
    if (!k.active || !k.required || k.skipped) return false;
    if (scope === 'release') {
      if (k.stage !== 'release') return false;
      const env: Env = k.envs.includes('production') ? 'production' : 'development';
      return !k.stored[env];
    }
    if (k.stage === 'release') return false;
    return k.envs.includes('development') && !k.stored.development && (scope === '*' || k.modules.includes(scope));
  });
}

const quote = (v: string) => (/^[\w@%+=:,./-]*$/.test(v) ? v : JSON.stringify(v));

/**
 * Writes .env.example (every name, what it holds, no values) and .env.<env> with the stored values, and keeps the
 * value files out of git. Keys the owner skipped are left empty (code uses its mock for them).
 */
export function writeEnvFiles(appId: string, appPath: string, keys: ReadinessKey[], secrets: SecretAccess): string[] {
  const written: string[] = [];
  const example = [
    '# Written by Shipwright from docs/11-technical/readiness.json. Values live in the OS keychain;',
    '# Workspace › Keys and secrets writes .env.development and .env.production (never commit those).',
    ...keys.flatMap((k) => [
      `# ${k.holds || k.name} (${k.target}${k.secret ? ', secret' : ''}${k.file ? (k.file.dest ? `, file at ${k.file.dest}` : ', file in base64') : ''})`,
      `${k.name}=`,
    ]),
    '',
  ].join('\n');
  writeFileSync(join(appPath, '.env.example'), example);
  written.push('.env.example');
  const ignore = ['.env', '.env.development', '.env.production', '.env.local'];
  const root = resolve(appPath);
  for (const env of ENVS) {
    const lines = keys
      .filter((k) => k.envs.includes(env))
      .map((k) => {
        const raw = secrets.read(appSecretName(appId, env, k.name)) ?? '';
        const f = raw ? decodeFile(raw) : null;
        if (!f) return `${k.name}=${quote(raw)}`;
        const dest = k.file?.dest?.replaceAll('{env}', env);
        const abs = dest ? resolve(root, dest) : null;
        // A file with a place in the app goes there (never outside the app folder); the env value is its path.
        if (dest && abs?.startsWith(`${root}/`)) {
          mkdirSync(dirname(abs), { recursive: true });
          writeFileSync(abs, Buffer.from(f.base64, 'base64'), { mode: 0o600 });
          const rel = relative(root, abs);
          if (k.secret && !ignore.includes(rel)) ignore.push(rel);
          if (!written.includes(rel)) written.push(rel);
          return `${k.name}=${quote(rel)}`;
        }
        return `${k.name}=${f.base64}`;
      });
    writeFileSync(join(appPath, `.env.${env}`), `${lines.join('\n')}\n`, { mode: 0o600 });
    written.push(`.env.${env}`);
  }
  const gi = join(appPath, '.gitignore');
  const cur = existsSync(gi) ? readFileSync(gi, 'utf8') : '';
  const want = ignore.filter((l) => !cur.split('\n').some((x) => x.trim() === l));
  if (want.length) writeFileSync(gi, `${cur}${cur && !cur.endsWith('\n') ? '\n' : ''}${want.join('\n')}\n`);
  return written;
}

/** docs/11-technical/decisions.md: the owner's answers, which every agent reads with the technical docs. */
export function writeDecisions(
  appPath: string,
  decisions: (ReadinessDecision & { answer: string | null; note?: string | null })[],
): void {
  mkdirSync(join(appPath, 'docs', '11-technical'), { recursive: true });
  const rows = decisions.map((d) => {
    const o = d.options.find((x) => x.id === d.answer);
    const text =
      d.answer === 'other' && d.note
        ? `**The owner's own answer:** ${d.note}`
        : o
          ? `**${o.label}**${o.effect ? `: ${o.effect}` : ''}`
          : '_Not answered yet._';
    return `## ${d.question}\n\n${text}\n`;
  });
  writeFileSync(
    join(appPath, DECISIONS_MD),
    `---\nstatus: done\nowner: you\n---\n# Owner decisions\n\nThese win over every other document.\n\n${rows.join('\n')}`,
  );
}

/** The rule every Build agent follows for keys (appended to their prompts). */
export const KEYS_RULE = `## Keys and secrets
- Never hard-code a key, token, URL of a service, or password. Read it from the environment.
- When your code needs a key that ${READINESS_JSON} doesn't list, add it to ${KEYS_DIR}/<your module id>.json as {"keys": [{"name": "UPPER_SNAKE", "holds": "what it is", "target": "client" | "server" | "ci", "envs": ["development", "production"], "secret": true, "required": true, "how": "where the owner gets it", "url": "the page", "options": ["only for a setting with fixed values"], "recommended": "the value to use", "sameAs": "OTHER_KEY when it is the same value"}]}. Shipwright asks the owner for it and writes it to the env files.
- Shipwright writes .env.development and .env.production (gitignored) and .env.example. Flutter reads them with --dart-define-from-file=.env.development; a Node backend through Docker Compose env_file; never commit value files.
- A key the owner skipped stays empty: code against a mock or fake for it, behind the same interface.
- Store, console and signing keys ("stage": "release": Google Play service account, package name, Play Integrity, App Store Connect, keystores) are only asked at Release: development must build and run without them, on the same mock path.`;
