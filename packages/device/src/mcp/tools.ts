/**
 * Shipwright's device tools for QA agents: MobPilot's MCP tool set (packages/mcp-server/src/tools.ts,
 * mobpilot @ 342bef1) rebuilt on packages/device, so nothing goes through MobPilot's HTTP API.
 *
 * Token rules: `get_screen` returns a numbered element list (ref, label, tap point, stable selector) instead of
 * XML; the full outline or XML only on request; screenshots only when asked, downscaled. Actions take
 * `screen: true` to return the new screen in the same call. `run_flow` runs a whole saved flow in-process: a
 * repeated check costs one call. Screen text, logs and build files come back inside <untrusted>.
 */
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { isAbsolute, join, relative, resolve } from 'node:path';
import { auditApk, auditBrief, auditMarkdown, parseGrantedPermissions } from '../audit';
import type { BuildAudit } from '../audit/types';
import { ASK_TIMED_OUT, answerAsk, type LiveLog, waitAnswer, writeAsk } from '../control';
import type { Device } from '../device';
import {
  acceptanceCriteria,
  type BugInput,
  readFlows,
  recordRun,
  SHOTS_DIR,
  saveFlow,
  saveTestCases,
  slugify,
  type TestCase,
  toRunFlows,
  writeBug,
} from '../docs';
import { type Flow, type FlowResult, flowReport, parseFlow, runFlow } from '../flow';
import { compactTree, elementsText, locate, type ScreenElement, screenElements } from '../locators';
import { KEYCODES, type KeyName, type LogLevel } from '../parse';
import type { UiNode } from '../uitree';
import { wrapUntrusted } from '../untrusted';

export interface McpContent {
  type: 'text' | 'image';
  text?: string;
  data?: string;
  mimeType?: string;
}
export interface McpResult {
  content: McpContent[];
  isError?: boolean;
}
export interface DeviceTool {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  handler: (args: Record<string, unknown>) => Promise<McpResult>;
}

/** Which tools a role gets: device QA all of them, flow writers the case tools, security/store the audit. */
/** ask: every other agent role gets only the two ask tools (no device needed). */
export type ToolProfile = 'device' | 'cases' | 'audit' | 'ask';

export const PROFILE_TOOLS: Record<ToolProfile, string[]> = {
  device: [
    'list_devices',
    'get_screen',
    'tap',
    'type_text',
    'swipe',
    'press',
    'launch_app',
    'install_app',
    'permissions',
    'wait_for',
    'assert_visible',
    'run_flow',
    'save_flow',
    'screenshot',
    'logcat',
    'report_bug',
    'save_test_cases',
    'ask_user',
    'request_approval',
    'build_audit',
  ],
  cases: ['save_test_cases', 'save_flow', 'ask_user', 'request_approval'],
  audit: ['build_audit', 'report_bug', 'ask_user'],
  ask: ['ask_user', 'request_approval'],
};

export interface ToolContext {
  device: Device;
  /** The app folder (the agent's working directory). */
  cwd: string;
  /** Control folder for ask_user / request_approval and the live view. */
  control: string;
  profile: ToolProfile;
  live?: LiveLog | null;
  /** Default device serial (env SHIPWRIGHT_DEVICE_SERIAL). */
  serial?: string | null;
  /** How long ask_user waits for your answer. */
  askTimeoutMs?: number;
  /** Who is asking (env SHIPWRIGHT_ASK_ROLE / _TASK / _SESSION), shown in Needs you. */
  asker?: { role: string | null; task: string | null; sessionId: string | null };
  /** Takes a small screenshot for the live view after actions (default on). */
  liveShots?: boolean;
}

// ---------------------------------------------------------------- schema helpers

type Prop = Record<string, unknown>;
const str = (description: string, extra: Prop = {}): Prop => ({ type: 'string', description, ...extra });
const num = (description: string): Prop => ({ type: 'number', description });
const bool = (description: string): Prop => ({ type: 'boolean', description });
const obj = (properties: Record<string, Prop>, required: string[] = []): Record<string, unknown> => ({
  type: 'object',
  properties,
  ...(required.length ? { required } : {}),
  additionalProperties: false,
});
const DEVICE = str('Serial from list_devices; only needed when several devices are connected');
const SCREEN = bool('Also return the screen after the action (saves a get_screen call)');
const SELECTOR = str('Element: text=…, ~content-desc, id=…, android=…, //xpath, or plain text (self-healing)');

