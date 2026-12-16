import type { inferRouterOutputs } from '@trpc/server';
import type { AppRouter } from '../../../lib/trpc';

type Out = inferRouterOutputs<AppRouter>;
export type GraphData = Out['vault']['graph'];
export type LoadedGraph = Extract<GraphData, { missing: false }>;
export type GraphNote = LoadedGraph['notes'][number];
export type GraphSession = LoadedGraph['sessions'][number];
export type NoteDetail = Out['vault']['note'];

/** Group order, labels and dots from the design's GROUPS legend. */
export const GROUPS = [
  { id: 'docs', label: 'Docs', color: 'var(--color-ink)' },
  { id: 'modules', label: 'Modules', color: 'var(--color-dev)' },
  { id: 'design', label: 'Design', color: 'var(--color-plan)' },
  { id: 'tests', label: 'Tests', color: 'var(--color-qa)' },
  { id: 'bugs', label: 'Bugs', color: 'color-mix(in srgb, var(--color-dev) 75%, var(--color-research))' },
  { id: 'code', label: 'Code', color: 'var(--color-backend)' },
  { id: 'marketing', label: 'Marketing', color: 'var(--color-mkt)' },
  { id: 'sessions', label: 'Sessions', color: 'var(--color-research)' },
] as const;
export type GroupId = (typeof GROUPS)[number]['id'];

/** Colours are theme tokens as CSS (`var(--color-x)`): DOM uses them as is, the canvas resolves them (paint.ts). */
export const GROUP_COLOR: Record<string, string> = Object.fromEntries(GROUPS.map((g) => [g.id, g.color]));
export const INK = 'var(--color-ink)';
export const SESSION_COLOR = 'var(--color-research)';
export const SELECTED_COLOR = 'var(--color-plan)';
export const LINK_COLOR = 'var(--color-border-strong)';
/** Live flashes: a read lights the edge blue, a write orange-red. */
export const READ_COLOR = 'var(--color-plan)';
export const WROTE_COLOR = 'color-mix(in srgb, var(--color-dev) 75%, var(--color-research))';
export const FAILED_COLOR = 'var(--color-dev)';
export const TEMP_COLOR = 'var(--color-ink-3)';

/** Team colours (the ui tokens), used for a working session's halo. */
export const TEAM_HEX: Record<string, string> = {
  product: 'var(--color-research)',
  design: 'var(--color-plan)',
  qa: 'var(--color-qa)',
  mobile: 'var(--color-dev)',
  backend: 'var(--color-backend)',
  devops: 'var(--color-ink)',
  marketing: 'var(--color-mkt)',
  rivet: SESSION_COLOR,
};

/** States where an agent is actively working: the node glows. */
export const WORKING_STATES = new Set(['starting', 'running', 'pausing']);
/** States that still count as live (badge shown, kept in the graph even without edges). */
export const LIVE_STATES = new Set(['queued', 'starting', 'running', 'pausing', 'paused', 'waiting', 'blocked']);

export const SESSION_PREFIX = 'session:';
export const sessionNodeId = (id: string): string => `${SESSION_PREFIX}${id}`;
export const isSessionNode = (id: string): boolean => id.startsWith(SESSION_PREFIX);
export const shortId = (id: string): string => id.slice(-6);

/** `05-modules/scanner.md` → `05-modules/scanner` (the `[[wiki link]]` form). */
export const linkName = (id: string): string => id.replace(/\.md$/i, '');
export const baseName = (id: string): string => id.slice(id.lastIndexOf('/') + 1);

export interface GNode {
  id: string;
  label: string;
  path: string;
  color: string;
  r: number;
  degree: number;
  session: boolean;
  mono: boolean;
  /** Halo colour while the session works (pulses unless reduced motion). */
  glow?: string | null;
  /** Small live label drawn above a live session: `running · Architect`. */
  badge?: string | null;
  /** Outline colour, e.g. red for a failed session. */
  ring?: string | null;
  /** A file an agent touched that the vault hasn't indexed yet. */
  temp?: boolean;
}

export interface GEdge {
  source: string;
  target: string;
  /** link = note to note; read / wrote = session to file. */
  kind: 'link' | 'read' | 'wrote';
}

export interface ViewOptions {
  groups: Record<string, boolean>;
  scope: 'all' | 'local';
  depth: number;
  orphans: boolean;
  live: boolean;
  selected: string | null;
  /** Files touched live that aren't vault notes yet. */
  temp?: TempFile[];
  /** role id → { label, team } from routing.roles. */
  roles?: Map<string, { label: string; team: string }>;
}

