// Copied from mobpilot @ 342bef1: packages/build-audit/src/axml.ts
// Do not edit here except imports; update by copying again from MobPilot.
/**
 * Decoder for Android's compiled binary XML (AndroidManifest.xml and res/xml/* inside an APK).
 * Attribute names are taken from the string pool, or from the resource map when an obfuscator
 * blanked them.
 */

export interface XmlNode {
  tag: string;
  attrs: Record<string, string>;
  children: XmlNode[];
  text?: string;
}

const RES_STRING_POOL = 0x0001;
const RES_XML = 0x0003;
const RES_XML_START_ELEMENT = 0x0102;
const RES_XML_END_ELEMENT = 0x0103;
const RES_XML_RESOURCE_MAP = 0x0180;
const RES_XML_CDATA = 0x0104;

/** android.R.attr ids for the attributes the audit reads. */
const ATTR_IDS: Record<number, string> = {
  0x01010001: 'label', 0x01010003: 'name', 0x01010006: 'permission', 0x0101000f: 'debuggable',
  0x01010010: 'exported', 0x0101020c: 'minSdkVersion', 0x01010270: 'targetSdkVersion', 0x01010271: 'maxSdkVersion',
  0x0101021b: 'versionCode', 0x0101021c: 'versionName', 0x01010272: 'testOnly', 0x01010280: 'allowBackup',
  0x010104ec: 'usesCleartextTraffic', 0x01010527: 'networkSecurityConfig', 0x01010572: 'compileSdkVersion',
  0x01010599: 'foregroundServiceType', 0x01010024: 'value', 0x01010026: 'resource', 0x0101000e: 'enabled',
  0x01010028: 'host', 0x01010027: 'scheme', 0x0101002a: 'path', 0x01010018: 'authorities',
};

export function readStringPool(buf: Buffer, start: number): string[] {
  const headerSize = buf.readUInt16LE(start + 2);
  const count = buf.readUInt32LE(start + 8);
  const flags = buf.readUInt32LE(start + 16);
  const stringsStart = buf.readUInt32LE(start + 20);
  const utf8 = (flags & 0x100) !== 0;
  const out: string[] = new Array(count);
  const base = start + stringsStart;
  for (let i = 0; i < count; i++) {
    const at = start + headerSize + i * 4;
    if (at + 4 > buf.length) { out[i] = ''; continue; }
    let p = base + buf.readUInt32LE(at);
    try {
      if (utf8) {
        // utf16 length, then utf8 byte length (each 1 or 2 bytes)
        p += (buf[p]! & 0x80) ? 2 : 1;
        let len = buf[p]!;
        if (len & 0x80) { len = ((len & 0x7f) << 8) | buf[p + 1]!; p += 2; } else p += 1;
        out[i] = buf.toString('utf8', p, p + len);
      } else {
        let len = buf.readUInt16LE(p);
        if (len & 0x8000) { len = ((len & 0x7fff) << 16) | buf.readUInt16LE(p + 2); p += 4; } else p += 2;
        out[i] = buf.toString('utf16le', p, p + len * 2);
      }
    } catch {
      out[i] = '';
    }
  }
  return out;
}

function typedValue(type: number, data: number, raw: string | undefined): string {
  if (raw !== undefined) return raw;
  switch (type) {
    case 0x12: return data !== 0 ? 'true' : 'false';
    case 0x10: return String(data | 0);
    case 0x11: return `0x${(data >>> 0).toString(16)}`;
    case 0x01: return `@0x${(data >>> 0).toString(16).padStart(8, '0')}`;
    case 0x02: return `?0x${(data >>> 0).toString(16).padStart(8, '0')}`;
    case 0x04: return String(new Float32Array(new Uint32Array([data]).buffer)[0]);
    default: return String(data >>> 0);
  }
}

export function parseAxml(buf: Buffer): XmlNode {
  if (buf.length < 8 || buf.readUInt16LE(0) !== RES_XML) throw new Error('Not a binary Android XML file');
  let strings: string[] = [];
  let resMap: number[] = [];
  const root: XmlNode = { tag: '#document', attrs: {}, children: [] };
  const stack: XmlNode[] = [root];
  let p = buf.readUInt16LE(2);
  while (p + 8 <= buf.length) {
    const type = buf.readUInt16LE(p);
    const headerSize = buf.readUInt16LE(p + 2);
    const size = buf.readUInt32LE(p + 4);
    if (size < 8) break;
    if (type === RES_STRING_POOL) strings = readStringPool(buf, p);
    else if (type === RES_XML_RESOURCE_MAP) {
      resMap = [];
      for (let q = p + headerSize; q + 4 <= p + size; q += 4) resMap.push(buf.readUInt32LE(q));
    } else if (type === RES_XML_START_ELEMENT) {
      const ext = p + headerSize;
      const name = strings[buf.readUInt32LE(ext + 4)] ?? '';
      const attrStart = buf.readUInt16LE(ext + 8);
      const attrSize = buf.readUInt16LE(ext + 10) || 20;
      const attrCount = buf.readUInt16LE(ext + 12);
      const node: XmlNode = { tag: name, attrs: {}, children: [] };
      for (let i = 0; i < attrCount; i++) {
        const a = ext + attrStart + i * attrSize;
        if (a + 20 > buf.length) break;
        const nameIdx = buf.readUInt32LE(a + 4);
        const rawIdx = buf.readUInt32LE(a + 8);
        const dataType = buf[a + 15]!;
        const data = buf.readUInt32LE(a + 16);
        const key = ATTR_IDS[resMap[nameIdx] ?? -1] ?? strings[nameIdx] ?? '';
        if (!key) continue;
        node.attrs[key] = typedValue(dataType, data, rawIdx !== 0xffffffff ? strings[rawIdx] : undefined);
      }
      stack[stack.length - 1]!.children.push(node);
      stack.push(node);
    } else if (type === RES_XML_CDATA) {
      const t = strings[buf.readUInt32LE(p + headerSize)];
      const cur = stack[stack.length - 1]!;
      if (t) cur.text = (cur.text ?? '') + t;
    } else if (type === RES_XML_END_ELEMENT) {
      if (stack.length > 1) stack.pop();
    }
    p += size;
  }
  return root;
}

/** Depth-first search for elements with the given tag. */
export function findAll(node: XmlNode, tag: string, out: XmlNode[] = []): XmlNode[] {
  for (const c of node.children) {
    if (c.tag === tag) out.push(c);
    findAll(c, tag, out);
  }
  return out;
}
