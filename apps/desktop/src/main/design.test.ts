import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { deriveScreens, designResponse, parseScreenName, readDesign, resolveDesignFile, safeRel } from './design';

/** A 1x1 PNG with its IHDR patched to the given size (the reader only looks at the header). */
const png = (w: number, h: number) => {
  const b = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
    'base64',
  );
  b.writeUInt32BE(w, 16);
  b.writeUInt32BE(h, 20);
  return b;
};

const app = (files: Record<string, string | Buffer>) => {
  const dir = mkdtempSync(join(tmpdir(), 'sw-design-'));
  for (const [rel, body] of Object.entries(files)) {
    const abs = join(dir, 'docs', '06-design', rel);
    mkdirSync(join(abs, '..'), { recursive: true });
    writeFileSync(abs, body);
  }
  return dir;
};

describe('readDesign', () => {
  it('reports a missing design folder', () => {
    const dir = mkdtempSync(join(tmpdir(), 'sw-design-'));
    expect(readDesign(dir)).toEqual({ exists: false, manifest: null, screens: [], warnings: [] });
  });

  it('parses screens.json, orders states and reads sizes, docs and the pen file', () => {
    const dir = app({
      'screens.json': JSON.stringify({
        pen: 'app.pen',
        tokens: 'tokens.json',
        screens: [
          { id: 'login-error', module: 'auth', name: 'Login', state: 'error', file: 'screens/auth/login-error.png' },
          {
            id: 'login',
            module: 'auth',
            name: 'Login',
            state: 'default',
            file: 'screens/auth/login.png',
            width: 390,
            height: 844,
            pencilNode: 'n:12',
            acs: ['AC-1', 'AC-2'],
          },
          { id: 'home', module: 'home', name: 'Home', state: 'default', file: 'screens/home/home.png' },
          { id: 'gone', module: 'home', name: 'Gone', state: 'empty', file: 'screens/home/gone.png' },
        ],
      }),
      'screens/auth/login.png': png(390, 844),
      'screens/auth/login-error.png': png(375, 812),
      'screens/home/home.png': png(390, 900),
      'app.pen': 'binary',
      'design-system.md': '# Tokens',
      'review.md': '# G4 review',
    });
    const d = readDesign(dir);
    expect(d.exists).toBe(true);
    expect(d.warnings).toEqual([]);
    expect(d.manifest?.pen).toBe('app.pen');
    expect(d.manifest?.tokens).toBe('tokens.json');
    expect(d.pen).toBe('app.pen');
    expect(d.designSystem).toBe('# Tokens');
    expect(d.review).toBe('# G4 review');
    expect(d.screens.map((s) => s.id)).toEqual(['login', 'login-error', 'home', 'gone']);
    const err = d.screens.find((s) => s.id === 'login-error')!;
    expect([err.width, err.height, err.exists]).toEqual([375, 812, true]);
    expect(err.mtime).toBeGreaterThan(0);
    expect(d.screens[0]).toMatchObject({ pencilNode: 'n:12', acs: ['AC-1', 'AC-2'], width: 390 });
    expect(d.screens.find((s) => s.id === 'gone')).toMatchObject({ exists: false, mtime: 0 });
  });

  it('skips invalid entries and reports bad JSON without throwing', () => {
    const bad = app({ 'screens.json': '{ nope', 'screens/a.png': png(10, 20) });
    const r = readDesign(bad);
    expect(r.warnings[0]).toMatch(/not valid JSON/);
    expect(r.screens.map((s) => s.file)).toEqual(['screens/a.png']);

    const partial = app({
      'screens.json': JSON.stringify({ screens: [{ id: 'x' }, { id: 'ok', module: 'm', name: 'Ok', file: 'ok.png' }] }),
    });
    const p = readDesign(partial);
    expect(p.screens.map((s) => [s.id, s.state])).toEqual([['ok', 'default']]);
    expect(p.warnings).toHaveLength(1);
  });

  it('derives screens from image files when screens.json is missing', () => {
    const dir = app({
      'screens/auth/login.png': png(390, 844),
      'screens/auth/login--empty.png': png(390, 844),
      'screens/auth/sign-up@error.png': png(390, 844),
      'screens/feed/feed.loading.png': png(390, 844),
      'splash@2x.png': png(780, 1688),
      'notes.txt': 'not an image',
      '.cache/hidden.png': png(1, 1),
    });
    const d = readDesign(dir);
    expect(d.manifest).toBeNull();
    expect(d.screens.map((s) => [s.module, s.name, s.state, s.file])).toEqual([
      ['auth', 'Login', 'default', 'screens/auth/login.png'],
      ['auth', 'Login', 'empty', 'screens/auth/login--empty.png'],
      ['auth', 'Sign up', 'error', 'screens/auth/sign-up@error.png'],
      ['feed', 'Feed', 'loading', 'screens/feed/feed.loading.png'],
      ['app', 'Splash', 'default', 'splash@2x.png'],
    ]);
    expect(d.screens[4]).toMatchObject({ width: 780, height: 1688, exists: true });
  });

  it('finds a lone .pen file before screens.json exists', () => {
    const d = readDesign(app({ 'leaf.pen': 'binary' }));
    expect(d).toMatchObject({ exists: true, screens: [], pen: 'leaf.pen' });
  });

  it('parses state suffixes', () => {
    expect(parseScreenName('checkout--offline')).toEqual({ name: 'Checkout', state: 'offline' });
    expect(parseScreenName('profile_edit')).toEqual({ name: 'Profile edit', state: 'default' });
    expect(parseScreenName('icon@3x')).toEqual({ name: 'Icon', state: 'default' });
    expect(deriveScreens(['a/b.png', 'a-b.png']).map((s) => s.id)).toEqual(['a-b', 'a-b-2']);
  });
});

