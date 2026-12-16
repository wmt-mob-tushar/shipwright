import { describe, expect, it } from 'vitest';
import { watchNetwork } from './network';

const until = async (ok: () => boolean, ms = 3000) => {
  const t0 = Date.now();
  while (!ok() && Date.now() - t0 < ms) await new Promise((r) => setTimeout(r, 10));
};

describe('network watch', () => {
  it('goes offline after two misses and back online after one success', async () => {
    let up = true;
    const changes: boolean[] = [];
    const w = watchNetwork({
      probe: async () => up,
      onChange: (o) => changes.push(o),
      everyMs: 10,
      offlineEveryMs: 10,
    });
    await new Promise((r) => setTimeout(r, 1050));
    expect(w.online()).toBe(true);
    up = false;
    await until(() => changes.length === 1);
    expect(changes).toEqual([false]);
    expect(w.state().offlineSince).not.toBeNull();
    up = true;
    await until(() => changes.length === 2);
    expect(changes).toEqual([false, true]);
    expect(w.online()).toBe(true);
    w.stop();
  });
});
