/**
 * The colour palette, copied from the Pencil document variables (pencil-new.pen, theme axis `mode`).
 * Each token has a light and a dark value. This file is the source for the colour part of theme.css:
 * after a change, run `bun packages/tokens/scripts/build-theme.ts`.
 */
export const palette = {
  // Surfaces
  bg: { light: '#F5F4EF', dark: '#111113' },
  surface: { light: '#FFFFFF', dark: '#19191C' },
  sunken: { light: '#EEEDE7', dark: '#232327' },
  hover: { light: '#FBFAF7', dark: '#1E1E22' },
  glass: { light: '#FFFFFFE6', dark: '#19191CE6' },
  'code-bg': { light: '#17171B', dark: '#0B0B0D' },
  border: { light: '#E3E1D9', dark: '#2B2B30' },
  'border-strong': { light: '#CFCCC2', dark: '#3B3B42' },
  // Ink
  ink: { light: '#17171B', dark: '#ECEAE3' },
  'ink-2': { light: '#55555D', dark: '#A6A49D' },
  // WCAG AA (4.5:1) on bg/surface/sunken/hover: Pencil's light #8A8A91 (2.9:1 on sunken) and dark #76757C (3.9:1) are lifted.
  'ink-3': { light: '#69696E', dark: '#8A8991' },
  'on-ink': { light: '#FFFFFF', dark: '#17171B' },
  // Teams and phases
  // Team colours are text too (labels, links, counts), so their light values are darkened just enough for AA on
  // every surface and their own soft/tint: Pencil light research #C98200 (2.7:1), dev #D23B2E, qa #178A4C, claude #B4562B.
  research: { light: '#935F00', dark: '#E6A63A' },
  'research-soft': { light: '#FBF1DC', dark: '#33280F' },
  'research-tint': { light: '#FFFBF2', dark: '#231D10' },
  'research-ink': { light: '#8A5A00', dark: '#F2C46B' },
  plan: { light: '#2A5BD7', dark: '#6F97F7' },
  'plan-soft': { light: '#E6EDFC', dark: '#1B2643' },
  'plan-tint': { light: '#F7F9FE', dark: '#171F31' },
  dev: { light: '#C1362A', dark: '#F0695B' },
  'dev-soft': { light: '#FBE7E4', dark: '#3A1C19' },
  'dev-tint': { light: '#FFFAF9', dark: '#221615' },
  'dev-ink': { light: '#8F2219', dark: '#F5A79E' },
  'dev-line': { light: '#E9B9B3', dark: '#6B302B' },
  qa: { light: '#147943', dark: '#3CC27A' },
  'qa-soft': { light: '#E2F3E9', dark: '#14301F' },
  'qa-ink': { light: '#0F5C33', dark: '#8EE0B1' },
  'qa-line': { light: '#BFE3CE', dark: '#275C3E' },
  ship: { light: '#17171B', dark: '#ECEAE3' },
  backend: { light: '#5B5BD6', dark: '#A58BF0' },
  'backend-soft': { light: '#ECECFB', dark: '#2A2140' },
  mkt: { light: '#B83A72', dark: '#E86BA3' },
  'mkt-soft': { light: '#FBE7F0', dark: '#3A1B29' },
  'mkt-tint': { light: '#FFF8FB', dark: '#24161D' },
  'mkt-line': { light: '#E9B8CF', dark: '#6A2D49' },
  'devops-soft': { light: '#E4E3DE', dark: '#2C2C31' },
  claude: { light: '#A24D27', dark: '#E8946A' },
  'claude-soft': { light: '#F3E3D6', dark: '#3A2519' },
  'claude-chip': { light: '#F7EBE1', dark: '#33231A' },
  'claude-ink': { light: '#8A3E1A', dark: '#F2B48F' },
  // Overlays (same in both themes, from the Pencil dialogs)
  scrim: { light: '#17171B73', dark: '#00000099' },
  // Night palette: the always-dark presenter and log views
  night: { light: '#0F1220', dark: '#0F1220' },
  'night-2': { light: '#181C2E', dark: '#181C2E' },
  'night-3': { light: '#252A40', dark: '#252A40' },
  'night-line': { light: '#2E3450', dark: '#2E3450' },
  'night-ink': { light: '#CDD3E6', dark: '#CDD3E6' },
  // Terminal palette: the always-dark live log and shell panels (on code-bg). Same in both themes.
  'term-bright': { light: '#F6F5F0', dark: '#F6F5F0' },
  'term-ink': { light: '#E9E7DF', dark: '#E9E7DF' },
  'term-ink-2': { light: '#C9C7BF', dark: '#C9C7BF' },
  'term-ink-3': { light: '#9A988F', dark: '#9A988F' },
  'term-faint': { light: '#84827C', dark: '#84827C' }, // was #77756E (3.9:1 on code-bg); lifted to AA
  'term-raised': { light: '#2A2A30', dark: '#2A2A30' },
  'term-raised-2': { light: '#34343B', dark: '#34343B' },
  'term-green': { light: '#8FD3A8', dark: '#8FD3A8' },
  'term-amber': { light: '#D9A441', dark: '#D9A441' },
  'term-red': { light: '#FF8A80', dark: '#FF8A80' },
  'term-red-2': { light: '#FFB3AB', dark: '#FFB3AB' },
  'term-blue': { light: '#9DB8F5', dark: '#9DB8F5' },
  'term-claude': { light: '#E8A27C', dark: '#E8A27C' },
} as const;

export type Token = keyof typeof palette;
export type ThemeName = 'light' | 'dark';

/** The palette for one theme, keyed by token name. */
export function paletteFor(theme: ThemeName): Record<Token, string> {
  return Object.fromEntries(Object.entries(palette).map(([k, v]) => [k, v[theme]])) as Record<Token, string>;
}

/** Shadows: hairline borders do most of the work; these are for floating layers only. */
export const shadows = {
  pop: { light: '0 8px 24px #17171B22', dark: '0 8px 24px #00000066' },
  modal: { light: '0 24px 60px #17171B40', dark: '0 24px 60px #00000080' },
} as const;
