import { Maximize2, Minus, Plus } from 'lucide-react';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { IconBtn } from '../../../components/ui';
import { tokenVar } from '../../../lib/theme';
import type { DbRelation, DbTable } from './model';

const W = 248;
const HEAD = 36;
const ROW = 22;
const MAX_ROWS = 14;
const GAP_X = 110;
const GAP_Y = 30;
const MAX_COL_H = 1100;

export const cardHeight = (t: DbTable) =>
  HEAD + Math.min(t.columns.length, MAX_ROWS) * ROW + (t.columns.length > MAX_ROWS ? ROW : 0) + 8;
const key = (t: { schema: string; name: string }) => `${t.schema}.${t.name}`;

/**
 * Layered layout: referenced tables on the left, the tables pointing at them to the right (longest FK path), each
 * column ordered by its parents' positions so edges cross less. Tall columns wrap.
 */
export function layout(tables: DbTable[], relations: DbRelation[]): Map<string, { x: number; y: number; h: number }> {
  const byName = new Map(tables.map((t) => [t.name, t]));
  const parents = new Map<string, string[]>();
  for (const r of relations)
    if (r.from !== r.to && byName.has(r.from) && byName.has(r.to))
      parents.set(r.from, [...(parents.get(r.from) ?? []), r.to]);
  const depth = new Map<string, number>();
  const visit = (n: string, stack: Set<string>): number => {
    const have = depth.get(n);
    if (have != null) return have;
    if (stack.has(n)) return 0;
    stack.add(n);
    const d = Math.max(-1, ...(parents.get(n) ?? []).map((p) => visit(p, stack))) + 1;
    stack.delete(n);
    depth.set(n, d);
    return d;
  };
  for (const t of tables) visit(t.name, new Set());
  // Tables with no relation at all go in their own column at the end, not mixed with the roots.
  const linked = new Set(relations.flatMap((r) => [r.from, r.to]));
  const maxDepth = Math.max(0, ...tables.filter((t) => linked.has(t.name)).map((t) => depth.get(t.name) ?? 0));
  const layers: DbTable[][] = [];
  for (const t of tables) {
    const d = linked.has(t.name) ? (depth.get(t.name) ?? 0) : maxDepth + 1;
    if (!layers[d]) layers[d] = [];
    layers[d].push(t);
  }
  const pos = new Map<string, { x: number; y: number; h: number }>();
  let x = 0;
  for (const layer of layers) {
    if (!layer) continue;
    const ys = (t: DbTable) => {
      const ps = (parents.get(t.name) ?? [])
        .map((p) => pos.get(key(byName.get(p)!))?.y)
        .filter((v): v is number => v != null);
      return ps.length ? ps.reduce((a, b) => a + b, 0) / ps.length : Number.POSITIVE_INFINITY;
    };
    const sorted = [...layer].sort((a, b) => ys(a) - ys(b) || a.name.localeCompare(b.name));
    let y = 0;
    for (const t of sorted) {
      const h = cardHeight(t);
      if (y > 0 && y + h > MAX_COL_H) {
        x += W + GAP_X / 2;
        y = 0;
      }
      pos.set(key(t), { x, y, h });
      y += h + GAP_Y;
    }
    x += W + GAP_X;
  }
  return pos;
}

const rowY = (t: DbTable, column: string | null) => {
  const i = column ? t.columns.findIndex((c) => c.name === column) : -1;
  return i < 0 || i >= MAX_ROWS ? HEAD / 2 : HEAD + i * ROW + ROW / 2;
};

const RLS: Record<string, { label: string; fg: string; bg: string; title: string }> = {
  on: { label: 'RLS', fg: 'qa', bg: 'qa-soft', title: 'Row Level Security is on, with policies' },
  'no-policies': {
    label: 'RLS · no policies',
    fg: 'research',
    bg: 'research-soft',
    title: 'RLS is on but no policy allows anything yet',
  },
  off: {
    label: 'no RLS',
    fg: 'dev',
    bg: 'dev-soft',
    title: 'Row Level Security is not enabled: anyone with the anon key can read and write it',
  },
};
export const rlsBadge = (rls: string | null) => (rls ? RLS[rls] : undefined);

