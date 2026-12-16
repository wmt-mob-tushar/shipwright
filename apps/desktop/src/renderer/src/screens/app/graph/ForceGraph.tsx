import {
  forceCollide,
  forceLink,
  forceManyBody,
  forceSimulation,
  forceX,
  forceY,
  type Simulation,
  type SimulationLinkDatum,
  type SimulationNodeDatum,
} from 'd3-force';
import { type Ref, useCallback, useEffect, useImperativeHandle, useRef } from 'react';
import {
  type GEdge,
  type GNode,
  INK,
  LINK_COLOR,
  READ_COLOR,
  SELECTED_COLOR,
  SESSION_COLOR,
  TEMP_COLOR,
  WROTE_COLOR,
} from './model';
import { onThemeChange, paint } from './paint';

/** Canvas-rendered force graph (d3-force layout), smooth at ~1000 nodes. */
export interface ForceGraphHandle {
  zoomBy: (factor: number) => void;
  fit: () => void;
  /** A live touch: flashes the session → file edge and pulses the file for ~3 s. */
  touch: (sessionNode: string, file: string, kind: 'read' | 'wrote') => void;
  /** Gently pans (and zooms if needed) so these nodes are on screen; skipped while the user is steering. */
  follow: (ids: string[]) => void;
}

/** How long a touched file pulses and its edge stays lit. */
const PULSE_MS = 3000;
/** Period of a working session's halo. */
const GLOW_MS = 1600;
/** After the user pans, zooms or drags, follow mode waits this long before moving the view again. */
const HANDS_OFF_MS = 4000;

const BADGE_DOT: Record<string, string> = {
  starting: 'var(--color-qa)',
  running: 'var(--color-qa)',
  pausing: 'var(--color-research)',
  paused: 'var(--color-research)',
  waiting: 'var(--color-research)',
  blocked: 'var(--color-research)',
  queued: 'var(--color-ink-3)',
};

interface SimNode extends SimulationNodeDatum {
  id: string;
  r: number;
}
interface SimLink extends SimulationLinkDatum<SimNode> {
  kind: GEdge['kind'];
}
interface View {
  k: number;
  x: number;
  y: number;
}

/** The canvas ground: the panel's surface (labels are haloed in it). */
const BG = 'var(--color-surface)';
const SANS = '"Geist Variable", "Geist", ui-sans-serif, system-ui, sans-serif';
const MONO = '"Geist Mono Variable", "Geist Mono", ui-monospace, monospace';
const MIN_K = 0.08;
const MAX_K = 4;

const pointIn = (el: Element | null, e: { clientX: number; clientY: number }) => {
  const r = el?.getBoundingClientRect();
  return { x: e.clientX - (r?.left ?? 0), y: e.clientY - (r?.top ?? 0) };
};

const endId = (e: string | number | SimNode): string => (typeof e === 'object' ? e.id : String(e));

