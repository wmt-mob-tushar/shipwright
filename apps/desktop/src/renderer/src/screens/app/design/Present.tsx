import { ChevronLeft, ChevronRight, ImageOff, Smartphone, X } from 'lucide-react';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { cx } from '../../../lib/format';
import { frameSize, imageUrl, type Screen, stateLabel } from './model';

const BEZEL = 12;

/**
 * Prototype view: one screen at fit size on a dark stage, previous / next through the screens of its module,
 * and an optional phone outline. ← → move, D toggles the device, Esc closes.
 */
export function Present({
  appId,
  screens,
  current,
  natural,
  onMove,
  onClose,
}: {
  appId: string;
  /** The screens of the current module, in canvas order. */
  screens: Screen[];
  current: Screen;
  natural: Record<string, { w: number; h: number }>;
  onMove: (id: string) => void;
  onClose: () => void;
}) {
  const [device, setDevice] = useState(true);
  const stageRef = useRef<HTMLDivElement>(null);
  const [stage, setStage] = useState({ w: 0, h: 0 });
  const idx = Math.max(
    0,
    screens.findIndex((s) => s.id === current.id),
  );
  const prev = screens[idx - 1];
  const next = screens[idx + 1];

  useLayoutEffect(() => {
    const el = stageRef.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setStage({ w: el.clientWidth, h: el.clientHeight }));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const nav = useRef({ prev, next, onMove, onClose });
  nav.current = { prev, next, onMove, onClose };
  useEffect(() => {
    const down = (e: KeyboardEvent) => {
      const n = nav.current;
      if (e.key === 'Escape') n.onClose();
      else if ((e.key === 'ArrowLeft' || e.key === 'ArrowUp') && n.prev) n.onMove(n.prev.id);
      else if ((e.key === 'ArrowRight' || e.key === 'ArrowDown' || e.key === ' ') && n.next) n.onMove(n.next.id);
      else if (e.key === 'd' || e.key === 'D') setDevice((d) => !d);
      else return;
      e.preventDefault();
      e.stopPropagation();
    };
    window.addEventListener('keydown', down, true);
    return () => window.removeEventListener('keydown', down, true);
  }, []);

  const { w, h } = frameSize(current, natural[current.id]);
  const pad = device ? BEZEL : 0;
  const scale = stage.w && stage.h ? Math.min((stage.w - pad * 2) / w, (stage.h - pad * 2) / h, 2) : 0;
  const sw = Math.max(0, w * scale);
  const sh = Math.max(0, h * scale);
  const radius = device ? Math.min(44, sw * 0.12) : 0;

  return createPortal(
    <div
      className="fixed inset-0 z-[70] flex flex-col bg-bg text-ink"
      role="dialog"
      aria-modal="true"
      aria-label={`Presenting ${current.name}`}
      data-testid="design-present"
    >
      <header className="flex items-center gap-3 border-b border-border px-5 py-3">
        <div className="flex min-w-0 flex-1 items-baseline gap-2">
          <span className="truncate text-base font-semibold text-ink">{current.name}</span>
          <span className="rounded-sm bg-sunken px-1.5 py-0.5 text-2xs font-medium text-ink-2">
            {stateLabel(current.state)}
          </span>
          <span className="truncate text-xs text-ink-3">{current.module}</span>
        </div>
        <span className="font-mono text-xs tabular-nums text-ink-3">
          {idx + 1} / {screens.length}
        </span>
        <button
          type="button"
          onClick={() => setDevice((d) => !d)}
          aria-pressed={device}
          title="Device frame (D)"
          className={cx(
            'inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1 text-xs font-medium',
            device
              ? 'border-border-strong bg-sunken text-ink'
              : 'border-border text-ink-2 hover:bg-sunken hover:text-ink',
          )}
        >
          <Smartphone size={13} /> Device
        </button>
        <button
          type="button"
          onClick={onClose}
          aria-label="Close (Esc)"
          title="Close (Esc)"
          className="inline-flex size-8 items-center justify-center rounded-lg text-ink-2 hover:bg-sunken hover:text-ink"
        >
          <X size={16} />
        </button>
      </header>
      <div className="relative flex min-h-0 flex-1 items-center justify-center px-20 py-8">
        <NavButton side="left" target={prev} onMove={onMove} />
        <div ref={stageRef} className="flex size-full items-center justify-center">
          {scale > 0 && (
            <div
              className={cx('relative shrink-0', device && 'bg-code-bg shadow-2xl')}
              style={{
                width: sw + pad * 2,
                height: sh + pad * 2,
                padding: pad,
                borderRadius: device ? radius + pad : 2,
                boxShadow: device ? '0 0 0 1.5px var(--color-border-strong)' : undefined,
              }}
            >
              <div
                className="relative size-full overflow-hidden bg-surface"
                style={{ borderRadius: radius, boxShadow: device ? undefined : '0 0 0 1px var(--color-border)' }}
              >
                {current.exists ? (
                  <img
                    key={current.id}
                    src={imageUrl(appId, current)}
                    alt={current.name}
                    draggable={false}
                    className="block size-full object-cover"
                    data-testid="present-image"
                  />
                ) : (
                  <div className="flex size-full flex-col items-center justify-center gap-2 bg-sunken text-sm text-ink-3">
                    <ImageOff size={22} /> Missing file
                  </div>
                )}
                {device && (
                  <span
                    className="pointer-events-none absolute left-1/2 -translate-x-1/2 rounded-full bg-code-bg"
                    style={{ top: sh * 0.012, width: sw * 0.3, height: Math.max(10, sh * 0.034) }}
                  />
                )}
              </div>
            </div>
          )}
        </div>
        <NavButton side="right" target={next} onMove={onMove} />
      </div>
      <footer className="flex items-center justify-center gap-4 px-5 pb-4 text-2xs text-ink-3">
        <div className="flex items-center gap-1.5">
          {screens.map((s) => (
            <button
              key={s.id}
              type="button"
              onClick={() => onMove(s.id)}
              title={`${s.name} · ${stateLabel(s.state)}`}
              aria-label={`${s.name} ${s.state}`}
              className={cx(
                'h-1.5 rounded-full transition-all',
                s.id === current.id ? 'w-5 bg-ink' : 'w-1.5 bg-border-strong hover:bg-ink-3',
              )}
            />
          ))}
        </div>
        <span>← → move · D device frame · Esc close</span>
      </footer>
    </div>,
    document.body,
  );
}

function NavButton({
  side,
  target,
  onMove,
}: {
  side: 'left' | 'right';
  target?: Screen;
  onMove: (id: string) => void;
}) {
  const Icon = side === 'left' ? ChevronLeft : ChevronRight;
  return (
    <button
      type="button"
      disabled={!target}
      onClick={() => target && onMove(target.id)}
      aria-label={side === 'left' ? 'Previous screen' : 'Next screen'}
      title={target ? `${target.name} · ${stateLabel(target.state)}` : undefined}
      className={cx(
        'absolute top-1/2 z-10 inline-flex size-11 -translate-y-1/2 items-center justify-center rounded-full border border-border bg-surface text-ink-2 transition-colors hover:bg-sunken hover:text-ink disabled:opacity-25',
        side === 'left' ? 'left-5' : 'right-5',
      )}
    >
      <Icon size={20} />
    </button>
  );
}
