/**
 * The brand kit: once a logo is approved, every size and format the stores, the phones and the web need, made from
 * the Pencil export (docs/10-marketing/logo.png) by resizing only, so nothing is redrawn by hand. Written to
 * docs/10-marketing/brand/ with a manifest.json, and shown in the app's Assets tab. A script: no tokens.
 */
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

export const BRAND_DIR = 'docs/10-marketing/brand';

export interface KitFile {
  file: string;
  size: number;
  format: 'png' | 'jpg' | 'ico';
  /** Where it is used. */
  use: string;
}

/** Every file in the kit: path under BRAND_DIR, pixel size, format, use. */
export const KIT: KitFile[] = [
  { file: 'logo-1024.png', size: 1024, format: 'png', use: 'Master logo (from Pencil)' },
  { file: 'logo-512.png', size: 512, format: 'png', use: 'Docs, slides, press kit' },
  { file: 'logo-1024.jpg', size: 1024, format: 'jpg', use: 'Social profile image' },
  // iOS AppIcon.appiconset (App Store, iPhone, iPad, Settings, Spotlight, Notifications)
  { file: 'ios/AppIcon-1024.png', size: 1024, format: 'png', use: 'iOS App Store' },
  { file: 'ios/AppIcon-180.png', size: 180, format: 'png', use: 'iPhone @3x' },
  { file: 'ios/AppIcon-167.png', size: 167, format: 'png', use: 'iPad Pro @2x' },
  { file: 'ios/AppIcon-152.png', size: 152, format: 'png', use: 'iPad @2x' },
  { file: 'ios/AppIcon-120.png', size: 120, format: 'png', use: 'iPhone @2x' },
  { file: 'ios/AppIcon-87.png', size: 87, format: 'png', use: 'Settings @3x' },
  { file: 'ios/AppIcon-80.png', size: 80, format: 'png', use: 'Spotlight @2x' },
  { file: 'ios/AppIcon-76.png', size: 76, format: 'png', use: 'iPad @1x' },
  { file: 'ios/AppIcon-60.png', size: 60, format: 'png', use: 'Notifications @3x' },
  { file: 'ios/AppIcon-58.png', size: 58, format: 'png', use: 'Settings @2x' },
  { file: 'ios/AppIcon-40.png', size: 40, format: 'png', use: 'Spotlight / Notifications @2x' },
  { file: 'ios/AppIcon-29.png', size: 29, format: 'png', use: 'Settings @1x' },
  { file: 'ios/AppIcon-20.png', size: 20, format: 'png', use: 'Notifications @1x' },
  // Android launcher (mipmap densities) and Google Play
  { file: 'android/play-store-512.png', size: 512, format: 'png', use: 'Google Play listing icon' },
  { file: 'android/mipmap-xxxhdpi/ic_launcher.png', size: 192, format: 'png', use: 'Launcher xxxhdpi' },
  { file: 'android/mipmap-xxhdpi/ic_launcher.png', size: 144, format: 'png', use: 'Launcher xxhdpi' },
  { file: 'android/mipmap-xhdpi/ic_launcher.png', size: 96, format: 'png', use: 'Launcher xhdpi' },
  { file: 'android/mipmap-hdpi/ic_launcher.png', size: 72, format: 'png', use: 'Launcher hdpi' },
  { file: 'android/mipmap-mdpi/ic_launcher.png', size: 48, format: 'png', use: 'Launcher mdpi' },
  // Web and PWA
  { file: 'web/icon-512.png', size: 512, format: 'png', use: 'PWA manifest' },
  { file: 'web/icon-192.png', size: 192, format: 'png', use: 'PWA manifest' },
  { file: 'web/apple-touch-icon.png', size: 180, format: 'png', use: 'Safari home screen' },
  { file: 'web/favicon-32.png', size: 32, format: 'png', use: 'Browser tab' },
  { file: 'web/favicon-16.png', size: 16, format: 'png', use: 'Browser tab' },
  { file: 'web/favicon.ico', size: 48, format: 'ico', use: 'Browser tab (16, 32, 48 in one file)' },
];

export interface Resizer {
  /** The source PNG resized to size×size, as PNG (or JPEG when `jpg`). */
  resize(png: Buffer, size: number, jpg?: boolean): Buffer | Promise<Buffer>;
}

/** Electron's own image scaler (main process only). */
export const electronResizer: Resizer = {
  async resize(png, size, jpg) {
    const { nativeImage } = await import('electron');
    const img = nativeImage.createFromBuffer(png).resize({ width: size, height: size, quality: 'best' });
    return jpg ? img.toJPEG(92) : img.toPNG();
  },
};

/** A .ico holding PNG images (Windows Vista and later, every browser). */
export function icoFromPngs(images: { size: number; png: Buffer }[]): Buffer {
  const head = Buffer.alloc(6 + 16 * images.length);
  head.writeUInt16LE(0, 0);
  head.writeUInt16LE(1, 2);
  head.writeUInt16LE(images.length, 4);
  let offset = head.length;
  images.forEach((im, i) => {
    const o = 6 + 16 * i;
    head.writeUInt8(im.size >= 256 ? 0 : im.size, o);
    head.writeUInt8(im.size >= 256 ? 0 : im.size, o + 1);
    head.writeUInt8(0, o + 2);
    head.writeUInt8(0, o + 3);
    head.writeUInt16LE(1, o + 4);
    head.writeUInt16LE(32, o + 6);
    head.writeUInt32LE(im.png.length, o + 8);
    head.writeUInt32LE(offset, o + 12);
    offset += im.png.length;
  });
  return Buffer.concat([head, ...images.map((i) => i.png)]);
}

/** Writes the whole kit from the approved logo PNG; replaces an older kit. Returns the files written. */
export async function writeBrandKit(
  appPath: string,
  logoPng: Buffer,
  opts: { appName: string; logoFile: string; resizer?: Resizer },
): Promise<KitFile[]> {
  const r = opts.resizer ?? electronResizer;
  const root = join(appPath, BRAND_DIR);
  if (existsSync(root)) rmSync(root, { recursive: true, force: true });
  const put = (rel: string, buf: Buffer) => {
    const p = join(root, rel);
    mkdirSync(dirname(p), { recursive: true });
    writeFileSync(p, buf);
  };
  for (const k of KIT) {
    if (k.format === 'ico') {
      const sizes = [16, 32, 48];
      const pngs = await Promise.all(sizes.map(async (size) => ({ size, png: await r.resize(logoPng, size) })));
      put(k.file, icoFromPngs(pngs));
    } else put(k.file, await r.resize(logoPng, k.size, k.format === 'jpg'));
  }
  writeFileSync(
    join(root, 'manifest.json'),
    `${JSON.stringify(
      {
        app: opts.appName,
        source: opts.logoFile,
        note: 'Made by resizing the approved logo exported from Pencil. Redraw in Pencil, approve again, and this kit is rebuilt.',
        files: KIT.map((k) => ({ ...k, file: `${BRAND_DIR}/${k.file}` })),
      },
      null,
      2,
    )}\n`,
  );
  return KIT;
}
