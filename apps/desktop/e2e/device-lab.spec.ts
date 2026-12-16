import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type ElectronApplication, _electron as electron, expect, type Page, test } from '@playwright/test';
import { encodePng } from '../../../packages/device/src/png';
import { Store } from '../../../packages/store/src/index';

/**
 * 31 Device lab (frames oW0PF dark / TSgEA light), built in: no MobPilot, no emulator management. A fake `adb`
 * on PATH answers from recorded fixtures (two ready devices, one unauthorized), so nothing touches a real phone.
 * A device QA agent is "driving" through a seeded live file and is waiting on a question. Temp SHIPWRIGHT_HOME,
 * temp HOME and its own --user-data-dir; no agent or paid CLI ever runs.
 */
let app: ElectronApplication;
let page: Page;
const shots = join(import.meta.dirname, '__screenshots__', 'actual');
const home = mkdtempSync(join(tmpdir(), 'sw-e2e-lab-'));
const userHome = mkdtempSync(join(tmpdir(), 'sw-e2e-home-'));
const appsDir = mkdtempSync(join(tmpdir(), 'sw-apps-'));
const bin = mkdtempSync(join(tmpdir(), 'sw-fake-adb-'));
const fx = join(import.meta.dirname, '..', '..', '..', 'packages', 'device', 'src', '__fixtures__');

/** A phone screen for the fake screencap: an app bar, a greeting card, list rows and a floating button. */
function fakeScreen(w = 540, h = 1200): Buffer {
  const data = Buffer.alloc(w * h * 4);
  const rect = (x0: number, y0: number, x1: number, y1: number, c: [number, number, number]) => {
    for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) data.set([...c, 255], (y * w + x) * 4);
  };
  rect(0, 0, w, h, [246, 244, 239]);
  rect(0, 0, w, 150, [42, 91, 215]);
  rect(30, 60, 260, 100, [255, 255, 255]);
  rect(24, 180, w - 24, 330, [226, 243, 233]);
  rect(48, 214, 330, 244, [23, 138, 76]);
  rect(48, 264, 230, 288, [120, 160, 130]);
  for (let i = 0; i < 6; i++) {
    const y = 360 + i * 110;
    rect(24, y, w - 24, y + 94, [255, 255, 255]);
    rect(
      44,
      y + 22,
      94,
      y + 72,
      [
        [210, 59, 46],
        [201, 130, 0],
        [42, 91, 215],
        [23, 138, 76],
      ][i % 4] as [number, number, number],
    );
    rect(112, y + 28, 360, y + 46, [40, 40, 48]);
    rect(112, y + 56, 250, y + 70, [150, 150, 160]);
  }
  for (let y = 0; y < 90; y++)
    for (let x = 0; x < 90; x++)
      if ((x - 45) ** 2 + (y - 45) ** 2 < 45 ** 2) data.set([42, 91, 215, 255], ((1060 + y) * w + 420 + x) * 4);
  return encodePng({ width: w, height: h, data });
}

