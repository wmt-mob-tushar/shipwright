/**
 * Developer view (TEMPORARY, a debugger for Shipwright itself). Four tabs:
 * - Docs: Shipwright's own docs/ (architecture set first) with an index, search, rendered markdown and Mermaid
 *   diagrams (./developer/DocsTab); map nodes deep-link here with "Read about this".
 * - Architecture: Shipwright's processes, packages, main modules, CLIs, MCP servers, SQLite tables and
 *   SHIPWRIGHT_HOME folders, with edges scanned from the real code (dev.architecture). Click a node for its purpose,
 *   files (read-only viewer), tests and live stats.
 * - Debugger: the session doctor's actions, errors across apps by class, one session's exact launch and log, and a
 *   settings inspector (write with confirmation).
 * - Instruct: a read-only Claude session (plan mode) about the selected node; the answer shows inline.
 */
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useSubscription } from '@trpc/tanstack-react-query';
import { Bug, FileCode2, RefreshCw, Send } from 'lucide-react';
import { type ReactNode, useMemo, useState } from 'react';
import { toast } from 'sonner';
import type { ArchEdge, ArchKind, ArchNode } from '../../../main/devarch';
import type { DoctorEvent } from '../../../main/doctor';
import { CodeBlock } from '../components/CodeBlock';
import { LiveLog } from '../components/LiveLog';
import {
  Button,
  Heading,
  inputCls,
  Modal,
  Panel,
  PanelHeader,
  Pill,
  Select,
  StatePill,
  Switch,
  Tag,
} from '../components/ui';
import { cx, fmtAgo } from '../lib/format';
import { useTRPC } from '../lib/trpc';
import { DocsTab, type DocTarget, ReadAboutThis } from './developer/DocsTab';

type Tab = 'docs' | 'architecture' | 'debugger' | 'instruct';

const KIND_TONE: Record<ArchKind, 'plan' | 'dev' | 'qa' | 'research' | 'backend' | 'mkt' | 'neutral'> = {
  process: 'plan',
  module: 'qa',
  package: 'backend',
  cli: 'research',
  mcp: 'mkt',
  table: 'neutral',
  folder: 'neutral',
};
const KIND_FILL: Record<ArchKind, string> = {
  process: 'fill-plan',
  module: 'fill-qa',
  package: 'fill-backend',
  cli: 'fill-research',
  mcp: 'fill-mkt',
  table: 'fill-ink-3',
  folder: 'fill-ink-3',
};
const COLUMNS: { title: string; kinds: ArchKind[] }[] = [
  { title: 'Processes', kinds: ['process'] },
  { title: 'Main modules', kinds: ['module'] },
  { title: 'Packages', kinds: ['package'] },
  { title: 'CLIs · MCP', kinds: ['cli', 'mcp'] },
  { title: 'Stores', kinds: ['table', 'folder'] },
];
const EDGE_CLS: Record<string, string> = {
  contains: 'stroke-border-strong',
  dep: 'stroke-backend',
  import: 'stroke-qa',
  ipc: 'stroke-plan',
  spawns: 'stroke-research',
  mcp: 'stroke-mkt',
  table: 'stroke-ink-3',
  folder: 'stroke-ink-3',
};

export function Developer() {
  const [tab, setTab] = useState<Tab>('docs');
  const [selected, setSelected] = useState<string | null>('module:doctor');
  const [docTarget, setDocTarget] = useState<DocTarget | null>(null);
  const [docFile, setDocFile] = useState<string | null>(null);
  const read = (t: DocTarget) => {
    setDocTarget(t);
    setTab('docs');
  };
  return (
    <div className="flex flex-col gap-4" data-testid="developer">
      <Heading
        title={
          <span className="flex items-center gap-2">
            Developer <Pill tone="research">Temporary</Pill>
          </span>
        }
        sub="A debugger view of Shipwright itself: its docs, its architecture from the real code, the session doctor, errors, launches and settings."
        sticky
      >
        <div className="flex gap-1 border-b border-border" role="tablist">
          {(['docs', 'architecture', 'debugger', 'instruct'] as Tab[]).map((t) => (
            <button
              key={t}
              type="button"
              role="tab"
              aria-selected={tab === t}
              onClick={() => setTab(t)}
              className={cx(
                '-mb-px border-b-2 px-3 py-2 text-sm capitalize',
                tab === t ? 'border-ink font-semibold text-ink' : 'border-transparent text-ink-2 hover:text-ink',
              )}
            >
              {t}
            </button>
          ))}
        </div>
      </Heading>
      {tab === 'docs' && (
        <>
          <DocsTab target={docTarget} onTarget={setDocTarget} onOpenFile={setDocFile} />
          <FileViewer path={docFile} onClose={() => setDocFile(null)} />
        </>
      )}
      {tab === 'architecture' && (
        <Architecture selected={selected} onSelect={setSelected} onInstruct={() => setTab('instruct')} onRead={read} />
      )}
      {tab === 'debugger' && <Debugger />}
      {tab === 'instruct' && <Instruct selected={selected} onSelect={setSelected} />}
    </div>
  );
}

