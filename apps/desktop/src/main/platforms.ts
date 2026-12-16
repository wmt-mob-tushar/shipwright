/**
 * Target platforms. There is no Mac on this machine (no macOS, no Xcode), so new apps default to Android only
 * (setting `platforms.default`); iOS is built later through CI/CD (Fastlane on a macOS runner, ./cicd). Apps that
 * already chose iOS keep it in their intake, but every phase treats iOS as "later" until a Mac or iOS CI is there:
 * agents are told not to build, run or test iOS, the P6 iOS build is skipped with a reason, and the App Store rules
 * don't count in the P7 store score.
 */
import type { AppStack } from '@shipwright/library';

export interface Platforms {
  android: boolean;
  ios: boolean;
}

export const PLATFORM_DEFAULT_KEY = 'platforms.default';
export const ANDROID_ONLY: Platforms = { android: true, ios: false };

export const IOS_NEEDS_MAC = 'iOS needs a Mac — builds later through CI/CD (Fastlane on a macOS runner)';
export const IOS_LATER = 'iOS later — no Mac; runs in CI when set up';
export const IOS_IN_CI = 'iOS builds run in CI (Fastlane on a macOS runner): there is no Mac here';
export const IOS_NOT_TARGETED = 'iOS is not targeted for this app';
export const APPLE_LATER = 'Later (iOS not targeted yet)';

type Settings = { getSetting<T>(key: string, fallback: T): T };

/**
 * A Mac that can build iOS. macOS only; `SHIPWRIGHT_FAKE_MAC=1|0` overrides it for tests and the e2e. (Xcode itself
 * is checked by the machine check; on macOS without Xcode the iOS build step says so when it runs.)
 */
export function hasMac(platform: string = process.platform, env: NodeJS.ProcessEnv = process.env): boolean {
  if (env.SHIPWRIGHT_FAKE_MAC === '1') return true;
  if (env.SHIPWRIGHT_FAKE_MAC === '0') return false;
  return platform === 'darwin';
}

export interface PlatformDefault {
  value: Platforms;
  /** iOS can be picked here (a Mac). */
  mac: boolean;
  /** Shown next to the disabled iOS choice; null on a Mac. */
  note: string | null;
}

/** The platforms a new app starts with: Android only unless you changed it on a Mac. */
export function platformDefault(s: Settings, mac: boolean = hasMac()): PlatformDefault {
  const stored = s.getSetting<Partial<Platforms> | null>(PLATFORM_DEFAULT_KEY, null) ?? {};
  const value = { android: stored.android ?? true, ios: mac ? (stored.ios ?? false) : false };
  if (!value.android && !value.ios) value.android = true;
  return { value, mac, note: mac ? null : IOS_NEEDS_MAC };
}

/** Saves the default. iOS can't be switched on without a Mac; at least one platform stays on. */
export function setPlatformDefault(
  s: Settings & { setSetting(key: string, value: unknown): void },
  patch: Partial<Platforms>,
  mac: boolean = hasMac(),
): PlatformDefault {
  if (patch.ios && !mac) throw new Error(IOS_NEEDS_MAC);
  const cur = platformDefault(s, mac).value;
  const next = { ...cur, ...patch };
  if (!next.android && !next.ios) throw new Error('Keep at least one platform on');
  s.setSetting(PLATFORM_DEFAULT_KEY, next);
  return platformDefault(s, mac);
}

/** Platforms for a new app: what was asked for, else the default. */
export const platformsFor = (s: Settings, asked?: Partial<Platforms> | null, mac: boolean = hasMac()): Platforms => {
  const d = platformDefault(s, mac).value;
  return { android: asked?.android ?? d.android, ios: asked?.ios ?? d.ios };
};

/** Setting: iOS is switched on in the app's CI (the `IOS_ENABLED` repo variable was set from Releases › CI/CD). */
export const ciIosKey = (appId: string) => `app.${appId}.ci.iosEnabled`;

export interface IosState {
  /** The app's intake lists iOS. */
  targeted: boolean;
  /** This machine can build iOS. */
  mac: boolean;
  /** iOS is switched on in the app's CI. */
  ci: boolean;
  /** iOS is targeted but nothing can build it yet: phases treat it as later. */
  later: boolean;
}

export const iosState = (targeted: boolean, mac: boolean, ci: boolean): IosState => ({
  targeted,
  mac,
  ci,
  later: targeted && !mac && !ci,
});

export function iosStateOf(s: Settings, appId: string, targeted: boolean, mac: boolean = hasMac()): IosState {
  return iosState(targeted, mac, s.getSetting<boolean>(ciIosKey(appId), false) === true);
}

/**
 * The platform line added to every agent prompt of a mobile app. Empty on a Mac for an app that targets iOS (both
 * platforms are built there).
 */
export function platformNote(stack: Pick<AppStack, 'mobile'>, ios: IosState): string {
  if (!stack.mobile) return '';
  if (ios.mac && ios.targeted) return '';
  if (ios.targeted && ios.ci)
    return 'Platforms: build, run and test Android here. iOS builds run in CI (Fastlane on a macOS runner, .github/workflows/ios.yml), not on this machine: keep the code iOS-safe (no Android-only APIs without a platform check, keep the ios/ folder buildable) but do not build, run or test iOS here.';
  return 'Target Android only for now. Keep code iOS-safe (no Android-only APIs without a platform check, keep ios/ folder buildable in principle) but do not build, run or test iOS.';
}

/** Why the P6 iOS build does not run here, or null when it can (a Mac, an iOS-targeted app). */
export function iosBuildSkip(ios: IosState): string | null {
  if (!ios.targeted) return IOS_NOT_TARGETED;
  if (ios.mac) return null;
  return ios.ci ? IOS_IN_CI : IOS_LATER;
}