describe('path safety', () => {
  it('rejects absolute paths and parent climbs', () => {
    expect(safeRel('../secret.png')).toBeNull();
    expect(safeRel('screens/../../x.png')).toBeNull();
    expect(safeRel('/etc/passwd')).toBeNull();
    expect(safeRel('C:\\x.png')).toBeNull();
    expect(safeRel('')).toBeNull();
    expect(safeRel('./screens//a.png')).toBe('screens/a.png');
  });

  it('drops manifest entries whose file leaves docs/06-design', () => {
    const dir = app({
      'screens.json': JSON.stringify({
        pen: '../../app.pen',
        screens: [
          { id: 'evil', module: 'm', name: 'Evil', state: 'default', file: '../../../etc/passwd' },
          { id: 'abs', module: 'm', name: 'Abs', state: 'default', file: '/etc/passwd' },
          { id: 'ok', module: 'm', name: 'Ok', state: 'default', file: 'ok.png' },
        ],
      }),
    });
    const d = readDesign(dir);
    expect(d.screens.map((s) => s.id)).toEqual(['ok']);
    expect(d.pen).toBeUndefined();
    expect(d.warnings.length).toBe(3);
  });

  it('only serves images inside docs/06-design', async () => {
    const dir = app({ 'screens/a.png': png(4, 4), 'secret.md': 'x' });
    writeFileSync(join(dir, 'outside.png'), png(1, 1));
    expect(resolveDesignFile(dir, '/screens/a.png')).toBe(join(dir, 'docs', '06-design', 'screens', 'a.png'));
    expect(resolveDesignFile(dir, '/..%2F..%2Foutside.png')).toBeNull();
    expect(resolveDesignFile(dir, '/%2E%2E/%2E%2E/outside.png')).toBeNull();
    const ok = await designResponse(dir, '/screens/a.png');
    expect(ok.status).toBe(200);
    expect(ok.headers.get('content-type')).toBe('image/png');
    expect((await designResponse(dir, '/../../outside.png')).status).toBe(404);
    expect((await designResponse(dir, '/secret.md')).status).toBe(404);
    expect((await designResponse(dir, '/missing.png')).status).toBe(404);
  });
});
