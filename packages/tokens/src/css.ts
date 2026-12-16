import { palette, shadows } from './palette';

/**
 * Builds theme.css from the palette. Light values live in Tailwind's `@theme` (so every colour gets
 * its utilities: `bg-surface`, `text-ink-3`, `border-dev-line`, …); the dark values override the same
 * CSS variables under `:root[data-theme="dark"]`, so components switch without dark: variants.
 * `data-theme` always holds the resolved theme: the boot script in index.html turns "System" into
 * light or dark from `prefers-color-scheme`.
 */
export function buildThemeCss(): string {
  const entries = Object.entries(palette);
  const light = entries.map(([k, v]) => `  --color-${k}: ${v.light.toLowerCase()};`).join('\n');
  const dark = entries
    .filter(([, v]) => v.light !== v.dark)
    .map(([k, v]) => `  --color-${k}: ${v.dark.toLowerCase()};`)
    .join('\n');
  const shadowLight = Object.entries(shadows)
    .map(([k, v]) => `  --shadow-${k}: ${v.light};`)
    .join('\n');
  const shadowDark = Object.entries(shadows)
    .map(([k, v]) => `  --shadow-${k}: ${v.dark};`)
    .join('\n');
  return `/*
 * Shipwright design tokens, taken from the Pencil document variables (pencil-new.pen).
 * GENERATED from palette.ts by \`bun packages/tokens/scripts/build-theme.ts\`. Do not edit by hand.
 * Do not add colours in components; add them to palette.ts and re-run the script.
 */
@import "@fontsource-variable/geist";
@import "@fontsource-variable/geist-mono";

@theme {
  --font-sans: "Geist Variable", "Geist", ui-sans-serif, system-ui, sans-serif;
  --font-mono: "Geist Mono Variable", "Geist Mono", ui-monospace, monospace;

  --radius-xs: 2px;
  --radius-sm: 4px;
  --radius-md: 5px;
  --radius-lg: 6px;
  --radius-xl: 8px;
  --radius-2xl: 10px;

  /* Type scale from the Pencil frames. Pencil sets Geist at its natural line height (about 1.3),
     so every size carries the exact line box the frames measure: 12px text sits on 16px. */
  --text-2xs: 10px;
  --text-2xs--line-height: 13px;
  --text-xs: 11px;
  --text-xs--line-height: 14px;
  --text-sm: 12px;
  --text-sm--line-height: 16px;
  --text-md: 13px;
  --text-md--line-height: 17px;
  --text-base: 14px;
  --text-base--line-height: 18px;
  --text-lg: 15px;
  --text-lg--line-height: 20px;
  --text-xl: 20px;
  --text-xl--line-height: 26px;
  --text-xl--letter-spacing: -0.3px;
  --text-2xl: 22px;
  --text-2xl--line-height: 28px;
  --text-2xl--letter-spacing: -0.4px;
  --text-kpi: 26px;
  --text-kpi--line-height: 34px;
  --text-kpi--letter-spacing: -0.6px;
}

/* Colours are always emitted, so code can read any of them with var(--color-*) or getComputedStyle. */
@theme static {
${light}

${shadowLight}
}

:root {
  color-scheme: light;
}

:root[data-theme="dark"] {
  color-scheme: dark;
${dark}

${shadowDark}
}

html,
body,
#root {
  height: 100%;
}

body {
  margin: 0;
  background: var(--color-bg);
  color: var(--color-ink);
  font-family: var(--font-sans);
  font-size: var(--text-sm);
  /* Geist's natural line height, as in the frames (text without a size class inherits it). */
  line-height: 1.3;
  -webkit-font-smoothing: antialiased;
  /* Unhinted outlines with subpixel positioning: on Linux, Chromium's hinting makes Geist look
     heavier and wider than the design renders it. */
  text-rendering: geometricPrecision;
  font-optical-sizing: auto;
}

* {
  box-sizing: border-box;
}

:focus-visible {
  outline: 2px solid var(--color-plan);
  outline-offset: 2px;
}

::selection {
  background: color-mix(in oklab, var(--color-plan) 35%, transparent);
}

::-webkit-scrollbar {
  width: 10px;
  height: 10px;
}
::-webkit-scrollbar-track,
::-webkit-scrollbar-corner {
  background: transparent;
}
::-webkit-scrollbar-thumb {
  background: var(--color-border-strong);
  border-radius: 10px;
  border: 3px solid transparent;
  background-clip: content-box;
}
::-webkit-scrollbar-thumb:hover {
  background-color: var(--color-ink-3);
}
`;
}
