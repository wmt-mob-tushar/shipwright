// Copied from mobpilot @ 342bef1: packages/build-audit/src/audit.ts
// Do not edit here except imports; update by copying again from MobPilot.
import type {
  AuditComponent, AuditEndpoint, AuditFinding, AuditPermission, AuditSdk, AuditSecret, AuditSeverity, BuildAudit,
} from './types';
import { findAll, parseAxml, type XmlNode } from './axml';
import { readArscStrings } from './arsc';
import { NON_PROD, NOISE_HOSTS, SDKS, SECRET_RULES, permissionRule } from './catalog';
import { readDex } from './dex';
import { elfLoadAlignment } from './elf';
import { PLAY_TARGET_SDK, PLAY_VISIBILITY_SDK, POLICY, RULES_AS_OF } from './policies';
import { Zip } from './zip';

export type AuditResult = Omit<BuildAudit, 'id' | 'projectId' | 'createdAt' | 'source'>;

export interface AuditInput {
  /** Base APK first or in any order; splits (config.*.apk) are merged in. */
  apks: { name: string; data: Buffer }[];
  /** Runtime permission grants read from the device (`dumpsys package`). */
  granted?: Record<string, boolean>;
}

const ANDROID_NAME: Record<string, string> = { activity: 'activity', 'activity-alias': 'activity', service: 'service', receiver: 'receiver', provider: 'provider' };
const MAX_TEXT_SCAN = 40 * 1024 * 1024;
const SDK_HOSTS = ['googleapis.com', 'google.com', 'gstatic.com', 'android.com', 'googleusercontent.com', 'doubleclick.net', 'googlesyndication.com',
  'google-analytics.com', 'googletagmanager.com', 'youtube.com', 'gvt1.com', 'crashlytics.com', 'firebaseapp.com', 'app-measurement.com', 'facebook.net', 'fbcdn.net', 'instagram.com'];

const bool = (v: string | undefined): boolean | undefined => (v === 'true' ? true : v === 'false' ? false : undefined);
const int = (v: string | undefined): number | undefined => {
  if (v === undefined) return undefined;
  const n = Number(v);
  return Number.isFinite(n) ? n : undefined;
};
const mask = (s: string): string => (s.length <= 12 ? `${s.slice(0, 3)}…` : `${s.slice(0, 6)}…${s.slice(-4)}`);
const short = (name: string): string => name.replace(/^android\.permission\./, '');

interface TextSource { file: string; text: string }

