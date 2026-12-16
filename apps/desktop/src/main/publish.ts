/**
 * Publishing (P6 Release, P7 Store) and the Marketing track, read from the app folder: the store-rule catalogue
 * (./store-rules.json, versioned), zero-token script checks against the app's code, the store agent's pre-check
 * (docs/11-store/precheck.json), release artifacts and notes (docs/09-releases/), marketing files
 * (docs/10-marketing/), and whether Firebase App Distribution and Store connect are set up.
 *
 * Nothing here talks to App Store Connect, Play Console or Firebase: Store connect is a switch (settings
 * `store.connect.apple` / `store.connect.google`, default off) that needs its keys in the OS keychain first.
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { basename, join, relative } from 'node:path';
import { APPLE_LATER } from './platforms';
import CATALOGUE from './store-rules.json';

export type Platform = 'apple' | 'google';
export type Result = 'pass' | 'fail' | 'warning' | 'manual';

export interface Rule {
  id: string;
  platform: Platform;
  section: string;
  title: string;
  check: 'script' | 'agent' | 'manual';
  /** Router role fixes go to; 'you' for what only a person can do. */
  route: string;
  script?: string;
  hint?: string;
  minTargetSdk?: number;
  /** Added by you (setting `store.rules.custom`). */
  custom?: boolean;
}

export interface Catalogue {
  version: string;
  synced: string;
  note: string;
  sources: Record<Platform, string>;
  sections: { platform: Platform; id: string; title: string }[];
  rules: Rule[];
  changes: { platform: Platform; since: string; title: string; rules: string[] }[];
}

export interface CheckResult {
  id: string;
  result: Result;
  evidence: string;
  fix?: string | null;
  route?: string | null;
}

/** The bundled catalogue plus your own rules. */
export function catalogue(custom: Rule[] = []): Catalogue {
  const base = CATALOGUE as Catalogue;
  const ids = new Set(base.rules.map((r) => r.id));
  return {
    ...base,
    rules: [...base.rules, ...custom.filter((r) => !ids.has(r.id)).map((r) => ({ ...r, custom: true }))],
  };
}

const read = (path: string): string | null => {
  try {
    return existsSync(path) && statSync(path).isFile() ? readFileSync(path, 'utf8') : null;
  } catch {
    return null;
  }
};
const readJson = <T>(path: string): T | null => {
  const t = read(path);
  if (t === null) return null;
  try {
    return JSON.parse(t) as T;
  } catch {
    return null;
  }
};