/** A file touch streamed from `vault.onActivity`. */
export interface LiveTouch {
  sessionId: string;
  role: string;
  path: string;
  kind: 'read' | 'wrote';
  known: boolean;
  at: number;
}

/** The latest streamed state of one session. */
export interface LiveSession {
  id: string;
  role: string;
  state: string;
  at: number;
}

export interface TempFile {
  path: string;
  touches: { sessionId: string; kind: 'read' | 'wrote' }[];
  at: number;
}

export const TEMP_TTL_MS = 10 * 60_000;

/** A session that started after the last graph fetch; model and cli fill in on the next refetch. */
const newSession = (id: string, role: string, state: string, at: number): GraphSession =>
  ({
    id,
    role,
    task: '',
    state,
    model: '',
    cli: null,
    lastEventAt: new Date(at).toISOString(),
    warmUntil: null,
  }) as unknown as GraphSession;

/**
 * Overlays the live stream on the last fetched graph: streamed session states win, sessions that started since
 * the fetch are added, touches of indexed files become edges, and touches of other files become temp nodes.
 */
export function mergeLive(
  data: LoadedGraph,
  sessions: Map<string, LiveSession>,
  touches: LiveTouch[],
  now: number,
): { graph: LoadedGraph; temp: TempFile[] } {
  const noteIds = new Set(data.notes.map((n) => n.id));
  const seen = new Set<string>();
  const merged: GraphSession[] = data.sessions.map((s) => {
    seen.add(s.id);
    const l = sessions.get(s.id);
    return l ? { ...s, state: l.state as GraphSession['state'] } : s;
  });
  const touched = new Set(touches.map((t) => t.sessionId));
  const added: GraphSession[] = [];
  for (const l of sessions.values()) {
    if (seen.has(l.id) || !(LIVE_STATES.has(l.state) || touched.has(l.id))) continue;
    seen.add(l.id);
    added.push(newSession(l.id, l.role, l.state, l.at));
  }
  // Sessions only seen through touches (no state event yet) still get a node.
  for (const t of touches) {
    if (seen.has(t.sessionId)) continue;
    seen.add(t.sessionId);
    added.push(newSession(t.sessionId, t.role, 'running', t.at));
  }
  const extra: LoadedGraph['touches'] = [];
  const temp = new Map<string, TempFile>();
  for (const t of touches) {
    if (noteIds.has(t.path)) {
      extra.push({ sessionId: t.sessionId, path: t.path, kind: t.kind });
      continue;
    }
    if (now - t.at > TEMP_TTL_MS) continue;
    const f = temp.get(t.path) ?? { path: t.path, touches: [], at: t.at };
    f.at = Math.max(f.at, t.at);
    const prev = f.touches.find((x) => x.sessionId === t.sessionId);
    if (!prev) f.touches.push({ sessionId: t.sessionId, kind: t.kind });
    else if (t.kind === 'wrote') prev.kind = 'wrote';
    temp.set(t.path, f);
  }
  return {
    graph: {
      ...data,
      sessions: added.length ? [...added, ...merged] : merged,
      touches: extra.length ? [...data.touches, ...extra] : data.touches,
    },
    temp: [...temp.values()],
  };
}

/** Node radius grows with the square root of the degree: 5px for a leaf, 16px for a hub. */
export const radiusFor = (degree: number): number => Math.min(16, 5 + Math.sqrt(degree) * 2);

