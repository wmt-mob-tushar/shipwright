/**
 * Agents answer in long markdown ("## Objective … ## Work State … Resolve this item…"). Notifications, toasts, the
 * bell, Home's activity and Needs-you cards show a short version instead: the agent's question when it asks one,
 * otherwise its first meaningful sentence, markdown stripped, at most `max` characters. `full` keeps the whole text
 * (markdown stripped, line breaks kept) for a "Show more" toggle. Used by the renderer and by main for OS alerts.
 */
export type AgentTextSummary = {
  /** One line, ≤ max characters. */
  summary: string;
  /** The whole text as plain lines (markdown stripped). */
  full: string;
  /** True when `summary` leaves something out of `full`. */
  truncated: boolean;
};

export const SUMMARY_MAX = 160;

/** Headings that only label a block of the agent's report; never a summary on their own. */
const LABEL =
  /^(objective|goal|summary|context|background|work state|state|status|progress|next steps?|plan|notes?|details?|result|results|outcome|todo|tasks?|done|blockers?|questions?|files?|changes?|verification|tests?)\s*:?$/i;
/** Boilerplate lines the orchestrator appends to prompts and agents echo back. */
const BOILER = /^(resolve this item|reply with|answer with|respond with|when you are done|use the tools?)\b/i;

/** Inline markdown to plain text: links, images, emphasis, code ticks, html tags. */
function inline(s: string): string {
  return s
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/<\/?[a-z][^>]*>/gi, '')
    .replace(/`([^`]*)`/g, '$1')
    .replace(/(\*\*|__)(.+?)\1/g, '$2')
    .replace(/(^|[\s(])[*_]([^*_\s][^*_]*?)[*_](?=[\s).,!?:;]|$)/g, '$1$2')
    .replace(/~~(.+?)~~/g, '$1')
    .replace(/\s+/g, ' ')
    .trim();
}

type Line = { text: string; heading: boolean };

/** Markdown to plain lines; fenced code and table rules dropped, headings flagged. */
function lines(md: string): Line[] {
  const out: Line[] = [];
  let fence = false;
  for (const raw of md.replace(/\r\n?/g, '\n').split('\n')) {
    const t = raw.trim();
    if (/^(```|~~~)/.test(t)) {
      fence = !fence;
      continue;
    }
    if (fence || !t) {
      if (!t && out.length && out[out.length - 1]!.text !== '') out.push({ text: '', heading: false });
      continue;
    }
    if (/^([-*_=]\s*){3,}$/.test(t) || /^\|?[\s:|-]+\|[\s:|-]*$/.test(t)) continue;
    const heading = /^#{1,6}\s/.test(t) || /^\*\*[^*]+\*\*:?$/.test(t);
    const body = t
      .replace(/^#{1,6}\s+/, '')
      .replace(/^>\s?/, '')
      .replace(/^[-*+]\s+(\[[ xX]\]\s+)?/, '')
      .replace(/^\d+[.)]\s+/, '')
      .replace(/^\|(.*)\|$/, '$1')
      .replace(/\s*\|\s*/g, ' · ');
    const text = inline(body);
    if (text) out.push({ text, heading });
  }
  while (out.length && out[out.length - 1]!.text === '') out.pop();
  return out;
}

/** Sentences of one paragraph; keeps "e.g." and version numbers together well enough for a summary. */
function sentences(s: string): string[] {
  return s
    .split(/(?<=[.!?])\s+(?=[A-Z0-9"'(])/)
    .map((x) => x.trim())
    .filter(Boolean);
}

/** Cut at a word boundary and add an ellipsis. */
export function clampText(s: string, max = SUMMARY_MAX): string {
  if (s.length <= max) return s;
  const cut = s.slice(0, max - 1);
  const sp = cut.lastIndexOf(' ');
  return `${(sp > max * 0.6 ? cut.slice(0, sp) : cut).replace(/[\s,;:.–-]+$/, '')}…`;
}

export function summarizeAgentText(text: string | null | undefined, max = SUMMARY_MAX): AgentTextSummary {
  const ls = lines(text ?? '');
  const full = ls
    .map((l) => l.text)
    .join('\n')
    .replace(/\n{3,}/g, '\n\n');
  const flat = ls
    .filter((l) => l.text)
    .map((l) => l.text)
    .join(' ');
  if (!flat) return { summary: '', full: '', truncated: false };
  // Short, plain text (a notification like "Build finished. G5 is waiting for you.") stays whole.
  if (flat.length <= max && !ls.some((l) => l.heading)) return { summary: flat, full, truncated: false };

  const body = ls.filter((l) => l.text && !l.heading && !LABEL.test(l.text) && !BOILER.test(l.text));
  // The agent's question, when it asks one, is what the person has to act on.
  const question = body
    .flatMap((l) => sentences(l.text))
    .find((s) => s.endsWith('?') && s.length >= 12 && !BOILER.test(s));
  const first = body.length ? sentences(body[0]!.text)[0] : undefined;
  const fallback = ls.find((l) => l.text && !LABEL.test(l.text))?.text ?? flat;
  const summary = clampText(question ?? first ?? fallback, max);
  return { summary, full, truncated: summary !== flat };
}
