/**
 * Just enough XML for RSS 2.0 and Atom feeds: entries/items, a tag's text (CDATA and entities decoded) and an
 * attribute. Feeds are small and flat, so a regex reader is enough and needs no dependency.
 */

const ENT: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };

export function decode(s: string): string {
  return s
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(Number.parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(Number(d)))
    .replace(/&([a-z]+);/gi, (m, n) => ENT[n.toLowerCase()] ?? m);
}

/** Text without tags (for HTML inside a feed's content). */
export const stripTags = (s: string): string =>
  decode(s)
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

const esc = (t: string) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** The blocks of every `<tag>…</tag>` (e.g. "item", "entry"). */
export function blocks(xml: string, tag: string): string[] {
  const re = new RegExp(`<${esc(tag)}(?:\\s[^>]*)?>([\\s\\S]*?)</${esc(tag)}>`, 'g');
  return [...xml.matchAll(re)].map((m) => m[1] ?? '');
}

/** Decoded text of the first `<tag>`, or "". */
export function tag(xml: string, name: string): string {
  const m = new RegExp(`<${esc(name)}(?:\\s[^>]*)?>([\\s\\S]*?)</${esc(name)}>`).exec(xml);
  return m ? decode(m[1] ?? '').trim() : '';
}

/** An attribute of the first `<tag …>` (self-closing or not), e.g. Atom's `<link href>`. */
export function attr(xml: string, name: string, attribute: string): string {
  const m = new RegExp(`<${esc(name)}\\s[^>]*\\b${esc(attribute)}="([^"]*)"`).exec(xml);
  return m ? decode(m[1] ?? '') : '';
}
