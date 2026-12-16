import type { ReactNode } from 'react';
import { useEffect, useRef, useState } from 'react';
import { cx } from '../lib/format';

/**
 * A page header that stays at the top of Shell's scrolling <main> (px-4 py-6 lg:px-7), flush under the top bar.
 * It bleeds to main's edges with the page background behind it; once the page has scrolled it turns translucent with
 * a backdrop blur and a hairline rule. It publishes its measured height (ResizeObserver) as `--sticky-h` on <main>,
 * so sticky columns below can sit under it. `contained` keeps it inside its own column (Settings: the section nav
 * sits beside it) instead of bleeding to main's left and right edges.
 */
export function StickyHeader({
  children,
  className,
  contained = false,
}: {
  children: ReactNode;
  className?: string;
  contained?: boolean;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [scrolled, setScrolled] = useState(false);
  // A sticky box sticks at the scroll container's padding edge, not its top. <main> has top padding, so the header
  // sticks at minus that padding (its own pt-6 fills it) and nothing shows above it.
  const [pad, setPad] = useState(24);
  // How far the header's parent sits from main's inner edges, so the header can bleed to both edges exactly even
  // when a page wraps it in a narrower column.
  const [bleed, setBleed] = useState<{ l: number; r: number } | null>(null);
  useEffect(() => {
    const el = ref.current;
    const main = el?.closest('main');
    if (!el || !main) return;
    const onScroll = () => setScrolled(main.scrollTop > 0);
    onScroll();
    main.addEventListener('scroll', onScroll, { passive: true });
    const p = Number.parseFloat(getComputedStyle(main).paddingTop) || 0;
    setPad(p);
    // Height below main's padding line: sticky columns use top: var(--sticky-h) + gap and line up under it.
    const publish = () => main.style.setProperty('--sticky-h', `${Math.max(0, el.offsetHeight - p)}px`);
    publish();
    const measure = () => {
      const parent = el.parentElement;
      if (!parent) return;
      const m = main.getBoundingClientRect();
      const pr = parent.getBoundingClientRect();
      const l = Math.round(pr.left - m.left);
      const r = Math.round(m.left + main.clientWidth - pr.right);
      setBleed((b) => (b && b.l === l && b.r === r ? b : { l, r }));
    };
    if (!contained) measure();
    const ro = new ResizeObserver(() => {
      publish();
      if (!contained) measure();
    });
    ro.observe(el);
    ro.observe(main);
    if (el.parentElement) ro.observe(el.parentElement);
    return () => {
      main.removeEventListener('scroll', onScroll);
      ro.disconnect();
      main.style.removeProperty('--sticky-h');
    };
  }, [contained]);
  return (
    <div
      ref={ref}
      data-sticky-header=""
      data-scrolled={scrolled || undefined}
      style={{
        top: -pad,
        ...(bleed && {
          marginLeft: -bleed.l,
          marginRight: -bleed.r,
          paddingLeft: bleed.l,
          paddingRight: bleed.r,
          width: `calc(100% + ${bleed.l + bleed.r}px)`,
          maxWidth: 'none',
        }),
      }}
      className={cx(
        'z-20 transition-[background-color,box-shadow] duration-150',
        // Contained headers share the page with Settings' nav, which is itself sticky until lg: stick from lg up.
        contained ? 'max-lg:before:hidden lg:sticky lg:-mt-6 lg:pt-6' : 'sticky -mx-4 -mt-6 px-4 pt-6 lg:-mx-7 lg:px-7',
        // Scrolled: translucent page colour over a blur (on a pseudo-element, so fixed overlays opened from the
        // header are not trapped by a backdrop-filter containing block) and a hairline under it.
        scrolled
          ? 'bg-bg/90 shadow-[0_1px_0_var(--color-border),0_6px_16px_-12px_var(--color-scrim)] before:pointer-events-none before:absolute before:inset-0 before:-z-10 before:backdrop-blur-md'
          : 'bg-bg',
        className,
      )}
    >
      {children}
    </div>
  );
}

/**
 * A side rail that stays in view under a page's StickyHeader from xl up and scrolls on its own when it is taller
 * than the window (Pipeline, Build plan, Memory, Documents, Graph). Below xl it stacks under the page as usual.
 */
export const stickyRail =
  'xl:sticky xl:top-[calc(var(--sticky-h,0px)_+_16px)] xl:max-h-[calc(100vh_-_56px_-_var(--sticky-h,0px)_-_40px)] xl:self-start xl:overflow-y-auto xl:overscroll-contain xl:[scrollbar-width:thin] [&>*]:shrink-0';