export function ForceGraph({
  nodes,
  edges,
  selected,
  matches,
  onSelect,
  ref,
}: {
  nodes: GNode[];
  edges: GEdge[];
  selected: string | null;
  /** Search hits: everything else is faded. null = no search. */
  matches: Set<string> | null;
  onSelect: (id: string) => void;
  ref?: Ref<ForceGraphHandle>;
}) {
  const wrapRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const size = useRef({ w: 0, h: 0, dpr: 1 });
  const view = useRef<View>({ k: 1, x: 0, y: 0 });
  const anim = useRef<{ from: View; to: View; start: number; dur: number } | null>(null);
  /** Live effects: node pulses and edge flashes keyed by id, with their start time. */
  const pulses = useRef(new Map<string, { color: string; start: number }>());
  const flashes = useRef(new Map<string, { color: string; start: number }>());
  const glowing = useRef(false);
  const tick = useRef(0);
  const lastHands = useRef(0);
  const reduced = useRef(
    typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches,
  );
  const sim = useRef<Simulation<SimNode, SimLink> | null>(null);
  const simNodes = useRef<SimNode[]>([]);
  const simLinks = useRef<SimLink[]>([]);
  const byId = useRef(new Map<string, SimNode>());
  /** Last known position of every node, so filters and refetches never re-layout from scratch. */
  const positions = useRef(new Map<string, { x: number; y: number }>());
  const meta = useRef(new Map<string, GNode>());
  const hover = useRef<string | null>(null);
  const userMoved = useRef(false);
  const frame = useRef(0);
  const drag = useRef<{ node: SimNode | null; sx: number; sy: number; v: View; moved: boolean } | null>(null);
  const props = useRef({ selected, matches, onSelect });
  props.current = { selected, matches, onSelect };

  // ---------- drawing ----------
  const draw = useCallback(() => {
    frame.current = 0;
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext('2d');
    if (!canvas || !ctx) return;
    const { w, h, dpr } = size.current;
    if (anim.current) {
      const { from, to, start, dur } = anim.current;
      const p = Math.min(1, (performance.now() - start) / dur);
      const e = 1 - (1 - p) ** 3;
      view.current = {
        k: from.k + (to.k - from.k) * e,
        x: from.x + (to.x - from.x) * e,
        y: from.y + (to.y - from.y) * e,
      };
      if (p >= 1) anim.current = null;
      else frame.current = requestAnimationFrame(draw);
    }
    const { k, x: tx, y: ty } = view.current;
    const { selected: sel, matches: hits } = props.current;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.fillStyle = paint(BG);
    ctx.fillRect(0, 0, w, h);
    ctx.setTransform(dpr * k, 0, 0, dpr * k, dpr * tx, dpr * ty);

    const dim = (id: string) => hits !== null && !hits.has(id);
    const neighbours = new Set<string>();

    // Edges: plain links, then session reads (dashed) and writes, then the selected node's links on top.
    const plain: SimLink[] = [];
    const reads: SimLink[] = [];
    const writes: SimLink[] = [];
    const chosen: SimLink[] = [];
    const selReads: SimLink[] = [];
    const selWrites: SimLink[] = [];
    for (const l of simLinks.current) {
      const a = endId(l.source);
      const b = endId(l.target);
      if (sel && (a === sel || b === sel)) neighbours.add(a === sel ? b : a);
      const mine = !!sel && (a === sel || b === sel);
      if (l.kind === 'read') (mine ? selReads : reads).push(l);
      else if (l.kind === 'wrote') (mine ? selWrites : writes).push(l);
      else if (sel && (a === sel || b === sel)) chosen.push(l);
      else plain.push(l);
    }
    const stroke = (list: SimLink[], color: string, width: number, dash: number[], alpha: number) => {
      if (!list.length) return;
      ctx.beginPath();
      for (const l of list) {
        const s = l.source as SimNode;
        const t = l.target as SimNode;
        ctx.moveTo(s.x ?? 0, s.y ?? 0);
        ctx.lineTo(t.x ?? 0, t.y ?? 0);
      }
      ctx.strokeStyle = paint(color);
      ctx.lineWidth = width / k;
      ctx.setLineDash(dash.map((d) => d / k));
      ctx.globalAlpha = hits ? alpha * 0.35 : alpha;
      ctx.stroke();
    };
    stroke(plain, LINK_COLOR, 1, [], 0.85);
    stroke(reads, SESSION_COLOR, 1.2, [4, 3], 0.85);
    stroke(writes, SESSION_COLOR, 1.2, [], 0.85);
    stroke(selReads, SESSION_COLOR, 1.8, [5, 3], 1);
    stroke(selWrites, SESSION_COLOR, 1.8, [], 1);
    stroke(chosen, SELECTED_COLOR, 1.8, [], 1);
    ctx.setLineDash([]);
    ctx.globalAlpha = 1;

    const now = performance.now();
    const still = reduced.current;
    for (const [key, f] of pulses.current) if (now - f.start > PULSE_MS) pulses.current.delete(key);
    for (const [key, f] of flashes.current) if (now - f.start > PULSE_MS) flashes.current.delete(key);

    // Live edges: the session → file edge just read or written, fading out over PULSE_MS.
    if (flashes.current.size) {
      ctx.lineCap = 'round';
      for (const l of simLinks.current) {
        const f = flashes.current.get(`${endId(l.source)}>${endId(l.target)}`);
        if (!f) continue;
        const p = (now - f.start) / PULSE_MS;
        const s = l.source as SimNode;
        const t = l.target as SimNode;
        ctx.beginPath();
        ctx.moveTo(s.x ?? 0, s.y ?? 0);
        ctx.lineTo(t.x ?? 0, t.y ?? 0);
        ctx.strokeStyle = paint(f.color);
        ctx.lineWidth = (still ? 2.6 : 2 + 2.5 * (1 - p)) / k;
        ctx.globalAlpha = still ? 0.9 : 0.35 + 0.65 * (1 - p) ** 2;
        ctx.stroke();
      }
      ctx.lineCap = 'butt';
      ctx.globalAlpha = 1;
    }

    // Halos: working sessions breathe in their team colour; touched files ripple for PULSE_MS.
    for (const n of simNodes.current) {
      const m = meta.current.get(n.id);
      if (!m?.glow || dim(n.id)) continue;
      const x = n.x ?? 0;
      const y = n.y ?? 0;
      const phase = ((now % GLOW_MS) / GLOW_MS) as number;
      const breathe = still ? 0.5 : 0.5 + 0.5 * Math.sin(phase * Math.PI * 2);
      ctx.beginPath();
      ctx.arc(x, y, n.r + 5 + breathe * 3, 0, Math.PI * 2);
      ctx.fillStyle = paint(m.glow, 0.14 + 0.12 * breathe);
      ctx.fill();
      if (!still) {
        ctx.beginPath();
        ctx.arc(x, y, n.r + 3 + phase * 14, 0, Math.PI * 2);
        ctx.strokeStyle = paint(m.glow, 0.55 * (1 - phase));
        ctx.lineWidth = 2 / k;
        ctx.stroke();
      }
    }
    for (const [id, f] of pulses.current) {
      const n = byId.current.get(id);
      if (!n || dim(id)) continue;
      const p = (now - f.start) / PULSE_MS;
      const x = n.x ?? 0;
      const y = n.y ?? 0;
      ctx.beginPath();
      ctx.arc(x, y, n.r + 4, 0, Math.PI * 2);
      ctx.fillStyle = paint(f.color, 0.22 * (still ? 1 : 1 - p));
      ctx.fill();
      // Two ripples over the pulse (none with reduced motion: a steady ring instead).
      const q = still ? 0 : (p * 2) % 1;
      ctx.beginPath();
      ctx.arc(x, y, n.r + 3 + q * 16, 0, Math.PI * 2);
      ctx.strokeStyle = paint(f.color, still ? 0.8 : 0.75 * (1 - q) * (1 - p * 0.5));
      ctx.lineWidth = 2 / k;
      ctx.stroke();
    }

    // Nodes
    let selNode: SimNode | null = null;
    for (const n of simNodes.current) {
      const m = meta.current.get(n.id);
      if (!m) continue;
      if (n.id === sel) {
        selNode = n;
        continue;
      }
      ctx.globalAlpha = dim(n.id) ? 0.18 : 1;
      ctx.beginPath();
      ctx.arc(n.x ?? 0, n.y ?? 0, n.r, 0, Math.PI * 2);
      ctx.fillStyle = paint(m.temp ? BG : m.color);
      ctx.fill();
      if (m.temp) {
        // Not indexed yet: a hollow dashed dot.
        ctx.setLineDash([2, 1.5]);
        ctx.lineWidth = 1.6;
        ctx.strokeStyle = paint(n.id === hover.current ? SELECTED_COLOR : TEMP_COLOR);
        ctx.stroke();
        ctx.setLineDash([]);
        continue;
      }
      ctx.lineWidth = 2;
      ctx.strokeStyle = paint(n.id === hover.current ? SELECTED_COLOR : BG);
      ctx.stroke();
      if (m.ring) {
        ctx.beginPath();
        ctx.arc(n.x ?? 0, n.y ?? 0, n.r + 2.5, 0, Math.PI * 2);
        ctx.lineWidth = 2.5 / Math.max(k, 0.6);
        ctx.strokeStyle = paint(m.ring);
        ctx.stroke();
      }
    }
    ctx.globalAlpha = 1;
    if (selNode) {
      const m = meta.current.get(selNode.id);
      ctx.beginPath();
      ctx.arc(selNode.x ?? 0, selNode.y ?? 0, selNode.r + 6, 0, Math.PI * 2);
      ctx.fillStyle = paint(SELECTED_COLOR, 0.14);
      ctx.fill();
      ctx.beginPath();
      ctx.arc(selNode.x ?? 0, selNode.y ?? 0, selNode.r, 0, Math.PI * 2);
      ctx.fillStyle = paint(m?.temp ? BG : (m?.color ?? SELECTED_COLOR));
      ctx.fill();
      ctx.lineWidth = 3;
      ctx.strokeStyle = paint(m?.ring ?? SELECTED_COLOR);
      ctx.stroke();
    }

    // Labels, in screen space so they stay 10/12px at any zoom.
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    ctx.lineJoin = 'round';
    const many = simNodes.current.length > 40;
    const labelR = simNodes.current.length > 300 ? 11 : 9;
    for (const n of simNodes.current) {
      const m = meta.current.get(n.id);
      if (!m) continue;
      const isSel = n.id === sel;
      const hit = hits?.has(n.id) ?? false;
      const show =
        isSel ||
        hit ||
        n.id === hover.current ||
        neighbours.has(n.id) ||
        pulses.current.has(n.id) ||
        !!m.badge ||
        (!many && !m.temp) ||
        k >= 1.6 ||
        n.r >= labelR;
      if (!show || (dim(n.id) && !isSel)) continue;
      const strong = isSel || n.r >= 11;
      const px = strong ? 12 : 10;
      ctx.font = `${strong ? 600 : 400} ${px}px ${m.mono ? MONO : SANS}`;
      const label = m.label.length > 32 ? `${m.label.slice(0, 31)}…` : m.label;
      const sx = (n.x ?? 0) * k + tx;
      const sy = ((n.y ?? 0) + n.r) * k + ty + 3;
      if (sx < -100 || sx > w + 100 || sy < -20 || sy > h + 20) continue;
      ctx.lineWidth = 3;
      ctx.strokeStyle = paint(BG);
      ctx.strokeText(label, sx, sy);
      ctx.fillStyle = paint(isSel ? SELECTED_COLOR : strong ? INK : 'var(--color-ink-2)');
      ctx.fillText(label, sx, sy);
    }

    // Live badges above live sessions: a state dot, then `running · Architect`.
    ctx.font = `600 10px ${SANS}`;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    for (const n of simNodes.current) {
      const m = meta.current.get(n.id);
      if (!m?.badge || dim(n.id)) continue;
      const text = m.badge.length > 30 ? `${m.badge.slice(0, 29)}…` : m.badge;
      const tw = ctx.measureText(text).width;
      const bw = tw + 22;
      const bh = 17;
      const cx = (n.x ?? 0) * k + tx;
      const top = ((n.y ?? 0) - n.r) * k + ty - (m.glow ? 12 : 6) - bh;
      const left = cx - bw / 2;
      if (cx < -bw || cx > w + bw || top < -bh || top > h) continue;
      ctx.beginPath();
      ctx.roundRect(left, top, bw, bh, 8.5);
      ctx.fillStyle = paint('var(--color-surface)', 0.95);
      ctx.fill();
      ctx.lineWidth = 1;
      ctx.strokeStyle = m.glow ? paint(m.glow, 0.6) : paint(LINK_COLOR);
      ctx.stroke();
      const state = m.badge.slice(0, m.badge.indexOf(' '));
      const dotA = m.glow && !still ? 0.55 + 0.45 * Math.sin(((now % GLOW_MS) / GLOW_MS) * Math.PI * 2) : 1;
      ctx.beginPath();
      ctx.arc(left + 9, top + bh / 2, 3, 0, Math.PI * 2);
      ctx.fillStyle = paint(BADGE_DOT[state] ?? TEMP_COLOR, dotA);
      ctx.fill();
      ctx.fillStyle = paint(INK);
      ctx.fillText(text, left + 16, top + bh / 2 + 0.5);
    }

    // Keep animating while something glows or pulses (slowly with reduced motion, only to expire effects).
    const busy = pulses.current.size > 0 || flashes.current.size > 0;
    if ((busy || (glowing.current && !still)) && !tick.current)
      tick.current = window.setTimeout(
        () => {
          tick.current = 0;
          if (!frame.current) frame.current = requestAnimationFrame(drawRef.current);
        },
        still ? 400 : 33,
      );
  }, []);
  const drawRef = useRef(draw);
  drawRef.current = draw;

  const requestDraw = useCallback(() => {
    if (!frame.current) frame.current = requestAnimationFrame(draw);
  }, [draw]);
  // Colours are theme tokens: repaint when the theme switches.
  useEffect(() => onThemeChange(requestDraw), [requestDraw]);

  const setView = useCallback(
    (to: View, animate: boolean, dur = 320) => {
      if (animate) anim.current = { from: { ...view.current }, to, start: performance.now(), dur };
      else {
        anim.current = null;
        view.current = to;
      }
      requestDraw();
    },
    [requestDraw],
  );

  const fitView = useCallback((): View | null => {
    const { w, h } = size.current;
    const list = simNodes.current;
    if (!list.length || !w || !h) return null;
    let x0 = Number.POSITIVE_INFINITY;
    let y0 = Number.POSITIVE_INFINITY;
    let x1 = Number.NEGATIVE_INFINITY;
    let y1 = Number.NEGATIVE_INFINITY;
    for (const n of list) {
      x0 = Math.min(x0, (n.x ?? 0) - n.r);
      y0 = Math.min(y0, (n.y ?? 0) - n.r);
      x1 = Math.max(x1, (n.x ?? 0) + n.r);
      y1 = Math.max(y1, (n.y ?? 0) + n.r + 14);
    }
    const pad = 36;
    const k = Math.max(
      MIN_K,
      Math.min(1.6, (w - pad * 2) / Math.max(1, x1 - x0), (h - pad * 2 - 30) / Math.max(1, y1 - y0)),
    );
    return { k, x: w / 2 - ((x0 + x1) / 2) * k, y: (h - 30) / 2 - ((y0 + y1) / 2) * k };
  }, []);

  const zoomAt = useCallback(
    (px: number, py: number, factor: number, animate: boolean) => {
      const v = anim.current?.to ?? view.current;
      const k = Math.max(MIN_K, Math.min(MAX_K, v.k * factor));
      const f = k / v.k;
      userMoved.current = true;
      setView({ k, x: px - (px - v.x) * f, y: py - (py - v.y) * f }, animate);
    },
    [setView],
  );

  useImperativeHandle(
    ref,
    () => ({
      zoomBy: (f) => zoomAt(size.current.w / 2, size.current.h / 2, f, true),
      fit: () => {
        const v = fitView();
        if (v) setView(v, true);
      },
      touch: (sessionNode, file, kind) => {
        const start = performance.now();
        const color = kind === 'wrote' ? WROTE_COLOR : READ_COLOR;
        pulses.current.set(file, { color, start });
        flashes.current.set(`${sessionNode}>${file}`, { color, start });
        requestDraw();
      },
      follow: (ids) => {
        // Wait a beat so nodes added by this event are in the simulation.
        setTimeout(() => {
          if (drag.current || performance.now() - lastHands.current < HANDS_OFF_MS) return;
          const { w, h } = size.current;
          const list = ids.map((id) => byId.current.get(id)).filter((n): n is SimNode => !!n);
          if (!list.length || !w || !h) return;
          let x0 = Number.POSITIVE_INFINITY;
          let y0 = Number.POSITIVE_INFINITY;
          let x1 = Number.NEGATIVE_INFINITY;
          let y1 = Number.NEGATIVE_INFINITY;
          for (const n of list) {
            x0 = Math.min(x0, (n.x ?? 0) - n.r);
            y0 = Math.min(y0, (n.y ?? 0) - n.r - 24);
            x1 = Math.max(x1, (n.x ?? 0) + n.r);
            y1 = Math.max(y1, (n.y ?? 0) + n.r + 16);
          }
          const cur = anim.current?.to ?? view.current;
          const margin = 70;
          const inView =
            x0 * cur.k + cur.x >= margin &&
            x1 * cur.k + cur.x <= w - margin &&
            y0 * cur.k + cur.y >= margin &&
            y1 * cur.k + cur.y <= h - margin;
          if (inView) return;
          const fitK = Math.min((w - margin * 2) / Math.max(1, x1 - x0), (h - margin * 2) / Math.max(1, y1 - y0));
          const k = Math.max(MIN_K, Math.min(fitK, Math.max(cur.k, 0.8), 1.6));
          userMoved.current = true;
          setView({ k, x: w / 2 - ((x0 + x1) / 2) * k, y: h / 2 - ((y0 + y1) / 2) * k }, true, 700);
        }, 140);
      },
    }),
    [zoomAt, fitView, setView, requestDraw],
  );

  // ---------- layout ----------
  // The simulation only restarts when the set of node ids or edges changes; refetches with the same graph keep it.
  const signature = `${nodes.map((n) => n.id).join('\n')}\u0000${edges.map((e) => `${e.source}>${e.target}:${e.kind}`).join('\n')}`;
  const latest = useRef({ nodes, edges });
  latest.current = { nodes, edges };

  useEffect(() => {
    meta.current = new Map(nodes.map((n) => [n.id, n]));
    glowing.current = nodes.some((n) => n.glow);
    for (const n of simNodes.current) n.r = meta.current.get(n.id)?.r ?? n.r;
    requestDraw();
  }, [nodes, requestDraw]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: the signature stands for nodes and edges
  useEffect(() => {
    const { nodes: ns, edges: es } = latest.current;
    const known = positions.current;
    const adj = new Map<string, string[]>();
    for (const e of es) {
      adj.set(e.source, [...(adj.get(e.source) ?? []), e.target]);
      adj.set(e.target, [...(adj.get(e.target) ?? []), e.source]);
    }
    let fresh = 0;
    const spread = Math.sqrt(ns.length) * 18 + 40;
    const list: SimNode[] = ns.map((n, i) => {
      const prev = known.get(n.id) ?? byId.current.get(n.id);
      if (prev && prev.x !== undefined && prev.y !== undefined) return { id: n.id, r: n.r, x: prev.x, y: prev.y };
      fresh++;
      // New nodes start next to an already placed neighbour, else on a phyllotaxis spiral.
      const nb = (adj.get(n.id) ?? []).map((id) => known.get(id)).find(Boolean);
      if (nb) return { id: n.id, r: n.r, x: nb.x + (Math.random() - 0.5) * 30, y: nb.y + (Math.random() - 0.5) * 30 };
      const a = i * 2.39996;
      const rad = (spread * Math.sqrt(i + 0.5)) / Math.sqrt(ns.length);
      return { id: n.id, r: n.r, x: Math.cos(a) * rad, y: Math.sin(a) * rad };
    });
    const map = new Map(list.map((n) => [n.id, n]));
    const links: SimLink[] = es
      .filter((e) => map.has(e.source) && map.has(e.target))
      .map((e) => ({ source: e.source, target: e.target, kind: e.kind }));
    simNodes.current = list;
    simLinks.current = links;
    byId.current = map;

    const deg = new Map<string, number>();
    for (const l of links) {
      deg.set(l.source as string, (deg.get(l.source as string) ?? 0) + 1);
      deg.set(l.target as string, (deg.get(l.target as string) ?? 0) + 1);
    }
    const big = list.length > 300;
    const s = forceSimulation<SimNode, SimLink>(list)
      .force(
        'link',
        forceLink<SimNode, SimLink>(links)
          .id((d) => d.id)
          .distance((l) => 34 + (l.source as SimNode).r + (l.target as SimNode).r)
          .strength((l) => 0.7 / Math.min(deg.get(endId(l.source)) ?? 1, deg.get(endId(l.target)) ?? 1)),
      )
      .force(
        'charge',
        forceManyBody<SimNode>()
          .strength(big ? -70 : -150)
          .distanceMax(big ? 260 : 420)
          .theta(0.9),
      )
      .force('collide', forceCollide<SimNode>((d) => d.r + 4).iterations(1))
      .force('x', forceX<SimNode>(0).strength(0.05))
      .force('y', forceY<SimNode>(0).strength(0.05))
      // Live additions (a few nodes) only nudge the layout; big changes re-settle it.
      .alpha(fresh > list.length * 0.25 || !known.size ? 1 : fresh > 4 ? 0.35 : fresh ? 0.14 : 0.06)
      .alphaDecay(big ? 0.035 : 0.0228);
    const firstLayout = !known.size;
    if (firstLayout) {
      userMoved.current = false;
      const { w, h } = size.current;
      const k = Math.min(1, Math.max(0.25, Math.sqrt((w * h || 600_000) / (list.length * 3200 + 1))));
      view.current = { k, x: w / 2, y: (h - 30) / 2 };
    }
    s.on('tick', () => {
      for (const n of list) if (n.x !== undefined && n.y !== undefined) known.set(n.id, { x: n.x, y: n.y });
      requestDraw();
    });
    s.on('end', () => {
      if (userMoved.current) return;
      const v = fitView();
      if (v) setView(v, true);
    });
    sim.current = s;
    requestDraw();
    return () => {
      s.stop();
      s.on('tick', null).on('end', null);
    };
  }, [signature, requestDraw, fitView, setView]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: a new search result set needs a redraw
  useEffect(() => requestDraw(), [matches, requestDraw]);

  // When the selection changes, pan to the node if it is off screen.
  useEffect(() => {
    const n = selected ? byId.current.get(selected) : undefined;
    const { w, h } = size.current;
    if (n && w && h) {
      const { k, x, y } = view.current;
      const sx = (n.x ?? 0) * k + x;
      const sy = (n.y ?? 0) * k + y;
      if (sx < 40 || sx > w - 40 || sy < 40 || sy > h - 60)
        setView({ k, x: w / 2 - (n.x ?? 0) * k, y: h / 2 - (n.y ?? 0) * k }, true);
    }
    requestDraw();
  }, [selected, requestDraw, setView]);

  // ---------- size ----------
  useEffect(() => {
    const wrap = wrapRef.current;
    const canvas = canvasRef.current;
    if (!wrap || !canvas) return;
    const ro = new ResizeObserver(() => {
      const r = wrap.getBoundingClientRect();
      const dpr = window.devicePixelRatio || 1;
      const prev = size.current;
      size.current = { w: r.width, h: r.height, dpr };
      canvas.width = Math.round(r.width * dpr);
      canvas.height = Math.round(r.height * dpr);
      canvas.style.width = `${r.width}px`;
      canvas.style.height = `${r.height}px`;
      if (!prev.w) view.current = { ...view.current, x: r.width / 2, y: (r.height - 30) / 2 };
      else
        view.current = {
          ...view.current,
          x: view.current.x + (r.width - prev.w) / 2,
          y: view.current.y + (r.height - prev.h) / 2,
        };
      draw();
    });
    ro.observe(wrap);
    return () => ro.disconnect();
  }, [draw]);

  useEffect(() => {
    const mq = window.matchMedia?.('(prefers-reduced-motion: reduce)');
    const onMq = () => {
      reduced.current = !!mq?.matches;
      requestDraw();
    };
    mq?.addEventListener('change', onMq);
    return () => {
      mq?.removeEventListener('change', onMq);
      cancelAnimationFrame(frame.current);
      clearTimeout(tick.current);
    };
  }, [requestDraw]);

  // ---------- input ----------
  const local = (e: { clientX: number; clientY: number }) => pointIn(canvasRef.current, e);
  const hitTest = (px: number, py: number): SimNode | null => {
    const { k, x, y } = view.current;
    const wx = (px - x) / k;
    const wy = (py - y) / k;
    const list = simNodes.current;
    for (let i = list.length - 1; i >= 0; i--) {
      const n = list[i] as SimNode;
      const d = Math.hypot((n.x ?? 0) - wx, (n.y ?? 0) - wy);
      if (d <= n.r + 4 / k) return n;
    }
    return null;
  };

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      lastHands.current = performance.now();
      const p = pointIn(canvas, e);
      zoomAt(p.x, p.y, Math.exp(-e.deltaY * (e.ctrlKey ? 0.01 : 0.0015)), false);
    };
    canvas.addEventListener('wheel', onWheel, { passive: false });
    return () => canvas.removeEventListener('wheel', onWheel);
  }, [zoomAt]);

  return (
    <div ref={wrapRef} className="absolute inset-0">
      <canvas
        ref={canvasRef}
        className="block cursor-grab touch-none select-none"
        onPointerDown={(e) => {
          if (e.button !== 0) return;
          const p = local(e);
          const node = hitTest(p.x, p.y);
          e.currentTarget.setPointerCapture(e.pointerId);
          anim.current = null;
          lastHands.current = performance.now();
          drag.current = { node, sx: p.x, sy: p.y, v: { ...view.current }, moved: false };
          if (node) {
            node.fx = node.x;
            node.fy = node.y;
          }
        }}
        onPointerMove={(e) => {
          const p = local(e);
          const d = drag.current;
          if (!d) {
            const n = hitTest(p.x, p.y);
            const id = n?.id ?? null;
            if (id !== hover.current) {
              hover.current = id;
              e.currentTarget.style.cursor = id ? 'pointer' : 'grab';
              requestDraw();
            }
            return;
          }
          if (!d.moved && Math.hypot(p.x - d.sx, p.y - d.sy) < 3) return;
          if (!d.moved) {
            d.moved = true;
            userMoved.current = true;
            if (d.node) sim.current?.alphaTarget(0.25).restart();
            e.currentTarget.style.cursor = 'grabbing';
          }
          if (d.node) {
            const { k, x, y } = view.current;
            d.node.fx = (p.x - x) / k;
            d.node.fy = (p.y - y) / k;
          } else {
            userMoved.current = true;
            view.current = { ...d.v, x: d.v.x + p.x - d.sx, y: d.v.y + p.y - d.sy };
            requestDraw();
          }
        }}
        onPointerUp={(e) => {
          const d = drag.current;
          drag.current = null;
          e.currentTarget.style.cursor = hover.current ? 'pointer' : 'grab';
          if (!d) return;
          lastHands.current = performance.now();
          if (d.node) {
            d.node.fx = null;
            d.node.fy = null;
            if (d.moved) sim.current?.alphaTarget(0);
            else props.current.onSelect(d.node.id);
          }
        }}
        onPointerCancel={() => {
          const d = drag.current;
          drag.current = null;
          if (d?.node) {
            d.node.fx = null;
            d.node.fy = null;
            sim.current?.alphaTarget(0);
          }
        }}
        onDoubleClick={(e) => {
          const p = local(e);
          if (hitTest(p.x, p.y)) return;
          const v = fitView();
          if (v) setView(v, true);
        }}
      />
    </div>
  );
}
