/**
 * Entry of the device MCP server process. Env: SHIPWRIGHT_DEVICE_PROFILE (device | cases | audit),
 * SHIPWRIGHT_DEVICE_CONTROL (control folder), SHIPWRIGHT_DEVICE_SERIAL (default device), SHIPWRIGHT_ADB,
 * SHIPWRIGHT_DEVICE_PHYSICAL_ONLY (1: real phones only, emulators left out).
 * The working directory is the agent's app folder.
 */
import { execAdbRunner, resolveAdb } from '../adb';
import { controlDir, LiveLog } from '../control';
import { Device } from '../device';
import { serveStdio } from './server';
import { buildTools, type ToolProfile } from './tools';

export function startDeviceMcp(env: NodeJS.ProcessEnv = process.env): void {
  const profile = (
    ['device', 'cases', 'audit', 'ask'].includes(env.SHIPWRIGHT_DEVICE_PROFILE ?? '')
      ? env.SHIPWRIGHT_DEVICE_PROFILE
      : 'device'
  ) as ToolProfile;
  const adb = resolveAdb(undefined, env);
  const device = new Device(
    adb
      ? execAdbRunner(adb)
      : async () => {
          throw new Error('adb not found: install the Android platform-tools (Settings › Startup check shows how)');
        },
    // Builds are tested on a real phone: emulators are not offered (SHIPWRIGHT_DEVICE_PHYSICAL_ONLY=1).
    { physicalOnly: env.SHIPWRIGHT_DEVICE_PHYSICAL_ONLY === '1' },
  );
  const control = controlDir(env);
  const cwd = process.cwd();
  const live = profile === 'device' ? new LiveLog(control, { cwd, profile }) : null;
  const tools = buildTools({
    device,
    cwd,
    control,
    profile,
    live,
    serial: env.SHIPWRIGHT_DEVICE_SERIAL || null,
    liveShots: env.SHIPWRIGHT_DEVICE_LIVE_SHOTS !== '0',
    ...(Number(env.SHIPWRIGHT_ASK_TIMEOUT_MIN) > 0
      ? { askTimeoutMs: Number(env.SHIPWRIGHT_ASK_TIMEOUT_MIN) * 60_000 }
      : {}),
    asker: {
      role: env.SHIPWRIGHT_ASK_ROLE || null,
      task: env.SHIPWRIGHT_ASK_TASK || null,
      sessionId: env.SHIPWRIGHT_ASK_SESSION || null,
    },
  });
  const short = (v: unknown) =>
    typeof v === 'string' ? (v.length > 40 ? `${v.slice(0, 37)}…` : v) : JSON.stringify(v);
  serveStdio(tools, {
    onCall: (name, args, r, ms) =>
      live?.call(
        {
          tool: name,
          summary: Object.entries(args)
            .filter(([k]) => k !== 'device' && k !== 'yaml' && k !== 'plan')
            .map(([k, v]) => `${k}=${short(v)}`)
            .join(' ')
            .slice(0, 160),
          ok: !r.isError,
          ms,
        },
        typeof args.device === 'string' ? args.device : null,
      ),
    onClose: () => live?.close(),
  });
  for (const sig of ['SIGTERM', 'SIGINT'] as const)
    process.on(sig, () => {
      live?.close();
      process.exit(0);
    });
}
