/**
 * adb, run directly (no MobPilot server). From MobPilot core-engine's AdbClient (mobpilot @ 342bef1); the binary is
 * resolved like the startup check does: `SHIPWRIGHT_ADB`, then the Android SDK (ANDROID_HOME, shell profiles, the
 * usual folders), then PATH.
 */
import { execFile } from 'node:child_process';
import { existsSync, realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { findBin, guessAndroidHome, sdksFromShellProfiles } from '@shipwright/machine';
import { assertSerial } from './validate';

export class AdbError extends Error {
  constructor(
    message: string,
    readonly args: string[],
    readonly code: number | string | null,
  ) {
    super(message);
    this.name = 'AdbError';
  }
}

/** Runs `adb <args>` and resolves with raw stdout bytes; rejects with AdbError. */
export type AdbRunner = (args: string[], opts?: { timeoutMs?: number }) => Promise<Buffer>;

/** A distro package's adb (Debian/Ubuntu `adb` → /usr/lib/android-sdk): usually years older than the SDK's. */
const isDistroAdb = (p: string): boolean => {
  try {
    return realpathSync(p).startsWith('/usr/lib/android-sdk/');
  } catch {
    return false;
  }
};

/**
 * The adb binary, or null when there is none on this machine: `SHIPWRIGHT_ADB`, then ANDROID_HOME /
 * ANDROID_SDK_ROOT, then the SDK the shell profiles export, then PATH, then the usual SDK folders. A distro's old
 * adb (/usr/bin/adb from apt) is the last resort: mixing it with the SDK's adb restarts the adb server and can
 * hide running emulators.
 */
export function resolveAdb(home = homedir(), env: NodeJS.ProcessEnv = process.env): string | null {
  const forced = env.SHIPWRIGHT_ADB;
  if (forced && existsSync(forced)) return forced;
  const exe = process.platform === 'win32' ? 'adb.exe' : 'adb';
  const inSdk = (sdk: string | undefined) =>
    sdk && existsSync(join(sdk, 'platform-tools', exe)) ? join(sdk, 'platform-tools', exe) : null;
  const onPath = findBin('adb', env.PATH, home) ?? null;
  return (
    inSdk(env.ANDROID_HOME) ??
    inSdk(env.ANDROID_SDK_ROOT) ??
    sdksFromShellProfiles(home)
      .map(inSdk)
      .find((p): p is string => !!p) ??
    (onPath && !isDistroAdb(onPath) ? onPath : null) ??
    inSdk(guessAndroidHome(home)) ??
    onPath
  );
}

const MAX_BUFFER = 64 * 1024 * 1024;

export function execAdbRunner(bin: string): AdbRunner {
  return (args, opts = {}) =>
    new Promise<Buffer>((resolve, reject) => {
      execFile(
        bin,
        args,
        { encoding: 'buffer', maxBuffer: MAX_BUFFER, timeout: opts.timeoutMs ?? 60_000, windowsHide: true },
        (err, stdout, stderr) => {
          if (err) {
            const text = stderr.toString('utf8').trim();
            reject(new AdbError(text || err.message, args, (err as { code?: number | string }).code ?? null));
            return;
          }
          resolve(stdout);
        },
      );
    });
}

/** Validates the serial in `-s <serial> …` argument lists before they reach adb. */
function checked(args: string[]): string[] {
  if (args[0] === '-s') assertSerial(args[1] ?? '');
  return args;
}

export class AdbClient {
  constructor(private readonly runner: AdbRunner) {}

  /** `adb <args>` → stdout text. */
  async run(args: string[], timeoutMs?: number): Promise<string> {
    return (await this.runner(checked(args), timeoutMs ? { timeoutMs } : {})).toString('utf8');
  }

  /** `adb <args>` → raw stdout bytes. */
  runRaw(args: string[], timeoutMs?: number): Promise<Buffer> {
    return this.runner(checked(args), timeoutMs ? { timeoutMs } : {});
  }

  /** `adb -s <serial> shell <cmd…>` → text. */
  shell(serial: string, cmd: string[], timeoutMs?: number): Promise<string> {
    return this.run(['-s', serial, 'shell', ...cmd], timeoutMs);
  }

  /** `adb -s <serial> exec-out <cmd…>` → raw bytes (binary-safe). */
  execOut(serial: string, cmd: string[], timeoutMs?: number): Promise<Buffer> {
    return this.runRaw(['-s', serial, 'exec-out', ...cmd], timeoutMs);
  }
}

/** Test helper: an AdbRunner answering from canned routes (first match wins). Records every call. */
export function fakeAdb(
  routes: { match: (args: string[]) => boolean; out: string | Buffer | ((args: string[]) => string | Buffer) }[],
): AdbRunner & { calls: string[][] } {
  const calls: string[][] = [];
  const fn = (async (args: string[]) => {
    calls.push(args);
    const r = routes.find((x) => x.match(args));
    if (!r) throw new AdbError(`fake adb: no route for ${args.join(' ')}`, args, 1);
    const out = typeof r.out === 'function' ? r.out(args) : r.out;
    return typeof out === 'string' ? Buffer.from(out, 'utf8') : out;
  }) as AdbRunner & { calls: string[][] };
  fn.calls = calls;
  return fn;
}

/** Matches when every fragment appears in the arg list, in order. */
export const argsInclude =
  (...fragments: string[]) =>
  (args: string[]): boolean => {
    let i = 0;
    for (const a of args) if (a === fragments[i]) i++;
    return i === fragments.length;
  };
