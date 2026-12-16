import { EventEmitter } from 'node:events';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { adminBuilt, createAdminRunner } from './adminrun';

const fakeChild = () => {
  const c = Object.assign(new EventEmitter(), {
    stdout: new EventEmitter(),
    stderr: new EventEmitter(),
    pid: undefined as number | undefined,
    killed: false,
    kill: () => {
      c.killed = true;
      c.emit('exit', null);
      return true;
    },
  });
  return c;
};

describe('admin runner', () => {
  it('installs when needed, runs the dev server on the port, reports running, and stops', async () => {
    const app = mkdtempSync(join(tmpdir(), 'sw-admin-'));
    expect(adminBuilt(app)).toBe(false);
    let up = false;
    const calls: { cmd: string; args: string[]; env: NodeJS.ProcessEnv; cwd: string }[] = [];
    const child = fakeChild();
    const runner = createAdminRunner({
      resolveBin: (n) => (n === 'bun' ? '/usr/bin/bun' : null),
      listening: async () => up,
      // biome-ignore lint/suspicious/noExplicitAny: a fake spawn is enough here
      spawnFn: ((cmd: string, args: string[], o: any) => {
        calls.push({ cmd, args, env: o.env, cwd: o.cwd });
        return child;
        // biome-ignore lint/suspicious/noExplicitAny: a fake spawn is enough here
      }) as any,
    });
    expect(() => runner.start('a', app, 3100)).toThrow(/no admin panel built/);
    mkdirSync(join(app, 'admin'));
    writeFileSync(join(app, 'admin', 'package.json'), '{"scripts":{"dev":"next dev -p 3100"}}');
    expect(adminBuilt(app)).toBe(true);
    const r = runner.start('a', app, 3100);
    expect(r.state).toBe('installing');
    expect(calls[0]?.args[1]).toBe('bun install && bun run dev');
    expect(calls[0]?.env.PORT).toBe('3100');
    expect(calls[0]?.cwd).toBe(join(app, 'admin'));
    // A second start while it runs does not spawn again.
    runner.start('a', app, 3100);
    expect(calls).toHaveLength(1);
    child.stdout.emit('data', Buffer.from('\u001b[32mready\u001b[0m - started server on 0.0.0.0:3100\n'));
    up = true;
    const s = await runner.status('a');
    expect(s?.state).toBe('running');
    expect(s?.log.at(-1)).toBe('ready - started server on 0.0.0.0:3100');
    expect(runner.stop('a')).toBe(true);
    expect((await runner.status('a'))?.state).toBe('exited');
  });
});
