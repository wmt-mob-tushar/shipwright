import {
  closeSync,
  type Dirent,
  existsSync,
  type FSWatcher,
  openSync,
  readdirSync,
  readFileSync,
  readSync,
  statSync,
  watch,
} from 'node:fs';
import { readFile } from 'node:fs/promises';
import { extname, isAbsolute, join, resolve, sep } from 'node:path';
import { type DesignManifest, DesignScreen } from '@shipwright/shared';

/**
 * The design viewer's file side: reads what P4 Design wrote to <app>/docs/06-design (screens.json, the images,
 * design-system.md, review.md), and resolves image requests for the shipwright-design:// protocol. Nothing here
 * reads or writes outside docs/06-design.
 */

export const DESIGN_DIR = join('docs', '06-design');
export const DESIGN_SCHEME = 'shipwright-design';

const IMAGE_EXT = new Set(['.png', '.jpg', '.jpeg', '.svg', '.webp', '.gif']);
const MIME: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.svg': 'image/svg+xml',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
};
/** Known states first, in the order a designer reviews them; anything else after. */
export const STATE_ORDER = ['default', 'empty', 'loading', 'error', 'offline'];
const MAX_FILES = 2000;

export type ScreenOut = DesignScreen & {
  /** Whether the image file is on disk. */
  exists: boolean;
  /** File modified time (ms), used to bust the image cache when a designer re-exports. 0 if missing. */
  mtime: number;
};

export interface DesignRead {
  /** docs/06-design exists. */
  exists: boolean;
  /** The parsed screens.json, or null when it is missing (screens were derived from the image files). */
  manifest: DesignManifest | null;
  screens: ScreenOut[];
  /** design-system.md, if present. */
  designSystem?: string;
  /** review.md (the G4 design review), if present. */
  review?: string;
  /** The .pen file, relative to docs/06-design, if the manifest names one and it is on disk. */
  pen?: string;
  /** Problems found while reading (bad JSON, skipped entries, unsafe paths). */
  warnings: string[];
}

/**
 * A safe path relative to docs/06-design, normalised to forward slashes, or null when it is absolute, climbs out
 * with `..`, or is empty.
 */
export function safeRel(rel: string): string | null {
  if (typeof rel !== 'string') return null;
  const r = rel.replace(/\\/g, '/').trim();
  if (!r || isAbsolute(r) || /^[a-z]:/i.test(r) || r.startsWith('/')) return null;
  const parts = r.split('/').filter((p) => p && p !== '.');
  if (!parts.length || parts.some((p) => p === '..' || p.includes('\0'))) return null;
  return parts.join('/');
}

/** Absolute path of a file inside <appPath>/docs/06-design, or null if the path would leave that folder. */
export function resolveDesignFile(appPath: string, rel: string): string | null {
  let r = rel;
  try {
    r = decodeURIComponent(rel);
  } catch {
    return null;
  }
  const safe = safeRel(r.replace(/^\/+/, ''));
  if (!safe) return null;
  const root = resolve(appPath, DESIGN_DIR);
  const abs = resolve(root, safe);
  if (!abs.startsWith(root + sep)) return null;
  return abs;
}

const titleCase = (s: string) => {
  const t = s.replace(/[-_]+/g, ' ').replace(/\s+/g, ' ').trim();
  return t ? t[0]!.toUpperCase() + t.slice(1) : s;
};

/**
 * Splits a file's base name into screen name and state: "login--empty", "login@error" and "login.loading" give
 * the state after the marker; "login@2x" is a pixel ratio, not a state.
 */
export function parseScreenName(base: string): { name: string; state: string } {
  const m = /^(.+?)(?:--|@|\.)([a-z][a-z0-9-]*)$/i.exec(base);
  if (m && !/^\d+x$/i.test(m[2]!)) return { name: titleCase(m[1]!), state: m[2]!.toLowerCase() };
  return { name: titleCase(base.replace(/@\d+x$/i, '')), state: 'default' };
}

