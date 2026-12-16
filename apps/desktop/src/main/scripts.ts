/**
 * Script steps: shell commands the pipeline runs itself, with no agent and no tokens (analyze, test, format,
 * secret and dependency scanners). Output streams to `.shipwright/logs/<step>.log`; the tail of a failure is fed
 * to the next fix attempt. A command whose tool is not installed is skipped with a reason, never failed.
 */
import { spawn } from 'node:child_process';
import { createWriteStream, existsSync, mkdirSync, readFileSync, statSync } from 'node:fs';
import { setPriority } from 'node:os';
import { dirname, join } from 'node:path';
import type { AppStack } from '@shipwright/library';

export interface Command {
  /** Shown in logs and notes, e.g. `flutter analyze`. */
  label: string;
  bin: string;
  args: string[];
  /** Skip (not fail) when this file is missing in the folder, e.g. pubspec.yaml. */
  needs?: string;
  /** ...and that file must contain this text (e.g. build_runner in pubspec.yaml). */
  needsText?: string;
  /** Folders appended to args when they exist (none: skipped), so generated ones such as build/ are never touched. */
  dirs?: string[];
}

/** What `check:*` runs per stack. Flutter is wired; the others are ready for when those stacks are built. */
export const CHECKS: Record<'flutter' | 'expo' | 'web', Command[]> = {
  flutter: [
    { label: 'flutter pub get', bin: 'flutter', args: ['pub', 'get'], needs: 'pubspec.yaml' },
    {
      label: 'dart run build_runner build',
      bin: 'dart',
      args: ['run', 'build_runner', 'build', '--delete-conflicting-outputs'],
      needs: 'pubspec.yaml',
      needsText: 'build_runner',
    },
    {
      label: 'dart format --set-exit-if-changed',
      bin: 'dart',
      args: ['format', '--set-exit-if-changed'],
      // The app's own sources only: `.` also formats build/ (Flutter's generated test runners) and fails on them.
      dirs: ['lib', 'test', 'integration_test', 'bin', 'tool'],
    },
    { label: 'flutter analyze', bin: 'flutter', args: ['analyze'], needs: 'pubspec.yaml' },
    { label: 'flutter test', bin: 'flutter', args: ['test'], needs: 'test' },
  ],
  expo: [
    { label: 'bun install', bin: 'bun', args: ['install'], needs: 'package.json' },
    { label: 'bunx tsc --noEmit', bin: 'bunx', args: ['tsc', '--noEmit'], needs: 'tsconfig.json' },
    { label: 'bunx expo lint', bin: 'bunx', args: ['expo', 'lint'], needs: 'package.json' },
    { label: 'bunx jest --ci', bin: 'bunx', args: ['jest', '--ci'], needs: 'package.json' },
  ],
  web: [
    { label: 'bun install', bin: 'bun', args: ['install'], needs: 'package.json' },
    { label: 'bunx tsc --noEmit', bin: 'bunx', args: ['tsc', '--noEmit'], needs: 'tsconfig.json' },
    { label: 'bun run lint', bin: 'bun', args: ['run', 'lint'], needs: 'package.json' },
    { label: 'bun run test', bin: 'bun', args: ['run', 'test'], needs: 'package.json' },
  ],
};

/** Security scanners run before the security agent; findings are input for it, not a failure of the build. */
export const SCANS: Record<'secrets' | 'deps', Command[]> = {
  secrets: [
    {
      label: 'gitleaks detect',
      bin: 'gitleaks',
      args: ['detect', '--no-banner', '--redact', '--source', '.', '--report-path', '.shipwright/logs/gitleaks.json'],
    },
  ],
  deps: [{ label: 'osv-scanner', bin: 'osv-scanner', args: ['--recursive', '.'] }],
};

export const stackKey = (s: Pick<AppStack, 'mobile' | 'web'>): keyof typeof CHECKS =>
  s.mobile === 'flutter' ? 'flutter' : s.mobile === 'react-native' ? 'expo' : 'web';

export interface ScriptResult {
  status: 'passed' | 'failed' | 'skipped';
  /** Why it was skipped, or which command failed. */
  reason: string | null;
  /** Last lines of output (the failing command's), for the next fix attempt. */
  output: string;
  /** Log file, relative to the folder it ran in. */
  log: string;
  ms: number;
}

const TAIL = 6000;

/** A file's text, '' for a folder, null when missing: the default `read` for runScript. */
export const readOrNull = (path: string): string | null => {
  try {
    if (!existsSync(path)) return null;
    return statSync(path).isDirectory() ? '' : readFileSync(path, 'utf8');
  } catch {
    return null;
  }
};

