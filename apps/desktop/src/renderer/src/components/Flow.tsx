import { cx } from '../lib/format';

/**
 * A connector between an agent and the model it calls, or between two steps. Idle it is a thin line with an
 * arrow; while the call is live a short glowing pulse travels along it toward the target (`.sw-comet` in
 * styles.css). Reduced motion keeps it still.
 */
export function FlowLink({
  active,
  width = 28,
  className,
  title,
}: {
  active: boolean;
  width?: number;
  className?: string;
  title?: string;
}) {
  const end = width - 5;
  return (
    <svg
      width={width}
      height={8}
      viewBox={`0 0 ${width} 8`}
      aria-hidden={!title}
      role={title ? 'img' : undefined}
      aria-label={title}
      className={cx('shrink-0', active ? 'text-qa' : 'text-border-strong', className)}
      data-flow={active ? 'live' : 'idle'}
    >
      {title && <title>{title}</title>}
      <line x1={1} y1={4} x2={end} y2={4} stroke="currentColor" strokeWidth={1.5} strokeOpacity={active ? 0.35 : 1} />
      {active && (
        <line
          x1={1}
          y1={4}
          x2={end}
          y2={4}
          pathLength={100}
          stroke="currentColor"
          strokeWidth={2.5}
          strokeLinecap="round"
          strokeDasharray="30 82"
          className="sw-comet"
        />
      )}
      <path d={`M${end} 1.5 L${width - 1} 4 L${end} 6.5`} fill="none" stroke="currentColor" strokeWidth={1.5} />
    </svg>
  );
}

/**
 * A call running now along an SVG route `d`: the route as a thin line, and a short glowing pulse travelling to its
 * end. `delay` (s) staggers several routes so they don't pulse in step.
 */
export function LiveRoute({
  d,
  color,
  delay = 0,
  title,
}: {
  d: string;
  color: string;
  delay?: number;
  title?: string;
}) {
  const style = { animationDelay: `${-delay}s` };
  return (
    <g data-testid="live-route">
      {title && <title>{title}</title>}
      <path d={d} fill="none" stroke={color} strokeWidth={1.75} strokeOpacity={0.4} strokeLinecap="round" />
      <path
        d={d}
        pathLength={100}
        fill="none"
        stroke={color}
        strokeWidth={8}
        strokeOpacity={0.16}
        strokeLinecap="round"
        strokeDasharray="12 100"
        className="sw-comet"
        style={style}
      />
      <path
        d={d}
        pathLength={100}
        fill="none"
        stroke={color}
        strokeWidth={2.75}
        strokeLinecap="round"
        strokeDasharray="12 100"
        className="sw-comet"
        style={style}
      />
    </g>
  );
}

/** Wraps a provider chip or bar so it glows while that provider has a live call. */
export const glowCls = (live: boolean) => (live ? 'sw-glow rounded-md' : '');
