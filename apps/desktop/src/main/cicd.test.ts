import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Store } from '@shipwright/store';
import { describe, expect, it } from 'vitest';
import {
  CI_FILES,
  CI_SECRETS,
  type CiInput,
  ciFiles,
  createCi,
  ghRunList,
  ghVariableSet,
  ghWorkflowRun,
  iosCronOf,
  packageIdOf,
  parseRuns,
  validCron,
  withIosSchedule,
  writeCiFiles,
} from './cicd';
import type { Runner } from './github';

const input = (o: Partial<CiInput> = {}): CiInput => ({
  name: 'LeafCheck',
  kind: 'flutter',
  packageId: 'com.acme.leafcheck',
  bundleId: 'com.acme.leafcheck',
  branches: { development: 'develop', release: 'release/' },
  ...o,
});

describe('CI files', () => {
  it('Fastfile has working Android lanes and the iOS lanes as a macOS template', () => {
    for (const kind of ['flutter', 'expo', 'native'] as const) {
      const f = ciFiles(input({ kind }))[CI_FILES.fastfile] as string;
      for (const lane of ['lane :test', 'lane :build', 'lane :firebase', 'lane :internal', 'lane :certs', 'lane :beta'])
        expect(f).toContain(lane);
      expect(f).toContain('platform :android do');
      expect(f).toContain('platform :ios do');
      expect(f).toMatch(/needs macOS/);
      expect(f).toContain('match(type: "appstore", readonly: true)');
      expect(f).toContain('upload_to_testflight');
      expect(f).toContain('build_app(');
      expect(f).toContain('firebase_app_distribution(');
      expect(f).toContain('upload_to_play_store(');
    }
    expect(ciFiles(input())[CI_FILES.fastfile]).toContain('sh("flutter", "build", "appbundle", "--release")');
    expect(ciFiles(input())[CI_FILES.appfile]).toContain('com.acme.leafcheck');
  });

  it('android.yml builds on develop and release/*, by hand, and gates distribution on repo secrets', () => {
    const y = ciFiles(input())[CI_FILES.android] as string;
    expect(y).toContain("branches: [develop, 'release/**']");
    expect(y).toContain('workflow_dispatch:');
    expect(y).toContain('bundle exec fastlane android test');
    expect(y).toContain('actions/upload-artifact@v4');
    expect(y).toMatch(
      /distribute:\n\s+needs: \[build, secrets\]\n\s+if: \$\{\{ needs\.secrets\.outputs\.firebase == 'true'/,
    );
  });

  it('ios.yml runs on macOS, by hand or on an optional schedule, and is off until IOS_ENABLED', () => {
    const y = ciFiles(input())[CI_FILES.ios] as string;
    expect(y).toContain('runs-on: macos-latest');
    expect(y).toContain('workflow_dispatch:');
    expect(y).toContain("if: ${{ vars.IOS_ENABLED == 'true' }}");
    expect(y).not.toContain('schedule:\n');
    expect(iosCronOf(y)).toBeNull();
    const scheduled = ciFiles(input({ iosCron: '0 3 * * 1' }))[CI_FILES.ios] as string;
    expect(iosCronOf(scheduled)).toBe('0 3 * * 1');
    expect(scheduled).toContain('bundle exec fastlane ios build');
  });

  it('no file holds a secret value: only secrets.<NAME> references and names', () => {
    const all = Object.values(ciFiles(input())).join('\n');
    const names: string[] = [...CI_SECRETS.android, ...CI_SECRETS.ios].map((s) => s.name);
    for (const m of all.matchAll(/secrets\.([A-Z0-9_]+)/g)) expect(names).toContain(m[1]);
    // Nothing that looks like a key, token or password value.
    expect(all).not.toMatch(
      /-----BEGIN|AIza[0-9A-Za-z_-]{20}|ghp_[0-9A-Za-z]{20}|"private_key"|password\s*[:=]\s*["'][^"'$]/i,
    );
    expect(ciFiles(input())[CI_FILES.doc]).toContain('Nothing in this repo holds a secret value');
  });

  it('writes the files, keeps one you edited by hand, and keeps the iOS schedule on refresh', () => {
    const dir = mkdtempSync(join(tmpdir(), 'ci-'));
    const first = writeCiFiles(dir, input());
    expect(first.written).toContain(CI_FILES.fastfile);
    expect(first.written).toContain(CI_FILES.doc);
    writeFileSync(join(dir, CI_FILES.appfile), 'package_name("mine")\n');
    const ios = join(dir, CI_FILES.ios);
    writeFileSync(ios, withIosSchedule(readFileSync(ios, 'utf8'), '30 2 * * *'));
    const again = writeCiFiles(dir, input());
    expect(again.kept).toEqual([CI_FILES.appfile]);
    expect(again.written).toEqual([]);
    expect(iosCronOf(readFileSync(ios, 'utf8'))).toBe('30 2 * * *');
  });

  it('edits the iOS schedule and validates the cron', () => {
    const y = ciFiles(input())[CI_FILES.ios] as string;
    const on = withIosSchedule(y, '0 4 * * 1-5');
    expect(iosCronOf(on)).toBe('0 4 * * 1-5');
    expect(on).toContain('jobs:');
    expect(withIosSchedule(on, null)).toBe(y);
    expect(() => validCron('every day')).toThrow(/five-field/);
    expect(() => validCron("0 3 * * 1'\nrm")).toThrow();
  });

  it('reads the Android application id from Gradle', () => {
    const dir = mkdtempSync(join(tmpdir(), 'ci-pkg-'));
    expect(packageIdOf(dir, 'Leaf Check')).toBe('com.example.leafcheck');
    mkdirSync(join(dir, 'android', 'app'), { recursive: true });
    writeFileSync(
      join(dir, 'android/app/build.gradle.kts'),
      'android { defaultConfig { applicationId = "com.acme.leaf" } }',
    );
    expect(packageIdOf(dir, 'Leaf Check')).toBe('com.acme.leaf');
  });
});

describe('gh commands', () => {
  it('builds read-only listings and the explicit writes', () => {
    expect(ghRunList('acme/leaf')).toEqual([
      'run',
      'list',
      '-R',
      'acme/leaf',
      '--limit',
      '8',
      '--json',
      'databaseId,workflowName,displayTitle,status,conclusion,headBranch,event,createdAt,url',
    ]);
    expect(ghWorkflowRun('acme/leaf', 'android', 'develop')).toEqual([
      'workflow',
      'run',
      'android.yml',
      '-R',
      'acme/leaf',
      '--ref',
      'develop',
    ]);
    expect(ghVariableSet('acme/leaf', 'IOS_ENABLED', 'true')).toEqual([
      'variable',
      'set',
      'IOS_ENABLED',
      '--body',
      'true',
      '-R',
      'acme/leaf',
    ]);
    expect(
      parseRuns('[{"databaseId": 9, "workflowName": "Android", "status": "completed", "conclusion": "success"}]')[0],
    ).toMatchObject({
      id: 9,
      workflow: 'Android',
      conclusion: 'success',
    });
    expect(parseRuns('nope')).toEqual([]);
  });
});

/** A store with one connected app, one on hold and one with no repo; gh is a fake that records every call. */
function setup(o: { runs?: string; vars?: string } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'ci-svc-'));
  const store = new Store(join(root, 'db.sqlite'));
  const mk = (name: string) => {
    const path = join(root, name);
    mkdirSync(join(path, 'docs'), { recursive: true });
    mkdirSync(join(path, '.git'), { recursive: true }); // commits go through the fake below
    const a = store.registerApp({ name, path });
    store.setSetting(`app.${a.id}.stack`, {
      mobile: 'flutter',
      backend: 'supabase',
      web: null,
      flutterState: 'riverpod',
    });
    return a;
  };
  const leaf = mk('LeafCheck');
  const held = mk('LeafDoc');
  const bare = mk('Bare');
  for (const a of [leaf, held])
    store.setSetting(`app.${a.id}.github`, {
      owner: 'acme',
      name: a.name.toLowerCase(),
      fullName: `acme/${a.name.toLowerCase()}`,
      url: `https://github.com/acme/${a.name.toLowerCase()}`,
      created: true,
    });
  store.setSetting(`app.${held.id}.hold`, true);
  const calls: string[][] = [];
  const run: Runner = async (bin, args) => {
    calls.push([bin, ...args]);
    if (args[0] === 'run' && args[1] === 'list')
      return {
        code: 0,
        stdout:
          o.runs ??
          '[{"databaseId":1,"workflowName":"Android","status":"completed","conclusion":"success","headBranch":"develop","event":"push","createdAt":"2026-12-01T10:00:00Z","url":"https://github.com/acme/leafcheck/actions/runs/1"}]',
        stderr: '',
      };
    if (args[0] === 'variable' && args[1] === 'list') return { code: 0, stdout: o.vars ?? '[]', stderr: '' };
    return { code: 0, stdout: '', stderr: '' };
  };
  const commits: string[][] = [];
  const ci = createCi({
    store,
    run,
    mac: () => false,
    commit: (_cwd, paths) => {
      commits.push(paths);
      return 'abc1234def';
    },
  });
  return { store, ci, calls, commits, leaf, held, bare };
}

describe('CI service', () => {
  it('status lists files and the last runs of a connected repo, read only', async () => {
    const t = setup();
    const before = await t.ci.status(t.leaf.id);
    expect(before.ready).toBe(false);
    expect(before.iosEnabled).toBe(false);
    expect(before.iosNote).toMatch(/iOS needs a Mac/);
    expect(before.runs?.[0]).toMatchObject({ workflow: 'Android', conclusion: 'success' });
    t.ci.generate(t.leaf.id);
    expect(t.commits[0]).toContain(CI_FILES.fastfile);
    const after = await t.ci.status(t.leaf.id);
    expect(after.ready).toBe(true);
    // Only read-only gh calls so far.
    expect(t.calls.every((c) => c[2] === 'list')).toBe(true);
  });

  it('never calls gh for a repo that is not connected or an app on hold', async () => {
    const t = setup();
    expect((await t.ci.status(t.bare.id)).runs).toBeNull();
    expect((await t.ci.status(t.held.id)).held).toBe(true);
    expect(t.calls).toEqual([]);
    expect(() => t.ci.generate(t.held.id)).toThrow(/on hold/);
    await expect(t.ci.runWorkflow(t.held.id, 'android')).rejects.toThrow(/on hold/);
    await expect(t.ci.enableIos(t.held.id)).rejects.toThrow(/on hold/);
    expect(() => t.ci.setSchedule(t.held.id, '0 3 * * 1')).toThrow(/on hold/);
    await expect(t.ci.runWorkflow(t.bare.id, 'android')).rejects.toThrow(/Connect the GitHub repo/);
    expect(t.calls).toEqual([]);
  });

  it('runs a workflow, and iOS only after it is enabled', async () => {
    const t = setup();
    await expect(t.ci.runWorkflow(t.leaf.id, 'android')).rejects.toThrow(/generate the CI files/);
    t.ci.generate(t.leaf.id);
    await t.ci.runWorkflow(t.leaf.id, 'android');
    expect(t.calls.at(-1)).toEqual([
      'gh',
      'workflow',
      'run',
      'android.yml',
      '-R',
      'acme/leafcheck',
      '--ref',
      'develop',
    ]);
    await expect(t.ci.runWorkflow(t.leaf.id, 'ios')).rejects.toThrow(/Enable iOS in CI/);
    await t.ci.enableIos(t.leaf.id);
    expect(t.calls.at(-1)).toEqual(['gh', 'variable', 'set', 'IOS_ENABLED', '--body', 'true', '-R', 'acme/leafcheck']);
    await t.ci.runWorkflow(t.leaf.id, 'ios');
    expect(t.calls.at(-1)?.[3]).toBe('ios.yml');
    // Every write is logged like the other GitHub commands.
    expect(t.store.events({ type: 'github.command' }).length).toBeGreaterThanOrEqual(3);
  });

  it('the repo variable wins over the local switch when gh can read it', async () => {
    const t = setup({ vars: '[{"name":"IOS_ENABLED","value":"true"}]' });
    expect((await t.ci.status(t.leaf.id)).iosEnabled).toBe(true);
  });

  it('edits the iOS schedule with a local commit', () => {
    const t = setup();
    t.ci.generate(t.leaf.id);
    expect(t.ci.setSchedule(t.leaf.id, '0 3 * * 1')).toEqual({ schedule: '0 3 * * 1', commit: 'abc1234def' });
    expect(t.commits.at(-1)).toEqual([CI_FILES.ios]);
    expect(t.ci.setSchedule(t.leaf.id, null).schedule).toBeNull();
  });
});
