/**
 * Canvas colours from the theme. The graph's colours are CSS (`var(--color-plan)`), so the DOM legend and the canvas
 * share one source; a canvas can't read `var()`, so `paint` resolves it against the document and caches the answer
 * until the theme changes (any attribute change on <html> or <body>: class, data-theme, style).
 */
const cache = new Map<string, [number, number, number, number]>();
let watching = false;
const listeners = new Set<() => void>();

function watch() {
  if (watching || typeof MutationObserver === 'undefined') return;
  watching = true;
  const obs = new MutationObserver(() => {
    cache.clear();
    for (const l of listeners) l();
  });
  obs.observe(document.documentElement, { attributes: true });
  if (document.body) obs.observe(document.body, { attributes: true });
  window.matchMedia?.('(prefers-color-scheme: dark)').addEventListener?.('change', () => {
    cache.clear();
    for (const l of listeners) l();
  });
}

/** Calls `fn` whenever the theme (and so every resolved colour) may have changed. */
export function onThemeChange(fn: () => void): () => void {
  watch();
  listeners.add(fn);
  return () => listeners.delete(fn);
}

let probe: HTMLSpanElement | null = null;

function rgba(color: string): [number, number, number, number] {
  const hit = cache.get(color);
  if (hit) return hit;
  watch();
  // Let the browser compute it: a hidden probe element returns `rgb()` / `rgba()` for var(), hex, color-mix, oklch.
  if (!probe) {
    probe = document.createElement('span');
    probe.style.display = 'none';
    document.body.appendChild(probe);
  }
  probe.style.color = '';
  probe.style.color = color;
  const out = getComputedStyle(probe).color;
  const n = out.match(/[\d.]+/g)?.map(Number) ?? [];
  let v: [number, number, number, number];
  if (out.startsWith('color(srgb')) v = [n[0]! * 255, n[1]! * 255, n[2]! * 255, n[3] ?? 1];
  else v = [n[0] ?? 0, n[1] ?? 0, n[2] ?? 0, n[3] ?? 1];
  cache.set(color, v);
  return v;
}

/** Any CSS colour (including `var(--color-x)`) as an rgba() string for a canvas, times an extra alpha. */
export function paint(color: string, alpha = 1): string {
  const [r, g, b, a] = rgba(color);
  return `rgba(${Math.round(r)}, ${Math.round(g)}, ${Math.round(b)}, ${Math.max(0, Math.min(1, a * alpha))})`;
}

/** A theme token as a CSS colour: `token('plan')` → `var(--color-plan)`. */
export const token = (name: string) => `var(--color-${name})`;
