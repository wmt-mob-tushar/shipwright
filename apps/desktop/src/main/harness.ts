/**
 * Harness installs on this machine (Settings › Harnesses): where each CLI came from, how to update it, whether a
 * newer release exists, and where a login keeps its credentials. Read-only except `runInstall`, which only runs a
 * command this module built itself, after the person confirmed it, and never one that needs root.
 */
import { type ChildProcessWithoutNullStreams, spawn } from 'node:child_process';
import { existsSync, readdirSync, realpathSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { type Exec, realExec } from '@shipwright/machine';
import {
  type AccountKind,
  HARNESSES,
  type HarnessId,
  type HarnessInfo,
  harnessOfProvider,
  type Provider,
  providerOf,
} from '@shipwright/shared';

export type InstallerKind = 'official' | 'npm' | 'bun' | 'homebrew' | 'pip' | 'script' | 'system' | 'manual';

export interface Installer {
  kind: InstallerKind;
  label: string;
}

/** Where a binary came from, judged by its real path. */
export function installerOf(real: string, h: Pick<HarnessInfo, 'id'>): Installer {
  const p = real.replace(/\\/g, '/');
  if (/\/\.local\/share\/claude\/versions\//.test(p) || /\/\.kimi-code\//.test(p) || /\/\.opencode\/bin\//.test(p))
    return { kind: 'official', label: 'Official installer' };
  if (/\/\.bun\/install\/global\//.test(p) || /\/\.bun\/bin\//.test(p)) return { kind: 'bun', label: 'bun global' };
  const nvm = p.match(/\/\.nvm\/versions\/node\/(v[\d.]+)\//);
  if (nvm) return { kind: 'npm', label: `npm global · node ${nvm[1]}` };
  if (/\/node_modules\//.test(p) || /\/\.npm-global\//.test(p)) return { kind: 'npm', label: 'npm global' };
  if (/\/(homebrew|linuxbrew|Cellar)\//.test(p)) return { kind: 'homebrew', label: 'Homebrew' };
  if (/\/(uv\/tools|pipx|site-packages)\//.test(p)) return { kind: 'pip', label: 'Python tool' };
  if (h.id === 'ollama' && p.startsWith('/usr/local/')) return { kind: 'script', label: 'Install script' };
  if (p.startsWith('/usr/bin/') || p.startsWith('/bin/')) return { kind: 'system', label: 'System package' };
  return { kind: 'manual', label: 'Manual install' };
}

/** The command that updates (or installs) a harness, in the way it was installed. */
export function updateCommand(h: HarnessInfo, installer: Installer | null): string | null {
  const pkg = h.latest?.npm;
  if (installer?.kind === 'npm' && pkg) return `npm install -g ${pkg}@latest`;
  if (installer?.kind === 'bun' && pkg) return `bun add -g ${pkg}@latest`;
  if (installer?.kind === 'homebrew') return `brew upgrade ${h.bins[0]}`;
  if (installer?.kind === 'pip' && h.latest?.pypi) return `python -m pip install -U ${h.latest.pypi}`;
  if (installer && h.selfUpdate) return h.selfUpdate;
  return h.install;
}

/** A command Shipwright may run for the person after they confirm it: never one with sudo or a root script. */
export const runnable = (h: HarnessInfo, command: string | null): command is string =>
  !!command && !h.needsRoot && !/\bsudo\b|\bsu\s|\bdoas\b/.test(command);

const VERSION = /\d+\.\d+(\.\d+)?/;

/** -1, 0 or 1 for dotted versions (a leading v is ignored). */
export function compareVersions(a: string, b: string): number {
  const pa = a
    .replace(/^v/, '')
    .split(/[.-]/)
    .map((x) => Number.parseInt(x, 10) || 0);
  const pb = b
    .replace(/^v/, '')
    .split(/[.-]/)
    .map((x) => Number.parseInt(x, 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (d) return d > 0 ? 1 : -1;
  }
  return 0;
}

/** Model names from `ollama list` (first column, header skipped). */
export function parseOllamaList(out: string): string[] {
  return out
    .split('\n')
    .slice(1)
    .map((l) => l.trim().split(/\s+/)[0] ?? '')
    .filter((n) => n && !/^NAME$/i.test(n));
}

export interface Detected {
  id: HarnessId;
  path: string | null;
  realPath: string | null;
  version: string | null;
  onPath: boolean;
  /** A file answers to the name but isn't the CLI (e.g. a launcher that says the CLI is not installed). */
  launcherOnly: boolean;
  installer: Installer | null;
  /** Ollama: models pulled on this machine. */
  models: string[];
}

/** Detects every harness (`--version` only), cached for 5 minutes. */
export function harnessDetector(
  resolveBin: (name: string) => string | null,
  onPath: (name: string) => boolean,
  exec: Exec = realExec,
) {
  let cache: { at: number; value: Promise<Detected[]> } | null = null;
  const one = async (h: HarnessInfo): Promise<Detected> => {
    const bin = h.bins.find((b) => resolveBin(b)) ?? h.bins[0]!;
    const path = resolveBin(bin);
    const base: Detected = {
      id: h.id,
      path,
      realPath: null,
      version: null,
      onPath: onPath(bin),
      launcherOnly: false,
      installer: null,
      models: [],
    };
    if (!path) return base;
    let real = path;
    try {
      real = realpathSync(path);
    } catch {
      /* keep the link */
    }
    const r = await exec(path, ['--version'], { timeoutMs: 8000 });
    const version = VERSION.exec(`${r.stdout}\n${r.stderr}`)?.[0] ?? null;
    let models: string[] = [];
    if (h.id === 'ollama' && version) {
      const l = await exec(path, ['list'], { timeoutMs: 8000 });
      if (l.ok) models = parseOllamaList(l.stdout);
    }
    return {
      ...base,
      realPath: real,
      version,
      launcherOnly: !version,
      installer: version ? installerOf(real, h) : null,
      models,
    };
  };
  return (fresh = false): Promise<Detected[]> => {
    if (!cache || fresh || Date.now() - cache.at > 5 * 60_000)
      cache = { at: Date.now(), value: Promise.all(HARNESSES.map(one)) };
    return cache.value;
  };
}

/** Newest published version, or null when it can't be read (offline, unknown source): never a guess. */
export async function fetchLatest(
  h: HarnessInfo,
  fetchFn: typeof fetch = fetch,
  timeoutMs = 6000,
): Promise<string | null> {
  const src = h.latest;
  if (!src) return null;
  try {
    const get = async (url: string) => {
      const res = await fetchFn(url, {
        signal: AbortSignal.timeout(timeoutMs),
        headers: { accept: 'application/json', 'user-agent': 'shipwright-desktop' },
      });
      if (!res.ok) return null;
      // biome-ignore lint/suspicious/noExplicitAny: registry JSON, checked field by field
      return (await res.json()) as Record<string, any>;
    };
    if (src.npm) {
      const d = await get(`https://registry.npmjs.org/${src.npm.replace('/', '%2F')}/latest`);
      return typeof d?.version === 'string' ? d.version : null;
    }
    if (src.pypi) {
      const d = await get(`https://pypi.org/pypi/${src.pypi}/json`);
      return typeof d?.info?.version === 'string' ? d.info.version : null;
    }
    if (src.github) {
      const d = await get(`https://api.github.com/repos/${src.github}/releases/latest`);
      return typeof d?.tag_name === 'string' ? d.tag_name.replace(/^v/, '') : null;
    }
  } catch {
    return null;
  }
  return null;
}

/* ---------- login folders ---------- */

export const expandHome = (p: string, home = homedir()): string => p.replace(/^~(?=\/|$)/, home);

/** This machine's own login folder for a harness (Codex honours CODEX_HOME). */
export function machineDirOf(provider: Provider, home = homedir()): string | null {
  if (provider === 'codex') return process.env.CODEX_HOME || join(home, '.codex');
  const h = harnessOfProvider(provider);
  return h?.signIn ? expandHome(h.signIn.machineDir, home) : null;
}

/** File (or folder) in a login folder that shows it is signed in. */
export function credentialPath(kind: AccountKind, dir: string): string | null {
  const h = harnessOfProvider(providerOf(kind));
  if (!h?.signIn?.credential) return null;
  return join(dir, h.signIn.credential);
}

/** mtime of the login's credential, or 0 when it is not signed in. A folder credential must not be empty. */
export function credentialStamp(kind: AccountKind, dir: string | null): number {
  if (!dir) return 0;
  const p = credentialPath(kind, dir);
  if (!p) return 0;
  try {
    const st = statSync(p);
    if (st.isDirectory()) {
      const names = readdirSync(p);
      if (!names.length) return 0;
      return Math.max(st.mtimeMs, ...names.map((n) => statSync(join(p, n)).mtimeMs));
    }
    return st.mtimeMs;
  } catch {
    return 0;
  }
}

export const isSignedIn = (kind: AccountKind, dir: string | null): boolean => credentialStamp(kind, dir) > 0;

/** Env var that points the harness's login command at a login folder (same rule as sessions' loginEnv). */
export function loginEnvVar(provider: Provider, dir: string): [string, string] | null {
  switch (provider) {
    case 'claude':
      return ['CLAUDE_CONFIG_DIR', dir];
    case 'codex':
      return ['CODEX_HOME', dir];
    case 'gemini':
      return ['GEMINI_CLI_HOME', dir.replace(/\/\.gemini\/?$/, '')];
    case 'opencode':
      return ['XDG_DATA_HOME', dir.replace(/\/opencode\/?$/, '')];
    case 'kimi':
      return ['KIMI_CODE_HOME', dir];
    default:
      return null;
  }
}

/* ---------- install / update runs ---------- */

export interface InstallRun {
  command: string;
  output: string;
  running: boolean;
  code: number | null;
}

const runs = new Map<string, InstallRun & { child?: ChildProcessWithoutNullStreams }>();

/** Runs a confirmed install/update command in a login shell; output is kept for the dialog. */
export function startInstall(id: string, command: string, env: NodeJS.ProcessEnv = process.env): InstallRun {
  runs.get(id)?.child?.kill();
  const child = spawn('bash', ['-lc', command], { env, stdio: ['pipe', 'pipe', 'pipe'] });
  const run: InstallRun & { child?: ChildProcessWithoutNullStreams } = {
    command,
    output: '',
    running: true,
    code: null,
    child,
  };
  runs.set(id, run);
  child.stdin.end();
  const add = (b: Buffer) => {
    run.output = (run.output + b.toString()).slice(-12_000);
  };
  child.stdout.on('data', add);
  child.stderr.on('data', add);
  child.on('error', (e) => {
    run.output += `\n${e.message}`;
    run.running = false;
    run.code = -1;
  });
  child.on('exit', (code) => {
    run.running = false;
    run.code = code ?? -1;
    run.child = undefined;
  });
  return { command, output: '', running: true, code: null };
}

export function installStatus(id: string): InstallRun | null {
  const r = runs.get(id);
  return r ? { command: r.command, output: r.output, running: r.running, code: r.code } : null;
}

export const exists = existsSync;
