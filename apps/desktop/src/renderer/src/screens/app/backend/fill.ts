import { useLayoutEffect, useRef, useState } from 'react';

/** Height that fills the window under the element's top, so the diagram uses the screen and the page doesn't scroll. */
export function useFill(ready: boolean, min = 520) {
  const ref = useRef<HTMLDivElement>(null);
  const [h, setH] = useState<number | null>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: measure once the content mounts
  useLayoutEffect(() => {
    const el = ref.current;
    const main = el?.closest('main');
    if (!el || !main) return;
    const measure = () => {
      const top = el.getBoundingClientRect().top + main.scrollTop - main.getBoundingClientRect().top;
      const pad = Number.parseFloat(getComputedStyle(main).paddingBottom) || 0;
      setH(Math.max(min, Math.floor(main.clientHeight - top - pad)));
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(main);
    return () => ro.disconnect();
  }, [ready]);
  return { ref, h };
}
