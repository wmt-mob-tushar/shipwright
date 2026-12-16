import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ASK_TIMED_OUT, answerAsk, Device, readAnswer, readRuns, writeAsk } from '@shipwright/device';
import { Store } from '@shipwright/store';
import { describe, expect, it } from 'vitest';
import { simulatedPhone } from '../../../../packages/device/src/__fixtures__/phone';
import {
  askerLabel,
  askNeeds,
  deviceAgentSkip,
  flowsBrief,
  labOverview,
  packageOf,
  runSavedFlows,
  syncAsks,
} from './devicelab';

const tmp = (p = 'sw-lab-') => mkdtempSync(join(tmpdir(), p));
const ONE = 'List of devices attached\nemulator-5554 device model:Pixel_8\n';
const phone = () => {
  const p = simulatedPhone({ devices: ONE });
  return { ...p, device: new Device(p.runner, { sleep: async () => undefined }) };
};

function appDir(acs: string[], flows: Record<string, string>) {
  const dir = tmp('sw-app-');
  mkdirSync(join(dir, 'docs/05-modules'), { recursive: true });
  mkdirSync(join(dir, 'docs/07-tests/flows'), { recursive: true });
  mkdirSync(join(dir, 'android/app'), { recursive: true });
  writeFileSync(
    join(dir, 'android/app/build.gradle.kts'),
    'android {\n  defaultConfig {\n    applicationId = "com.example.pantry"\n  }\n}\n',
  );
  writeFileSync(join(dir, 'docs/05-modules/auth.md'), acs.map((a) => `- ${a}`).join('\n'));
  for (const [f, t] of Object.entries(flows)) writeFileSync(join(dir, 'docs/07-tests/flows', f), t);
  return dir;
}

const SIGN_IN =
  'name: Sign in\nappId: com.example.pantry\nac: [AC-auth-01]\n---\n- launchApp\n- tapOn: id=btn_sign_in\n- assertVisible: Welcome, Asha\n';
const BROKEN = 'name: Add item\nac: [AC-auth-02]\n---\n- launchApp\n- assertVisible: { text: Basket, timeout: 0 }\n';

describe('saved flows before any agent', () => {
  it('passes, writes the device run table and lets the agent sleep', async () => {
    const dir = appDir(['AC-auth-01'], { 'sign-in.yaml': SIGN_IN });
    const p = phone();
    const r = await runSavedFlows(dir, { device: p.device });
    expect(r.summary).toMatchObject({ device: 'emulator-5554', flows: 1, passed: 1, failed: [], uncovered: [] });
    expect(readFileSync(join(dir, 'docs/07-tests/device-run.md'), 'utf8')).toContain('| AC-auth-01 | Sign in');
    expect(deviceAgentSkip(dir)).toMatch(/all 1 saved flows passed on emulator-5554/);
    expect(readRuns(dir)[0]).toMatchObject({ source: 'pipeline', model: 'Pixel 8' });
  });

  it('wakes the agent with only what failed or is not covered', async () => {
    const dir = appDir(['AC-auth-01', 'AC-auth-02', 'AC-auth-03'], { 'sign-in.yaml': SIGN_IN, 'add.yaml': BROKEN });
    const r = await runSavedFlows(dir, { device: phone().device, appId: 'com.example.pantry' });
    expect(r.summary).toMatchObject({ flows: 2, passed: 1, uncovered: ['AC-auth-03'] });
    expect(deviceAgentSkip(dir)).toBeNull();
    const brief = flowsBrief(dir);
    expect(brief).toMatch(/1\/2 passed/);
    expect(brief).toMatch(/FAILED docs\/07-tests\/flows\/add\.yaml at step 2: text=Basket is not on screen/);
    expect(brief).toMatch(/ACs with no flow yet .*: AC-auth-03/);
  });

  it('runs nothing and needs no device when there are no flows', async () => {
    const dir = appDir(['AC-auth-01'], {});
    const r = await runSavedFlows(dir, { device: null });
    expect(r.summary).toMatchObject({ flows: 0, uncovered: ['AC-auth-01'] });
    expect(flowsBrief(dir)).toMatch(/No saved flows yet/);
    expect(deviceAgentSkip(dir)).toBeNull();
  });
});

