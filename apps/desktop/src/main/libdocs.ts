/**
 * Library notes from Context7 ("libdocs"): at P3 the tech lead resolves the app's key libraries through the Context7
 * MCP server (`resolve-library-id`, then `query-docs`) and writes one compact, versioned note per library to
 * `.shipwright/libdocs/<lib>@<version>.md` (at most ~1.5k tokens each). Notes are shared across apps under
 * `<SHIPWRIGHT_HOME>/shared/libdocs/`, so a library already summarised for another app is copied in instead of being
 * fetched again. Developer, test and review prompts get a one-line index of the notes and an instruction to ask
 * Context7 `query-docs` instead of guessing an API.
 */
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { AppStack } from '@shipwright/library';

/** Where an app keeps its notes, relative to the app folder. */
export const LIBDOCS_DIR = '.shipwright/libdocs';
/** ~1.5k tokens at ~4 characters a token. */
export const LIBDOC_MAX_CHARS = 6000;

export interface Lib {
  name: string;
  /** Pinned version from the manifest (range marks stripped), or "latest" when the app doesn't list it yet. */
  version: string;
}

/** The libraries a stack is built on, most important first (they lead the list even before the manifest has them). */
export function stackLibraries(stack: AppStack): string[] {
  const out: string[] = [];
  if (stack.mobile === 'flutter') {
    out.push(
      ...(stack.flutterState === 'wmt-bloc' ? ['rxdart', 'redux'] : ['flutter_riverpod', 'riverpod_annotation']),
      'go_router',
      'freezed',
    );
    if (stack.backend === 'supabase') out.push('supabase_flutter');
    if (stack.backend === 'firebase') out.push('firebase_core', 'cloud_firestore');
  } else if (stack.mobile === 'react-native') out.push('expo', 'react-native', 'expo-router');
  if (stack.web === 'nextjs') out.push('next', 'react');
  if (stack.backend === 'supabase' && stack.mobile !== 'flutter') out.push('@supabase/supabase-js');
  if (stack.backend === 'node') out.push('express');
  if (stack.backend === 'laravel') out.push('laravel/framework');
  return out;
}

/** Dependencies that need no notes (SDK pins, lints, icons, type stubs). */
const SKIP =
  /^(flutter|flutter_test|flutter_lints|lints|cupertino_icons|flutter_localizations|integration_test|sdk|@types\/.*|typescript|eslint.*|prettier|@biomejs\/.*)$/;

