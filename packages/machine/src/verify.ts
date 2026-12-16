/**
 * Startup verification: every machine check and provider connection, run one at a time so the First run
 * terminal can stream them as they happen. Nothing here prints a secret or an email: logins are named by
 * their account label only.
 */
import { existsSync } from 'node:fs';
import { statfs } from 'node:fs/promises';
import { homedir } from 'node:os';
import { delimiter, join } from 'node:path';
import { type Exec, findBin, guessAndroidHome, mcpConfigured, parseAdbDevices, realExec } from './index';

export type VerifyStatus = 'ok' | 'warn' | 'fail' | 'skip';
export type VerifyGroup = 'CLIs' | 'Logins' | 'Devices' | 'Tools' | 'System';

export interface VerifyAction {
  kind: 'fix-path' | 'sign-in' | 'install' | 'open';
  label: string;
  /** Install command (copied to the clipboard). */
  cmd?: string;
  /** In-app page (Sign in opens Accounts). */
  to?: string;
}

export interface VerifyResult {
  id: string;
  label: string;
  group: VerifyGroup;
  status: VerifyStatus;
  /** One terminal line, without the status glyph: "claude 2.1.341 · signed in as Work Max". */
  line: string;
  version: string | null;
  action: VerifyAction | null;
}

export interface VerifyStep {
  id: string;
  label: string;
  group: VerifyGroup;
  /** Printed while it runs: "checking codex login". */
  checking: string;
  run: () => Promise<Omit<VerifyResult, 'id' | 'label' | 'group'>>;
}

export type VerifyEvent =
  | { type: 'plan'; at: string; steps: { id: string; label: string; group: VerifyGroup }[] }
  | { type: 'checking'; at: string; id: string; text: string }
  | ({ type: 'result'; at: string; ms: number } & VerifyResult)
  | { type: 'done'; at: string; ok: number; warn: number; fail: number; skip: number; ms: number };

export interface VerifyLogin {
  id: string;
  /** claude | codex | gemini … */
  provider: string;
  label: string;
  configDir: string | null;
  health: string;
}

export interface VerifyContext {
  exec?: Exec;
  home?: string;
  path?: string;
  exists?: (p: string) => boolean;
  /** Plan logins (Settings › Accounts), checked one by one. */
  logins?: VerifyLogin[];
  /** True when the OS keychain answers. */
  keychain?: () => boolean | Promise<boolean>;
  pencilCommand?: string | null;
  /** Folder whose disk is measured (Shipwright's data folder). */
  dataDir?: string;
  freeBytes?: (dir: string) => Promise<number | null>;
  /** Check ids the user chose to skip. */
  skipped?: string[];
}

