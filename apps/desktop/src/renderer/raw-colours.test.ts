import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * No raw colours in the renderer: every colour comes from the theme tokens (packages/tokens/src/palette.ts), so it
 * follows the light and dark themes. A hex, rgb()/hsl() or a Tailwind palette class (text-white, bg-gray-100,
 * text-red-500 …) in a component is almost always a light-only colour that breaks the dark theme.
 *
 * Exceptions are documented where they are: a line is allowed when it, or the line above it, carries a
 * `raw-colour: <reason>` comment. Whole files are allowed only below, with the reason.
 */
const SRC = join(import.meta.dirname, 'src');

const ALLOWED_FILES: Record<string, string> = {
  // Stored app colour ids (light-theme team hexes) mapped to their tokens: the hexes are keys, not colours.
  'lib/theme.ts': 'app colour ids → tokens',
  // Converts resolved CSS colours (tokens included) into canvas rgba() strings.
  'screens/app/graph/paint.ts': 'canvas colour conversion',
};

const RULES: [string, RegExp][] = [
  ['hex colour', /(?<![\w&/-])#(?:[0-9a-fA-F]{8}|[0-9a-fA-F]{6}|[0-9a-fA-F]{3,4})\b/],
  ['rgb()/hsl()', /\b(?:rgba?|hsla?)\(/],
  [
    'Tailwind palette class',
    /\b(?:text|bg|border|fill|stroke|ring|from|to|via|outline|divide|shadow|accent|caret|decoration|placeholder)-(?:white|black|(?:slate|gray|zinc|neutral|stone|red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose)-\d{2,3})\b/,
  ],
];

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((n) => {
    const p = join(dir, n);
    if (statSync(p).isDirectory()) return files(p);
    return /\.tsx?$/.test(n) && !/\.test\.tsx?$/.test(n) ? [p] : [];
  });
}

describe('renderer colours', () => {
  it('uses theme tokens, not raw colours (exceptions carry a raw-colour: comment)', () => {
    const hits: string[] = [];
    for (const file of files(SRC)) {
      const rel = relative(SRC, file);
      if (ALLOWED_FILES[rel]) continue;
      const lines = readFileSync(file, 'utf8').split('\n');
      lines.forEach((line, i) => {
        if (line.includes('raw-colour:') || lines[i - 1]?.includes('raw-colour:')) return;
        for (const [what, re] of RULES) {
          const m = re.exec(line);
          if (m) hits.push(`${rel}:${i + 1} ${what} "${m[0]}"`);
        }
      });
    }
    expect(hits).toEqual([]);
  });

  it('the guard catches what it should', () => {
    const caught = (s: string) => RULES.some(([, re]) => re.test(s));
    for (const bad of [
      "'text-[#8A8A91]'",
      "fill='#fff'",
      'rgba(0,0,0,0.3)',
      'bg-white',
      'text-gray-500',
      'border-red-500/40',
    ])
      expect(caught(bad), bad).toBe(true);
    for (const ok of [
      'text-ink-3',
      'bg-surface',
      'href="#/apps"',
      'step #2',
      'var(--color-ink)',
      'bg-term-bright/[0.07]',
    ])
      expect(caught(ok), ok).toBe(false);
  });
});