/** Image files under docs/06-design (relative paths), skipping dot folders. */
function listImages(root: string): string[] {
  const out: string[] = [];
  const walk = (dir: string, rel: string) => {
    if (out.length >= MAX_FILES) return;
    let entries: Dirent[];
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries.sort((a, b) => a.name.localeCompare(b.name))) {
      if (e.name.startsWith('.') || e.name === 'node_modules') continue;
      const r = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) walk(join(dir, e.name), r);
      else if (e.isFile() && IMAGE_EXT.has(extname(e.name).toLowerCase())) out.push(r);
    }
  };
  walk(root, '');
  return out;
}

/** Screens derived from image files when there is no screens.json. */
export function deriveScreens(files: string[]): DesignScreen[] {
  const ids = new Set<string>();
  return files.map((file) => {
    const parts = file.split('/');
    const inner = parts[0] === 'screens' ? parts.slice(1) : parts;
    const module = inner.length > 1 ? inner[0]! : 'app';
    const base = (parts[parts.length - 1] ?? file).replace(/\.[^.]+$/, '');
    const { name, state } = parseScreenName(base);
    let id = file
      .replace(/\.[^.]+$/, '')
      .replace(/[^a-z0-9]+/gi, '-')
      .replace(/^-|-$/g, '')
      .toLowerCase();
    while (ids.has(id)) id = `${id}-2`;
    ids.add(id);
    return { id, module, name, state, file };
  });
}

const stateRank = (s: string) => {
  const i = STATE_ORDER.indexOf(s.toLowerCase());
  return i === -1 ? STATE_ORDER.length : i;
};

/** Module order as first seen; inside a module, screens grouped by name (first seen) and states in review order. */
export function orderScreens<T extends { module: string; name: string; state: string }>(list: T[]): T[] {
  const mod = new Map<string, number>();
  const nameIdx = new Map<string, number>();
  list.forEach((s, i) => {
    if (!mod.has(s.module)) mod.set(s.module, i);
    const k = `${s.module}\0${s.name}`;
    if (!nameIdx.has(k)) nameIdx.set(k, i);
  });
  return list
    .map((s, i) => ({ s, i }))
    .sort(
      (a, b) =>
        mod.get(a.s.module)! - mod.get(b.s.module)! ||
        nameIdx.get(`${a.s.module}\0${a.s.name}`)! - nameIdx.get(`${b.s.module}\0${b.s.name}`)! ||
        stateRank(a.s.state) - stateRank(b.s.state) ||
        a.i - b.i,
    )
    .map((x) => x.s);
}

/** Pixel size from an image's bytes (PNG, JPEG, GIF, WebP, SVG), or null. */
export function imageSize(buf: Buffer, ext: string): { width: number; height: number } | null {
  try {
    if (ext === '.png' && buf.length >= 24 && buf.readUInt32BE(12) === 0x49484452)
      return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
    if (ext === '.gif' && buf.length >= 10) return { width: buf.readUInt16LE(6), height: buf.readUInt16LE(8) };
    if ((ext === '.jpg' || ext === '.jpeg') && buf[0] === 0xff && buf[1] === 0xd8) {
      let i = 2;
      while (i + 9 < buf.length) {
        if (buf[i] !== 0xff) {
          i++;
          continue;
        }
        const marker = buf[i + 1]!;
        const len = buf.readUInt16BE(i + 2);
        if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc)
          return { height: buf.readUInt16BE(i + 5), width: buf.readUInt16BE(i + 7) };
        i += 2 + len;
      }
      return null;
    }
    if (ext === '.webp' && buf.length >= 30 && buf.toString('ascii', 8, 12) === 'WEBP') {
      const chunk = buf.toString('ascii', 12, 16);
      if (chunk === 'VP8X') return { width: 1 + buf.readUIntLE(24, 3), height: 1 + buf.readUIntLE(27, 3) };
      if (chunk === 'VP8 ') return { width: buf.readUInt16LE(26) & 0x3fff, height: buf.readUInt16LE(28) & 0x3fff };
      if (chunk === 'VP8L') {
        const b = buf.readUInt32LE(21);
        return { width: (b & 0x3fff) + 1, height: ((b >> 14) & 0x3fff) + 1 };
      }
      return null;
    }
    if (ext === '.svg') {
      const head = buf.toString('utf8', 0, Math.min(buf.length, 4096));
      const tag = /<svg\b[^>]*>/i.exec(head)?.[0] ?? '';
      const num = (attr: string) => {
        const v = new RegExp(`\\b${attr}\\s*=\\s*["']\\s*([\\d.]+)(px)?\\s*["']`, 'i').exec(tag)?.[1];
        return v ? Number.parseFloat(v) : null;
      };
      const w = num('width');
      const h = num('height');
      if (w && h) return { width: w, height: h };
      const vb = /\bviewBox\s*=\s*["']\s*[-\d.]+[\s,]+[-\d.]+[\s,]+([\d.]+)[\s,]+([\d.]+)/i.exec(tag);
      if (vb) return { width: Number.parseFloat(vb[1]!), height: Number.parseFloat(vb[2]!) };
    }
  } catch {
    /* unreadable header */
  }
  return null;
}