export function ErDiagram({
  tables,
  relations,
  selected,
  onSelect,
  query,
}: {
  tables: DbTable[];
  relations: DbRelation[];
  selected: string | null;
  onSelect: (key: string | null) => void;
  query: string;
}) {
  const pos = useMemo(() => layout(tables, relations), [tables, relations]);
  const wrap = useRef<HTMLDivElement>(null);
  const [view, setView] = useState({ x: 24, y: 24, k: 1 });
  const drag = useRef<{ x: number; y: number; vx: number; vy: number; moved: boolean; hit: string | null } | null>(
    null,
  );
  const byName = useMemo(() => new Map(tables.map((t) => [t.name, t])), [tables]);

  const bounds = useMemo(() => {
    let w = 0;
    let h = 0;
    for (const p of pos.values()) {
      w = Math.max(w, p.x + W);
      h = Math.max(h, p.y + p.h);
    }
    return { w, h };
  }, [pos]);

  const fit = useCallback(() => {
    const el = wrap.current;
    if (!el || !bounds.w) return;
    const r = el.getBoundingClientRect();
    const k = Math.min(1.2, Math.max(0.25, Math.min((r.width - 48) / bounds.w, (r.height - 48) / bounds.h)));
    setView({ k, x: (r.width - bounds.w * k) / 2, y: Math.max(24, (r.height - bounds.h * k) / 2) });
  }, [bounds]);
  // Fit when the set of tables changes (first load, a migration adds one), not on every refresh.
  const shape = tables.map((t) => t.name).join(',');
  // biome-ignore lint/correctness/useExhaustiveDependencies: refit only when the table set changes
  useLayoutEffect(() => fit(), [shape]);

  // Wheel zooms around the pointer (non-passive so the page doesn't scroll).
  useEffect(() => {
    const el = wrap.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const r = el.getBoundingClientRect();
      const mx = e.clientX - r.left;
      const my = e.clientY - r.top;
      setView((v) => {
        const k = Math.min(2.5, Math.max(0.2, v.k * Math.exp(-e.deltaY * 0.0015)));
        return { k, x: mx - ((mx - v.x) * k) / v.k, y: my - ((my - v.y) * k) / v.k };
      });
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, []);

  const zoom = (f: number) => {
    const r = wrap.current?.getBoundingClientRect();
    const mx = (r?.width ?? 800) / 2;
    const my = (r?.height ?? 600) / 2;
    setView((v) => {
      const k = Math.min(2.5, Math.max(0.2, v.k * f));
      return { k, x: mx - ((mx - v.x) * k) / v.k, y: my - ((my - v.y) * k) / v.k };
    });
  };

  const q = query.trim().toLowerCase();
  const match = (t: DbTable) =>
    !q || t.name.toLowerCase().includes(q) || t.columns.some((c) => c.name.toLowerCase().includes(q));
  const sel = selected ? tables.find((t) => key(t) === selected) : null;
  const near = new Set(
    sel ? relations.filter((r) => r.from === sel.name || r.to === sel.name).flatMap((r) => [r.from, r.to]) : [],
  );

  return (
    <div
      ref={wrap}
      data-testid="er-diagram"
      className="relative h-full w-full cursor-grab touch-none overflow-hidden bg-sunken/40 active:cursor-grabbing"
      style={{
        backgroundImage: `radial-gradient(${tokenVar('border')} 1px, transparent 1px)`,
        backgroundSize: `${20 * view.k}px ${20 * view.k}px`,
        backgroundPosition: `${view.x}px ${view.y}px`,
      }}
      onPointerDown={(e) => {
        // The zoom buttons sit on the canvas: capturing their press would swallow the click.
        if (e.button !== 0 || (e.target as Element).closest('button')) return;
        // Pointer capture retargets pointerup to the wrapper: remember the table under the press now.
        const hit = (e.target as Element).closest('[data-table]')?.getAttribute('data-table') ?? null;
        drag.current = { x: e.clientX, y: e.clientY, vx: view.x, vy: view.y, moved: false, hit };
        (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
      }}
      onPointerMove={(e) => {
        const d = drag.current;
        if (!d) return;
        const dx = e.clientX - d.x;
        const dy = e.clientY - d.y;
        if (Math.abs(dx) + Math.abs(dy) > 3) d.moved = true;
        if (d.moved) setView((v) => ({ ...v, x: d.vx + dx, y: d.vy + dy }));
      }}
      onPointerUp={() => {
        const d = drag.current;
        drag.current = null;
        if (d && !d.moved) onSelect(d.hit);
      }}
    >
      <svg width="100%" height="100%" role="img" aria-label="Entity relationship diagram">
        <title>Entity relationship diagram</title>
        <defs>
          <marker
            id="er-one"
            viewBox="0 0 10 10"
            refX="9"
            refY="5"
            markerWidth="9"
            markerHeight="9"
            orient="auto-start-reverse"
          >
            <path d="M 9 1 L 9 9" stroke={tokenVar('ink-3')} strokeWidth="1.4" fill="none" />
          </marker>
          <marker
            id="er-many"
            viewBox="0 0 10 10"
            refX="1"
            refY="5"
            markerWidth="10"
            markerHeight="10"
            orient="auto-start-reverse"
          >
            <path d="M 9 5 L 1 1 M 9 5 L 1 9 M 9 5 L 1 5" stroke={tokenVar('ink-3')} strokeWidth="1.3" fill="none" />
          </marker>
        </defs>
        <g transform={`translate(${view.x} ${view.y}) scale(${view.k})`}>
          {relations.map((r) => {
            const a = byName.get(r.from);
            const b = byName.get(r.to);
            if (!a || !b) return null;
            const pa = pos.get(key(a));
            const pb = pos.get(key(b));
            if (!pa || !pb) return null;
            const ya = pa.y + rowY(a, r.fromColumn);
            const yb = pb.y + rowY(b, r.toColumn ?? b.columns.find((c) => c.pk)?.name ?? null);
            const hot = sel && (r.from === sel.name || r.to === sel.name);
            let d: string;
            if (a === b) {
              const x1 = pa.x + W;
              d = `M ${x1} ${ya} C ${x1 + 50} ${ya}, ${x1 + 50} ${yb}, ${x1} ${yb}`;
            } else {
              const right = pb.x + W / 2 < pa.x + W / 2;
              const x1 = right ? pa.x : pa.x + W;
              const x2 = right ? pb.x + W : pb.x;
              const sameCol = Math.abs(pa.x - pb.x) < 2;
              const c = sameCol ? 60 : Math.max(40, Math.abs(x2 - x1) / 2);
              d = sameCol
                ? `M ${pa.x + W} ${ya} C ${pa.x + W + c} ${ya}, ${pb.x + W + c} ${yb}, ${pb.x + W} ${yb}`
                : `M ${x1} ${ya} C ${x1 + (right ? -c : c)} ${ya}, ${x2 + (right ? c : -c)} ${yb}, ${x2} ${yb}`;
            }
            return (
              <path
                key={`${r.from}.${r.fromColumn ?? r.label ?? ''}->${r.to}.${r.toColumn ?? ''}`}
                d={d}
                data-edge={`${r.from}->${r.to}`}
                fill="none"
                stroke={hot ? tokenVar('plan') : tokenVar('border-strong')}
                strokeWidth={hot ? 2 : 1.4}
                strokeDasharray={r.fromColumn ? undefined : '5 4'}
                markerStart="url(#er-many)"
                markerEnd="url(#er-one)"
                opacity={sel && !hot ? 0.35 : 1}
              />
            );
          })}
          {tables.map((t) => {
            const p = pos.get(key(t));
            if (!p) return null;
            const isSel = selected === key(t);
            const dim = (!!q && !match(t)) || (!!sel && !isSel && !near.has(t.name));
            const badge = rlsBadge(t.rls);
            const badgeW = badge ? badge.label.length * 6.2 + 12 : 0;
            const shown = t.columns.slice(0, MAX_ROWS);
            return (
              <g
                key={key(t)}
                transform={`translate(${p.x} ${p.y})`}
                data-table={key(t)}
                data-testid="er-table"
                className="cursor-pointer"
                opacity={dim ? 0.35 : 1}
              >
                <rect
                  width={W}
                  height={p.h}
                  rx={10}
                  fill={tokenVar('surface')}
                  stroke={isSel ? tokenVar('plan') : tokenVar('border-strong')}
                  strokeWidth={isSel ? 2 : 1}
                  strokeDasharray={t.planned ? '6 4' : undefined}
                />
                <path
                  d={`M 0 10 Q 0 0 10 0 L ${W - 10} 0 Q ${W} 0 ${W} 10 L ${W} ${HEAD} L 0 ${HEAD} Z`}
                  fill={tokenVar('sunken')}
                />
                <line x1={0} x2={W} y1={HEAD} y2={HEAD} stroke={tokenVar('border')} />
                <text x={12} y={HEAD / 2 + 4.5} fontSize={13} fontWeight={600} fill={tokenVar('ink')}>
                  {clip(t.name, badge ? 22 : 30)}
                </text>
                {t.schema !== 'public' && (
                  <text x={12} y={HEAD - 3} fontSize={8.5} fill={tokenVar('ink-3')}>
                    {t.schema === 'main' ? 'on device' : t.schema}
                  </text>
                )}
                {t.planned && !badge && (
                  <text x={W - 12} y={HEAD / 2 + 4} fontSize={10} textAnchor="end" fill={tokenVar('ink-3')}>
                    planned
                  </text>
                )}
                {badge && (
                  <g transform={`translate(${W - badgeW - 8} ${HEAD / 2 - 9})`} data-rls={t.rls}>
                    <title>{badge.title}</title>
                    <rect width={badgeW} height={18} rx={4} fill={tokenVar(badge.bg as never)} />
                    <text
                      x={badgeW / 2}
                      y={12.5}
                      fontSize={10}
                      fontWeight={600}
                      textAnchor="middle"
                      fill={tokenVar(badge.fg as never)}
                    >
                      {badge.label}
                    </text>
                  </g>
                )}
                {shown.map((c, i) => {
                  const y = HEAD + i * ROW + ROW / 2 + 4;
                  return (
                    <g key={c.name}>
                      {c.pk ? (
                        <text x={10} y={y} fontSize={9} fontWeight={700} fill={tokenVar('research')}>
                          PK
                        </text>
                      ) : c.references ? (
                        <text x={10} y={y} fontSize={9} fontWeight={700} fill={tokenVar('plan')}>
                          FK
                        </text>
                      ) : null}
                      <text x={32} y={y} fontSize={11.5} fill={tokenVar('ink')} fontWeight={c.pk ? 600 : 400}>
                        {clip(c.name, 20)}
                        {c.nullable ? '' : ' *'}
                      </text>
                      <text
                        x={W - 10}
                        y={y}
                        fontSize={10.5}
                        textAnchor="end"
                        fill={tokenVar('ink-3')}
                        fontFamily="var(--font-mono, monospace)"
                      >
                        {clip(c.type, 14)}
                      </text>
                    </g>
                  );
                })}
                {t.columns.length > MAX_ROWS && (
                  <text x={32} y={HEAD + MAX_ROWS * ROW + ROW / 2 + 4} fontSize={10.5} fill={tokenVar('ink-3')}>
                    +{t.columns.length - MAX_ROWS} more columns
                  </text>
                )}
              </g>
            );
          })}
        </g>
      </svg>
      <div className="absolute right-3 bottom-3 flex items-center gap-1 rounded-lg border border-border bg-surface p-1 shadow-pop">
        <IconBtn label="Zoom out" onClick={() => zoom(1 / 1.2)}>
          <Minus size={14} />
        </IconBtn>
        <span className="w-10 text-center text-xs tabular-nums text-ink-2">{Math.round(view.k * 100)}%</span>
        <IconBtn label="Zoom in" onClick={() => zoom(1.2)}>
          <Plus size={14} />
        </IconBtn>
        <IconBtn label="Fit to screen" onClick={fit}>
          <Maximize2 size={13} />
        </IconBtn>
      </div>
      <div className="pointer-events-none absolute bottom-3 left-3 flex items-center gap-3 rounded-lg border border-border bg-surface/90 px-2.5 py-1.5 text-2xs text-ink-2">
        <span>
          <b className="text-research">PK</b> primary key
        </span>
        <span>
          <b className="text-plan">FK</b> foreign key
        </span>
        <span>* required</span>
        <span>- - planned / doc relation</span>
      </div>
    </div>
  );
}

const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);
