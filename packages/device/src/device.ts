/**
 * Drives Android devices straight over adb: what Shipwright's QA agents and the Device lab need from MobPilot's
 * DeviceEngine (core-engine/device-engine.ts, mobpilot @ 342bef1) without its HTTP API. An emulator that is
 * already running is just another device; nothing here starts or stops emulators.
 */
import { AdbClient, type AdbRunner } from './adb';
import { elementsText, locate, type Match, screenElements, screenText } from './locators';
import {
  type AppPermission,
  type DeviceRow,
  escapeInputText,
  KEYCODES,
  type KeyName,
  type LogFilter,
  type LogLine,
  matchesLog,
  parseBattery,
  parseCurrentActivity,
  parseDevices,
  parseGetprop,
  parseLogLine,
  parsePermissions,
  parseWmSize,
} from './parse';
import { shrinkPng } from './png';
import { parseUiTree, type UiNode } from './uitree';
import { assertPackageName, assertSerial } from './validate';

export interface DeviceInfo extends DeviceRow {
  manufacturer: string | null;
  android: string | null;
  api: number | null;
  screen: { width: number; height: number } | null;
  battery: { level: number | null; charging: boolean } | null;
  /** Foreground app, when it can be read. */
  app: { packageName: string; activity: string } | null;
}

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

export class Device {
  readonly adb: AdbClient;

  constructor(
    runner: AdbRunner,
    private readonly opts: {
      sleep?: (ms: number) => Promise<void>;
      now?: () => number;
      /** Real phones only: emulators are left out (the owner tests builds on a physical device). */
      physicalOnly?: boolean;
    } = {},
  ) {
    this.adb = new AdbClient(runner);
  }

  private wait(ms: number) {
    return (this.opts.sleep ?? sleep)(ms);
  }
  private now() {
    return (this.opts.now ?? Date.now)();
  }

  async list(): Promise<DeviceRow[]> {
    const rows = parseDevices(await this.adb.run(['devices', '-l'], 10_000));
    return this.opts.physicalOnly ? rows.filter((d) => !d.emulator) : rows;
  }

  /** The one ready device, or the given serial; errors say what to do. */
  async pick(serial?: string | null): Promise<string> {
    if (serial) return assertSerial(serial);
    const ready = (await this.list()).filter((d) => d.state === 'device');
    if (ready.length === 1) return (ready[0] as DeviceRow).serial;
    throw new Error(
      ready.length === 0
        ? this.opts.physicalOnly
          ? 'No phone is connected. Ask the user to connect their Android phone (USB debugging on). Do not start an emulator.'
          : 'No Android device is connected. Ask the user to plug in a phone (USB debugging on) or start an emulator.'
        : `Several devices are connected (${ready.map((d) => `${d.serial} ${d.model}`).join(', ')}). Pass "device" with one serial.`,
    );
  }

  async info(serial: string): Promise<DeviceInfo> {
    const row = (await this.list().catch(() => [] as DeviceRow[])).find((d) => d.serial === serial) ?? {
      serial,
      state: 'device' as const,
      model: serial,
      emulator: serial.startsWith('emulator-'),
      transport: 'usb' as const,
    };
    if (row.state !== 'device')
      return { ...row, manufacturer: null, android: null, api: null, screen: null, battery: null, app: null };
    const safe = (p: Promise<string>) => p.catch(() => '');
    const [props, size, battery, act] = await Promise.all([
      safe(this.adb.shell(serial, ['getprop'], 10_000)),
      safe(this.adb.shell(serial, ['wm', 'size'], 10_000)),
      safe(this.adb.shell(serial, ['dumpsys', 'battery'], 10_000)),
      safe(this.adb.shell(serial, ['dumpsys', 'activity', 'activities'], 10_000)),
    ]);
    const p = parseGetprop(props);
    const s = parseWmSize(size);
    const b = parseBattery(battery);
    return {
      ...row,
      model: p.get('ro.product.model') ?? row.model,
      manufacturer: p.get('ro.product.manufacturer') ?? null,
      android: p.get('ro.build.version.release') ?? null,
      api: p.has('ro.build.version.sdk') ? Number(p.get('ro.build.version.sdk')) : null,
      screen: s.width ? s : null,
      battery: battery ? { level: b.level, charging: b.charging } : null,
      app: parseCurrentActivity(act),
    };
  }