// ---------------------------------------------------------------------------------------------- architecture

const ROW = 26;
const COL_W = 158;
const GAP = 40;

function Architecture({
  selected,
  onSelect,
  onInstruct,
  onRead,
}: {
  selected: string | null;
  onSelect: (id: string) => void;
  onInstruct: () => void;
  onRead: (t: DocTarget) => void;
}) {
  const trpc = useTRPC();
  const qc = useQueryClient();
  const { data: arch, error } = useQuery(trpc.dev.architecture.queryOptions({ fresh: false }));
  const [hover, setHover] = useState<string | null>(null);
  const [filter, setFilter] = useState('');
  const [hidden, setHidden] = useState<Set<string>>(new Set(['contains']));

  const layout = useMemo(() => {
    const pos = new Map<string, { x: number; y: number }>();
    if (!arch) return { pos, height: 0 };
    let height = 0;
    COLUMNS.forEach((c, ci) => {
      const nodes = arch.nodes.filter((n) => c.kinds.includes(n.kind));
      nodes.forEach((n, i) => {
        pos.set(n.id, { x: ci * (COL_W + GAP), y: 28 + i * ROW });
      });
      height = Math.max(height, 28 + nodes.length * ROW);
    });
    return { pos, height };
  }, [arch]);

  if (error) return <Panel className="p-4 text-sm text-dev">{error.message}</Panel>;
  if (!arch) return <Panel className="p-4 text-sm text-ink-3">Scanning Shipwright's source…</Panel>;
  const focus = hover ?? selected;
  const q = filter.trim().toLowerCase();
  const match = (n: ArchNode) => !q || n.label.toLowerCase().includes(q) || n.doc.toLowerCase().includes(q);
  const kinds = [...new Set(arch.edges.map((e) => e.kind))];
  const edges = arch.edges.filter((e) => !hidden.has(e.kind));
  const width = COLUMNS.length * (COL_W + GAP) - GAP;
  const node = arch.nodes.find((n) => n.id === selected) ?? null;

  return (
    <div className="grid gap-4 xl:grid-cols-[minmax(0,1fr)_380px]">
      <Panel>
        <PanelHeader
          title="Architecture"
          count={`${arch.nodes.length} nodes · ${arch.edges.length} edges`}
          sub={arch.source === 'live' ? `live scan of ${arch.root}` : 'from the build-time scan'}
          divider
          actions={
            <>
              <input
                className={cx(inputCls, 'h-7 w-44')}
                placeholder="Filter nodes"
                value={filter}
                onChange={(e) => setFilter(e.target.value)}
                aria-label="Filter nodes"
              />
              <Button
                onClick={() =>
                  void qc
                    .fetchQuery(trpc.dev.architecture.queryOptions({ fresh: true }))
                    .then((v) => qc.setQueryData(trpc.dev.architecture.queryKey({ fresh: false }), v))
                }
              >
                <RefreshCw size={13} /> Rescan
              </Button>
            </>
          }
        />
        <div className="flex flex-wrap gap-1.5 px-[18px] pt-3">
          {kinds.map((k) => (
            <button
              key={k}
              type="button"
              onClick={() =>
                setHidden((h) => {
                  const n = new Set(h);
                  if (n.has(k)) n.delete(k);
                  else n.add(k);
                  return n;
                })
              }
              className={cx(
                'flex items-center gap-1.5 rounded-sm border px-1.5 py-0.5 text-xs',
                hidden.has(k) ? 'border-border text-ink-3' : 'border-border-strong text-ink',
              )}
            >
              <svg width="14" height="4" aria-hidden="true">
                <line x1="0" y1="2" x2="14" y2="2" strokeWidth="2" className={EDGE_CLS[k]} />
              </svg>
              {k}
            </button>
          ))}
        </div>
        <div className="overflow-auto p-[18px]" style={{ maxHeight: 760 }}>
          <svg
            viewBox={`0 0 ${width} ${layout.height + 10}`}
            width="100%"
            style={{ minWidth: width * 0.8, maxWidth: width }}
            className="block"
            data-testid="arch-map"
            role="img"
            aria-label="Shipwright architecture map"
          >
            <title>Shipwright architecture map</title>
            {COLUMNS.map((c, ci) => (
              <text key={c.title} x={ci * (COL_W + GAP)} y={12} className="fill-ink-3 text-[11px] font-semibold">
                {c.title.toUpperCase()}
              </text>
            ))}
            {edges.map((e: ArchEdge) => {
              const a = layout.pos.get(e.from);
              const b = layout.pos.get(e.to);
              if (!a || !b) return null;
              const lit = focus && (e.from === focus || e.to === focus);
              const sameCol = a.x === b.x;
              const x1 = a.x + COL_W;
              const y1 = a.y + ROW / 2 - 4;
              const x2 = sameCol ? b.x + COL_W : b.x;
              const y2 = b.y + ROW / 2 - 4;
              const d = sameCol
                ? `M${x1},${y1} C${x1 + 40},${y1} ${x2 + 40},${y2} ${x2},${y2}`
                : x2 > x1
                  ? `M${x1},${y1} C${x1 + GAP / 2},${y1} ${x2 - GAP / 2},${y2} ${x2},${y2}`
                  : `M${a.x},${y1} C${a.x - GAP / 2},${y1} ${b.x + COL_W + GAP / 2},${y2} ${b.x + COL_W},${y2}`;
              return (
                <path
                  key={`${e.from}>${e.to}>${e.kind}`}
                  d={d}
                  fill="none"
                  strokeWidth={lit ? 1.6 : 1}
                  className={cx(EDGE_CLS[e.kind], 'transition-opacity')}
                  opacity={focus ? (lit ? 0.95 : 0.06) : 0.28}
                />
              );
            })}
            {arch.nodes.map((n) => {
              const p = layout.pos.get(n.id);
              if (!p) return null;
              const on = n.id === selected;
              const dim =
                (q && !match(n)) ||
                (focus &&
                  n.id !== focus &&
                  !edges.some((e) => (e.from === focus && e.to === n.id) || (e.to === focus && e.from === n.id)));
              return (
                // biome-ignore lint/a11y/useSemanticElements: an SVG node can't be a <button>
                <g
                  key={n.id}
                  transform={`translate(${p.x},${p.y})`}
                  className="cursor-pointer"
                  opacity={dim ? 0.35 : 1}
                  onMouseEnter={() => setHover(n.id)}
                  onMouseLeave={() => setHover(null)}
                  onClick={() => onSelect(n.id)}
                  onKeyDown={(e) => e.key === 'Enter' && onSelect(n.id)}
                  role="button"
                  tabIndex={0}
                  aria-label={n.label}
                  data-node={n.id}
                >
                  <rect
                    width={COL_W}
                    height={ROW - 6}
                    rx={5}
                    className={cx(on ? 'fill-sunken stroke-ink' : 'fill-surface stroke-border-strong')}
                    strokeWidth={on ? 1.5 : 1}
                  />
                  <circle cx={10} cy={(ROW - 6) / 2} r={3.5} className={KIND_FILL[n.kind]} />
                  <text
                    x={20}
                    y={(ROW - 6) / 2 + 4}
                    className={cx('text-[11.5px]', on ? 'fill-ink font-semibold' : 'fill-ink-2')}
                  >
                    {n.label.length > 22 ? `${n.label.slice(0, 21)}…` : n.label}
                  </text>
                </g>
              );
            })}
          </svg>
        </div>
      </Panel>
      {node ? (
        <NodePanel node={node} arch={arch} onSelect={onSelect} onInstruct={onInstruct} onRead={onRead} />
      ) : (
        <Panel className="p-4 text-sm text-ink-3">Click a node to see its purpose, files, tests and live stats.</Panel>
      )}
    </div>
  );
}

