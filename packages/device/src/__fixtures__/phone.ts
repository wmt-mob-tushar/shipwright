/**
 * A simulated phone for tests: answers adb like a Pixel 8 showing PantryPal. The login screen turns into the home
 * screen when "Sign in" is tapped (inside its bounds). Every adb call is recorded.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { AdbError, type AdbRunner } from '../adb';
import { encodePng } from '../png';

const fx = (name: string) => readFileSync(join(import.meta.dirname, name), 'utf8');

export function screenPng(width = 540, height = 1200, rgb: [number, number, number] = [30, 90, 200]): Buffer {
  const data = Buffer.alloc(width * height * 4);
  for (let i = 0; i < width * height; i++) data.set([...rgb, 255], i * 4);
  return encodePng({ width, height, data });
}

export function simulatedPhone(opts: { devices?: string; screen?: 'login' | 'home' } = {}) {
  const state = {
    screen: opts.screen ?? 'login',
    typed: [] as string[],
    launched: [] as string[],
    installed: [] as string[],
  };
  const calls: string[][] = [];
  const runner: AdbRunner = async (args) => {
    calls.push(args);
    const a = args[0] === '-s' ? args.slice(2) : args;
    const out = (s: string | Buffer) => (typeof s === 'string' ? Buffer.from(s) : s);
    const [cmd, ...rest] = a;
    if (cmd === 'devices') return out(opts.devices ?? fx('devices.txt'));
    if (cmd === 'exec-out' && rest[0] === 'screencap') return screenPng();
    if (cmd === 'exec-out' && rest[0] === 'uiautomator')
      return out(fx(state.screen === 'login' ? 'login.xml' : 'home.xml'));
    if (cmd === 'logcat') return out(rest.includes('-c') ? '' : fx('logcat.txt'));
    if (cmd === 'install') {
      state.installed.push(rest.at(-1) as string);
      return out('Performing Streamed Install\nSuccess\n');
    }
    if (cmd === 'shell') {
      const s = rest.join(' ');
      if (s === 'getprop') return out(fx('getprop.txt'));
      if (s === 'wm size') return out('Physical size: 1080x2400\n');
      if (s === 'dumpsys battery') return out(fx('battery.txt'));
      if (s === 'dumpsys activity activities') return out(fx('activities.txt'));
      if (s.startsWith('input tap')) {
        const [x, y] = rest.slice(2).map(Number) as [number, number];
        if (state.screen === 'login' && x >= 60 && x < 1020 && y >= 1000 && y < 1140) state.screen = 'home';
        return out('');
      }
      if (s.startsWith('input text')) {
        state.typed.push(rest.slice(2).join(' '));
        return out('');
      }
      if (s.startsWith('monkey')) {
        state.launched.push(rest[2] as string);
        state.screen = 'login';
        return out('Events injected: 1\n');
      }
      if (/^(input (keyevent|swipe)|am force-stop|pm clear)/.test(s)) return out('');
      if (s.startsWith('pm path')) return out('package:/data/app/base.apk\n');
      if (s.startsWith('dumpsys package')) return out('');
    }
    throw new AdbError(`simulated phone: no answer for ${args.join(' ')}`, args, 1);
  };
  return { runner, state, calls };
}
