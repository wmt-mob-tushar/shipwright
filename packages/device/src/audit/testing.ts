// Copied from mobpilot @ 342bef1: packages/build-audit/src/testing.ts
// Do not edit here except imports; update by copying again from MobPilot.
/**
 * Builds small synthetic APKs for tests: a binary AndroidManifest.xml, a
 * classes.dex with the given strings/types and optional files, in a stored ZIP.
 */
import { deflateRawSync } from 'node:zlib';

export interface FakeElement { tag: string; attrs?: Record<string, string | number | boolean>; children?: FakeElement[] }

function u16(n: number) { const b = Buffer.alloc(2); b.writeUInt16LE(n); return b; }
function u32(n: number) { const b = Buffer.alloc(4); b.writeUInt32LE(n >>> 0); return b; }

export function encodeAxml(root: FakeElement): Buffer {
  const strings: string[] = [];
  const idx = (s: string) => { let i = strings.indexOf(s); if (i < 0) { i = strings.length; strings.push(s); } return i; };
  const ANDROID_NS = 'http://schemas.android.com/apk/res/android';
  idx(ANDROID_NS);
  const chunks: Buffer[] = [];
  const walk = (e: FakeElement) => {
    const attrs = Object.entries(e.attrs ?? {});
    const body: Buffer[] = [u32(0xffffffff), u32(idx(e.tag)), u16(20), u16(20), u16(attrs.length), u16(0), u16(0), u16(0)];
    for (const [k, v] of attrs) {
      let type = 0x03; let data = 0; let raw = 0xffffffff;
      if (typeof v === 'boolean') { type = 0x12; data = v ? 0xffffffff : 0; } else if (typeof v === 'number') { type = 0x10; data = v; } else { raw = idx(v); data = raw; }
      body.push(u32(idx(ANDROID_NS)), u32(idx(k)), u32(raw), u16(8), Buffer.from([0, type]), u32(data));
    }
    const b = Buffer.concat(body);
    chunks.push(Buffer.concat([u16(0x0102), u16(16), u32(16 + b.length), u32(1), u32(0xffffffff), b]));
    (e.children ?? []).forEach(walk);
    const end = Buffer.concat([u32(0xffffffff), u32(idx(e.tag))]);
    chunks.push(Buffer.concat([u16(0x0103), u16(16), u32(16 + end.length), u32(1), u32(0xffffffff), end]));
  };
  walk(root);
  // String pool (UTF-16)
  const data: Buffer[] = []; const offsets: number[] = []; let off = 0;
  for (const s of strings) { const b = Buffer.concat([u16(s.length), Buffer.from(s, 'utf16le'), u16(0)]); offsets.push(off); off += b.length; data.push(b); }
  let pad = Buffer.concat(data); if (pad.length % 4) pad = Buffer.concat([pad, Buffer.alloc(4 - (pad.length % 4))]);
  const header = 28; const stringsStart = header + offsets.length * 4;
  const pool = Buffer.concat([u16(0x0001), u16(header), u32(stringsStart + pad.length), u32(strings.length), u32(0), u32(0), u32(stringsStart), u32(0), ...offsets.map(u32), pad]);
  const bodyAll = Buffer.concat([pool, ...chunks]);
  return Buffer.concat([u16(0x0003), u16(8), u32(8 + bodyAll.length), bodyAll]);
}

export function encodeDex(strings: string[]): Buffer {
  const sorted = [...new Set(strings)];
  const header = Buffer.alloc(0x70);
  header.write('dex\n035\0', 0, 'latin1');
  const idsOff = 0x70;
  const typesList = sorted.map((s, i) => (s.startsWith('L') && s.endsWith(';') ? i : -1)).filter((i) => i >= 0);
  const typesOff = idsOff + sorted.length * 4;
  let dataOff = typesOff + typesList.length * 4;
  const ids: Buffer[] = []; const data: Buffer[] = [];
  for (const s of sorted) {
    const b = Buffer.concat([Buffer.from([Math.min(s.length, 127)]), Buffer.from(s, 'utf8'), Buffer.from([0])]);
    ids.push(u32(dataOff)); data.push(b); dataOff += b.length;
  }
  header.writeUInt32LE(sorted.length, 0x38); header.writeUInt32LE(idsOff, 0x3c);
  header.writeUInt32LE(typesList.length, 0x40); header.writeUInt32LE(typesOff, 0x44);
  return Buffer.concat([header, ...ids, ...typesList.map(u32), ...data]);
}