function NodePanel({
  node,
  arch,
  onSelect,
  onInstruct,
  onRead,
}: {
  node: ArchNode;
  arch: { nodes: ArchNode[]; edges: ArchEdge[] };
  onSelect: (id: string) => void;
  onInstruct: () => void;
  onRead: (t: DocTarget) => void;
}) {
  const trpc = useTRPC();
  const { data: stats } = useQuery(trpc.dev.nodeStats.queryOptions({ id: node.id }));
  const [open, setOpen] = useState<string | null>(null);
  const label = (id: string) => arch.nodes.find((n) => n.id === id)?.label ?? id;
  const out = arch.edges.filter((e) => e.from === node.id);
  const inc = arch.edges.filter((e) => e.to === node.id);
  const figures: [string, number | string | null | undefined][] = [
    ['Sessions', stats?.sessions],
    ['Failed', stats?.failed],
    ['Tool calls', stats?.toolCalls],
    ['Errors', stats?.errors],
    [node.id === 'module:pencilguard' ? 'Pencil needs' : 'Doctor actions', stats?.doctorEvents],
  ];
  return (
    <div className="self-start" data-testid="node-panel">
      <Panel>
        <PanelHeader
          title={node.label}
          sub={<Tag tone={KIND_TONE[node.kind]}>{node.kind}</Tag>}
          divider
          actions={
            <Button onClick={onInstruct}>
              <Send size={13} /> Instruct
            </Button>
          }
        />
        <div className="flex flex-col gap-4 px-[18px] py-4 text-sm">
          {node.path && <div className="font-mono text-xs text-ink-3">{node.path}</div>}
          <section>
            <SubHead>Purpose</SubHead>
            <p className="m-0 whitespace-pre-wrap text-ink-2 leading-5">{node.doc || 'No header comment.'}</p>
          </section>
          <ReadAboutThis nodeId={node.id} onRead={onRead} />
          {stats && (stats.detected || figures.some(([, v]) => v !== null && v !== undefined)) && (
            <section>
              <SubHead>Live</SubHead>
              <div className="flex flex-wrap gap-2">
                {stats.detected && (
                  <Pill tone={stats.detected.path ? 'qa' : 'dev'} dot>
                    {stats.detected.path ? `detected ${stats.detected.version ?? ''}` : 'not installed'}
                  </Pill>
                )}
                {figures
                  .filter(([, v]) => v !== null && v !== undefined)
                  .map(([k, v]) => (
                    <span key={k} className="rounded-sm border border-border px-2 py-0.5 text-xs text-ink-2">
                      {k} <span className="font-mono text-ink">{v}</span>
                    </span>
                  ))}
              </div>
              {stats.detected?.path && <div className="mt-1 font-mono text-2xs text-ink-3">{stats.detected.path}</div>}
            </section>
          )}
          <EdgeList title="Uses" edges={out} pick={(e) => e.to} label={label} onSelect={onSelect} />
          <EdgeList title="Used by" edges={inc} pick={(e) => e.from} label={label} onSelect={onSelect} />
          <FileList title="Key files" files={node.files} onOpen={setOpen} />
          <FileList title="Tests" files={node.tests} onOpen={setOpen} />
          {!!stats?.settings.length && (
            <section>
              <SubHead>Settings keys it reads ({stats.settings.length})</SubHead>
              <div className="flex max-h-48 flex-col gap-0.5 overflow-auto font-mono text-2xs">
                {stats.settings.map((s) => (
                  <div key={s.key} className="flex gap-2">
                    <span className="text-ink">{s.key}</span>
                    <span className="truncate text-ink-3">{JSON.stringify(s.value)}</span>
                  </div>
                ))}
              </div>
            </section>
          )}
        </div>
        <FileViewer path={open} onClose={() => setOpen(null)} />
      </Panel>
    </div>
  );
}

