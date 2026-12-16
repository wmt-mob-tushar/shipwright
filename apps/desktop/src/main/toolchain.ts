/**
 * Machine check (a zero-token step at the start of Plan and Build): what this app's stack needs on this machine to
 * build, test and ship, what is there (with versions), what Shipwright installed by itself, and the app's own package
 * dependencies, with what was added since the last check. Writes docs/12-dependencies.md.
 *
 * It installs only what needs no password: global packages through bun or npm, Go tools through `go install`.
 * Anything that needs sudo is listed with its command for you. It never blocks the phase: a missing required tool is
 * reported here and handled where it is used (the doctor tells the agent, or opens one Needs-you item).
 */
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { cpus, freemem, loadavg, totalmem } from 'node:os';
import { dirname, join } from 'node:path';
import type { AppStack } from '@shipwright/library';

export const DEPENDENCIES_MD = 'docs/12-dependencies.md';
const SNAPSHOT = '.shipwright/deps.json';

export interface ToolDef {
  name: string;
  bin: string;
  why: string;
  required: boolean;
  versionArgs: string[];
  /** What to run yourself when it can't be installed here (shown in the report). */
  manual: string;
  /** A password-free install: the program it needs, and the argv. Tried in order. */
  auto?: { needs: string; argv: string[] }[];
}

const viaJs = (pkg: string): ToolDef['auto'] => [
  { needs: 'bun', argv: ['bun', 'add', '-g', pkg] },
  { needs: 'npm', argv: ['npm', 'i', '-g', pkg] },
];

/** The tools this stack needs, in the order they matter. */
export function toolchainFor(stack: AppStack, opts: { android?: boolean } = {}): ToolDef[] {
  const android = opts.android !== false;
  const flutter = stack.mobile === 'flutter';
  const js = stack.mobile === 'react-native' || stack.backend === 'node' || !!stack.web;
  const out: ToolDef[] = [
    {
      name: 'git',
      bin: 'git',
      why: 'commits, module worktrees and merges',
      required: true,
      versionArgs: ['--version'],
      manual: 'sudo apt install git',
    },
  ];
  if (flutter)
    out.push({
      name: 'Flutter',
      bin: 'flutter',
      why: 'build, analyze and test the app',
      required: true,
      versionArgs: ['--version'],
      manual: 'sudo snap install flutter --classic',
    });
  if (js)
    out.push({
      name: 'Node.js',
      bin: 'node',
      why: 'the JavaScript toolchain (React Native, Node backend, web)',
      required: true,
      versionArgs: ['--version'],
      manual: 'nvm install --lts',
    });
  if (android && (flutter || stack.mobile === 'react-native'))
    out.push(
      {
        name: 'Java (JDK 17)',
        bin: 'java',
        why: 'Gradle builds of the Android app',
        required: true,
        versionArgs: ['-version'],
        manual: 'sudo apt install openjdk-17-jdk',
      },
      {
        name: 'adb',
        bin: 'adb',
        why: 'device QA on a phone or emulator',
        required: false,
        versionArgs: ['version'],
        manual: 'sudo apt install adb   # or Android Studio › SDK Manager › Platform-Tools',
      },
    );
  out.push(
    {
      name: 'Python 3',
      bin: 'python3',
      why: 'small helper scripts agents write',
      required: false,
      versionArgs: ['--version'],
      manual: 'sudo apt install python3',
    },
    {
      name: 'gitleaks',
      bin: 'gitleaks',
      why: 'secret scan in the security review',
      required: false,
      versionArgs: ['version'],
      manual: 'go install github.com/zricethezav/gitleaks/v8@latest',
      auto: [{ needs: 'go', argv: ['go', 'install', 'github.com/zricethezav/gitleaks/v8@latest'] }],
    },
    {
      name: 'osv-scanner',
      bin: 'osv-scanner',
      why: 'known-vulnerability scan of the dependencies',
      required: false,
      versionArgs: ['--version'],
      manual: 'go install github.com/google/osv-scanner/v2/cmd/osv-scanner@latest',
      auto: [{ needs: 'go', argv: ['go', 'install', 'github.com/google/osv-scanner/v2/cmd/osv-scanner@latest'] }],
    },
    {
      name: 'Firebase CLI',
      bin: 'firebase',
      why: 'App Distribution in Release',
      required: false,
      versionArgs: ['--version'],
      manual: 'npm i -g firebase-tools',
      auto: viaJs('firebase-tools'),
    },
    {
      name: 'CodeGraph',
      bin: 'codegraph',
      why: 'code map for agents (fewer files read, fewer tokens)',
      required: false,
      versionArgs: ['--version'],
      manual: 'npm i -g @colbymchenry/codegraph',
      auto: viaJs('@colbymchenry/codegraph'),
    },
  );
  return out;
}

export interface ToolStatus {
  name: string;
  bin: string;
  why: string;
  required: boolean;
  path: string | null;
  version: string | null;
  /** present · installed (by this check) · missing */
  state: 'present' | 'installed' | 'missing';
  /** The command for you when it is missing, or the one Shipwright ran. */
  command: string | null;
  error?: string;
}

