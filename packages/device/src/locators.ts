/**
 * Finding elements on a screen: selectors, MobPilot's ranked locators and compact outline (core-engine locators.ts,
 * mobpilot @ 342bef1), plus a token-lean element list and self-healing lookup for Shipwright's device tools.
 *
 * Selectors:
 *   `text=Sign in`  exact text            `text~=sign`  text contains (any case)
 *   `~Close` / `desc=Close`  content-desc   `id=login` / `id=com.app:id/login`  resource-id (full or short)
 *   `android=new UiSelector().text("x")`   `//android.widget.Button[@text="Go"]`  XPath subset
 *   anything else: text, then content-desc, then short id, then (any case) contains.
 */
import type { UiNode } from './uitree';

/** Visits every node (not the synthetic root) with its index path ("0.2.1"). */
export function walk(root: UiNode, fn: (node: UiNode, path: string) => void): void {
  const visit = (n: UiNode, path: string): void => {
    fn(n, path);
    n.children.forEach((c, i) => {
      visit(c, `${path}.${i}`);
    });
  };
  root.children.forEach((c, i) => {
    visit(c, String(i));
  });
}

/** Deepest node whose bounds contain the point: what a tap at (x, y) hits. */
export function nodeAtPoint(root: UiNode, x: number, y: number): { node: UiNode; path: string } | undefined {
  let best: { node: UiNode; path: string; area: number } | undefined;
  walk(root, (n, path) => {
    const b = n.bounds;
    if (x >= b.x && y >= b.y && x < b.x + b.width && y < b.y + b.height) {
      const area = b.width * b.height;
      if (!best || area <= best.area) best = { node: n, path, area };
    }
  });
  return best && { node: best.node, path: best.path };
}