function SubHead({ children }: { children: ReactNode }) {
  return <div className="mb-1.5 text-2xs font-semibold uppercase tracking-[0.6px] text-ink-3">{children}</div>;
}

function EdgeList({
  title,
  edges,
  pick,
  label,
  onSelect,
}: {
  title: string;
  edges: ArchEdge[];
  pick: (e: ArchEdge) => string;
  label: (id: string) => string;
  onSelect: (id: string) => void;
}) {
  if (!edges.length) return null;
  return (
    <section>
      <SubHead>
        {title} ({edges.length})
      </SubHead>
      <div className="flex flex-wrap gap-1">
        {edges.map((e) => (
          <button
            key={`${e.from}>${e.to}>${e.kind}`}
            type="button"
            onClick={() => onSelect(pick(e))}
            className="rounded-sm border border-border px-1.5 py-0.5 text-xs text-ink-2 hover:bg-sunken hover:text-ink"
            title={e.kind}
          >
            {label(pick(e))} <span className="text-ink-3">· {e.kind}</span>
          </button>
        ))}
      </div>
    </section>
  );
}

function FileList({ title, files, onOpen }: { title: string; files: string[]; onOpen: (p: string) => void }) {
  if (!files.length) return null;
  return (
    <section>
      <SubHead>
        {title} ({files.length})
      </SubHead>
      <div className="flex max-h-48 flex-col overflow-auto">
        {files.map((f) => (
          <button
            key={f}
            type="button"
            onClick={() => onOpen(f)}
            className="flex items-center gap-1.5 rounded px-1 py-0.5 text-left font-mono text-xs text-ink-2 hover:bg-sunken hover:text-ink"
          >
            <FileCode2 size={12} className="shrink-0 text-ink-3" />
            <span className="truncate">{f}</span>
          </button>
        ))}
      </div>
    </section>
  );
}