/**
 * Runs the commands in order in `cwd`, stopping at the first failure. A missing tool skips the whole script
 * (nothing can be checked without it); a missing `needs` file skips just that command.
 */
export function runScript(input: {
  cwd: string;
  name: string;
  commands: Command[];
  resolveBin: (name: string) => string | null;
  env?: NodeJS.ProcessEnv;
  timeoutMs?: number;
  /** Contents of a file, or null when it is missing. */
  read: (path: string) => string | null;
}): Promise<ScriptResult> {
  const started = Date.now();
  const log = `.shipwright/logs/${input.name.replace(/[^\w.-]+/g, '_')}.log`;
  const abs = join(input.cwd, log);
  mkdirSync(dirname(abs), { recursive: true });
  const out = createWriteStream(abs, { flags: 'w' });
  const write = (s: string) => out.write(s);
  const finish = (r: Omit<ScriptResult, 'log' | 'ms'>): Promise<ScriptResult> =>
    new Promise((res) => out.end(() => res({ ...r, log, ms: Date.now() - started })));

  const missing = input.commands.filter((c) => !input.resolveBin(c.bin)).map((c) => c.bin);
  if (input.commands.length && missing.length) {
    const reason = `${[...new Set(missing)].join(', ')} not installed`;
    write(`skipped: ${reason}\n`);
    return finish({ status: 'skipped', reason, output: '' });
  }
  const run = async (): Promise<ScriptResult> => {
    let ran = 0;
    for (const c of input.commands) {
      const need = c.needs ? input.read(join(input.cwd, c.needs)) : '';
      if (need === null || (c.needsText && !need.includes(c.needsText))) {
        write(`$ ${c.label}\nskipped: no ${c.needs}${c.needsText ? ` with ${c.needsText}` : ''}\n\n`);
        continue;
      }
      const dirs = (c.dirs ?? []).filter((d) => existsSync(join(input.cwd, d)));
      if (c.dirs && !dirs.length) {
        write(`$ ${c.label}\nskipped: none of ${c.dirs.join(', ')}\n\n`);
        continue;
      }
      ran++;
      const args = [...c.args, ...dirs];
      write(`$ ${c.label}${dirs.length ? ` ${dirs.join(' ')}` : ''}\n`);
      const r = await exec(input.resolveBin(c.bin) ?? c.bin, args, input.cwd, input.env, input.timeoutMs, write);
      write(`\n[exit ${r.code}${r.timedOut ? ', timed out' : ''}]\n\n`);
      if (r.code !== 0)
        return finish({
          status: 'failed',
          reason: `${c.label} failed${r.timedOut ? ' (timed out)' : ` (exit ${r.code})`}`,
          output: `$ ${c.label}\n${r.tail}`,
        });
    }
    if (!ran) return finish({ status: 'skipped', reason: 'nothing to check yet', output: '' });
    return finish({ status: 'passed', reason: null, output: '' });
  };
  return run();
}

function exec(
  bin: string,
  args: string[],
  cwd: string,
  env: NodeJS.ProcessEnv | undefined,
  timeoutMs = 20 * 60_000,
  write: (s: string) => void,
): Promise<{ code: number; tail: string; timedOut: boolean }> {
  return new Promise((resolve) => {
    let tail = '';
    let timedOut = false;
    const add = (b: Buffer | string) => {
      const s = b.toString();
      write(s);
      tail = (tail + s).slice(-TAIL);
    };
    let child: ReturnType<typeof spawn>;
    try {
      child = spawn(bin, args, { cwd, env: env ?? process.env, stdio: ['ignore', 'pipe', 'pipe'] });
      // Checks and builds (flutter, gradle) run at low CPU priority so the machine stays responsive.
      if (child.pid)
        try {
          setPriority(child.pid, 10);
        } catch {
          /* normal priority */
        }
    } catch (e) {
      resolve({ code: 127, tail: (e as Error).message, timedOut: false });
      return;
    }
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill('SIGKILL');
    }, timeoutMs);
    timer.unref?.();
    child.stdout?.on('data', add);
    child.stderr?.on('data', add);
    child.on('error', (e) => {
      clearTimeout(timer);
      resolve({ code: 127, tail: `${tail}\n${e.message}`.slice(-TAIL), timedOut });
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      resolve({ code: code ?? 1, tail, timedOut });
    });
  });
}
