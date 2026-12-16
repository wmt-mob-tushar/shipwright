import { ImageOff, Maximize2, Minus, Plus } from 'lucide-react';
import { forwardRef, memo, useCallback, useEffect, useImperativeHandle, useRef, useState } from 'react';
import { Button, IconBtn } from '../../../components/ui';
import { cx } from '../../../lib/format';
import { clampZ, type Frame, fitRect, imageUrl, type ModuleRow, type Rect, stateLabel, type Viewport } from './model';

export interface CanvasHandle {
  fitAll: (animate?: boolean) => void;
  zoomToFrame: (id: string, animate?: boolean) => void;
}

const reducedMotion = () => window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;
const ease = (t: number) => 1 - (1 - t) ** 3;
/** Labels turn off when they would be bigger than the frames they name. */
const LABEL_MIN_Z = 0.09;

const isTyping = (t: EventTarget | null) =>
  t instanceof HTMLElement && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName));

/**
 * Read-only preview of the frames exported from Pencil: every frame on one transformed layer over a dotted grid. Pan and zoom write the transform
 * straight to the DOM (no React render per frame), so 100+ frames stay smooth.
 */
export const DesignCanvas = forwardRef<
  CanvasHandle,
  {
    appId: string;
    frames: Frame[];
    rows: ModuleRow[];
    bounds: Rect;
    selected: string | null;
    onSelect: (id: string | null) => void;
    onNatural: (id: string, w: number, h: number) => void;
    /** Keyboard shortcuts off (the present overlay is open). */
    paused: boolean;
    summary: string;
    updatedAt: number | null;
  }
