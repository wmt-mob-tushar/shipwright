import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { screenPng, simulatedPhone } from './__fixtures__/phone';
import { argsInclude, fakeAdb } from './adb';
import { Device } from './device';
import { elementsText, findMatches, locate, rankLocators, screenElements } from './locators';
import {
  escapeInputText,
  matchesLog,
  parseBattery,
  parseCurrentActivity,
  parseDevices,
  parseGetprop,
  parseLogLine,
  parseWmSize,
} from './parse';
import { decodePng, downscale, pngSize, shrinkPng } from './png';
import { parseUiTree } from './uitree';

const fx = (n: string) => readFileSync(join(import.meta.dirname, '__fixtures__', n), 'utf8');
const login = () => parseUiTree(fx('login.xml'));
const fast = { sleep: async () => undefined };

describe('adb output', () => {
  it('lists devices with state, model and transport', () => {
    expect(parseDevices(fx('devices.txt')).map((d) => [d.serial, d.state, d.model, d.transport])).toEqual([
      ['emulator-5554', 'device', 'Pixel 8', 'emulator'],
      ['R58N123ABC', 'device', 'SM A546E', 'usb'],
      ['192.168.1.40:5555', 'offline', '192.168.1.40:5555', 'wifi'],
      ['99887766', 'unauthorized', '99887766', 'usb'],
    ]);
    expect(parseDevices('List of devices attached\n')).toEqual([]);
  });

  it('reads props, screen size, battery, the foreground app and logcat', () => {
    expect(parseGetprop(fx('getprop.txt')).get('ro.product.model')).toBe('Pixel 8');
    expect(parseWmSize('Physical size: 1080x2400\nOverride size: 720x1600')).toEqual({ width: 720, height: 1600 });
    expect(parseBattery(fx('battery.txt'))).toEqual({ level: 87, charging: true, temperature: 31.2 });
    expect(parseCurrentActivity(fx('activities.txt'))).toEqual({
      packageName: 'com.example.pantry',
      activity: 'com.example.pantry.MainActivity',
    });
    const lines = fx('logcat.txt')
      .split('\n')
      .map(parseLogLine)
      .filter((l) => l !== null);
    expect(lines).toHaveLength(4);
    expect(lines.filter((l) => matchesLog(l, { level: 'E' }))).toHaveLength(2);
    expect(lines.filter((l) => matchesLog(l, { contains: 'OkHttp' }))).toHaveLength(1);
  });

  it('escapes typed text for the device shell', () => {
    expect(escapeInputText('a b(c);$x')).toBe('a%sb\\(c\\)\\;\\$x');
    expect(() => escapeInputText('a\nb')).toThrow();
  });
});

describe('ui tree and locators', () => {
  it('parses a uiautomator dump with entities', () => {
    const root = login();
    expect(root.children).toHaveLength(1);
    const texts = findMatches(root, 'text~=privacy')?.map((m) => m.node.text);
    expect(texts).toEqual(['Terms & "Privacy"']);
    expect(findMatches(root, '~Password')?.[0]?.node.password).toBe(true);
  });

  it('finds by text, desc, id (short or full), UiSelector, XPath and plain text', () => {
    const root = login();
    const one = (s: string) => findMatches(root, s)?.length;
    expect(one('text=Sign in')).toBe(1);
    expect(one('~Email')).toBe(1);
    expect(one('id=btn_sign_in')).toBe(1);
    expect(one('id=com.example.pantry:id/email')).toBe(1);
    expect(one('android=new UiSelector().className("android.widget.EditText")')).toBe(2);
    expect(one('//android.widget.CheckBox[@text="Remember me"]')).toBe(1);
    expect(one('Forgot password?')).toBe(1);
    expect(one('android=new UiSelector().weird("x")')).toBeUndefined();
  });

  it('heals a selector that no longer matches exactly', () => {
    const root = login();
    expect(locate(root, 'text=Sign in').healed).toBeNull();
    const caseOnly = locate(root, 'text=SIGN IN');
    expect(caseOnly.matches[0]?.node.text).toBe('Sign in');
    expect(caseOnly.healed).toMatch(/same text, any case/);
    const byId = locate(root, 'id=sign_in_button');
    expect(byId.matches).toHaveLength(0);
    const words = locate(root, 'text=Sign in now');
    expect(words.matches).toHaveLength(0);
    const fromId = locate(root, 'id=sign_in');
    expect(fromId.matches[0]?.node.resourceId).toBe('com.example.pantry:id/btn_sign_in');
    expect(fromId.healed).toMatch(/resource id words/);
  });

  it('ranks unique locators first and lists elements token-lean', () => {
    const root = login();
    const btn = findMatches(root, 'id=btn_sign_in')?.[0]?.node;
    expect(btn && rankLocators(root, btn)[0]).toEqual({ selector: 'id=btn_sign_in', matches: 1 });
    const els = screenElements(root);
    const signIn = els.find((e) => e.label === 'Sign in');
    expect(signIn).toMatchObject({ kind: 'FrameLayout', center: { x: 540, y: 1070 }, selector: 'id=btn_sign_in' });
    // The button's inner text is not listed again.
    expect(els.filter((e) => e.label === 'Sign in')).toHaveLength(1);
    const text = elementsText(els);
    expect(text).toContain('e3 EditText "Password" @540,750 tap,password → ~Password');
    expect(text.length).toBeLessThan(fx('login.xml').length / 4);
  });
});

