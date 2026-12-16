/**
 * Saved device flows: a batch of steps run in-process with no agent, so a repeated check costs no tokens.
 * Maestro-style YAML (a header, `---`, then a list of steps) or the same as JSON:
 *
 *   name: Sign in with email
 *   appId: com.example.pantry
 *   ac: [AC-auth-01, AC-auth-02]
 *   ---
 *   - launchApp: { clearState: true }
 *   - tapOn: "Sign in"
 *   - tapOn:
 *       id: email
 *   - inputText: qa@example.com
 *   - assertVisible: "Welcome"
 *
 * Commands: launchApp, stopApp, tapOn, longPressOn, inputText, eraseText, pressKey (back/home/enter/…), back,
 * hideKeyboard, swipe (direction up/down/left/right, or start/end "x%,y%"), scroll, scrollUntilVisible,
 * assertVisible, assertNotVisible, waitForVisible / extendedWaitUntil, wait, takeScreenshot, openLink.
 * Selectors are the device tools' (text=…, ~desc, id=…, plain text); `tapOn: {text|id|desc|selector, index}` too.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Device } from './device';
import { locate } from './locators';
import type { KeyName } from './parse';
import { isValidPackageName } from './validate';

export type FlowArg = string | number | boolean | null | FlowArg[] | { [k: string]: FlowArg };

export interface FlowStep {
  cmd: string;
  arg: FlowArg;
}

export interface Flow {
  name: string;
  appId: string | null;
  /** Acceptance criteria the flow proves (AC-<module>-NN). */
  ac: string[];
  steps: FlowStep[];
}

export const FLOW_COMMANDS = [
  'launchApp',
  'stopApp',
  'tapOn',
  'longPressOn',
  'inputText',
  'eraseText',
  'pressKey',
  'back',
  'hideKeyboard',
  'swipe',
  'scroll',
  'scrollUntilVisible',
  'assertVisible',
  'assertNotVisible',
  'waitForVisible',
  'extendedWaitUntil',
  'wait',
  'waitForAnimationToEnd',
  'takeScreenshot',
  'openLink',
] as const;

// ---------------------------------------------------------------- parsing

