/**
 * The built-in Device lab (screen 31) and device QA plumbing, on @shipwright/device: no MobPilot, no emulator
 * management (a running emulator is just another device).
 *
 * - deviceLauncher: how sessions start the device MCP server (Electron as Node + out/main/device-mcp.js).
 * - Ask bridge: the server's ask_user / request_approval files become Needs-you items; your answer (Device lab,
 *   or "Mark done") is written back for the waiting agent.
 * - Lab views: devices with model/OS/battery/current app, small screen thumbnails (only fetched while the
 *   screen is open), recent runs per app, the agent driving a device right now, and actions (install the newest
 *   build, run saved flows, logcat).
 * - runSavedFlows: the pipeline's zero-token device step (saved flows before any agent).
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import {
  ASK_TIMED_OUT,
  type Ask,
  acceptanceCriteria,
  answerAsk,
  Device,
  type DeviceInfo,
  execAdbRunner,
  type FlowResult,
  flowReport,
  latestApk,
  liveSessions,
  openBugs,
  pendingAsks,
  readAnswer,
  readAsk,
  readFlows,
  readRuns,
  recordRun,
  resolveAdb,
  runFlow,
  SHOTS_DIR,
  toRunFlows,
  writeDeviceRun,
} from '@shipwright/device';
import type { App } from '@shipwright/shared';
import type { Store } from '@shipwright/store';

export const FLOWS_RESULT = '.shipwright/device/flows.json';

export function deviceControl(home: string): string {
  return join(home, 'device');
}

/** The built-in device MCP server: this Electron binary run as Node, with the bundled script next to main. */
export function deviceLauncher(
  home: string,
  dir = import.meta.dirname,
): { command: string; script: string; control: string } {
  return { command: process.execPath, script: join(dir, 'device-mcp.js'), control: deviceControl(home) };
}

/** A Device over the adb on this machine, or null when there is no adb. */
export function localDevice(): { device: Device; adb: string } | null {
  const adb = resolveAdb();
  return adb ? { device: new Device(execAdbRunner(adb)), adb } : null;
}

const appOfPath = (apps: App[], cwd: string): App | null =>
  apps
    .filter((a) => cwd === a.path || cwd.startsWith(`${a.path}/`) || cwd.includes(`/${a.path.split('/').pop()}-`))
    .sort((a, b) => b.path.length - a.path.length)[0] ?? null;

// ---------------------------------------------------------------- saved flows (pipeline step)

export interface FlowsSummary {
  at: string;
  device: string | null;
  flows: number;
  passed: number;
  failed: { name: string; file: string | null; step: number | null; error: string | null }[];
  unreadable: string[];
  /** ACs in docs/05-modules with no saved flow. */
  uncovered: string[];
  /** Flows (passed and failed) that only worked after a selector was healed. */
  healed: string[];
}

/**
 * Runs every saved flow on the connected device, in-process: no agent, no tokens. Writes the summary to
 * .shipwright/device/flows.json (the qa-device agent's starting point) and the run history; when every flow passed
 * and every AC has one, also docs/07-tests/device-run.md, so the agent is not needed at all.
 */
