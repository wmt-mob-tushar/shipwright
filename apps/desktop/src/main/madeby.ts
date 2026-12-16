import type { Store } from '@shipwright/store';

/** Which model (and CLI) did a piece of work: shown as "Created with Opus 5.5" under logos and screens. */
export interface MadeBy {
  model: string;
  cli: string;
  sessionId: string;
}

/**
 * The sessions behind pipeline steps of one phase whose id matches `step` (an id, or a prefix ending in ':' such as
 * 'screens:'), newest last, one entry per model.
 */
export function madeBy(store: Store, appId: string, phase: string, step: string): MadeBy[] {
  const st = store.getSetting<Record<string, { steps?: Record<string, string> }>>(`app.${appId}.pipeline`, {});
  const steps = st?.[phase]?.steps ?? {};
  const ids = Object.entries(steps)
    .filter(([id]) => (step.endsWith(':') ? id.startsWith(step) : id === step))
    .map(([, sid]) => sid);
  const out = new Map<string, MadeBy>();
  for (const sid of ids) {
    const s = sid ? store.session(sid) : null;
    if (s) out.set(s.model, { model: s.model, cli: s.cli, sessionId: s.id });
  }
  return [...out.values()];
}

/** Design › UI research: the direction, the reference table and the moodboard exported from Pencil. */
export function readUiResearch(
  appPath: string,
  read: (p: string) => Buffer | null,
): {
  direction: string | null;
  references: { source: string; name: string; link: string; lesson: string }[];
  moodboard: string | null;
} | null {
  const md = read(`${appPath}/docs/06-design/ui-research.md`)?.toString('utf8');
  if (!md) return null;
  const direction = md.match(/^\s*(?:\*\*)?Direction(?:\*\*)?\s*[:—-]\s*(.+)$/im)?.[1]?.trim() ?? null;
  const references: { source: string; name: string; link: string; lesson: string }[] = [];
  const sec = md.split(/^##\s+References.*$/im)[1]?.split(/^##\s/m)[0] ?? '';
  for (const line of sec.split('\n')) {
    if (!line.trim().startsWith('|') || /^\s*\|\s*-/.test(line)) continue;
    const cells = line
      .split('|')
      .slice(1, -1)
      .map((c) => c.trim());
    const link = cells.join(' ').match(/https?:\/\/[^\s)>\]|]+/)?.[0];
    if (!link || cells.length < 3) continue;
    const plain = (t: string) =>
      t
        .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
        .replace(/https?:\/\/\S+/g, '')
        .trim();
    references.push({
      source: plain(cells[0] ?? ''),
      name: plain(cells[1] ?? ''),
      link,
      lesson: plain(cells[cells.length - 1] ?? ''),
    });
  }
  const png = read(`${appPath}/docs/06-design/research/moodboard.png`);
  return {
    direction,
    references: references.slice(0, 40),
    moodboard: png ? `data:image/png;base64,${png.toString('base64')}` : null,
  };
}
