import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Store } from '@shipwright/store';
import { describe, expect, it } from 'vitest';
import { activeCanvas, callMcpTool, createPencilGuard, guardSteps, penPath } from './pencilguard';

const tmp = () => mkdtempSync(join(tmpdir(), 'pguard-'));

/** A fake Pencil MCP server: answers initialize and get_app_state with the active editor read from a file. */
const fakeServer = (dir: string, mode: 'ok' | 'down' = 'ok') => {
  const state = join(dir, 'active.txt');
  const script = join(dir, 'fake-pencil.mjs');
  writeFileSync(
    script,
    `import { readFileSync } from 'node:fs';
import { createInterface } from 'node:readline';
const out = (m) => process.stdout.write(JSON.stringify(m) + '\\n');
createInterface({ input: process.stdin }).on('line', (l) => {
  const m = JSON.parse(l);
  if (m.method === 'initialize') out({ jsonrpc: '2.0', id: m.id, result: { protocolVersion: '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'fake', version: '0' } } });
  if (m.method === 'tools/call') {
    if (${JSON.stringify(mode)} === 'down') return out({ jsonrpc: '2.0', id: m.id, result: { isError: true, content: [{ type: 'text', text: 'failed to connect to running Pencil app: desktop after 3 attempts: transport not connected' }] } });
    const [active, nodes] = readFileSync(${JSON.stringify(state)}, 'utf8').split('\\n');
    out({ jsonrpc: '2.0', id: m.id, result: { content: [{ type: 'text', text: '# Current App State\\n\\n## Canvas Editor\\n\\n- Currently active canvas editor: \`' + active.trim() + '\`\\n- Selected nodes: none' + (nodes ? '\\n- Top-level nodes: ' + nodes : '') }] } });
  }
});`,
  );
  return {
    server: { command: process.execPath, args: [script] },
    setActive: (p: string, nodes = '') => writeFileSync(state, `${p}\n${nodes}`),
  };
};

const app = (store: Store, dir: string) => {
  const path = join(dir, 'leafdoc');
  mkdirSync(join(path, 'docs', '06-design'), { recursive: true });
  const a = store.registerApp({ name: 'LeafDoc', path });
  return { appPath: path, id: a.id };
};

describe('activeCanvas', () => {
  it('reads the active editor from get_app_state text', () => {
    expect(activeCanvas('- Currently active canvas editor: `/home/u/.pencil/documents/x/pencil-new.pen`')).toBe(
      '/home/u/.pencil/documents/x/pencil-new.pen',
    );
    expect(activeCanvas('## Canvas Editor\n- No canvas editor is open')).toBeNull();
  });
});

describe('callMcpTool', () => {
  it('speaks MCP stdio to a server and returns the tool text', async () => {
    const dir = tmp();
    const f = fakeServer(dir);
    f.setActive('/a/b.pen');
    expect(activeCanvas(await callMcpTool(f.server, 'get_app_state'))).toBe('/a/b.pen');
  });
  it('rejects with the server error when Pencil is not running', async () => {
    const f = fakeServer(tmp(), 'down');
    await expect(callMcpTool(f.server, 'get_app_state')).rejects.toThrow(/transport not connected/);
  });
});