function FileViewer({ path, onClose }: { path: string | null; onClose: () => void }) {
  const trpc = useTRPC();
  const { data, error } = useQuery({ ...trpc.dev.file.queryOptions({ path: path ?? '' }), enabled: !!path });
  const lang = path?.split('.').pop() ?? '';
  return (
    <Modal open={!!path} onClose={onClose} title={path ?? ''} sub="Read-only" width={1100}>
      <div className="max-h-[70vh] overflow-auto">
        {error ? (
          <div className="text-sm text-dev">{error.message}</div>
        ) : data ? (
          <CodeBlock text={data.text} lang={lang} />
        ) : (
          <div className="text-sm text-ink-3">Loading…</div>
        )}
      </div>
    </Modal>
  );
}

// ---------------------------------------------------------------------------------------------- debugger

function Debugger() {
  const trpc = useTRPC();
  const qc = useQueryClient();
  const { data: events = [] } = useQuery(trpc.doctor.events.queryOptions({ limit: 200 }));
  const { data: enabled = true } = useQuery(trpc.doctor.enabled.queryOptions());
  const setEnabled = useMutation(
    trpc.doctor.setEnabled.mutationOptions({
      onSuccess: () => qc.invalidateQueries(trpc.doctor.enabled.queryFilter()),
    }),
  );
  const [live, setLive] = useState<DoctorEvent[]>([]);
  useSubscription(
    trpc.doctor.onEvent.subscriptionOptions(undefined, {
      onData: (e) => setLive((l) => [e as DoctorEvent, ...l].slice(0, 200)),
    }),
  );
  const all = [...live, ...events.filter((e) => !live.some((l) => l.seq === e.seq))];
  const { data: errors = [] } = useQuery(trpc.dev.errors.queryOptions({ limit: 3000 }));
  const [cls, setCls] = useState<string | null>(null);
  const [sessionId, setSessionId] = useState<string | null>(null);
  const group = errors.find((g) => g.cls === cls) ?? null;

  return (
    <div className="flex flex-col gap-4">
      <div className="grid gap-4 xl:grid-cols-2">
        <Panel>
          <PanelHeader
            title={
              <span className="flex items-center gap-2">
                <Bug size={15} /> Session doctor
              </span>
            }
            count={all.length}
            divider
            actions={
              <div className="flex items-center gap-2 text-xs text-ink-2">
                {enabled ? 'On' : 'Off'}
                <Switch checked={enabled} onChange={(on) => setEnabled.mutate({ on })} label="Session doctor" />
              </div>
            }
          />
          <div className="max-h-80 overflow-auto" data-testid="doctor-events">
            {all.length === 0 && (
              <div className="px-[18px] py-4 text-sm text-ink-3">
                Nothing yet. The doctor acts on permission denials, wrong paths, missing commands, Pencil, questions and
                repeated errors as sessions run.
              </div>
            )}
            {all.map((e) => (
              <button
                key={e.seq}
                type="button"
                onClick={() => setSessionId(e.sessionId)}
                className="flex w-full items-start gap-2 border-b border-border px-[18px] py-2 text-left text-xs hover:bg-sunken"
              >
                <span className="w-20 shrink-0">
                  <Tag
                    tone={
                      e.action === 'paused' || e.action === 'needs-you'
                        ? 'dev'
                        : e.action === 'allowed'
                          ? 'qa'
                          : 'neutral'
                    }
                  >
                    {e.action}
                  </Tag>
                </span>
                <span className="w-24 shrink-0 text-ink-3">{e.cls}</span>
                <span className="min-w-0 flex-1 text-ink-2">{e.text}</span>
                <span className="shrink-0 text-ink-3">{fmtAgo(e.at)}</span>
              </button>
            ))}
          </div>
        </Panel>
        <Panel>
          <PanelHeader
            title="Errors across apps"
            count={errors.reduce((n, g) => n + g.count, 0)}
            sub="by class"
            divider
          />
          <div className="flex flex-wrap gap-1.5 px-[18px] py-3" data-testid="error-classes">
            {errors.length === 0 && <span className="text-sm text-ink-3">No errors logged.</span>}
            {errors.map((g) => (
              <button
                key={g.cls}
                type="button"
                onClick={() => setCls(g.cls === cls ? null : g.cls)}
                className={cx(
                  'rounded-sm border px-2 py-1 text-xs',
                  g.cls === cls ? 'border-ink bg-sunken text-ink' : 'border-border text-ink-2 hover:bg-sunken',
                )}
              >
                {g.cls} <span className="font-mono text-ink">{g.count}</span>
                <span className="text-ink-3"> · {g.sessions} sessions</span>
              </button>
            ))}
          </div>
          {group && (
            <div className="max-h-64 overflow-auto border-t border-border">
              {group.samples.map((s) => (
                <button
                  key={`${s.sessionId as string}-${s.seq as number}`}
                  type="button"
                  onClick={() => setSessionId(s.sessionId as string)}
                  className="flex w-full items-start gap-2 border-b border-border px-[18px] py-1.5 text-left text-xs hover:bg-sunken"
                >
                  <span className="w-28 shrink-0 truncate text-ink-3">{(s.role as string) ?? '?'}</span>
                  <span className="min-w-0 flex-1 truncate font-mono text-ink-2">{s.text as string}</span>
                  <span className="shrink-0 text-ink-3">{fmtAgo(s.at as string)}</span>
                </button>
              ))}
            </div>
          )}
        </Panel>
      </div>
      <SessionDrill sessionId={sessionId} onPick={setSessionId} />
      <SettingsInspector />
    </div>
  );
}