test.beforeAll(async () => {
  // ---- fake adb: canned output from the recorded fixtures
  const data = join(bin, 'data');
  mkdirSync(data);
  for (const f of readdirSync(fx).filter((x) => /\.(txt|xml)$/.test(x))) copyFileSync(join(fx, f), join(data, f));
  writeFileSync(
    join(data, 'devices.txt'),
    'List of devices attached\nemulator-5554          device product:sdk_gphone64 model:Pixel_8 device:emu64xa transport_id:1\nR58N123ABC             device usb:1-1 product:a54x model:Galaxy_A54 device:a54x transport_id:3\n99887766               unauthorized usb:1-2 transport_id:5\n',
  );
  writeFileSync(join(data, 'screen.png'), fakeScreen());
  writeFileSync(
    join(bin, 'adb'),
    `#!/bin/sh
D="${data}"
case "$*" in
  "devices -l") cat "$D/devices.txt" ;;
  *"R58N123ABC shell getprop"*) printf '[ro.build.version.release]: [14]\n[ro.build.version.sdk]: [34]\n[ro.product.manufacturer]: [samsung]\n[ro.product.model]: [Galaxy A54]\n' ;;
  *"R58N123ABC shell dumpsys activity activities"*) echo "mResumedActivity: ActivityRecord{1 u0 com.sec.android.app.launcher/.Launcher t1}" ;;
  *"shell getprop"*) cat "$D/getprop.txt" ;;
  *"shell wm size"*) echo "Physical size: 1080x2400" ;;
  *"shell dumpsys battery"*) cat "$D/battery.txt" ;;
  *"shell dumpsys activity activities"*) cat "$D/activities.txt" ;;
  *"exec-out screencap"*) cat "$D/screen.png" ;;
  *"exec-out uiautomator"*) cat "$D/login.xml" ;;
  *" logcat "*) cat "$D/logcat.txt" ;;
  *"shell monkey"*|*"shell input"*|*"shell am force-stop"*) echo ok ;;
  *) echo "fake adb: $*" >&2; exit 1 ;;
esac
`,
  );
  chmodSync(join(bin, 'adb'), 0o755);

  // ---- an app with saved flows, a run history, an open bug and a build
  const store = new Store(join(home, 'shipwright.db'));
  store.setSetting('firstRun.done', true);
  store.setSetting('startup.check', false);
  store.setSetting('accounts.unlinked.acc_claude_default', true);
  store.setSetting('accounts.unlinked.acc_codex_default', true);
  store.setSetting('apps.parentDir', appsDir);
  const dir = join(appsDir, 'pantrypal');
  const pantry = store.registerApp({ name: 'PantryPal', path: dir, color: '#D23B2E' });
  const fit = store.registerApp({ name: 'FitStreak', path: join(appsDir, 'fitstreak'), color: '#2A5BD7' });
  for (const a of [pantry, fit]) store.setSetting(`app.${a.id}.discovery`, false);
  for (const d of [
    'docs/05-modules',
    'docs/07-tests/flows',
    'docs/08-bugs',
    'android/app',
    'build/app/outputs/flutter-apk',
    '.shipwright/device',
  ])
    mkdirSync(join(dir, d), { recursive: true });
  writeFileSync(
    join(dir, 'android/app/build.gradle.kts'),
    'android { defaultConfig { applicationId = "com.example.pantry" } }\n',
  );
  writeFileSync(join(dir, 'build/app/outputs/flutter-apk/app-debug.apk'), 'not a real apk');
  writeFileSync(
    join(dir, 'docs/05-modules/auth.md'),
    '# auth\n- AC-auth-01 sign in\n- AC-auth-02 forgot password\n- AC-auth-03 remember me\n',
  );
  writeFileSync(
    join(dir, 'docs/07-tests/flows/sign-in.yaml'),
    'name: Sign in screen shows the form\nappId: com.example.pantry\nac: [AC-auth-01]\n---\n- launchApp\n- assertVisible: ~Email\n- assertVisible: text=Sign in\n',
  );
  writeFileSync(
    join(dir, 'docs/07-tests/flows/forgot.yaml'),
    'name: Forgot password link\nappId: com.example.pantry\nac: [AC-auth-02]\n---\n- launchApp\n- assertVisible: Forgot password?\n',
  );
  writeFileSync(
    join(dir, 'docs/08-bugs/auth-remember-me-is-ignored.md'),
    '---\nstatus: open\nmodule: auth\nseverity: medium\nac: AC-auth-03\n---\n# Remember Me Is Ignored After Relaunch\n',
  );
  const ago = (min: number) => new Date(Date.now() - min * 60_000).toISOString();
  const run = (min: number, source: string, f: [string, boolean, string][]) =>
    JSON.stringify({
      at: ago(min),
      source,
      device: 'emulator-5554',
      model: 'Pixel 8',
      flows: f.map(([name, ok, ac]) => ({
        name,
        file: null,
        status: ok ? 'passed' : 'failed',
        failedAt: ok ? null : 2,
        error: ok ? null : 'x',
        ac: [ac],
        screenshot: null,
      })),
      bugs: [],
      ms: 4200,
    });
  writeFileSync(
    join(dir, '.shipwright/device/runs.jsonl'),
    `${[
      run(300, 'pipeline', [
        ['Sign in screen shows the form', true, 'AC-auth-01'],
        ['Forgot password link', false, 'AC-auth-02'],
      ]),
      run(120, 'agent', [
        ['Sign in screen shows the form', true, 'AC-auth-01'],
        ['Forgot password link', true, 'AC-auth-02'],
      ]),
      run(25, 'pipeline', [
        ['Sign in screen shows the form', true, 'AC-auth-01'],
        ['Forgot password link', true, 'AC-auth-02'],
      ]),
    ].join('\n')}\n`,
  );
  store.close();

  // ---- a device QA agent driving right now (its live file, pid = this test process), waiting on a question
  const control = join(home, 'device');
  mkdirSync(join(control, 'live'), { recursive: true });
  mkdirSync(join(control, 'asks'), { recursive: true });
  const calls = [
    ['launch_app', 'package=com.example.pantry clearState=true', true, 1840],
    ['get_screen', '', true, 610],
    ['tap', 'ref=e2', true, 420],
    ['type_text', 'text=qa.user+001@example.com', true, 380],
    ['tap', 'selector=id=btn_sign_in screen=true', true, 1210],
    ['assert_visible', 'selectors=["Welcome, Asha","~Add item"]', false, 560],
    ['logcat', 'level=E', true, 300],
    ['ask_user', 'question=Which test account has a full pantry?', true, 0],
  ] as const;
  writeFileSync(join(control, 'live', `${process.pid}.png`), fakeScreen());
  writeFileSync(
    join(control, 'live', `${process.pid}.json`),
    JSON.stringify({
      pid: process.pid,
      cwd: dir,
      profile: 'device',
      device: 'emulator-5554',
      startedAt: ago(6),
      updatedAt: ago(0.2),
      calls: calls.map(([tool, summary, ok, ms], i) => ({ at: ago(6 - i * 0.6), tool, summary, ok, ms })),
      shot: join(control, 'live', `${process.pid}.png`),
    }),
  );
  writeFileSync(
    join(control, 'asks', 'ask_e2e_1.json'),
    JSON.stringify({
      id: 'ask_e2e_1',
      kind: 'question',
      title: 'Which test account has a full pantry?',
      body: null,
      options: ['qa1@pantry.test', 'qa2@pantry.test'],
      cwd: dir,
      at: ago(1),
      pid: process.pid,
    }),
  );

  const env: Record<string, string> = { ...(process.env as Record<string, string>) };
  delete env.ANDROID_HOME;
  delete env.ANDROID_SDK_ROOT;
  delete env.SHIPWRIGHT_ADB;
  app = await electron.launch({
    args: [join(import.meta.dirname, '..', 'out', 'main', 'index.js'), `--user-data-dir=${join(home, 'chromium')}`],
    env: {
      ...env,
      HOME: userHome,
      PATH: `${bin}:${env.PATH ?? ''}`,
      SHIPWRIGHT_HOME: home,
      SHIPWRIGHT_APPS_DIR: appsDir,
      SHIPWRIGHT_NO_OS_NOTIFY: '1',
    },
  });
  page = await app.firstWindow();
  await page.setViewportSize({ width: 1440, height: 980 });
});

