import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { CHECKS, readOrNull, runScript, stackKey } from './scripts';

const sh = (name: string) => (name === 'sh' ? '/bin/sh' : null);

describe('script steps', () => {
  it('runs commands in order, logs them and passes', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'scr-'));
    const r = await runScript({
      cwd: dir,
      name: 'check_a',
      resolveBin: sh,
      read: readOrNull,
      commands: [
        { label: 'one', bin: 'sh', args: ['-c', 'echo first'] },
        { label: 'two', bin: 'sh', args: ['-c', 'echo second'] },
      ],
    });
    expect(r).toMatchObject({ status: 'passed', reason: null, log: '.shipwright/logs/check_a.log' });
    const log = readFileSync(join(dir, r.log), 'utf8');
    expect(log).toMatch(/\$ one\nfirst[\s\S]*\$ two\nsecond/);
  });

  it('stops at the first failure and keeps its output for the fix attempt', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'scr-'));
    const r = await runScript({
      cwd: dir,
      name: 'check_b',
      resolveBin: sh,
      read: readOrNull,
      commands: [
        { label: 'analyze', bin: 'sh', args: ['-c', 'echo "error: x is undefined" >&2; exit 3'] },
        { label: 'never', bin: 'sh', args: ['-c', 'echo never'] },
      ],
    });
    expect(r.status).toBe('failed');
    expect(r.reason).toBe('analyze failed (exit 3)');
    expect(r.output).toContain('error: x is undefined');
    expect(readFileSync(join(dir, r.log), 'utf8')).not.toContain('never');
  });

  it('is skipped, not failed, when a tool is not installed or there is nothing to check', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'scr-'));
    const missing = await runScript({
      cwd: dir,
      name: 's',
      resolveBin: () => null,
      read: readOrNull,
      commands: CHECKS.flutter,
    });
    expect(missing).toMatchObject({ status: 'skipped', reason: 'flutter, dart not installed' });
    const nothing = await runScript({
      cwd: dir,
      name: 't',
      resolveBin: sh,
      read: readOrNull,
      commands: [{ label: 'needs pubspec', bin: 'sh', args: ['-c', 'exit 1'], needs: 'pubspec.yaml' }],
    });
    expect(nothing).toMatchObject({ status: 'skipped', reason: 'nothing to check yet' });
  });

  it('skips a command whose file lacks the needed text (build_runner without the dependency)', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'scr-'));
    writeFileSync(join(dir, 'pubspec.yaml'), 'name: x\n');
    const r = await runScript({
      cwd: dir,
      name: 'u',
      resolveBin: sh,
      read: readOrNull,
      commands: [
        { label: 'gen', bin: 'sh', args: ['-c', 'exit 1'], needs: 'pubspec.yaml', needsText: 'build_runner' },
        { label: 'ok', bin: 'sh', args: ['-c', 'true'], needs: 'pubspec.yaml' },
      ],
    });
    expect(r.status).toBe('passed');
  });

  it('passes only the folders that exist (never build/), and skips when none do', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'scr-'));
    mkdirSync(join(dir, 'lib'));
    mkdirSync(join(dir, 'build'));
    const r = await runScript({
      cwd: dir,
      name: 'fmt',
      resolveBin: sh,
      read: readOrNull,
      commands: [
        { label: 'fmt', bin: 'sh', args: ['-c', 'echo "args: $*"', 'x'], dirs: ['lib', 'test'] },
        { label: 'none', bin: 'sh', args: ['-c', 'exit 1'], dirs: ['nope'] },
      ],
    });
    expect(r.status).toBe('passed');
    const log = readFileSync(join(dir, r.log), 'utf8');
    expect(log).toMatch(/\$ fmt lib\nargs: lib/);
    expect(log).toMatch(/skipped: none of nope/);
  });

  it('picks the command table by stack', () => {
    expect(stackKey({ mobile: 'flutter', web: null })).toBe('flutter');
    expect(stackKey({ mobile: 'react-native', web: null })).toBe('expo');
    expect(stackKey({ mobile: null, web: 'nextjs' })).toBe('web');
    expect(CHECKS.flutter.map((c) => c.label)).toEqual(
      expect.arrayContaining(['flutter analyze', 'flutter test', 'dart format --set-exit-if-changed']),
    );
    // Only the app's own folders: build/ holds Flutter's generated test runners, which `dart format .` fails on.
    expect(CHECKS.flutter.find((c) => c.bin === 'dart' && c.args[0] === 'format')?.dirs).toEqual([
      'lib',
      'test',
      'integration_test',
      'bin',
      'tool',
    ]);
  });
});