const EMAIL = /[^\s@<>()"']+@[^\s@<>()"']+\.[a-z]{2,}/gi;
/** Account labels are user text: an email typed into one is never printed. */
export const noEmail = (s: string): string => s.replace(EMAIL, '‹email hidden›');

const firstLine = (s: string) =>
  s
    .split('\n')
    .map((l) => l.trim())
    .find(Boolean) ?? '';

async function versionOf(exec: Exec, bin: string, args = ['--version']): Promise<string | null> {
  const r = await exec(bin, args, { timeoutMs: 20_000 });
  const m = /\d+\.\d+(\.\d+)?/.exec(firstLine(r.stdout || r.stderr));
  return r.ok && m ? m[0] : null;
}

const CRED: Record<string, string> = { claude: '.credentials.json', codex: 'auth.json', gemini: 'oauth_creds.json' };

const INSTALL: Record<string, string> = {
  claude: 'curl -fsSL https://claude.ai/install.sh | bash',
  codex: 'npm install -g @openai/codex',
  gemini: 'npm install -g @google/gemini-cli',
  flutter: 'sudo snap install flutter --classic',
  git: 'sudo apt install git',
};

const defaultFreeBytes = async (dir: string) => {
  try {
    const s = await statfs(dir);
    return s.bavail * s.bsize;
  } catch {
    return null;
  }
};

const gb = (n: number) => `${(n / 1024 ** 3).toFixed(n < 10 * 1024 ** 3 ? 1 : 0)} GB`;

/** Every check, in the order the terminal prints them. */
export function verifySteps(ctx: VerifyContext = {}): VerifyStep[] {
  const exec = ctx.exec ?? realExec;
  const home = ctx.home ?? homedir();
  const path = ctx.path ?? process.env.PATH;
  const exists = ctx.exists ?? existsSync;
  const bin = (name: string) => findBin(name, path, home, exists) ?? null;
  const onPath = (name: string) => (path ?? '').split(delimiter).some((d) => d && exists(join(d, name)));
  const logins = ctx.logins ?? [];
  const steps: VerifyStep[] = [];

  for (const [id, label, cmd, required] of [
    ['claude', 'Claude Code', 'claude', true],
    ['codex', 'Codex CLI', 'codex', true],
    ['gemini', 'Gemini CLI', 'gemini', false],
  ] as const)
    steps.push({
      id,
      label,
      group: 'CLIs',
      checking: `checking ${cmd} --version`,
      run: async () => {
        const b = bin(cmd);
        if (!b)
          return {
            status: required ? 'fail' : 'warn',
            line: `${cmd} not installed — install: ${INSTALL[id]}`,
            version: null,
            action: { kind: 'install', label: 'Install hint', cmd: INSTALL[id] },
          };
        const version = await versionOf(exec, b);
        const mine = logins.filter((l) => l.provider === id);
        const signed = mine.find((l) => l.health !== 'expired');
        const who = signed
          ? `signed in as ${noEmail(signed.label)}${mine.length > 1 ? ` +${mine.length - 1}` : ''}`
          : mine.length
            ? 'login expired'
            : 'no login linked';
        const path = onPath(cmd) ? '' : ' · not on PATH for this app';
        return {
          status: !onPath(cmd) ? 'warn' : signed || !required ? 'ok' : 'warn',
          line: `${cmd} ${version ?? '?'} · ${who}${path}`,
          version,
          action: !onPath(cmd)
            ? { kind: 'fix-path', label: 'Fix PATH' }
            : signed || !required
              ? null
              : { kind: 'sign-in', label: 'Sign in', to: '/settings/accounts' },
        };
      },
    });

  if (!logins.length)
    steps.push({
      id: 'login:none',
      label: 'Plan logins',
      group: 'Logins',
      checking: 'checking plan logins',
      run: async () => ({
        status: 'warn',
        line: 'no plan logins linked — add one in Settings › Accounts',
        version: null,
        action: { kind: 'sign-in', label: 'Sign in', to: '/settings/accounts' },
      }),
    });
  for (const l of logins) {
    const label = noEmail(l.label);
    steps.push({
      id: `login:${l.id}`,
      label,
      group: 'Logins',
      checking: `checking ${l.provider} login · ${label}`,
      run: async () => {
        const cred = CRED[l.provider];
        const file = l.configDir && cred ? join(l.configDir, cred) : null;
        const present = file ? exists(file) : true;
        if (!present || l.health === 'expired')
          return {
            status: 'fail',
            line: `${l.provider} login ${label} · signed out — sign in again`,
            version: null,
            action: { kind: 'sign-in', label: 'Sign in', to: '/settings/accounts' },
          };
        const note = l.health === 'healthy' ? 'ready' : l.health;
        return {
          status: l.health === 'healthy' || l.health === 'retrying' ? 'ok' : 'warn',
          line: `${l.provider} login ${label} · signed in · ${note}`,
          version: null,
          action: null,
        };
      },
    });
  }

  steps.push({
    id: 'adb',
    label: 'Android adb',
    group: 'Devices',
    checking: 'checking adb devices',
    run: async () => {
      const sdk = guessAndroidHome(home, exists);
      const adb = sdk ? join(sdk, 'platform-tools', 'adb') : bin('adb');
      if (!adb)
        return {
          status: 'fail',
          line: 'adb not found — install Android Studio or the platform-tools and set ANDROID_HOME',
          version: null,
          action: { kind: 'install', label: 'Install hint', cmd: 'sudo apt install android-sdk-platform-tools' },
        };
      const version = await versionOf(exec, adb, ['version']);
      const r = await exec(adb, ['devices', '-l'], { timeoutMs: 10_000 });
      const devices = parseAdbDevices(r.stdout).filter((d) => d.state === 'device');
      return {
        status: 'ok',
        line: `adb ${version ?? '?'} · ${
          devices.length
            ? `${devices.length} device${devices.length === 1 ? '' : 's'}: ${devices.map((d) => `${d.model}${d.emulator ? ' (emulator)' : ' (USB)'}`).join(', ')}`
            : 'no devices connected'
        }`,
        version,
        action: null,
      };
    },
  });

  steps.push({
    id: 'flutter',
    label: 'Flutter',
    group: 'Tools',
    checking: 'checking flutter --version',
    run: async () => {
      const b = bin('flutter');
      if (!b)
        return {
          status: 'warn',
          line: `flutter not installed — install: ${INSTALL.flutter}`,
          version: null,
          action: { kind: 'install', label: 'Install hint', cmd: INSTALL.flutter },
        };
      const r = await exec(b, ['--version'], { timeoutMs: 45_000 });
      const head = firstLine(r.stdout || r.stderr);
      const version = /\d+\.\d+\.\d+/.exec(head)?.[0] ?? null;
      const channel = /channel (\w+)/.exec(head)?.[1];
      return {
        status: version ? 'ok' : 'warn',
        line: `flutter ${version ?? '?'}${channel ? ` · channel ${channel}` : ''}`,
        version,
        action: null,
      };
    },
  });

  steps.push({
    id: 'pencil',
    label: 'Pencil MCP',
    group: 'Tools',
    checking: 'checking Pencil MCP',
    run: async () => {
      const configured = mcpConfigured('pencil', home);
      const binary = ctx.pencilCommand ? exists(ctx.pencilCommand) : false;
      return {
        status: configured || binary ? 'ok' : 'warn',
        line: `pencil MCP · ${configured ? 'configured in Claude Code' : 'not in Claude Code config'} · ${binary ? 'server found' : 'server not found — open the Pencil app once'}`,
        version: null,
        action:
          configured || binary
            ? null
            : { kind: 'open', label: 'Install hint', cmd: 'Install the Pencil desktop app, then open it once' },
      };
    },
  });

  for (const [id, label, hint] of [
    ['codegraph', 'CodeGraph', 'install codegraph, then run `codegraph init` in each app'],
    ['rtk', 'rtk', 'install rtk (token-saving command output) and add it to PATH'],
  ] as const)
    steps.push({
      id,
      label,
      group: 'Tools',
      checking: `checking ${id} --version`,
      run: async () => {
        const b = bin(id);
        if (!b)
          return {
            status: 'warn',
            line: `${id} not installed — ${hint}`,
            version: null,
            action: { kind: 'install', label: 'Install hint', cmd: hint },
          };
        const version = await versionOf(exec, b);
        return {
          status: onPath(id) ? 'ok' : 'warn',
          line: `${id} ${version ?? '?'}${onPath(id) ? '' : ' · not on PATH for this app'}`,
          version,
          action: onPath(id) ? null : { kind: 'fix-path', label: 'Fix PATH' },
        };
      },
    });

  steps.push({
    id: 'git',
    label: 'git',
    group: 'System',
    checking: 'checking git --version',
    run: async () => {
      const b = bin('git');
      if (!b)
        return {
          status: 'fail',
          line: `git not installed — install: ${INSTALL.git}`,
          version: null,
          action: { kind: 'install', label: 'Install hint', cmd: INSTALL.git },
        };
      const version = await versionOf(exec, b);
      // Only whether a name is set: the configured email is never read.
      const name = await exec(b, ['config', '--global', 'user.name'], { timeoutMs: 5_000 });
      const named = name.ok && !!name.stdout.trim();
      return {
        status: named ? 'ok' : 'warn',
        line: `git ${version ?? '?'} · ${named ? 'commit identity set' : 'no user.name — run git config --global user.name "You"'}`,
        version,
        action: named
          ? null
          : { kind: 'install', label: 'Install hint', cmd: 'git config --global user.name "Your Name"' },
      };
    },
  });

  steps.push({
    id: 'keychain',
    label: 'OS keychain',
    group: 'System',
    checking: 'checking OS keychain',
    run: async () => {
      let ok = false;
      try {
        ok = ctx.keychain ? await ctx.keychain() : false;
      } catch {
        ok = false;
      }
      return {
        status: ok ? 'ok' : 'fail',
        line: ok
          ? 'keychain · OS secret store answers'
          : 'keychain · no OS secret store — install gnome-keyring or KWallet',
        version: null,
        action: ok
          ? null
          : { kind: 'install', label: 'Install hint', cmd: 'sudo apt install gnome-keyring libsecret-1-0' },
      };
    },
  });

  steps.push({
    id: 'disk',
    label: 'Disk space',
    group: 'System',
    checking: 'checking free disk space',
    run: async () => {
      const dir = ctx.dataDir ?? home;
      const free = await (ctx.freeBytes ?? defaultFreeBytes)(dir);
      if (free === null)
        return { status: 'warn', line: 'disk · could not read free space', version: null, action: null };
      return {
        status: free < 2 * 1024 ** 3 ? 'fail' : free < 10 * 1024 ** 3 ? 'warn' : 'ok',
        line: `disk · ${gb(free)} free${free < 10 * 1024 ** 3 ? ' — builds and emulators need 10 GB or more' : ''}`,
        version: null,
        action: null,
      };
    },
  });

  return steps;
}

const now = () => new Date().toISOString();

/** Runs the steps one by one and yields each as it starts and ends. Stops between steps when aborted. */
export async function* verifyMachine(ctx: VerifyContext = {}, signal?: AbortSignal): AsyncGenerator<VerifyEvent> {
  const steps = verifySteps(ctx);
  const skipped = new Set(ctx.skipped ?? []);
  const t0 = Date.now();
  const counts = { ok: 0, warn: 0, fail: 0, skip: 0 };
  yield { type: 'plan', at: now(), steps: steps.map(({ id, label, group }) => ({ id, label, group })) };
  for (const s of steps) {
    if (signal?.aborted) return;
    if (skipped.has(s.id)) {
      counts.skip++;
      yield {
        type: 'result',
        at: now(),
        ms: 0,
        id: s.id,
        label: s.label,
        group: s.group,
        status: 'skip',
        line: `${s.label} · skipped`,
        version: null,
        action: null,
      };
      continue;
    }
    yield { type: 'checking', at: now(), id: s.id, text: s.checking };
    const t = Date.now();
    let r: Omit<VerifyResult, 'id' | 'label' | 'group'>;
    try {
      r = await s.run();
    } catch (e) {
      r = { status: 'fail', line: `${s.label} · check failed: ${(e as Error).message}`, version: null, action: null };
    }
    counts[r.status]++;
    yield { type: 'result', at: now(), ms: Date.now() - t, id: s.id, label: s.label, group: s.group, ...r };
  }
  yield { type: 'done', at: now(), ...counts, ms: Date.now() - t0 };
}

/** Ids that were green last time and are red now (skipped ones never count). */
export function regressions(
  last: Record<string, VerifyStatus>,
  now: Record<string, VerifyStatus>,
  skipped: string[] = [],
): string[] {
  return Object.entries(now)
    .filter(([id, s]) => s === 'fail' && last[id] === 'ok' && !skipped.includes(id))
    .map(([id]) => id);
}
