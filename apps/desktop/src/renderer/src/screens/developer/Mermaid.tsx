import { useEffect, useRef, useState } from 'react';
import { CodeBlock } from '../../components/CodeBlock';
import { cx } from '../../lib/format';
import { onThemeChange } from '../app/graph/paint';

/**
 * A ```mermaid fence drawn as SVG. Mermaid is loaded lazily (its own chunk, only when a doc has a diagram), runs with
 * securityLevel "strict" inside the app's CSP (no eval; its SVG <style> needs only style-src 'unsafe-inline'), and
 * takes its colours from the theme tokens, redrawing when the theme flips. A diagram that fails to parse shows its
 * source and the error instead.
 */
type MermaidApi = typeof import('mermaid')['default'];
let loader: Promise<MermaidApi> | null = null;
const load = () => {
  loader ??= import('mermaid').then((m) => m.default);
  return loader;
};
let seq = 0;
/** Mermaid's renderer is global: one diagram at a time, in order. */
let queue: Promise<unknown> = Promise.resolve();

/** A theme token as a colour Mermaid can parse (it can't read var(): resolve it, normalise through a canvas). */
function color(token: string): string {
  const probe = document.createElement('span');
  probe.style.color = `var(${token})`;
  probe.style.display = 'none';
  document.body.appendChild(probe);
  const c = getComputedStyle(probe).color;
  probe.remove();
  const ctx = document.createElement('canvas').getContext('2d');
  if (!ctx) return c;
  ctx.fillStyle = c;
  return String(ctx.fillStyle);
}

function themeVariables() {
  const surface = color('--color-surface');
  const sunken = color('--color-sunken');
  const ink = color('--color-ink');
  const ink2 = color('--color-ink-2');
  const ink3 = color('--color-ink-3');
  const border = color('--color-border-strong');
  const plan = color('--color-plan');
  const planSoft = color('--color-plan-soft');
  const bg = color('--color-bg');
  return {
    darkMode: document.documentElement.getAttribute('data-theme') === 'dark',
    fontFamily: getComputedStyle(document.documentElement).getPropertyValue('--font-sans').trim() || 'sans-serif',
    fontSize: '13px',
    background: surface,
    primaryColor: sunken,
    primaryTextColor: ink,
    primaryBorderColor: border,
    secondaryColor: planSoft,
    secondaryTextColor: ink,
    secondaryBorderColor: plan,
    tertiaryColor: bg,
    tertiaryTextColor: ink,
    tertiaryBorderColor: border,
    lineColor: ink3,
    textColor: ink,
    mainBkg: sunken,
    nodeBorder: border,
    clusterBkg: bg,
    clusterBorder: border,
    edgeLabelBackground: surface,
    titleColor: ink,
    actorBkg: sunken,
    actorBorder: border,
    actorTextColor: ink,
    actorLineColor: ink3,
    signalColor: ink2,
    signalTextColor: ink,
    labelBoxBkgColor: sunken,
    labelBoxBorderColor: border,
    labelTextColor: ink,
    loopTextColor: ink2,
    noteBkgColor: planSoft,
    noteTextColor: ink,
    noteBorderColor: plan,
    activationBkgColor: planSoft,
    activationBorderColor: plan,
    sequenceNumberColor: surface,
  };
}

export function Mermaid({ code }: { code: string }) {
  const ref = useRef<HTMLDivElement>(null);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);
  const [theme, setTheme] = useState(0);
  useEffect(() => onThemeChange(() => setTheme((n) => n + 1)), []);

  // biome-ignore lint/correctness/useExhaustiveDependencies: `theme` is the redraw trigger
  useEffect(() => {
    let live = true;
    const job = queue.then(async () => {
      const mermaid = await load();
      mermaid.initialize({
        startOnLoad: false,
        securityLevel: 'strict',
        theme: 'base',
        themeVariables: themeVariables(),
        // Top-level fontSize wins over the per-diagram sizes (sequence's setConf copies it onto them).
        fontSize: 13,
        // Natural size (text at the doc's 13px); wide diagrams scroll sideways instead of shrinking.
        flowchart: { useMaxWidth: false, nodeSpacing: 36, rankSpacing: 44, padding: 10 },
        sequence: {
          useMaxWidth: false,
          mirrorActors: false,
          actorFontSize: 13,
          messageFontSize: 12,
          noteFontSize: 12,
          width: 128,
          height: 38,
          boxMargin: 8,
          messageMargin: 26,
        },
      });
      seq += 1;
      const { svg } = await mermaid.render(`mermaid-${seq}`, code);
      if (!live || !ref.current) return;
      ref.current.innerHTML = svg;
      setError(null);
      setDone(true);
    });
    queue = job.catch(() => undefined);
    job.catch((e: unknown) => {
      if (live) setError(e instanceof Error ? e.message : String(e));
    });
    return () => {
      live = false;
    };
  }, [code, theme]);

  return (
    <div className="w-full rounded-lg border border-border bg-surface px-4 py-3" data-testid="mermaid">
      <div
        ref={ref}
        className={cx('overflow-x-auto [&_svg]:mx-auto [&_svg]:block', error && 'hidden')}
        data-rendered={done && !error ? '' : undefined}
      />
      {!done && !error && <div className="text-sm text-ink-3">Drawing diagram…</div>}
      {error && (
        <div className="flex flex-col gap-2">
          <div className="text-sm text-dev">Diagram could not be drawn: {error.split('\n')[0]}</div>
          <CodeBlock text={code} lang="mermaid" />
        </div>
      )}
    </div>
  );
}
