import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { readUiResearch } from './madeby';
import { UI_MOODBOARD, UI_RESEARCH, uiResearchProblems } from './pipeline';

const png = (w: number, h: number) => {
  const b = Buffer.alloc(33);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(b, 0);
  b.write('IHDR', 12, 'ascii');
  b.writeUInt32BE(w, 16);
  b.writeUInt32BE(h, 20);
  return b;
};

const md = `Direction: Calm, photo-first, big type; the redesign is the hero.

## References
| Source | App or shot | Link | What to learn |
|---|---|---|---|
${Array.from({ length: 6 }, (_, i) => `| ${i % 2 ? 'Dribbble' : 'Mobbin'} | App ${i} | https://example.com/r${i} | Lesson ${i} |`).join('\n')}

## Patterns per screen
- Home: …
`;

describe('UI research', () => {
  it('needs links, a direction and the Pencil moodboard; the Design tab reads them', () => {
    const dir = mkdtempSync(join(tmpdir(), 'sw-uir-'));
    expect(uiResearchProblems(dir)).toEqual([`${UI_RESEARCH} is missing`]);
    mkdirSync(join(dir, 'docs/06-design/research'), { recursive: true });
    writeFileSync(join(dir, UI_RESEARCH), 'Direction: x\n\nhttps://a.com only');
    const p = uiResearchProblems(dir);
    expect(p.some((x) => /at least 6 reference links/.test(x))).toBe(true);
    expect(p.some((x) => /moodboard\.png is missing/.test(x))).toBe(true);
    writeFileSync(join(dir, UI_RESEARCH), md);
    writeFileSync(join(dir, UI_MOODBOARD), png(2400, 1600));
    expect(uiResearchProblems(dir)).toEqual([]);

    const r = readUiResearch(dir, (f) => {
      try {
        return readFileSync(f);
      } catch {
        return null;
      }
    });
    expect(r?.direction).toMatch(/^Calm, photo-first/);
    expect(r?.references).toHaveLength(6);
    expect(r?.references[1]).toEqual({
      source: 'Dribbble',
      name: 'App 1',
      link: 'https://example.com/r1',
      lesson: 'Lesson 1',
    });
    expect(r?.moodboard).toMatch(/^data:image\/png;base64,/);
  });
});