const clean = (v: string): string => {
  const m = v.replace(/["']/g, '').match(/\d+(\.\d+){0,2}([-+][\w.]+)?/);
  return m ? m[0] : 'latest';
};

/** `dependencies` and `dev_dependencies` of a pubspec.yaml (simple two-space YAML, as `flutter pub` writes it). */
export function pubspecDeps(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  let section: string | null = null;
  for (const line of text.split('\n')) {
    if (/^\S/.test(line)) {
      section = /^(dependencies|dev_dependencies):/.test(line) ? line.split(':')[0]! : null;
      continue;
    }
    if (!section) continue;
    const m = line.match(/^ {2}([a-z0-9_]+):\s*(.*)$/);
    if (m) out[m[1]!] = m[2]!.trim() ? clean(m[2]!) : 'latest';
  }
  return out;
}

/** The app's key libraries: the stack's own first, then the manifest's other dependencies, up to `max`. */
export function keyLibraries(appPath: string, stack: AppStack, max = 10): Lib[] {
  const deps: Record<string, string> = {};
  const pub = join(appPath, 'pubspec.yaml');
  const pkg = join(appPath, 'package.json');
  try {
    if (existsSync(pub)) Object.assign(deps, pubspecDeps(readFileSync(pub, 'utf8')));
  } catch {
    /* unreadable manifest: stack defaults only */
  }
  try {
    if (existsSync(pkg)) {
      const j = JSON.parse(readFileSync(pkg, 'utf8')) as Record<string, Record<string, string> | undefined>;
      for (const [k, v] of Object.entries({ ...j.devDependencies, ...j.dependencies })) deps[k] = clean(String(v));
    }
  } catch {
    /* not JSON: stack defaults only */
  }
  const names = [...stackLibraries(stack), ...Object.keys(deps)].filter((n) => !SKIP.test(n));
  return [...new Set(names)].slice(0, max).map((name) => ({ name, version: deps[name] ?? 'latest' }));
}

const slug = (s: string) => s.replace(/^@/, '').replace(/[^a-zA-Z0-9_.-]+/g, '-');
export const libdocFile = (lib: Lib): string => `${slug(lib.name)}@${lib.version}.md`;

const mdIn = (dir: string): string[] => {
  try {
    return readdirSync(dir).filter((f) => f.endsWith('.md'));
  } catch {
    return [];
  }
};

/** The note for a library in a folder: the exact version, or for "latest" the newest note of that library. */
function noteIn(dir: string, lib: Lib): string | null {
  const exact = libdocFile(lib);
  const files = mdIn(dir);
  if (files.includes(exact)) return exact;
  if (lib.version !== 'latest') return null;
  const same = files
    .filter((f) => f.startsWith(`${slug(lib.name)}@`))
    .sort((a, b) => statSync(join(dir, b)).mtimeMs - statSync(join(dir, a)).mtimeMs);
  return same[0] ?? null;
}

/**
 * Copies notes the shared folder already has into the app. Returns the libraries that came from the cache and the
 * ones still missing (they need a Context7 lookup).
 */
export function syncLibdocs(
  appPath: string,
  sharedRoot: string | null,
  libs: Lib[],
): { copied: Lib[]; missing: Lib[] } {
  const dir = join(appPath, LIBDOCS_DIR);
  const shared = sharedRoot ? join(sharedRoot, 'libdocs') : null;
  const copied: Lib[] = [];
  const missing: Lib[] = [];
  for (const lib of libs) {
    if (noteIn(dir, lib)) continue;
    const hit = shared ? noteIn(shared, lib) : null;
    if (shared && hit) {
      mkdirSync(dir, { recursive: true });
      copyFileSync(join(shared, hit), join(dir, hit));
      copied.push(lib);
    } else missing.push(lib);
  }
  return { copied, missing };
}

/** Puts the app's notes in the shared folder (cut to the size limit) so other apps reuse them. Returns the files added. */
export function publishLibdocs(appPath: string, sharedRoot: string | null): string[] {
  if (!sharedRoot) return [];
  const dir = join(appPath, LIBDOCS_DIR);
  const shared = join(sharedRoot, 'libdocs');
  const added: string[] = [];
  for (const f of mdIn(dir)) {
    if (!/@[^@]+\.md$/.test(f) || existsSync(join(shared, f))) continue;
    const text = readFileSync(join(dir, f), 'utf8');
    if (!text.trim()) continue;
    mkdirSync(shared, { recursive: true });
    writeFileSync(join(shared, f), text.length > LIBDOC_MAX_CHARS ? `${text.slice(0, LIBDOC_MAX_CHARS)}\n…\n` : text);
    added.push(f);
  }
  return added;
}

/** The notes an app has, as `name@version`. */
export const libdocsOf = (appPath: string): string[] =>
  mdIn(join(appPath, LIBDOCS_DIR)).map((f) => f.replace(/\.md$/, ''));

/** The line developer, test and review prompts get: the notes on hand, and Context7 instead of guessing. */
export function libdocsNote(appPath: string): string {
  const have = libdocsOf(appPath);
  return `\n\n## Library docs\n${
    have.length ? `- Notes in ${join(appPath, LIBDOCS_DIR)}/ (open only the one you need): ${have.join(', ')}.\n` : ''
  }- For any library API you are not sure about (signatures, options, version changes), call the Context7 MCP tool \`query-docs\` (get the id with \`resolve-library-id\` first if you don't have it) instead of guessing.`;
}

/** The P3 task: fetch what the shared cache didn't have. */
export function libdocsTask(missing: Lib[]): string {
  return `Use the Context7 MCP tools to write compact library notes for this app. For each library below: call \`resolve-library-id\` (libraryName, and a query naming what the app does with it), pick the best match for the version, then call \`query-docs\` (libraryId, query) for setup, the core APIs this app will use, and breaking changes in this version. Write ${LIBDOCS_DIR}/<file> (the exact file name given) with front matter (lib, version, context7Id, fetched: <date>) and at most ~1,500 tokens: install line, imports, the 5-10 APIs that matter with one-line signatures and a short example each, pitfalls and version changes. No prose beyond that; never paste whole docs.
${missing.map((l) => `- ${l.name} ${l.version === 'latest' ? '(not in the manifest yet: use the current stable version and put it in the file name instead of "latest")' : l.version} → ${LIBDOCS_DIR}/${libdocFile(l)}`).join('\n')}
If Context7 has no entry for a library, write the note from the package's own README and say so in the front matter (context7Id: none).`;
}