>(function DesignCanvas(
  { appId, frames, rows, bounds, selected, onSelect, onNatural, paused, summary, updatedAt },
  ref,
) {
  const boxRef = useRef<HTMLDivElement>(null);
  const layerRef = useRef<HTMLDivElement>(null);
  const vp = useRef<Viewport>({ x: 0, y: 0, z: 1 });
  const size = useRef({ w: 0, h: 0 });
  const anim = useRef<number | null>(null);
  const idle = useRef<ReturnType<typeof setTimeout> | null>(null);
  const fitted = useRef(false);
  const [pct, setPct] = useState(100);
  const [space, setSpace] = useState(false);
  const [panning, setPanning] = useState(false);

  const apply = useCallback(() => {
    const layer = layerRef.current;
    const box = boxRef.current;
    if (!layer || !box) return;
    const { x, y, z } = vp.current;
    layer.style.transform = `translate3d(${x}px, ${y}px, 0) scale(${z})`;
    if (layer.style.getPropertyValue('--z') !== String(z)) {
      layer.style.setProperty('--z', String(z));
      layer.dataset.labels = z >= LABEL_MIN_Z ? 'on' : 'off';
    }
    // Dots every 24 canvas px, regrouped by 4 when they would get denser than 12 screen px.
    let step = 24 * z;
    while (step < 12) step *= 4;
    box.style.backgroundSize = `${step}px ${step}px`;
    box.style.backgroundPosition = `${x}px ${y}px`;
    // Rasterize as a moving layer while it moves, then let it repaint crisp at the new scale.
    layer.style.willChange = 'transform';
    if (idle.current) clearTimeout(idle.current);
    idle.current = setTimeout(() => {
      if (layerRef.current) layerRef.current.style.willChange = 'auto';
    }, 160);
    setPct(Math.round(z * 100));
  }, []);

  const stopAnim = useCallback(() => {
    if (anim.current) cancelAnimationFrame(anim.current);
    anim.current = null;
  }, []);

  /** Moves to `to`, eased in log-zoom around the view centre (or at once with reduced motion). */
  const go = useCallback(
    (to: Viewport, animate = true) => {
      stopAnim();
      const { w, h } = size.current;
      const from = { ...vp.current };
      if (!animate || reducedMotion() || !w) {
        vp.current = to;
        apply();
        return;
      }
      const c0 = { x: (w / 2 - from.x) / from.z, y: (h / 2 - from.y) / from.z };
      const c1 = { x: (w / 2 - to.x) / to.z, y: (h / 2 - to.y) / to.z };
      const l0 = Math.log(from.z);
      const l1 = Math.log(to.z);
      const t0 = performance.now();
      const step = (now: number) => {
        const t = Math.min(1, (now - t0) / 280);
        const e = ease(t);
        const z = Math.exp(l0 + (l1 - l0) * e);
        const cx = c0.x + (c1.x - c0.x) * e;
        const cy = c0.y + (c1.y - c0.y) * e;
        vp.current = { z, x: w / 2 - cx * z, y: h / 2 - cy * z };
        apply();
        anim.current = t < 1 ? requestAnimationFrame(step) : null;
      };
      anim.current = requestAnimationFrame(step);
    },
    [apply, stopAnim],
  );

  const zoomAt = useCallback(
    (sx: number, sy: number, factor: number, animate = false) => {
      const { x, y, z } = vp.current;
      const nz = clampZ(z * factor);
      const k = nz / z;
      const to = { z: nz, x: sx - (sx - x) * k, y: sy - (sy - y) * k };
      if (animate) go(to);
      else {
        stopAnim();
        vp.current = to;
        apply();
      }
    },
    [apply, go, stopAnim],
  );
  const zoomCentre = useCallback(
    (factor: number) => zoomAt(size.current.w / 2, size.current.h / 2, factor, true),
    [zoomAt],
  );
  const zoomTo = useCallback((z: number) => zoomCentre(z / vp.current.z), [zoomCentre]);

  const framesRef = useRef(frames);
  framesRef.current = frames;
  const boundsRef = useRef(bounds);
  boundsRef.current = bounds;

  const fitAll = useCallback(
    (animate = true) => {
      const b = boundsRef.current;
      if (!size.current.w || !b.w) return;
      // Room above the first row for the module title and frame labels.
      go(fitRect({ x: b.x, y: b.y - 60, w: b.w, h: b.h + 60 }, size.current.w, size.current.h, 48, 1), animate);
    },
    [go],
  );
  const zoomToFrame = useCallback(
    (id: string, animate = true) => {
      const f = framesRef.current.find((x) => x.id === id);
      if (!f || !size.current.w) return;
      go(fitRect({ x: f.x, y: f.y - 24, w: f.w, h: f.h + 24 }, size.current.w, size.current.h, 56, 2), animate);
    },
    [go],
  );
  useImperativeHandle(ref, () => ({ fitAll, zoomToFrame }), [fitAll, zoomToFrame]);

  // Size tracking, and the first fit once there is something to fit.
  useEffect(() => {
    const box = boxRef.current;
    if (!box) return;
    const ro = new ResizeObserver(() => {
      const r = box.getBoundingClientRect();
      const prev = size.current;
      size.current = { w: r.width, h: r.height };
      if (!fitted.current && r.width && boundsRef.current.w) {
        fitted.current = true;
        fitAll(false);
      } else if (prev.w && (prev.w !== r.width || prev.h !== r.height)) {
        // Keep the view centre where it was.
        vp.current = {
          ...vp.current,
          x: vp.current.x + (r.width - prev.w) / 2,
          y: vp.current.y + (r.height - prev.h) / 2,
        };
        apply();
      }
    });
    ro.observe(box);
    apply();
    return () => {
      ro.disconnect();
      stopAnim();
      if (idle.current) clearTimeout(idle.current);
    };
  }, [apply, fitAll, stopAnim]);
  useEffect(() => {
    if (!fitted.current && size.current.w && bounds.w) {
      fitted.current = true;
      fitAll(false);
    }
  }, [bounds.w, fitAll]);

  // Wheel: scroll pans, ctrl/⌘ + scroll (and trackpad pinch, which arrives as ctrl + wheel) zooms at the cursor.
  useEffect(() => {
    const box = boxRef.current;
    if (!box) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const unit = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? size.current.h : 1;
      const r = box.getBoundingClientRect();
      if (e.ctrlKey || e.metaKey) {
        const d = Math.max(-60, Math.min(60, e.deltaY * unit));
        zoomAt(e.clientX - r.left, e.clientY - r.top, Math.exp(-d * 0.006));
        return;
      }
      let dx = e.deltaX * unit;
      let dy = e.deltaY * unit;
      if (e.shiftKey && !dx) {
        dx = dy;
        dy = 0;
      }
      stopAnim();
      vp.current = { ...vp.current, x: vp.current.x - dx, y: vp.current.y - dy };
      apply();
    };
    box.addEventListener('wheel', onWheel, { passive: false });
    return () => box.removeEventListener('wheel', onWheel);
  }, [apply, zoomAt, stopAnim]);

  // Drag to pan: empty canvas, middle button anywhere, or space + drag anywhere.
  const drag = useRef<{ id: number; sx: number; sy: number; x: number; y: number; moved: boolean } | null>(null);
  const clickBlocked = useRef(false);
  const onPointerDown = (e: React.PointerEvent) => {
    const onFrame = !!(e.target as HTMLElement).closest('[data-frame]');
    const pan = e.button === 1 || (e.button === 0 && (space || !onFrame));
    clickBlocked.current = false;
    if (!pan) return;
    e.preventDefault();
    stopAnim();
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    drag.current = { id: e.pointerId, sx: e.clientX, sy: e.clientY, x: vp.current.x, y: vp.current.y, moved: false };
  };
  const onPointerMove = (e: React.PointerEvent) => {
    const d = drag.current;
    if (!d || d.id !== e.pointerId) return;
    const dx = e.clientX - d.sx;
    const dy = e.clientY - d.sy;
    if (!d.moved && Math.hypot(dx, dy) < 3) return;
    if (!d.moved) setPanning(true);
    d.moved = true;
    vp.current = { ...vp.current, x: d.x + dx, y: d.y + dy };
    apply();
  };
  const onPointerUp = (e: React.PointerEvent) => {
    const d = drag.current;
    if (!d || d.id !== e.pointerId) return;
    drag.current = null;
    setPanning(false);
    clickBlocked.current = d.moved;
    // A click (no drag) on empty canvas clears the selection, like Figma.
    if (!d.moved && e.button === 0 && !space && !(e.target as HTMLElement).closest('[data-frame]')) onSelect(null);
  };

  // Keyboard: Shift+1 fit all, Shift+2 zoom to selection, Shift+0 100%, +/- zoom, arrows step the selection to the
  // previous / next screen (frames never move), Esc clears.
  const sel = useRef(selected);
  sel.current = selected;
  useEffect(() => {
    if (paused) return;
    const down = (e: KeyboardEvent) => {
      if (isTyping(e.target) || e.altKey) return;
      if (e.code === 'Space' && !(e.target instanceof HTMLButtonElement)) {
        e.preventDefault();
        if (!e.repeat) setSpace(true);
        return;
      }
      if (e.ctrlKey || e.metaKey) return;
      const list = framesRef.current;
      const idx = list.findIndex((f) => f.id === sel.current);
      if (e.shiftKey && e.code === 'Digit1') fitAll();
      else if (e.shiftKey && e.code === 'Digit2') {
        if (sel.current) zoomToFrame(sel.current);
      } else if (e.shiftKey && e.code === 'Digit0') zoomTo(1);
      else if (e.key === '+' || e.key === '=') zoomCentre(1.25);
      else if (e.key === '-' || e.key === '_') zoomCentre(0.8);
      else if (e.key === 'Escape') {
        if (!sel.current) return;
        onSelect(null);
      } else if (['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(e.key)) {
        if (!list.length) return;
        const back = e.key === 'ArrowLeft' || e.key === 'ArrowUp';
        const next =
          idx === -1 ? (back ? list.length - 1 : 0) : Math.max(0, Math.min(list.length - 1, idx + (back ? -1 : 1)));
        const id = list[next]!.id;
        onSelect(id);
        zoomToFrame(id);
      } else return;
      e.preventDefault();
    };
    const up = (e: KeyboardEvent) => {
      if (e.code === 'Space') setSpace(false);
    };
    const blur = () => setSpace(false);
    window.addEventListener('keydown', down);
    window.addEventListener('keyup', up);
    window.addEventListener('blur', blur);
    return () => {
      window.removeEventListener('keydown', down);
      window.removeEventListener('keyup', up);
      window.removeEventListener('blur', blur);
    };
  }, [paused, fitAll, zoomToFrame, zoomTo, zoomCentre, onSelect]);

  const pickFrame = useCallback(
    (id: string) => {
      if (clickBlocked.current) return;
      onSelect(id);
    },
    [onSelect],
  );
  const fitFrame = useCallback((id: string) => zoomToFrame(id), [zoomToFrame]);

  return (
    <section className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden rounded-xl border border-border bg-surface">
      <div className="flex min-h-[45px] items-center gap-2 border-b border-border px-3.5 py-2">
        <span className="min-w-0 truncate whitespace-nowrap text-sm font-semibold text-ink">{summary}</span>
        <Updated at={updatedAt} />
        <span className="flex-1" />
        <IconBtn label="Zoom out (−)" onClick={() => zoomCentre(0.8)}>
          <Minus size={12} />
        </IconBtn>
        <span
          className="w-11 text-center font-mono text-xs tabular-nums text-ink-2"
          data-testid="zoom-pct"
          title="Zoom"
        >
          {pct}%
        </span>
        <IconBtn label="Zoom in (+)" onClick={() => zoomCentre(1.25)}>
          <Plus size={12} />
        </IconBtn>
        <span className="mx-1 h-4 w-px bg-border" />
        <Button kind="ghost" onClick={() => fitAll()} title="Fit all (Shift+1)">
          <Maximize2 size={12} /> Fit all
        </Button>
        <Button kind="ghost" onClick={() => zoomTo(1)} title="Actual size (Shift+0)">
          100%
        </Button>
      </div>
      <div
        ref={boxRef}
        data-testid="design-canvas"
        className={cx(
          '@container relative min-h-0 flex-1 touch-none select-none overflow-hidden bg-sunken',
          panning ? 'cursor-grabbing' : space ? 'cursor-grab' : 'cursor-default',
        )}
        style={{
          backgroundImage:
            'radial-gradient(circle, color-mix(in srgb, var(--color-ink) 16%, transparent) 1px, transparent 1.3px)',
        }}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerUp}
        onAuxClick={(e) => e.preventDefault()}
      >
        <div
          ref={layerRef}
          className="group/layer absolute left-0 top-0 origin-top-left"
          style={{ ['--z' as string]: '1' }}
          data-labels="on"
        >
          {rows.map((r) => (
            <div
              key={r.module}
              className="pointer-events-none absolute flex items-baseline gap-[0.6em] whitespace-nowrap font-semibold text-ink"
              style={{
                left: r.x,
                top: r.y,
                transform: 'translateY(calc(-100% - 30px / var(--z)))',
                fontSize: 'calc(13px / var(--z))',
              }}
            >
              {r.module}
              <span className="font-mono font-normal text-ink-3" style={{ fontSize: '0.8em' }}>
                {r.count}
              </span>
            </div>
          ))}
          {frames.map((f) => (
            <FrameView
              key={f.id}
              appId={appId}
              frame={f}
              selected={f.id === selected}
              onPick={pickFrame}
              onFit={fitFrame}
              onNatural={onNatural}
            />
          ))}
        </div>
        <div className="pointer-events-none absolute bottom-3 left-3 flex items-center gap-2.5 whitespace-nowrap rounded-xl border border-border bg-glass px-2.5 py-1.5 text-2xs text-ink-3 @max-[620px]:hidden">
          <Hint k="Ctrl + scroll">zoom</Hint>
          <Hint k="Space + drag">pan</Hint>
          <Hint k="Shift 1">fit</Hint>
          <Hint k="← →">next screen</Hint>
        </div>
      </div>
    </section>
  );
});