test.afterAll(async () => {
  await app?.close();
});

const main = () => page.locator('main');
const theme = async (t: 'dark' | 'light') => {
  await page.evaluate((v) => {
    document.documentElement.setAttribute('data-theme', v);
  }, t);
  await page.waitForTimeout(400);
};

test('the device lab shows connected devices, the live screen, the driving agent and runs per app', async () => {
  test.setTimeout(120_000);
  await page.evaluate(() => {
    window.location.hash = '#/devices';
  });
  const lab = main().getByTestId('device-lab');
  await expect(lab).toBeVisible({ timeout: 30_000 });
  await expect(lab.getByTestId('lab-adb')).toContainText(join(bin, 'adb'));
  // Devices from the fake adb: model, Android, battery, the app on screen; the unauthorized one says what to do.
  const pixel = lab.getByTestId('lab-device-emulator-5554');
  await expect(pixel).toContainText('Pixel 8', { timeout: 20_000 });
  // A running emulator is listed like a phone, tagged (Shipwright never starts or stops emulators).
  await expect(pixel).toContainText('emulator');
  await expect(pixel).toContainText('Android 15 · API 35');
  await expect(pixel).toContainText('87%');
  await expect(pixel).toContainText('QA driving · PantryPal');
  await expect(lab.getByTestId('lab-device-99887766')).toContainText('Allow USB debugging on the phone');
  // The live screen (a downscaled screencap) and the agent's recent tool calls.
  await expect(lab.getByTestId('lab-screen')).toBeVisible({ timeout: 20_000 });
  await expect(lab.getByTestId('lab-live-title')).toContainText('Pixel 8 · PantryPal');
  await expect(lab.getByTestId('lab-agent-calls')).toContainText('assert_visible');
  await expect(lab.getByTestId('lab-agent-calls')).toContainText('launch_app');
  // Runs per app: saved flows, AC coverage, open bugs, the last run.
  const pantry = lab.getByTestId('lab-app-PantryPal');
  await expect(pantry).toContainText('2 flows · 2/3 ACs');
  await expect(pantry).toContainText('1 open bug');
  await expect(pantry).toContainText('2/2 passed');
  // Nothing from MobPilot or emulator management is left.
  await expect(main()).not.toContainText(/MobPilot|8686|Start emulator|AVD/);
  // The question the agent is waiting on (also in Needs you).
  await expect(lab.getByTestId('lab-ask-ask_e2e_1')).toContainText('Which test account has a full pantry?');
  await page.waitForTimeout(1200);
  await theme('dark');
  await page.screenshot({ path: join(shots, 'device-lab-dark.png') });
  await theme('light');
  await page.screenshot({ path: join(shots, 'device-lab-light.png') });
  await theme('dark');
});

