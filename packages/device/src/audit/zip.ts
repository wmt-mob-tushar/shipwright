// Copied from mobpilot @ 342bef1: packages/build-audit/src/zip.ts
// Do not edit here except imports; update by copying again from MobPilot.
import { inflateRawSync } from 'node:zlib';

export interface ZipEntry {
  name: string;
  method: number;
  compressedSize: number;
  size: number;
  /** Offset of the entry's data in the archive (after the local header). */
  dataOffset: number;
}

/** Minimal read-only ZIP reader (APKs are ZIPs; no ZIP64 — APKs never need it in practice). */
export class Zip {
  readonly entries = new Map<string, ZipEntry>();
  /** Offset of the central directory — the APK Signing Block sits right before it. */
  readonly centralDirOffset: number;

  constructor(readonly buf: Buffer) {
    const eocd = findEocd(buf);
    const count = buf.readUInt16LE(eocd + 10);
    this.centralDirOffset = buf.readUInt32LE(eocd + 16);
    let p = this.centralDirOffset;
    for (let i = 0; i < count && p + 46 <= buf.length; i++) {
      if (buf.readUInt32LE(p) !== 0x02014b50) break;
      const method = buf.readUInt16LE(p + 10);
      const compressedSize = buf.readUInt32LE(p + 20);
      const size = buf.readUInt32LE(p + 24);
      const nameLen = buf.readUInt16LE(p + 28);
      const extraLen = buf.readUInt16LE(p + 30);
      const commentLen = buf.readUInt16LE(p + 32);
      const local = buf.readUInt32LE(p + 42);
      const name = buf.toString('utf8', p + 46, p + 46 + nameLen);
      if (local + 30 <= buf.length) {
        const dataOffset = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28);
        this.entries.set(name, { name, method, compressedSize, size, dataOffset });
      }
      p += 46 + nameLen + extraLen + commentLen;
    }
  }

  names(): string[] {
    return [...this.entries.keys()];
  }

  read(name: string): Buffer | undefined {
    const e = this.entries.get(name);
    if (!e) return undefined;
    const raw = this.buf.subarray(e.dataOffset, e.dataOffset + e.compressedSize);
    if (e.method === 0) return raw;
    if (e.method === 8) {
      try { return inflateRawSync(raw); } catch { return undefined; }
    }
    return undefined;
  }
}

function findEocd(buf: Buffer): number {
  const min = Math.max(0, buf.length - 65557);
  for (let i = buf.length - 22; i >= min; i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) return i;
  }
  throw new Error('Not a ZIP/APK file (end of central directory not found)');
}
