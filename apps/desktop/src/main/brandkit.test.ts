import { existsSync, mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { BRAND_DIR, icoFromPngs, KIT, writeBrandKit } from './brandkit';
import { assetsOf } from './publish';

/** A fake resizer: a PNG header that records the requested size. */
const fakePng = (size: number) => {
  const b = Buffer.alloc(33);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(b, 0);
  b.write('IHDR', 12, 'ascii');
  b.writeUInt32BE(size, 16);
  b.writeUInt32BE(size, 20);
  return b;
};

describe('brand kit', () => {
  it('writes every store, phone and web size from the approved logo, with a manifest, and the Assets tab lists it', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'sw-kit-'));
    const asked: [number, boolean][] = [];
    const files = await writeBrandKit(dir, fakePng(1024), {
      appName: 'Stillpoint',
      logoFile: 'docs/10-marketing/logos/quiet.png',
      resizer: {
        resize: (_png, size, jpg) => {
          asked.push([size, !!jpg]);
          return fakePng(size);
        },
      },
    });
    expect(files.length).toBe(KIT.length);
    for (const k of KIT) expect(existsSync(join(dir, BRAND_DIR, k.file))).toBe(true);
    expect(asked).toContainEqual([1024, true]);
    for (const s of [1024, 180, 120, 512, 192, 48, 16]) expect(asked.some(([x]) => x === s)).toBe(true);
    const manifest = JSON.parse(readFileSync(join(dir, BRAND_DIR, 'manifest.json'), 'utf8'));
    expect(manifest.app).toBe('Stillpoint');
    expect(manifest.files[0].file).toMatch(/^docs\/10-marketing\/brand\//);
    const ico = readFileSync(join(dir, BRAND_DIR, 'web/favicon.ico'));
    expect(ico.readUInt16LE(2)).toBe(1);
    expect(ico.readUInt16LE(4)).toBe(3);
    const listed = assetsOf(dir).filter((a) => a.group === 'brand');
    expect(listed.length).toBe(KIT.length);
    expect(listed[0]?.label).toBe('Logo and brand kit');
  });

  it('packs PNGs into an .ico directory', () => {
    const ico = icoFromPngs([
      { size: 16, png: fakePng(16) },
      { size: 256, png: fakePng(256) },
    ]);
    expect(ico.readUInt8(6)).toBe(16);
    expect(ico.readUInt8(22)).toBe(0); // 256 is stored as 0
    expect(ico.readUInt32LE(6 + 12)).toBe(6 + 32);
  });
});