const q = (s: string): string => JSON.stringify(s);
/** "com.app:id/login" → "login". */
export const shortId = (rid: string): string => rid.replace(/^.*:id\//, '');
const norm = (s: string): string => s.toLowerCase().replace(/\s+/g, ' ').trim();
const words = (s: string): string[] =>
  norm(s.replace(/[_\-.]+/g, ' ').replace(/([a-z])([A-Z])/g, '$1 $2'))
    .split(' ')
    .filter(Boolean);

type Pred = (n: UiNode) => boolean;

/** The subset of UiSelector chains agents commonly write. */
function uiSelector(value: string): Pred | null {
  const calls = [...value.matchAll(/\.(\w+)\(\s*("(?:[^"\\]|\\.)*"|true|false|\d+)\s*\)/g)];
  if (!calls.length) return null;
  const preds: Pred[] = [];
  for (const [, fn, raw = ''] of calls) {
    const arg = raw.startsWith('"') ? (JSON.parse(raw) as string) : raw;
    switch (fn) {
      case 'text':
        preds.push((n) => n.text === arg);
        break;
      case 'textContains':
        preds.push((n) => n.text.includes(arg));
        break;
      case 'textStartsWith':
        preds.push((n) => n.text.startsWith(arg));
        break;
      case 'textMatches':
        preds.push((n) => new RegExp(arg).test(n.text));
        break;
      case 'description':
        preds.push((n) => n.contentDesc === arg);
        break;
      case 'descriptionContains':
        preds.push((n) => n.contentDesc.includes(arg));
        break;
      case 'resourceId':
        preds.push((n) => n.resourceId === arg);
        break;
      case 'resourceIdMatches':
        preds.push((n) => new RegExp(arg).test(n.resourceId));
        break;
      case 'className':
        preds.push((n) => n.className === arg);
        break;
      case 'clickable':
        preds.push((n) => String(n.clickable) === arg);
        break;
      case 'enabled':
        preds.push((n) => String(n.enabled) === arg);
        break;
      case 'scrollable':
        preds.push((n) => String(n.scrollable) === arg);
        break;
      case 'instance':
        break;
      default:
        return null;
    }
  }
  return (n) => preds.every((p) => p(n));
}

const ATTR: Record<string, (n: UiNode) => string> = {
  text: (n) => n.text,
  'content-desc': (n) => n.contentDesc,
  'resource-id': (n) => n.resourceId,
  class: (n) => n.className,
  clickable: (n) => String(n.clickable),
  enabled: (n) => String(n.enabled),
  package: (n) => n.packageName,
};

/** `//Class[@a="v" and contains(@b,"w")]`, the XPath subset MobPilot emits. */
function xpath(value: string): Pred | null {
  const m = /^\/\/([\w.*]+)(?:\[(.*)])?$/.exec(value.trim());
  if (!m) return null;
  const cls = m[1] as string;
  const preds: Pred[] = [];
  if (cls !== '*') preds.push((n) => n.className === cls);
  if (m[2]) {
    for (const clause of m[2].split(/\s+and\s+/)) {
      const eq = /^@([\w-]+)\s*=\s*(["'])(.*)\2$/.exec(clause.trim());
      const has = /^contains\(\s*@([\w-]+)\s*,\s*(["'])(.*)\2\s*\)$/.exec(clause.trim());
      const get = ATTR[(eq ?? has)?.[1] ?? ''];
      if (!get) return null;
      const v = ((eq ?? has) as RegExpExecArray)[3] as string;
      preds.push(eq ? (n) => get(n) === v : (n) => get(n).includes(v));
    }
  }
  return (n) => preds.every((p) => p(n));
}

export interface Selector {
  kind: 'text' | 'text~' | 'desc' | 'id' | 'android' | 'xpath' | 'any';
  value: string;
}

export function parseSelector(raw: string): Selector {
  const s = raw.trim();
  if (s.startsWith('~')) return { kind: 'desc', value: s.slice(1) };
  if (s.startsWith('//')) return { kind: 'xpath', value: s };
  const m = /^(text~|text|desc|id|android)=(.*)$/s.exec(s);
  if (m) return { kind: m[1] as Selector['kind'], value: (m[2] as string).replace(/^(["'])(.*)\1$/, '$2') };
  return { kind: 'any', value: s.replace(/^(["'])(.*)\1$/, '$2') };
}

function predicate(sel: Selector): Pred | null {
  const v = sel.value;
  switch (sel.kind) {
    case 'text':
      return (n) => n.text === v;
    case 'text~':
      return (n) => norm(n.text).includes(norm(v));
    case 'desc':
      return (n) => n.contentDesc === v;
    case 'id':
      return (n) => !!v && (n.resourceId === v || shortId(n.resourceId) === v);
    case 'android':
      return uiSelector(v);
    case 'xpath':
      return xpath(v);
    case 'any':
      return null;
  }
}

export interface Match {
  node: UiNode;
  path: string;
}

function all(root: UiNode, p: Pred): Match[] {
  const out: Match[] = [];
  walk(root, (node, path) => {
    if (p(node)) out.push({ node, path });
  });
  return out;
}

/** Nodes matching a selector, in document order. Null when the syntax is not supported. */
export function findMatches(root: UiNode, raw: string): Match[] | null {
  const sel = parseSelector(raw);
  if (sel.kind === 'any') {
    for (const p of [
      (n: UiNode) => n.text === sel.value,
      (n: UiNode) => n.contentDesc === sel.value,
      (n: UiNode) => !!sel.value && shortId(n.resourceId) === sel.value,
    ]) {
      const hit = all(root, p);
      if (hit.length) return hit;
    }
    return [];
  }
  const p = predicate(sel);
  return p ? all(root, p) : null;
}

/** The value a selector looks for, as words (for healing). */
function wanted(sel: Selector): string {
  if (sel.kind === 'android') return /"((?:[^"\\]|\\.)*)"/.exec(sel.value)?.[1] ?? '';
  if (sel.kind === 'xpath') return /(["'])(.*?)\1/.exec(sel.value)?.[2] ?? '';
  return sel.value;
}

export interface Located {
  matches: Match[];
  /** Set when the exact selector found nothing and a near match was used instead. */
  healed: string | null;
}

/**
 * Self-healing lookup: the exact selector first; when it finds nothing, the same words in any case as text or
 * content-desc, then text/desc containing them, then a resource id made of the same words (`btn_sign_in` for
 * "Sign in"). The healed note says what was used so a saved flow or script can be fixed.
 */
export function locate(root: UiNode, raw: string): Located {
  const exact = findMatches(root, raw);
  if (exact?.length) return { matches: exact, healed: null };
  const sel = parseSelector(raw);
  const target = norm(wanted(sel));
  if (!target) return { matches: [], healed: null };
  const tw = words(target).join(' ');
  const tries: [string, Pred][] = [
    ['same text, any case', (n) => norm(n.text) === target || norm(n.contentDesc) === target],
    ['text contains', (n) => norm(n.text).includes(target) || norm(n.contentDesc).includes(target)],
    ['resource id words', (n) => !!n.resourceId && words(shortId(n.resourceId)).join(' ').includes(tw)],
    ['text contains id words', (n) => !!tw && (norm(n.text).includes(tw) || norm(n.contentDesc).includes(tw))],
  ];
  for (const [how, p] of tries) {
    const hit = all(root, p);
    if (hit.length) {
      const best = rankLocators(root, (hit[0] as Match).node)[0];
      return { matches: hit, healed: `${raw} not found; used ${how}${best ? ` → ${best.selector}` : ''}` };
    }
  }
  return { matches: [], healed: null };
}

export interface RankedLocator {
  selector: string;
  matches: number;
}

/** Candidate selectors for a node, best first: unique before ambiguous, then content-desc → id → text → XPath. */
export function rankLocators(root: UiNode, node: UiNode): RankedLocator[] {
  const out: string[] = [];
  if (node.contentDesc) out.push(`~${node.contentDesc}`);
  if (node.resourceId) out.push(`id=${shortId(node.resourceId)}`);
  if (node.text) out.push(`text=${node.text}`);
  if (node.resourceId && node.text)
    out.push(`android=new UiSelector().resourceId(${q(node.resourceId)}).text(${q(node.text)})`);
  const clauses: string[] = [];
  if (node.resourceId) clauses.push(`@resource-id=${q(node.resourceId)}`);
  if (node.text) clauses.push(`@text=${q(node.text)}`);
  else if (node.contentDesc) clauses.push(`@content-desc=${q(node.contentDesc)}`);
  if (clauses.length) out.push(`//${node.className || '*'}[${clauses.join(' and ')}]`);
  return [...new Set(out)]
    .map((selector, i) => ({ selector, matches: findMatches(root, selector)?.length ?? 0, i }))
    .sort((a, b) => Number(a.matches !== 1) - Number(b.matches !== 1) || a.i - b.i)
    .map(({ selector, matches }) => ({ selector, matches }));
}

/** Accessibility findings for one node (from MobPilot). */
export function a11yFindings(node: UiNode): string[] {
  const out: string[] = [];
  const interactive = node.clickable || node.checkable;
  if (interactive && !node.contentDesc && !node.text) out.push('no text or content-desc (invisible to screen readers)');
  if (interactive && node.bounds.width > 0 && (node.bounds.width < 48 || node.bounds.height < 48))
    out.push(`touch target ${node.bounds.width}×${node.bounds.height}px is below 48px`);
  return out;
}

export interface ScreenElement {
  /** e1, e2… in screen order: valid until the screen changes (pass it to tap as `ref`). */
  ref: string;
  /** Short class: Button, EditText, TextView… */
  kind: string;
  label: string;
  /** Best stable selector (works across runs; use it in saved flows). */
  selector: string | null;
  center: { x: number; y: number };
  bounds: [number, number, number, number];
  flags: string[];
}

const center = (n: UiNode) => ({
  x: n.bounds.x + Math.round(n.bounds.width / 2),
  y: n.bounds.y + Math.round(n.bounds.height / 2),
});

/**
 * The elements worth acting on or checking: interactive nodes, plus labelled text a test would assert. A
 * clickable container takes the label of its texts, which are then not listed again.
 */
export function screenElements(root: UiNode, max = 80): ScreenElement[] {
  const out: ScreenElement[] = [];
  const covered = new Set<UiNode>();
  walk(root, (n) => {
    if (covered.has(n) || out.length >= max) return;
    if (n.bounds.width <= 0 || n.bounds.height <= 0) return;
    const interactive = n.clickable || n.checkable || n.scrollable || /EditText/.test(n.className);
    let label = n.text || n.contentDesc;
    if (interactive && !label) {
      const inner: string[] = [];
      walk({ ...n, children: [n] } as UiNode, (c) => {
        if (c !== n && (c.text || c.contentDesc)) {
          inner.push(c.text || c.contentDesc);
          covered.add(c);
        }
      });
      label = inner.slice(0, 3).join(' · ');
    }
    if (!interactive && !label) return;
    const flags = [
      n.clickable && 'tap',
      n.scrollable && 'scroll',
      n.checkable && (n.checked ? 'checked' : 'unchecked'),
      n.password && 'password',
      !n.enabled && 'disabled',
      n.focused && 'focused',
    ].filter((f): f is string => !!f);
    const best = rankLocators(root, n)[0];
    out.push({
      ref: `e${out.length + 1}`,
      kind: n.className.replace(/^.*\./, '') || 'View',
      label: label.length > 80 ? `${label.slice(0, 77)}…` : label,
      selector: best && best.matches === 1 ? best.selector : (best?.selector ?? null),
      center: center(n),
      bounds: [n.bounds.x, n.bounds.y, n.bounds.x + n.bounds.width, n.bounds.y + n.bounds.height],
      flags,
    });
  });
  return out;
}

/** One line per element: `e3 Button "Sign in" @540,1820 tap → id=btn_login`. */
export function elementsText(els: ScreenElement[]): string {
  return els
    .map(
      (e) =>
        `${e.ref} ${e.kind}${e.label ? ` ${q(e.label)}` : ''} @${e.center.x},${e.center.y}${e.flags.length ? ` ${e.flags.join(',')}` : ''}${e.selector ? ` → ${e.selector}` : ''}`,
    )
    .join('\n');
}

/** MobPilot's compact outline of the whole screen (for `get_screen` mode "tree"). */
export function compactTree(root: UiNode, maxNodes = 250): string {
  const lines: string[] = [];
  walk(root, (n, path) => {
    if (lines.length >= maxNodes) return;
    if (!(n.text || n.contentDesc || n.resourceId || n.clickable || n.scrollable)) return;
    const depth = path.split('.').length - 1;
    const c = center(n);
    const label = [
      n.className.replace(/^android\.(widget|view)\./, ''),
      n.text && `text=${q(n.text)}`,
      n.contentDesc && `desc=${q(n.contentDesc)}`,
      n.resourceId && `id=${shortId(n.resourceId)}`,
      n.clickable && 'clickable',
      n.scrollable && 'scrollable',
      n.password && 'password',
      `@${c.x},${c.y}`,
    ]
      .filter(Boolean)
      .join(' ');
    lines.push(`${'  '.repeat(Math.min(depth, 12))}[${path}] ${label}`);
  });
  if (lines.length >= maxNodes) lines.push(`… truncated at ${maxNodes} nodes`);
  return lines.join('\n');
}

/** Visible text on the screen (texts and descriptions), for "is X on screen" checks. */
export function screenText(root: UiNode): string[] {
  const out: string[] = [];
  walk(root, (n) => {
    if (n.text) out.push(n.text);
    if (n.contentDesc) out.push(n.contentDesc);
  });
  return out;
}