describe('png', () => {
  it('decodes, downscales and re-encodes a screenshot', () => {
    const png = screenPng(540, 1200, [10, 200, 40]);
    const img = decodePng(png);
    expect([img.width, img.height, img.data[1]]).toEqual([540, 1200, 200]);
    const small = downscale(img, 300);
    expect([small.width, small.height]).toEqual([135, 300]);
    expect(pngSize(shrinkPng(png, 300))).toEqual({ width: 135, height: 300 });
    expect(shrinkPng(png, 2000)).toBe(png);
  });
});

describe('Device', () => {
  it('picks the only ready device and explains when it cannot', async () => {
    const one = new Device(
      fakeAdb([{ match: argsInclude('devices'), out: 'List of devices attached\nX1 device model:A\nX2 offline\n' }]),
    );
    expect(await one.pick()).toBe('X1');
    const none = new Device(fakeAdb([{ match: argsInclude('devices'), out: 'List of devices attached\n' }]));
    await expect(none.pick()).rejects.toThrow(/plug in a phone/);
    const two = new Device(simulatedPhone().runner);
    await expect(two.pick()).rejects.toThrow(/Several devices/);
    await expect(two.pick('bad;serial')).rejects.toThrow(/Invalid device id/);
  });

  it('physical only: emulators are left out, and with none but an emulator it asks for the phone', async () => {
    const both = new Device(fakeAdb([{ match: argsInclude('devices'), out: fx('devices.txt') }]), {
      physicalOnly: true,
    });
    expect((await both.list()).map((d) => d.serial)).not.toContain('emulator-5554');
    expect(await both.pick()).toBe('R58N123ABC');
    const emuOnly = new Device(
      fakeAdb([
        {
          match: argsInclude('devices'),
          out: 'List of devices attached\nemulator-5554 device product:sdk model:Pixel_8 transport_id:1\n',
        },
      ]),
      { physicalOnly: true },
    );
    await expect(emuOnly.pick()).rejects.toThrow(/connect their Android phone.*Do not start an emulator/);
  });

  it('reads device info: model, Android, battery, foreground app', async () => {
    const d = new Device(simulatedPhone().runner);
    expect(await d.info('emulator-5554')).toMatchObject({
      model: 'Pixel 8',
      android: '15',
      api: 35,
      screen: { width: 1080, height: 2400 },
      battery: { level: 87, charging: true },
      app: { packageName: 'com.example.pantry' },
    });
  });

  it('taps by selector, types line by line, waits and launches by package', async () => {
    const phone = simulatedPhone();
    const d = new Device(phone.runner, fast);
    await d.type('emulator-5554', 'qa@example.com\nsecret pw');
    expect(phone.state.typed).toEqual(['qa@example.com', 'secret%spw']);
    expect(phone.calls.some((c) => c.join(' ').includes('keyevent 66'))).toBe(true);
    const r = await d.tapSelector('emulator-5554', 'Sign in');
    expect(r.match.node.text).toBe('Sign in');
    expect(phone.state.screen).toBe('home');
    expect((await d.waitFor('emulator-5554', 'Welcome, Asha', { timeoutMs: 10 })).ok).toBe(true);
    expect((await d.waitFor('emulator-5554', 'Nope', { timeoutMs: 0 })).ok).toBe(false);
    await d.launch('emulator-5554', 'com.example.pantry', { clearState: true });
    expect(phone.calls.some((c) => c.join(' ') === '-s emulator-5554 shell pm clear com.example.pantry')).toBe(true);
    await expect(d.launch('emulator-5554', 'x; reboot')).rejects.toThrow(/package name/);
    const shot = await d.screenshot('emulator-5554', 400);
    expect(pngSize(shot)).toEqual({ width: 180, height: 400 });
  });
});
