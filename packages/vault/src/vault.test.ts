import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { buildPack, focusFor, frontMatter, groupOf, indexVault, sessionTouches } from './index';

function fixture(): string {
  const root = mkdtempSync(join(tmpdir(), 'vault-'));
  const files: Record<string, string> = {
    'docs/03-prd.md': '# PRD\n\nPantryPal tracks food.\n\nSee [[scanner]] and [architecture](04-architecture.md).',
    'docs/04-architecture.md': '# Architecture\n\nSupabase with RLS.',
    'docs/05-modules/scanner.md':
      '---\nstatus: in build\nowner: flutter-dev\ndepends: [auth]\nfiles:\n  - lib/scanner/scanner_screen.dart\n---\n# Scanner\n\nScan barcodes. Uses `lib/scanner/scanner_screen.dart`.\n\n## Criteria\nGiven a barcode…',
    'docs/05-modules/auth.md': '# Auth\n\nEmail login. Backlinked from [[03-prd]].',
    'docs/08-bugs/scan-017.md': '# scan-017\n\nCrash in [[scanner]].',
    'lib/scanner/scanner_screen.dart': "import 'package:pantry/scanner/scanner_bloc.dart';\nclass S {}",
    'lib/scanner/scanner_bloc.dart': 'class B {}',
    'test/scanner_test.dart': "import '../lib/scanner/scanner_screen.dart';",
    'node_modules/x/readme.md': '# skip me',
    '.shipwright/progress.md': '# Progress\n\nScanner screen half done.',
    '.shipwright/context/ses_1.md': 'skip',
    '.shipwright/handoffs/2026-12-09-dev-ses1.md': '---\nsession: ses_1\n---\n# Handoff\n\nTouched [[scanner]].',
  };
  for (const [p, c] of Object.entries(files)) {
    mkdirSync(dirname(join(root, p)), { recursive: true });
    writeFileSync(join(root, p), c);
  }
  return root;
}

describe('vault', () => {
  it('groups paths like the design', () => {
    expect(groupOf('docs/05-modules/scanner.md')).toBe('modules');
    expect(groupOf('docs/08-bugs/scan-017.md')).toBe('bugs');
    expect(groupOf('lib/a/b.dart')).toBe('code');
    expect(groupOf('test/a_test.dart')).toBe('tests');
    expect(groupOf('.shipwright/handoffs/x.md')).toBe('sessions');
    expect(groupOf('docs/03-prd.md')).toBe('docs');
  });

  it('parses front matter lists', () => {
    const { props } = frontMatter('---\na: 1\nb: [x, y]\nc:\n  - p\n  - q\n---\nbody');
    expect(props).toEqual({ a: '1', b: ['x', 'y'], c: ['p', 'q'] });
  });

  it('indexes notes and links, skipping tool folders', () => {
    const v = indexVault(fixture());
    const ids = v.notes.map((n) => n.id);
    expect(ids).toContain('docs/05-modules/scanner.md');
    expect(ids).toContain('.shipwright/progress.md');
    expect(ids.some((i) => i.includes('node_modules') || i.includes('.shipwright/context'))).toBe(false);
    const has = (f: string, t: string) => v.links.some((l) => l.from === f && l.to === t);
    expect(has('docs/03-prd.md', 'docs/05-modules/scanner.md')).toBe(true); // wikilink by name
    expect(has('docs/03-prd.md', 'docs/04-architecture.md')).toBe(true); // markdown link
    expect(has('docs/05-modules/scanner.md', 'docs/05-modules/auth.md')).toBe(true); // depends
    expect(has('docs/05-modules/scanner.md', 'lib/scanner/scanner_screen.dart')).toBe(true); // files / mention
    expect(has('lib/scanner/scanner_screen.dart', 'lib/scanner/scanner_bloc.dart')).toBe(true); // dart package import
    expect(has('test/scanner_test.dart', 'lib/scanner/scanner_screen.dart')).toBe(true);
    expect(v.notes.find((n) => n.id === 'docs/05-modules/scanner.md')?.props.status).toBe('in build');
  });

  it('turns tool lines into read/wrote edges', () => {
    const root = fixture();
    const v = indexVault(root);
    const known = new Set(v.notes.map((n) => n.id));
    const t = sessionTouches(
      [
        { sessionId: 's1', text: `Read ${join(root, 'docs/05-modules/scanner.md')}` },
        { sessionId: 's1', text: `Edit ${join(root, 'lib/scanner/scanner_screen.dart')}` },
        { sessionId: 's1', text: 'Read lib/scanner/scanner_screen.dart' },
        { sessionId: 's2', text: 'shell cat docs/03-prd.md' },
        { sessionId: 's2', text: 'Grep scanner' },
      ],
      root,
      known,
    );
    expect(t).toContainEqual({ sessionId: 's1', path: 'docs/05-modules/scanner.md', kind: 'read' });
    expect(t).toContainEqual({ sessionId: 's1', path: 'lib/scanner/scanner_screen.dart', kind: 'wrote' });
    expect(t).toContainEqual({ sessionId: 's2', path: 'docs/03-prd.md', kind: 'read' });
    expect(t).toHaveLength(3);
  });

  it('builds a pack under budget and explains what it left out', () => {
    const v = indexVault(fixture());
    const focus = focusFor(v, 'Fix scanner crash on retry');
    expect(focus[0]).toBe('docs/05-modules/scanner.md');
    const p = buildPack(v, {
      title: 'scan-017 retry',
      focus,
      extra: [{ path: '.shipwright/progress.md', reason: 'progress checkpoint' }],
    });
    expect(p.tokens).toBeLessThanOrEqual(8000);
    expect(p.items[0]).toMatchObject({ path: 'docs/05-modules/scanner.md', reason: 'focus · whole note' });
    expect(p.items.map((i) => i.path)).toContain('docs/05-modules/auth.md');
    expect(p.items.map((i) => i.path)).toContain('docs/08-bugs/scan-017.md');
    expect(p.leftOut).toContainEqual({
      path: 'lib/scanner/scanner_screen.dart',
      reason: 'code · the agent asks CodeGraph instead',
    });
    expect(p.text).toContain('Context pack · scan-017 retry');
    const tiny = buildPack(v, { title: 't', focus, budget: 40 });
    expect(tiny.tokens).toBeLessThanOrEqual(40);
    expect(tiny.leftOut.some((x) => x.reason.startsWith('over the'))).toBe(true);
  });
});

describe('sessionTouches shell reads', () => {
  it("unwraps Codex's bash -lc commands", () => {
    const t = sessionTouches(
      [{ sessionId: 's1', text: "shell bash -lc 'sed -n 1,80p docs/03-prd.md'" }],
      '/app',
      new Set(['docs/03-prd.md']),
    );
    expect(t).toEqual([expect.objectContaining({ path: 'docs/03-prd.md', kind: 'read' })]);
  });
});
