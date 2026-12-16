import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { simulatedPhone } from './__fixtures__/phone';
import { Device } from './device';
import {
  acceptanceCriteria,
  openBugs,
  readFlows,
  readRuns,
  recordRun,
  saveTestCases,
  toRunFlows,
  writeBug,
  writeDeviceRun,
} from './docs';
import { flowReport, flowToYaml, parseFlow, runFlow } from './flow';

const SIGN_IN = `name: Sign in with email
appId: com.example.pantry
ac: [AC-auth-01, AC-auth-02]
---
# fresh start
- launchApp: { clearState: true }
- tapOn:
    desc: Email
- inputText: qa@example.com
- tapOn: "Sign in"
- assertVisible: "Welcome, Asha"
- assertNotVisible: text=Sign in
- swipe: up
`;

const tmp = () => mkdtempSync(join(tmpdir(), 'sw-device-'));

describe('flow files', () => {
  it('reads Maestro-style YAML and the same as JSON', () => {
    const f = parseFlow(SIGN_IN);
    expect(f).toMatchObject({
      name: 'Sign in with email',
      appId: 'com.example.pantry',
      ac: ['AC-auth-01', 'AC-auth-02'],
    });
    expect(f.steps.map((s) => s.cmd)).toEqual([
      'launchApp',
      'tapOn',
      'inputText',
      'tapOn',
      'assertVisible',
      'assertNotVisible',
      'swipe',
    ]);
    expect(f.steps[0]?.arg).toEqual({ clearState: true });
    expect(f.steps[1]?.arg).toEqual({ desc: 'Email' });
    const j = parseFlow(JSON.stringify({ name: 'J', ac: 'AC-x-01', steps: ['back', { tapOn: 'Go' }] }));
    expect(j).toMatchObject({ name: 'J', ac: ['AC-x-01'], steps: [{ cmd: 'back' }, { cmd: 'tapOn', arg: 'Go' }] });
    expect(parseFlow('- launchApp\n- back', 'bare').name).toBe('bare');
  });

  it('round-trips through YAML and rejects bad flows', () => {
    const f = parseFlow(SIGN_IN);
    expect(parseFlow(flowToYaml(f))).toEqual(f);
    expect(() => parseFlow('name: x\n---\n- fly: away')).toThrow(/unknown command "fly"/);
    expect(() => parseFlow('name: x\n---\n')).toThrow(/no steps/);
    expect(() => parseFlow('appId: not a pkg\n---\n- back')).toThrow(/package name/);
  });
});

describe('running flows', () => {
  it('runs every step in-process and passes', async () => {
    const phone = simulatedPhone();
    const d = new Device(phone.runner, { sleep: async () => undefined });
    const seen: string[] = [];
    const r = await runFlow(d, 'emulator-5554', parseFlow(SIGN_IN), {
      onStep: (s) => seen.push(`${s.i}${s.ok ? '✔' : '✖'}`),
    });
    expect(r).toMatchObject({ status: 'passed', failedAt: null, error: null });
    expect(seen).toEqual(['1✔', '2✔', '3✔', '4✔', '5✔', '6✔', '7✔']);
    expect(phone.state.launched).toEqual(['com.example.pantry']);
    expect(phone.state.typed).toEqual(['qa@example.com']);
    expect(phone.state.screen).toBe('home');
  });

  it('stops at the failing step with a screenshot and error logs', async () => {
    const dir = tmp();
    const phone = simulatedPhone();
    const d = new Device(phone.runner, { sleep: async () => undefined });
    const flow = parseFlow(
      'name: Broken\nappId: com.example.pantry\n---\n- launchApp\n- assertVisible: { text: Dashboard, timeout: 0 }\n- back',
    );
    const r = await runFlow(d, 'emulator-5554', flow, { shotsDir: join(dir, 'shots'), relativeTo: dir });
    expect(r).toMatchObject({ status: 'failed', failedAt: 2, screenshot: 'shots/broken-step2.png' });
    expect(r.error).toMatch(/text=Dashboard is not on screen/);
    expect(r.logs.join('\n')).toMatch(/pantry list was null/);
    expect(existsSync(join(dir, 'shots/broken-step2.png'))).toBe(true);
    expect(flowReport([r])).toContain('✖ Broken');
  });

  it('reports selectors it had to heal', async () => {
    const d = new Device(simulatedPhone().runner, { sleep: async () => undefined });
    const r = await runFlow(d, 'emulator-5554', parseFlow('- tapOn: "SIGN IN"'));
    expect(r.status).toBe('passed');
    expect(r.healed[0]).toMatch(/step 1: SIGN IN not found; used same text, any case/);
  });
});