export async function runSavedFlows(
  dir: string,
  opts: { device?: Device | null; serial?: string | null; source?: 'pipeline' | 'lab'; appId?: string | null } = {},
): Promise<{ summary: FlowsSummary; results: FlowResult[]; report: string }> {
  const saved = readFlows(dir);
  const acs = acceptanceCriteria(dir);
  const covered = new Set(saved.flatMap((f) => f.flow?.ac ?? []));
  const base: FlowsSummary = {
    at: new Date().toISOString(),
    device: null,
    flows: saved.length,
    passed: 0,
    failed: [],
    unreadable: saved.filter((f) => !f.flow).map((f) => `${f.file}: ${f.error}`),
    uncovered: acs.filter((a) => !covered.has(a)),
    healed: [],
  };
  const results: FlowResult[] = [];
  const runnable = saved.filter((f) => f.flow);
  if (runnable.length) {
    const device = opts.device ?? localDevice()?.device ?? null;
    if (!device) throw new Error('adb not found: install the Android platform-tools');
    const serial = await device.pick(opts.serial);
    base.device = serial;
    const t0 = Date.now();
    for (const f of runnable) {
      results.push(
        await runFlow(device, serial, f.flow as NonNullable<typeof f.flow>, {
          file: f.file,
          shotsDir: join(dir, SHOTS_DIR),
          relativeTo: dir,
          appId: opts.appId ?? null,
        }),
      );
    }
    const model = (await device.info(serial).catch(() => null))?.model ?? null;
    recordRun(dir, {
      at: base.at,
      source: opts.source ?? 'pipeline',
      device: serial,
      model,
      flows: toRunFlows(results),
      bugs: [],
      ms: Date.now() - t0,
    });
    base.passed = results.filter((r) => r.status === 'passed').length;
    base.failed = results
      .filter((r) => r.status === 'failed')
      .map((r) => ({ name: r.name, file: r.file, step: r.failedAt, error: r.error }));
    base.healed = results.flatMap((r) => r.healed.map((h) => `${r.file ?? r.name} ${h}`));
    if (!base.failed.length && !base.uncovered.length && !base.unreadable.length)
      writeDeviceRun(dir, results, model ?? serial, []);
  }
  mkdirSync(join(dir, '.shipwright', 'device'), { recursive: true });
  writeFileSync(join(dir, FLOWS_RESULT), JSON.stringify(base, null, 1));
  const report = `${results.length ? flowReport(results) : 'No saved flows yet.'}${base.uncovered.length ? `\nACs without a flow: ${base.uncovered.join(', ')}` : ''}${base.unreadable.length ? `\nUnreadable flows:\n${base.unreadable.join('\n')}` : ''}`;
  return { summary: base, results, report };
}

export function readFlowsSummary(dir: string): FlowsSummary | null {
  try {
    return JSON.parse(readFileSync(join(dir, FLOWS_RESULT), 'utf8')) as FlowsSummary;
  } catch {
    return null;
  }
}

/** Why the qa-device agent is not needed: every saved flow passed and every AC has one. */
export function deviceAgentSkip(dir: string): string | null {
  const s = readFlowsSummary(dir);
  if (!s?.flows || s.failed.length || s.uncovered.length || s.unreadable.length || s.passed !== s.flows) return null;
  if (!existsSync(join(dir, 'docs', '07-tests', 'device-run.md'))) return null;
  return `all ${s.flows} saved flows passed on ${s.device} and every acceptance criterion has one: no agent needed`;
}

/** What the qa-device agent's task says about the flows that already ran. */
export function flowsBrief(dir: string): string {
  const s = readFlowsSummary(dir);
  if (!s?.flows)
    return `No saved flows yet (docs/07-tests/flows is empty): write one per acceptance criterion as you verify it.${s?.uncovered.length ? `\nACs to cover: ${s.uncovered.join(', ')}` : ''}`;
  const lines = [
    `Saved flows ran on ${s.device ?? 'no device'}: ${s.passed}/${s.flows} passed (details: ${FLOWS_RESULT}). Do not re-check passing flows.`,
  ];
  for (const f of s.failed) lines.push(`- FAILED ${f.file ?? f.name} at step ${f.step}: ${f.error}`);
  for (const u of s.unreadable) lines.push(`- UNREADABLE ${u}`);
  if (s.uncovered.length)
    lines.push(`ACs with no flow yet (write one each with save_flow, then run_flow): ${s.uncovered.join(', ')}`);
  for (const h of s.healed.slice(0, 10)) lines.push(`- healed selector, update the flow: ${h}`);
  return lines.join('\n');
}

// ---------------------------------------------------------------- ask bridge (Needs you)

const MAP_KEY = 'device.askNeeds';

const DEVICE_ROLES_ASKING = new Set(['qa-device', 'qa-flow', 'security', 'store']);

/** Who asks, as Needs you shows it: "Device QA" for the device roles, else the role and its task. */
export function askerLabel(ask: Pick<Ask, 'role' | 'task'>): string {
  if (!ask.role || DEVICE_ROLES_ASKING.has(ask.role)) return 'Device QA';
  // "P5 Build · Develop · credits" → credits: the part that tells lanes apart.
  const task = ask.task?.split('·').pop()?.trim();
  return task ? `${ask.role} (${task})` : ask.role;
}

