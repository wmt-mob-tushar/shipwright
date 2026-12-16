import { type Token, palette, paletteFor } from './palette';

export { buildThemeCss } from './css';
export { type ThemeName, type Token, palette, paletteFor, shadows } from './palette';
export { THEME_STORAGE_KEY, type ThemePreference, themeBootScript } from './boot';

/** Light-theme hex values, kept for code that needs a plain colour. Prefer CSS variables in the app. */
const light = paletteFor('light');
export const colors = {
  bg: light.bg,
  surface: light.surface,
  sunken: light.sunken,
  border: light.border,
  borderStrong: light['border-strong'],
  ink: light.ink,
  ink2: light['ink-2'],
  ink3: light['ink-3'],
  research: light.research,
  researchSoft: light['research-soft'],
  plan: light.plan,
  planSoft: light['plan-soft'],
  dev: light.dev,
  devSoft: light['dev-soft'],
  qa: light.qa,
  qaSoft: light['qa-soft'],
  ship: light.ship,
  backend: light.backend,
  backendSoft: light['backend-soft'],
  mkt: light.mkt,
  mktSoft: light['mkt-soft'],
  night: light.night,
  night2: light['night-2'],
  night3: light['night-3'],
  nightLine: light['night-line'],
} as const;

/** Team → colour token, matching Rivet's outfits. */
export const teamToken = {
  rivet: 'ink',
  product: 'research',
  design: 'plan',
  qa: 'qa',
  mobile: 'dev',
  backend: 'backend',
  devops: 'ship',
  marketing: 'mkt',
} as const satisfies Record<string, Token>;

/** Team → soft background token. */
export const teamSoftToken = {
  rivet: 'sunken',
  product: 'research-soft',
  design: 'plan-soft',
  qa: 'qa-soft',
  mobile: 'dev-soft',
  backend: 'backend-soft',
  devops: 'devops-soft',
  marketing: 'mkt-soft',
} as const satisfies Record<string, Token>;

/** Team → light-theme colour. */
export const teamColor = Object.fromEntries(
  Object.entries(teamToken).map(([team, token]) => [team, palette[token].light]),
) as Record<TeamName, string>;

export const teamSoft = Object.fromEntries(
  Object.entries(teamSoftToken).map(([team, token]) => [team, palette[token].light]),
) as Record<TeamName, string>;

export type TeamName = keyof typeof teamToken;
