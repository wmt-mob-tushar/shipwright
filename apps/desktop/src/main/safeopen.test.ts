import { chmodSync, mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { openablePath, safeOpenPath } from './safeopen';

describe('openablePath', () => {
  const dir = mkdtempSync(join(tmpdir(), 'sw-open-'));
  const file = (name: string, mode = 0o644) => {
    const p = join(dir, name);
    writeFileSync(p, '#!/bin/sh\necho hi\n');
    chmodSync(p, mode);
    return p;
  };

  it('opens folders and plain documents', () => {
    mkdirSync(join(dir, 'docs'));
    expect(openablePath(join(dir, 'docs')).ok).toBe(true);
    expect(openablePath(file('prd.md')).ok).toBe(true);
    expect(openablePath(file('t.jsonl')).ok).toBe(true);
  });

  it('refuses scripts, launchers, executables and relative paths', () => {
    expect(openablePath(file('run.sh')).ok).toBe(false);
    expect(openablePath(file('evil.desktop')).ok).toBe(false);
    expect(openablePath(file('notes.md.exe')).ok).toBe(false);
    expect(openablePath(file('looks-safe.md', 0o755)).ok).toBe(false);
    expect(openablePath('docs/prd.md').ok).toBe(false);
    expect(openablePath(join(dir, 'missing.md')).ok).toBe(false);
  });

  it('checks the symlink target, not the link name', () => {
    const target = file('payload.desktop');
    const link = join(dir, 'innocent.md');
    symlinkSync(target, link);
    // The link is named .md, but what would open is a .desktop file.
    expect(openablePath(link).ok).toBe(false);
  });

  it('only calls the opener when allowed', async () => {
    const opened: string[] = [];
    const open = async (p: string) => {
      opened.push(p);
      return '';
    };
    expect(await safeOpenPath(file('ok.md'), open)).toBe('');
    expect(await safeOpenPath(file('bad.sh', 0o755), open)).toMatch(/does not open|executable/);
    expect(opened).toHaveLength(1);
  });
});
