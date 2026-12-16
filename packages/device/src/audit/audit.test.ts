// Copied from mobpilot @ 342bef1: packages/build-audit/src/audit.test.ts (imports adjusted)
import { describe, expect, it } from 'vitest';
import { auditApk, auditBrief, auditMarkdown, parseGrantedPermissions } from './index';
import { encodeAxml, riskyApk, zip, encodeDex } from './testing';
import { parseAxml } from './axml';
import { Zip } from './zip';

const run = () => auditApk({ apks: [{ name: 'base.apk', data: riskyApk() }] });
const ids = (r: ReturnType<typeof run>) => r.findings.map((f) => f.id);

describe('build audit', () => {
  it('reads the binary manifest and zip', () => {
    const z = new Zip(zip({ 'a.txt': 'hello', 'b.txt': 'world' }, { deflate: true }));
    expect(z.read('b.txt')?.toString()).toBe('world');
    const root = parseAxml(encodeAxml({ tag: 'manifest', attrs: { package: 'x.y', versionCode: 7, debuggable: true } })).children[0]!;
    expect(root.attrs).toMatchObject({ package: 'x.y', versionCode: '7', debuggable: 'true' });
  });

  it('flags release blockers from the manifest and signature', () => {
    const r = run();
    expect(r.app).toMatchObject({ packageName: 'com.acme.shop', versionName: '1.2.0', versionCode: 42, targetSdk: 34, debuggable: true, pageSize16k: false });
    expect(r.app.signing.debugCert).toBe(true);
    expect(ids(r)).toEqual(expect.arrayContaining(['sec.debuggable', 'play.debug-cert', 'play.target-sdk', 'play.16k', 'sec.cleartext']));
    expect(r.findings[0]!.severity).toBe('blocker');
  });

  it('classifies permissions: restricted, unnecessary, used', () => {
    const r = run();
    const status = Object.fromEntries(r.permissions.map((p) => [p.name.replace('android.permission.', ''), p.status]));
    expect(status).toMatchObject({ READ_SMS: 'restricted', READ_CONTACTS: 'unnecessary', CAMERA: 'review', INTERNET: 'ok' });
    const sms = r.findings.find((f) => f.id === 'perm.restricted.android.permission.READ_SMS')!;
    expect(sms.policy?.[0]?.url).toBe('https://support.google.com/googleplay/android-developer/answer/10208820');
    expect(sms.clarify).toMatch(/core/);
    expect(r.findings.find((f) => f.id === 'perm.unnecessary')?.affects).toContain('android.permission.READ_CONTACTS');
  });

  it('finds SDKs, endpoints, API routes and masks credentials', () => {
    const r = run();
    expect(r.sdks.map((s) => s.id)).toEqual(expect.arrayContaining(['appsflyer', 'razorpay', 'facebook-login', 'okhttp']));
    const kind = Object.fromEntries(r.endpoints.map((e) => [e.host, e.kind]));
    expect(kind).toMatchObject({ 'api.acme.com': 'first-party', 'staging.acme.com': 'non-production', 'api.appsflyer.com': 'sdk' });
    expect(r.apiPaths).toContain('api/v1/users/{id}');
    const stripe = r.secrets.find((s) => s.kind === 'Stripe secret key')!;
    expect(stripe.severity).toBe('blocker');
    expect(stripe.value).not.toContain('abcdefghijklmnop');
    expect(ids(r)).toEqual(expect.arrayContaining(['play.payments', 'apple.login', 'apple.att', 'sec.non-prod', 'sec.exported', 'play.account-deletion']));
  });

  it('does not report things that are fine', () => {
    const clean = auditApk({ apks: [{ name: 'base.apk', data: zip({
      'AndroidManifest.xml': encodeAxml({ tag: 'manifest', attrs: { package: 'com.acme.notes', versionCode: 1 }, children: [
        { tag: 'uses-sdk', attrs: { minSdkVersion: 26, targetSdkVersion: 36 } },
        { tag: 'uses-permission', attrs: { name: 'android.permission.INTERNET' } },
        { tag: 'application', attrs: { allowBackup: false } }] }),
      'classes.dex': encodeDex(['Lokhttp3/OkHttpClient;', 'https://api.acme.com/notes', 'registerReceiver']),
      'META-INF/CERT.RSA': 'CN=Acme Release',
    }) }] });
    expect(clean.counts.blocker + clean.counts.high + clean.counts.medium).toBe(0);
    expect(ids(clean)).not.toContain('play.account-deletion');
  });

  it('renders the report and agent brief, parses device grants', () => {
    const r = run();
    const audit = { ...r, id: 'aud_1', projectId: 'p', createdAt: '2026-10-28T00:00:00Z', source: { kind: 'file' as const, path: '/x.apk', files: ['x.apk'] } };
    expect(auditMarkdown(audit)).toContain('support.google.com/googleplay/android-developer/answer/10208820');
    expect(auditBrief(audit)).toMatch(/ASK: /);
    expect(parseGrantedPermissions('    android.permission.CAMERA: granted=true, flags=[]\n    android.permission.READ_SMS: granted=false')).toEqual({ 'android.permission.CAMERA': true, 'android.permission.READ_SMS': false });
  });
});