export interface Runner {
  resolveBin: (name: string) => string | null;
  /** Runs argv; resolves with exit code and output (never rejects). */
  run: (argv: string[], opts: { timeoutMs: number }) => Promise<{ code: number | null; out: string }>;
}

export const realRunner = (resolveBin: (n: string) => string | null): Runner => ({
  resolveBin,
  run: (argv, opts) =>
    new Promise((done) => {
      const bin = resolveBin(argv[0] as string) ?? (argv[0] as string);
      let out = '';
      try {
        const child = spawn(bin, argv.slice(1), { env: process.env, stdio: ['ignore', 'pipe', 'pipe'] });
        const timer = setTimeout(() => child.kill('SIGTERM'), opts.timeoutMs);
        const add = (b: Buffer) => {
          if (out.length < 20_000) out += b.toString();
        };
        child.stdout.on('data', add);
        child.stderr.on('data', add);
        child.on('error', (e) => {
          clearTimeout(timer);
          done({ code: null, out: e.message });
        });
        child.on('close', (code) => {
          clearTimeout(timer);
          done({ code, out });
        });
      } catch (e) {
        done({ code: null, out: (e as Error).message });
      }
    }),
});

const versionOf = (out: string) => {
  const line = out.split('\n').find((l) => /\d+\.\d+/.test(l)) ?? '';
  return /\d+\.\d+(\.\d+)?/.exec(line)?.[0] ?? null;
};

/** Checks every tool; installs the missing ones that can be installed without a password (when `install`). */
export async function checkToolchain(
  tools: ToolDef[],
  runner: Runner,
  opts: { install: boolean },
): Promise<ToolStatus[]> {
  const out: ToolStatus[] = [];
  for (const t of tools) {
    let path = runner.resolveBin(t.bin);
    let state: ToolStatus['state'] = path ? 'present' : 'missing';
    let command: string | null = path ? null : t.manual;
    let error: string | undefined;
    if (!path && opts.install)
      for (const a of t.auto ?? []) {
        if (!runner.resolveBin(a.needs)) continue;
        const r = await runner.run(a.argv, { timeoutMs: 5 * 60_000 });
        path = runner.resolveBin(t.bin);
        command = a.argv.join(' ');
        if (r.code === 0 && path) {
          state = 'installed';
          break;
        }
        error = r.out.trim().split('\n').slice(-2).join(' ').slice(0, 300) || `exit ${r.code}`;
      }
    const version = path ? versionOf((await runner.run([path, ...t.versionArgs], { timeoutMs: 15_000 })).out) : null;
    out.push({ name: t.name, bin: t.bin, why: t.why, required: t.required, path, version, state, command, error });
  }
  return out;
}

// ---------------------------------------------------------------- the app's own packages

export interface Packages {
  manager: 'pub' | 'npm' | null;
  deps: string[];
  devDeps: string[];
}

/** Top-level package names from pubspec.yaml (dependencies, dev_dependencies) or package.json. */
export function readPackages(dir: string): Packages {
  const pub = join(dir, 'pubspec.yaml');
  if (existsSync(pub)) {
    const deps: string[] = [];
    const devDeps: string[] = [];
    let cur: string[] | null = null;
    for (const line of readFileSync(pub, 'utf8').split('\n')) {
      if (/^dependencies:\s*$/.test(line)) cur = deps;
      else if (/^dev_dependencies:\s*$/.test(line)) cur = devDeps;
      else if (/^\S/.test(line)) cur = null;
      else if (cur) {
        const m = /^ {2}([a-z0-9_]+):/.exec(line);
        if (m?.[1] && m[1] !== 'flutter' && m[1] !== 'flutter_test') cur.push(m[1]);
      }
    }
    return { manager: 'pub', deps: deps.sort(), devDeps: devDeps.sort() };
  }
  const pkg = join(dir, 'package.json');
  if (existsSync(pkg))
    try {
      const j = JSON.parse(readFileSync(pkg, 'utf8')) as Record<string, Record<string, string> | undefined>;
      return {
        manager: 'npm',
        deps: Object.keys(j.dependencies ?? {}).sort(),
        devDeps: Object.keys(j.devDependencies ?? {}).sort(),
      };
    } catch {
      /* unreadable package.json: no packages */
    }
  return { manager: null, deps: [], devDeps: [] };
}

// ---------------------------------------------------------------- the machine

export interface MachineLoad {
  cores: number;
  load1: number;
  /** load1 per core. */
  loadPerCore: number;
  totalMb: number;
  /** Memory available to new programs (MemAvailable on Linux; free memory elsewhere). */
  availableMb: number;
}

