import { Anchor } from 'lucide-react';
import { cx } from '../lib/format';

/**
 * The Shipwright logo from the Pencil design (Sidebar › Brand › Mark, node R1NJ6f): an anchor on a rounded
 * square, 26 px with a 15 px icon and 6 px corners at the base size. It inverts with the theme (ink square,
 * on-ink anchor). The OS icons in resources/ are exported from the same frame.
 */
export function BrandMark({ size = 26, className }: { size?: number; className?: string }) {
  return (
    <span
      className={cx('inline-flex shrink-0 items-center justify-center bg-ink text-on-ink', className)}
      style={{ width: size, height: size, borderRadius: Math.round(size * 0.23) }}
      aria-hidden
    >
      <Anchor size={Math.round(size * 0.58)} strokeWidth={2.25} />
    </span>
  );
}

/** Mark plus the "Shipwright" wordmark (Geist 600, -0.2 tracking), as in the sidebar. */
export function BrandLogo({ size = 26, wordmark = true }: { size?: number; wordmark?: boolean }) {
  return (
    <span className="inline-flex items-center gap-2.5 text-ink">
      <BrandMark size={size} />
      {wordmark && (
        <span className="font-semibold tracking-[-0.2px]" style={{ fontSize: Math.round(size * 0.58) }}>
          Shipwright
        </span>
      )}
    </span>
  );
}