describe('device lab', () => {
  it('turns device QA questions into Needs-you items and answers back', () => {
    const store = new Store(':memory:');
    const dir = appDir([], {});
    const app = store.registerApp({ name: 'PantryPal', path: dir });
    const control = tmp();
    const ask = writeAsk(control, {
      kind: 'question',
      title: 'Which test account?',
      body: null,
      options: ['qa1', 'qa2'],
      cwd: dir,
    });
    syncAsks(store, control);
    const need = store.needs().find((n) => n.title.includes('Which test account?'));
    expect(need).toMatchObject({ appId: app.id, type: 'DECISION' });
    syncAsks(store, control);
    expect(store.needs().filter((n) => n.title.includes('Which test account?'))).toHaveLength(1);
    // Mark done in Needs you → the agent gets the note.
    store.resolveNeed(need?.id as string, 'Use qa2');
    syncAsks(store, control);
    expect(readAnswer(control, ask.id)?.text).toBe('Use qa2');
    // Answered in the lab → the Needs-you item closes.
    const ask2 = writeAsk(control, { kind: 'approval', title: 'Plan', body: '- a', options: [], cwd: dir });
    syncAsks(store, control);
    answerAsk(control, ask2.id, 'Approve');
    syncAsks(store, control);
    expect(store.needs().some((n) => n.title.includes('Plan'))).toBe(false);
  });

  it("brings any agent's question to Needs you and the app's Pipeline, and pauses its minutes cap", () => {
    const store = new Store(':memory:');
    const dir = appDir([], {});
    const app = store.registerApp({ name: 'PantryPal', path: dir });
    const control = tmp();
    const held: [string, boolean][] = [];
    const hold = (id: string, on: boolean) => void held.push([id, on]);
    const ask = writeAsk(control, {
      kind: 'question',
      title: 'Show prices with or without tax?',
      body: null,
      options: ['With tax', 'Without'],
      cwd: dir,
      role: 'mobile-dev',
      task: 'P5 Build · Develop · credits',
      sessionId: 'ses_1',
    });
    syncAsks(store, control, { hold });
    const need = store.needs().find((n) => n.title.includes('prices'));
    expect(need).toMatchObject({
      appId: app.id,
      type: 'DECISION',
      title: 'mobile-dev (credits) asks: Show prices with or without tax?',
    });
    expect(need?.detail).toMatch(/PantryPal’s Pipeline/);
    expect(store.notifications().find((n) => n.text.includes('prices'))?.link).toBe(`/apps/${app.id}`);
    expect(held).toEqual([['ses_1', true]]);
    // The Pipeline answers it in place: options and the asking agent come with the item.
    expect(askNeeds(store, control)).toEqual([
      {
        askId: ask.id,
        needId: need?.id,
        kind: 'question',
        options: ['With tax', 'Without'],
        who: 'mobile-dev (credits)',
      },
    ]);
    answerAsk(control, ask.id, 'With tax');
    syncAsks(store, control, { hold });
    expect(store.needs().some((n) => n.title.includes('prices'))).toBe(false);
    expect(held).toEqual([
      ['ses_1', true],
      ['ses_1', false],
    ]);
    expect(askNeeds(store, control)).toEqual([]);
  });

  it('closes a question nobody waits for any more (timed out, or the agent stopped)', () => {
    const store = new Store(':memory:');
    const dir = appDir([], {});
    store.registerApp({ name: 'PantryPal', path: dir });
    const control = tmp();
    const timed = writeAsk(control, {
      kind: 'question',
      title: 'Dark mode?',
      body: null,
      options: [],
      cwd: dir,
      role: 'pm',
    });
    syncAsks(store, control);
    answerAsk(control, timed.id, ASK_TIMED_OUT);
    syncAsks(store, control);
    expect(store.needs().some((n) => n.title.includes('Dark mode'))).toBe(false);
    // The agent's process is gone before you answered.
    const dead = writeAsk(control, {
      kind: 'question',
      title: 'Which font?',
      body: null,
      options: [],
      cwd: dir,
      role: 'pm',
    });
    syncAsks(store, control);
    expect(store.needs().some((n) => n.title.includes('Which font'))).toBe(true);
    const file = join(control, 'asks', `${dead.id}.json`);
    writeFileSync(file, JSON.stringify({ ...JSON.parse(readFileSync(file, 'utf8')), pid: 2 ** 22 + 7 }));
    syncAsks(store, control);
    syncAsks(store, control);
    expect(store.needs().some((n) => n.title.includes('Which font'))).toBe(false);
    expect(askerLabel({ role: 'qa-flow', task: 'x' })).toBe('Device QA');
  });

  it('lists running emulators like phones (tagged emulator), plus offline and unauthorized devices', async () => {
    // The recorded `adb devices -l`: an emulator, a USB phone, a wireless one offline, one not yet allowed.
    const p = simulatedPhone();
    const o = await labOverview(new Store(':memory:'), tmp(), { device: new Device(p.runner), adb: '/sdk/adb' });
    expect(o.devices.map((d) => [d.serial, d.state, d.emulator, d.transport])).toEqual([
      ['emulator-5554', 'device', true, 'emulator'],
      ['R58N123ABC', 'device', false, 'usb'],
      ['192.168.1.40:5555', 'offline', false, 'wifi'],
      ['99887766', 'unauthorized', false, 'usb'],
    ]);
    expect(o.devices[0]).toMatchObject({ model: 'Pixel 8', android: '15', battery: { level: 87 } });
  });

  it('shows devices with details, the app on screen and runs per app', async () => {
    const store = new Store(':memory:');
    const dir = appDir(['AC-auth-01'], { 'sign-in.yaml': SIGN_IN });
    store.registerApp({ name: 'PantryPal', path: dir });
    expect(packageOf(dir)).toBe('com.example.pantry');
    const p = phone();
    await runSavedFlows(dir, { device: p.device, source: 'lab' });
    const o = await labOverview(store, tmp(), { device: p.device, adb: '/usr/bin/adb' });
    expect(o.devices[0]).toMatchObject({
      serial: 'emulator-5554',
      model: 'Pixel 8',
      android: '15',
      battery: { level: 87 },
      app: { packageName: 'com.example.pantry' },
      appName: 'PantryPal',
      driving: null,
    });
    expect(o.runs[0]).toMatchObject({
      name: 'PantryPal',
      flows: 1,
      covered: 1,
      acs: 1,
      bugs: 0,
      last: { source: 'lab', passed: 1, failed: 0 },
    });
  });
});