test('answers the agent, runs the saved flows with no agent and opens logcat', async () => {
  const lab = main().getByTestId('device-lab');
  // Answer: the waiting device server reads it from the control folder.
  await lab.getByTestId('lab-ask-ask_e2e_1').getByRole('button', { name: 'qa2@pantry.test' }).click();
  await expect
    .poll(() => {
      try {
        return JSON.parse(readFileSync(join(home, 'device', 'asks', 'ask_e2e_1.answer.json'), 'utf8')).text;
      } catch {
        return null;
      }
    })
    .toBe('qa2@pantry.test');
  await expect(lab.getByTestId('lab-ask-ask_e2e_1')).toHaveCount(0, { timeout: 10_000 });
  // Run the saved flows in-process against the fake device: both pass against the recorded login screen.
  await lab.getByTestId('lab-run-flows').click();
  await expect(page.getByText(/2\/2 flows passed on Pixel 8/)).toBeVisible({ timeout: 30_000 });
  await expect(lab.getByTestId('lab-app-PantryPal')).toContainText('from the lab', { timeout: 10_000 });
  // Logcat, errors first.
  await lab.getByTestId('lab-logcat').click();
  await page.getByRole('button', { name: 'Errors' }).click();
  await expect(page.getByTestId('lab-logcat-lines')).toContainText('FATAL EXCEPTION', { timeout: 10_000 });
  await page.screenshot({ path: join(shots, 'device-lab-logcat.png') });
  await page.keyboard.press('Escape');
});
