import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parseModuleDoc, readModules, toDag } from './modules';

describe('module contracts (docs/05-modules)', () => {
  it('reads id and depends from front matter, inline or as a YAML list', () => {
    expect(
      parseModuleDoc('---\nid: auth\nstatus: todo\ndepends: [foundation, profile]\n---\n# Auth\n', 'x.md'),
    ).toEqual({
      id: 'auth',
      title: 'Auth',
      depends: ['foundation', 'profile'],
      file: 'x.md',
    });
    const yaml = parseModuleDoc('---\nid: feed\ndepends:\n  - auth\n  - "profile"\nfiles: [lib/feed]\n---\n', 'f.md');
    expect(yaml.depends).toEqual(['auth', 'profile']);
  });

  it('falls back to a heading block in the body, then to the file name', () => {
    const body = parseModuleDoc(
      '# Care plan\n\n**ID:** care-plan\n**Depends on:** identify, my-garden\n\n## Scope\n',
      'docs/05-modules/cp.md',
    );
    expect(body).toMatchObject({ id: 'care-plan', title: 'Care plan', depends: ['identify', 'my-garden'] });
    const bare = parseModuleDoc('# Paywall\n\nNo metadata here.\n', 'docs/05-modules/paywall.md');
    expect(bare).toMatchObject({ id: 'paywall', depends: [] });
    const wiki = parseModuleDoc('---\ndepends: [[[auth]], [[03-prd]]]\n---\n', 'docs/05-modules/feed.md');
    expect(wiki.id).toBe('feed');
    expect(wiki.depends).toEqual(['auth', '03-prd']);
  });

  it('ignores Windows line ends, self-dependencies and "none"', () => {
    const m = parseModuleDoc('---\r\nid: a\r\ndepends: [a, none]\r\n---\r\n', 'a.md');
    expect(m.depends).toEqual([]);
  });

  it('drops dependencies that are not modules and edges that close a cycle', () => {
    const dag = toDag([
      { id: 'a', title: 'a', depends: ['b', '03-prd'], file: 'a.md' },
      { id: 'b', title: 'b', depends: ['a'], file: 'b.md' },
      { id: 'c', title: 'c', depends: ['a', 'b'], file: 'c.md' },
    ]);
    expect(dag.find((m) => m.id === 'a')?.depends).toEqual(['b']);
    expect(dag.find((m) => m.id === 'b')?.depends).toEqual([]);
    expect(dag.find((m) => m.id === 'c')?.depends).toEqual(['a', 'b']);
  });

  it('reads a folder in dependency order and skips README and foundation', () => {
    const dir = mkdtempSync(join(tmpdir(), 'mods-'));
    const mods = join(dir, 'docs', '05-modules');
    mkdirSync(mods, { recursive: true });
    writeFileSync(join(mods, 'README.md'), '# Modules\n');
    writeFileSync(join(mods, 'foundation.md'), '---\nid: foundation\n---\n');
    writeFileSync(join(mods, 'a-feed.md'), '---\nid: feed\ndepends: [auth, foundation]\n---\n# Feed\n');
    writeFileSync(join(mods, 'b-auth.md'), '---\nid: auth\ndepends: [03-prd]\n---\n# Auth\n');
    writeFileSync(join(mods, 'c-auth-copy.md'), '---\nid: auth\n---\n');
    const list = readModules(dir);
    expect(list.map((m) => m.id)).toEqual(['auth', 'feed']);
    expect(list[1]).toMatchObject({ depends: ['auth'], file: 'docs/05-modules/a-feed.md' });
    expect(readModules(join(dir, 'nope'))).toEqual([]);
  });
});