function SessionDrill({ sessionId, onPick }: { sessionId: string | null; onPick: (id: string) => void }) {
  const trpc = useTRPC();
  const { data: list = [] } = useQuery(trpc.sessions.list.queryOptions({}));
  const { data: launch } = useQuery({
    ...trpc.dev.launch.queryOptions({ id: sessionId ?? '' }),
    enabled: !!sessionId,
  });
  return (
    <Panel>
      <PanelHeader
        title="Session drill-down"
        divider
        actions={
          <Select
            size="sm"
            wrapClassName="w-full max-w-[420px]"
            value={sessionId ?? ''}
            onChange={(e) => onPick(e.target.value)}
            aria-label="Session"
          >
            <option value="">Pick a session…</option>
            {list.slice(0, 200).map((s) => (
              <option key={s.id} value={s.id}>
                {s.role} · {s.task} · {s.state}
              </option>
            ))}
          </Select>
        }
      />
      {!launch ? (
        <div className="px-[18px] py-4 text-sm text-ink-3">
          Pick a session (or click a doctor action or error) to see its exact launch and log.
        </div>
      ) : (
        <div className="grid gap-4 px-[18px] py-4 xl:grid-cols-2" data-testid="launch">
          <div className="flex min-w-0 flex-col gap-3">
            <div className="flex flex-wrap items-center gap-2 text-sm">
              <StatePill state={launch.session.state} />
              <span className="font-medium text-ink">{launch.session.role}</span>
              <span className="text-ink-2">{launch.session.task}</span>
              <span className="font-mono text-xs text-ink-3">{launch.session.model}</span>
              {launch.account && <span className="text-xs text-ink-3">on {launch.account.label}</span>}
            </div>
            <SubHead>Command (secrets masked)</SubHead>
            <CodeBlock text={launch.command || '(not launched yet)'} lang="bash" className="whitespace-pre-wrap" />
            {launch.env.length > 0 && (
              <>
                <SubHead>Env</SubHead>
                <div className="font-mono text-xs">
                  {launch.env.map((e) => (
                    <div key={e.key}>
                      <span className="text-ink">{e.key}</span>=<span className="text-ink-2">{e.value}</span>
                    </div>
                  ))}
                </div>
              </>
            )}
            {(launch.allow.length > 0 || launch.overrides || launch.doctorWait) && (
              <div className="flex flex-wrap gap-1.5 text-xs">
                {launch.allow.map((a) => (
                  <Tag key={a} tone="qa">
                    doctor allow {a}
                  </Tag>
                ))}
                {launch.overrides && <Tag tone="plan">overrides {JSON.stringify(launch.overrides)}</Tag>}
                {launch.doctorWait && <Tag tone="dev">waiting for you · {launch.doctorWait}</Tag>}
              </div>
            )}
            {launch.spec && (
              <>
                <SubHead>Launch spec (session.{launch.session.id}.launch)</SubHead>
                <div className="max-h-72 overflow-auto">
                  <CodeBlock text={JSON.stringify(launch.spec, null, 2)} lang="json" />
                </div>
              </>
            )}
          </div>
          <div className="min-w-0">
            <SubHead>Log</SubHead>
            <LiveLog sessionId={launch.session.id} height={460} compact />
          </div>
        </div>
      )}
    </Panel>
  );
}

