import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useParams } from '@tanstack/react-router';
import {
  ExternalLink,
  Eye,
  EyeOff,
  FileCode2,
  FileText,
  Loader2,
  Maximize,
  Minimize,
  Minus,
  Plus,
  RefreshCw,
  Search,
  X,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import { type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { toast } from 'sonner';
import { AppHeader, useApp } from '../../components/AppHeader';
import { LiveLog } from '../../components/LiveLog';
import { stickyRail } from '../../components/StickyHeader';
import { Avatar, Button, Empty, Eyebrow, IconBtn, Panel, StatePill } from '../../components/ui';
import { cx, fmtTokens } from '../../lib/format';
import { useTRPC } from '../../lib/trpc';
import { ActivityPanel } from './graph/ActivityPanel';
import { ForceGraph, type ForceGraphHandle } from './graph/ForceGraph';
import { type ActivityEvent, useLiveActivity } from './graph/live';
import {
  baseName,
  defaultSelection,
  GROUP_COLOR,
  GROUPS,
  type GraphSession,
  INK,
  isSessionNode,
  LINK_COLOR,
  LIVE_STATES,
  type LiveTouch,
  type LoadedGraph,
  linkName,
  mergeLive,
  type NoteDetail,
  READ_COLOR,
  SELECTED_COLOR,
  SESSION_COLOR,
  SESSION_PREFIX,
  sessionNodeId,
  shortId,
  type TempFile,
  tilde,
  visibleGraph,
  WROTE_COLOR,
  warmLeft,
} from './graph/model';

const SUB = 'The project vault: contracts, code, tests, bugs and sessions, linked like an Obsidian graph';
const NO_NOTES =
  'This folder has no markdown notes yet. Shipwright writes handoff notes in .shipwright/handoffs as sessions finish.';

/** Ticks once a second while something on screen counts down. */
function useNow(active: boolean): number {
  const [, setTick] = useState(0);
  useEffect(() => {
    if (!active) return;
    const t = setInterval(() => setTick((n) => n + 1), 1000);
    return () => clearInterval(t);
  }, [active]);
  return Date.now();
}

export function Graph() {
  const { appId } = useParams({ strict: false }) as { appId: string };
  const trpc = useTRPC();
  const qc = useQueryClient();
  const { app } = useApp(appId);

  const graph = useQuery({
    ...trpc.vault.graph.queryOptions({ appId }),
    // The live stream (vault.onActivity) refetches on new sessions and files; this poll is only a safety net.
    refetchInterval: (q) => (q.state.data && !q.state.data.missing && q.state.data.indexing ? 2500 : 60_000),
  });

  const reindex = useMutation(
    trpc.vault.reindex.mutationOptions({
      onSuccess: (r) => {
        void qc.invalidateQueries(trpc.vault.pathFilter());
        toast.success(`Re-indexed · ${r.notes} notes · ${r.links} links`);
      },
      onError: (e) => toast.error(e.message),
    }),
  );
  const obsidian = useMutation(
    trpc.vault.openInObsidian.mutationOptions({
      onSuccess: (ok) => {
        if (!ok)
          toast.error("Obsidian isn't installed", { description: 'Install Obsidian to open this folder as a vault.' });
      },
      onError: (e) => toast.error(e.message),
    }),
  );

  const path = app?.path ? `${tilde(app.path).replace(/\/$/, '')}/` : '';
  const data = graph.data;

  return (
    <div className="flex flex-col gap-6">
      <AppHeader
        appId={appId}
        tab="graph"
        sub={path ? `${SUB} · ${path}` : SUB}
        actions={
          <>
            <IconBtn label="Re-index" disabled={reindex.isPending} onClick={() => reindex.mutate({ appId })}>
              <RefreshCw size={13} className={cx(reindex.isPending && 'animate-spin')} />
            </IconBtn>
            <Button onClick={() => obsidian.mutate({ appId })} disabled={obsidian.isPending}>
              <ExternalLink size={14} />
              Open vault in Obsidian
            </Button>
          </>
        }
      />
      {graph.isPending ? (
        <Panel>
          <div className="flex h-[420px] items-center justify-center gap-2 text-sm text-ink-3">
            <Loader2 size={14} className="animate-spin" /> Reading the vault…
          </div>
        </Panel>
      ) : graph.isError || !data ? (
        <Panel>
          <Empty title="Couldn't read this app's vault" body={graph.error?.message} />
        </Panel>
      ) : data.missing ? (
        <Panel>
          <Empty
            title="App folder missing"
            body={`Shipwright can't find ${tilde(data.app.path)} on disk. Move the folder back, then re-index.`}
            action={
              <Button onClick={() => reindex.mutate({ appId })} disabled={reindex.isPending}>
                <RefreshCw size={13} /> Re-index
              </Button>
            }
          />
        </Panel>
      ) : data.notes.length === 0 ? (
        <Panel>
          <div className="flex flex-col items-center gap-3 px-6 py-16 text-center">
            <Avatar team="rivet" size={52} />
            <div className="max-w-md text-md text-ink-2">{NO_NOTES}</div>
            {data.indexing && <Chip spin>Indexing…</Chip>}
          </div>
        </Panel>
      ) : (
        <Vault key={appId} appId={appId} data={data} />
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------

function Vault({ appId, data }: { appId: string; data: LoadedGraph }) {
  const [query, setQuery] = useState('');
  const [groups, setGroups] = useState<Record<string, boolean>>({ sessions: false });
  const [scope, setScope] = useState<'all' | 'local'>('all');
  const [depth, setDepth] = useState(2);
  const [orphans, setOrphans] = useState(false);
  const [live, setLive] = useState(true);
  const [picked, setPicked] = useState<string | null>(null);
  const [full, setFull] = useState(false);
  const [follow, setFollow] = useState(true);
  const [filter, setFilter] = useState<string | null>(null);
  const graphRef = useRef<ForceGraphHandle>(null);
  const panelRef = useRef<HTMLElement>(null);
  const trpc = useTRPC();
  const { data: roleList = [] } = useQuery(trpc.routing.roles.queryOptions());
  const roles = useMemo(() => new Map(roleList.map((r) => [r.role, { label: r.label, team: r.team }])), [roleList]);

  // Live: every touch flashes its edge and pulses the file; Follow pans gently to the newest one.
  const steer = useRef({ follow, filter, live });
  steer.current = { follow, filter, live };
  const onTouches = useCallback((list: LiveTouch[]) => {
    const g = graphRef.current;
    if (!g || !steer.current.live) return;
    for (const t of list) g.touch(sessionNodeId(t.sessionId), t.path, t.kind);
    const { follow: on, filter: only } = steer.current;
    const last = [...list].reverse().find((t) => !only || t.sessionId === only);
    if (on && last) g.follow([sessionNodeId(last.sessionId), last.path]);
  }, []);
  const stream = useLiveActivity(appId, data, onTouches);
  const { graph, temp } = useMemo(
    () => mergeLive(data, stream.sessions, stream.touches, stream.now),
    [data, stream.sessions, stream.touches, stream.now],
  );

  const noteIds = useMemo(() => new Set(data.notes.map((n) => n.id)), [data.notes]);
  const valid = (id: string | null) =>
    !!id &&
    (isSessionNode(id)
      ? graph.sessions.some((s) => sessionNodeId(s.id) === id)
      : noteIds.has(id) || temp.some((f) => f.path === id));
  const selected = valid(picked) ? picked : defaultSelection(data);

  const counts = useMemo(() => {
    const c: Record<string, number> = {};
    for (const n of data.notes) c[n.group] = (c[n.group] ?? 0) + 1;
    return c;
  }, [data.notes]);

  const { nodes, edges } = useMemo(
    () => visibleGraph(graph, { groups, scope, depth, orphans, live, selected, temp, roles }),
    [graph, groups, scope, depth, orphans, live, selected, temp, roles],
  );
  const q = query.trim().toLowerCase();
  const matches = useMemo(
    () =>
      q
        ? new Set(
            nodes.filter((n) => n.label.toLowerCase().includes(q) || n.path.toLowerCase().includes(q)).map((n) => n.id),
          )
        : null,
    [nodes, q],
  );
  const noteCount = nodes.filter((n) => !n.session).length;
  const sessionCount = nodes.length - noteCount;
  const linkCount = edges.filter((e) => e.kind === 'link').length;

  useEffect(() => {
    const onChange = () => {
      setFull(document.fullscreenElement === panelRef.current && !!panelRef.current);
      setTimeout(() => graphRef.current?.fit(), 80);
    };
    document.addEventListener('fullscreenchange', onChange);
    return () => document.removeEventListener('fullscreenchange', onChange);
  }, []);

  const toggleFull = () => {
    if (document.fullscreenElement) void document.exitFullscreen();
    else void panelRef.current?.requestFullscreen();
  };

  // Selecting a node from a list turns its group (or live sessions) back on so it shows in the graph.
  const select = (id: string) => {
    setPicked(id);
    if (isSessionNode(id) || !noteIds.has(id)) {
      if (!live) setLive(true);
      return;
    }
    const g = data.notes.find((n) => n.id === id)?.group;
    if (g && groups[g] === false) setGroups({ ...groups, [g]: true });
  };
  const pick = (e: ActivityEvent) => {
    const id = e.type === 'touch' && e.path ? e.path : sessionNodeId(e.sessionId);
    select(id);
    graphRef.current?.follow(e.type === 'touch' ? [sessionNodeId(e.sessionId), id] : [id]);
  };
  const tempFile = selected ? temp.find((f) => f.path === selected) : undefined;
  const selectedLabel = selected
    ? isSessionNode(selected)
      ? `session ${shortId(selected.slice(SESSION_PREFIX.length))}`
      : selected
    : '—';

  return (
    <div className="flex w-full flex-col gap-4 lg:flex-row lg:items-start">
      <Explorer
        query={query}
        onQuery={setQuery}
        onSubmit={() => {
          const first = matches && [...matches][0];
          if (first) select(first);
        }}
        counts={counts}
        groups={groups}
        onGroups={setGroups}
        scope={scope}
        onScope={setScope}
        depth={depth}
        onDepth={setDepth}
        orphans={orphans}
        onOrphans={setOrphans}
        live={live}
        onLive={setLive}
      />
      <div className="flex min-w-0 flex-1 flex-col gap-4 xl:flex-row xl:items-start">
        <section
          ref={panelRef}
          className={cx(
            'flex min-w-0 flex-1 flex-col overflow-hidden rounded-xl border border-border bg-surface',
            full && 'h-screen rounded-none border-0',
          )}
        >
          <div className="flex min-h-[45px] flex-wrap items-center gap-2 border-b border-border px-3.5 py-2.5">
            <span className="whitespace-nowrap text-sm font-semibold text-ink">
              {noteCount} notes · {linkCount} links{sessionCount ? ` · ${sessionCount} sessions` : ''}
            </span>
            <span className="min-w-0 truncate font-mono text-xs text-plan" title={selectedLabel}>
              selected: {selectedLabel}
            </span>
            <span className="flex-1" />
            <IconBtn label="Zoom in" onClick={() => graphRef.current?.zoomBy(1.3)}>
              <ZoomIn size={12} />
            </IconBtn>
            <IconBtn label="Zoom out" onClick={() => graphRef.current?.zoomBy(1 / 1.3)}>
              <ZoomOut size={12} />
            </IconBtn>
            <IconBtn
              label={full ? 'Exit full screen' : 'Full screen (double-click the canvas to fit)'}
              onClick={toggleFull}
            >
              {full ? <Minimize size={12} /> : <Maximize size={12} />}
            </IconBtn>
          </div>
          <div
            className={cx(
              'relative w-full overflow-hidden bg-surface',
              full ? 'flex-1' : 'h-[max(420px,calc(100vh-300px))]',
            )}
          >
            <ForceGraph
              ref={graphRef}
              nodes={nodes}
              edges={edges}
              selected={selected}
              matches={matches}
              onSelect={select}
            />
            <div className="pointer-events-none absolute left-3 top-3 flex max-w-[calc(100%-24px)] flex-wrap gap-1.5">
              {data.indexing && <Chip spin>Indexing the vault…</Chip>}
              {!data.codegraph && <Chip>Code links from imports (CodeGraph not indexed yet)</Chip>}
              {data.truncated && <Chip>Large folder: some files were left out</Chip>}
              {matches && (
                <Chip>
                  {matches.size
                    ? `${matches.size} match${matches.size === 1 ? '' : 'es'} · Enter selects the first`
                    : 'No match'}
                </Chip>
              )}
            </div>
            {nodes.length === 0 && (
              <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center gap-2 text-center">
                <Avatar team="rivet" size={40} />
                <div className="text-sm text-ink-2">
                  Nothing to show with these filters. Turn on a group or show orphans.
                </div>
              </div>
            )}
            <div className="pointer-events-none absolute bottom-3 left-3 flex flex-wrap items-center gap-3 rounded-xl border border-border bg-glass px-2.5 py-1.5">
              <Legend color={LINK_COLOR} label="link" />
              <Legend color={SESSION_COLOR} label="session read / wrote" />
              <Legend color={READ_COLOR} label="reading now" />
              <Legend color={WROTE_COLOR} label="writing now" />
              <Legend color={SELECTED_COLOR} label="selected" />
            </div>
          </div>
        </section>
        <aside className={cx('flex w-full shrink-0 flex-col gap-4 xl:w-[272px] 2xl:w-[320px]', stickyRail)}>
          <ActivityPanel
            events={stream.events}
            sessions={graph.sessions}
            roles={roles}
            status={stream.status}
            follow={follow}
            onFollow={setFollow}
            filter={filter}
            onFilter={setFilter}
            onPick={pick}
          />
          {selected && isSessionNode(selected) ? (
            <SessionCard data={graph} temp={temp} sessionId={selected.slice(SESSION_PREFIX.length)} onSelect={select} />
          ) : tempFile ? (
            <TempCard file={tempFile} sessions={graph.sessions} roles={roles} onSelect={select} />
          ) : selected ? (
            <NoteCard appId={appId} id={selected} onSelect={select} sessions={graph.sessions} live={live} />
          ) : (
            <Panel>
              <Empty title="Select a note" body="Click a node in the graph to see its properties and links." />
            </Panel>
          )}
        </aside>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------

function Chip({ children, spin }: { children: ReactNode; spin?: boolean }) {
  return (
    <span className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-sm border border-border bg-surface px-2 py-[3px] text-2xs text-ink-2">
      {spin && <Loader2 size={10} className="animate-spin" />}
      {children}
    </span>
  );
}

function Legend({ color, label }: { color: string; label: string }) {
  return (
    <span className="flex items-center gap-[5px]">
      <span className="h-[2px] w-3.5" style={{ background: color }} />
      <span className="text-2xs text-ink-2">{label}</span>
    </span>
  );
}

function MiniSwitch({ on }: { on: boolean }) {
  return (
    <span
      className={cx(
        'flex h-[14px] w-6 shrink-0 rounded-[7px] p-[2px] transition-colors',
        on ? 'justify-end bg-ink' : 'justify-start bg-border-strong',
      )}
    >
      <span className="size-2.5 rounded-full bg-surface" />
    </span>
  );
}

function Explorer(p: {
  query: string;
  onQuery: (v: string) => void;
  onSubmit: () => void;
  counts: Record<string, number>;
  groups: Record<string, boolean>;
  onGroups: (g: Record<string, boolean>) => void;
  scope: 'all' | 'local';
  onScope: (s: 'all' | 'local') => void;
  depth: number;
  onDepth: (d: number) => void;
  orphans: boolean;
  onOrphans: (v: boolean) => void;
  live: boolean;
  onLive: (v: boolean) => void;
}) {
  return (
    <div className="flex w-full shrink-0 flex-wrap items-center overflow-hidden rounded-xl border border-border bg-surface lg:w-[200px] lg:flex-col lg:flex-nowrap lg:items-stretch">
      <div className="w-full px-3 py-2.5 sm:w-[240px] lg:w-full">
        <label className="flex h-[30px] items-center gap-2 rounded-lg border border-border bg-bg px-2.5">
          <Search size={13} className="shrink-0 text-ink-3" />
          <input
            value={p.query}
            onChange={(e) => p.onQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') p.onSubmit();
              if (e.key === 'Escape') p.onQuery('');
            }}
            placeholder="Search notes and links"
            className="min-w-0 flex-1 bg-transparent text-sm text-ink outline-none placeholder:text-ink-3"
          />
          {p.query && (
            <button
              type="button"
              aria-label="Clear search"
              onClick={() => p.onQuery('')}
              className="text-ink-3 hover:text-ink"
            >
              <X size={12} />
            </button>
          )}
        </label>
      </div>
      <div className="flex flex-1 flex-wrap gap-x-1 gap-y-0.5 px-3 pb-2.5 pt-1 lg:flex-none lg:flex-col lg:flex-nowrap">
        <Eyebrow className="mb-1 hidden lg:block">Groups</Eyebrow>
        {GROUPS.map((g) => {
          const on = p.groups[g.id] !== false;
          return (
            <button
              key={g.id}
              type="button"
              role="switch"
              aria-checked={on}
              onClick={() => p.onGroups({ ...p.groups, [g.id]: !on })}
              className="flex items-center gap-2 rounded-lg px-1.5 py-[5px] text-left hover:bg-bg lg:w-full"
            >
              <span className="size-[9px] shrink-0 rounded-full" style={{ background: g.color }} />
              <span className="text-sm text-ink lg:flex-1">{g.label}</span>
              <span className="font-mono text-2xs text-ink-3">{p.counts[g.id] ?? 0}</span>
              <MiniSwitch on={on} />
            </button>
          );
        })}
      </div>
      <div className="flex w-full flex-wrap items-center gap-x-5 gap-y-2.5 border-t border-border px-3 pb-3.5 pt-2.5 lg:flex-col lg:items-stretch">
        <Eyebrow className="hidden lg:block">View</Eyebrow>
        <div className="flex gap-[2px] rounded-lg bg-sunken p-[2px] lg:w-full">
          {(
            [
              ['all', 'Whole vault'],
              ['local', 'Local'],
            ] as const
          ).map(([id, label]) => (
            <button
              key={id}
              type="button"
              onClick={() => p.onScope(id)}
              className={cx(
                'flex-1 whitespace-nowrap rounded-sm px-2 py-[5px] text-sm font-medium',
                p.scope === id ? 'bg-surface text-ink shadow-sm' : 'text-ink-2 hover:text-ink',
              )}
            >
              {label}
            </button>
          ))}
        </div>
        <div className="flex items-center justify-between gap-3 lg:w-full">
          <span className="text-sm text-ink-2" title="How many links out from the selected note the Local view shows">
            Link depth
          </span>
          <span className="flex items-center gap-1.5">
            <button
              type="button"
              aria-label="Less depth"
              disabled={p.depth <= 1}
              onClick={() => p.onDepth(p.depth - 1)}
              className="flex size-4 items-center justify-center rounded-xs text-ink-3 hover:bg-sunken hover:text-ink disabled:opacity-30"
            >
              <Minus size={10} />
            </button>
            <span className="w-2 text-center font-mono text-xs font-semibold text-ink">{p.depth}</span>
            <button
              type="button"
              aria-label="More depth"
              disabled={p.depth >= 3}
              onClick={() => p.onDepth(p.depth + 1)}
              className="flex size-4 items-center justify-center rounded-xs text-ink-3 hover:bg-sunken hover:text-ink disabled:opacity-30"
            >
              <Plus size={10} />
            </button>
          </span>
        </div>
        <Toggle label="Show orphans" on={p.orphans} onChange={p.onOrphans} />
        <Toggle label="Live sessions" on={p.live} onChange={p.onLive} />
      </div>
    </div>
  );
}

function Toggle({ label, on, onChange }: { label: string; on: boolean; onChange: (v: boolean) => void }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={on}
      onClick={() => onChange(!on)}
      className="group flex items-center justify-between gap-3 text-left lg:w-full"
    >
      <span className="text-sm text-ink-2 group-hover:text-ink">{label}</span>
      <span className="font-mono text-xs font-semibold text-ink">{on ? 'on' : 'off'}</span>
    </button>
  );
}

// ---------------------------------------------------------------------------

const PROP_ORDER = ['status', 'owner', 'depends', 'files'];

function propValue(v: string | string[]): string {
  if (!Array.isArray(v)) return v;
  return v.length > 3 ? `${v.length} listed` : v.join(', ');
}

function Section({ title, children, last }: { title: ReactNode; children: ReactNode; last?: boolean }) {
  return (
    <div className={cx('flex flex-col gap-1.5 px-4 py-3', !last && 'border-b border-border')}>
      <Eyebrow>{title}</Eyebrow>
      {children}
    </div>
  );
}

function LinkRow({
  id,
  group,
  onSelect,
  right,
}: {
  id: string;
  group: string;
  onSelect: (id: string) => void;
  right?: ReactNode;
}) {
  return (
    <button
      type="button"
      onClick={() => onSelect(id)}
      className="flex w-full min-w-0 items-center gap-[7px] text-left"
      title={id}
    >
      <span className="size-[7px] shrink-0 rounded-full" style={{ background: GROUP_COLOR[group] ?? INK }} />
      <span className="min-w-0 flex-1 truncate font-mono text-xs text-plan hover:underline">[[{linkName(id)}]]</span>
      {right}
    </button>
  );
}

function LinkList({
  items,
  onSelect,
  empty,
}: {
  items: { id: string; group: string }[];
  onSelect: (id: string) => void;
  empty: string;
}) {
  if (!items.length) return <div className="text-xs text-ink-3">{empty}</div>;
  return (
    <div className="flex max-h-[200px] flex-col gap-1.5 overflow-y-auto">
      {items.map((l) => (
        <LinkRow key={l.id} id={l.id} group={l.group} onSelect={onSelect} />
      ))}
    </div>
  );
}

const uniq = <T extends { id: string }>(list: T[]): T[] => [...new Map(list.map((x) => [x.id, x])).values()];

function NoteCard({
  appId,
  id,
  onSelect,
  sessions,
  live,
}: {
  appId: string;
  id: string;
  onSelect: (id: string) => void;
  sessions: GraphSession[];
  live: boolean;
}) {
  const trpc = useTRPC();
  const note = useQuery({
    ...trpc.vault.note.queryOptions({ appId, id }),
    placeholderData: keepPreviousData,
    refetchInterval: 15_000,
  });
  const { data: roles = [] } = useQuery(trpc.routing.roles.queryOptions());
  const open = useMutation(
    trpc.vault.openNote.mutationOptions({
      onSuccess: (err) => {
        if (err) toast.error(err);
      },
      onError: (e) => toast.error(e.message),
    }),
  );
  const d: NoteDetail | undefined = note.data;
  const readBy = useMemo(() => {
    const by = new Map<string, NonNullable<typeof d>['readBy'][number] & { kinds: Set<string> }>();
    for (const r of d?.readBy ?? []) {
      const prev = by.get(r.id);
      if (prev) prev.kinds.add(r.kind);
      else by.set(r.id, { ...r, kinds: new Set([r.kind]) });
    }
    return [...by.values()];
  }, [d]);
  const warmNow = readBy.some((r) => r.warmUntil && r.warmUntil > Date.now());
  const now = useNow(warmNow);

  if (!d) {
    return (
      <Panel>
        <div className="flex items-center gap-2 px-4 py-6 text-sm text-ink-3">
          {note.isError ? (
            note.error.message
          ) : (
            <>
              <Loader2 size={13} className="animate-spin" /> Loading {baseName(id)}…
            </>
          )}
        </div>
      </Panel>
    );
  }
  const n = d.note;
  const color = GROUP_COLOR[n.group] ?? INK;
  const Icon = n.kind === 'code' ? FileCode2 : FileText;
  const props = Object.entries(n.props)
    .sort(([a], [b]) => {
      const ia = PROP_ORDER.indexOf(a);
      const ib = PROP_ORDER.indexOf(b);
      return (ia < 0 ? 99 : ia) - (ib < 0 ? 99 : ib) || a.localeCompare(b);
    })
    .slice(0, 8);
  const linksOut = uniq(d.linksOut);
  const backlinks = uniq(d.backlinks);
  const liveIds = new Set(sessions.map((s) => s.id));

  return (
    <Panel className={cx(note.isPlaceholderData && 'opacity-70')}>
      <div className="flex flex-col gap-1.5 border-b border-border px-4 py-3.5">
        <div className="flex min-w-0 items-center gap-2">
          <Icon size={15} className="shrink-0" style={{ color }} />
          <span className="min-w-0 truncate font-mono text-base font-semibold text-ink" title={n.title}>
            {baseName(n.id)}
          </span>
        </div>
        <div className="break-all font-mono text-2xs text-ink-3">
          {n.id} · ~{fmtTokens(n.tokens)} tokens
        </div>
        {props.length > 0 && (
          <div className="mt-1 flex flex-col gap-1 rounded-lg bg-bg px-2.5 py-2">
            {props.map(([k, v]) => (
              <div key={k} className="flex min-w-0 gap-2">
                <span className="w-14 shrink-0 truncate font-mono text-2xs leading-4 text-ink-3">{k}</span>
                <span
                  className="min-w-0 flex-1 truncate text-xs leading-4 text-ink"
                  title={Array.isArray(v) ? v.join('\n') : v}
                >
                  {propValue(v)}
                </span>
              </div>
            ))}
          </div>
        )}
      </div>
      <Section title={`Links out · ${linksOut.length}`}>
        <LinkList items={linksOut} onSelect={onSelect} empty="No links out." />
      </Section>
      <Section title={`Backlinks · ${backlinks.length}`}>
        <LinkList items={backlinks} onSelect={onSelect} empty="Nothing links here yet." />
      </Section>
      <div className="flex flex-col gap-2 border-b border-border px-4 pb-3.5 pt-3">
        <Eyebrow>Read by sessions</Eyebrow>
        {readBy.length === 0 && <div className="text-xs text-ink-3">No session has opened this file yet.</div>}
        {readBy.map((r) => {
          const team = roles.find((x) => x.role === r.role)?.team ?? 'rivet';
          const warm = warmLeft(r.warmUntil, now);
          const canSelect = live && liveIds.has(r.id);
          return (
            <div key={r.id} className="flex min-w-0 items-center gap-2">
              <Avatar team={team} size={28} />
              <button
                type="button"
                disabled={!canSelect}
                onClick={() => onSelect(sessionNodeId(r.id))}
                className="flex min-w-0 flex-1 flex-col gap-px text-left enabled:hover:[&>span:first-child]:underline"
              >
                <span className="font-mono text-xs font-semibold text-ink">{shortId(r.id)}</span>
                <span className="truncate text-2xs text-ink-3">
                  {r.role} · {[...r.kinds].join(' + ')} · {r.state}
                </span>
              </button>
              {warm ? (
                <span className="shrink-0 font-mono text-2xs text-qa">warm {warm}</span>
              ) : r.handoffNote ? (
                <button
                  type="button"
                  onClick={() => r.handoffNote && onSelect(r.handoffNote)}
                  className="shrink-0 text-2xs text-ink-3 hover:text-ink hover:underline"
                >
                  summary written
                </button>
              ) : (
                <span className="shrink-0 text-2xs text-ink-3">cold</span>
              )}
            </div>
          );
        })}
      </div>
      <div className="flex px-4 py-3">
        <Button onClick={() => open.mutate({ appId, id: n.id })} disabled={open.isPending}>
          <ExternalLink size={13} /> Open file
        </Button>
      </div>
    </Panel>
  );
}

function SessionCard({
  data,
  temp,
  sessionId,
  onSelect,
}: {
  data: LoadedGraph;
  temp: TempFile[];
  sessionId: string;
  onSelect: (id: string) => void;
}) {
  const trpc = useTRPC();
  const { data: roles = [] } = useQuery(trpc.routing.roles.queryOptions());
  const [watching, setWatching] = useState<string | null>(null);
  const s = data.sessions.find((x) => x.id === sessionId);
  const now = useNow(!!s?.warmUntil && s.warmUntil > Date.now());
  const files = useMemo(() => {
    const groupOf = new Map(data.notes.map((n) => [n.id, n.group]));
    const by = new Map<string, 'read' | 'wrote'>();
    for (const t of data.touches) if (t.sessionId === sessionId && by.get(t.path) !== 'wrote') by.set(t.path, t.kind);
    for (const f of temp)
      for (const t of f.touches) if (t.sessionId === sessionId && by.get(f.path) !== 'wrote') by.set(f.path, t.kind);
    return [...by.entries()]
      .map(([id, kind]) => ({ id, kind, group: groupOf.get(id) ?? 'code' }))
      .sort((a, b) => (a.kind === b.kind ? a.id.localeCompare(b.id) : a.kind === 'wrote' ? -1 : 1));
  }, [data, temp, sessionId]);
  if (!s) return null;
  const isLive = LIVE_STATES.has(s.state);
  const watch = isLive && watching === s.id;
  const team = roles.find((x) => x.role === s.role)?.team ?? 'rivet';
  const warm = warmLeft(s.warmUntil, now);
  const rows: [string, ReactNode][] = [
    ['role', s.role],
    ['task', s.task || (isLive ? 'Just started…' : '—')],
    [
      'model',
      <span key="m" className="font-mono">
        {s.model || '—'}
      </span>,
    ],
    ['cli', s.cli || '—'],
    [
      'cache',
      warm ? (
        <span key="w" className="font-mono text-qa">
          warm {warm}
        </span>
      ) : (
        'cold'
      ),
    ],
  ];
  return (
    <Panel>
      <div className="flex flex-col gap-2 border-b border-border px-4 py-3.5">
        <div className="flex min-w-0 items-center gap-2">
          <Avatar team={team} size={28} />
          <div className="flex min-w-0 flex-1 flex-col gap-px">
            <span className="truncate font-mono text-base font-semibold text-ink">session {shortId(s.id)}</span>
            <span className="truncate font-mono text-2xs text-ink-3">{s.id}</span>
          </div>
          <StatePill state={s.state} />
        </div>
        <div className="flex flex-col gap-1 rounded-lg bg-bg px-2.5 py-2">
          {rows.map(([k, v]) => (
            <div key={k} className="flex min-w-0 gap-2">
              <span className="w-14 shrink-0 font-mono text-2xs leading-4 text-ink-3">{k}</span>
              <span
                className={cx('min-w-0 flex-1 text-xs leading-4 text-ink', k === 'task' ? 'line-clamp-3' : 'truncate')}
              >
                {v}
              </span>
            </div>
          ))}
        </div>
        <div className="flex flex-wrap items-center gap-2 pt-0.5">
          {isLive && (
            <Button kind={watch ? 'secondary' : 'primary'} onClick={() => setWatching(watch ? null : s.id)}>
              {watch ? <EyeOff size={13} /> : <Eye size={13} />}
              {watch ? 'Hide log' : 'Watch log'}
            </Button>
          )}
          <Link
            to="/agents/sessions"
            search={{ id: s.id }}
            className="inline-flex items-center gap-1 text-xs text-ink-2 hover:text-ink hover:underline"
          >
            <ExternalLink size={11} /> Open in Sessions
          </Link>
        </div>
      </div>
      {watch && (
        <div className="border-b border-border p-2">
          <LiveLog sessionId={s.id} follow compact height={340} />
        </div>
      )}
      <Section title={`Files · ${files.length}`} last>
        {files.length === 0 ? (
          <div className="text-xs text-ink-3">No vault file read or written yet.</div>
        ) : (
          <div className="flex max-h-[360px] flex-col gap-1.5 overflow-y-auto">
            {files.map((f) => (
              <LinkRow
                key={f.id}
                id={f.id}
                group={f.group}
                onSelect={onSelect}
                right={
                  <span className={cx('shrink-0 text-2xs', f.kind === 'wrote' ? 'text-research' : 'text-ink-3')}>
                    {f.kind}
                  </span>
                }
              />
            ))}
          </div>
        )}
      </Section>
    </Panel>
  );
}

function TempCard({
  file,
  sessions,
  roles,
  onSelect,
}: {
  file: TempFile;
  sessions: GraphSession[];
  roles: Map<string, { label: string; team: string }>;
  onSelect: (id: string) => void;
}) {
  const roleOf = new Map(sessions.map((s) => [s.id, s.role]));
  return (
    <Panel>
      <div className="flex flex-col gap-1.5 border-b border-border px-4 py-3.5">
        <div className="flex min-w-0 items-center gap-2">
          <FileCode2 size={15} className="shrink-0 text-ink-3" />
          <span className="min-w-0 truncate font-mono text-base font-semibold text-ink" title={file.path}>
            {baseName(file.path)}
          </span>
        </div>
        <div className="break-all font-mono text-2xs text-ink-3">{file.path}</div>
        <div className="text-xs text-ink-2">
          Not in the vault index yet. It shows here while agents touch it and joins the graph after the next index pass.
        </div>
      </div>
      <Section title={`Touched by · ${file.touches.length}`} last>
        {file.touches.map((t) => {
          const role = roleOf.get(t.sessionId) ?? '';
          const r = roles.get(role);
          return (
            <button
              key={t.sessionId}
              type="button"
              onClick={() => onSelect(sessionNodeId(t.sessionId))}
              className="flex min-w-0 items-center gap-2 text-left"
            >
              <Avatar team={r?.team ?? 'rivet'} size={22} />
              <span className="min-w-0 flex-1 truncate text-xs text-ink hover:underline">
                {r?.label ?? (role || 'session')} · <span className="font-mono">{shortId(t.sessionId)}</span>
              </span>
              <span className={cx('shrink-0 text-2xs', t.kind === 'wrote' ? 'text-research' : 'text-ink-3')}>
                {t.kind}
              </span>
            </button>
          );
        })}
      </Section>
    </Panel>
  );
}
