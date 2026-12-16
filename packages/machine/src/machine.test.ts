import { describe, expect, it } from 'vitest';
import {
  type Exec,
  findBin,
  guessAndroidHome,
  mergePath,
  parseAdbDevices,
  runChecks,
  sdkFromShellProfiles,
  sdksFromShellProfiles,
} from './index';

describe('machine helpers', () => {
  it('parses adb devices -l', () => {
    const out = `List of devices attached
emulator-5554          device product:sdk_gphone64 model:Pixel_8 transport_id:1
R58N123ABC             device usb:1-1 product:a54 model:SM_A546E transport_id:2
0123                   unauthorized usb:1-2 transport_id:3
`;
    expect(parseAdbDevices(out)).toEqual([
      { serial: 'emulator-5554', state: 'device', model: 'Pixel 8', emulator: true },
      { serial: 'R58N123ABC', state: 'device', model: 'SM A546E', emulator: false },
      { serial: '0123', state: 'unauthorized', model: '0123', emulator: false },
    ]);
  });

  it('reads ANDROID_HOME from a shell profile', () => {
    const read = (p: string) => (p.endsWith('.zshrc') ? 'export ANDROID_HOME="$HOME/Android/Sdk" # sdk' : undefined);
    expect(sdkFromShellProfiles('/home/u', read)).toBe('/home/u/Android/Sdk');
  });

  it('expands variables a profile assigned earlier, so a distro SDK with an old adb is not picked instead', () => {
    // A real .bashrc: the SDK path is built from another variable.
    const files: Record<string, string> = {
      '.bashrc':
        'export SYSTEM_PATH=$HOME/WMT\nexport ANDROID_HOME=$SYSTEM_PATH/Software/Android/Sdk\nexport PATH=$PATH:$ANDROID_HOME/platform-tools\n',
      '.zshrc': 'export ANDROID_HOME="$UNKNOWN/Sdk"\n',
    };
    const read = (p: string) => files[p.slice('/home/u/'.length)];
    expect(sdksFromShellProfiles('/home/u', read)).toEqual(['/home/u/WMT/Software/Android/Sdk']);
    const prev = { a: process.env.ANDROID_HOME, b: process.env.ANDROID_SDK_ROOT };
    delete process.env.ANDROID_HOME;
    delete process.env.ANDROID_SDK_ROOT;
    try {
      // No profile resolves here (real files are read), so the distro SDK is only a last resort.
      const sdk = guessAndroidHome('/nonexistent-home', (p) => p === '/usr/lib/android-sdk/platform-tools');
      expect(sdk).toBe('/usr/lib/android-sdk');
    } finally {
      if (prev.a !== undefined) process.env.ANDROID_HOME = prev.a;
      if (prev.b !== undefined) process.env.ANDROID_SDK_ROOT = prev.b;
    }
  });

  it('merges PATH without duplicates', () => {
    expect(mergePath('/a:/b', '/b:/c')).toBe('/a:/b:/c');
  });

  it('finds a binary in nvm-style folders that PATH lacks', () => {
    const exists = (p: string) => p === '/home/u/.local/bin/claude';
    expect(findBin('claude', '/usr/bin', '/home/u', exists)).toBe('/home/u/.local/bin/claude');
    expect(findBin('nope', '/usr/bin', '/home/u', exists)).toBeUndefined();
  });

  it('reports every check even when tools are missing', async () => {
    const exec: Exec = async () => ({ ok: false, stdout: '', stderr: 'not found' });
    const checks = await runChecks({ exec, home: '/nowhere', path: '/nowhere/bin', exists: () => false });
    expect(checks.map((c) => c.id)).toEqual(['claude', 'codex', 'firebase', 'android', 'maestro', 'ios', 'pencil']);
    expect(checks.find((c) => c.id === 'codex')?.status).toBe('missing');
  });
});
