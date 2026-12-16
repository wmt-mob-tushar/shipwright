/**
 * First-run machine checks. Based on MobPilot's packages/doctor (mobpilot @ 342bef1): exec helper,
 * Android SDK discovery from shell profiles, and CLI lookup in installer folders. Extended for Shipwright:
 * Codex, Firebase, Maestro, iOS build path, Pencil MCP, and login-shell PATH resolution.
 */
import { execFile } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { delimiter, join } from 'node:path';
import type { MachineCheck } from '@shipwright/shared';

export interface ExecResult {
  ok: boolean;
  stdout: string;
  stderr: string;
}
export type Exec = (
  cmd: string,
  args: string[],
  opts?: { env?: NodeJS.ProcessEnv; timeoutMs?: number },
) => Promise<ExecResult>;

export const realExec: Exec = (cmd, args, opts = {}) =>
  new Promise((resolve) => {
    execFile(
      cmd,
      args,
      { timeout: opts.timeoutMs ?? 15_000, env: opts.env ?? process.env, windowsHide: true, maxBuffer: 4 << 20 },
      (err, stdout, stderr) =>
        resolve({ ok: !err, stdout: String(stdout), stderr: String(stderr || (err?.message ?? '')) }),
    );
  });

const firstLine = (s: string): string =>
  s
    .split('\n')
    .map((l) => l.trim())
    .find(Boolean) ?? '';

const readText = (p: string): string | undefined => {
  try {
    return readFileSync(p, 'utf8');
  } catch {
    return undefined;
  }
};

/**
 * PATH as a login shell sees it. Apps started from a desktop icon don't load ~/.zshrc or nvm,
 * so `codex` (installed under nvm) looks missing. This is the "Fix PATH" action on First run.
 */
export async function loginShellPath(exec: Exec = realExec): Promise<string | undefined> {
  if (process.platform === 'win32') return undefined;
  const shell = process.env.SHELL || '/bin/bash';
  const r = await exec(shell, ['-lic', 'printf "__SW_PATH__%s__SW_END__" "$PATH"'], { timeoutMs: 10_000 });
  const m = /__SW_PATH__(.*?)__SW_END__/s.exec(r.stdout);
  return m?.[1]?.trim() || undefined;
}

/** Merges extra PATH entries into the current one without duplicates. */
export function mergePath(current: string | undefined, extra: string | undefined): string {
  const parts = [...(current ?? '').split(delimiter), ...(extra ?? '').split(delimiter)].filter(Boolean);
  return [...new Set(parts)].join(delimiter);
}

/** Install folders that a desktop-launched app's PATH usually lacks. */
export function extraBinDirs(home = homedir()): string[] {
  const nvm = join(home, '.nvm', 'versions', 'node');
  let nvmBins: string[] = [];
  try {
    nvmBins = readdirSync(nvm)
      .sort()
      .reverse()
      .map((v) => join(nvm, v, 'bin'));
  } catch {
    /* no nvm */
  }
  return [
    join(home, '.local', 'bin'),
    join(home, '.claude', 'local'),
    join(home, '.npm-global', 'bin'),
    join(home, '.bun', 'bin'),
    join(home, '.maestro', 'bin'),
    '/usr/local/bin',
    '/opt/homebrew/bin',
    ...nvmBins,
  ];
}

/** Finds a binary on PATH or in the usual install folders. */
export function findBin(
  name: string,
  path = process.env.PATH,
  home = homedir(),
  exists: (p: string) => boolean = existsSync,
): string | undefined {
  const dirs = [...(path ?? '').split(delimiter), ...extraBinDirs(home)].filter(Boolean);
  for (const d of dirs) {
    const p = join(d, name);
    if (exists(p)) return p;
  }
  return undefined;
}

const PROFILES = ['.zshrc', '.bashrc', '.profile', '.bash_profile', '.zprofile', '.zshenv'];

/**
 * Every ANDROID_HOME / ANDROID_SDK_ROOT a shell profile exports, last assignment of each file first, with `~`,
 * `$HOME` and variables the same file assigned earlier expanded (`export SDK=$HOME/x` then
 * `export ANDROID_HOME=$SDK/Android/Sdk`). Values that still hold an unknown `$VAR` are left out.
 */