function Hint({ k, children }: { k: string; children: string }) {
  return (
    <span className="inline-flex items-center gap-1 whitespace-nowrap">
      <kbd className="rounded-xs border border-border bg-surface px-1 font-mono text-[10px] text-ink-2">{k}</kbd>
      {children}
    </span>
  );
}

/** "Updated just now" with a pulsing dot for a little while after the design folder changes. */
function Updated({ at }: { at: number | null }) {
  const [, setTick] = useState(0);
  useEffect(() => {
    if (!at) return;
    const t = setInterval(() => setTick((n) => n + 1), 5000);
    return () => clearInterval(t);
  }, [at]);
  if (!at) return null;
  const s = Math.round((Date.now() - at) / 1000);
  const fresh = s < 20;
  return (
    <span
      className={cx(
        'inline-flex items-center gap-1.5 whitespace-nowrap rounded-sm px-1.5 py-0.5 text-2xs font-medium',
        fresh ? 'bg-qa-soft text-qa' : 'text-ink-3',
      )}
      data-testid="design-updated"
    >
      <span className="relative flex size-1.5">
        {fresh && <span className="absolute inline-flex size-full animate-ping rounded-full bg-qa opacity-60" />}
        <span className={cx('relative inline-flex size-1.5 rounded-full', fresh ? 'bg-qa' : 'bg-ink-3')} />
      </span>
      {fresh ? 'Updated just now' : s < 90 ? `Updated ${s}s ago` : `Updated ${Math.round(s / 60)}m ago`}
    </span>
  );
}