describe('createPencilGuard', () => {
  it('designs in a blank document Pencil has open, and keeps that document for the app', async () => {
    const dir = tmp();
    const store = new Store(join(dir, 'db.sqlite'));
    const { appPath, id } = app(store, dir);
    const other = store.registerApp({ name: 'Fernly', path: join(dir, 'fernly') });
    const f = fakeServer(dir);
    const blank = '/home/u/.pencil/documents/x/pencil-new.pen';
    f.setActive(blank, '`bi8Au` (frame): Frame [user visible]');
    const guard = createPencilGuard({ store, server: () => f.server, intervalMs: 60_000 });
    const ready: string[] = [];
    guard.onReady((x) => ready.push(x));

    expect(guard.check(id, appPath).status).toBe('checking');
    const ok = await guard.probe(id, appPath);
    expect(ok).toMatchObject({ status: 'ok', expected: blank });
    expect(guard.designFile(id, appPath)).toBe(blank);
    expect(ready).toEqual([id]);
    expect(store.needs()).toHaveLength(0);

    // Bound: another document is the wrong one now, and the blank one is LeafDoc's, not Fernly's.
    f.setActive('/home/u/designs/main.pen', '`a1` (frame): Home, `b2` (frame): Settings');
    const wrong = await guard.probe(id, appPath);
    expect(wrong.status).toBe('wrong-document');
    expect(guardSteps(wrong)).toContain(blank);
    expect(store.notifications(5)[0]?.link).toBe(`/apps/${id}/design`);
    f.setActive(blank, '`bi8Au` (frame): Frame');
    expect((await guard.probe(other.id, join(dir, 'fernly'))).message).toMatch(/LeafDoc's design file/);
    guard.close();
  });
  it('asks before designing in a document that already has designs, then uses it on "Use this file"', async () => {
    const dir = tmp();
    const store = new Store(join(dir, 'db.sqlite'));
    const { appPath, id } = app(store, dir);
    const f = fakeServer(dir);
    const busy = '/home/u/designs/main.pen';
    f.setActive(busy, '`a1` (frame): Home, `b2` (frame): Settings');
    const guard = createPencilGuard({ store, server: () => f.server, intervalMs: 60_000 });
    const st = await guard.probe(id, appPath);
    expect(st.status).toBe('confirm');
    expect(store.needs()[0]?.title).toMatch(/Use Pencil's open document/);
    expect(guardSteps(st)).toMatch(/Use this file/);
    // Contents not listed at all counts as "has designs" too.
    f.setActive(busy);
    expect((await guard.probe(id, appPath)).status).toBe('confirm');

    const used = await guard.use(id, appPath);
    expect(used).toMatchObject({ status: 'ok', expected: busy });
    expect(store.needs()).toHaveLength(0);
    guard.close();
  });
  it("keeps an app's own docs/06-design/app.pen when it exists", async () => {
    const dir = tmp();
    const store = new Store(join(dir, 'db.sqlite'));
    const { appPath, id } = app(store, dir);
    writeFileSync(penPath(appPath), 'x');
    const f = fakeServer(dir);
    f.setActive('/home/u/.pencil/documents/x/pencil-new.pen', '`bi8Au` (frame): Frame');
    const guard = createPencilGuard({ store, server: () => f.server, intervalMs: 60_000 });
    expect((await guard.probe(id, appPath)).status).toBe('wrong-document');
    f.setActive(penPath(appPath));
    expect((await guard.probe(id, appPath)).status).toBe('ok');
    guard.close();
  });
  it('says Pencil is not running', async () => {
    const dir = tmp();
    const store = new Store(join(dir, 'db.sqlite'));
    const { appPath, id } = app(store, dir);
    const f = fakeServer(dir, 'down');
    const guard = createPencilGuard({ store, server: () => f.server, intervalMs: 60_000, socketExists: () => true });
    const st = await guard.probe(id, appPath);
    expect(st.status).toBe('not-running');
    expect(guardSteps(st)).toMatch(/^Pencil is not running/);
    expect(store.needs()[0]?.detail).toMatch(/Pencil is not running/);
    guard.close();
  });
  it('tells you to restart Pencil when it runs but its socket file is gone', async () => {
    const dir = tmp();
    const store = new Store(join(dir, 'db.sqlite'));
    const { appPath, id } = app(store, dir);
    const guard = createPencilGuard({
      store,
      server: () => ({ command: 'x', args: [] }),
      appState: async () => {
        throw new Error('failed to connect to running Pencil app: desktop after 3 retries: transport not connected');
      },
      socketExists: () => false,
      intervalMs: 60_000,
    });
    const st = await guard.probe(id, appPath);
    expect(st).toMatchObject({ status: 'not-running', socketGone: true });
    expect(guardSteps(st)).toMatch(/Quit Pencil completely .* and open it again/);
    expect(store.needs()[0]?.title).toMatch(/^Restart Pencil/);
    expect(store.notifications(1)[0]?.text).not.toMatch(/(Pencil is not running.*){2}/);
    guard.close();
  });
  it('is off with pencil.guard = false', () => {
    const store = new Store(':memory:');
    store.setSetting('pencil.guard', false);
    const guard = createPencilGuard({ store, server: () => null });
    expect(guard.check('a', '/x').status).toBe('ok');
  });
});