  /** PNG of the screen; `maxSide` downscales it (the agent and the lab never need full resolution). */
  async screenshot(serial: string, maxSide?: number): Promise<Buffer> {
    const png = await this.adb.execOut(serial, ['screencap', '-p'], 20_000);
    return maxSide ? shrinkPng(png, maxSide) : png;
  }

  async uiXml(serial: string): Promise<string> {
    const out = (await this.adb.execOut(serial, ['uiautomator', 'dump', '/dev/tty'], 30_000)).toString('utf8');
    if (out.includes('<hierarchy')) return out;
    // Some builds can't dump to the tty: dump to a file and read it back.
    await this.adb.shell(serial, ['uiautomator', 'dump', '/sdcard/sw-ui.xml'], 30_000);
    return (await this.adb.execOut(serial, ['cat', '/sdcard/sw-ui.xml'], 15_000)).toString('utf8');
  }

  async ui(serial: string): Promise<UiNode> {
    return parseUiTree(await this.uiXml(serial));
  }

  async currentApp(serial: string): Promise<{ packageName: string; activity: string } | null> {
    return parseCurrentActivity(await this.adb.shell(serial, ['dumpsys', 'activity', 'activities'], 10_000));
  }

  async tap(serial: string, x: number, y: number): Promise<void> {
    await this.adb.shell(serial, ['input', 'tap', String(Math.round(x)), String(Math.round(y))]);
  }

  async longPress(serial: string, x: number, y: number, ms = 1200): Promise<void> {
    const [px, py] = [String(Math.round(x)), String(Math.round(y))];
    await this.adb.shell(serial, ['input', 'swipe', px, py, px, py, String(Math.max(300, Math.min(10_000, ms)))]);
  }

  async swipe(serial: string, from: { x: number; y: number }, to: { x: number; y: number }, ms = 300): Promise<void> {
    await this.adb.shell(serial, [
      'input',
      'swipe',
      ...[from.x, from.y, to.x, to.y].map((v) => String(Math.round(v))),
      String(ms),
    ]);
  }

  /** Swipe by direction across the middle of the screen (`up` scrolls the content down). */
  async swipeDir(
    serial: string,
    dir: 'up' | 'down' | 'left' | 'right',
    screen?: { width: number; height: number },
  ): Promise<void> {
    const s = screen ?? parseWmSize(await this.adb.shell(serial, ['wm', 'size']));
    const w = s.width || 1080;
    const h = s.height || 2400;
    const mid = { x: w / 2, y: h / 2 };
    const d = { up: [0, -0.3], down: [0, 0.3], left: [-0.35, 0], right: [0.35, 0] }[dir] as [number, number];
    await this.swipe(
      serial,
      { x: mid.x - d[0] * w, y: mid.y - d[1] * h },
      { x: mid.x + d[0] * w, y: mid.y + d[1] * h },
    );
  }

  /** Types text; lines are typed separately with ENTER between them. */
  async type(serial: string, text: string): Promise<void> {
    const lines = text.replace(/\0/g, '').split(/\r\n|\r|\n/);
    for (let i = 0; i < lines.length; i++) {
      if (i > 0) await this.press(serial, 'ENTER');
      if (lines[i]) await this.adb.shell(serial, ['input', 'text', escapeInputText(lines[i] as string)]);
    }
  }

  /** Clears the focused field (moves to the end, then deletes `chars` characters). */
  async erase(serial: string, chars = 50): Promise<void> {
    await this.adb.shell(serial, ['input', 'keyevent', '123', ...Array(Math.min(chars, 200)).fill('67')]);
  }

  async press(serial: string, key: KeyName): Promise<void> {
    await this.adb.shell(serial, ['input', 'keyevent', String(KEYCODES[key])]);
  }

  async launch(serial: string, pkg: string, opts: { clearState?: boolean } = {}): Promise<void> {
    assertPackageName(pkg);
    if (opts.clearState) await this.adb.shell(serial, ['pm', 'clear', pkg]);
    await this.adb.shell(serial, ['monkey', '-p', pkg, '-c', 'android.intent.category.LAUNCHER', '1']);
  }

