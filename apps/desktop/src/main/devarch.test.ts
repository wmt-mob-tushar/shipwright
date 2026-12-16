import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { findRepoRoot, headerDoc, readRepoFile, scanArchitecture } from './devarch';

const repo = () => {
  const root = mkdtempSync(join(tmpdir(), 'arch-'));
  const w = (p: string, text: string) => {
    mkdirSync(dirname(join(root, p)), { recursive: true });
    writeFileSync(join(root, p), text);
  };
  w('package.json', JSON.stringify({ name: 'shipwright', workspaces: ['apps/*', 'packages/*'] }));
  w('packages/store/package.json', JSON.stringify({ name: '@shipwright/store' }));
  w(
    'packages/store/src/index.ts',
    '/** SQLite store. */\nconst x = `CREATE TABLE IF NOT EXISTS events(seq INTEGER)`;\n',
  );
  w('packages/store/src/store.test.ts', '// test\n');
  w(
    'packages/sessions/package.json',
    JSON.stringify({ name: '@shipwright/sessions', dependencies: { '@shipwright/store': 'workspace:*' } }),
  );
  w('packages/sessions/src/index.ts', "/** Sessions. */\nexport const b = { bin: 'claude' };\n");
  w('apps/desktop/src/main/index.ts', '/** Electron main. */\n');
  w(
    'apps/desktop/src/main/engine.ts',
    "/**\n * The engine.\n * Second line.\n */\nimport { b } from '@shipwright/sessions';\nimport { t } from './tools';\nconst h = join(SHIPWRIGHT_HOME, 'mcp');\nstore.getSetting<boolean>('doctor.enabled', true);\n",
  );
  w('apps/desktop/src/main/tools.ts', "export const t = 'tools.pencil.command';\n");
  w('apps/desktop/src/main/engine.test.ts', "import { x } from './engine';\n");
  w('apps/desktop/src/renderer/src/main.tsx', "import type { AppRouter } from '../../main/engine';\n");
  w('apps/desktop/src/preload/index.ts', '\n');
  return root;
};

describe('scanArchitecture', () => {
  it('derives nodes and edges from package.json, imports and references', () => {
    const root = repo();
    expect(findRepoRoot(join(root, 'apps', 'desktop'))).toBe(root);
    const a = scanArchitecture(root);
    const has = (from: string, to: string, kind: string) =>
      a.edges.some((e) => e.from === from && e.to === to && e.kind === kind);
    expect(has('package:sessions', 'package:store', 'dep')).toBe(true);
    expect(has('module:engine', 'package:sessions', 'import')).toBe(true);
    expect(has('module:engine', 'module:tools', 'import')).toBe(true);
    expect(has('process:main', 'module:engine', 'contains')).toBe(true);
    expect(has('process:renderer', 'module:engine', 'ipc')).toBe(true);
    expect(has('package:sessions', 'cli:claude', 'spawns')).toBe(true);
    expect(has('module:tools', 'mcp:pencil', 'mcp')).toBe(true);
    expect(has('package:store', 'table:events', 'table')).toBe(true);
    expect(has('module:engine', 'folder:mcp', 'folder')).toBe(true);
    const engine = a.nodes.find((n) => n.id === 'module:engine');
    expect(engine?.doc).toBe('The engine. Second line.');
    expect(engine?.tests).toEqual(['apps/desktop/src/main/engine.test.ts']);
    expect(engine?.settings).toEqual(['doctor.enabled']);
    expect(a.nodes.find((n) => n.id === 'package:store')?.tests).toEqual(['packages/store/src/store.test.ts']);
  });
  it('reads repo files only', () => {
    const root = repo();
    expect(readRepoFile(root, 'apps/desktop/src/main/tools.ts').text).toContain('tools.pencil');
    expect(() => readRepoFile(root, '../etc/passwd')).toThrow(/Outside/);
    expect(headerDoc('// x\n/** Doc. */\ncode')).toBe('Doc.');
  });
});
