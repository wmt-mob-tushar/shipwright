import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DEFAULT_STACK } from '@shipwright/library';
import { describe, expect, it } from 'vitest';
import { DEPENDENCIES_MD, machineCheck, type Runner, readPackages, toolchainFor } from './toolchain';

const fakeRunner = (have: Set<string>, installs: Record<string, string>) => {
  const ran: string[] = [];
  const r: Runner = {
    resolveBin: (n) => (have.has(n) ? `/usr/bin/${n}` : null),
    run: async (argv) => {
      ran.push(argv.join(' '));
      const made = installs[argv.join(' ')];
      if (made) have.add(made);
      return { code: made ? 0 : 1, out: argv[0]?.startsWith('/') ? 'v 1.2.3' : 'nope' };
    },
  };
  return { r, ran };
};

const PUB = `name: stillpoint
dependencies:
  flutter:
    sdk: flutter
  flutter_riverpod: ^3.0.0
  go_router: ^16.0.0
dev_dependencies:
  flutter_test:
    sdk: flutter
  build_runner: ^2.4.0
flutter:
  uses-material-design: true
`;

describe('machine check', () => {
  it('a Flutter stack needs flutter and java; JS-only tools are not asked for', () => {
    const t = toolchainFor({ ...DEFAULT_STACK, mobile: 'flutter' }).map((x) => x.bin);
    expect(t).toEqual(expect.arrayContaining(['git', 'flutter', 'java', 'gitleaks']));
  });

  it('reads pubspec packages, installs password-free tools, and reports what was added', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'sw-mc-'));
    writeFileSync(join(dir, 'pubspec.yaml'), PUB);
    expect(readPackages(dir)).toEqual({
      manager: 'pub',
      deps: ['flutter_riverpod', 'go_router'],
      devDeps: ['build_runner'],
    });
    const have = new Set(['git', 'flutter', 'java', 'bun']);
    const { r, ran } = fakeRunner(have, { 'bun add -g @colbymchenry/codegraph': 'codegraph' });
    const stack = { ...DEFAULT_STACK, mobile: 'flutter' as const };
    const first = await machineCheck(dir, { name: 'Stillpoint', stack, install: true, runner: r });
    expect(first.tools.find((t) => t.bin === 'codegraph')?.state).toBe('installed');
    expect(first.tools.find((t) => t.bin === 'gitleaks')?.state).toBe('missing'); // no go here
    expect(ran.some((c) => c.startsWith('sudo'))).toBe(false);
    let md = readFileSync(join(dir, DEPENDENCIES_MD), 'utf8');
    expect(md).toContain('installed by Shipwright');
    expect(md).toContain('First check');
    writeFileSync(
      join(dir, 'pubspec.yaml'),
      PUB.replace('  go_router: ^16.0.0\n', '  go_router: ^16.0.0\n  purchases_flutter: ^9.0.0\n'),
    );
    const second = await machineCheck(dir, { name: 'Stillpoint', stack, install: false, runner: r });
    expect(second.added).toEqual(['purchases_flutter']);
    md = readFileSync(join(dir, DEPENDENCIES_MD), 'utf8');
    expect(md).toContain('1 added (purchases_flutter)');
  });
});