  async stop(serial: string, pkg: string): Promise<void> {
    await this.adb.shell(serial, ['am', 'force-stop', assertPackageName(pkg)]);
  }

  async permissions(serial: string, pkg: string): Promise<AppPermission[]> {
    return parsePermissions(await this.adb.shell(serial, ['dumpsys', 'package', assertPackageName(pkg)], 15_000));
  }

  /** Grants or revokes a runtime permission (Android stops the app on revoke). */
  async setPermission(serial: string, pkg: string, permission: string, grant: boolean): Promise<void> {
    if (!/^[A-Za-z][\w]*(\.[\w]+)+$/.test(permission) || permission.length > 200)
      throw new Error(`Invalid permission ${permission}`);
    await this.adb.shell(serial, ['pm', grant ? 'grant' : 'revoke', assertPackageName(pkg), permission]);
  }

  async install(serial: string, apk: string): Promise<string> {
    if (!/\.apk$/i.test(apk) || apk.startsWith('-')) throw new Error('install expects a path to an .apk file');
    return (await this.adb.run(['-s', serial, 'install', '-r', '-t', apk], 5 * 60_000)).trim();
  }

  async openLink(serial: string, url: string): Promise<void> {
    if (!/^[a-z][\w+.-]*:\/\/[^\s'"`;|&$<>\\]+$/i.test(url)) throw new Error('openLink expects a plain URL');
    await this.adb.shell(serial, ['am', 'start', '-a', 'android.intent.action.VIEW', '-d', `'${url}'`]);
  }

  /** The last `lines` logcat lines that pass the filter. */
  async logcat(serial: string, lines = 200, filter: LogFilter = {}): Promise<LogLine[]> {
    const out = await this.adb.run(['-s', serial, 'logcat', '-d', '-v', 'threadtime', '-t', String(lines)], 20_000);
    return out
      .split('\n')
      .map(parseLogLine)
      .filter((l): l is LogLine => !!l && matchesLog(l, filter));
  }

  async clearLogcat(serial: string): Promise<void> {
    await this.adb.run(['-s', serial, 'logcat', '-c']);
  }

  /** Taps the element a selector finds (self-healing); returns what was tapped. */
  async tapSelector(
    serial: string,
    selector: string,
    index = 0,
    root?: UiNode,
  ): Promise<{ match: Match; healed: string | null }> {
    const tree = root ?? (await this.ui(serial));
    const r = locate(tree, selector);
    const match = r.matches[Math.min(index, r.matches.length - 1)];
    if (!match) throw new Error(`No element matches ${selector}`);
    const b = match.node.bounds;
    await this.tap(serial, b.x + b.width / 2, b.y + b.height / 2);
    return { match, healed: r.healed };
  }

  /** Polls the screen until the selector is (or is no longer) there. Returns the last tree. */
  async waitFor(
    serial: string,
    selector: string,
    opts: { timeoutMs?: number; gone?: boolean; intervalMs?: number } = {},
  ): Promise<{ ok: boolean; root: UiNode; healed: string | null; waitedMs: number }> {
    const start = this.now();
    const timeout = opts.timeoutMs ?? 8000;
    for (;;) {
      const root = await this.ui(serial).catch(() => parseUiTree(''));
      const r = locate(root, selector);
      const there = r.matches.length > 0;
      if (there !== !!opts.gone) return { ok: true, root, healed: r.healed, waitedMs: this.now() - start };
      if (this.now() - start >= timeout) return { ok: false, root, healed: null, waitedMs: this.now() - start };
      await this.wait(opts.intervalMs ?? 700);
    }
  }

  /** Token-lean description of the screen: foreground app + numbered elements. */
  async describe(serial: string, root?: UiNode): Promise<{ text: string; root: UiNode }> {
    const tree = root ?? (await this.ui(serial));
    const els = screenElements(tree);
    const app = await this.currentApp(serial).catch(() => null);
    const head = `${app ? `app ${app.packageName} · ${app.activity.replace(`${app.packageName}.`, '.')}` : 'app unknown'} · ${els.length} elements`;
    return {
      text: `${head}\n${elementsText(els) || '(no elements: the screen may be loading or secure)'}`,
      root: tree,
    };
  }

  visibleText(root: UiNode): string[] {
    return screenText(root);
  }
}
