import { THEME_STORAGE_KEY, type ThemeName, type ThemePreference, type Token } from '@shipwright/tokens';
import { useMemo, useSyncExternalStore } from 'react';

/**
 * Appearance: Dark (default) / Light / System. The preference is saved in localStorage; index.html's
 * boot script applies it before the first paint, and this module keeps `data-theme` on <html> in step
 * afterwards (including OS changes while "System" is picked). Colours themselves are CSS variables.
 */
export type { ThemeName, ThemePreference };

const root = () => document.documentElement;
const darkQuery = () => window.matchMedia('(prefers-color-scheme: dark)');

function readPreference(): ThemePreference {
  try {
    const p = localStorage.getItem(THEME_STORAGE_KEY);
    return p === 'light' || p === 'system' ? p : 'dark';
  } catch {
    return 'dark';
  }
}

function resolve(pref: ThemePreference): ThemeName {
  if (pref === 'system') return darkQuery().matches ? 'dark' : 'light';
  return pref;
}

function apply(pref: ThemePreference) {
  root().setAttribute('data-theme', resolve(pref));
  root().setAttribute('data-theme-pref', pref);
}

const listeners = new Set<() => void>();
let started = false;

function start() {
  if (started) return;
  started = true;
  apply(readPreference());
  darkQuery().addEventListener('change', () => {
    if (readPreference() === 'system') {
      apply('system');
      for (const l of listeners) l();
    }
  });
  // Another window changed the setting.
  window.addEventListener('storage', (e) => {
    if (e.key !== THEME_STORAGE_KEY) return;
    apply(readPreference());
    for (const l of listeners) l();
  });
}

export function setThemePreference(pref: ThemePreference) {
  try {
    localStorage.setItem(THEME_STORAGE_KEY, pref);
  } catch {
    // Storage unavailable: the choice still applies to this window.
  }
  apply(pref);
  for (const l of listeners) l();
}

function subscribe(l: () => void) {
  start();
  listeners.add(l);
  return () => {
    listeners.delete(l);
  };
}

const snapshot = () =>
  `${root().getAttribute('data-theme-pref') ?? 'dark'}:${root().getAttribute('data-theme') ?? 'dark'}`;

/** The saved preference and the theme actually showing. Re-renders when either changes. */
export function useTheme(): {
  preference: ThemePreference;
  theme: ThemeName;
  setPreference: typeof setThemePreference;
} {
  const s = useSyncExternalStore(subscribe, snapshot);
  const [preference, theme] = s.split(':') as [ThemePreference, ThemeName];
  return { preference, theme, setPreference: setThemePreference };
}

/** `var(--color-<token>)`, for SVG attributes and inline styles: follows the theme with no re-render. */
export const tokenVar = (token: Token) => `var(--color-${token})`;

/** Resolved colour of a token in the current theme (for canvas drawing, which can't use CSS variables). */
export function readToken(token: Token): string {
  return getComputedStyle(root()).getPropertyValue(`--color-${token}`).trim();
}

/**
 * Resolved colours for the given tokens, recomputed when the theme changes. Use it in canvas code:
 * put the result in the draw effect's dependencies so the canvas redraws on a theme switch.
 */
export function useTokenColors<const T extends readonly Token[]>(tokens: T): Record<T[number], string> {
  const { theme } = useTheme();
  const key = tokens.join(',');
  // biome-ignore lint/correctness/useExhaustiveDependencies: recompute when the theme or token list changes
  return useMemo(
    () => Object.fromEntries(tokens.map((t) => [t, readToken(t)])) as Record<T[number], string>,
    [theme, key],
  );
}

/** App colours are stored as light-theme team hexes; map them to their tokens so they follow the theme. */
const APP_TONES: Record<string, Token> = {
  '#178A4C': 'qa',
  '#2A5BD7': 'plan',
  '#C98200': 'research',
  '#B83A72': 'mkt',
  '#5B5BD6': 'backend',
  '#D23B2E': 'dev',
  '#17171B': 'ink',
};

/** Theme-aware colour for an app (dot, letter) and its soft background. Unknown colours pass through. */
export function appTone(hex: string | null | undefined): { fg: string; soft: string } {
  const token = APP_TONES[(hex ?? '#2A5BD7').toUpperCase()];
  if (!token) return { fg: hex!, soft: `color-mix(in oklab, ${hex} 14%, transparent)` };
  const soft: Partial<Record<Token, Token>> = {
    qa: 'qa-soft',
    plan: 'plan-soft',
    research: 'research-soft',
    mkt: 'mkt-soft',
    backend: 'backend-soft',
    dev: 'dev-soft',
    ink: 'sunken',
  };
  return { fg: tokenVar(token), soft: tokenVar(soft[token] ?? 'sunken') };
}
