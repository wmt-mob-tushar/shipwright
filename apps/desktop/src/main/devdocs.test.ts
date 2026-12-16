import { mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { docPath, docsIndex, headingsOf, needlesOf, readDoc, searchDocs, sectionsMentioning } from './devdocs';
import { plainHeading, slugger, slugify } from './docslug';

const repo = () => {
  const root = mkdtempSync(join(tmpdir(), 'docs-'));
  const w = (p: string, text: string) => {
    mkdirSync(dirname(join(root, p)), { recursive: true });
    writeFileSync(join(root, p), text);
  };
  w('package.json', '{"name":"shipwright","workspaces":["apps/*"]}');
  w('secret.md', '# Outside docs\n');
  w('docs/PLATFORM.md', '# Platform\n');
  w('docs/build/README.md', '# Build docs\n\n## Reading order\n');
  w(
    'docs/build/04-session-manager.md',
    '# Session manager\n\nThe old doctor notes: `apps/desktop/src/main/doctor.ts`.\n',
  );
  w(
    'docs/build/architecture/backend.md',
    [
      '# Backend',
      '',
      '## Session doctor',
      'Code: `apps/desktop/src/main/doctor.ts`',
      '',
      '```ts',
      '# not a heading',
      '```',
      '',
      '## Pencil guard (`pencilguard.ts`)',
      'Code: `apps/desktop/src/main/pencilguard.ts`',
      '',
      '## Setup',
      '## Setup',
    ].join('\n'),
  );
  w('docs/build/architecture/overview.md', '# Overview\n\nTables: `session_lines`.\n');
  w('docs/research/agentic-landscape.md', '# Landscape\n\nPrompt caching saves tokens.\n');
  w('docs/research/img/x.md', '# image folder is skipped\n');
  w('docs/notes.txt', 'not markdown');
  return root;
};

describe('docslug', () => {
  it('makes GitHub-style anchors, unique in order', () => {
    expect(slugify('Pencil guard (pencilguard.ts)')).toBe('pencil-guard-pencilguardts');
    expect(slugify('Router: limits & cooling')).toBe('router-limits--cooling');
    const s = slugger();
    expect([s('Setup'), s('Setup'), s('Setup')]).toEqual(['setup', 'setup-1', 'setup-2']);
    expect(plainHeading('Pencil guard (`x.ts`) and [link](y.md) **bold**')).toBe('Pencil guard (x.ts) and link bold');
    expect(plainHeading('Table `session_lines`')).toBe('Table session_lines');
  });
});

describe('docPath (path guard)', () => {
  const root = repo();
  it('serves markdown inside docs/ only', () => {
    expect(docPath(root, 'docs/build/README.md')).toBe(join(root, 'docs/build/README.md'));
    for (const bad of [
      'secret.md',
      '../secret.md',
      'docs/../secret.md',
      'docs/../../etc/passwd.md',
      join(root, 'secret.md'),
      '/etc/passwd',
      'docs/notes.txt',
      'docs',
      '',
      'docs/x\0.md',
    ])
      expect(() => docPath(root, bad), bad).toThrow(/under docs/);
  });
  it('refuses a symlink that leaves docs/', () => {
    symlinkSync(join(root, 'secret.md'), join(root, 'docs', 'link.md'));
    expect(() => docPath(root, 'docs/link.md')).toThrow(/under docs/);
    expect(() => readDoc(root, 'docs/link.md')).toThrow();
  });
});

describe('docsIndex', () => {
  const root = repo();
  it('lists every docs/*.md, architecture first in reading order, then build (README first), research, other', () => {
    const idx = docsIndex(root);
    expect(idx.map((d) => d.path)).toEqual([
      'docs/build/architecture/overview.md',
      'docs/build/architecture/backend.md',
      'docs/build/README.md',
      'docs/build/04-session-manager.md',
      'docs/research/agentic-landscape.md',
      'docs/PLATFORM.md',
    ]);
    expect(idx.map((d) => d.group)).toEqual(['Architecture', 'Architecture', 'Build', 'Build', 'Research', 'Other']);
    const backend = idx.find((d) => d.path.endsWith('backend.md'));
    expect(backend?.title).toBe('Backend');
  });
  it('reads headings outside code fences with unique anchors', () => {
    const doc = readDoc(root, 'docs/build/architecture/backend.md');
    expect(doc.path).toBe('docs/build/architecture/backend.md');
    expect(doc.headings.map((h) => h.slug)).toEqual([
      'backend',
      'session-doctor',
      'pencil-guard-pencilguardts',
      'setup',
      'setup-1',
    ]);
    expect(headingsOf('~~~\n# no\n~~~\n### Yes ###').map((h) => [h.depth, h.text])).toEqual([[3, 'Yes']]);
  });
});

describe('deep links and search', () => {
  const root = repo();
  it('finds the section that mentions a map node, architecture docs first', () => {
    const doctor = sectionsMentioning(
      root,
      needlesOf({ kind: 'module', label: 'main/doctor.ts', path: 'apps/desktop/src/main/doctor.ts' }),
    );
    expect(doctor[0]).toMatchObject({ path: 'docs/build/architecture/backend.md', slug: 'session-doctor' });
    expect(doctor.map((d) => d.path)).toContain('docs/build/04-session-manager.md');
    const guard = sectionsMentioning(
      root,
      needlesOf({ kind: 'module', label: 'main/pencilguard.ts', path: 'apps/desktop/src/main/pencilguard.ts' }),
    );
    expect(guard[0]?.slug).toBe('pencil-guard-pencilguardts');
    const table = sectionsMentioning(root, needlesOf({ kind: 'table', label: 'session_lines', path: null }));
    expect(table[0]).toMatchObject({ path: 'docs/build/architecture/overview.md', slug: 'overview' });
    expect(needlesOf({ kind: 'module', label: 'main/index.ts', path: 'apps/desktop/src/main/index.ts' })).toEqual([
      'apps/desktop/src/main/index.ts',
    ]);
    expect(sectionsMentioning(root, [])).toEqual([]);
  });
  it('searches sections full-text (every word) with a snippet', () => {
    const hits = searchDocs(root, 'prompt CACHING');
    expect(hits[0]).toMatchObject({
      path: 'docs/research/agentic-landscape.md',
      snippet: 'Prompt caching saves tokens.',
    });
    expect(searchDocs(root, 'nothing-matches-this')).toEqual([]);
    expect(searchDocs(root, '  ')).toEqual([]);
  });
});
