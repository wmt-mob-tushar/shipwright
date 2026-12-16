import { useEffect, useState } from 'react';
import { createHighlighterCore, type HighlighterCore, type ThemedToken } from 'shiki/core';
import { createJavaScriptRegexEngine } from 'shiki/engine/javascript';
import '../../../lib/code.css';

/**
 * Syntax colouring for the Workspace viewer. Shiki with the JavaScript regex engine (no WASM, nothing for the CSP to
 * allow) and one light theme; each grammar is its own chunk, loaded the first time a file of that language opens.
 */
const LANGS = {
  dart: () => import('shiki/langs/dart.mjs'),
  yaml: () => import('shiki/langs/yaml.mjs'),
  json: () => import('shiki/langs/json.mjs'),
  typescript: () => import('shiki/langs/typescript.mjs'),
  tsx: () => import('shiki/langs/tsx.mjs'),
  javascript: () => import('shiki/langs/javascript.mjs'),
  jsx: () => import('shiki/langs/jsx.mjs'),
  kotlin: () => import('shiki/langs/kotlin.mjs'),
  swift: () => import('shiki/langs/swift.mjs'),
  groovy: () => import('shiki/langs/groovy.mjs'),
  markdown: () => import('shiki/langs/markdown.mjs'),
  xml: () => import('shiki/langs/xml.mjs'),
  html: () => import('shiki/langs/html.mjs'),
  css: () => import('shiki/langs/css.mjs'),
  shellscript: () => import('shiki/langs/shellscript.mjs'),
  properties: () => import('shiki/langs/properties.mjs'),
  toml: () => import('shiki/langs/toml.mjs'),
  java: () => import('shiki/langs/java.mjs'),
  python: () => import('shiki/langs/python.mjs'),
  ruby: () => import('shiki/langs/ruby.mjs'),
  sql: () => import('shiki/langs/sql.mjs'),
  'objective-c': () => import('shiki/langs/objective-c.mjs'),
} as const;
type Lang = keyof typeof LANGS;

const EXT: Record<string, Lang> = {
  dart: 'dart',
  yaml: 'yaml',
  yml: 'yaml',
  lock: 'yaml',
  json: 'json',
  arb: 'json',
  jsonc: 'json',
  ts: 'typescript',
  mts: 'typescript',
  cts: 'typescript',
  tsx: 'tsx',
  js: 'javascript',
  mjs: 'javascript',
  cjs: 'javascript',
  jsx: 'jsx',
  kt: 'kotlin',
  kts: 'kotlin',
  swift: 'swift',
  gradle: 'groovy',
  groovy: 'groovy',
  md: 'markdown',
  markdown: 'markdown',
  xml: 'xml',
  plist: 'xml',
  xib: 'xml',
  storyboard: 'xml',
  entitlements: 'xml',
  svg: 'xml',
  html: 'html',
  htm: 'html',
  css: 'css',
  sh: 'shellscript',
  bash: 'shellscript',
  zsh: 'shellscript',
  properties: 'properties',
  toml: 'toml',
  java: 'java',
  py: 'python',
  rb: 'ruby',
  sql: 'sql',
  m: 'objective-c',
  mm: 'objective-c',
};
const NAMES: Record<string, Lang> = {
  Podfile: 'ruby',
  Gemfile: 'ruby',
  Fastfile: 'ruby',
  Appfile: 'ruby',
  'package-lock.json': 'json',
  'bun.lock': 'json',
};

const FENCE: Record<string, Lang> = {
  ts: 'typescript',
  js: 'javascript',
  sh: 'shellscript',
  bash: 'shellscript',
  shell: 'shellscript',
  zsh: 'shellscript',
  yml: 'yaml',
  kt: 'kotlin',
  py: 'python',
  rb: 'ruby',
  md: 'markdown',
  objc: 'objective-c',
};

/** The grammar for a fenced code block's language name (```dart, ```ts …), or null. */
export function langOfFence(name: string | undefined): Lang | null {
  if (!name) return null;
  const n = name.toLowerCase();
  return n in LANGS ? (n as Lang) : (FENCE[n] ?? EXT[n] ?? null);
}

export function langOf(path: string): Lang | null {
  const name = path.split('/').pop() ?? path;
  if (NAMES[name]) return NAMES[name];
  const dot = name.lastIndexOf('.');
  return dot > 0 ? (EXT[name.slice(dot + 1).toLowerCase()] ?? null) : null;
}

/** Above this the file is shown plain: colouring it would block the window. */
const MAX_HIGHLIGHT = 400_000;
/** GitHub's own code themes; each token carries both colours and lib/code.css picks one by the app's mode. */
const THEMES = { light: 'github-light', dark: 'github-dark-default' } as const;

let core: Promise<HighlighterCore> | null = null;
const loading = new Map<Lang, Promise<void>>();
const highlighter = () => {
  core ??= createHighlighterCore({
    themes: [import('shiki/themes/github-light.mjs'), import('shiki/themes/github-dark-default.mjs')],
    langs: [],
    engine: createJavaScriptRegexEngine({ forgiving: true }),
  });
  return core;
};
const load = async (lang: Lang) => {
  const hl = await highlighter();
  let p = loading.get(lang);
  if (!p) {
    p = LANGS[lang]().then((m) => hl.loadLanguage(m.default));
    loading.set(lang, p);
  }
  await p;
  return hl;
};

export type Tokens = ThemedToken[][];

/** Tokens per line for a file, or null while the grammar loads (and for unknown or huge files: show them plain). */
export function useTokens(text: string | null, path: string, fence?: string): Tokens | null {
  const [tokens, setTokens] = useState<{ text: string; lang: Lang; lines: Tokens } | null>(null);
  const lang = fence !== undefined ? langOfFence(fence) : langOf(path);
  useEffect(() => {
    if (text === null || !lang || text.length > MAX_HIGHLIGHT) return;
    let live = true;
    load(lang)
      .then((hl) => {
        if (live)
          setTokens({ text, lang, lines: hl.codeToTokens(text, { lang, themes: THEMES, defaultColor: false }).tokens });
      })
      .catch(() => {
        // The grammar failed to load: plain text is fine.
      });
    return () => {
      live = false;
    };
  }, [text, lang]);
  return tokens && tokens.text === text && tokens.lang === lang ? tokens.lines : null;
}