/** The asking agent's process is gone (it stopped or crashed while waiting). */
const gone = (pid: number): boolean => {
  if (!pid || pid === process.pid) return false;
  try {
    process.kill(pid, 0);
    return false;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === 'ESRCH';
  }
};

export interface AskBridgeOpts {
  /** The asking session waits for you: its minutes cap stops counting until the answer (sessions.holdClock). */
  hold?: (sessionId: string, on: boolean) => void;
}

/**
 * One pass: new asks → Needs-you items (+ a notification, linked to the app's Pipeline, or the Device lab for
 * device QA); resolved items → answers; answered asks → resolved items; asks nobody waits for any more (the agent
 * timed out or stopped) → closed items.
 */
export function syncAsks(store: Store, control: string, opts: AskBridgeOpts = {}): void {
  const map = store.getSetting<Record<string, string>>(MAP_KEY, {});
  let changed = false;
  const apps = store.apps();
  for (const ask of pendingAsks(control)) {
    const needId = map[ask.id];
    if (gone(ask.pid)) {
      answerAsk(control, ask.id, ASK_TIMED_OUT);
      continue;
    }
    if (!needId) {
      const app = appOfPath(apps, ask.cwd);
      const who = askerLabel(ask);
      const device = who === 'Device QA';
      const link = device ? '/devices' : app ? `/apps/${app.id}` : '/';
      const where = device ? 'in the Device lab or the Pipeline' : `in ${app?.name ?? 'the app'}’s Pipeline`;
      const need = store.openNeed({
        appId: app?.id ?? null,
        type: ask.kind === 'approval' ? 'APPROVAL' : 'DECISION',
        title: `${who} asks: ${ask.title}`.slice(0, 200),
        link,
        detail: `${ask.body ? `${ask.body.slice(0, 4000)}\n\n` : ''}${ask.options.length ? `Options: ${ask.options.join(' · ')}\n\n` : ''}The agent is waiting for your answer: give it ${where}. "Mark done" tells it to continue with "Done".`,
      });
      store.notify({
        appId: app?.id ?? null,
        source: device ? 'device' : (ask.role ?? 'agent'),
        text: `${who} asks: ${ask.title}`,
        link,
      });
      if (ask.sessionId) opts.hold?.(ask.sessionId, true);
      map[ask.id] = need.id;
      changed = true;
      continue;
    }
    const need = store.need(needId);
    if (!need || need.status === 'resolved') {
      const ev = store.events({ type: 'needs.resolved', subject: needId, limit: 1 })[0];
      let note = 'Done';
      try {
        note = String((JSON.parse(String(ev?.data ?? '{}')) as { note?: string }).note || 'Done');
      } catch {
        /* keep Done */
      }
      answerAsk(control, ask.id, note);
    }
  }
  for (const [askId, needId] of Object.entries(map)) {
    const ans = readAnswer(control, askId);
    if (!ans) continue;
    const need = store.need(needId);
    if (need && need.status !== 'resolved')
      store.resolveNeed(
        needId,
        ans.text === ASK_TIMED_OUT ? 'No answer in time: the agent went on with its safest assumption' : 'Answered',
      );
    const sessionId = readAsk(control, askId)?.sessionId;
    if (sessionId) opts.hold?.(sessionId, false);
    delete map[askId];
    changed = true;
  }
  if (changed) store.setSetting(MAP_KEY, map);
}

/** Open questions with their Needs-you item, for answering them where the item shows (the Pipeline). */
export function askNeeds(
  store: Store,
  control: string,
): { askId: string; needId: string; kind: Ask['kind']; options: string[]; who: string }[] {
  const map = store.getSetting<Record<string, string>>(MAP_KEY, {});
  return pendingAsks(control)
    .filter((a) => map[a.id])
    .map((a) => ({ askId: a.id, needId: map[a.id] as string, kind: a.kind, options: a.options, who: askerLabel(a) }));
}

/** Polls the control folder every 2 s (only reads a directory listing when nothing is pending). */
export function startAskBridge(store: Store, control: string, opts: AskBridgeOpts = {}, everyMs = 2000): () => void {
  const timer = setInterval(() => {
    try {
      syncAsks(store, control, opts);
    } catch {
      /* next pass */
    }
  }, everyMs);
  timer.unref?.();
  return () => clearInterval(timer);
}

// ---------------------------------------------------------------- lab views