const readText = (path: string): string | undefined => {
  try {
    return existsSync(path) ? readFileSync(path, 'utf8') : undefined;
  } catch {
    return undefined;
  }
};

/** Reads an app's docs/06-design. Never throws for a missing or broken folder: it reports what it could read. */
export function readDesign(appPath: string): DesignRead {
  const root = resolve(appPath, DESIGN_DIR);
  const warnings: string[] = [];
  if (!existsSync(root) || !statSync(root).isDirectory())
    return { exists: false, manifest: null, screens: [], warnings };

  let manifest: DesignManifest | null = null;
  let listed: DesignScreen[] | null = null;
  const manifestPath = join(root, 'screens.json');
  if (existsSync(manifestPath)) {
    let raw: unknown = null;
    try {
      raw = JSON.parse(readFileSync(manifestPath, 'utf8'));
    } catch (e) {
      warnings.push(`screens.json is not valid JSON (${(e as Error).message}); showing the image files instead.`);
    }
    if (raw && typeof raw === 'object' && Array.isArray((raw as { screens?: unknown }).screens)) {
      const r = raw as { screens: unknown[]; tokens?: unknown; pen?: unknown };
      const screens: DesignScreen[] = [];
      const ids = new Set<string>();
      r.screens.forEach((entry, i) => {
        const p = DesignScreen.safeParse(entry);
        if (!p.success) {
          warnings.push(`screens.json entry ${i + 1} was skipped: ${p.error.issues[0]?.message ?? 'invalid'}`);
          return;
        }
        const file = safeRel(p.data.file);
        if (!file) {
          warnings.push(`screens.json entry "${p.data.id}" was skipped: its file path leaves docs/06-design.`);
          return;
        }
        let id = p.data.id;
        while (ids.has(id)) id = `${id}-2`;
        ids.add(id);
        screens.push({ ...p.data, id, file });
      });
      manifest = {
        screens,
        ...(typeof r.tokens === 'string' && safeRel(r.tokens) ? { tokens: safeRel(r.tokens)! } : {}),
        ...(typeof r.pen === 'string' && safeRel(r.pen) ? { pen: safeRel(r.pen)! } : {}),
      };
      if (typeof r.pen === 'string' && !safeRel(r.pen)) warnings.push('The .pen path in screens.json was ignored.');
      listed = screens;
    } else if (raw) warnings.push('screens.json has no "screens" list; showing the image files instead.');
  }

  const base = listed ?? deriveScreens(listImages(root));
  const screens: ScreenOut[] = orderScreens(base).map((s) => {
    const abs = join(root, s.file);
    let exists = false;
    let mtime = 0;
    try {
      const st = statSync(abs);
      exists = st.isFile();
      mtime = Math.round(st.mtimeMs);
    } catch {
      /* missing */
    }
    let { width, height } = s;
    if (exists && (!width || !height)) {
      const ext = extname(abs).toLowerCase();
      try {
        // A header is enough for PNG / GIF / WebP; JPEG and SVG may need more.
        const buf = ext === '.png' || ext === '.gif' || ext === '.webp' ? headBytes(abs, 64) : readFileSync(abs);
        const size = imageSize(buf, ext);
        if (size) {
          width = width ?? size.width;
          height = height ?? size.height;
        }
      } catch {
        /* keep unknown */
      }
    }
    return { ...s, ...(width ? { width } : {}), ...(height ? { height } : {}), exists, mtime };
  });

  // The manifest's .pen file; before screens.json exists (P4 still designing), a lone .pen in docs/06-design.
  let pen = manifest?.pen && existsSync(join(root, manifest.pen)) ? manifest.pen : undefined;
  if (!pen && !manifest?.pen)
    try {
      pen = readdirSync(root)
        .filter((f) => f.toLowerCase().endsWith('.pen') && statSync(join(root, f)).isFile())
        .sort()[0];
    } catch {
      /* unreadable folder */
    }
  const designSystem = readText(join(root, 'design-system.md'));
  const review = readText(join(root, 'review.md'));
  return {
    exists: true,
    manifest,
    screens,
    ...(designSystem !== undefined ? { designSystem } : {}),
    ...(review !== undefined ? { review } : {}),
    ...(pen ? { pen } : {}),
    warnings,
  };
}

