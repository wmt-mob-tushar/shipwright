/**
 * Heading anchors for the Developer view's Docs tab, GitHub style ("Pencil guard (`x.ts`)" → "pencil-guard-xts").
 * Pure and import-free: main uses it for the docs index and deep links, the renderer for heading ids.
 */

/** One heading's anchor, without the duplicate suffix. */
export function slugify(text: string): string {
  return text
    .toLowerCase()
    .trim()
    .replace(/[^\p{L}\p{N}\s_-]/gu, '')
    .replace(/\s/g, '-');
}

/** Hands out unique anchors in document order: "setup", "setup-1", "setup-2"… */
export function slugger(): (text: string) => string {
  const seen = new Map<string, number>();
  return (text) => {
    const base = slugify(text) || 'section';
    const n = seen.get(base) ?? 0;
    seen.set(base, n + 1);
    return n ? `${base}-${n}` : base;
  };
}

/** Heading text as rendered: inline code, emphasis (* and ~) and link syntax removed; underscores are kept. */
export function plainHeading(md: string): string {
  return md
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/[`*~]/g, '')
    .replace(/\s+#+\s*$/, '')
    .trim();
}