function scalar(raw: string): FlowArg {
  const s = raw.trim();
  if (!s) return null;
  if (/^(["']).*\1$/.test(s)) return s.slice(1, -1).replace(/\\"/g, '"');
  if (s.startsWith('[') && s.endsWith(']'))
    return s
      .slice(1, -1)
      .split(',')
      .map((x) => scalar(x))
      .filter((x) => x !== null);
  if (s.startsWith('{') && s.endsWith('}')) {
    const o: Record<string, FlowArg> = {};
    for (const part of s.slice(1, -1).split(/,(?=(?:[^"']|"[^"]*"|'[^']*')*$)/)) {
      const i = part.indexOf(':');
      if (i > 0) o[part.slice(0, i).trim()] = scalar(part.slice(i + 1));
    }
    return o;
  }
  if (/^(true|false)$/.test(s)) return s === 'true';
  if (/^-?\d+(\.\d+)?$/.test(s)) return Number(s);
  return s.replace(/\s+#.*$/, '');
}

const indentOf = (l: string) => l.length - l.trimStart().length;
const meaningful = (l: string) => l.trim() && !l.trim().startsWith('#');

/** `key: value` lines with nested blocks (one level of maps and `- item` lists). */
function mapBlock(lines: string[]): Record<string, FlowArg> {
  const out: Record<string, FlowArg> = {};
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i] as string;
    if (!meaningful(line)) continue;
    const m = /^(\s*)([\w.-]+):\s*(.*)$/.exec(line);
    if (!m) throw new Error(`cannot read "${line.trim()}"`);
    const [, ind = '', key = '', rest = ''] = m;
    if (rest.trim()) {
      out[key] = scalar(rest);
      continue;
    }
    const child: string[] = [];
    while (
      i + 1 < lines.length &&
      (!meaningful(lines[i + 1] as string) || indentOf(lines[i + 1] as string) > ind.length)
    )
      child.push(lines[++i] as string);
    const items = child.filter(meaningful);
    out[key] =
      items.length && items.every((l) => l.trim().startsWith('- '))
        ? items.map((l) => scalar(l.trim().slice(2)))
        : items.length
          ? mapBlock(items)
          : null;
  }
  return out;
}

function stepFrom(item: FlowArg, at: string): FlowStep {
  let cmd: string;
  let arg: FlowArg = null;
  if (typeof item === 'string') cmd = item;
  else if (item && typeof item === 'object' && !Array.isArray(item) && Object.keys(item).length === 1) {
    cmd = Object.keys(item)[0] as string;
    arg = item[cmd] ?? null;
  } else throw new Error(`${at}: a step is a command name or { command: argument }`);
  if (!(FLOW_COMMANDS as readonly string[]).includes(cmd)) throw new Error(`${at}: unknown command "${cmd}"`);
  return { cmd, arg };
}

function flowFrom(head: Record<string, FlowArg>, items: FlowArg[], fallbackName: string): Flow {
  const ac = head.ac ?? head.acs ?? [];
  const flow: Flow = {
    name: typeof head.name === 'string' && head.name ? head.name : fallbackName,
    appId: typeof head.appId === 'string' ? head.appId : null,
    ac: (Array.isArray(ac) ? ac : [ac]).filter((x): x is string => typeof x === 'string'),
    steps: items.map((it, i) => stepFrom(it, `step ${i + 1}`)),
  };
  if (flow.appId && !isValidPackageName(flow.appId)) throw new Error(`appId "${flow.appId}" is not a package name`);
  if (!flow.steps.length) throw new Error('the flow has no steps');
  return flow;
}

/** Parses a flow file (YAML subset or JSON). Throws with a short reason. */
export function parseFlow(text: string, fallbackName = 'flow'): Flow {
  const t = text.replace(/\r\n/g, '\n').trim();
  if (t.startsWith('{')) {
    const j = JSON.parse(t) as { steps?: FlowArg[] } & Record<string, FlowArg>;
    return flowFrom(j, Array.isArray(j.steps) ? j.steps : [], fallbackName);
  }
  const lines = t.split('\n');
  const sep = lines.findIndex((l) => l.trim() === '---');
  const headLines = sep >= 0 ? lines.slice(0, sep) : lines[0]?.trim().startsWith('-') ? [] : lines;
  const bodyLines = sep >= 0 ? lines.slice(sep + 1) : headLines === lines ? [] : lines;
  const head = mapBlock(headLines);
  const items: FlowArg[] = [];
  const body = bodyLines.filter(meaningful);
  const base = body.length ? indentOf(body[0] as string) : 0;
  for (let i = 0; i < body.length; i++) {
    const line = body[i] as string;
    if (indentOf(line) !== base || !line.trim().startsWith('-'))
      throw new Error(`cannot read "${line.trim()}" (steps start with "- ")`);
    const rest = line.trim().slice(1).trim();
    const nested: string[] = [];
    while (i + 1 < body.length && indentOf(body[i + 1] as string) > base) nested.push(body[++i] as string);
    const m = /^([\w]+):\s*(.*)$/.exec(rest);
    if (!m) items.push(scalar(rest));
    else if ((m[2] as string).trim()) items.push({ [m[1] as string]: scalar(m[2] as string) });
    else items.push({ [m[1] as string]: nested.length ? mapBlock(nested) : null });
  }
  return flowFrom(head, items, fallbackName);
}

const yamlScalar = (v: FlowArg): string =>
  typeof v === 'string'
    ? /^[\w .@/%+-]+$/.test(v) && !/^(true|false|-?\d+(\.\d+)?)$/.test(v) && !v.startsWith('-')
      ? v
      : JSON.stringify(v)
    : Array.isArray(v)
      ? `[${v.map(yamlScalar).join(', ')}]`
      : v && typeof v === 'object'
        ? `{ ${Object.entries(v)
            .map(([k, x]) => `${k}: ${yamlScalar(x)}`)
            .join(', ')} }`
        : String(v);

/** Writes a flow back as YAML (what `save_flow` stores). */
export function flowToYaml(f: Flow): string {
  const head = [
    `name: ${yamlScalar(f.name)}`,
    ...(f.appId ? [`appId: ${f.appId}`] : []),
    ...(f.ac.length ? [`ac: [${f.ac.join(', ')}]`] : []),
  ];
  const steps = f.steps.map((s) => (s.arg === null ? `- ${s.cmd}` : `- ${s.cmd}: ${yamlScalar(s.arg)}`));
  return `${head.join('\n')}\n---\n${steps.join('\n')}\n`;
}

// ---------------------------------------------------------------- running

export interface StepResult {
  i: number;
  label: string;
  ok: boolean;
  ms: number;
  error?: string;
  healed?: string;
}

export interface FlowResult {
  name: string;
  file: string | null;
  ac: string[];
  status: 'passed' | 'failed';
  ms: number;
  steps: StepResult[];
  /** 1-based step that failed. */
  failedAt: number | null;
  error: string | null;
  /** Failure screenshot (downscaled), relative to the app folder when written there. */
  screenshot: string | null;
  /** Error-level logcat lines around the failure. */
  logs: string[];
  /** Selectors that only worked after healing: fix them in the flow. */
  healed: string[];
}

const KEY: Record<string, KeyName> = {
  back: 'BACK',
  home: 'HOME',
  enter: 'ENTER',
  menu: 'MENU',
  tab: 'TAB',
  delete: 'DEL',
  backspace: 'DEL',
  power: 'POWER',
  'volume up': 'VOLUME_UP',
  'volume down': 'VOLUME_DOWN',
  'app switch': 'APP_SWITCH',
};

/** The selector a step argument names. */
export function selectorOf(arg: FlowArg): { selector: string; index: number } | null {
  if (typeof arg === 'string') return { selector: arg, index: 0 };
  if (!arg || typeof arg !== 'object' || Array.isArray(arg)) return null;
  const index = typeof arg.index === 'number' ? arg.index : 0;
  if (typeof arg.selector === 'string') return { selector: arg.selector, index };
  if (typeof arg.id === 'string') return { selector: `id=${arg.id}`, index };
  if (typeof arg.desc === 'string' || typeof arg.label === 'string')
    return { selector: `~${arg.desc ?? arg.label}`, index };
  if (typeof arg.text === 'string') return { selector: `text=${arg.text}`, index };
  if (typeof arg.visible === 'string') return { selector: arg.visible, index };
  if (typeof arg.element === 'string') return { selector: arg.element, index };
  if (arg.element && typeof arg.element === 'object') return selectorOf(arg.element);
  return null;
}

const pct = (v: FlowArg, size: { width: number; height: number }): { x: number; y: number } | null => {
  const m = typeof v === 'string' ? /^\s*(\d+(?:\.\d+)?)(%?)\s*,\s*(\d+(?:\.\d+)?)(%?)\s*$/.exec(v) : null;
  if (!m) return null;
  const x = Number(m[1]);
  const y = Number(m[3]);
  return { x: m[2] ? (x / 100) * size.width : x, y: m[4] ? (y / 100) * size.height : y };
};

const slug = (s: string) =>
  s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 60) || 'flow';

export interface RunFlowOptions {
  /** Package for launchApp/stopApp when the flow has no appId. */
  appId?: string | null;
  /** Where failure screenshots go (absolute), and the folder they are reported relative to. */
  shotsDir?: string | null;
  relativeTo?: string | null;
  /** Called after every step (the lab's live view). */
  onStep?: (s: StepResult, flow: Flow) => void;
  file?: string | null;
}

const describeStep = (s: FlowStep): string => (s.arg === null ? s.cmd : `${s.cmd} ${JSON.stringify(s.arg)}`);

/** Runs one flow on a device. Stops at the first failing step and captures evidence. */
export async function runFlow(device: Device, serial: string, flow: Flow, o: RunFlowOptions = {}): Promise<FlowResult> {
  const started = Date.now();
  const steps: StepResult[] = [];
  const healed: string[] = [];
  let screen: { width: number; height: number } | null = null;
  const size = async () => {
    screen ??= (await device.info(serial)).screen ?? { width: 1080, height: 2400 };
    return screen;
  };
  const app = flow.appId ?? o.appId ?? null;
  const needApp = () => {
    if (!app) throw new Error('no appId: set it in the flow header');
    return app;
  };
  const need = (s: FlowStep) => {
    const sel = selectorOf(s.arg);
    if (!sel) throw new Error(`${s.cmd} needs an element (text, id, desc or selector)`);
    return sel;
  };
  const timeoutOf = (arg: FlowArg, d: number) =>
    arg && typeof arg === 'object' && !Array.isArray(arg) && typeof arg.timeout === 'number' ? arg.timeout : d;

  const exec = async (s: FlowStep): Promise<string | undefined> => {
    const a = s.arg;
    switch (s.cmd) {
      case 'launchApp': {
        const pkg =
          typeof a === 'string'
            ? a
            : a && typeof a === 'object' && !Array.isArray(a) && typeof a.appId === 'string'
              ? a.appId
              : needApp();
        const clear = !!(a && typeof a === 'object' && !Array.isArray(a) && a.clearState === true);
        await device.stop(serial, pkg).catch(() => undefined);
        await device.launch(serial, pkg, { clearState: clear });
        return;
      }
      case 'stopApp':
        await device.stop(serial, typeof a === 'string' ? a : needApp());
        return;
      case 'tapOn':
      case 'longPressOn': {
        const p = a && typeof a === 'object' && !Array.isArray(a) && a.point ? pct(a.point, await size()) : null;
        if (p) {
          if (s.cmd === 'tapOn') await device.tap(serial, p.x, p.y);
          else await device.longPress(serial, p.x, p.y);
          return;
        }
        const sel = need(s);
        const w = await device.waitFor(serial, sel.selector, { timeoutMs: timeoutOf(a, 6000) });
        if (!w.ok) throw new Error(`no element matches ${sel.selector}`);
        if (s.cmd === 'tapOn') {
          const r = await device.tapSelector(serial, sel.selector, sel.index, w.root);
          return r.healed ?? undefined;
        }
        const m = locate(w.root, sel.selector).matches[sel.index];
        if (!m) throw new Error(`no element matches ${sel.selector}`);
        const b = m.node.bounds;
        await device.longPress(serial, b.x + b.width / 2, b.y + b.height / 2);
        return w.healed ?? undefined;
      }
      case 'inputText':
        await device.type(serial, String(a ?? ''));
        return;
      case 'eraseText':
        await device.erase(serial, typeof a === 'number' ? a : 50);
        return;
      case 'pressKey': {
        const k = KEY[String(a ?? '').toLowerCase()];
        if (!k) throw new Error(`unknown key ${JSON.stringify(a)}`);
        await device.press(serial, k);
        return;
      }
      case 'back':
      case 'hideKeyboard':
        await device.press(serial, 'BACK');
        return;
      case 'swipe':
      case 'scroll': {
        const o2 = a && typeof a === 'object' && !Array.isArray(a) ? a : {};
        const sz = await size();
        const from = pct(o2.start ?? null, sz);
        const to = pct(o2.end ?? null, sz);
        if (from && to) await device.swipe(serial, from, to);
        else {
          const dir = String((typeof a === 'string' ? a : o2.direction) ?? 'up').toLowerCase();
          if (!['up', 'down', 'left', 'right'].includes(dir)) throw new Error(`unknown direction ${dir}`);
          await device.swipeDir(serial, dir as 'up', sz);
        }
        return;
      }
      case 'scrollUntilVisible': {
        const sel = need(s);
        const o2 = a && typeof a === 'object' && !Array.isArray(a) ? a : {};
        const dir = String(o2.direction ?? 'up').toLowerCase() as 'up';
        const until = Date.now() + timeoutOf(a, 20_000);
        for (;;) {
          const w = await device.waitFor(serial, sel.selector, { timeoutMs: 0 });
          if (w.ok) return w.healed ?? undefined;
          if (Date.now() > until) throw new Error(`${sel.selector} not found after scrolling`);
          await device.swipeDir(serial, dir === ('down' as string) ? 'down' : 'up', await size());
        }
      }
      case 'assertVisible':
      case 'waitForVisible':
      case 'extendedWaitUntil': {
        const sel = need(s);
        const w = await device.waitFor(serial, sel.selector, {
          timeoutMs: timeoutOf(a, s.cmd === 'assertVisible' ? 5000 : 15_000),
        });
        if (!w.ok) throw new Error(`${sel.selector} is not on screen`);
        return w.healed ?? undefined;
      }
      case 'assertNotVisible': {
        const sel = need(s);
        const w = await device.waitFor(serial, sel.selector, { gone: true, timeoutMs: timeoutOf(a, 5000) });
        if (!w.ok) throw new Error(`${sel.selector} is still on screen`);
        return;
      }
      case 'wait':
      case 'waitForAnimationToEnd':
        await new Promise((r) => setTimeout(r, Math.min(typeof a === 'number' ? a : 800, 30_000)));
        return;
      case 'takeScreenshot': {
        if (o.shotsDir) {
          mkdirSync(o.shotsDir, { recursive: true });
          writeFileSync(join(o.shotsDir, `${slug(String(a ?? flow.name))}.png`), await device.screenshot(serial, 720));
        }
        return;
      }
      case 'openLink':
        await device.openLink(serial, String(a ?? ''));
        return;
    }
    throw new Error(`unknown command ${s.cmd}`);
  };

  let failedAt: number | null = null;
  let error: string | null = null;
  for (const [i, s] of flow.steps.entries()) {
    const t0 = Date.now();
    const label = describeStep(s);
    try {
      const heal = await exec(s);
      const r: StepResult = { i: i + 1, label, ok: true, ms: Date.now() - t0, ...(heal ? { healed: heal } : {}) };
      if (heal) healed.push(`step ${i + 1}: ${heal}`);
      steps.push(r);
      o.onStep?.(r, flow);
    } catch (e) {
      error = (e as Error).message;
      failedAt = i + 1;
      const r: StepResult = { i: i + 1, label, ok: false, ms: Date.now() - t0, error };
      steps.push(r);
      o.onStep?.(r, flow);
      break;
    }
  }

  let screenshot: string | null = null;
  let logs: string[] = [];
  if (failedAt) {
    if (o.shotsDir)
      try {
        mkdirSync(o.shotsDir, { recursive: true });
        const file = join(o.shotsDir, `${slug(flow.name)}-step${failedAt}.png`);
        writeFileSync(file, await device.screenshot(serial, 720));
        screenshot = o.relativeTo && file.startsWith(o.relativeTo) ? file.slice(o.relativeTo.length + 1) : file;
      } catch {
        /* no screenshot: the screen may be secure */
      }
    logs = (await device.logcat(serial, 400, { level: 'E' }).catch(() => []))
      .slice(-12)
      .map((l) => `${l.timestamp} ${l.tag}: ${l.message}`.slice(0, 240));
  }
  return {
    name: flow.name,
    file: o.file ?? null,
    ac: flow.ac,
    status: failedAt ? 'failed' : 'passed',
    ms: Date.now() - started,
    steps,
    failedAt,
    error,
    screenshot,
    logs,
    healed,
  };
}

/** One line per flow, then the failing step with its error: what the agent reads instead of re-running. */
export function flowReport(results: FlowResult[]): string {
  const pass = results.filter((r) => r.status === 'passed').length;
  const lines = [`${pass}/${results.length} flows passed`];
  for (const r of results) {
    lines.push(
      `${r.status === 'passed' ? '✔' : '✖'} ${r.name}${r.ac.length ? ` (${r.ac.join(', ')})` : ''} · ${(r.ms / 1000).toFixed(1)} s`,
    );
    if (r.failedAt) {
      lines.push(`  step ${r.failedAt}: ${r.steps.at(-1)?.label} → ${r.error}`);
      if (r.screenshot) lines.push(`  screenshot: ${r.screenshot}`);
      for (const l of r.logs.slice(-4)) lines.push(`  log: ${l}`);
    }
    for (const h of r.healed) lines.push(`  healed ${h}`);
  }
  return lines.join('\n');
}