function headBytes(path: string, n: number): Buffer {
  const fd = openSync(path, 'r');
  try {
    const buf = Buffer.alloc(n);
    const got = readSync(fd, buf, 0, n, 0);
    return buf.subarray(0, got);
  } finally {
    closeSync(fd);
  }
}

/** The response for a shipwright-design://<appId>/<path> request: the image, or 404 for anything else. */
export async function designResponse(appPath: string, urlPath: string): Promise<Response> {
  const abs = resolveDesignFile(appPath, urlPath);
  const type = abs ? MIME[extname(abs).toLowerCase()] : undefined;
  if (!abs || !type) return new Response('Not found', { status: 404 });
  try {
    const body = await readFile(abs);
    return new Response(new Uint8Array(body), {
      status: 200,
      headers: { 'content-type': type, 'cache-control': 'no-cache', 'x-content-type-options': 'nosniff' },
    });
  } catch {
    return new Response('Not found', { status: 404 });
  }
}

/**
 * Calls `onChange` (debounced) whenever something under docs/06-design changes. Before the folder exists it
 * watches docs/ (or polls) until P4 creates it. Returns a stop function.
 */
export function watchDesign(appPath: string, onChange: () => void, debounceMs = 300): () => void {
  const root = resolve(appPath, DESIGN_DIR);
  const docs = resolve(appPath, 'docs');
  let watcher: FSWatcher | null = null;
  let poll: ReturnType<typeof setInterval> | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let stopped = false;
  const fire = () => {
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => {
      timer = null;
      if (!stopped) onChange();
    }, debounceMs);
  };
  const clear = () => {
    watcher?.close();
    watcher = null;
    if (poll) clearInterval(poll);
    poll = null;
  };
  const arm = () => {
    clear();
    if (stopped) return;
    try {
      if (existsSync(root)) {
        watcher = watch(root, { recursive: true }, () => fire());
        watcher.on('error', () => {
          fire();
          setTimeout(arm, 500);
        });
        return;
      }
      if (existsSync(docs)) {
        watcher = watch(docs, (_ev, name) => {
          if (String(name ?? '').startsWith('06-design') && existsSync(root)) {
            fire();
            setTimeout(arm, 50);
          }
        });
        watcher.on('error', () => setTimeout(arm, 500));
        return;
      }
    } catch {
      /* fall through to polling */
    }
    poll = setInterval(() => {
      if (existsSync(root) || existsSync(docs)) {
        if (existsSync(root)) fire();
        arm();
      }
    }, 3000);
    poll.unref?.();
  };
  arm();
  return () => {
    stopped = true;
    if (timer) clearTimeout(timer);
    clear();
  };
}