/** One frame: its name label above (constant screen size), the image at real pixel size, a selection box. */
const FrameView = memo(function FrameView({
  appId,
  frame,
  selected,
  onPick,
  onFit,
  onNatural,
}: {
  appId: string;
  frame: Frame;
  selected: boolean;
  onPick: (id: string) => void;
  onFit: (id: string) => void;
  onNatural: (id: string, w: number, h: number) => void;
}) {
  const { screen: s } = frame;
  const [broken, setBroken] = useState(false);
  const src = imageUrl(appId, s);
  // biome-ignore lint/correctness/useExhaustiveDependencies: a new file version gets a new chance to load
  useEffect(() => setBroken(false), [src]);
  const label = s.state === 'default' ? s.name : `${s.name} · ${stateLabel(s.state)}`;
  return (
    // Frames are picked with the mouse; the keyboard walks them with the arrow keys (handled by the canvas).
    // biome-ignore lint/a11y/noStaticElementInteractions: canvas frame, keyboard handled by the canvas
    // biome-ignore lint/a11y/useKeyWithClickEvents: canvas frame, keyboard handled by the canvas
    <div
      data-frame={s.id}
      className="absolute"
      style={{ left: frame.x, top: frame.y, width: frame.w, height: frame.h }}
      onClick={() => onPick(s.id)}
      onDoubleClick={() => onFit(s.id)}
    >
      <div
        className={cx(
          'pointer-events-none absolute bottom-full left-0 max-w-full truncate whitespace-nowrap leading-[1.4] group-data-[labels=off]/layer:hidden',
          selected ? 'font-medium text-plan' : 'text-ink-2',
        )}
        style={{ fontSize: 'calc(11px / var(--z))', marginBottom: 'calc(6px / var(--z))' }}
      >
        {label}
      </div>
      <div
        className="absolute inset-0 overflow-hidden bg-surface"
        style={{
          boxShadow:
            '0 0 0 1px var(--color-border), 0 8px 24px -6px color-mix(in srgb, var(--color-ink) 16%, transparent)',
        }}
      >
        {s.exists && !broken ? (
          <img
            src={src}
            alt={label}
            width={frame.w}
            height={frame.h}
            loading="lazy"
            decoding="async"
            draggable={false}
            className="block size-full object-cover"
            onLoad={(e) => {
              const img = e.currentTarget;
              if ((!s.width || !s.height) && img.naturalWidth) onNatural(s.id, img.naturalWidth, img.naturalHeight);
            }}
            onError={() => setBroken(true)}
          />
        ) : (
          <div className="flex size-full flex-col items-center justify-center gap-[0.6em] bg-sunken text-ink-3">
            <ImageOff style={{ width: 'calc(22px / var(--z))', height: 'calc(22px / var(--z))' }} />
            <span style={{ fontSize: 'calc(12px / var(--z))' }}>{broken ? "Can't load image" : 'Missing file'}</span>
          </div>
        )}
      </div>
      {selected && <Selection />}
    </div>
  );
});

/** The selected frame: a plain 2px blue outline, constant on screen at any zoom (this is a preview, not an editor). */
function Selection() {
  return (
    <div
      className="pointer-events-none absolute inset-0"
      style={{ outline: 'calc(2px / var(--z)) solid var(--color-plan)', outlineOffset: 'calc(1px / var(--z))' }}
      data-testid="frame-selected"
    />
  );
}
