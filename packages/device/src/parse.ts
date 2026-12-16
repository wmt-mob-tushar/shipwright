/** Parsers for adb output. From MobPilot core-engine parse/* (mobpilot @ 342bef1). */

export type DeviceState = 'device' | 'offline' | 'unauthorized';

export interface DeviceRow {
  serial: string;
  state: DeviceState;
  /** `model:` from `adb devices -l`, underscores as spaces; the serial when unknown. */
  model: string;
  emulator: boolean;
  /** usb / wifi / emulator. */
  transport: 'usb' | 'wifi' | 'emulator';
}

const toState = (raw: string): DeviceState => (raw === 'device' || raw === 'unauthorized' ? raw : 'offline');

/** `adb devices -l`. Unrecognised states (recovery, sideload, connecting…) count as offline. */
export function parseDevices(stdout: string): DeviceRow[] {
  return stdout
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l.length > 0 && !l.startsWith('List of devices') && !l.startsWith('*'))
    .map((line): DeviceRow => {
      const [serial = '', state = '', ...rest] = line.split(/\s+/);
      const props = new Map<string, string>();
      for (const part of rest) {
        const i = part.indexOf(':');
        if (i > 0) props.set(part.slice(0, i), part.slice(i + 1));
      }
      const emulator = serial.startsWith('emulator-');
      return {
        serial,
        state: toState(state),
        model: (props.get('model') ?? serial).replace(/_/g, ' '),
        emulator,
        transport: emulator ? 'emulator' : /:\d+$|_adb-tls-connect/.test(serial) ? 'wifi' : 'usb',
      };
    })
    .filter((d) => d.serial);
}

const PROP_RE = /^\[(.+?)]:\s*\[(.*)]$/;

/** `adb shell getprop` → key/value map. */
export function parseGetprop(stdout: string): Map<string, string> {
  const map = new Map<string, string>();
  for (const line of stdout.split('\n')) {
    const m = PROP_RE.exec(line.trim());
    if (m) map.set(m[1] as string, m[2] as string);
  }
  return map;
}

/** `wm size`: an "Override size" line wins over "Physical size". */
export function parseWmSize(stdout: string): { width: number; height: number } {
  const last = [...stdout.matchAll(/(\d+)x(\d+)/g)].at(-1);
  return last ? { width: Number(last[1]), height: Number(last[2]) } : { width: 0, height: 0 };
}

/** `dumpsys battery` → level (percent), charging, temperature (°C). */
export function parseBattery(stdout: string): { level: number | null; charging: boolean; temperature: number | null } {
  const level = /\blevel:\s*(\d+)/.exec(stdout);
  const temp = /\btemperature:\s*(\d+)/.exec(stdout);
  const powered = /\b(AC|USB|Wireless) powered:\s*true/i.test(stdout) || /\bstatus:\s*2\b/.test(stdout);
  return {
    level: level ? Number(level[1]) : null,
    charging: powered,
    // dumpsys reports tenths of a degree Celsius.
    temperature: temp ? Number(temp[1]) / 10 : null,
  };
}