export interface LabDevice extends DeviceInfo {
  /** App name when the foreground package belongs to one of your apps' builds (by package id in its folder). */
  appName: string | null;
  /** The device a QA agent is driving now. */
  driving: { appId: string | null; appName: string | null } | null;
}

/** Package id of an app (Android applicationId), from its build files. */
export function packageOf(appPath: string): string | null {
  for (const f of [
    'android/app/build.gradle.kts',
    'android/app/build.gradle',
    'app/build.gradle.kts',
    'app/build.gradle',
    'app.json',
  ]) {
    try {
      const t = readFileSync(join(appPath, f), 'utf8');
      const m = /applicationId\s*=?\s*["']([\w.]+)["']/.exec(t) ?? /"package"\s*:\s*"([\w.]+)"/.exec(t);
      if (m?.[1]) return m[1];
    } catch {
      /* next */
    }
  }
  return null;
}

export async function labOverview(store: Store, control: string, lab = localDevice()) {
  const apps = store.apps();
  const live = liveSessions(control).map((l) => {
    const app = appOfPath(apps, l.cwd);
    let shot: string | null = null;
    try {
      if (l.shot) shot = `data:image/png;base64,${readFileSync(l.shot).toString('base64')}`;
    } catch {
      /* gone */
    }
    return {
      pid: l.pid,
      appId: app?.id ?? null,
      appName: app?.name ?? null,
      color: app?.color ?? null,
      device: l.device,
      startedAt: l.startedAt,
      updatedAt: l.updatedAt,
      calls: l.calls.slice(-14).reverse(),
      shot,
    };
  });
  const pkgs = new Map(apps.map((a) => [packageOf(a.path), a] as const).filter(([p]) => !!p));
  let devices: LabDevice[] = [];
  let error: string | null = null;
  if (lab) {
    try {
      const rows = await lab.device.list();
      devices = await Promise.all(
        rows.map(async (r) => {
          const info = await lab.device.info(r.serial).catch(
            () =>
              ({
                ...r,
                manufacturer: null,
                android: null,
                api: null,
                screen: null,
                battery: null,
                app: null,
              }) as DeviceInfo,
          );
          const drv = live.find((l) => l.device === r.serial) ?? (rows.length === 1 ? live[0] : undefined);
          return {
            ...info,
            appName: (info.app && pkgs.get(info.app.packageName)?.name) ?? null,
            driving: drv ? { appId: drv.appId, appName: drv.appName } : null,
          };
        }),
      );
    } catch (e) {
      error = (e as Error).message;
    }
  }
  const asks = pendingAsks(control).map((a: Ask) => ({ ...a, appName: appOfPath(apps, a.cwd)?.name ?? null }));
  const runs = apps.map((a) => {
    const flows = readFlows(a.path);
    const history = readRuns(a.path, 6);
    const last = history[0];
    return {
      appId: a.id,
      name: a.name,
      color: a.color,
      packageId: packageOf(a.path),
      apk: (() => {
        const p = latestApk(a.path);
        return p ? relative(a.path, p) : null;
      })(),
      flows: flows.length,
      covered: [...new Set(flows.flatMap((f) => f.flow?.ac ?? []))].length,
      acs: acceptanceCriteria(a.path).length,
      bugs: openBugs(a.path).length,
      last: last
        ? {
            at: last.at,
            source: last.source,
            model: last.model,
            passed: last.flows.filter((f) => f.status === 'passed').length,
            failed: last.flows.filter((f) => f.status === 'failed').length,
            flows: last.flows.slice(0, 8),
          }
        : null,
      history: history.map((h) => ({
        at: h.at,
        source: h.source,
        passed: h.flows.filter((f) => f.status === 'passed').length,
        failed: h.flows.filter((f) => f.status === 'failed').length,
      })),
    };
  });
  return { adb: lab?.adb ?? null, error, devices, live, asks, runs };
}

/** A small PNG of the device screen, as a data URL (the lab's live thumbnail). */
export async function thumbnail(serial: string, maxSide = 360, lab = localDevice()): Promise<string | null> {
  if (!lab) return null;
  try {
    const png = await lab.device.screenshot(serial, maxSide);
    return `data:image/png;base64,${png.toString('base64')}`;
  } catch {
    return null;
  }
}