export function sdksFromShellProfiles(home = homedir(), read: (p: string) => string | undefined = readText): string[] {
  const out: string[] = [];
  for (const f of PROFILES) {
    const text = read(join(home, f));
    if (!text) continue;
    const vars: Record<string, string> = { HOME: home };
    const found: string[] = [];
    for (const m of text.matchAll(/^\s*(?:export\s+)?([A-Za-z_]\w*)\s*=\s*["']?([^"'\n#]*?)["']?\s*(?:#.*)?$/gm)) {
      const value = (m[2] ?? '')
        .trim()
        .replace(/^~(?=\/|$)/, home)
        .replace(/\$\{?([A-Za-z_]\w*)\}?/g, (all, v: string) => vars[v] ?? all);
      vars[m[1] as string] = value;
      if ((m[1] === 'ANDROID_HOME' || m[1] === 'ANDROID_SDK_ROOT') && value && !value.includes('$')) found.push(value);
    }
    out.push(...found.reverse());
  }
  return [...new Set(out)];
}

/** From MobPilot doctor: the ANDROID_HOME / ANDROID_SDK_ROOT a shell profile exports (see sdksFromShellProfiles). */
export function sdkFromShellProfiles(
  home = homedir(),
  read: (p: string) => string | undefined = readText,
): string | undefined {
  return sdksFromShellProfiles(home, read)[0];
}

/**
 * From MobPilot doctor: finds an Android SDK: the environment, the shell profiles, then the usual locations
 * (a distro's /usr/lib/android-sdk last: its adb is usually years old).
 */
export function guessAndroidHome(home = homedir(), exists: (p: string) => boolean = existsSync): string | undefined {
  const env = process.env.ANDROID_HOME || process.env.ANDROID_SDK_ROOT;
  const candidates =
    process.platform === 'darwin'
      ? [join(home, 'Library', 'Android', 'sdk')]
      : [join(home, 'Android', 'Sdk'), join(home, 'Android', 'sdk'), '/opt/android-sdk', '/usr/lib/android-sdk'];
  return [env, ...sdksFromShellProfiles(home), ...candidates].find(
    (c): c is string => !!c && exists(join(c, 'platform-tools')),
  );
}

/** Parses `adb devices -l` into device rows. */
export function parseAdbDevices(out: string): { serial: string; state: string; model: string; emulator: boolean }[] {
  return out
    .split('\n')
    .slice(1)
    .map((l) => l.trim())
    .filter(Boolean)
    .map((l) => {
      const [serial = '', state = ''] = l.split(/\s+/);
      const model = /model:(\S+)/.exec(l)?.[1]?.replace(/_/g, ' ') ?? serial;
      return { serial, state, model, emulator: serial.startsWith('emulator-') };
    })
    .filter((d) => d.serial);
}

/** Looks for an MCP server name in the Claude Code config files. */
export function mcpConfigured(name: string, home = homedir(), cwd = process.cwd()): boolean {
  const files = [join(home, '.claude.json'), join(home, '.claude', 'settings.json'), join(cwd, '.mcp.json')];
  return files.some((f) => {
    const t = readText(f);
    if (!t) return false;
    try {
      const j = JSON.parse(t);
      const servers = { ...(j.mcpServers ?? {}) } as Record<string, unknown>;
      for (const p of Object.values((j.projects ?? {}) as Record<string, { mcpServers?: Record<string, unknown> }>))
        Object.assign(servers, p.mcpServers ?? {});
      return Object.keys(servers).some((k) => k.toLowerCase().includes(name));
    } catch {
      return t.toLowerCase().includes(`"${name}`);
    }
  });
}

export interface MachineContext {
  exec?: Exec;
  home?: string;
  path?: string;
  exists?: (p: string) => boolean;
  /** Counts from the router, so First run can show "no API keys added yet". */
  accounts?: { logins: number; keys: number };
}

const versionOf = async (exec: Exec, bin: string, args = ['--version']): Promise<string | null> => {
  const r = await exec(bin, args, { timeoutMs: 15_000 });
  const line = firstLine(r.stdout || r.stderr);
  const m = /\d+\.\d+(\.\d+)?/.exec(line);
  return r.ok && m ? m[0] : null;
};

const fixPath = { id: 'fix-path', label: 'Fix PATH' };

/** Runs every first-run check. Each check is independent; one failure never hides the others. */
export async function runChecks(ctx: MachineContext = {}): Promise<MachineCheck[]> {
  const exec = ctx.exec ?? realExec;
  const home = ctx.home ?? homedir();
  const exists = ctx.exists ?? existsSync;
  const path = ctx.path ?? process.env.PATH;
  const onPath = (name: string) => (path ?? '').split(delimiter).some((d) => d && exists(join(d, name)));
  const checks: Promise<MachineCheck>[] = [];

  checks.push(
    (async () => {
      const bin = findBin('claude', path, home, exists);
      if (!bin)
        return {
          id: 'claude',
          label: 'Claude Code',
          status: 'missing',
          detail: 'Not installed. Run: curl -fsSL https://claude.ai/install.sh | bash',
          version: null,
          fix: null,
        };
      const version = await versionOf(exec, bin);
      const signedIn =
        !!process.env.ANTHROPIC_API_KEY ||
        exists(join(home, '.claude', '.credentials.json')) ||
        process.platform === 'darwin';
      return {
        id: 'claude',
        label: 'Claude Code',
        status: signedIn ? (onPath('claude') ? 'ok' : 'warn') : 'warn',
        detail: `${signedIn ? 'signed in' : 'not signed in: run claude, then /login'}${onPath('claude') ? '' : ' · not on PATH'}`,
        version,
        fix: onPath('claude') ? null : fixPath,
      };
    })(),
  );

  checks.push(
    (async () => {
      const bin = findBin('codex', path, home, exists);
      if (!bin)
        return {
          id: 'codex',
          label: 'Codex CLI',
          status: 'missing',
          detail: 'Not installed. Run: npm install -g @openai/codex',
          version: null,
          fix: null,
        };
      const version = await versionOf(exec, bin);
      const codexHome = process.env.CODEX_HOME || join(home, '.codex');
      const signedIn = !!process.env.OPENAI_API_KEY || exists(join(codexHome, 'auth.json'));
      return {
        id: 'codex',
        label: 'Codex CLI',
        status: onPath('codex') && signedIn ? 'ok' : 'warn',
        detail: `${signedIn ? 'signed in' : 'not signed in: run codex login'}${onPath('codex') ? '' : ' · not on PATH for this app'}`,
        version,
        fix: onPath('codex') ? null : fixPath,
      };
    })(),
  );

  checks.push(
    (async () => {
      const bin = findBin('firebase', path, home, exists);
      if (!bin)
        return {
          id: 'firebase',
          label: 'Firebase CLI',
          status: 'missing',
          detail: 'Needed for App Distribution. Run: npm install -g firebase-tools',
          version: null,
          fix: null,
        };
      const version = await versionOf(exec, bin);
      const signedIn = exists(join(home, '.config', 'configstore', 'firebase-tools.json'));
      return {
        id: 'firebase',
        label: 'Firebase CLI',
        status: signedIn ? 'ok' : 'warn',
        detail: signedIn ? 'signed in' : 'not signed in: run firebase login',
        version,
        fix: null,
      };
    })(),
  );

  checks.push(
    (async () => {
      const sdk = guessAndroidHome(home, exists);
      const adb = sdk ? join(sdk, 'platform-tools', 'adb') : findBin('adb', path, home, exists);
      if (!adb || !exists(adb))
        return {
          id: 'android',
          label: 'Android SDK and ADB',
          status: 'missing',
          detail: 'Install Android Studio or the command-line tools; set ANDROID_HOME',
          version: null,
          fix: null,
        };
      const r = await exec(adb, ['devices', '-l'], { timeoutMs: 10_000 });
      const devices = parseAdbDevices(r.stdout).filter((d) => d.state === 'device');
      return {
        id: 'android',
        label: 'Android SDK and ADB',
        status: 'ok',
        detail: devices.length
          ? `${devices.length} device${devices.length === 1 ? '' : 's'}: ${devices.map((d) => `${d.model}${d.emulator ? ' (emulator)' : ' (USB)'}`).join(', ')}`
          : 'No devices connected',
        version: await versionOf(exec, adb, ['version']),
        fix: null,
      };
    })(),
  );

  checks.push(
    (async () => {
      const bin = findBin('maestro', path, home, exists);
      return bin
        ? {
            id: 'maestro',
            label: 'Maestro',
            status: 'ok',
            detail: 'Re-runnable UI flows',
            version: await versionOf(exec, bin, ['--version']),
            fix: null,
          }
        : {
            id: 'maestro',
            label: 'Maestro',
            status: 'missing',
            detail: 'Not found. Run: curl -Ls "https://get.maestro.mobile.dev" | bash',
            version: null,
            fix: null,
          };
    })(),
  );

  checks.push(
    (async () => {
      if (process.platform === 'darwin') {
        const r = await exec('xcodebuild', ['-version']);
        return {
          id: 'ios',
          label: 'iOS builds',
          status: r.ok ? 'ok' : 'missing',
          detail: r.ok ? firstLine(r.stdout) : 'Install Xcode from the App Store',
          version: null,
          fix: null,
        };
      }
      return {
        id: 'ios',
        label: 'iOS builds',
        status: 'warn',
        detail: `${process.platform === 'linux' ? 'Linux' : 'Windows'} machine · no Xcode. Add a Mac build agent or Codemagic when you need iOS.`,
        version: null,
        fix: null,
      };
    })(),
  );

  checks.push(
    (async () => {
      const ok = mcpConfigured('pencil', home);
      return {
        id: 'pencil',
        label: 'Pencil MCP',
        status: ok ? 'ok' : 'warn',
        detail: ok ? 'Connected in Claude Code config' : 'Not configured. Designs are read through it at G4.',
        version: null,
        fix: null,
      };
    })(),
  );

  return Promise.all(checks);
}
export * from './verify';