/** Applies the explorer's filters to the vault and returns the nodes and edges to draw. */
export function visibleGraph(data: LoadedGraph, v: ViewOptions): { nodes: GNode[]; edges: GEdge[] } {
  const notes = data.notes.filter((n) => v.groups[n.group] !== false);
  const ids = new Set(notes.map((n) => n.id));
  const edges: GEdge[] = [];
  const seen = new Set<string>();
  for (const l of data.links) {
    if (l.from === l.to || !ids.has(l.from) || !ids.has(l.to)) continue;
    const key = l.from < l.to ? `${l.from}|${l.to}` : `${l.to}|${l.from}`;
    if (seen.has(key)) continue;
    seen.add(key);
    edges.push({ source: l.from, target: l.to, kind: 'link' });
  }
  const sessions = v.live ? data.sessions : [];
  const touchesBySession = new Map<string, Map<string, 'read' | 'wrote'>>();
  if (v.live) {
    for (const t of data.touches) {
      if (!ids.has(t.path)) continue;
      const m = touchesBySession.get(t.sessionId) ?? new Map<string, 'read' | 'wrote'>();
      if (m.get(t.path) !== 'wrote') m.set(t.path, t.kind);
      touchesBySession.set(t.sessionId, m);
    }
  }
  for (const s of sessions) {
    for (const [path, kind] of touchesBySession.get(s.id) ?? [])
      edges.push({ source: sessionNodeId(s.id), target: path, kind });
  }
  const sessionIds = new Set(sessions.map((s) => s.id));
  const temp = v.live ? (v.temp ?? []).filter((f) => !ids.has(f.path)) : [];
  for (const f of temp)
    for (const t of f.touches)
      if (sessionIds.has(t.sessionId)) edges.push({ source: sessionNodeId(t.sessionId), target: f.path, kind: t.kind });

  const degree = new Map<string, number>();
  for (const e of edges) {
    degree.set(e.source, (degree.get(e.source) ?? 0) + 1);
    degree.set(e.target, (degree.get(e.target) ?? 0) + 1);
  }

  let nodes: GNode[] = [
    ...notes.map((n) => ({
      id: n.id,
      label: n.kind === 'code' ? n.id.replace(/\.[a-z0-9]+$/i, '') : baseName(linkName(n.id)),
      path: n.id,
      color: GROUP_COLOR[n.group] ?? INK,
      r: radiusFor(n.degree),
      degree: degree.get(n.id) ?? 0,
      session: false,
      mono: n.kind === 'code',
    })),
    ...sessions.map((s) => {
      const id = sessionNodeId(s.id);
      const d = degree.get(id) ?? 0;
      const role = v.roles?.get(s.role);
      const working = WORKING_STATES.has(s.state);
      return {
        id,
        label: `session ${shortId(s.id)}`,
        path: id,
        color: SESSION_COLOR,
        r: Math.max(radiusFor(d), working ? 8 : 0),
        degree: d,
        session: true,
        mono: true,
        glow: working ? (TEAM_HEX[role?.team ?? 'rivet'] ?? SESSION_COLOR) : null,
        badge: LIVE_STATES.has(s.state) ? `${s.state} · ${role?.label ?? s.role}` : null,
        ring: s.state === 'failed' ? FAILED_COLOR : null,
      };
    }),
    ...temp.map((f) => ({
      id: f.path,
      label: f.path,
      path: f.path,
      color: TEMP_COLOR,
      r: 4,
      degree: degree.get(f.path) ?? 0,
      session: false,
      mono: true,
      temp: true,
    })),
  ];

  if (v.scope === 'local' && v.selected && nodes.some((n) => n.id === v.selected)) {
    const adj = new Map<string, string[]>();
    for (const e of edges) {
      adj.set(e.source, [...(adj.get(e.source) ?? []), e.target]);
      adj.set(e.target, [...(adj.get(e.target) ?? []), e.source]);
    }
    const keep = new Set([v.selected]);
    let frontier = [v.selected];
    for (let d = 0; d < v.depth; d++) {
      const next: string[] = [];
      for (const id of frontier) {
        for (const nb of adj.get(id) ?? []) {
          if (keep.has(nb)) continue;
          keep.add(nb);
          next.push(nb);
        }
      }
      frontier = next;
    }
    nodes = nodes.filter((n) => keep.has(n.id));
  }
  // Orphans: nodes with no link in the current view (the selected node always stays).
  // Live sessions stay even before they touch anything, so a new agent shows up at once.
  if (!v.orphans) nodes = nodes.filter((n) => n.degree > 0 || n.id === v.selected || !!n.badge);

  const kept = new Set(nodes.map((n) => n.id));
  return { nodes, edges: edges.filter((e) => kept.has(e.source) && kept.has(e.target)) };
}

/** The most-linked markdown note, the default selection. */
export function defaultSelection(data: LoadedGraph): string | null {
  let best: GraphNote | null = null;
  for (const n of data.notes)
    if (n.kind === 'md' && n.group !== 'sessions' && (!best || n.degree > best.degree)) best = n;
  return best?.id ?? data.notes[0]?.id ?? null;
}

export const tilde = (p: string | null | undefined): string => (p ? p.replace(/^\/(?:home|Users)\/[^/]+/, '~') : '');

/** `warm 3:12` countdown text, or null once the cache is cold. */
export function warmLeft(until: number | null | undefined, now: number): string | null {
  if (!until || until <= now) return null;
  const s = Math.floor((until - now) / 1000);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}