export function machineLoad(): MachineLoad {
  const cores = cpus().length || 1;
  const load1 = loadavg()[0] ?? 0;
  let availableMb = Math.round(freemem() / 1048576);
  try {
    const m = /MemAvailable:\s+(\d+) kB/.exec(readFileSync('/proc/meminfo', 'utf8'));
    if (m?.[1]) availableMb = Math.round(Number(m[1]) / 1024);
  } catch {
    /* not Linux */
  }
  return {
    cores,
    load1: Math.round(load1 * 100) / 100,
    loadPerCore: Math.round((load1 / cores) * 100) / 100,
    totalMb: Math.round(totalmem() / 1048576),
    availableMb,
  };
}

// ---------------------------------------------------------------- the report

export interface MachineReport {
  at: string;
  tools: ToolStatus[];
  packages: Packages;
  added: string[];
  removed: string[];
  machine: MachineLoad;
}

/** Runs the check for one app folder and writes docs/12-dependencies.md and the package snapshot. */
export async function machineCheck(
  dir: string,
  input: { name: string; stack: AppStack; android?: boolean; install: boolean; runner: Runner; now?: Date },
): Promise<MachineReport> {
  const tools = await checkToolchain(toolchainFor(input.stack, { android: input.android }), input.runner, {
    install: input.install,
  });
  const packages = readPackages(dir);
  const all = [...packages.deps, ...packages.devDeps.map((d) => `${d} (dev)`)];
  let before: string[] | null = null;
  try {
    before = JSON.parse(readFileSync(join(dir, SNAPSHOT), 'utf8')).packages as string[];
  } catch {
    before = null;
  }
  const added = before ? all.filter((p) => !before.includes(p)) : [];
  const removed = before ? before.filter((p) => !all.includes(p)) : [];
  const report: MachineReport = {
    at: (input.now ?? new Date()).toISOString(),
    tools,
    packages,
    added,
    removed,
    machine: machineLoad(),
  };
  mkdirSync(dirname(join(dir, SNAPSHOT)), { recursive: true });
  writeFileSync(join(dir, SNAPSHOT), JSON.stringify({ at: report.at, packages: all }, null, 1));
  mkdirSync(dirname(join(dir, DEPENDENCIES_MD)), { recursive: true });
  writeFileSync(join(dir, DEPENDENCIES_MD), dependenciesMarkdown(input.name, report, before === null));
  return report;
}

export function dependenciesMarkdown(name: string, r: MachineReport, first: boolean): string {
  const row = (t: ToolStatus) =>
    `| ${t.name}${t.required ? '' : ' (optional)'} | ${t.why} | ${
      t.state === 'present'
        ? `✓ ${t.version ?? 'installed'}`
        : t.state === 'installed'
          ? `✓ ${t.version ?? ''} · installed by Shipwright`
          : `✗ missing${t.error ? ` (install failed: ${t.error})` : ''}`
    } | ${t.state === 'present' ? '' : `\`${t.command ?? ''}\``} |`;
  const missing = r.tools.filter((t) => t.state === 'missing');
  const installed = r.tools.filter((t) => t.state === 'installed');
  const pk = r.packages;
  const m = r.machine;
  return `---
status: done
owner: machine-check
updated: ${r.at}
---
# ${name} · dependencies

Written by the machine check (no tokens) at the start of Plan and Build.

## Summary

- Toolchain: ${r.tools.length - missing.length} of ${r.tools.length} ready${installed.length ? `, ${installed.length} installed by Shipwright this run (${installed.map((t) => t.name).join(', ')})` : ''}${missing.length ? `; missing: ${missing.map((t) => `${t.name}${t.required ? ' (required)' : ''}`).join(', ')}` : ''}.
- App packages: ${pk.manager ? `${pk.deps.length} dependencies and ${pk.devDeps.length} dev dependencies (${pk.manager === 'pub' ? 'pubspec.yaml' : 'package.json'})` : 'no pubspec.yaml or package.json yet'}.
- ${first ? 'First check: later checks list what was added or removed since this one.' : `Since the last check: ${r.added.length} added${r.added.length ? ` (${r.added.join(', ')})` : ''}, ${r.removed.length} removed${r.removed.length ? ` (${r.removed.join(', ')})` : ''}.`}
- Machine: ${m.cores} cores, load ${m.load1} (${m.loadPerCore} per core), ${Math.round(m.availableMb / 1024)} GB of ${Math.round(m.totalMb / 1024)} GB memory free. Agents and scripts run at low CPU priority, and new steps wait while the machine is overloaded.

## Toolchain

| Tool | Needed for | Status | Command |
|---|---|---|---|
${r.tools.map(row).join('\n')}

Shipwright installs only what needs no password (bun, npm or go). Run the commands above yourself for the rest.

## App packages

${pk.manager ? `### Dependencies (${pk.deps.length})\n\n${pk.deps.map((d) => `- ${d}`).join('\n') || '- none'}\n\n### Dev dependencies (${pk.devDeps.length})\n\n${pk.devDeps.map((d) => `- ${d}`).join('\n') || '- none'}` : 'None yet: the foundation step creates the project.'}
`;
}
