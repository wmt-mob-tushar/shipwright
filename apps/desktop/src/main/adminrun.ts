/**
 * Runs an app's admin panel (its `admin/` web app) locally so the Admin tab can show it inside Shipwright.
 * One server per app, started and stopped from the tab; installs dependencies first when they are missing.
 * Every server stops when Shipwright quits.
 */
import { type ChildProcess, spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';

export type AdminRunState = 'installing' | 'starting' | 'running' | 'exited';

export interface AdminRun {
  state: AdminRunState;
  port: number;
  startedAt: string;
  code: number | null;
  log: string[];
}

interface Live extends AdminRun {
  child: ChildProcess;
}

const MAX_LOG = 200;

/** `admin/` with a package.json: the module was built. */
export const adminBuilt = (appPath: string) => existsSync(join(appPath, 'admin', 'package.json'));

export function createAdminRunner(deps: {
  resolveBin: (name: string) => string | null;
  /** Probes the port (true once the dev server answers). */
  listening: (port: number) => Promise<boolean>;
  spawnFn?: typeof spawn;
}) {
  const runs = new Map<string, Live>();
  const sp = deps.spawnFn ?? spawn;

  const view = (r: Live | undefined): AdminRun | null =>
    r ? { state: r.state, port: r.port, startedAt: r.startedAt, code: r.code, log: r.log.slice(-40) } : null;

  const start = (appId: string, appPath: string, port: number): AdminRun => {
    const cur = runs.get(appId);
    if (cur && cur.state !== 'exited') return view(cur) as AdminRun;
    const dir = join(appPath, 'admin');
    if (!adminBuilt(appPath)) throw new Error('This app has no admin panel built yet (admin/package.json)');
    const bun = deps.resolveBin('bun');
    const pm = bun ? 'bun' : 'npm';
    const install = !existsSync(join(dir, 'node_modules'));
    const cmd = `${install ? `${pm} install && ` : ''}${pm} run dev`;
    const child = sp('bash', ['-lc', cmd], {
      cwd: dir,
      env: { ...process.env, PORT: String(port), BROWSER: 'none' },
      stdio: ['ignore', 'pipe', 'pipe'],
      detached: true,
    });
    const r: Live = {
      child,
      state: install ? 'installing' : 'starting',
      port,
      startedAt: new Date().toISOString(),
      code: null,
      log: [`$ ${cmd}`],
    };
    runs.set(appId, r);
    const add = (buf: Buffer) => {
      for (const line of buf.toString().split('\n')) {
        // biome-ignore lint/suspicious/noControlCharactersInRegex: strips terminal colour codes
        const clean = line.replace(/\u001b\[[0-9;]*m/g, '').trimEnd();
        if (!clean) continue;
        r.log.push(clean);
        if (r.state === 'installing' && /run dev|\bdev\b.*(next|vite)|ready|Local:/i.test(clean)) r.state = 'starting';
      }
      if (r.log.length > MAX_LOG) r.log.splice(0, r.log.length - MAX_LOG);
    };
    child.stdout?.on('data', add);
    child.stderr?.on('data', add);
    child.on('exit', (code) => {
      r.state = 'exited';
      r.code = code;
      r.log.push(`Exited${code === null ? '' : ` with code ${code}`}.`);
    });
    child.on('error', (e) => {
      r.state = 'exited';
      r.log.push(e.message);
    });
    return view(r) as AdminRun;
  };

  /** The run of an app, with `running` once its port answers. */
  const status = async (appId: string): Promise<AdminRun | null> => {
    const r = runs.get(appId);
    if (r && r.state !== 'exited' && r.state !== 'running' && (await deps.listening(r.port))) r.state = 'running';
    return view(r);
  };

  // The whole group (bash, the package manager and the dev server), else the child alone.
  const kill = (r: Live) => {
    if (r.child.pid)
      try {
        process.kill(-r.child.pid, 'SIGTERM');
        return;
      } catch {
        /* not a group leader: fall through */
      }
    r.child.kill('SIGTERM');
  };

  const stop = (appId: string): boolean => {
    const r = runs.get(appId);
    if (!r || r.state === 'exited') return false;
    kill(r);
    return true;
  };

  const stopAll = () => {
    for (const r of runs.values()) if (r.state !== 'exited') kill(r);
  };

  return { start, status, stop, stopAll };
}
