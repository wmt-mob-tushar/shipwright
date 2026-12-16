/**
 * Developer view · Docs: Shipwright's own markdown under <repo>/docs as data. An index (architecture docs first, then
 * build, research and the rest) with each doc's headings, a path-guarded reader that serves only *.md inside docs/
 * (symlinks that leave it are refused too), and "Read about this" deep links from an architecture-map node to the doc
 * sections that mention its files. Read-only; no electron imports.
 */
import { existsSync, readdirSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { basename, join, relative, resolve, sep } from 'node:path';
import type { ArchNode } from './devarch';
import { plainHeading, slugger } from './docslug';

export type DocGroup = 'Architecture' | 'Build' | 'Research' | 'Other';

export interface DocHeading {
  depth: number;
  text: string;
  slug: string;
}

export interface DocEntry {
  /** Repo-relative, e.g. docs/build/architecture/overview.md. */
  path: string;
  group: DocGroup;
  title: string;
  headings: DocHeading[];
  bytes: number;
  mtime: string;
}

export interface DocLink {
  path: string;
  title: string;
  heading: string;
  slug: string;
}

const GROUPS: DocGroup[] = ['Architecture', 'Build', 'Research', 'Other'];
/** Reading order of the architecture set. */
export const ARCH_ORDER = ['overview', 'backend', 'frontend', 'tokens', 'flows'];
const MAX_BYTES = 1_000_000;

const groupOf = (rel: string): DocGroup =>
  rel.startsWith('docs/build/architecture/')
    ? 'Architecture'
    : rel.startsWith('docs/build/')
      ? 'Build'
      : rel.startsWith('docs/research/')
        ? 'Research'
        : 'Other';

const posix = (p: string) => p.split(sep).join('/');

/**
 * Resolves a repo-relative path to a markdown file inside <root>/docs, or throws. Refuses absolute paths, `..`
 * escapes, non-.md files and symlinks pointing outside docs/.
 */
export function docPath(root: string, rel: string): string {
  const docs = resolve(root, 'docs');
  if (!rel || rel.includes('\0')) throw new Error('Only markdown files under docs/ can be opened here');
  const abs = resolve(root, rel);
  if (!abs.startsWith(docs + sep) || !/\.md$/i.test(abs))
    throw new Error('Only markdown files under docs/ can be opened here');
  if (existsSync(abs)) {
    const real = realpathSync(abs);
    const realDocs = realpathSync(docs);
    if (!real.startsWith(realDocs + sep)) throw new Error('Only markdown files under docs/ can be opened here');
  }
  return abs;
}

/** ATX headings outside code fences, with unique GitHub-style anchors. */
export function headingsOf(md: string): DocHeading[] {
  const out: DocHeading[] = [];
  const slug = slugger();
  let fence: string | null = null;
  for (const line of md.split('\n')) {
    const f = /^\s{0,3}(`{3,}|~{3,})/.exec(line);
    if (f) {
      const mark = f[1] as string;
      if (!fence) fence = mark[0] as string;
      else if (mark[0] === fence) fence = null;
      continue;
    }
    if (fence) continue;
    const h = /^\s{0,3}(#{1,6})\s+(.+?)\s*$/.exec(line);
    if (!h) continue;
    const text = plainHeading(h[2] as string);
    out.push({ depth: (h[1] as string).length, text, slug: slug(text) });
  }
  return out;
}

const walk = (dir: string, out: string[] = []): string[] => {
  let names: string[] = [];
  try {
    names = readdirSync(dir);
  } catch {
    return out;
  }
  for (const e of names) {
    if (e.startsWith('.') || e === 'node_modules' || e === 'img') continue;
    const p = join(dir, e);
    try {
      const st = statSync(p);
      if (st.isDirectory()) walk(p, out);
      else if (/\.md$/i.test(e)) out.push(p);
    } catch {
      /* vanished */
    }
  }
  return out;
};

const order = (e: DocEntry): string => {
  const g = GROUPS.indexOf(e.group);
  const name = basename(e.path, '.md');
  if (e.group === 'Architecture') {
    const i = ARCH_ORDER.indexOf(name);
    return `${g}:${String(i < 0 ? 99 : i).padStart(2, '0')}:${name}`;
  }
  // README first in its folder.
  return `${g}:${e.path.replace(/README\.md$/i, '!')}`;
};

/** Every markdown file under <root>/docs, grouped and ordered for the Docs tab. */
export function docsIndex(root: string): DocEntry[] {
  const docs = resolve(root, 'docs');
  const out: DocEntry[] = [];
  for (const abs of walk(docs)) {
    const rel = posix(relative(root, abs));
    let text = '';
    let st: ReturnType<typeof statSync>;
    try {
      st = statSync(abs);
      text = readFileSync(abs, 'utf8').slice(0, MAX_BYTES);
    } catch {
      continue;
    }
    const headings = headingsOf(text);
    out.push({
      path: rel,
      group: groupOf(rel),
      title: headings.find((h) => h.depth === 1)?.text ?? basename(rel, '.md'),
      headings,
      bytes: st.size,
      mtime: st.mtime.toISOString(),
    });
  }
  return out.sort((a, b) => order(a).localeCompare(order(b)));
}

/** One doc for the reader (path-guarded). */
export function readDoc(
  root: string,
  rel: string,
): { path: string; text: string; headings: DocHeading[]; abs: string } {
  const abs = docPath(root, rel);
  const text = readFileSync(abs, 'utf8').slice(0, MAX_BYTES);
  return { path: posix(relative(root, abs)), text, headings: headingsOf(text), abs };
}

/** What to look for in the docs for a map node: its file paths, package name or backticked name. */
export function needlesOf(node: Pick<ArchNode, 'kind' | 'label' | 'path'>): string[] {
  const p = node.path ? posix(node.path) : null;
  switch (node.kind) {
    case 'module':
      return p ? [p, basename(p)].filter((n) => n !== 'index.ts') : [];
    case 'package':
      return [p ? `${p}/` : '', node.label].filter(Boolean);
    case 'process':
      return p ? [p] : [];
    case 'folder':
      return [`\`${node.label.replace(/^~\/\.shipwright\//, '')}\``, node.label.replace(/^~\//, '')];
    default:
      return [`\`${node.label}\``];
  }
}

interface Section {
  heading: DocHeading | null;
  body: string;
}

/** Splits a doc at the headings headingsOf found, in order (code fences skipped the same way). */
function sectionsOf(text: string, headings: DocHeading[]): Section[] {
  const out: { heading: DocHeading | null; body: string[] }[] = [{ heading: null, body: [] }];
  let fence: string | null = null;
  let hi = 0;
  for (const line of text.split('\n')) {
    const f = /^\s{0,3}(`{3,}|~{3,})/.exec(line);
    if (f) {
      const mark = (f[1] as string)[0] as string;
      if (!fence) fence = mark;
      else if (mark === fence) fence = null;
    } else if (!fence && /^\s{0,3}#{1,6}\s+\S/.test(line) && headings[hi]) {
      out.push({ heading: headings[hi++] as DocHeading, body: [] });
      continue;
    }
    (out.at(-1) as { body: string[] }).body.push(line);
  }
  return out.map((s) => ({ heading: s.heading, body: s.body.join('\n') }));
}

/** Every doc with its text and sections (architecture first). */
function corpus(root: string): { doc: DocEntry; sections: Section[] }[] {
  const out: { doc: DocEntry; sections: Section[] }[] = [];
  for (const doc of docsIndex(root)) {
    try {
      const text = readFileSync(join(root, doc.path), 'utf8').slice(0, MAX_BYTES);
      out.push({ doc, sections: sectionsOf(text, doc.headings) });
    } catch {
      /* vanished */
    }
  }
  return out;
}

const linkOf = (doc: DocEntry, s: Section): DocLink => {
  const h = s.heading ?? doc.headings[0] ?? null;
  return { path: doc.path, title: doc.title, heading: h?.text ?? doc.title, slug: h?.slug ?? '' };
};

/**
 * Doc sections (under a heading) that mention any needle, best first: a needle in the heading or a "Code:" line beats
 * one in the body, the architecture set beats older docs, more mentions beat fewer.
 */
export function sectionsMentioning(root: string, needles: string[], limit = 6): DocLink[] {
  if (!needles.length) return [];
  const hits: (DocLink & { score: number })[] = [];
  for (const { doc, sections } of corpus(root))
    for (const s of sections) {
      const head = s.heading?.text ?? '';
      const code = s.body.split('\n').filter((l) => /^\s*Code:/.test(l));
      let score = 0;
      for (const n of needles) {
        const plain = n.replace(/`/g, '');
        if (plain && head.includes(plain)) score += 6;
        if (code.some((l) => l.includes(n))) score += 6;
        score += Math.min(s.body.split(n).length - 1, 5);
      }
      if (!score) continue;
      if (doc.group === 'Architecture') score += 6;
      hits.push({ ...linkOf(doc, s), score });
    }
  return hits
    .sort((a, b) => b.score - a.score)
    .slice(0, limit)
    .map(({ score: _s, ...l }) => l);
}

/** Full-text search (case-insensitive, every word must appear in the section): sections with a one-line snippet. */
export function searchDocs(root: string, query: string, limit = 40): (DocLink & { snippet: string })[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return [];
  const hits: (DocLink & { snippet: string; score: number })[] = [];
  for (const { doc, sections } of corpus(root))
    for (const s of sections) {
      const head = (s.heading?.text ?? '').toLowerCase();
      const hay = `${head}\n${doc.title.toLowerCase()}\n${s.body.toLowerCase()}`;
      if (!words.every((w) => hay.includes(w))) continue;
      const line =
        s.body.split('\n').find((l) => words.some((w) => l.toLowerCase().includes(w)) && l.trim()) ??
        s.body.split('\n').find((l) => l.trim()) ??
        '';
      const score =
        words.filter((w) => head.includes(w)).length * 4 +
        (doc.group === 'Architecture' ? 2 : 0) +
        words.reduce((n, w) => n + Math.min(hay.split(w).length - 1, 5), 0);
      hits.push({ ...linkOf(doc, s), snippet: line.trim().replace(/\s+/g, ' ').slice(0, 180), score });
    }
  return hits
    .sort((a, b) => b.score - a.score)
    .slice(0, limit)
    .map(({ score: _s, ...l }) => l);
}