describe('app folder docs', () => {
  it('reads flows and acceptance criteria, writes the device run table and run history', () => {
    const dir = tmp();
    mkdirSync(join(dir, 'docs/05-modules'), { recursive: true });
    mkdirSync(join(dir, 'docs/07-tests/flows'), { recursive: true });
    writeFileSync(join(dir, 'docs/05-modules/auth.md'), '- AC-auth-01 sign in\n- AC-auth-02 error\n- AC-auth-03 reset');
    writeFileSync(join(dir, 'docs/07-tests/flows/sign-in.yaml'), SIGN_IN);
    writeFileSync(join(dir, 'docs/07-tests/flows/bad.yaml'), 'name: x\n---\n- fly');
    expect(acceptanceCriteria(dir)).toEqual(['AC-auth-01', 'AC-auth-02', 'AC-auth-03']);
    const flows = readFlows(dir);
    expect(flows.map((f) => [f.file, !!f.flow, f.error])).toEqual([
      ['docs/07-tests/flows/bad.yaml', false, 'step 1: unknown command "fly"'],
      ['docs/07-tests/flows/sign-in.yaml', true, null],
    ]);
    const result = {
      name: 'Sign in with email',
      file: 'docs/07-tests/flows/sign-in.yaml',
      ac: ['AC-auth-01'],
      status: 'passed' as const,
      ms: 900,
      steps: [],
      failedAt: null,
      error: null,
      screenshot: null,
      logs: [],
      healed: [],
    };
    writeDeviceRun(dir, [result], 'Pixel 8', ['AC-auth-03']);
    const md = readFileSync(join(dir, 'docs/07-tests/device-run.md'), 'utf8');
    expect(md).toMatch(/^---\nstatus: done\nowner: qa-device\n---/);
    expect(md).toContain('| AC-auth-01 | Sign in with email (0 steps, docs/07-tests/flows/sign-in.yaml) | pass | — |');
    expect(md).toContain('| AC-auth-03 | no saved flow yet | blocked | — |');
    recordRun(dir, {
      at: '2026-12-10T09:00:00Z',
      source: 'lab',
      device: 'emulator-5554',
      model: 'Pixel 8',
      flows: toRunFlows([result]),
      bugs: [],
      ms: 900,
    });
    recordRun(dir, {
      at: '2026-12-10T10:00:00Z',
      source: 'pipeline',
      device: 'emulator-5554',
      model: 'Pixel 8',
      flows: [],
      bugs: [],
      ms: 5,
    });
    expect(readRuns(dir).map((r) => r.source)).toEqual(['pipeline', 'lab']);
  });

  it('writes bug files without overwriting and numbers test cases per module', () => {
    const dir = tmp();
    const bug = {
      title: 'Sign in button does nothing offline',
      module: 'auth',
      severity: 'high' as const,
      ac: 'AC-auth-02',
      steps: ['Turn on airplane mode', 'Tap Sign in'],
      expected: 'An offline message',
      actual: 'Nothing happens',
      evidence: ['.shipwright/device/shots/bug.png'],
      logs: ['E AndroidRuntime: boom'],
    };
    expect(writeBug(dir, bug)).toBe('docs/08-bugs/auth-sign-in-button-does-nothing-offline.md');
    expect(writeBug(dir, bug)).toBe('docs/08-bugs/auth-sign-in-button-does-nothing-offline-2.md');
    const md = readFileSync(join(dir, 'docs/08-bugs/auth-sign-in-button-does-nothing-offline.md'), 'utf8');
    expect(md).toMatch(/status: open\nmodule: auth\nseverity: high\nac: AC-auth-02/);
    expect(md).toContain('## Steps\n1. Turn on airplane mode\n2. Tap Sign in');
    expect(md).toContain('![.shipwright/device/shots/bug.png](../../.shipwright/device/shots/bug.png)');
    expect(openBugs(dir)).toHaveLength(2);

    const c = { title: 'Valid sign in', module: 'auth', steps: ['Open app'], expected: 'Home shows' };
    expect(saveTestCases(dir, [c, { ...c, title: 'Wrong password' }])).toEqual(['TC_AUTH_001', 'TC_AUTH_002']);
    expect(saveTestCases(dir, [{ ...c, code: 'TC_AUTH_001', title: 'Valid sign in (updated)' }, c])).toEqual([
      'TC_AUTH_001',
      'TC_AUTH_003',
    ]);
    const cases = readFileSync(join(dir, 'docs/07-tests/cases/auth.md'), 'utf8');
    expect(cases.match(/^## TC_AUTH_/gm)).toHaveLength(3);
    expect(cases).toContain('## TC_AUTH_001 · Valid sign in (updated)');
  });
});