export function auditApk(input: AuditInput): AuditResult {
  if (input.apks.length === 0) throw new Error('No APK to audit');
  const zips = input.apks.map((a) => ({ name: a.name, zip: new Zip(a.data), size: a.data.length }));

  // ─── Manifest (from the base APK: the one whose <manifest> has no split=) ──
  let manifest: XmlNode | undefined;
  let base = zips[0]!;
  for (const z of zips) {
    const raw = z.zip.read('AndroidManifest.xml');
    if (!raw) continue;
    const root = parseAxml(raw).children.find((c) => c.tag === 'manifest');
    if (root && !root.attrs.split) { manifest = root; base = z; break; }
  }
  if (!manifest) throw new Error('No AndroidManifest.xml found — is this an APK? (AAB bundles are not supported; use the installed app or a universal APK.)');
  const application = manifest.children.find((c) => c.tag === 'application') ?? { tag: 'application', attrs: {}, children: [] };
  const usesSdk = manifest.children.find((c) => c.tag === 'uses-sdk');
  const targetSdk = int(usesSdk?.attrs.targetSdkVersion);
  const minSdk = int(usesSdk?.attrs.minSdkVersion);

  // ─── Code: DEX types + strings, and text-like files ────────────────────
  const types: string[] = [];
  const dexStrings: string[] = [];
  const texts: TextSource[] = [];
  let scanned = 0;
  const addText = (file: string, text: string) => {
    if (scanned > MAX_TEXT_SCAN) return;
    scanned += text.length;
    texts.push({ file, text });
  };
  for (const z of zips) {
    for (const n of z.zip.names()) {
      if (/^classes\d*\.dex$/.test(n)) {
        const buf = z.zip.read(n);
        if (!buf) continue;
        try {
          const d = readDex(buf);
          types.push(...d.types);
          for (const s of d.strings) dexStrings.push(s);
        } catch { /* skip unreadable dex */ }
      } else if (n === 'resources.arsc') {
        const buf = z.zip.read(n);
        if (buf) addText('resources.arsc', readArscStrings(buf).join('\n'));
      } else if (/^(assets|res\/raw)\/.+\.(js|bundle|json|html?|properties|txt|xml|cfg|conf|env|plist|yaml|yml)$/i.test(n) || /^assets\/(index\.android\.bundle|.+\.jsbundle)$/.test(n)) {
        const e = z.zip.entries.get(n)!;
        if (e.size > 15 * 1024 * 1024) continue;
        const buf = z.zip.read(n);
        if (buf && buf.indexOf(0) === -1) addText(n, buf.toString('utf8'));
      } else if (/^lib\/[^/]+\/libapp\.so$/.test(n)) {
        // Flutter AOT snapshot: Dart string literals are embedded as plain bytes.
        const buf = z.zip.read(n);
        if (buf) addText(n, buf.toString('latin1'));
      }
    }
  }
  addText('classes.dex', dexStrings.join('\n'));
  const typesBlob = `\n${types.join('\n')}`;
  const manifestStrings: string[] = [];
  const walk = (n: XmlNode) => { for (const v of Object.values(n.attrs)) manifestStrings.push(v); n.children.forEach(walk); };
  walk(manifest);
  const stringBlob = `${dexStrings.join('\n')}\n${manifestStrings.join('\n')}`;
  const uses = (marker: string): boolean =>
    marker.startsWith('L') && marker.includes('/') ? typesBlob.includes(`\n${marker}`) : stringBlob.includes(marker);
  const usesAny = (markers: string[]) => markers.some(uses);
  const allNames = zips.flatMap((z) => z.zip.names());

  // ─── SDKs & framework ────────────────────────────────────────────────────
  const sdks: AuditSdk[] = SDKS.filter((r) => usesAny(r.match)).map((r) => ({ id: r.id, name: r.name, category: r.category, collects: r.collects, note: r.note }));
  const has = (id: string) => sdks.some((s) => s.id === id);
  const lib = (name: string) => allNames.some((n) => n.endsWith(`/${name}`));
  const framework = has('flutter') || lib('libflutter.so') ? 'Flutter'
    : has('react-native') || lib('libreactnativejni.so') || allNames.includes('assets/index.android.bundle') ? (has('expo') ? 'React Native (Expo)' : 'React Native')
    : has('unity') || lib('libunity.so') ? 'Unity'
    : has('xamarin') || lib('libmonodroid.so') ? 'Xamarin / .NET MAUI'
    : has('capacitor') ? 'Capacitor (web view)'
    : has('cordova') ? 'Cordova (web view)'
    : has('compose') ? 'Native (Kotlin, Jetpack Compose)' : 'Native (Kotlin/Java)';

  // ─── Native libraries: ABIs, 16 KB pages ────────────────────────────────
  const abis = new Set<string>();
  let nativeLibs = 0;
  const unaligned: string[] = [];
  let checked64 = 0;
  for (const z of zips) {
    for (const e of z.zip.entries.values()) {
      const m = /^lib\/([^/]+)\/[^/]+\.so$/.exec(e.name);
      if (!m) continue;
      abis.add(m[1]!);
      nativeLibs++;
      if (m[1] !== 'arm64-v8a' && m[1] !== 'x86_64') continue;
      checked64++;
      const head = z.zip.read(e.name);
      const align = head ? elfLoadAlignment(head) : null;
      const zipAligned = e.method !== 0 || e.dataOffset % 16384 === 0;
      if ((align !== null && align < 16384) || !zipAligned) unaligned.push(`${e.name}${!zipAligned ? ' (not 16 KB zip-aligned)' : ''}`);
    }
  }

  // ─── Signing ─────────────────────────────────────────────────────────────
  const bz = base.zip;
  const v1Files = bz.names().filter((n) => /^META-INF\/[^/]+\.(RSA|DSA|EC)$/i.test(n));
  const cd = bz.centralDirOffset;
  const v2plus = cd >= 24 && bz.buf.toString('latin1', cd - 16, cd) === 'APK Sig Block 42';
  let debugCert = v1Files.some((n) => (bz.read(n)?.indexOf('Android Debug') ?? -1) >= 0);
  if (!debugCert && v2plus) {
    const blockSize = Number(bz.buf.readBigUInt64LE(cd - 24));
    const start = Math.max(0, cd - blockSize - 8);
    debugCert = bz.buf.subarray(start, cd).indexOf('Android Debug') >= 0;
  }

  // ─── Network security config ─────────────────────────────────────────────
  const nsc = { present: false, cleartextDomains: [] as string[], userCerts: false, pinning: false, baseCleartext: null as boolean | null };
  for (const n of bz.names()) {
    if (!/^res\/(xml[^/]*\/[^/]+|[^/]+)\.xml$/.test(n)) continue;
    const buf = bz.read(n);
    if (!buf || buf.length > 64 * 1024) continue;
    let root: XmlNode | undefined;
    try { root = parseAxml(buf).children[0]; } catch { continue; }
    if (root?.tag !== 'network-security-config') continue;
    nsc.present = true;
    const baseCfg = root.children.find((c) => c.tag === 'base-config');
    nsc.baseCleartext = bool(baseCfg?.attrs.cleartextTrafficPermitted) ?? null;
    for (const dc of findAll(root, 'domain-config')) {
      if (bool(dc.attrs.cleartextTrafficPermitted)) nsc.cleartextDomains.push(...dc.children.filter((c) => c.tag === 'domain').map((c) => (c.text ?? '').trim()).filter(Boolean));
    }
    const nonDebug = root.children.filter((c) => c.tag !== 'debug-overrides');
    nsc.userCerts = nonDebug.some((c) => findAll(c, 'certificates').some((x) => x.attrs.src === 'user'));
    nsc.pinning = findAll(root, 'pin-set').length > 0;
    break;
  }

  // ─── Components ──────────────────────────────────────────────────────────
  const exported: AuditComponent[] = [];
  const services: XmlNode[] = [];
  for (const c of application.children) {
    const type = ANDROID_NAME[c.tag] as AuditComponent['type'] | undefined;
    if (!type) continue;
    if (type === 'service') services.push(c);
    const filters = c.children.filter((f) => f.tag === 'intent-filter');
    const isExported = bool(c.attrs.exported) ?? (filters.length > 0 && (targetSdk ?? 0) < 31);
    if (!isExported) continue;
    const launcher = filters.some((f) => f.children.some((x) => x.tag === 'action' && x.attrs.name === 'android.intent.action.MAIN')
      && f.children.some((x) => x.tag === 'category' && /LAUNCHER|LEANBACK_LAUNCHER/.test(x.attrs.name ?? '')));
    exported.push({ type, name: c.attrs.name ?? '?', permission: c.attrs.permission, launcher });
  }
  const missingExported = application.children.filter((c) => ANDROID_NAME[c.tag] && c.children.some((f) => f.tag === 'intent-filter') && c.attrs.exported === undefined);

  // ─── Permissions ─────────────────────────────────────────────────────────
  const declared = new Map<string, number | undefined>();
  for (const p of manifest.children.filter((c) => c.tag === 'uses-permission' || c.tag === 'uses-permission-sdk-23')) {
    if (p.attrs.name) declared.set(p.attrs.name, int(p.attrs.maxSdkVersion));
  }
  const permissions: AuditPermission[] = [...declared].map(([name, maxSdk]) => {
    const rule = permissionRule(name);
    const granted = input.granted?.[name];
    if (!rule) {
      const own = name.startsWith(`${manifest!.attrs.package ?? '-'}.`);
      return { name, label: short(name), protection: 'unknown', purpose: own ? 'Defined by the app itself.' : 'Defined by a library or another app.', status: 'ok', maxSdk, granted };
    }
    const policy = rule.restricted ? POLICY[rule.restricted] : undefined;
    let status: AuditPermission['status'] = rule.protection === 'dangerous' || rule.protection === 'special' ? 'review' : 'ok';
    let note = rule.note;
    if (rule.ignoredFrom && (targetSdk ?? 0) >= rule.ignoredFrom && !(maxSdk && maxSdk < rule.ignoredFrom)) {
      status = 'deprecated';
      note = `Has no effect on Android ${apiName(rule.ignoredFrom)}+ for this targetSdk — add android:maxSdkVersion="${rule.ignoredFrom - 1}" or remove it.${note ? ` ${note}` : ''}`;
    } else if (rule.uses && !usesAny(rule.uses)) {
      status = 'unnecessary';
      note = `No code that uses it was found in the build — it may come from a library's manifest.${note ? ` ${note}` : ''}`;
    } else if (rule.restricted && rule.restricted !== 'adId') {
      status = 'restricted';
    }
    if (rule.protection === 'system') { status = 'unnecessary'; note = 'Only system/pre-installed apps can hold it — it is never granted to a Play app.'; }
    return { name, label: rule.label, protection: rule.protection, purpose: rule.purpose, status, note, maxSdk, granted, policy };
  });
  const perm = (name: string) => declared.has(name);

  // ─── Endpoints, API routes, secrets ──────────────────────────────────────
  const pkg = manifest.attrs.package ?? '';
  const pkgTokens = pkg.split('.').filter((t) => t.length >= 4 && !['android', 'mobile', 'apps', 'application', 'debug', 'release', 'prod'].includes(t));
  const sdkHostOwner = (host: string): string | undefined => {
    for (const r of SDKS) if (r.hosts?.some((h) => host === h || host.endsWith(`.${h}`))) return r.name;
    if (SDK_HOSTS.some((h) => host === h || host.endsWith(`.${h}`))) return host.includes('facebook') || host.includes('fbcdn') || host.includes('instagram') ? 'Meta' : 'Google';
    return undefined;
  };
  const hostMap = new Map<string, AuditEndpoint>();
  const urlRe = /\b(https?|wss?):\/\/([a-zA-Z0-9][a-zA-Z0-9.-]*[a-zA-Z0-9])(:\d{2,5})?(\/[^\s"'<>\\^`|\x00-\x1f\x7f-\xff]*)?/g;
  const secrets: AuditSecret[] = [];
  const seenSecrets = new Set<string>();
  for (const src of texts) {
    for (const m of src.text.matchAll(urlRe)) {
      const host = m[2]!.toLowerCase();
      if (!host.includes('.') && host !== 'localhost') continue;
      if (/\.(png|jpe?g|gif|svg|webp|xml|html?|js|css|json|txt|java|kt|dart|so)$/.test(host)) continue;
      if (NOISE_HOSTS.some((h) => host === h || host.endsWith(`.${h}`) || `${host}${m[4] ?? ''}`.startsWith(h))) continue;
      const url = `${m[1]}://${host}${m[3] ?? ''}${(m[4] ?? '').slice(0, 160)}`;
      let ep = hostMap.get(host);
      if (!ep) {
        const owner = sdkHostOwner(host);
        const labels = host.split('.');
        const kind: AuditEndpoint['kind'] = NON_PROD.test(host) || labels.some((l) => NON_PROD.test(l)) ? 'non-production'
          : owner ? 'sdk' : pkgTokens.some((t) => host.includes(t)) ? 'first-party' : 'third-party';
        ep = { host, schemes: [], kind, owner, urls: [] };
        hostMap.set(host, ep);
      }
      if (!ep.schemes.includes(m[1]!)) ep.schemes.push(m[1]!);
      if (ep.urls.length < 12 && !ep.urls.includes(url)) ep.urls.push(url);
    }
    for (const rule of SECRET_RULES) {
      for (const m of src.text.matchAll(rule.re)) {
        const value = m[0];
        const key = `${rule.kind}:${value}`;
        if (seenSecrets.has(key) || secrets.length >= 60) continue;
        seenSecrets.add(key);
        secrets.push({ kind: rule.kind, value: mask(value), file: src.file, severity: rule.severity, note: rule.note });
      }
    }
  }
  const kindOrder = { 'first-party': 0, 'non-production': 1, 'third-party': 2, sdk: 3 };
  const endpoints = [...hostMap.values()].sort((a, b) => kindOrder[a.kind] - kindOrder[b.kind] || a.host.localeCompare(b.host)).slice(0, 250);
  const apiPaths = [...new Set(dexStrings.filter((s) => s.length < 120 && /^\/?(?:api|v[1-9]|rest|graphql|auth|oauth2?|users?|accounts?)(?:\/[\w{}.:-]+)+\/?$/i.test(s)))]
    .sort().slice(0, 200);

  // ─── Findings ────────────────────────────────────────────────────────────
  const findings: AuditFinding[] = [];
  const add = (f: AuditFinding) => findings.push(f);
  const sdkOf = (...cats: AuditSdk['category'][]) => sdks.filter((s) => cats.includes(s.category));

  if (bool(application.attrs.debuggable)) add({ id: 'sec.debuggable', area: 'google-play', severity: 'blocker', title: 'Build is debuggable', detail: 'android:debuggable="true" — anyone can attach a debugger, read app memory and run code as the app. Google Play does not accept debuggable builds.', recommendation: 'Test the release build (debuggable=false). If this is a debug build on purpose, test results are fine but this build cannot be published.', policy: [POLICY.debuggable, POLICY.preparing], clarify: 'Is this a debug/internal build, or the build you plan to publish?' });
  if (bool(application.attrs.testOnly)) add({ id: 'play.test-only', area: 'google-play', severity: 'blocker', title: 'Build is marked testOnly', detail: 'android:testOnly="true" builds (Android Studio "Run") are rejected by Google Play.', recommendation: 'Build with ./gradlew assembleRelease / bundleRelease.', policy: [POLICY.preparing] });
  if (debugCert) add({ id: 'play.debug-cert', area: 'google-play', severity: 'blocker', title: 'Signed with the Android debug certificate', detail: 'Google Play rejects uploads signed with the debug key, and every developer machine has a copy of it.', recommendation: 'Sign with your release/upload key (Play App Signing).', policy: [POLICY.preparing] });
  if (!v1Files.length && !v2plus) add({ id: 'play.unsigned', area: 'google-play', severity: 'blocker', title: 'APK is not signed', detail: 'No v1 or v2+ signature found.', recommendation: 'Sign the release build.', policy: [POLICY.preparing] });

  if (targetSdk === undefined) {
    add({ id: 'play.target-sdk', area: 'google-play', severity: 'blocker', title: 'targetSdkVersion not declared', detail: 'Without a targetSdk the app targets API 1 and runs in compatibility mode.', recommendation: `Set targetSdk = ${PLAY_TARGET_SDK}.`, policy: [POLICY.targetApi] });
  } else if (targetSdk < PLAY_TARGET_SDK) {
    add({ id: 'play.target-sdk', area: 'google-play', severity: 'blocker', title: `targetSdk ${targetSdk} is below Google Play's requirement (${PLAY_TARGET_SDK})`, affects: [`targetSdkVersion=${targetSdk}`],
      detail: `Since 31 Aug 2026, new apps and app updates must target API ${PLAY_TARGET_SDK} (Android 16); an extension can be requested until 1 Nov 2026.${targetSdk < PLAY_VISIBILITY_SDK ? ` Below API ${PLAY_VISIBILITY_SDK}, the existing app is also hidden from new users on newer Android versions.` : ''}`,
      recommendation: `Raise targetSdk to ${PLAY_TARGET_SDK}, then re-test behaviour changes (edge-to-edge, predictive back, foreground services, exact alarms).`, policy: [POLICY.targetApi] });
  }

  const has32Only = [...abis].some((a) => a === 'armeabi-v7a' || a === 'armeabi' || a === 'x86') && !abis.has('arm64-v8a') && !abis.has('x86_64');
  if (has32Only) add({ id: 'play.64bit', area: 'google-play', severity: zips.length > 1 ? 'medium' : 'blocker', title: 'Native code without 64-bit libraries', affects: [...abis], detail: `Native libraries exist only for ${[...abis].join(', ')}. Google Play requires 64-bit (arm64-v8a) versions.${zips.length > 1 ? ' (Only the ABI split installed on this device was checked.)' : ''}`, recommendation: 'Add arm64-v8a to abiFilters / ndk.abiFilters and rebuild native dependencies.', policy: [POLICY.bit64] });
  if (unaligned.length) add({ id: 'play.16k', area: 'google-play', severity: (targetSdk ?? 0) >= 35 ? 'high' : 'medium', title: `${unaligned.length} native ${unaligned.length === 1 ? 'library is' : 'libraries are'} not 16 KB page-size compatible`, affects: unaligned.slice(0, 25),
    detail: 'Apps targeting Android 15+ must support 16 KB memory pages on 64-bit devices; from 1 Feb 2027 Google Play blocks updates that do not. These libraries crash or fail to load on 16 KB devices.',
    recommendation: 'Update the SDKs that ship these .so files (or rebuild with NDK r28+ / -Wl,-z,max-page-size=16384) and build with AGP 8.5.1+ for 16 KB zip alignment.', policy: [POLICY.pageSize16k] });

  for (const c of missingExported) {
    if ((targetSdk ?? 0) >= 31) add({ id: `sec.exported-missing.${c.attrs.name}`, area: 'quality', severity: 'blocker', title: `${c.tag} has an intent filter but no android:exported`, affects: [c.attrs.name ?? '?'], detail: 'Apps targeting Android 12+ fail to install when a component with an intent filter does not declare android:exported.', recommendation: 'Set android:exported explicitly.', policy: [POLICY.preparing] });
  }

  // Restricted permissions
  for (const p of permissions) {
    const rule = permissionRule(p.name);
    if (!rule?.restricted || !p.policy) continue;
    if (rule.restricted === 'adId') continue;
    const sev: AuditSeverity = rule.restricted === 'foregroundService' || p.name.endsWith('SCHEDULE_EXACT_ALARM') ? 'medium' : 'high';
    add({ id: `perm.restricted.${p.name}`, area: 'google-play', severity: sev, title: `${p.label} (${short(p.name)}) needs a Play declaration`, affects: [p.name],
      detail: `${p.purpose} Google Play only allows this permission when it is needed for the app's core functionality, and you must justify it in Play Console (Permissions declaration${rule.restricted === 'foregroundService' ? ' / Foreground service types' : ''}).${p.status === 'unnecessary' ? ' No code that uses it was found — it may come from a library.' : ''}${rule.note ? ` ${rule.note}` : ''}`,
      recommendation: p.status === 'unnecessary' ? `Remove it (tools:node="remove" if a library adds it).` : 'Keep only if it is a core feature; prepare the declaration and an in-app prominent disclosure, otherwise use the less-privileged alternative.',
      policy: [p.policy, ...(rule.restricted === 'photoVideo' ? [POLICY.photoPicker] : []), ...(rule.restricted === 'smsCallLog' ? [POLICY.smsRetriever] : []), ...(rule.restricted === 'queryAllPackages' ? [POLICY.packageVisibility] : []), ...(rule.restricted === 'foregroundService' ? [POLICY.fgsTypes] : [])],
      clarify: `Which feature needs ${p.label.toLowerCase()} (${short(p.name)}), and is it core to the app?` });
  }
  const unnecessary = permissions.filter((p) => p.status === 'unnecessary' && !permissionRule(p.name)?.restricted);
  if (unnecessary.length) add({ id: 'perm.unnecessary', area: 'permissions', severity: unnecessary.some((p) => p.protection === 'dangerous' || p.protection === 'system') ? 'medium' : 'low',
    title: `${unnecessary.length} permission${unnecessary.length === 1 ? ' looks' : 's look'} unnecessary`, affects: unnecessary.map((p) => p.name),
    detail: 'No code that uses these was found in the build. Unused permissions widen what the app can access, show up on the Play listing and in the Data safety review, and make users distrust the app. They often come from a library\'s merged manifest.',
    recommendation: 'Remove them, or add <uses-permission tools:node="remove"> for ones merged in by libraries. If a feature does use one, tell MobPilot so it is tested.', policy: [POLICY.permissions],
    clarify: `Do any features use ${unnecessary.map((p) => p.label).join(', ')}? If not, they should be removed.` });
  const deprecated = permissions.filter((p) => p.status === 'deprecated');
  if (deprecated.length) add({ id: 'perm.deprecated', area: 'permissions', severity: 'low', title: `${deprecated.length} legacy permission${deprecated.length === 1 ? '' : 's'} with no effect`, affects: deprecated.map((p) => p.name), detail: 'These are ignored on the Android versions this app targets.', recommendation: 'Limit with android:maxSdkVersion or remove; use scoped storage / Photo Picker.', policy: [POLICY.photoPicker] });

  if (perm('android.permission.FOREGROUND_SERVICE') && (targetSdk ?? 0) >= 34) {
    const untyped = services.filter((s) => !s.attrs.foregroundServiceType && /Foreground|Player|Location|Download|Upload|Sync|Tracking|Call|Media/i.test(s.attrs.name ?? ''));
    if (untyped.length) add({ id: 'quality.fgs-type', area: 'quality', severity: 'medium', title: 'Services that look like foreground services have no foregroundServiceType', affects: untyped.map((s) => s.attrs.name ?? '?'), detail: 'On Android 14+, starting a foreground service without a declared type throws MissingForegroundServiceTypeException (crash).', recommendation: 'Declare android:foregroundServiceType and the matching FOREGROUND_SERVICE_* permission; verify each one during testing.', policy: [POLICY.fgsTypes, POLICY.foregroundService] });
  }
  const pushSdk = sdks.find((s) => s.category === 'push');
  if (pushSdk && (targetSdk ?? 0) >= 33 && !perm('android.permission.POST_NOTIFICATIONS')) add({ id: 'quality.post-notifications', area: 'quality', severity: 'low', title: 'Push SDK without POST_NOTIFICATIONS', affects: [pushSdk.name], detail: 'On Android 13+, notifications are hidden unless the app requests POST_NOTIFICATIONS at runtime.', recommendation: 'Declare and request POST_NOTIFICATIONS at a meaningful moment.' });

  // Bound services with special-access APIs
  for (const s of services) {
    const p = s.attrs.permission;
    if (p === 'android.permission.BIND_ACCESSIBILITY_SERVICE') add({ id: `play.accessibility.${s.attrs.name}`, area: 'google-play', severity: 'high', title: 'Uses the AccessibilityService API', affects: [s.attrs.name ?? '?'], detail: 'Google Play restricts AccessibilityService to disability-support tools, or other uses with prominent disclosure, consent and a declaration.', recommendation: 'Prepare the declaration and disclosure, or remove the service.', policy: [POLICY.accessibility], clarify: 'Why does the app need an accessibility service — is it a disability-support tool?' });
    if (p === 'android.permission.BIND_VPN_SERVICE') add({ id: `play.vpn.${s.attrs.name}`, area: 'google-play', severity: 'high', title: 'Uses VpnService', affects: [s.attrs.name ?? '?'], detail: 'Only apps whose core function is a VPN (or a listed exception) may use VpnService; declaration required.', recommendation: 'Prepare the VpnService declaration.', policy: [POLICY.vpn], clarify: 'Is VPN functionality the core of this app?' });
    if (p === 'android.permission.BIND_NOTIFICATION_LISTENER_SERVICE') add({ id: `privacy.notification-listener.${s.attrs.name}`, area: 'privacy', severity: 'medium', title: 'Reads all notifications (NotificationListenerService)', affects: [s.attrs.name ?? '?'], detail: 'The app can read every notification, including OTPs and messages from other apps — needs prominent disclosure and must be in the Data safety form.', recommendation: 'Disclose prominently; keep only if core.', policy: [POLICY.prominentDisclosure, POLICY.userData] });
  }

  // Ads / attribution / advertising ID
  const tracking = sdkOf('ads', 'attribution');
  if (perm('com.google.android.gms.permission.AD_ID') || tracking.length) {
    add({ id: 'play.ad-id', area: 'google-play', severity: 'info', title: 'Advertising ID is used — complete the Ad ID declaration', affects: [...(perm('com.google.android.gms.permission.AD_ID') ? ['AD_ID permission'] : []), ...tracking.map((s) => s.name)], detail: 'Play Console → App content → Advertising ID must say whether and why the app uses it; it also has to appear in Data safety.', recommendation: 'Fill the declaration; if ads/attribution are not used, remove AD_ID with tools:node="remove".', policy: [POLICY.adId, POLICY.dataSafety] });
    if (!perm('com.google.android.gms.permission.AD_ID') && tracking.length && (targetSdk ?? 0) >= 33) add({ id: 'quality.ad-id-missing', area: 'quality', severity: 'low', title: 'Ad/attribution SDK without the AD_ID permission', affects: tracking.map((s) => s.name), detail: 'Targeting Android 13+, the advertising ID reads as zeros without AD_ID, so ads targeting and attribution break.', recommendation: 'Declare com.google.android.gms.permission.AD_ID if those SDKs need it.', policy: [POLICY.adId] });
  }

  // Data safety summary
  const collecting = sdks.filter((s) => s.collects);
  const dangerous = permissions.filter((p) => p.protection === 'dangerous' && p.status !== 'unnecessary' && p.status !== 'deprecated');
  if (collecting.length || dangerous.length) add({ id: 'privacy.data-safety', area: 'privacy', severity: 'info', title: 'What to declare in Play Data safety (and Apple App Privacy)', affects: [...collecting.map((s) => `${s.name}: ${s.collects}`), ...dangerous.map((p) => `Permission: ${p.label}`)], detail: 'Detected SDKs and permissions imply the data types below. Every one that leaves the device must be declared, including data collected by SDKs.', recommendation: 'Check the Data safety form and privacy policy cover each item.', policy: [POLICY.dataSafety, POLICY.userData, POLICY.appleDataCollection] });

  // Session replay
  const replay = sdkOf('session-replay');
  if (replay.length) add({ id: 'privacy.session-replay', area: 'privacy', severity: 'medium', title: 'Session-replay SDK records user screens', affects: replay.map((s) => s.name), detail: 'Screen recordings can capture passwords, card numbers and personal data. Both stores require disclosure; Apple 5.1.2 and Play User Data policy apply.', recommendation: 'Mask sensitive views; disclose in privacy policy, Data safety and App Privacy.', policy: [POLICY.userData, POLICY.appleDataUse], clarify: 'Are sensitive screens (login, payment, profile) masked in session recordings?' });

  // Payments
  const thirdPartyPay = sdks.filter((s) => s.category === 'payments' && !['play-billing', 'revenuecat'].includes(s.id));
  if (thirdPartyPay.length) add({ id: 'play.payments', area: 'google-play', severity: 'medium', title: 'Third-party payment SDK — check what is sold', affects: thirdPartyPay.map((s) => s.name), detail: 'Physical goods and real-world services may use any payment provider. Digital goods, subscriptions and in-app features must use Google Play Billing (and Apple In-App Purchase on iOS), apart from regional programmes.', recommendation: 'Confirm what the payment flow sells; test the payment flow with sandbox/test credentials only.', policy: [POLICY.payments, POLICY.appleIap, POLICY.appleOtherPurchase], clarify: `What does the app sell through ${thirdPartyPay.map((s) => s.name).join(' / ')} — physical goods/services, or digital content/subscriptions?` });
  if (has('play-billing')) add({ id: 'apple.iap', area: 'apple', severity: 'info', title: 'In-app purchases need StoreKit on iOS', affects: ['Google Play Billing'], detail: 'The iOS version must sell the same digital items through Apple In-App Purchase.', recommendation: 'Plan StoreKit products to mirror the Play catalogue.', policy: [POLICY.appleIap] });

  // Accounts / login
  const login = sdks.filter((s) => ['google-signin', 'facebook-login', 'auth0', 'msal', 'truecaller'].includes(s.id) || (s.id === 'credential-manager' && uses('Lcom/google/android/libraries/identity/googleid/')));
  if (login.length) add({ id: 'apple.login', area: 'apple', severity: 'medium', title: 'Third-party login — iOS needs an equivalent privacy-friendly option', affects: login.map((s) => s.name), detail: 'Apple 4.8: apps that use a third-party or social login must also offer a login option that limits data to name and email, allows hiding the email and does not track (e.g. Sign in with Apple).', recommendation: 'Plan Sign in with Apple (or equivalent) for the iOS build.', policy: [POLICY.appleLogin], clarify: 'Will this app ship on iOS too? If so, is Sign in with Apple planned?' });
  if (has('google-signin')) add({ id: 'quality.legacy-signin', area: 'quality', severity: 'low', title: 'Legacy Google Sign-In SDK', affects: ['com.google.android.gms.auth.api.signin'], detail: 'Google deprecated the legacy Sign-In API in favour of Credential Manager.', recommendation: 'Migrate to Credential Manager + Sign in with Google.' });
  // UI copy (resources, Dart/JS literals) or API routes — not code identifiers like registerReceiver().
  const uiText = texts.filter((t) => t.file !== 'classes.dex');
  const accounts = login.length > 0 || has('firebase-auth')
    || apiPaths.some((p) => /sign[-_]?up|register|create[-_]?account/i.test(p))
    || uiText.some((t) => /\b(Sign up|Sign Up|SIGN UP|Create (an |your )?account|Create Account|Register now|Registration)\b/.test(t.text));
  if (accounts) {
    const deletion = /delete[-_ ]?(my[-_ ]?|your[-_ ]?)?account|deactivate[-_ ]?account|account[-_/]?delet/i.test(`${stringBlob}\n${uiText.map((t) => t.text).join('\n')}`);
    add({ id: 'play.account-deletion', area: 'google-play', severity: deletion ? 'info' : 'high', title: deletion ? 'Account deletion flow found — verify it works' : 'Account creation without an obvious account-deletion flow', detail: `Google Play requires apps that let users create accounts to offer deletion both inside the app and through a web link; Apple 5.1.1(v) requires in-app deletion.${deletion ? ' A delete-account string/endpoint exists in the build.' : ' No delete-account strings or endpoints were found.'}`, recommendation: 'Test the delete-account flow end to end and add the web deletion URL in Play Console → Data safety.', policy: [POLICY.accountDeletion, POLICY.appleAccountDeletion], clarify: 'Can users create an account in the app? Where is the "Delete account" option?' });
  }
  if (tracking.length || perm('com.google.android.gms.permission.AD_ID')) add({ id: 'apple.att', area: 'apple', severity: 'medium', title: 'Tracking SDKs — iOS needs App Tracking Transparency and privacy manifests', affects: tracking.map((s) => s.name), detail: 'On iOS, tracking across apps requires the ATT prompt; Apple also requires privacy manifests (and signatures) for commonly used SDKs, and declared reasons for required-reason APIs.', recommendation: 'Use SDK versions that ship privacy manifests; add NSUserTrackingUsageDescription and request ATT before tracking.', policy: [POLICY.appleAtt, POLICY.applePrivacyManifest, POLICY.appleSdkList, POLICY.appleDataUse] });

  // Code loading
  const ota = sdkOf('ota-updates');
  if (ota.length) add({ id: 'store.ota', area: 'apple', severity: 'medium', title: 'Over-the-air code updates', affects: ota.map((s) => s.name), detail: 'Updating interpreted code (JavaScript/Dart patches) is tolerated when it does not change the app\'s primary purpose or bypass review (Apple 2.5.2 / 3.3.2); Google Play forbids downloading executable dex/native code outside Play.', recommendation: 'Use OTA only for bug fixes; never ship new features or payment flows via OTA.', policy: [POLICY.appleExecCode, POLICY.deviceAbuse], clarify: 'What do you push through OTA updates — bug fixes only, or new features?' });
  if (uses('Ldalvik/system/DexClassLoader') || uses('Ldalvik/system/InMemoryDexClassLoader')) add({ id: 'play.dynamic-code', area: 'google-play', severity: 'low', title: 'Loads code dynamically (DexClassLoader)', affects: ['dalvik.system.DexClassLoader'], detail: 'Fine for code bundled in the APK; downloading dex/jar/.so from your own servers violates Play\'s Device and Network Abuse policy.', recommendation: 'Confirm nothing executable is downloaded at runtime.', policy: [POLICY.deviceAbuse] });

  // Web-view wrapper
  if (has('cordova') || has('capacitor')) add({ id: 'apple.min-functionality', area: 'apple', severity: 'medium', title: 'Web-view based app', affects: [framework], detail: 'Apple 4.2 rejects apps that are mostly a repackaged website; the app must offer native, app-like value.', recommendation: 'Make sure core flows work offline-tolerant and use native features (push, camera, etc.).', policy: [POLICY.appleMinFunctionality] });

  // iOS-impossible features
  const noIos = permissions.filter((p) => /READ_SMS|RECEIVE_SMS|SEND_SMS|CALL_LOG|QUERY_ALL_PACKAGES|REQUEST_INSTALL_PACKAGES|SYSTEM_ALERT_WINDOW|MANAGE_EXTERNAL_STORAGE|PACKAGE_USAGE_STATS|WRITE_SETTINGS/.test(p.name) && p.status !== 'unnecessary');
  if (noIos.length) add({ id: 'apple.no-equivalent', area: 'apple', severity: 'info', title: 'Features iOS does not allow at all', affects: noIos.map((p) => p.label), detail: 'iOS has no public API for these; using private APIs is rejected (Apple 2.5.1). The iOS version needs a different design.', recommendation: 'Plan an alternative flow for iOS.', policy: [POLICY.applePublicApis] });
  const purpose = [...new Set(permissions.filter((p) => p.status !== 'unnecessary' && p.status !== 'deprecated').map((p) => permissionRule(p.name)?.ios).filter((s): s is string => !!s))];
  if (purpose.length) add({ id: 'apple.purpose-strings', area: 'apple', severity: 'info', title: 'iOS purpose strings needed for the same features', affects: purpose, detail: 'Each protected resource needs a clear Info.plist usage description on iOS, or the app crashes / is rejected (Apple 5.1.1).', recommendation: 'Write specific, user-facing reasons (not "needed for the app").', policy: [POLICY.appleDataCollection] });
  add({ id: 'apple.sdk-minimum', area: 'apple', severity: 'info', title: 'If you also ship on iOS: build requirements', detail: 'Since 28 Apr 2026, App Store uploads must be built with Xcode 26 and the iOS 26 SDK.', recommendation: 'Check the iOS pipeline uses Xcode 26+.', policy: [POLICY.appleRequirements] });

  // Security & network
  const cleartextHosts = endpoints.filter((e) => e.schemes.includes('http') && e.kind !== 'sdk').map((e) => e.host);
  const cleartextAllowed = bool(application.attrs.usesCleartextTraffic) === true || nsc.baseCleartext === true || (targetSdk !== undefined && targetSdk < 28 && bool(application.attrs.usesCleartextTraffic) !== false && nsc.baseCleartext !== false);
  if (cleartextAllowed) add({ id: 'sec.cleartext', area: 'security', severity: 'medium', title: 'Cleartext (HTTP) traffic is allowed app-wide', affects: cleartextHosts.slice(0, 15), detail: 'Unencrypted requests can be read or modified on public Wi-Fi.', recommendation: 'Disable cleartext; allow it only for specific domains in network_security_config if unavoidable.', policy: [POLICY.cleartext, POLICY.networkConfig] });
  else if (cleartextHosts.length) add({ id: 'sec.http-urls', area: 'security', severity: 'low', title: `${cleartextHosts.length} http:// endpoint${cleartextHosts.length === 1 ? '' : 's'} in the build`, affects: cleartextHosts.slice(0, 15), detail: 'Cleartext is blocked, so these requests fail at runtime unless whitelisted — check the features that call them.', recommendation: 'Switch them to https.', policy: [POLICY.cleartext] });
  if (nsc.cleartextDomains.length) add({ id: 'sec.cleartext-domains', area: 'security', severity: 'low', title: 'Cleartext allowed for specific domains', affects: nsc.cleartextDomains, detail: 'network_security_config permits HTTP to these domains.', recommendation: 'Remove before release unless required.', policy: [POLICY.networkConfig] });
  if (nsc.userCerts) add({ id: 'sec.user-certs', area: 'security', severity: 'medium', title: 'Trusts user-installed CA certificates', detail: 'Release traffic can be intercepted by any CA the user (or malware) installs.', recommendation: 'Trust user CAs only inside <debug-overrides>.', policy: [POLICY.networkConfig] });
  if (bool(application.attrs.allowBackup) !== false && !application.attrs.dataExtractionRules && !application.attrs.fullBackupContent) add({ id: 'sec.backup', area: 'security', severity: 'low', title: 'Full app data backup is enabled', detail: 'android:allowBackup is on (the default) without backup rules, so tokens and databases are copied to cloud backup / device transfer.', recommendation: 'Set dataExtractionRules / fullBackupContent to exclude credentials, or allowBackup="false".', policy: [POLICY.backup] });
  const openComponents = exported.filter((c) => !c.launcher && !c.permission);
  if (openComponents.length) add({ id: 'sec.exported', area: 'security', severity: openComponents.some((c) => c.type === 'provider') ? 'medium' : 'low', title: `${openComponents.length} exported component${openComponents.length === 1 ? '' : 's'} without a permission`, affects: openComponents.slice(0, 25).map((c) => `${c.type}: ${c.name}`), detail: 'Any app on the device can start/bind/query these. Exported providers can leak data; activities may be launched with crafted extras.', recommendation: 'Set exported="false" where not needed, or protect with a signature permission; validate all incoming intent data. MobPilot can test them with crafted intents.', policy: [POLICY.preparing] });
  if (uses('addJavascriptInterface')) add({ id: 'sec.js-bridge', area: 'security', severity: 'low', title: 'WebView JavaScript bridge (addJavascriptInterface)', detail: 'Pages loaded in the WebView can call into native code; loading untrusted URLs there is dangerous.', recommendation: 'Load only your own HTTPS content in bridged WebViews.' });
  if (uses('setAllowUniversalAccessFromFileURLs') || uses('setAllowFileAccessFromFileURLs')) add({ id: 'sec.webview-file', area: 'security', severity: 'medium', title: 'WebView file-URL access enabled', detail: 'file:// pages can read local files / any origin.', recommendation: 'Disable universal/file access from file URLs; use WebViewAssetLoader.' });
  const nonProd = endpoints.filter((e) => e.kind === 'non-production');
  if (nonProd.length) add({ id: 'sec.non-prod', area: 'quality', severity: 'medium', title: 'Development / staging endpoints inside the build', affects: nonProd.map((e) => e.host).slice(0, 20), detail: 'Hosts that look like dev, staging, QA, localhost or private IPs are compiled into the app.', recommendation: 'Confirm which backend this build talks to; strip test endpoints from release builds.', clarify: `Which environment should this build use? I found: ${nonProd.slice(0, 5).map((e) => e.host).join(', ')}.` });
  if (has('dynamic-links')) add({ id: 'quality.dynamic-links', area: 'quality', severity: 'high', title: 'Firebase Dynamic Links is shut down', affects: ['Firebase Dynamic Links'], detail: 'The service stopped on 25 Aug 2025 — invite/deep links built on it no longer work.', recommendation: 'Migrate to App Links (and a deep-link provider if needed); test every deep link.' });
  if (has('safetynet')) add({ id: 'quality.safetynet', area: 'quality', severity: 'high', title: 'SafetyNet Attestation is turned off', affects: ['SafetyNet'], detail: 'Google shut SafetyNet Attestation down; calls fail, which can lock users out if the app requires a pass.', recommendation: 'Migrate to the Play Integrity API.' });

  // Secrets
  const byKind = new Map<string, AuditSecret[]>();
  for (const s of secrets) byKind.set(s.kind, [...(byKind.get(s.kind) ?? []), s]);
  for (const [kind, list] of byKind) {
    const first = list[0]!;
    add({ id: `sec.secret.${kind}`, area: 'security', severity: first.severity, title: `${kind}${list.length > 1 ? ` ×${list.length}` : ''} found in the build`, affects: list.slice(0, 10).map((s) => `${s.value} (${s.file})`), detail: `${first.note} Anything inside an APK can be extracted with free tools.`, recommendation: first.severity === 'low' ? 'Restrict the key in Google Cloud Console (Android apps: package + SHA-1) and limit its APIs.' : 'Rotate it, move it to the backend, and remove it from the app.' });
  }

  const sevOrder: Record<AuditSeverity, number> = { blocker: 0, high: 1, medium: 2, low: 3, info: 4 };
  findings.sort((a, b) => sevOrder[a.severity] - sevOrder[b.severity]);
  const counts = { blocker: 0, high: 0, medium: 0, low: 0, info: 0, clarify: 0 };
  for (const f of findings) { counts[f.severity]++; if (f.clarify) counts.clarify++; }

  const permOrder = { restricted: 0, unnecessary: 1, review: 2, deprecated: 3, ok: 4 };
  return {
    app: {
      packageName: pkg,
      versionName: manifest.attrs.versionName,
      versionCode: int(manifest.attrs.versionCode),
      minSdk,
      targetSdk,
      compileSdk: int(manifest.attrs.compileSdkVersion),
      framework,
      debuggable: bool(application.attrs.debuggable) === true,
      testOnly: bool(application.attrs.testOnly) === true,
      allowBackup: bool(application.attrs.allowBackup) !== false,
      usesCleartextTraffic: bool(application.attrs.usesCleartextTraffic) ?? null,
      networkSecurityConfig: nsc,
      sizeBytes: zips.reduce((n, z) => n + z.size, 0),
      abis: [...abis].sort(),
      nativeLibs,
      pageSize16k: checked64 ? unaligned.length === 0 : null,
      signing: { v1: v1Files.length > 0, v2plus, debugCert },
    },
    permissions: permissions.sort((a, b) => permOrder[a.status] - permOrder[b.status] || a.name.localeCompare(b.name)),
    endpoints,
    apiPaths,
    secrets,
    sdks: sdks.sort((a, b) => a.category.localeCompare(b.category) || a.name.localeCompare(b.name)),
    exported,
    findings,
    counts,
    rulesAsOf: RULES_AS_OF,
  };
}

function apiName(sdk: number): string {
  return ({ 28: '9', 29: '10', 30: '11', 31: '12', 32: '12L', 33: '13', 34: '14', 35: '15', 36: '16' } as Record<number, string>)[sdk] ?? `API ${sdk}`;
}

/** Parses `dumpsys package <pkg>` permission grants. */
export function parseGrantedPermissions(dumpsys: string): Record<string, boolean> {
  const out: Record<string, boolean> = {};
  for (const m of dumpsys.matchAll(/^\s+([\w.]+): granted=(true|false)/gm)) out[m[1]!] = m[2] === 'true';
  return out;
}
