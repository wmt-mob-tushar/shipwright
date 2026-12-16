/**
 * The screen's UI hierarchy from `uiautomator dump`. Same node shape as MobPilot core-engine's parseUiTree
 * (mobpilot @ 342bef1), with a small dependency-free reader for the dump's XML (elements and double-quoted
 * attributes only, which is all uiautomator writes).
 */

export interface Bounds {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface UiNode {
  text: string;
  resourceId: string;
  className: string;
  contentDesc: string;
  packageName: string;
  bounds: Bounds;
  clickable: boolean;
  enabled: boolean;
  focused: boolean;
  scrollable: boolean;
  checkable: boolean;
  checked: boolean;
  password: boolean;
  children: UiNode[];
}

const BOUNDS = /\[(-?\d+),(-?\d+)]\[(-?\d+),(-?\d+)]/;

export function parseBounds(raw: string): Bounds {
  const m = BOUNDS.exec(raw);
  if (!m) return { x: 0, y: 0, width: 0, height: 0 };
  const [x1, y1, x2, y2] = [m[1], m[2], m[3], m[4]].map(Number) as [number, number, number, number];
  return { x: x1, y: y1, width: x2 - x1, height: y2 - y1 };
}

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
const unescapeXml = (s: string): string =>
  s.replace(/&(#x[0-9a-f]+|#\d+|\w+);/gi, (all, e: string) => {
    if (e[0] === '#')
      return String.fromCodePoint(e[1] === 'x' || e[1] === 'X' ? Number.parseInt(e.slice(2), 16) : Number(e.slice(1)));
    return ENTITIES[e] ?? all;
  });

const node = (a: Record<string, string>): UiNode => ({
  text: a.text ?? '',
  resourceId: a['resource-id'] ?? '',
  className: a.class ?? '',
  contentDesc: a['content-desc'] ?? '',
  packageName: a.package ?? '',
  bounds: parseBounds(a.bounds ?? ''),
  clickable: a.clickable === 'true',
  enabled: a.enabled !== 'false',
  focused: a.focused === 'true',
  scrollable: a.scrollable === 'true',
  checkable: a.checkable === 'true',
  checked: a.checked === 'true',
  password: a.password === 'true',
  children: [],
});

/** Parses a uiautomator dump into a synthetic `hierarchy` root whose children are the top nodes. */
export function parseUiTree(xml: string): UiNode {
  const root = node({ class: 'hierarchy' });
  const stack: UiNode[] = [root];
  const TAG = /<(\/?)([\w:-]+)((?:\s+[\w:.-]+\s*=\s*"[^"]*")*)\s*(\/?)>/g;
  const ATTR = /([\w:.-]+)\s*=\s*"([^"]*)"/g;
  for (const m of xml.matchAll(TAG)) {
    const [, close, tag, attrs = '', selfClose] = m;
    if (tag !== 'node') continue;
    if (close) {
      if (stack.length > 1) stack.pop();
      continue;
    }
    const a: Record<string, string> = {};
    for (const am of attrs.matchAll(ATTR)) a[am[1] as string] = unescapeXml(am[2] as string);
    const n = node(a);
    (stack.at(-1) as UiNode).children.push(n);
    if (!selfClose) stack.push(n);
  }
  return root;
}
