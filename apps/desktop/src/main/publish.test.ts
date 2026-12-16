import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  catalogue,
  marketingFiles,
  platformsOf,
  precheckOf,
  runScriptChecks,
  writeReport,
  writeStoreScan,
} from './publish';

function app(files: Record<string, string>) {
  const dir = mkdtempSync(join(tmpdir(), 'pub-'));
  for (const [rel, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, rel)), { recursive: true });
    writeFileSync(join(dir, rel), text);
  }
  return dir;
}
const result = (dir: string, id: string) => runScriptChecks(dir, catalogue()).find((c) => c.id === id);

describe('store rule catalogue', () => {
  it('has unique ids, known sections and a version', () => {
    const cat = catalogue();
    expect(cat.version).toMatch(/^\d{4}\.\d+\.\d+$/);
    expect(new Set(cat.rules.map((r) => r.id)).size).toBe(cat.rules.length);
    for (const r of cat.rules)
      expect(cat.sections.some((s) => s.platform === r.platform && s.id === r.section)).toBe(true);
    for (const c of cat.changes) for (const id of c.rules) expect(cat.rules.some((r) => r.id === id)).toBe(true);
  });
});

describe('zero-token script checks', () => {
  it('reads targetSdk from build.gradle', () => {
    expect(result(app({ 'android/app/build.gradle': 'targetSdkVersion 34' }), 'play-target-sdk')).toMatchObject({
      result: 'fail',
      route: 'mobile-dev',
    });
    expect(result(app({ 'android/app/build.gradle.kts': 'targetSdk = 36' }), 'play-target-sdk')).toMatchObject({
      result: 'pass',
    });
    expect(
      result(app({ 'android/app/build.gradle': 'targetSdk flutter.targetSdkVersion' }), 'play-target-sdk')?.result,
    ).toBe('warning');
    expect(result(app({}), 'play-target-sdk')).toBeUndefined(); // nothing to check yet
  });

  it('needs Info.plist purpose strings for the permission plugins in pubspec', () => {
    const dir = app({
      'pubspec.yaml': 'dependencies:\n  mobile_scanner: ^5.0.0\n',
      'ios/Runner/Info.plist': '<plist><dict></dict></plist>',
    });
    expect(result(dir, '5.1.1(ii)')).toMatchObject({ result: 'fail' });
    expect(result(dir, '5.1.1(ii)')?.evidence).toContain('NSCameraUsageDescription');
    const ok = app({
      'pubspec.yaml': 'dependencies:\n  mobile_scanner: ^5.0.0\n',
      'ios/Runner/Info.plist': '<key>NSCameraUsageDescription</key><string>Scan barcodes</string>',
    });
    expect(result(ok, '5.1.1(ii)')?.result).toBe('pass');
  });

  it('fails account deletion when the app signs users up and never deletes them', () => {
    const signup = app({ 'lib/auth.dart': 'Future<void> x() => supabase.auth.signUp(email: e, password: p);\n' });
    expect(result(signup, '5.1.1(v)')).toMatchObject({ result: 'fail' });
    expect(result(signup, 'play-account-deletion')).toMatchObject({ result: 'fail' });
    const both = app({
      'lib/auth.dart': 'signUp()\n',
      'lib/settings.dart': '\n\nFuture<void> deleteAccount() async {}\n',
    });
    expect(result(both, '5.1.1(v)')).toMatchObject({
      result: 'pass',
      evidence: 'Account deletion found · lib/settings.dart:3',
    });
  });

  it('flags restricted and photo permissions in the Android manifest', () => {
    const dir = app({
      'android/app/src/main/AndroidManifest.xml':
        '<uses-permission android:name="android.permission.READ_SMS"/><uses-permission android:name="android.permission.READ_MEDIA_IMAGES"/>',
    });
    expect(result(dir, 'play-permissions')?.result).toBe('fail');
    expect(result(dir, 'play-photo-picker')?.result).toBe('warning');
  });

  it('checks the listing lengths', () => {
    const dir = app({
      'docs/10-marketing/store-listing.json': JSON.stringify({
        google: { title: 'x'.repeat(31), shortDescription: 'ok' },
      }),
    });
    expect(result(dir, 'play-listing')).toMatchObject({ result: 'fail' });
  });
});

describe('pre-check', () => {
  it('merges script results, the agent file and what you resolved, by platform', () => {
    const dir = app({
      'docs/00-intake.md': '---\nplatforms: [android]\n---\n# x\n',
      'android/app/build.gradle': 'targetSdk 36',
      'docs/11-store/precheck.json': JSON.stringify({
        checks: [
          {
            id: 'play-billing',
            result: 'fail',
            evidence: 'Stripe checkout for Pro',
            fix: 'Use Play Billing',
            route: 'mobile-dev',
          },
          { id: 'play-target-sdk', result: 'fail', evidence: 'agent guessed' },
          { id: 'bogus', result: 'pass' },
        ],
      }),
    });
    expect(platformsOf(dir)).toEqual(['google']);
    const cat = catalogue();
    writeStoreScan(dir, cat);
    const p = precheckOf(dir, cat, { 'play-content-rating': '3 Dec' });
    expect(p.checks.every((c) => c.platform === 'google')).toBe(true);
    // Scripts win for script rules; the agent's word for agent rules.
    expect(p.checks.find((c) => c.id === 'play-target-sdk')).toMatchObject({ result: 'pass', by: 'script' });
    expect(p.checks.find((c) => c.id === 'play-billing')).toMatchObject({
      result: 'fail',
      by: 'agent',
      route: 'mobile-dev',
    });
    expect(p.checks.find((c) => c.id === 'play-content-rating')).toMatchObject({ result: 'pass', by: 'you' });
    expect(p.checks.find((c) => c.id === 'play-target-audience')?.result).toBe('manual');
    expect(p.checks.find((c) => c.id === 'play-data-safety')?.result).toBe('unchecked');
    expect(p.ready).toBe(false);
    expect(p.counts.pass + p.counts.fail + p.counts.warning + p.counts.manual + p.counts.unchecked).toBe(p.total);
    expect(writeReport(dir, 'X', p)).toBe('docs/11-store/report.md');
  });
});

describe('marketing files', () => {
  it('places files by front matter phase, else by known name', () => {
    const dir = app({
      'docs/10-marketing/positioning.md': '---\nsummary: For busy parents\n---\n# Positioning\n',
      'docs/10-marketing/odd.md': '---\nphase: P4\n---\n# Odd\n\nA line.\n',
      'docs/10-marketing/notes.md': '# Notes\n',
    });
    const f = marketingFiles(dir);
    expect(f.find((x) => x.name === 'positioning.md')).toMatchObject({ phase: 'P2', summary: 'For busy parents' });
    expect(f.find((x) => x.name === 'odd.md')).toMatchObject({ phase: 'P4', summary: 'A line.' });
    expect(f.find((x) => x.name === 'notes.md')?.phase).toBeNull();
  });
});
