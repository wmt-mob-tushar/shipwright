// Copied from mobpilot @ 342bef1: packages/build-audit/src/elf.ts
// Do not edit here except imports; update by copying again from MobPilot.
/**
 * Smallest PT_LOAD alignment of an ELF shared object. 16 KB page-size devices need ≥ 16384.
 * Returns null when the file isn't a readable ELF.
 */
export function elfLoadAlignment(buf: Buffer): number | null {
  if (buf.length < 64 || buf.readUInt32BE(0) !== 0x7f454c46) return null;
  const is64 = buf[4] === 2;
  const le = buf[5] === 1;
  const u16 = (o: number) => (le ? buf.readUInt16LE(o) : buf.readUInt16BE(o));
  const u32 = (o: number) => (le ? buf.readUInt32LE(o) : buf.readUInt32BE(o));
  const u64 = (o: number) => Number(le ? buf.readBigUInt64LE(o) : buf.readBigUInt64BE(o));
  const phoff = is64 ? u64(0x20) : u32(0x1c);
  const phentsize = u16(is64 ? 0x36 : 0x2a);
  const phnum = u16(is64 ? 0x38 : 0x2c);
  let min: number | null = null;
  for (let i = 0; i < phnum; i++) {
    const h = phoff + i * phentsize;
    if (h + phentsize > buf.length) break;
    if (u32(h) !== 1) continue; // PT_LOAD
    const align = is64 ? u64(h + 0x30) : u32(h + 0x1c);
    min = min === null ? align : Math.min(min, align);
  }
  return min;
}
