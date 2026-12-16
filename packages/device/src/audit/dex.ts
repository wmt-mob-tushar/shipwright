// Copied from mobpilot @ 342bef1: packages/build-audit/src/dex.ts
// Do not edit here except imports; update by copying again from MobPilot.
/** Reads the string table and class/type descriptors of a classes*.dex file. */
export interface DexStrings {
  strings: string[];
  /** Type descriptors such as "Lcom/example/Foo;". */
  types: string[];
}

function uleb(buf: Buffer, p: number): [number, number] {
  let result = 0; let shift = 0; let b: number;
  do {
    b = buf[p++]!;
    result |= (b & 0x7f) << shift;
    shift += 7;
  } while (b & 0x80 && shift < 35);
  return [result, p];
}

export function readDex(buf: Buffer): DexStrings {
  if (buf.length < 0x70 || buf.toString('latin1', 0, 4) !== 'dex\n') throw new Error('Not a DEX file');
  const stringsSize = buf.readUInt32LE(0x38);
  const stringsOff = buf.readUInt32LE(0x3c);
  const typesSize = buf.readUInt32LE(0x40);
  const typesOff = buf.readUInt32LE(0x44);
  const strings: string[] = new Array(stringsSize);
  for (let i = 0; i < stringsSize; i++) {
    const at = stringsOff + i * 4;
    if (at + 4 > buf.length) { strings[i] = ''; continue; }
    const off = buf.readUInt32LE(at);
    if (off >= buf.length) { strings[i] = ''; continue; }
    const [, start] = uleb(buf, off);
    const end = buf.indexOf(0, start);
    // MUTF-8 is close enough to UTF-8 for scanning purposes.
    strings[i] = buf.toString('utf8', start, end < 0 ? Math.min(buf.length, start + 4096) : end);
  }
  const types: string[] = [];
  for (let i = 0; i < typesSize; i++) {
    const at = typesOff + i * 4;
    if (at + 4 > buf.length) break;
    const s = strings[buf.readUInt32LE(at)];
    if (s) types.push(s);
  }
  return { strings, types };
}