const text = (t: string): McpResult => ({ content: [{ type: 'text', text: t }] });
const S = (v: unknown): string | undefined => (typeof v === 'string' && v.trim() ? v : undefined);
const N = (v: unknown): number | undefined => (typeof v === 'number' && Number.isFinite(v) ? v : undefined);

/** Newest APK under the usual build outputs (Flutter, Gradle, Expo). */
export function latestApk(appDir: string): string | null {
  const roots = [
    'build/app/outputs/flutter-apk',
    'build/app/outputs/apk',
    'android/app/build/outputs/apk',
    'app/build/outputs/apk',
  ];
  let best: { path: string; t: number } | null = null;
  const visit = (d: string, depth: number) => {
    if (depth > 4 || !existsSync(d)) return;
    for (const f of readdirSync(d)) {
      const p = join(d, f);
      const st = statSync(p);
      if (st.isDirectory()) visit(p, depth + 1);
      else if (f.endsWith('.apk') && (!best || st.mtimeMs > best.t)) best = { path: p, t: st.mtimeMs };
    }
  };
  for (const r of roots) visit(join(appDir, r), 0);
  return (best as { path: string } | null)?.path ?? null;
}

export function buildTools(ctx: ToolContext): DeviceTool[] {
  const { device, cwd } = ctx;
  let last: { serial: string; root: UiNode; elements: ScreenElement[] } | null = null;
  const serialOf = async (a: Record<string, unknown>) => device.pick(S(a.device) ?? ctx.serial ?? null);
  const inApp = (p: string) => {
    const abs = isAbsolute(p) ? p : resolve(cwd, p);
    if (relative(cwd, abs).startsWith('..')) throw new Error(`${p} is outside the app folder`);
    return abs;
  };
  const shotsDir = join(cwd, SHOTS_DIR);

  let shooting = false;
  const liveShot = (serial: string) => {
    if (!ctx.live || ctx.liveShots === false || shooting) return;
    shooting = true;
    void device
      .screenshot(serial, 360)
      .then((png) => ctx.live?.shot(png))
      .catch(() => undefined)
      .finally(() => {
        shooting = false;
      });
  };

  const screenText = async (serial: string, mode: string = 'elements') => {
    const root = await device.ui(serial);
    const els = screenElements(root);
    last = { serial, root, elements: els };
    if (mode === 'xml') return wrapUntrusted('app-screen', (await device.uiXml(serial)).slice(0, 60_000));
    if (mode === 'tree') return wrapUntrusted('app-screen', compactTree(root));
    const { text: t } = await device.describe(serial, root);
    return wrapUntrusted('app-screen', t);
  };
  const after = async (serial: string, a: Record<string, unknown>, msg: string): Promise<McpResult> => {
    last = null; // the screen changed: refs from the last get_screen are no longer valid
    liveShot(serial);
    if (a.screen !== true) return text(msg);
    await new Promise((r) => setTimeout(r, 500));
    return text(`${msg}\n${await screenText(serial)}`);
  };
  const ask = async (kind: 'question' | 'approval', title: string, body: string | null, options: string[]) => {
    const req = writeAsk(ctx.control, { kind, title, body, options, cwd, ...(ctx.asker ?? {}) });
    const timeoutMs = ctx.askTimeoutMs ?? 30 * 60_000;
    const ans = await waitAnswer(ctx.control, req.id, { timeoutMs });
    // Gave up waiting: say so in the answer file, so the question leaves Needs you instead of staying open.
    if (!ans) answerAsk(ctx.control, req.id, ASK_TIMED_OUT);
    return text(
      ans
        ? `The user answered: ${ans.text}`
        : `No answer after ${Math.round(timeoutMs / 60_000)} minutes. Continue with the safest assumption, write it down in your report, and do not ask again.`,
    );
  };

  const all: DeviceTool[] = [
    {
      name: 'list_devices',
      description:
        'Connected Android devices (phones and running emulators): serial, model, Android version, battery, foreground app.',
      inputSchema: obj({}),
      handler: async () => {
        const rows = await device.list();
        if (!rows.length)
          return text(
            'No phone is connected. Ask the user to connect their Android phone with USB debugging on. Do not start an emulator.',
          );
        const lines = await Promise.all(
          rows.map(async (r) => {
            if (r.state !== 'device') return `${r.serial} · ${r.model} · ${r.state}`;
            const i = await device.info(r.serial).catch(() => null);
            return `${r.serial} · ${i?.model ?? r.model}${r.emulator ? ' (emulator)' : ''} · Android ${i?.android ?? '?'} (API ${i?.api ?? '?'})${i?.screen ? ` · ${i.screen.width}×${i.screen.height}` : ''}${i?.battery?.level != null ? ` · battery ${i.battery.level}%` : ''}${i?.app ? ` · showing ${i.app.packageName}` : ''}`;
          }),
        );
        return text(lines.join('\n'));
      },
    },
    {
      name: 'get_screen',
      description:
        'The current screen as a numbered list of elements: ref (e1…), kind, label, tap point and a stable selector. Use refs with tap/type_text right after; use selectors in saved flows. mode "tree" = full outline, "xml" = raw dump (only when the list is not enough). screenshot: true adds a small image (costs tokens; only for visual checks).',
      inputSchema: obj({
        mode: str('elements (default) | tree | xml', { enum: ['elements', 'tree', 'xml'] }),
        screenshot: bool('Add a downscaled screenshot'),
        device: DEVICE,
      }),
      handler: async (a) => {
        const serial = await serialOf(a);
        const t = await screenText(serial, S(a.mode) ?? 'elements');
        if (a.screenshot !== true) return text(t);
        const png = await device.screenshot(serial, 720);
        ctx.live?.shot(png);
        return {
          content: [
            { type: 'image', data: png.toString('base64'), mimeType: 'image/png' },
            { type: 'text', text: t },
          ],
        };
      },
    },
    {
      name: 'tap',
      description:
        'Tap an element by ref (from the last get_screen), by selector (self-healing), or at x,y pixels. long: true for a long press.',
      inputSchema: obj({
        ref: str('e.g. "e3" from the last get_screen'),
        selector: SELECTOR,
        index: num('Which match when the selector matches several (0-based)'),
        x: num('Screen x in pixels'),
        y: num('Screen y in pixels'),
        long: bool('Long press'),
        device: DEVICE,
        screen: SCREEN,
      }),
      handler: async (a) => {
        const serial = await serialOf(a);
        let x = N(a.x);
        let y = N(a.y);
        let what = `${x},${y}`;
        let note = '';
        if (S(a.ref)) {
          if (!last || last.serial !== serial)
            throw new Error('No current screen: call get_screen first (refs reset after every action)');
          const el = last.elements.find((e) => e.ref === a.ref);
          if (!el) throw new Error(`${a.ref} is not on the last screen`);
          ({ x, y } = el.center);
          what = `${el.ref} ${el.kind} "${el.label}"`;
        } else if (S(a.selector)) {
          const root = await device.ui(serial);
          const r = locate(root, a.selector as string);
          const m = r.matches[Math.min(N(a.index) ?? 0, Math.max(0, r.matches.length - 1))];
          if (!m) throw new Error(`No element matches ${a.selector}. Call get_screen to see what is there.`);
          x = m.node.bounds.x + m.node.bounds.width / 2;
          y = m.node.bounds.y + m.node.bounds.height / 2;
          what = `${a.selector}${r.matches.length > 1 ? ` (match ${(N(a.index) ?? 0) + 1} of ${r.matches.length})` : ''}`;
          if (r.healed) note = `\nhealed: ${r.healed}`;
        }
        if (x === undefined || y === undefined) throw new Error('Pass ref, selector, or x and y');
        if (a.long === true) await device.longPress(serial, x, y);
        else await device.tap(serial, x, y);
        return after(serial, a, `${a.long === true ? 'Long-pressed' : 'Tapped'} ${what}${note}`);
      },
    },
    {
      name: 'type_text',
      description:
        'Type into the focused field, or tap a field first (ref or selector). clear: true empties it first; submit: true presses Enter.',
      inputSchema: obj(
        {
          text: str('Text to type; newlines press Enter'),
          ref: str('Field ref from get_screen'),
          selector: SELECTOR,
          clear: bool('Clear the field first'),
          submit: bool('Press Enter after typing'),
          device: DEVICE,
          screen: SCREEN,
        },
        ['text'],
      ),
      handler: async (a) => {
        const serial = await serialOf(a);
        if (S(a.ref) || S(a.selector)) {
          const tapTool = all.find((t) => t.name === 'tap') as DeviceTool;
          await tapTool.handler({ ref: a.ref, selector: a.selector, device: serial });
        }
        if (a.clear === true) await device.erase(serial);
        await device.type(serial, String(a.text ?? ''));
        if (a.submit === true) await device.press(serial, 'ENTER');
        return after(serial, a, `Typed ${JSON.stringify(String(a.text ?? '').slice(0, 60))}`);
      },
    },
    {
      name: 'swipe',
      description: 'Swipe: direction up (scrolls content down), down, left, right; or from x1,y1 to x2,y2 pixels.',
      inputSchema: obj({
        direction: str('up | down | left | right', { enum: ['up', 'down', 'left', 'right'] }),
        x1: num('Start x'),
        y1: num('Start y'),
        x2: num('End x'),
        y2: num('End y'),
        device: DEVICE,
        screen: SCREEN,
      }),
      handler: async (a) => {
        const serial = await serialOf(a);
        const [x1, y1, x2, y2] = [N(a.x1), N(a.y1), N(a.x2), N(a.y2)];
        if (x1 !== undefined && y1 !== undefined && x2 !== undefined && y2 !== undefined)
          await device.swipe(serial, { x: x1, y: y1 }, { x: x2, y: y2 });
        else await device.swipeDir(serial, (S(a.direction) ?? 'up') as 'up');
        return after(serial, a, `Swiped ${S(a.direction) ?? `${x1},${y1} → ${x2},${y2}`}`);
      },
    },
    {
      name: 'press',
      description: 'Press a key: BACK, HOME, ENTER, MENU, APP_SWITCH, DEL, TAB, POWER, VOLUME_UP, VOLUME_DOWN.',
      inputSchema: obj({ key: str('Key name', { enum: Object.keys(KEYCODES) }), device: DEVICE, screen: SCREEN }, [
        'key',
      ]),
      handler: async (a) => {
        const serial = await serialOf(a);
        const key = String(a.key ?? '').toUpperCase() as KeyName;
        if (!(key in KEYCODES)) throw new Error(`Unknown key ${a.key}`);
        await device.press(serial, key);
        return after(serial, a, `Pressed ${key}`);
      },
    },
    {
      name: 'launch_app',
      description:
        'Start an installed app by package name (stops it first). clearState: true wipes its data first (fresh install state).',
      inputSchema: obj(
        {
          package: str('e.g. com.example.pantry'),
          clearState: bool('Clear app data first'),
          device: DEVICE,
          screen: SCREEN,
        },
        ['package'],
      ),
      handler: async (a) => {
        const serial = await serialOf(a);
        const pkg = String(a.package ?? '');
        await device.stop(serial, pkg).catch(() => undefined);
        await device.launch(serial, pkg, { clearState: a.clearState === true });
        if (a.screen === true) await new Promise((r) => setTimeout(r, 1500));
        return after(serial, a, `Launched ${pkg}${a.clearState === true ? ' (data cleared)' : ''}`);
      },
    },
    {
      name: 'install_app',
      description:
        'Install an APK on the device. Without apk, installs the newest build in this app folder (Flutter/Gradle build outputs).',
      inputSchema: obj({ apk: str('Path to the .apk, relative to the app folder'), device: DEVICE }),
      handler: async (a) => {
        const serial = await serialOf(a);
        const apk = S(a.apk) ? inApp(a.apk as string) : latestApk(cwd);
        if (!apk) throw new Error('No APK found. Build one first (for Flutter: flutter build apk --debug).');
        const out = await device.install(serial, apk);
        liveShot(serial);
        return text(`Installed ${relative(cwd, apk)}: ${out.split('\n').at(-1)}`);
      },
    },
    {
      name: 'permissions',
      description:
        "An app's runtime permissions and whether each is granted; grant or revoke one to test the allowed and denied cases (Android stops the app on revoke).",
      inputSchema: obj(
        {
          package: str('App package'),
          grant: str('Permission to grant, e.g. android.permission.CAMERA'),
          revoke: str('Permission to revoke'),
          device: DEVICE,
        },
        ['package'],
      ),
      handler: async (a) => {
        const serial = await serialOf(a);
        const pkg = String(a.package ?? '');
        if (S(a.grant)) await device.setPermission(serial, pkg, a.grant as string, true);
        if (S(a.revoke)) await device.setPermission(serial, pkg, a.revoke as string, false);
        const rows = (await device.permissions(serial, pkg)).filter((p) => p.runtime);
        return text(
          `${S(a.grant) ? `Granted ${a.grant}. ` : ''}${S(a.revoke) ? `Revoked ${a.revoke}. ` : ''}Runtime permissions of ${pkg}:\n${
            rows.map((p) => `${p.granted ? '✔' : '✖'} ${p.name.replace(/^android\.permission\./, '')}`).join('\n') ||
            'none'
          }`,
        );
      },
    },
    {
      name: 'wait_for',
      description: 'Wait until an element appears (or disappears with gone: true). Cheaper than polling get_screen.',
      inputSchema: obj(
        {
          selector: SELECTOR,
          gone: bool('Wait for it to disappear'),
          timeoutMs: num('Default 8000, max 60000'),
          device: DEVICE,
        },
        ['selector'],
      ),
      handler: async (a) => {
        const serial = await serialOf(a);
        const r = await device.waitFor(serial, String(a.selector), {
          gone: a.gone === true,
          timeoutMs: Math.min(N(a.timeoutMs) ?? 8000, 60_000),
        });
        last = { serial, root: r.root, elements: screenElements(r.root) };
        return {
          ...text(
            r.ok
              ? `${a.selector} ${a.gone === true ? 'is gone' : 'is on screen'} after ${r.waitedMs} ms${r.healed ? `\nhealed: ${r.healed}` : ''}`
              : `Timed out after ${r.waitedMs} ms: ${a.selector} ${a.gone === true ? 'is still there' : 'did not appear'}.\n${wrapUntrusted('app-screen', elementsText(last.elements))}`,
          ),
          ...(r.ok ? {} : { isError: true }),
        };
      },
    },
    {
      name: 'assert_visible',
      description: 'Check several elements at once on the current screen (one dump). Returns ✔/✖ per selector.',
      inputSchema: obj(
        {
          selectors: { type: 'array', items: { type: 'string' }, description: 'Selectors that must all be on screen' },
          device: DEVICE,
        },
        ['selectors'],
      ),
      handler: async (a) => {
        const serial = await serialOf(a);
        const root = await device.ui(serial);
        const sels = (Array.isArray(a.selectors) ? a.selectors : []).map(String);
        const rows = sels.map((s) => {
          const r = locate(root, s);
          return { s, ok: r.matches.length > 0, healed: r.healed };
        });
        const bad = rows.filter((r) => !r.ok).length;
        return {
          ...text(
            `${rows.length - bad}/${rows.length} visible\n${rows.map((r) => `${r.ok ? '✔' : '✖'} ${r.s}${r.healed ? ` (healed: ${r.healed})` : ''}`).join('\n')}`,
          ),
          ...(bad ? { isError: true } : {}),
        };
      },
    },
    {
      name: 'run_flow',
      description:
        'Run saved flows (docs/07-tests/flows) or an inline flow in one call, with no step-by-step tool calls. file: one flow file, or omit to run them all. yaml: an inline Maestro-style flow (header, ---, steps); save: true also saves it. Returns pass/fail per flow with the failing step, a screenshot path and error logs.',
      inputSchema: obj({
        file: str('A flow file under docs/07-tests/flows, e.g. "auth-sign-in.yaml"'),
        yaml: str('Inline flow (YAML or JSON)'),
        save: bool('Save the inline flow to docs/07-tests/flows'),
        appId: str('Package for launchApp when the flow has none'),
        device: DEVICE,
      }),
      handler: async (a) => {
        const serial = await serialOf(a);
        const flows: { flow: Flow; file: string | null }[] = [];
        const errors: string[] = [];
        if (S(a.yaml)) {
          const flow = parseFlow(a.yaml as string, 'inline flow');
          flows.push({ flow, file: a.save === true ? saveFlow(cwd, flow) : null });
        } else
          for (const f of readFlows(cwd)) {
            if (S(a.file) && !f.file.endsWith(`/${String(a.file).replace(/^.*\//, '')}`)) continue;
            if (f.flow) flows.push({ flow: f.flow, file: f.file });
            else errors.push(`${f.file}: ${f.error}`);
          }
        if (!flows.length && !errors.length)
          throw new Error(S(a.file) ? `No flow ${a.file}` : 'No saved flows in docs/07-tests/flows');
        const results: FlowResult[] = [];
        const t0 = Date.now();
        for (const f of flows) {
          const r = await runFlow(device, serial, f.flow, {
            appId: S(a.appId) ?? null,
            shotsDir,
            relativeTo: cwd,
            file: f.file,
            onStep: (s) =>
              ctx.live?.call(
                { tool: `flow · ${f.flow.name}`, summary: `${s.i}. ${s.label}`, ok: s.ok, ms: s.ms },
                serial,
              ),
          });
          results.push(r);
        }
        liveShot(serial);
        const info = await device.info(serial).catch(() => null);
        recordRun(cwd, {
          at: new Date().toISOString(),
          source: 'agent',
          device: serial,
          model: info?.model ?? null,
          flows: toRunFlows(results),
          bugs: [],
          ms: Date.now() - t0,
        });
        const body = `${flowReport(results)}${errors.length ? `\nUnreadable flows:\n${errors.join('\n')}` : ''}`;
        return text(wrapUntrusted('flow-run', body));
      },
    },
    {
      name: 'save_flow',
      description:
        'Save a flow to docs/07-tests/flows so later runs replay it with no agent. Flow syntax: header (name, appId, ac: [AC-…]), ---, then steps: launchApp, tapOn, inputText, assertVisible, swipe, scrollUntilVisible, pressKey, wait… Use stable selectors (id=…, ~desc, text=…), not refs or coordinates.',
      inputSchema: obj(
        { yaml: str('The flow (YAML or JSON)'), name: str('File name (default: its first AC or name)') },
        ['yaml'],
      ),
      handler: async (a) => {
        const flow = parseFlow(String(a.yaml ?? ''), S(a.name) ?? 'flow');
        const ac = new Set(acceptanceCriteria(cwd));
        const unknown = flow.ac.filter((x) => ac.size && !ac.has(x));
        const file = saveFlow(cwd, flow, S(a.name));
        return text(
          `Saved ${file} (${flow.steps.length} steps${flow.ac.length ? `, covers ${flow.ac.join(', ')}` : ''})${unknown.length ? `\nNot in docs/05-modules: ${unknown.join(', ')}` : ''}`,
        );
      },
    },
    {
      name: 'screenshot',
      description:
        'Save a screenshot as evidence (.shipwright/device/shots) and show it, downscaled. Use for visual bugs only; get_screen is cheaper for reading the screen.',
      inputSchema: obj({ label: str('File name, e.g. "checkout-empty-cart"'), device: DEVICE }),
      handler: async (a) => {
        const serial = await serialOf(a);
        const png = await device.screenshot(serial, 720);
        mkdirSync(shotsDir, { recursive: true });
        const file = join(shotsDir, `${slugify(S(a.label) ?? `screen-${Date.now()}`)}.png`);
        writeFileSync(file, png);
        ctx.live?.shot(png);
        return {
          content: [
            { type: 'image', data: png.toString('base64'), mimeType: 'image/png' },
            { type: 'text', text: `saved ${relative(cwd, file)}` },
          ],
        };
      },
    },
    {
      name: 'logcat',
      description: 'Recent device log lines. level "E" finds crashes and exceptions; contains filters by tag or text.',
      inputSchema: obj({
        level: str('Minimum level', { enum: ['V', 'D', 'I', 'W', 'E', 'F'] }),
        contains: str('Tag or text to keep'),
        lines: num('How many recent lines to scan (default 300, max 2000)'),
        device: DEVICE,
      }),
      handler: async (a) => {
        const serial = await serialOf(a);
        const rows = await device.logcat(serial, Math.min(N(a.lines) ?? 300, 2000), {
          ...(S(a.level) ? { level: a.level as LogLevel } : {}),
          ...(S(a.contains) ? { contains: a.contains as string } : {}),
        });
        const out = rows.slice(-80).map((l) => `${l.timestamp} ${l.level} ${l.tag}: ${l.message}`.slice(0, 300));
        return text(out.length ? wrapUntrusted('logcat', out.join('\n')) : 'No matching log lines.');
      },
    },
    {
      name: 'report_bug',
      description:
        'A PRODUCT defect: call it right away, while the bug is on screen. Writes docs/08-bugs/<module>-<title>.md with repro steps, expected, actual, a screenshot and error logs. Never for tooling problems (adb, device, your own selector mistakes): say those in your report instead.',
      inputSchema: obj(
        {
          title: str('Short plain summary of what is wrong'),
          module: str('Module id from docs/05-modules'),
          ac: str('AC-… it breaks'),
          severity: str('critical = crash/data loss/blocker', { enum: ['critical', 'high', 'medium', 'low'] }),
          category: str('UI, Functional, Performance, Crash, Accessibility, Content, Security, Store'),
          steps: { type: 'array', items: { type: 'string' }, description: 'Repro steps from app launch' },
          expected: str('What should happen'),
          actual: str('What happened'),
          reproducibility: str('always | intermittent | once', { enum: ['always', 'intermittent', 'once'] }),
          screenshot: bool('Attach the current screen (default true when a device is connected)'),
          device: DEVICE,
        },
        ['title', 'severity', 'steps', 'expected', 'actual'],
      ),
      handler: async (a) => {
        const evidence: string[] = [];
        let logs: string[] = [];
        let model: string | null = null;
        if (ctx.profile === 'device' && a.screenshot !== false) {
          try {
            const serial = await serialOf(a);
            const png = await device.screenshot(serial, 720);
            mkdirSync(shotsDir, { recursive: true });
            const file = join(shotsDir, `bug-${slugify(String(a.title))}-${Date.now().toString(36)}.png`);
            writeFileSync(file, png);
            evidence.push(relative(cwd, file));
            logs = (await device.logcat(serial, 400, { level: 'E' }))
              .slice(-10)
              .map((l) => `${l.timestamp} ${l.tag}: ${l.message}`.slice(0, 240));
            model = (await device.info(serial)).model;
          } catch {
            /* no device: the bug is still written */
          }
        }
        const bug: BugInput = {
          title: String(a.title),
          module: S(a.module) ?? null,
          ac: S(a.ac) ?? null,
          severity: (S(a.severity) ?? 'medium') as BugInput['severity'],
          category: S(a.category) ?? null,
          steps: (Array.isArray(a.steps) ? a.steps : []).map(String),
          expected: String(a.expected ?? ''),
          actual: String(a.actual ?? ''),
          reproducibility: (S(a.reproducibility) ?? null) as BugInput['reproducibility'],
          device: model,
          evidence,
          logs,
        };
        const file = writeBug(cwd, bug);
        return text(`Bug saved: ${file}${evidence.length ? ` (screenshot ${evidence[0]})` : ''}`);
      },
    },
    {
      name: 'save_test_cases',
      description:
        'Save test cases (batch) to docs/07-tests/cases/<module>.md. Omit code to number TC_<MODULE>_<NNN>; reuse a code to update it. One case per behaviour, steps a tester can follow, one expected result.',
      inputSchema: obj(
        {
          cases: {
            type: 'array',
            maxItems: 50,
            items: obj(
              {
                code: str('Existing code to update'),
                title: str('What it proves'),
                module: str('Module id'),
                ac: str('AC-… it covers'),
                type: str(
                  'Functional, Negative, Boundary, Edge Case, UI, Content, Accessibility, Security, Performance, Regression, Smoke',
                ),
                priority: str('Critical | High | Medium | Low', { enum: ['Critical', 'High', 'Medium', 'Low'] }),
                preconditions: str('State before step 1'),
                testData: str('Exact input data'),
                steps: { type: 'array', items: { type: 'string' } },
                expected: str('The one expected result'),
              },
              ['title', 'module', 'steps', 'expected'],
            ),
          },
        },
        ['cases'],
      ),
      handler: async (a) => {
        const cases = (Array.isArray(a.cases) ? a.cases : []) as TestCase[];
        if (!cases.length) throw new Error('No cases');
        const codes = saveTestCases(cwd, cases, ctx.profile === 'device' ? 'qa-device' : 'qa-flow');
        return text(`Saved ${codes.length} test case(s): ${codes.join(', ')}`);
      },
    },
    {
      name: 'ask_user',
      description:
        "Ask the owner in Shipwright and WAIT for the answer (it shows as a notification and in the app's Pipeline). Only for what you cannot decide or get yourself: a product or scope decision, an account or test login, a key (ask for it by NAME, never its value), access, or a choice between real trade-offs. Offer 2–4 concrete options, the one you recommend first.",
      inputSchema: obj(
        {
          question: str('The question, ending with "?"'),
          options: { type: 'array', items: { type: 'string' }, maxItems: 6 },
        },
        ['question'],
      ),
      handler: async (a) =>
        ask(
          'question',
          String(a.question ?? ''),
          null,
          (Array.isArray(a.options) ? a.options : []).map(String).slice(0, 6),
        ),
    },
    {
      name: 'request_approval',
      description:
        'Show a plan (markdown) to the user and WAIT for Approve or changes. Use before a long test plan or anything destructive.',
      inputSchema: obj(
        { title: str('e.g. "Device test plan for checkout"'), plan: str('Markdown: scope, cases, data, risks') },
        ['title', 'plan'],
      ),
      handler: async (a) =>
        ask('approval', String(a.title ?? ''), String(a.plan ?? ''), ['Approve', 'Request changes']),
    },
    {
      name: 'build_audit',
      description:
        "Static audit of an Android build (MobPilot's APK audit): SDK levels, debuggable/signing, permissions, SDKs, backend hosts, hard-coded secrets, Google Play / Apple findings with ASK: questions. apk: a file in this folder (default: the newest build); package: copy the installed app from the device instead. Writes docs/09-build-audit.md.",
      inputSchema: obj({
        apk: str('Path to the .apk'),
        package: str('Installed package to pull from the device'),
        device: DEVICE,
      }),
      handler: async (a) => {
        let apks: { name: string; data: Buffer }[] = [];
        let granted: Record<string, boolean> | undefined;
        let source: BuildAudit['source'];
        if (S(a.package)) {
          const serial = await serialOf(a);
          const pkg = String(a.package);
          const out = await device.adb.shell(serial, ['pm', 'path', pkg]);
          const remote = out
            .split('\n')
            .map((l) => l.trim())
            .filter((l) => l.startsWith('package:'))
            .map((l) => l.slice(8));
          if (!remote.length) throw new Error(`${pkg} is not installed on ${serial}`);
          const dir = mkdtempSync(join(tmpdir(), 'sw-audit-'));
          try {
            for (const r of remote) {
              const dest = join(dir, r.split('/').pop() ?? 'base.apk');
              await device.adb.run(['-s', serial, 'pull', r, dest], 15 * 60_000);
              apks.push({ name: r.split('/').pop() ?? 'base.apk', data: readFileSync(dest) });
            }
          } finally {
            rmSync(dir, { recursive: true, force: true });
          }
          granted = parseGrantedPermissions(
            await device.adb.shell(serial, ['dumpsys', 'package', pkg]).catch(() => ''),
          );
          source = { kind: 'device', deviceId: serial, files: remote };
        } else {
          const apk = S(a.apk) ? inApp(a.apk as string) : latestApk(cwd);
          if (!apk) throw new Error('No APK: build one first or pass package to pull it from the device');
          apks = [{ name: 'base.apk', data: readFileSync(apk) }];
          source = { kind: 'file', path: relative(cwd, apk), files: [relative(cwd, apk)] };
        }
        const result = auditApk({ apks, ...(granted ? { granted } : {}) });
        const audit: BuildAudit = {
          ...result,
          id: `audit_${Date.now().toString(36)}`,
          projectId: 'shipwright',
          createdAt: new Date().toISOString(),
          source,
        };
        mkdirSync(join(cwd, 'docs'), { recursive: true });
        writeFileSync(
          join(cwd, 'docs', '09-build-audit.md'),
          `---\nstatus: done\nowner: security\n---\n${auditMarkdown(audit)}`,
        );
        return text(`${wrapUntrusted('build-audit', auditBrief(audit))}\nFull report: docs/09-build-audit.md`);
      },
    },
  ];

  const allowed = new Set(PROFILE_TOOLS[ctx.profile]);
  return all.filter((t) => allowed.has(t.name));
}