function SettingsInspector() {
  const trpc = useTRPC();
  const qc = useQueryClient();
  const [prefix, setPrefix] = useState('doctor.');
  const { data: rows = [] } = useQuery(trpc.dev.settings.queryOptions({ prefix }));
  const [edit, setEdit] = useState<{ key: string; json: string } | null>(null);
  const [confirm, setConfirm] = useState(false);
  const save = useMutation(
    trpc.dev.setSetting.mutationOptions({
      onSuccess: (r) => {
        toast.success(`Saved ${r.key}`);
        setEdit(null);
        setConfirm(false);
        void qc.invalidateQueries(trpc.dev.settings.queryFilter());
      },
      onError: (e) => toast.error(e.message),
    }),
  );
  return (
    <Panel>
      <PanelHeader
        title="Settings inspector"
        count={rows.length}
        divider
        actions={
          <>
            <input
              className={cx(inputCls, 'h-7 w-56 font-mono')}
              value={prefix}
              onChange={(e) => setPrefix(e.target.value)}
              placeholder="key prefix"
              aria-label="Settings prefix"
            />
            <Button onClick={() => setEdit({ key: prefix, json: 'null' })}>New key</Button>
          </>
        }
      />
      <div className="max-h-80 overflow-auto" data-testid="settings-table">
        {rows.map((r) => (
          <div key={r.key} className="flex items-start gap-3 border-b border-border px-[18px] py-1.5 font-mono text-xs">
            <span className="w-72 shrink-0 truncate text-ink" title={r.key}>
              {r.key}
            </span>
            <span className="min-w-0 flex-1 truncate text-ink-2" title={JSON.stringify(r.value)}>
              {JSON.stringify(r.value)}
            </span>
            <button
              type="button"
              className="shrink-0 font-sans text-ink-3 hover:text-ink"
              onClick={() => setEdit({ key: r.key, json: JSON.stringify(r.value, null, 2) })}
            >
              Edit
            </button>
          </div>
        ))}
        {rows.length === 0 && (
          <div className="px-[18px] py-4 text-sm text-ink-3">No settings start with “{prefix}”.</div>
        )}
      </div>
      <Modal
        open={!!edit}
        onClose={() => {
          setEdit(null);
          setConfirm(false);
        }}
        title={confirm ? `Write ${edit?.key}?` : 'Edit setting'}
        sub={confirm ? 'This changes Shipwright immediately. Running agents may read it at once.' : 'Value as JSON'}
        width={640}
        footer={
          <div className="flex justify-end gap-2">
            {confirm ? (
              <>
                <Button kind="ghost" onClick={() => setConfirm(false)}>
                  Back
                </Button>
                <Button kind="danger" onClick={() => edit && save.mutate(edit)} disabled={save.isPending}>
                  Yes, write it
                </Button>
              </>
            ) : (
              <Button kind="primary" onClick={() => setConfirm(true)} disabled={!edit?.key}>
                Review
              </Button>
            )}
          </div>
        }
      >
        {edit && (
          <div className="flex flex-col gap-2">
            <input
              className={cx(inputCls, 'font-mono')}
              value={edit.key}
              readOnly={confirm}
              onChange={(e) => setEdit({ ...edit, key: e.target.value })}
              aria-label="Key"
            />
            <textarea
              className={cx(inputCls, 'h-48 py-2 font-mono')}
              value={edit.json}
              readOnly={confirm}
              onChange={(e) => setEdit({ ...edit, json: e.target.value })}
              aria-label="Value"
            />
          </div>
        )}
      </Modal>
    </Panel>
  );
}

