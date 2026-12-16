// Copied from mobpilot @ 342bef1: packages/build-audit/src/arsc.ts
// Do not edit here except imports; update by copying again from MobPilot.
import { readStringPool } from './axml';

/** The global value string pool of resources.arsc (string resources, file paths, etc.). */
export function readArscStrings(buf: Buffer): string[] {
  if (buf.length < 20 || buf.readUInt16LE(0) !== 0x0002) return [];
  const p = buf.readUInt16LE(2);
  if (buf.readUInt16LE(p) !== 0x0001) return [];
  return readStringPool(buf, p);
}
