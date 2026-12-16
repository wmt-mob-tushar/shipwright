/** localStorage key for the Appearance setting. */
export const THEME_STORAGE_KEY = 'shipwright.theme';

export type ThemePreference = 'dark' | 'light' | 'system';

/**
 * Runs inline in index.html before the first paint: resolves the saved preference (default Dark;
 * "System" follows prefers-color-scheme) and sets `data-theme` on <html>. Keep it byte-identical to the
 * script in apps/desktop/src/renderer/index.html; the CSP there allows it by its sha256 hash
 * (theme.test.ts checks both).
 */
export const themeBootScript = `(function(){var p;try{p=localStorage.getItem('${THEME_STORAGE_KEY}')}catch(e){}var d=p==='light'?'light':p==='system'?(matchMedia('(prefers-color-scheme: dark)').matches?'dark':'light'):'dark';document.documentElement.setAttribute('data-theme',d);document.documentElement.setAttribute('data-theme-pref',p==='light'||p==='system'?p:'dark')})()`;
