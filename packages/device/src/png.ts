/**
 * Small PNG codec for screenshots: decodes what `screencap -p` writes (8-bit grey/RGB/RGBA, not interlaced),
 * downscales by box averaging and encodes an RGB PNG. Image tokens grow with pixel count, so the agent gets a
 * phone screen at ~720 px tall (about 300 tokens) instead of 2400.
 */
import { deflateSync, inflateSync } from 'node:zlib';

export interface Rgba {
  width: number;
  height: number;
  /** 4 bytes per pixel. */
  data: Buffer;
}

const SIG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

export const isPng = (b: Buffer): boolean => b.length > 8 && b.subarray(0, 8).equals(SIG);

export function pngSize(b: Buffer): { width: number; height: number } | null {
  return isPng(b) && b.length >= 24 ? { width: b.readUInt32BE(16), height: b.readUInt32BE(20) } : null;
}

const paeth = (a: number, b: number, c: number): number => {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  return pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
};

export function decodePng(buf: Buffer): Rgba {
  // adb on some phones rewrites \n as \r\n in exec-out; undo it when the signature shows it.
  if (!isPng(buf) && buf.subarray(0, 9).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0d, 0x0a, 0x1a, 0x0d])))
    buf = Buffer.from(buf.toString('latin1').replace(/\r\n/g, '\n'), 'latin1');
  if (!isPng(buf)) throw new Error('not a PNG');
  let off = 8;
  let width = 0;
  let height = 0;
  let depth = 0;
  let type = 0;
  let interlace = 0;
  const idat: Buffer[] = [];
  while (off + 8 <= buf.length) {
    const len = buf.readUInt32BE(off);
    const kind = buf.toString('ascii', off + 4, off + 8);
    const body = buf.subarray(off + 8, off + 8 + len);
    if (kind === 'IHDR') {
      width = body.readUInt32BE(0);
      height = body.readUInt32BE(4);
      depth = body[8] ?? 0;
      type = body[9] ?? 0;
      interlace = body[12] ?? 0;
    } else if (kind === 'IDAT') idat.push(body);
    else if (kind === 'IEND') break;
    off += 12 + len;
  }
  const channels = ({ 0: 1, 2: 3, 4: 2, 6: 4 } as Record<number, number>)[type];
  if (depth !== 8 || !channels || interlace) throw new Error(`unsupported PNG (depth ${depth}, type ${type})`);
  const raw = inflateSync(Buffer.concat(idat));
  const stride = width * channels;
  const px = Buffer.alloc(stride * height);
  for (let y = 0; y < height; y++) {
    const f = raw[y * (stride + 1)] ?? 0;
    const src = y * (stride + 1) + 1;
    const row = y * stride;
    const prev = row - stride;
    for (let x = 0; x < stride; x++) {
      const v = raw[src + x] ?? 0;
      const a = x >= channels ? (px[row + x - channels] ?? 0) : 0;
      const b = y > 0 ? (px[prev + x] ?? 0) : 0;
      const c = y > 0 && x >= channels ? (px[prev + x - channels] ?? 0) : 0;
      px[row + x] =
        (f === 0 ? v : f === 1 ? v + a : f === 2 ? v + b : f === 3 ? v + ((a + b) >> 1) : v + paeth(a, b, c)) & 255;
    }
  }
  const data = Buffer.alloc(width * height * 4);
  for (let i = 0, j = 0; i < width * height; i++, j += channels) {
    const g = px[j] ?? 0;
    data[i * 4] = channels >= 3 ? g : g;
    data[i * 4 + 1] = channels >= 3 ? (px[j + 1] ?? 0) : g;
    data[i * 4 + 2] = channels >= 3 ? (px[j + 2] ?? 0) : g;
    data[i * 4 + 3] = channels === 4 ? (px[j + 3] ?? 255) : channels === 2 ? (px[j + 1] ?? 255) : 255;
  }
  return { width, height, data };
}

/** Box-filter downscale so the longer side is at most `maxSide`. */
export function downscale(img: Rgba, maxSide: number): Rgba {
  const scale = Math.max(img.width, img.height) / maxSide;
  if (scale <= 1) return img;
  const w = Math.max(1, Math.round(img.width / scale));
  const h = Math.max(1, Math.round(img.height / scale));
  const out = Buffer.alloc(w * h * 4);
  for (let y = 0; y < h; y++) {
    const y0 = Math.floor((y * img.height) / h);
    const y1 = Math.max(y0 + 1, Math.floor(((y + 1) * img.height) / h));
    for (let x = 0; x < w; x++) {
      const x0 = Math.floor((x * img.width) / w);
      const x1 = Math.max(x0 + 1, Math.floor(((x + 1) * img.width) / w));
      const sum = [0, 0, 0, 0];
      // Sample at most 4×4 points per output pixel: plenty for a preview, and fast on 2400-px screens.
      const sy = Math.max(1, Math.floor((y1 - y0) / 4));
      const sx = Math.max(1, Math.floor((x1 - x0) / 4));
      let n = 0;
      for (let yy = y0; yy < y1; yy += sy)
        for (let xx = x0; xx < x1; xx += sx) {
          const i = (yy * img.width + xx) * 4;
          for (let k = 0; k < 4; k++) sum[k] = (sum[k] ?? 0) + (img.data[i + k] ?? 0);
          n++;
        }
      const o = (y * w + x) * 4;
      for (let k = 0; k < 4; k++) out[o + k] = Math.round((sum[k] ?? 0) / n);
    }
  }
  return { width: w, height: h, data: out };
}

const CRC = (() => {
  const t = new Int32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c;
  }
  return t;
})();

function crc32(b: Buffer): number {
  let c = -1;
  for (const byte of b) c = (CRC[(c ^ byte) & 255] as number) ^ (c >>> 8);
  return (c ^ -1) >>> 0;
}

function chunk(kind: string, body: Buffer): Buffer {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(body.length);
  const kb = Buffer.from(kind, 'ascii');
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([kb, body])));
  return Buffer.concat([len, kb, body, crc]);
}

/** Encodes RGB (alpha dropped) with filter 0 per row. */
export function encodePng(img: Rgba): Buffer {
  const stride = img.width * 3;
  const raw = Buffer.alloc((stride + 1) * img.height);
  for (let y = 0; y < img.height; y++)
    for (let x = 0; x < img.width; x++) {
      const i = (y * img.width + x) * 4;
      const o = y * (stride + 1) + 1 + x * 3;
      raw[o] = img.data[i] ?? 0;
      raw[o + 1] = img.data[i + 1] ?? 0;
      raw[o + 2] = img.data[i + 2] ?? 0;
    }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(img.width, 0);
  ihdr.writeUInt32BE(img.height, 4);
  ihdr[8] = 8;
  ihdr[9] = 2;
  return Buffer.concat([
    SIG,
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw, { level: 6 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

/** A PNG made smaller (unchanged when it already fits or can't be decoded). */
export function shrinkPng(png: Buffer, maxSide: number): Buffer {
  const size = pngSize(png);
  if (size && Math.max(size.width, size.height) <= maxSide) return png;
  try {
    return encodePng(downscale(decodePng(png), maxSide));
  } catch {
    return png;
  }
}