/** A minimal 64-bit ELF with one PT_LOAD segment of the given alignment. */
export function encodeElf(align: number): Buffer {
  const b = Buffer.alloc(64 + 56);
  b.writeUInt32BE(0x7f454c46, 0); b[4] = 2; b[5] = 1;
  b.writeBigUInt64LE(64n, 0x20); b.writeUInt16LE(56, 0x36); b.writeUInt16LE(1, 0x38);
  b.writeUInt32LE(1, 64); b.writeBigUInt64LE(BigInt(align), 64 + 0x30);
  return b;
}

export function zip(files: Record<string, Buffer | string>, opts: { deflate?: boolean } = {}): Buffer {
  const locals: Buffer[] = []; const central: Buffer[] = []; let off = 0;
  for (const [name, content] of Object.entries(files)) {
    const raw = Buffer.isBuffer(content) ? content : Buffer.from(content);
    const method = opts.deflate && !name.endsWith('.so') ? 8 : 0;
    const data = method === 8 ? deflateRawSync(raw) : raw;
    const n = Buffer.from(name);
    const local = Buffer.concat([u32(0x04034b50), u16(20), u16(0), u16(method), u32(0), u32(0), u32(data.length), u32(raw.length), u16(n.length), u16(0), n]);
    central.push(Buffer.concat([u32(0x02014b50), u16(20), u16(20), u16(0), u16(method), u32(0), u32(0), u32(data.length), u32(raw.length), u16(n.length), u16(0), u16(0), u16(0), u16(0), u32(0), u32(off), n]));
    locals.push(local, data); off += local.length + data.length;
  }
  const cd = Buffer.concat(central);
  const eocd = Buffer.concat([u32(0x06054b50), u16(0), u16(0), u16(central.length), u16(central.length), u32(cd.length), u32(off), u16(0)]);
  return Buffer.concat([...locals, cd, eocd]);
}

/** An APK with deliberate problems, used by the audit tests. */
export function riskyApk(): Buffer {
  const manifest = encodeAxml({
    tag: 'manifest', attrs: { package: 'com.acme.shop', versionCode: 42, versionName: '1.2.0' },
    children: [
      { tag: 'uses-sdk', attrs: { minSdkVersion: 24, targetSdkVersion: 34 } },
      ...['android.permission.INTERNET', 'android.permission.CAMERA', 'android.permission.READ_SMS', 'android.permission.READ_CONTACTS', 'com.google.android.gms.permission.AD_ID']
        .map((name) => ({ tag: 'uses-permission', attrs: { name } })),
      { tag: 'application', attrs: { debuggable: true, usesCleartextTraffic: true }, children: [
        { tag: 'activity', attrs: { name: '.MainActivity', exported: true }, children: [{ tag: 'intent-filter', children: [
          { tag: 'action', attrs: { name: 'android.intent.action.MAIN' } }, { tag: 'category', attrs: { name: 'android.intent.category.LAUNCHER' } }] }] },
        { tag: 'provider', attrs: { name: '.data.OrdersProvider', exported: true, authorities: 'com.acme.shop.orders' } },
      ] },
    ],
  });
  const dex = encodeDex([
    'Landroid/hardware/camera2/CameraManager;', 'Landroid/provider/Telephony;', 'Lcom/appsflyer/AppsFlyerLib;', 'Lcom/razorpay/Checkout;',
    'Lcom/facebook/login/LoginManager;', 'Lokhttp3/OkHttpClient;',
    'https://api.acme.com/v1/orders', 'http://staging.acme.com/api', 'https://api.appsflyer.com/install',
    // Fake credentials, assembled at runtime so secret scanners don't flag this file.
    'api/v1/users/{id}', ['sk', 'live', 'abcdefghijklmnopqrstuvwx1234'].join('_'), `AIza${'SyA1234567890abcdefghijklmnopqrstuv'}`,
  ]);
  return zip({ 'AndroidManifest.xml': manifest, 'classes.dex': dex, 'lib/arm64-v8a/libnative.so': encodeElf(4096), 'META-INF/CERT.RSA': 'CN=Android Debug' });
}