// ---------------------------------------------------------------------------------------------- instruct

function Instruct({ selected, onSelect }: { selected: string | null; onSelect: (id: string) => void }) {
  const trpc = useTRPC();
  const { data: arch } = useQuery(trpc.dev.architecture.queryOptions({ fresh: false }));
  const [text, setText] = useState('');
  const [sessionId, setSessionId] = useState<string | null>(null);
  const ask = useMutation(
    trpc.dev.instruct.mutationOptions({
      onSuccess: (r) => setSessionId(r.sessionId),
      onError: (e) => toast.error(e.message),
    }),
  );
  const { data: s } = useQuery({
    ...trpc.sessions.get.queryOptions({ id: sessionId ?? '' }),
    enabled: !!sessionId,
    refetchInterval: (q) => (q.state.data?.live ? 2000 : false),
  });
  const node = arch?.nodes.find((n) => n.id === selected);
  return (
    <div className="grid gap-4 xl:grid-cols-[420px_minmax(0,1fr)]">
      <Panel className="self-start">
        <PanelHeader title="Instruct" sub="read-only · plan mode" divider />
        <div className="flex flex-col gap-3 px-[18px] py-4">
          <label className="flex flex-col gap-1 text-xs">
            <span className="font-medium text-ink-2">About</span>
            <Select value={selected ?? ''} onChange={(e) => onSelect(e.target.value)} aria-label="Node">
              {(arch?.nodes ?? []).map((n) => (
                <option key={n.id} value={n.id}>
                  {n.kind} · {n.label}
                </option>
              ))}
            </Select>
          </label>
          {node && (
            <p className="m-0 line-clamp-4 text-xs text-ink-3">
              {node.files.length} files, {node.tests.length} tests as context. {node.doc.split('\n')[0]}
            </p>
          )}
          <textarea
            className={cx(inputCls, 'h-32 py-2')}
            placeholder="e.g. How does this decide to pause a session? What would break if I removed it?"
            value={text}
            onChange={(e) => setText(e.target.value)}
            aria-label="Instruction"
          />
          <Button
            kind="primary"
            disabled={!selected || text.trim().length < 3 || ask.isPending}
            onClick={() => selected && ask.mutate({ nodeId: selected, instruction: text.trim() })}
          >
            <Send size={13} /> Ask (no edits)
          </Button>
          <p className="m-0 text-2xs text-ink-3">
            Starts a Claude session with permission mode <code>plan</code> and only Read, Glob and Grep, in its own
            folder. Model: setting <code>dev.instruct.model</code> (default haiku).
          </p>
        </div>
      </Panel>
      <Panel>
        <PanelHeader title="Answer" sub={s ? <StatePill state={s.session.state} /> : undefined} divider />
        {!sessionId ? (
          <div className="px-[18px] py-4 text-sm text-ink-3">Ask something about the selected part of Shipwright.</div>
        ) : (
          <div className="flex flex-col gap-3 px-[18px] py-4">
            {s?.session.summary && (
              <div className="whitespace-pre-wrap rounded-lg border border-border bg-bg p-3 text-sm text-ink">
                {s.session.summary}
              </div>
            )}
            <LiveLog sessionId={sessionId} height={420} compact />
          </div>
        )}
      </Panel>
    </div>
  );
}
