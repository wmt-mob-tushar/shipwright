import type { inferRouterOutputs } from '@trpc/server';
import type { AppRouter } from '../../../lib/trpc';

export type DesignData = inferRouterOutputs<AppRouter>['design']['get'];
export type Screen = DesignData['screens'][number];

/** The states a designer reviews, in order; anything else the manifest names comes after. */
export const KNOWN_STATES = ['default', 'empty', 'loading', 'error', 'offline'] as const;

export type Tone = 'neutral' | 'outline' | 'plan' | 'dev' | 'research' | 'backend' | 'qa';
export const stateTone = (state: string): Tone =>
  (
    ({ default: 'neutral', empty: 'outline', loading: 'plan', error: 'dev', offline: 'research' }) as Record<
      string,
      Tone
    >
  )[state.toLowerCase()] ?? 'backend';

export const stateLabel = (s: string) => (s ? s[0]!.toUpperCase() + s.slice(1) : s);

/** Fallback frame size when neither the manifest nor the image header gave one (a 390x844 phone). */
export const FALLBACK = { width: 390, height: 844 };

/** Canvas-unit spacing: states of one screen sit close, different screens further apart, modules in rows. */
const STATE_GAP = 48;
const SCREEN_GAP = 128;
const ROW_GAP = 280;

export interface Frame {
  id: string;
  x: number;
  y: number;
  w: number;
  h: number;
  screen: Screen;
}
export interface ModuleRow {
  module: string;
  x: number;
  y: number;
  w: number;
  h: number;
  count: number;
}
export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export function frameSize(s: Screen, natural?: { w: number; h: number }) {
  return {
    w: s.width ?? natural?.w ?? FALLBACK.width,
    h: s.height ?? natural?.h ?? FALLBACK.height,
  };
}

/** Lays frames out in one row per module (screens in manifest order, their states side by side). */
export function layout(
  screens: Screen[],
  natural: Record<string, { w: number; h: number }> = {},
): { frames: Frame[]; rows: ModuleRow[]; bounds: Rect } {
  const byModule = new Map<string, Screen[]>();
  for (const s of screens) {
    const list = byModule.get(s.module);
    if (list) list.push(s);
    else byModule.set(s.module, [s]);
  }
  const frames: Frame[] = [];
  const rows: ModuleRow[] = [];
  let y = 0;
  let maxW = 0;
  for (const [module, list] of byModule) {
    let x = 0;
    let rowH = 0;
    let prevName: string | null = null;
    for (const s of list) {
      if (prevName !== null) x += prevName === s.name ? STATE_GAP : SCREEN_GAP;
      const { w, h } = frameSize(s, natural[s.id]);
      frames.push({ id: s.id, x, y, w, h, screen: s });
      x += w;
      rowH = Math.max(rowH, h);
      prevName = s.name;
    }
    rows.push({ module, x: 0, y, w: x, h: rowH, count: list.length });
    maxW = Math.max(maxW, x);
    y += rowH + ROW_GAP;
  }
  return { frames, rows, bounds: { x: 0, y: 0, w: maxW, h: Math.max(0, y - ROW_GAP) } };
}

export interface Viewport {
  x: number;
  y: number;
  z: number;
}
export const MIN_Z = 0.02;
export const MAX_Z = 8;
export const clampZ = (z: number) => Math.min(MAX_Z, Math.max(MIN_Z, z));

/** The viewport that fits `r` into a `vw`x`vh` canvas with `pad` screen pixels around it, never above `maxZ`. */
export function fitRect(r: Rect, vw: number, vh: number, pad: number, maxZ: number): Viewport {
  const z = clampZ(Math.min(maxZ, (vw - pad * 2) / Math.max(1, r.w), (vh - pad * 2) / Math.max(1, r.h)));
  return { z, x: vw / 2 - (r.x + r.w / 2) * z, y: vh / 2 - (r.y + r.h / 2) * z };
}

/** Image URL served by the main process (read-only, confined to docs/06-design); mtime busts the cache. */
export const imageUrl = (appId: string, s: Pick<Screen, 'file' | 'mtime'>) =>
  `shipwright-design://${appId}/${s.file.split('/').map(encodeURIComponent).join('/')}?v=${s.mtime}`;
