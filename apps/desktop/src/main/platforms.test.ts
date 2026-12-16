import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Store } from '@shipwright/store';
import { describe, expect, it } from 'vitest';
import {
  ciIosKey,
  hasMac,
  IOS_IN_CI,
  IOS_LATER,
  IOS_NEEDS_MAC,
  IOS_NOT_TARGETED,
  iosBuildSkip,
  iosState,
  iosStateOf,
  platformDefault,
  platformNote,
  platformsFor,
  setPlatformDefault,
} from './platforms';
import { catalogue, precheckOf, writeStoreScan } from './publish';

const store = () => new Store(join(mkdtempSync(join(tmpdir(), 'plat-')), 'db.sqlite'));

describe('platform default', () => {
  it('is Android only; without a Mac iOS is off and cannot be switched on, with the CI note', () => {
    const s = store();
    expect(platformDefault(s, false)).toEqual({
      value: { android: true, ios: false },
      mac: false,
      note: IOS_NEEDS_MAC,
    });
    expect(() => setPlatformDefault(s, { ios: true }, false)).toThrow(IOS_NEEDS_MAC);
    // A stored iOS choice (made on a Mac) is ignored on a machine without one.
    s.setSetting('platforms.default', { android: true, ios: true });
    expect(platformDefault(s, false).value).toEqual({ android: true, ios: false });
    expect(platformDefault(s, true).value).toEqual({ android: true, ios: true });
  });

  it('on a Mac iOS can be added; at least one platform stays on', () => {
    const s = store();
    expect(setPlatformDefault(s, { ios: true }, true).value).toEqual({ android: true, ios: true });
    expect(() => setPlatformDefault(s, { android: false, ios: false }, true)).toThrow(/at least one/);
    expect(platformDefault(s, true).note).toBeNull();
  });

  it('new apps take what was asked for, else the default', () => {
    const s = store();
    expect(platformsFor(s, undefined, false)).toEqual({ android: true, ios: false });
    expect(platformsFor(s, { android: true, ios: true }, false)).toEqual({ android: true, ios: true });
  });

  it('SHIPWRIGHT_FAKE_MAC overrides the OS', () => {
    expect(hasMac('linux', {})).toBe(false);
    expect(hasMac('darwin', {})).toBe(true);
    expect(hasMac('linux', { SHIPWRIGHT_FAKE_MAC: '1' })).toBe(true);
    expect(hasMac('darwin', { SHIPWRIGHT_FAKE_MAC: '0' })).toBe(false);
  });
});

describe('iOS later', () => {
  it('a targeted iOS app with no Mac and iOS off in CI is later; CI or a Mac lifts it', () => {
    expect(iosState(true, false, false).later).toBe(true);
    expect(iosState(true, false, true).later).toBe(false);
    expect(iosState(true, true, false).later).toBe(false);
    expect(iosState(false, false, false).later).toBe(false);
    const s = store();
    expect(iosStateOf(s, 'app_1', true, false).later).toBe(true);
    s.setSetting(ciIosKey('app_1'), true);
    expect(iosStateOf(s, 'app_1', true, false)).toMatchObject({ ci: true, later: false });
  });

  it('the P6 iOS build is skipped with a reason, never run without a Mac', () => {
    expect(iosBuildSkip(iosState(true, false, false))).toBe(IOS_LATER);
    expect(iosBuildSkip(iosState(true, false, true))).toBe(IOS_IN_CI);
    expect(iosBuildSkip(iosState(false, false, false))).toBe(IOS_NOT_TARGETED);
    expect(iosBuildSkip(iosState(true, true, false))).toBeNull();
  });

  it('agents get the Android-only note for mobile apps only', () => {
    const later = iosState(true, false, false);
    expect(platformNote({ mobile: 'flutter' }, later)).toContain(
      'Target Android only for now. Keep code iOS-safe (no Android-only APIs without a platform check, keep ios/ folder buildable in principle) but do not build, run or test iOS.',
    );
    expect(platformNote({ mobile: 'flutter' }, iosState(false, false, false))).toContain('Target Android only');
    expect(platformNote({ mobile: 'flutter' }, iosState(true, false, true))).toContain('run in CI');
    expect(platformNote({ mobile: 'flutter' }, iosState(true, true, false))).toBe('');
    expect(platformNote({ mobile: null }, later)).toBe('');
  });
});

describe('store rules while iOS is later', () => {
  const appDir = () => {
    const dir = mkdtempSync(join(tmpdir(), 'plat-app-'));
    mkdirSync(join(dir, 'docs'), { recursive: true });
    writeFileSync(join(dir, 'docs', '00-intake.md'), '---\nplatforms: [Android, iOS]\n---\n# intake\n');
    return dir;
  };

  it('Apple rules are listed as later and stay out of the score; Google Play rules stay', () => {
    const dir = appDir();
    const cat = catalogue();
    const scan = writeStoreScan(dir, cat, { appleLater: true });
    expect(scan.summary).toMatch(/for google .*App Store later/);
    const later = precheckOf(dir, cat, {}, { appleLater: true });
    expect(later.platforms).toEqual(['google']);
    expect(later.later).toEqual(['apple']);
    expect(later.checks.every((c) => c.platform === 'google')).toBe(true);
    expect(later.laterChecks.length).toBe(cat.rules.filter((r) => r.platform === 'apple').length);
    expect(later.laterChecks[0]?.note).toBe('Later (iOS not targeted yet)');
    expect(later.total).toBe(cat.rules.filter((r) => r.platform === 'google').length);
    // Without the option both stores count.
    const both = precheckOf(dir, cat);
    expect(both.platforms.sort()).toEqual(['apple', 'google']);
    expect(both.total).toBeGreaterThan(later.total);
    expect(both.later).toEqual([]);
  });
});
