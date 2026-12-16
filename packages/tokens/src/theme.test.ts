import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { themeBootScript } from './boot';
import { buildThemeCss } from './css';
import { palette } from './palette';

const indexHtml = join(import.meta.dirname, '..', '..', '..', 'apps', 'desktop', 'src', 'renderer', 'index.html');

describe('theme tokens', () => {
  it('theme.css is generated from palette.ts', () => {
    expect(readFileSync(join(import.meta.dirname, 'theme.css'), 'utf8')).toBe(buildThemeCss());
  });

  it('every colour has a light and a dark hex value', () => {
    for (const [name, v] of Object.entries(palette)) {
      expect(v.light, name).toMatch(/^#[0-9A-F]{6}([0-9A-F]{2})?$/);
      expect(v.dark, name).toMatch(/^#[0-9A-F]{6}([0-9A-F]{2})?$/);
    }
  });

  describe('text contrast (WCAG AA, 4.5:1)', () => {
    const lum = (hex: string) => {
      const [r = 0, g = 0, b = 0] = [1, 3, 5].map((i) => {
        const c = Number.parseInt(hex.slice(i, i + 2), 16) / 255;
        return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
      });
      return 0.2126 * r + 0.7152 * g + 0.0722 * b;
    };
    const ratio = (a: string, b: string) => {
      const [x = 0, y = 0] = [lum(a), lum(b)].sort((m, n) => n - m);
      return (x + 0.05) / (y + 0.05);
    };
    type T = keyof typeof palette;
    const check = (text: readonly T[], under: readonly T[]) => {
      const fails: string[] = [];
      for (const theme of ['light', 'dark'] as const)
        for (const t of text)
          for (const s of under) {
            const r = ratio(palette[t][theme], palette[s][theme]);
            if (r < 4.5) fails.push(`${theme}: ${t} on ${s} ${r.toFixed(2)}:1`);
          }
      return fails;
    };
    const surfaces = ['bg', 'surface', 'sunken', 'hover'] as const;
    const teams = ['research', 'plan', 'dev', 'qa', 'backend', 'mkt', 'claude'] as const;

    it('every text token on every surface, in both themes', () => {
      const text = ['ink', 'ink-2', 'ink-3', ...teams, 'research-ink', 'dev-ink', 'qa-ink', 'claude-ink'] as const;
      expect(check(text, surfaces)).toEqual([]);
    });

    it('ink and ink-2 on every soft and tint background (chips, banners, selected rows)', () => {
      const soft = (Object.keys(palette) as T[]).filter((k) => /-(soft|tint|chip)$/.test(k));
      expect(soft.length).toBeGreaterThan(10);
      expect(check(['ink', 'ink-2'], soft)).toEqual([]);
    });

    it('each team colour and its -ink on its own soft and tint', () => {
      const fails = teams.flatMap((t) => {
        const under = (Object.keys(palette) as T[]).filter(
          (k) => k === `${t}-soft` || k === `${t}-tint` || k === `${t}-chip`,
        );
        const text = (Object.keys(palette) as T[]).filter((k) => k === t || k === `${t}-ink`);
        return check(text, under);
      });
      expect(fails).toEqual([]);
    });

    it('on-ink on the strong fills it sits on (primary buttons, team badges)', () => {
      expect(check(['on-ink'], ['ink', 'plan', 'dev', 'qa', 'backend', 'mkt', 'claude', 'research'])).toEqual([]);
    });

    it('the always-dark palettes: terminal text on code-bg, night-ink on night', () => {
      const term = (Object.keys(palette) as T[]).filter((k) => k.startsWith('term-') && !k.startsWith('term-raised'));
      expect(check(term, ['code-bg'])).toEqual([]);
      expect(check(['night-ink'], ['night', 'night-2'])).toEqual([]);
    });
  });

  it('index.html runs the boot script before paint and its CSP allows exactly that script', () => {
    const html = readFileSync(indexHtml, 'utf8');
    expect(html).toContain(`<script>${themeBootScript}</script>`);
    const hash = createHash('sha256').update(themeBootScript).digest('base64');
    expect(html).toContain(`'sha256-${hash}'`);
    expect(html.indexOf(themeBootScript)).toBeLessThan(html.indexOf('src="/src/main.tsx"'));
  });
});