/** Front matter fields (lowercase keys) and the body of a markdown file. */
export function frontMatterOf(text: string): { props: Record<string, string>; body: string } {
  const m = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/.exec(text);
  const props: Record<string, string> = {};
  if (m?.[1])
    for (const line of m[1].split('\n')) {
      const kv = /^([A-Za-z][\w-]*):\s*(.*)$/.exec(line);
      if (kv?.[1]) props[kv[1].toLowerCase()] = (kv[2] ?? '').trim().replace(/^["']|["']$/g, '');
    }
  return { props, body: m ? text.slice(m[0].length) : text };
}

/** Platforms from the intake's front matter (`platforms: [android, ios]`); both when it doesn't say. */
export function platformsOf(appPath: string): Platform[] {
  const intake = read(join(appPath, 'docs', '00-intake.md')) ?? '';
  const raw = frontMatterOf(intake).props.platforms ?? '';
  const out: Platform[] = [];
  if (/ios|iphone|apple/i.test(raw)) out.push('apple');
  if (/android|google/i.test(raw)) out.push('google');
  return out.length ? out : ['apple', 'google'];
}

/**
 * Store options: `appleLater` when the app lists iOS but nothing can build it yet (no Mac, iOS off in CI; see
 * ./platforms). Its App Store rules are then "later": not checked, not sent to agents, not in the score.
 */
export interface StoreOpts {
  appleLater?: boolean;
}

/** The stores checked now, and the ones left for later. */
export function activePlatforms(appPath: string, opts: StoreOpts = {}): { now: Platform[]; later: Platform[] } {
  const all = platformsOf(appPath);
  const later = opts.appleLater && all.includes('apple') ? (['apple'] as Platform[]) : [];
  return { now: all.filter((p) => !later.includes(p)), later };
}

// ---------- zero-token script checks ----------

const SKIP_DIRS = new Set([
  'node_modules',
  '.git',
  '.dart_tool',
  'build',
  '.shipwright',
  'Pods',
  '.gradle',
  'ios/Pods',
  'dist',
  '.expo',
  'docs',
]);
const SOURCE_EXT = /\.(dart|ts|tsx|js|jsx|kt|swift|java)$/;

/** Source files of the app (lib/, src/, app/, …), capped so a huge folder can't stall a check. */
function sources(appPath: string, cap = 4000): string[] {
  const out: string[] = [];
  const walk = (dir: string) => {
    if (out.length >= cap) return;
    let names: string[];
    try {
      names = readdirSync(dir);
    } catch {
      return;
    }
    for (const n of names) {
      if (out.length >= cap) return;
      if (n.startsWith('.') && n !== '.') continue;
      const p = join(dir, n);
      if (SKIP_DIRS.has(n)) continue;
      let st: ReturnType<typeof statSync>;
      try {
        st = statSync(p);
      } catch {
        continue;
      }
      if (st.isDirectory()) walk(p);
      else if (SOURCE_EXT.test(n) && st.size < 400_000) out.push(p);
    }
  };
  walk(appPath);
  return out;
}

/** First match of `re` in the app's source, as "file:line". */
function findInSource(appPath: string, files: string[], re: RegExp): string | null {
  for (const f of files) {
    const t = read(f);
    if (!t) continue;
    const m = re.exec(t);
    if (m) return `${relative(appPath, f)}:${t.slice(0, m.index).split('\n').length}`;
  }
  return null;
}

const ANDROID_MANIFEST = 'android/app/src/main/AndroidManifest.xml';
const GRADLE = ['android/app/build.gradle.kts', 'android/app/build.gradle'];

function infoPlist(appPath: string): { path: string; text: string } | null {
  const ios = join(appPath, 'ios');
  if (!existsSync(ios)) return null;
  const tries = ['Runner/Info.plist'];
  try {
    for (const d of readdirSync(ios)) tries.push(`${d}/Info.plist`);
  } catch {
    /* no ios folder */
  }
  for (const t of tries) {
    const text = read(join(ios, t));
    if (text !== null) return { path: `ios/${t}`, text };
  }
  return null;
}

/** pubspec.yaml or package.json, for the plugins the app uses. */
const depsText = (appPath: string) =>
  `${read(join(appPath, 'pubspec.yaml')) ?? ''}\n${read(join(appPath, 'package.json')) ?? ''}`;

const PERMISSION_KEYS: { dep: RegExp; key: string; what: string }[] = [
  {
    dep: /\b(camera|mobile_scanner|image_picker|expo-camera|vision-camera)\b/,
    key: 'NSCameraUsageDescription',
    what: 'camera',
  },
  {
    dep: /\b(image_picker|photo_manager|expo-image-picker|expo-media-library)\b/,
    key: 'NSPhotoLibraryUsageDescription',
    what: 'photo library',
  },
  { dep: /\b(geolocator|location|expo-location)\b/, key: 'NSLocationWhenInUseUsageDescription', what: 'location' },
  {
    dep: /\b(record|speech_to_text|flutter_sound|expo-av|expo-audio)\b/,
    key: 'NSMicrophoneUsageDescription',
    what: 'microphone',
  },
  { dep: /\b(contacts_service|flutter_contacts|expo-contacts)\b/, key: 'NSContactsUsageDescription', what: 'contacts' },
  { dep: /\b(local_auth|expo-local-authentication)\b/, key: 'NSFaceIDUsageDescription', what: 'Face ID' },
];

const SENSITIVE = [
  'READ_SMS',
  'SEND_SMS',
  'RECEIVE_SMS',
  'READ_CALL_LOG',
  'WRITE_CALL_LOG',
  'MANAGE_EXTERNAL_STORAGE',
  'ACCESS_BACKGROUND_LOCATION',
  'QUERY_ALL_PACKAGES',
  'REQUEST_INSTALL_PACKAGES',
];

type ScriptCheck = (appPath: string, rule: Rule, files: () => string[]) => CheckResult | null;

const SCRIPT_CHECKS: Record<string, ScriptCheck> = {
  'target-sdk': (appPath, rule) => {
    const min = rule.minTargetSdk ?? 36;
    for (const g of GRADLE) {
      const t = read(join(appPath, g));
      if (t === null) continue;
      const m = /targetSdk(?:Version)?\s*(?:=|\s)\s*(\d+)/.exec(t);
      if (m?.[1]) {
        const v = Number(m[1]);
        const line = t.slice(0, m.index).split('\n').length;
        return v >= min
          ? { id: rule.id, result: 'pass', evidence: `targetSdk ${v} · ${g}:${line}` }
          : {
              id: rule.id,
              result: 'fail',
              evidence: `targetSdk ${v} is below ${min} · ${g}:${line}`,
              fix: `Set targetSdk = ${min} in ${g} and re-run the checks.`,
            };
      }
      if (/flutter\.targetSdkVersion/.test(t))
        return {
          id: rule.id,
          result: 'warning',
          evidence: `targetSdk comes from the Flutter SDK default (flutter.targetSdkVersion) · ${g}`,
          fix: `Pin targetSdk = ${min} in ${g}, or confirm the Flutter version's default is ${min} or higher.`,
        };
    }
    const app = readJson<{ expo?: { android?: { targetSdkVersion?: number } } }>(join(appPath, 'app.json'));
    const v = app?.expo?.android?.targetSdkVersion;
    if (typeof v === 'number')
      return v >= min
        ? { id: rule.id, result: 'pass', evidence: `targetSdkVersion ${v} · app.json` }
        : {
            id: rule.id,
            result: 'fail',
            evidence: `targetSdkVersion ${v} is below ${min} · app.json`,
            fix: `Set expo.android.targetSdkVersion to ${min}.`,
          };
    return null;
  },
  'usage-strings': (appPath, rule) => {
    const plist = infoPlist(appPath);
    const deps = depsText(appPath);
    if (!plist) return null;
    const needed = PERMISSION_KEYS.filter((p) => p.dep.test(deps));
    const has = (k: string) => new RegExp(`<key>${k}</key>\\s*<string>\\s*\\S[^<]*</string>`).test(plist.text);
    const missing = needed.filter((p) => !has(p.key));
    if (missing.length)
      return {
        id: rule.id,
        result: 'fail',
        evidence: `${missing.map((p) => p.key).join(', ')} missing in ${plist.path} (the app uses ${missing.map((p) => p.what).join(', ')})`,
        fix: `Add ${missing.map((p) => p.key).join(', ')} to ${plist.path} with a sentence saying why the app needs it.`,
      };
    return {
      id: rule.id,
      result: 'pass',
      evidence: needed.length
        ? `${needed.map((p) => p.key).join(', ')} set in ${plist.path}`
        : `No permission plugins found; ${plist.path} needs no purpose strings`,
    };
  },
  'account-deletion': (appPath, rule, files) => {
    const f = files();
    if (!f.length) return null;
    const del = findInSource(
      appPath,
      f,
      /delete[_ -]?account|deleteAccount|account[_ -]?deletion|deleteUser|delete_user|removeAccount/i,
    );
    if (del) return { id: rule.id, result: 'pass', evidence: `Account deletion found · ${del}` };
    const signup = findInSource(appPath, f, /sign[_ -]?up|signUp|createUserWith|auth\.signUp|register\(/i);
    if (signup)
      return {
        id: rule.id,
        result: 'fail',
        evidence: `The app creates accounts (${signup}) but no account deletion was found`,
        fix: 'Add "Delete account" in Settings that deletes the account and its data on the backend, with a confirmation step.',
      };
    return { id: rule.id, result: 'pass', evidence: 'The app has no sign-up, so there are no accounts to delete' };
  },
  'privacy-manifest': (appPath, rule) => {
    if (!existsSync(join(appPath, 'ios'))) return null;
    const found = [
      'ios/Runner/PrivacyInfo.xcprivacy',
      ...readdirSafe(join(appPath, 'ios')).map((d) => `ios/${d}/PrivacyInfo.xcprivacy`),
    ].find((p) => existsSync(join(appPath, p)));
    return found
      ? { id: rule.id, result: 'pass', evidence: `${found} present` }
      : {
          id: rule.id,
          result: 'fail',
          evidence: 'No PrivacyInfo.xcprivacy in ios/',
          fix: 'Add ios/Runner/PrivacyInfo.xcprivacy declaring the required-reason APIs the app and its SDKs use.',
        };
  },
  'apple-login': (appPath, rule, files) => {
    const deps = depsText(appPath);
    const third =
      /\b(google_sign_in|flutter_facebook_auth|@react-native-google-signin|expo-auth-session|react-native-fbsdk)/.exec(
        deps,
      )?.[1] ??
      (files().length
        ? findInSource(appPath, files(), /signInWithOAuth\([^)]*(google|facebook)|GoogleSignIn\(/i)
        : null);
    if (!third)
      return deps.trim() || files().length
        ? { id: rule.id, result: 'pass', evidence: 'No third-party login found' }
        : null;
    const apple =
      /\b(sign_in_with_apple|expo-apple-authentication|@invertase\/react-native-apple-authentication)\b/.test(deps) ||
      !!findInSource(appPath, files(), /signInWithApple|AppleAuthProvider|SignInWithApple/);
    return apple
      ? { id: rule.id, result: 'pass', evidence: `Sign in with Apple offered next to ${third}` }
      : {
          id: rule.id,
          result: 'fail',
          evidence: `${third} is used without Sign in with Apple`,
          fix: 'Offer Sign in with Apple on the login screen wherever another third-party login is offered.',
        };
  },
  'background-modes': (appPath, rule) => {
    const plist = infoPlist(appPath);
    if (!plist) return null;
    const m = /<key>UIBackgroundModes<\/key>\s*<array>([\s\S]*?)<\/array>/.exec(plist.text);
    if (!m) return { id: rule.id, result: 'pass', evidence: `No background modes in ${plist.path}` };
    const modes = [...(m[1] ?? '').matchAll(/<string>([^<]+)<\/string>/g)].map((x) => x[1]);
    return {
      id: rule.id,
      result: 'warning',
      evidence: `Background modes ${modes.join(', ')} in ${plist.path}`,
      fix: 'Keep only modes a feature needs and say in the review notes which feature uses each.',
    };
  },
  'sensitive-permissions': (appPath, rule) => {
    const t = read(join(appPath, ANDROID_MANIFEST));
    if (t === null) return null;
    const found = SENSITIVE.filter((p) => t.includes(`android.permission.${p}`));
    return found.length
      ? {
          id: rule.id,
          result: 'fail',
          evidence: `${found.join(', ')} in ${ANDROID_MANIFEST}`,
          fix: 'Remove these permissions, or fill the Permissions Declaration form in Play Console for a core use.',
        }
      : { id: rule.id, result: 'pass', evidence: `No restricted permissions in ${ANDROID_MANIFEST}` };
  },
  'photo-permissions': (appPath, rule) => {
    const t = read(join(appPath, ANDROID_MANIFEST));
    if (t === null) return null;
    const found = ['READ_MEDIA_IMAGES', 'READ_MEDIA_VIDEO'].filter((p) => t.includes(`android.permission.${p}`));
    return found.length
      ? {
          id: rule.id,
          result: 'warning',
          evidence: `${found.join(', ')} in ${ANDROID_MANIFEST}`,
          fix: 'Use the system photo picker and drop these permissions, unless broad photo access is the core of the app.',
        }
      : { id: rule.id, result: 'pass', evidence: `No photo or video permissions in ${ANDROID_MANIFEST}` };
  },
  'listing-limits': (appPath, rule) => {
    const l = listingOf(appPath);
    if (!l) return null;
    const over = LISTING_FIELDS.filter((f) => (l[f.platform]?.[f.key] ?? '').length > f.max).map(
      (f) => `${f.label} ${(l[f.platform]?.[f.key] ?? '').length}/${f.max}`,
    );
    return over.length
      ? {
          id: rule.id,
          result: 'fail',
          evidence: `Over the limit: ${over.join(', ')} · docs/10-marketing/store-listing.json`,
          fix: 'Shorten these fields in docs/10-marketing/store-listing.json.',
        }
      : {
          id: rule.id,
          result: 'pass',
          evidence: 'Every listing field fits its limit · docs/10-marketing/store-listing.json',
        };
  },
};

function readdirSafe(dir: string): string[] {
  try {
    return readdirSync(dir);
  } catch {
    return [];
  }
}

/** Runs every script rule for the app's platforms; rules with nothing to check yet are left out. */
export function runScriptChecks(appPath: string, cat: Catalogue, opts: StoreOpts = {}): CheckResult[] {
  const platforms = activePlatforms(appPath, opts).now;
  let files: string[] | null = null;
  const lazy = () => {
    files ??= sources(appPath);
    return files;
  };
  const out: CheckResult[] = [];
  for (const r of cat.rules) {
    if (r.check !== 'script' || !platforms.includes(r.platform) || !r.script) continue;
    const fn = SCRIPT_CHECKS[r.script];
    const res = fn?.(appPath, r, lazy);
    if (res) out.push({ ...res, route: res.result === 'pass' ? null : r.route });
  }
  return out;
}

/**
 * The P7 `store:scan` step: writes the rules that apply (docs/11-store/rules.json, the store agent's input) and
 * the script results (docs/11-store/script-checks.json). Returns a one-line summary.
 */
export function writeStoreScan(
  appPath: string,
  cat: Catalogue,
  opts: StoreOpts = {},
): { summary: string; results: CheckResult[]; log: string } {
  const { now: platforms, later } = activePlatforms(appPath, opts);
  const rules = cat.rules.filter((r) => platforms.includes(r.platform));
  const results = runScriptChecks(appPath, cat, opts);
  const dir = join(appPath, 'docs', '11-store');
  mkdirSync(dir, { recursive: true });
  writeFileSync(
    join(dir, 'rules.json'),
    `${JSON.stringify({ version: cat.version, synced: cat.synced, sources: cat.sources, sections: cat.sections.filter((s) => platforms.includes(s.platform)), rules }, null, 2)}\n`,
  );
  writeFileSync(
    join(dir, 'script-checks.json'),
    `${JSON.stringify({ version: cat.version, ranAt: new Date().toISOString(), checks: results }, null, 2)}\n`,
  );
  const n = (r: Result) => results.filter((x) => x.result === r).length;
  const summary = `${rules.length} rules for ${platforms.join(' and ')} · script checks: ${n('pass')} pass, ${n('fail')} fail, ${n('warning')} warning${later.length ? ' · App Store later (iOS not targeted yet)' : ''}`;
  // A log like any script step's, so "View log" works.
  const log = '.shipwright/logs/store_scan.log';
  mkdirSync(join(appPath, '.shipwright', 'logs'), { recursive: true });
  writeFileSync(
    join(appPath, log),
    `${summary}\n\n${results.map((r) => `${r.result.toUpperCase().padEnd(7)} ${r.id}  ${r.evidence}`).join('\n')}\n`,
  );
  return { summary, results, log };
}

// ---------- the merged pre-check ----------

export interface MergedCheck {
  id: string;
  platform: Platform;
  section: string;
  title: string;
  check: Rule['check'];
  result: Result | 'unchecked';
  evidence: string;
  fix: string | null;
  route: string | null;
  by: 'script' | 'agent' | 'you' | null;
  custom: boolean;
}

export interface Precheck {
  version: string;
  synced: string;
  /** Stores checked now (counted in the score). */
  platforms: Platform[];
  /** Stores left for later (iOS not targeted yet): their rules are listed in `laterChecks`, outside the score. */
  later: Platform[];
  laterChecks: { id: string; platform: Platform; section: string; title: string; note: string }[];
  ranAt: string | null;
  agentRanAt: string | null;
  checks: MergedCheck[];
  counts: Record<Result | 'unchecked', number>;
  total: number;
  ready: boolean;
  sections: { platform: Platform; id: string; title: string; rules: number }[];
  changes: (Catalogue['changes'][number] & { status: Result | 'unchecked' | 'n/a' })[];
  sources: Record<Platform, string>;
}

const RESULTS = new Set(['pass', 'fail', 'warning', 'manual']);

/** Catalogue + script checks + the agent's precheck.json + manual items you resolved in Needs you. */
export function precheckOf(
  appPath: string,
  cat: Catalogue,
  resolvedManual: Record<string, string> = {},
  opts: StoreOpts = {},
): Precheck {
  const { now: platforms, later } = activePlatforms(appPath, opts);
  const script = readJson<{ ranAt?: string; checks?: CheckResult[] }>(
    join(appPath, 'docs', '11-store', 'script-checks.json'),
  );
  const agentFile = join(appPath, 'docs', '11-store', 'precheck.json');
  const agent = readJson<{ ranAt?: string; checks?: Partial<CheckResult>[] }>(agentFile);
  const agentAt = agent ? (agent.ranAt ?? statSync(agentFile).mtime.toISOString()) : null;
  const byScript = new Map((script?.checks ?? []).map((c) => [c.id, c]));
  const byAgent = new Map(
    (agent?.checks ?? []).filter((c) => c && typeof c.id === 'string').map((c) => [c.id as string, c]),
  );
  const checks: MergedCheck[] = cat.rules
    .filter((r) => platforms.includes(r.platform))
    .map((r) => {
      const base = {
        id: r.id,
        platform: r.platform,
        section: r.section,
        title: r.title,
        check: r.check,
        custom: !!r.custom,
      };
      const done = resolvedManual[r.id];
      if (done)
        return { ...base, result: 'pass', evidence: `Done by you · ${done}`, fix: null, route: null, by: 'you' };
      const s = byScript.get(r.id);
      const a = byAgent.get(r.id);
      // Script results are facts about the code; the agent's word counts where no script ran.
      const pick =
        r.check === 'script' && s
          ? { ...s, by: 'script' as const }
          : a
            ? { ...a, by: 'agent' as const }
            : s
              ? { ...s, by: 'script' as const }
              : null;
      if (!pick || !RESULTS.has(String(pick.result)))
        return {
          ...base,
          result: r.check === 'manual' ? 'manual' : 'unchecked',
          evidence: r.check === 'manual' ? (r.hint ?? 'Only you can do this') : 'Not checked yet',
          fix: r.check === 'manual' ? (r.hint ?? null) : null,
          route: r.check === 'manual' ? 'you' : null,
          by: null,
        };
      const result = pick.result as Result;
      return {
        ...base,
        result,
        evidence: String(pick.evidence ?? ''),
        fix: pick.fix ? String(pick.fix) : null,
        route: result === 'pass' ? null : String(pick.route ?? r.route),
        by: pick.by,
      };
    });
  const counts = { pass: 0, fail: 0, warning: 0, manual: 0, unchecked: 0 } as Record<Result | 'unchecked', number>;
  for (const c of checks) counts[c.result]++;
  const sections = cat.sections
    .filter((s) => platforms.includes(s.platform))
    .map((s) => ({ ...s, rules: checks.filter((c) => c.platform === s.platform && c.section === s.id).length }));
  const changes = cat.changes
    .filter((c) => platforms.includes(c.platform))
    .map((c) => {
      const mine = checks.filter((x) => c.rules.includes(x.id));
      const status: Result | 'unchecked' | 'n/a' = !mine.length
        ? 'n/a'
        : mine.some((x) => x.result === 'fail')
          ? 'fail'
          : mine.some((x) => x.result === 'warning')
            ? 'warning'
            : mine.every((x) => x.result === 'pass')
              ? 'pass'
              : mine.some((x) => x.result === 'manual')
                ? 'manual'
                : 'unchecked';
      return { ...c, status };
    });
  return {
    version: cat.version,
    synced: cat.synced,
    platforms,
    later,
    laterChecks: cat.rules
      .filter((r) => later.includes(r.platform))
      .map((r) => ({ id: r.id, platform: r.platform, section: r.section, title: r.title, note: APPLE_LATER })),
    ranAt: script?.ranAt ?? null,
    agentRanAt: agentAt,
    checks,
    counts,
    total: checks.length,
    ready: checks.length > 0 && counts.pass === checks.length,
    sections,
    changes,
    sources: cat.sources,
  };
}

/** docs/11-store/report.md: the pre-check as a table, for sharing. */
export function writeReport(appPath: string, appName: string, p: Precheck): string {
  const rel = 'docs/11-store/report.md';
  const rows = p.checks.map(
    (c) =>
      `| ${c.platform === 'apple' ? 'App Store' : 'Google Play'} | ${c.id} | ${c.title} | ${c.result} | ${c.evidence.replace(/\|/g, '\\|')} | ${c.fix?.replace(/\|/g, '\\|') ?? ''} | ${c.route ?? ''} |`,
  );
  const text = `---\nstatus: draft\nowner: store\n---\n# ${appName}: store pre-check\n\nRules ${p.version} (synced ${p.synced}) · ${p.platforms.map((x) => (x === 'apple' ? 'App Store' : 'Google Play')).join(' and ')} · ${p.counts.pass}/${p.total} pass · ${p.ready ? 'ready to submit' : 'not ready to submit'}\n\n| Store | Rule | Title | Result | Evidence | Fix | Routed to |\n|---|---|---|---|---|---|---|\n${rows.join('\n')}\n\nAlways confirm with the official pages: ${p.sources.apple} and ${p.sources.google}.\n`;
  mkdirSync(join(appPath, 'docs', '11-store'), { recursive: true });
  writeFileSync(join(appPath, rel), text);
  return rel;
}

// ---------- Release (P6) ----------

export interface FirebaseState {
  /** The firebase CLI is installed. */
  cli: boolean;
  /** Firebase app id (1:123:android:abc) for App Distribution. */
  appId: string | null;
  groups: string[];
  /** FIREBASE_TOKEN is in the keychain (otherwise the CLI's own login is used). */
  token: boolean;
  connected: boolean;
}

export function firebaseState(
  setting: { appId?: string | null; groups?: string[] } | null,
  cli: boolean,
  token: boolean,
): FirebaseState {
  const appId = setting?.appId?.trim() || null;
  return { cli, appId, groups: setting?.groups ?? [], token, connected: cli && !!appId };
}

/** Where `flutter build` leaves the Android release artifacts. */
export const ARTIFACTS: { kind: 'apk' | 'aab' | 'ipa'; path: string }[] = [
  { kind: 'apk', path: 'build/app/outputs/flutter-apk/app-release.apk' },
  { kind: 'aab', path: 'build/app/outputs/bundle/release/app-release.aab' },
];

export function artifactsOf(appPath: string): { kind: string; path: string; bytes: number; at: string }[] {
  const out: { kind: string; path: string; bytes: number; at: string }[] = [];
  for (const a of ARTIFACTS) {
    const abs = join(appPath, a.path);
    try {
      const st = statSync(abs);
      if (st.isFile()) out.push({ kind: a.kind, path: a.path, bytes: st.size, at: st.mtime.toISOString() });
    } catch {
      /* not built */
    }
  }
  const ipaDir = join(appPath, 'build', 'ios', 'ipa');
  for (const f of readdirSafe(ipaDir).filter((x) => x.endsWith('.ipa'))) {
    const st = statSync(join(ipaDir, f));
    out.push({ kind: 'ipa', path: `build/ios/ipa/${f}`, bytes: st.size, at: st.mtime.toISOString() });
  }
  return out;
}

export interface ReleaseJson {
  version?: string;
  build?: number | string;
  previous?: string | null;
  summary?: string;
  groups?: { name?: string; testers?: number; note?: string }[];
  whatsNew?: string[];
  whatToTest?: string[];
}

export interface HistoryEntry {
  version: string;
  at: string;
  groups: string[];
}

export function releaseOf(appPath: string) {
  const dir = join(appPath, 'docs', '09-releases');
  const notesText = read(join(dir, 'notes.md'));
  const history = readJson<HistoryEntry[]>(join(dir, 'history.json')) ?? [];
  return {
    release: readJson<ReleaseJson>(join(dir, 'release.json')),
    notes: notesText === null ? null : { path: 'docs/09-releases/notes.md', ...frontMatterOf(notesText) },
    artifacts: artifactsOf(appPath),
    history: Array.isArray(history) ? history.slice(-10).reverse() : [],
  };
}

/** After a distribution passes: one line in docs/09-releases/history.json. */
export function recordRelease(appPath: string, groups: string[]): void {
  const dir = join(appPath, 'docs', '09-releases');
  const rel = readJson<ReleaseJson>(join(dir, 'release.json'));
  const prev = readJson<HistoryEntry[]>(join(dir, 'history.json'));
  const list = Array.isArray(prev) ? prev : [];
  list.push({ version: String(rel?.version ?? 'unversioned'), at: new Date().toISOString(), groups });
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'history.json'), `${JSON.stringify(list, null, 2)}\n`);
}

// ---------- Store connect ----------

export const CONNECT_NEEDS: Record<Platform, { name: string; what: string }[]> = {
  apple: [
    { name: 'ASC_ISSUER_ID', what: 'App Store Connect API issuer id' },
    { name: 'ASC_KEY_ID', what: 'API key id' },
    { name: 'ASC_PRIVATE_KEY', what: 'the .p8 private key (Users and Access > Integrations)' },
  ],
  google: [{ name: 'PLAY_SERVICE_ACCOUNT_JSON', what: 'Play Console service account JSON key (Setup > API access)' }],
};

// ---------- Marketing (docs/10-marketing) ----------

export const TRACK = ['P2', 'P3', 'P4', 'P5', 'P6', 'P7', 'After'] as const;
/** Known marketing files and the phase they belong to, when their front matter doesn't say. */
const PHASE_OF: Record<string, (typeof TRACK)[number]> = {
  'positioning.md': 'P2',
  'competitor-messaging.md': 'P2',
  'name-ideas.md': 'P3',
  'names.md': 'P3',
  'aso-keywords.md': 'P3',
  'aso-keywords.json': 'P7',
  'analytics-events.md': 'P3',
  'screenshot-captions.md': 'P4',
  'landing-page.md': 'P4',
  'waitlist.md': 'P5',
  'content-calendar.md': 'P5',
  'seo-articles': 'P5',
  'beta-recruit.md': 'P6',
  'release-post.md': 'P6',
  'store-listing.md': 'P7',
  'store-listing.json': 'P7',
  'launch-plan.md': 'P7',
  'launch-plan.json': 'P7',
  'weekly-report.md': 'After',
  'review-replies.md': 'After',
};

export interface MarketingFile {
  path: string;
  name: string;
  phase: (typeof TRACK)[number] | null;
  title: string;
  summary: string;
  status: string | null;
  owner: string | null;
  at: string;
}

const firstLine = (body: string) =>
  body
    .split('\n')
    .map((l) => l.trim())
    .find((l) => l && !l.startsWith('#') && !l.startsWith('|') && !l.startsWith('```')) ?? '';

export function marketingFiles(appPath: string): MarketingFile[] {
  const dir = join(appPath, 'docs', '10-marketing');
  const out: MarketingFile[] = [];
  for (const n of readdirSafe(dir)) {
    const abs = join(dir, n);
    let st: ReturnType<typeof statSync>;
    try {
      st = statSync(abs);
    } catch {
      continue;
    }
    if (st.isDirectory()) {
      const count = readdirSafe(abs).filter((x) => x.endsWith('.md')).length;
      out.push({
        path: `docs/10-marketing/${n}/`,
        name: `${n}/`,
        phase: PHASE_OF[n] ?? null,
        title: `${n}/`,
        summary: `${count} file${count === 1 ? '' : 's'}`,
        status: null,
        owner: null,
        at: st.mtime.toISOString(),
      });
      continue;
    }
    if (!/\.(md|json)$/.test(n) || n.toLowerCase() === 'readme.md' || n === 'ideas.json' || n === 'names-checks.json')
      continue;
    if (n.endsWith('.json') && existsSync(join(dir, n.replace(/\.json$/, '.md')))) continue; // the .md stands for both
    const text = read(abs) ?? '';
    const { props, body } = n.endsWith('.md') ? frontMatterOf(text) : { props: {} as Record<string, string>, body: '' };
    const phase = (TRACK as readonly string[]).includes(props.phase ?? '')
      ? (props.phase as MarketingFile['phase'])
      : (PHASE_OF[n] ?? null);
    out.push({
      path: `docs/10-marketing/${n}`,
      name: n,
      phase,
      title: /^#\s+(.+)$/m.exec(body)?.[1]?.trim() ?? basename(n),
      summary: props.summary ?? firstLine(body).slice(0, 140),
      status: props.status ?? null,
      owner: props.owner ?? null,
      at: st.mtime.toISOString(),
    });
  }
  return out.sort((a, b) => a.name.localeCompare(b.name));
}

export interface ListingJson {
  apple?: { name?: string; subtitle?: string; keywords?: string; promoText?: string; description?: string };
  google?: { title?: string; shortDescription?: string; fullDescription?: string };
}
type ListingField = { platform: 'apple' | 'google'; key: string; label: string; max: number };
export const LISTING_FIELDS: ListingField[] = [
  { platform: 'apple', key: 'name', label: 'App name · App Store', max: 30 },
  { platform: 'apple', key: 'subtitle', label: 'Subtitle · App Store', max: 30 },
  { platform: 'apple', key: 'keywords', label: 'Keywords · App Store', max: 100 },
  { platform: 'apple', key: 'promoText', label: 'Promotional text · App Store', max: 170 },
  { platform: 'google', key: 'title', label: 'Title · Google Play', max: 30 },
  { platform: 'google', key: 'shortDescription', label: 'Short description · Google Play', max: 80 },
  { platform: 'google', key: 'fullDescription', label: 'Full description · Google Play', max: 4000 },
];

export function listingOf(appPath: string): Record<'apple' | 'google', Record<string, string>> | null {
  const j = readJson<ListingJson>(join(appPath, 'docs', '10-marketing', 'store-listing.json'));
  if (!j) return null;
  const pick = (o: object | undefined) =>
    Object.fromEntries(Object.entries(o ?? {}).filter(([, v]) => typeof v === 'string')) as Record<string, string>;
  return { apple: pick(j.apple), google: pick(j.google) };
}

export function marketingOf(appPath: string) {
  const m = (f: string) => join(appPath, 'docs', '10-marketing', f);
  const articlesDir = m('seo-articles');
  const articles = readdirSafe(articlesDir)
    .filter((f) => f.endsWith('.md'))
    .map((f) => {
      const { props, body } = frontMatterOf(read(join(articlesDir, f)) ?? '');
      return {
        path: `docs/10-marketing/seo-articles/${f}`,
        title: props.title ?? /^#\s+(.+)$/m.exec(body)?.[1]?.trim() ?? f.replace(/\.md$/, ''),
        status: props.status ?? 'draft',
        searches: props.searches ?? null,
      };
    });
  return {
    files: marketingFiles(appPath),
    ideas: readJson<{ title?: string; tag?: string; impact?: string; effort?: string }[]>(m('ideas.json')) ?? [],
    keywords: readJson<{
      sources?: string[];
      keywords?: {
        keyword?: string;
        volume?: number | string;
        estimate?: boolean;
        difficulty?: number;
        rank?: number | null;
        placedIn?: string;
      }[];
    }>(m('aso-keywords.json')),
    listing: listingOf(appPath),
    seo: readJson<{
      url?: string;
      score?: number;
      checkedAt?: string;
      items?: { title?: string; result?: string; detail?: string }[];
    }>(m('seo-audit.json')),
    articles,
    launch: readJson<{
      budget?: string;
      steps?: { when?: string; title?: string; detail?: string; status?: string }[];
    }>(m('launch-plan.json')),
  };
}

// ---------- Bugs, Security, Assets ----------

export function bugsOf(appPath: string) {
  const dir = join(appPath, 'docs', '08-bugs');
  return readdirSafe(dir)
    .filter((f) => f.endsWith('.md') && f.toLowerCase() !== 'readme.md')
    .map((f) => {
      const { props, body } = frontMatterOf(read(join(dir, f)) ?? '');
      const status = (props.status ?? 'open').toLowerCase();
      return {
        path: `docs/08-bugs/${f}`,
        title: /^#\s+(.+)$/m.exec(body)?.[1]?.trim() ?? f.replace(/\.md$/, ''),
        status,
        open: !/^(fixed|closed|done|resolved|wontfix|won't fix)$/.test(status),
        module: props.module || null,
        severity: props.severity?.toLowerCase() || null,
        ac: props.ac || null,
        at: statSync(join(dir, f)).mtime.toISOString(),
      };
    })
    .sort((a, b) => Number(b.open) - Number(a.open) || b.at.localeCompare(a.at));
}

const IMAGE = /\.(png|jpe?g|webp|gif|svg|ico)$/i;
const MIME: Record<string, string> = {
  png: 'image/png',
  ico: 'image/x-icon',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  webp: 'image/webp',
  gif: 'image/gif',
  svg: 'image/svg+xml',
};

/** Images the app ships or was designed with: app icons, assets/, the design exports. Small ones inline. */
export function assetsOf(appPath: string, cap = 240) {
  const groups: { id: string; label: string; roots: string[] }[] = [
    // The approved logo and its kit (every store, phone and web size), made when you approve a logo in Design.
    { id: 'brand', label: 'Logo and brand kit', roots: ['docs/10-marketing/brand'] },
    // Drawn in Pencil by the design-system step: app icon, foreground, splash, illustrations.
    { id: 'design-assets', label: 'Design assets (Pencil)', roots: ['docs/06-design/assets'] },
    {
      id: 'icons',
      label: 'App icons',
      roots: ['android/app/src/main/res', 'ios/Runner/Assets.xcassets/AppIcon.appiconset'],
    },
    { id: 'assets', label: 'App assets', roots: ['assets', 'src/assets'] },
    { id: 'design', label: 'Design exports', roots: ['docs/06-design/screens'] },
    { id: 'store', label: 'Store graphics', roots: ['docs/10-marketing/screenshots', 'docs/11-store/graphics'] },
  ];
  const out: { group: string; label: string; path: string; bytes: number; data: string | null }[] = [];
  for (const g of groups)
    for (const root of g.roots) {
      const walk = (rel: string, depth: number) => {
        if (out.length >= cap || depth > 4) return;
        for (const n of readdirSafe(join(appPath, rel))) {
          const r = `${rel}/${n}`;
          let st: ReturnType<typeof statSync>;
          try {
            st = statSync(join(appPath, r));
          } catch {
            continue;
          }
          if (st.isDirectory()) walk(r, depth + 1);
          else if (IMAGE.test(n) && (g.id !== 'icons' || /launcher|icon|appicon/i.test(r))) {
            const ext = n.split('.').pop()?.toLowerCase() ?? 'png';
            const data =
              st.size <= 400_000
                ? `data:${MIME[ext] ?? 'image/png'};base64,${readFileSync(join(appPath, r)).toString('base64')}`
                : null;
            out.push({ group: g.id, label: g.label, path: r, bytes: st.size, data });
          }
          if (out.length >= cap) return;
        }
      };
      walk(root, 0);
    }
  return out;
}
