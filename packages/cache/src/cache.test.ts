import { Store } from '@shipwright/store';
import { describe, expect, it } from 'vitest';
import { connectRedis, createCache, RedisCache, type RedisLike, SqliteCache, TieredCache } from './index';

/** In-memory stand-in for a node-redis client: the same calls Shipwright makes. */
class FakeRedis implements RedisLike {
  kv = new Map<string, string>();
  sets = new Map<string, Set<string>>();
  ttl = new Map<string, number>();
  down = false;
  private check() {
    if (this.down) throw new Error('ECONNREFUSED');
  }
  async connect() {
    this.check();
  }
  async get(key: string) {
    this.check();
    return this.kv.get(key) ?? null;
  }
  async set(key: string, value: string) {
    this.check();
    this.kv.set(key, value);
    return 'OK';
  }
  async pExpire(key: string, ms: number) {
    this.ttl.set(key, ms);
    return 1;
  }
  async del(keys: string | string[]) {
    this.check();
    let n = 0;
    for (const k of Array.isArray(keys) ? keys : [keys]) {
      if (this.kv.delete(k)) n++;
      if (this.sets.delete(k)) n++;
    }
    return n;
  }
  async sAdd(key: string, members: string | string[]) {
    this.check();
    const s = this.sets.get(key) ?? new Set<string>();
    for (const m of Array.isArray(members) ? members : [members]) s.add(m);
    this.sets.set(key, s);
    return 1;
  }
  async sMembers(key: string) {
    this.check();
    return [...(this.sets.get(key) ?? [])];
  }
  async quit() {
    return 'OK';
  }
}

const db = () => new Store(':memory:');

describe('SqliteCache', () => {
  it('gets, sets, deletes and counts hits', async () => {
    const c = new SqliteCache(db());
    expect(await c.get('a')).toBeNull();
    await c.set('a', { n: 1 });
    expect(await c.get<{ n: number }>('a')).toEqual({ n: 1 });
    await c.del('a');
    expect(await c.get('a')).toBeNull();
    const s = await c.stats();
    expect(s).toMatchObject({ backend: 'sqlite', hits: 1, misses: 2, sets: 1, entries: 0 });
  });

  it('expires lazily on read and prunes', () => {
    let now = 1_000;
    const c = new SqliteCache(db(), () => now);
    c.setSync('short', 1, { ttlMs: 100 });
    c.setSync('long', 2, { ttlMs: 10_000 });
    c.setSync('forever', 3);
    now = 1_200;
    expect(c.getSync('short')).toBeNull();
    expect(c.getSync('long')).toBe(2);
    now = 20_000;
    expect(c.prune()).toBe(1);
    expect(c.count()).toBe(1);
    expect(c.getSync('forever')).toBe(3);
  });

  it('invalidates by tag', () => {
    const c = new SqliteCache(db());
    c.setSync('x', 1, { tags: ['app:a', 'role:pm'] });
    c.setSync('y', 2, { tags: ['app:b'] });
    c.setSync('z', 3, { tags: ['app:a1'] });
    expect(c.invalidateTagSync('app:a')).toBe(1);
    expect(c.getSync('x')).toBeNull();
    expect(c.getSync('y')).toBe(2);
    expect(c.getSync('z')).toBe(3); // a tag that only starts the same is not touched
  });

  it('runs on the Store migration table', () => {
    const store = db();
    const c = new SqliteCache(store);
    c.setSync('k', 'v');
    const row = store.db.prepare('SELECT key, value FROM cache_entries').get() as { key: string; value: string };
    expect(row).toEqual({ key: 'k', value: '"v"' });
  });
});

describe('RedisCache (fake client)', () => {
  it('sets with TTL and tags, invalidates a tag and clears', async () => {
    const r = new FakeRedis();
    const c = new RedisCache(r);
    await c.set('k1', { a: 1 }, { ttlMs: 5000, tags: ['app:x'] });
    await c.set('k2', 2, { tags: ['app:y'] });
    expect(await c.get('k1')).toEqual({ a: 1 });
    expect(r.ttl.get('shipwright:cache:k1')).toBe(5000);
    expect(await c.invalidateTag('app:x')).toBe(1);
    expect(await c.get('k1')).toBeNull();
    expect((await c.stats()).entries).toBe(2); // the key set still lists k1 until clear
    await c.clear();
    expect(await c.get('k2')).toBeNull();
  });
});

describe('TieredCache / createCache', () => {
  it('uses SQLite only when no Redis URL is set', async () => {
    const { cache, ready } = createCache({ store: db() });
    await ready;
    expect(cache.hasRemote).toBe(false);
    cache.put('a', 1);
    expect(cache.peek('a')).toBe(1);
    expect((await cache.stats()).backend).toBe('sqlite');
  });

  it('writes through to Redis and copies a Redis hit into SQLite', async () => {
    const fake = new FakeRedis();
    const { cache, ready } = createCache({ store: db(), redisUrl: 'redis://x', connect: async () => fake });
    await ready;
    expect(cache.hasRemote).toBe(true);
    await cache.set('a', 'A', { tags: ['app:1'] });
    expect(fake.kv.has('shipwright:cache:a')).toBe(true);
    // Another machine wrote "b": only Redis has it.
    await new RedisCache(fake).set('b', 'B', { tags: ['app:1'] });
    expect(cache.peek('b')).toBeNull();
    expect(await cache.get('b')).toBe('B');
    expect(cache.peek('b')).toBe('B');
    expect(await cache.invalidateTag('app:1')).toBe(2);
    expect(await cache.get('a')).toBeNull();
    expect((await cache.stats()).backend).toBe('sqlite+redis');
  });

  it('falls back to SQLite with one warning when Redis cannot connect', async () => {
    const warnings: string[] = [];
    const { cache, ready } = createCache({
      store: db(),
      redisUrl: 'redis://127.0.0.1:1',
      connect: async () => {
        throw new Error('ECONNREFUSED');
      },
      warn: (m) => warnings.push(m),
    });
    await ready;
    expect(cache.hasRemote).toBe(false);
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toMatch(/not reachable/);
    await cache.set('a', 1);
    expect(await cache.get('a')).toBe(1);
  });

  it('drops Redis after an error mid-run and keeps working', async () => {
    const fake = new FakeRedis();
    const warnings: string[] = [];
    const { cache, ready } = createCache({
      store: db(),
      redisUrl: 'redis://x',
      connect: async () => fake,
      warn: (m) => warnings.push(m),
    });
    await ready;
    fake.down = true;
    await cache.set('a', 1);
    expect(cache.hasRemote).toBe(false);
    expect(warnings[0]).toMatch(/stopped/);
    expect(await cache.get('a')).toBe(1);
  });

  it('loads node-redis lazily and rejects an unreachable server', async () => {
    await expect(connectRedis('redis://127.0.0.1:1', 800)).rejects.toThrow();
  });

  it('prunes on a timer that does not hold the process', () => {
    const c = new TieredCache(new SqliteCache(db()));
    const stop = c.startPruning(10);
    stop();
  });
});