/** The foreground package/activity from `dumpsys activity activities` (or `dumpsys window`). */
export function parseCurrentActivity(stdout: string): { packageName: string; activity: string } | null {
  const m =
    /(?:mResumedActivity|topResumedActivity|ResumedActivity|mCurrentFocus|mFocusedApp)[^{]*\{[^ ]+ (?:[^ ]+ )?([\w.]+)\/([\w.$]+)/.exec(
      stdout,
    );
  return m ? { packageName: m[1] as string, activity: (m[2] as string).replace(/^\./, `${m[1]}.`) } : null;
}

export type KeyName =
  | 'HOME'
  | 'BACK'
  | 'MENU'
  | 'ENTER'
  | 'APP_SWITCH'
  | 'DEL'
  | 'TAB'
  | 'POWER'
  | 'VOLUME_UP'
  | 'VOLUME_DOWN';

export const KEYCODES: Record<KeyName, number> = {
  HOME: 3,
  BACK: 4,
  MENU: 82,
  POWER: 26,
  VOLUME_UP: 24,
  VOLUME_DOWN: 25,
  ENTER: 66,
  APP_SWITCH: 187,
  DEL: 67,
  TAB: 61,
};

// Every character the device shell treats specially, including glob and comment characters.
const SPECIAL = /[()<>|;&*\\~"'`$?[\]{}#!]/g;

/** Escapes one line for `adb shell input text`: spaces become %s, shell characters are escaped. */
export function escapeInputText(text: string): string {
  // A newline would end the device-side command and start a new one; callers type lines separately.
  if (/[\r\n\0]/.test(text)) throw new Error('escapeInputText: newlines and NUL must be typed separately');
  return text.replace(SPECIAL, (c) => `\\${c}`).replace(/ /g, '%s');
}

export type LogLevel = 'V' | 'D' | 'I' | 'W' | 'E' | 'F';
const LEVEL_ORDER: Record<LogLevel, number> = { V: 0, D: 1, I: 2, W: 3, E: 4, F: 5 };

export interface LogLine {
  timestamp: string;
  pid: number;
  tid: number;
  level: LogLevel;
  tag: string;
  message: string;
}

const LINE_RE = /^(\d{2}-\d{2} \d{2}:\d{2}:\d{2}\.\d{3})\s+(\d+)\s+(\d+)\s+([VDIWEF])\s+(.*?):\s?(.*)$/;

/** One `logcat -v threadtime` line, or null for headers and blanks. */
export function parseLogLine(raw: string): LogLine | null {
  const m = LINE_RE.exec(raw);
  if (!m) return null;
  return {
    timestamp: m[1] as string,
    pid: Number(m[2]),
    tid: Number(m[3]),
    level: m[4] as LogLevel,
    tag: (m[5] as string).trim(),
    message: m[6] as string,
  };
}

export interface LogFilter {
  /** Minimum level. */
  level?: LogLevel;
  /** Substring of the tag or message. */
  contains?: string;
  pid?: number;
}

export function matchesLog(line: LogLine, f: LogFilter): boolean {
  if (f.level && LEVEL_ORDER[line.level] < LEVEL_ORDER[f.level]) return false;
  if (f.contains && !line.tag.includes(f.contains) && !line.message.includes(f.contains)) return false;
  if (f.pid !== undefined && line.pid !== f.pid) return false;
  return true;
}

/** One permission an app asks for, from `dumpsys package <pkg>` (MobPilot parse/permissions.ts). */
export interface AppPermission {
  name: string;
  /** Runtime ("dangerous") permissions are the ones the user allows or denies. */
  runtime: boolean;
  granted?: boolean;
}

export function parsePermissions(dumpsys: string): AppPermission[] {
  const requested = new Set<string>();
  const install = new Map<string, boolean>();
  const runtime = new Map<string, boolean>();
  let section: 'requested' | 'install' | 'runtime' | undefined;
  let sectionIndent = 0;
  for (const raw of dumpsys.split(/\r?\n/)) {
    const indent = raw.length - raw.trimStart().length;
    const line = raw.trim();
    if (!line) continue;
    const header = /^(requested|install|runtime) permissions:$/.exec(line);
    if (header) {
      section = header[1] as typeof section;
      sectionIndent = indent;
      continue;
    }
    if (section && indent <= sectionIndent) section = undefined;
    if (!section) continue;
    const m = /^([A-Za-z][\w.]*)(?::\s*granted=(true|false))?/.exec(line);
    if (!m) continue;
    const name = m[1] as string;
    if (section === 'requested') requested.add(name);
    else if (m[2]) (section === 'runtime' ? runtime : install).set(name, m[2] === 'true');
  }
  return [...new Set([...requested, ...install.keys(), ...runtime.keys()])].sort().map((name) => ({
    name,
    runtime: runtime.has(name),
    granted: runtime.has(name) ? runtime.get(name) : install.get(name),
  }));
}
