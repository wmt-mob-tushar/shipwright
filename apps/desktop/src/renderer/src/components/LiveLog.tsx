import { useQueries, useQuery } from '@tanstack/react-query';
import { useSubscription } from '@trpc/tanstack-react-query';
import {
  ArrowDown,
  Bot,
  Check,
  CircleAlert,
  Copy,
  FilePen,
  FileText,
  Globe,
  ListChecks,
  type LucideIcon,
  Search,
  SquareTerminal,
  TriangleAlert,
  Wrench,
  X,
} from 'lucide-react';
import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { toast } from 'sonner';
import { cx, fmtTokens } from '../lib/format';
import { useTRPC } from '../lib/trpc';
import { MarkdownView } from '../screens/app/documents/markdown';

/** One stored or streamed log line, tagged with the session it came from (a followed chain spans sessions). */
type Line = { sid: string; seq: number; kind: string; text: string; at: string };
type Divider = { divider: true; from: string; to: string };
type Entry = Line | Divider;
type Raw = { seq: number; kind: string; text: string; at: string };

const MAX_LINES = 2000;
const LIVE = ['queued', 'starting', 'running', 'pausing'];
const EDIT_TOOLS = ['edit', 'multiedit', 'write', 'notebookedit', 'apply_patch'];

const FILTERS = [
  ['all', 'All', null],
  ['agent', 'Agent', ['text']],
  ['tools', 'Tools', ['tool', 'result']],
  ['errors', 'Errors', ['error', 'stderr']],
] as const;
type Filter = (typeof FILTERS)[number][0];

/** State word colours on the dark console. */
const STATE_TONE: Record<string, { text: string; dot: string; pulse?: boolean }> = {
  queued: { text: 'text-term-ink-2', dot: 'bg-term-ink-2' },
  starting: { text: 'text-term-green', dot: 'bg-term-green', pulse: true },
  running: { text: 'text-term-green', dot: 'bg-term-green', pulse: true },
  pausing: { text: 'text-term-amber', dot: 'bg-term-amber', pulse: true },
  paused: { text: 'text-term-amber', dot: 'bg-term-amber' },
  waiting: { text: 'text-term-amber', dot: 'bg-term-amber' },
  blocked: { text: 'text-term-amber', dot: 'bg-term-amber' },
  interrupted: { text: 'text-term-amber', dot: 'bg-term-amber' },
  failed: { text: 'text-term-red', dot: 'bg-term-red' },
  stopped: { text: 'text-term-ink-3', dot: 'bg-term-faint' },
  ended: { text: 'text-term-ink-3', dot: 'bg-term-faint' },
};

const shortId = (id: string) => (id.startsWith('ses_') ? id.slice(4, 10) : id.slice(0, 6));
const clock = (iso: string) => new Date(iso).toLocaleTimeString([], { hour12: false });
const isDivider = (e: Entry): e is Divider => 'divider' in e;
const keyOf = (l: Line) => `${l.sid}:${l.seq}`;

/** 75s → "1m 15s", 4000s → "1h 06m". */
function dur(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  if (s < 60) return `${s}s`;
  if (s < 3600) return `${Math.floor(s / 60)}m ${String(s % 60).padStart(2, '0')}s`;
  return `${Math.floor(s / 3600)}h ${String(Math.floor((s % 3600) / 60)).padStart(2, '0')}m`;
}

function toolIcon(name: string): LucideIcon {
  const n = name.toLowerCase();
  if (EDIT_TOOLS.includes(n)) return FilePen;
  if (n === 'read' || n === 'notebookread') return FileText;
  if (n === 'bash' || n === 'shell' || n === 'bashoutput') return SquareTerminal;
  if (n === 'grep' || n === 'glob' || n === 'ls') return Search;
  if (n.startsWith('web')) return Globe;
  if (n === 'todowrite') return ListChecks;
  if (n === 'task' || n === 'agent') return Bot;
  return Wrench;
}

// biome-ignore lint/suspicious/noControlCharactersInRegex: strips terminal escape sequences from tool output
const ANSI = /\u001b\[[0-9;?]*[A-Za-z]|\u001b\][^\u0007]*\u0007/g;

/** Badge, message and colours for one line (palette of the frame-15 log). Terminal colour codes are dropped. */
function present(line: Line): { badge: string; icon: LucideIcon; badgeCls: string; msg: string; cls: string } {
  const l = line.text.includes('\u001b') ? { ...line, text: line.text.replace(ANSI, '') } : line;
  if (l.kind === 'tool') {
    const [name = 'tool', ...rest] = l.text.split(' ');
    const edit = EDIT_TOOLS.includes(name.toLowerCase());
    return {
      badge: name,
      icon: toolIcon(name),
      badgeCls: edit ? 'bg-term-blue/15 text-term-blue' : 'bg-term-bright/[0.07] text-term-ink',
      msg: rest.join(' ') || name,
      cls: edit ? 'text-term-blue' : 'text-term-ink',
    };
  }
  if (l.kind === 'result')
    return {
      badge: 'result',
      icon: Check,
      badgeCls: 'bg-term-green/12 text-term-green',
      msg: l.text,
      cls: 'text-term-green',
    };
  if (l.kind === 'error')
    return { badge: 'error', icon: X, badgeCls: 'bg-term-red/15 text-term-red', msg: l.text, cls: 'text-term-red' };
  if (l.kind === 'stderr')
    return {
      badge: 'stderr',
      icon: CircleAlert,
      badgeCls: 'bg-term-amber/15 text-term-amber',
      msg: l.text,
      cls: 'text-term-amber',
    };
  if (l.kind === 'system')
    return { badge: 'session', icon: TriangleAlert, badgeCls: 'text-term-ink-3', msg: l.text, cls: 'text-term-ink-3' };
  if (l.kind === 'text')
    return {
      badge: 'agent',
      icon: Bot,
      badgeCls: 'bg-term-bright/10 text-term-bright',
      msg: l.text,
      cls: 'text-term-bright',
    };
  return { badge: l.kind, icon: Wrench, badgeCls: 'text-term-ink-3', msg: l.text, cls: 'text-term-ink-2' };
}

const tagLines =
  (sid: string) =>
  (rows: Raw[] | undefined): Line[] =>
    (rows ?? []).map((r) => ({ ...r, sid }));

/** Stable combine for useQueries: re-runs only when a query result changes, so the merge below stays memoised. */
const combineData = (rs: { data?: Raw[] }[]) => rs.map((r) => r.data);

/**
 * The live console of one session: stored lines from `sessions.lines`, new ones from the `sessions.onLine`
 * subscription. With `follow`, a limit handoff switches it to the child session that took over.
 */
export function LiveLog({
  sessionId,
  follow = false,
  height = 520,
  className,
  compact = false,
}: {
  sessionId: string;
  follow?: boolean;
  /** CSS height; null leaves it to `className` (e.g. flex-1 inside a fixed-height column). */
  height?: number | string | null;
  className?: string;
  compact?: boolean;
}) {
  const trpc = useTRPC();
  // The chain of sessions shown: the one asked for, then any handoff children it was followed into.
  const [chain, setChain] = useState<string[]>([sessionId]);
  const [live, setLive] = useState<Record<string, Line[]>>({});
  // A new session from the parent (not one we already followed into) starts a fresh console.
  if (!chain.includes(sessionId)) {
    setChain([sessionId]);
    setLive({});
  }
  const cur = chain[chain.length - 1] ?? sessionId;

  const { data } = useQuery({
    ...trpc.sessions.get.queryOptions({ id: cur }),
    refetchInterval: (q) => (q.state.data?.live ? 2000 : false),
  });
  const { data: models = [] } = useQuery(trpc.routing.models.queryOptions());
  const stored = useQueries({
    queries: chain.map((id) => trpc.sessions.lines.queryOptions({ id })),
    combine: combineData,
  });

  useSubscription(
    trpc.sessions.onLine.subscriptionOptions(
      { id: cur },
      {
        onData: (l) =>
          setLive((prev) => {
            const list = prev[l.sessionId] ?? [];
            if (list.some((p) => p.seq === l.seq)) return prev;
            return { ...prev, [l.sessionId]: [...list.slice(-(MAX_LINES - 1)), { ...l, sid: l.sessionId }] };
          }),
      },
    ),
  );

  // Follow a limit handoff into the newest child that took over.
  const handoff = follow
    ? data?.children.filter((c) => c.lineage === 'handoff').sort((a, b) => b.startedAt.localeCompare(a.startedAt))[0]
    : undefined;
  useEffect(() => {
    if (handoff && data?.session.id === cur && !chain.includes(handoff.id)) setChain((c) => [...c, handoff.id]);
  }, [handoff, data?.session.id, cur, chain]);

  // Stored + streamed lines per session, deduped by seq, in chain order with a divider at each handoff.
  const { entries, total } = useMemo(() => {
    const out: Entry[] = [];
    let n = 0;
    chain.forEach((sid, i) => {
      if (i > 0) out.push({ divider: true, from: chain[i - 1] ?? sid, to: sid });
      const bySeq = new Map<number, Line>();
      for (const l of tagLines(sid)(stored[i])) bySeq.set(l.seq, l);
      for (const l of live[sid] ?? []) if (!bySeq.has(l.seq)) bySeq.set(l.seq, l);
      const sorted = [...bySeq.values()].sort((a, b) => a.seq - b.seq);
      n += sorted.length;
      out.push(...sorted);
    });
    return { entries: out.length > MAX_LINES ? out.slice(-MAX_LINES) : out, total: n };
  }, [chain, stored, live]);

  const [filter, setFilter] = useState<Filter>('all');
  const kinds = FILTERS.find((f) => f[0] === filter)?.[2] as readonly string[] | null | undefined;
  const visible = useMemo(
    () => (kinds ? entries.filter((e) => !isDivider(e) && kinds.includes(e.kind)) : entries),
    [entries, kinds],
  );
  const lines = useMemo(() => entries.filter((e): e is Line => !isDivider(e)), [entries]);
  const counts = useMemo(() => {
    const c: Record<Filter, number> = { all: lines.length, agent: 0, tools: 0, errors: 0 };
    for (const l of lines)
      for (const [id, , ks] of FILTERS) if (ks && (ks as readonly string[]).includes(l.kind)) c[id]++;
    return c;
  }, [lines]);

  // Auto-scroll only while the reader sits at the bottom; otherwise count what arrived meanwhile.
  const boxRef = useRef<HTMLDivElement>(null);
  const stick = useRef(true);
  const [awayAt, setAwayAt] = useState<number | null>(null);
  const s = data?.session;
  const lastLine = lines[lines.length - 1];
  const running = !!s && (s.state === 'running' || s.state === 'starting') && !!data?.live;
  const toBottom = useCallback(() => {
    const el = boxRef.current;
    if (el) el.scrollTop = el.scrollHeight;
    stick.current = true;
    setAwayAt(null);
  }, []);
  const onScroll = () => {
    const el = boxRef.current;
    if (!el) return;
    const atBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 32;
    if (atBottom === stick.current) return;
    stick.current = atBottom;
    setAwayAt(atBottom ? null : total);
  };
  // biome-ignore lint/correctness/useExhaustiveDependencies: re-pin to the bottom when lines arrive or the filter changes
  useLayoutEffect(() => {
    const el = boxRef.current;
    if (el && stick.current) el.scrollTop = el.scrollHeight;
  }, [visible.length, running, cur]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: a new filter starts at the newest line
  useLayoutEffect(() => toBottom(), [filter]);
  const unseen = awayAt === null ? 0 : Math.max(0, total - awayAt);

  const [open, setOpen] = useState<ReadonlySet<string>>(() => new Set());
  const toggle = useCallback(
    (k: string) =>
      setOpen((prev) => {
        const next = new Set(prev);
        if (next.has(k)) next.delete(k);
        else next.add(k);
        return next;
      }),
    [],
  );

  const copy = () => {
    const text = visible
      .map((e) =>
        isDivider(e) ? `--- continued in ${e.to} ---` : `${clock(e.at)} ${present(e).badge.padEnd(8)} ${e.text}`,
      )
      .join('\n');
    navigator.clipboard.writeText(text).then(
      () => toast.success(`Copied ${visible.filter((e) => !isDivider(e)).length} lines`),
      () => toast.error('Could not copy the log'),
    );
  };

  const model = s ? models.find((m) => m.id === s.model) : undefined;
  const tone = s ? (STATE_TONE[s.state] ?? STATE_TONE.ended!) : STATE_TONE.queued!;
  const isLive = !!s && (LIVE.includes(s.state) || !!data?.live);
  const pad = compact ? 'px-3' : 'px-4';

  return (
    <div
      className={cx(
        'relative flex min-h-0 flex-col overflow-hidden rounded-xl bg-code-bg text-term-ink shadow-sm',
        className,
      )}
      style={height == null ? undefined : { height }}
    >
      {/* Status strip */}
      <div
        className={cx(
          'flex shrink-0 flex-wrap items-center gap-x-3 gap-y-1 border-b border-term-bright/[0.08]',
          pad,
          compact ? 'py-2' : 'py-2.5',
        )}
      >
        <span className="flex items-center gap-1.5">
          <span className="relative flex size-2 shrink-0">
            {tone.pulse && isLive && (
              <span className={cx('absolute inline-flex size-full animate-ping rounded-full opacity-60', tone.dot)} />
            )}
            <span className={cx('relative inline-flex size-2 rounded-full', tone.dot)} />
          </span>
          <span className={cx('text-xs font-semibold', tone.text)}>{s ? s.state : 'loading'}</span>
        </span>
        {!compact && <span className="font-mono text-xs text-term-ink">Session {shortId(cur)}</span>}
        {s && (
          <span
            className={cx(
              'truncate text-xs font-medium',
              (model?.provider ?? s.cli) === 'claude' ? 'text-term-claude' : 'text-term-ink-2',
            )}
          >
            {model?.label ?? s.model}
          </span>
        )}
        {chain.length > 1 && (
          <span className="rounded-sm bg-term-blue/15 px-1.5 py-px text-2xs font-medium text-term-blue">
            {chain.length - 1} handoff{chain.length > 2 ? 's' : ''}
          </span>
        )}
        <span className="h-px min-w-2 flex-1" />
        {s && (
          <span className="flex flex-wrap items-center gap-x-3 font-mono text-2xs text-term-ink-3 tabular-nums">
            <Elapsed start={s.startedAt} end={isLive ? null : s.lastEventAt} />
            {!compact && <span>{s.turns} turns</span>}
            <span>{fmtTokens(s.freshTokens)} fresh</span>
            <span className="text-term-ink">${s.costUsd.toFixed(2)}</span>
          </span>
        )}
      </div>

      {/* Toolbar */}
      <div className={cx('flex shrink-0 flex-wrap items-center gap-2 border-b border-term-bright/[0.08] py-1.5', pad)}>
        <div className="flex shrink-0 gap-px rounded-lg bg-term-bright/[0.06] p-[2px]">
          {FILTERS.map(([id, label]) => (
            <button
              key={id}
              type="button"
              onClick={() => setFilter(id)}
              className={cx(
                'flex items-center gap-1 whitespace-nowrap rounded-md px-2 py-[3px] text-xs font-medium',
                filter === id ? 'bg-term-bright/[0.14] text-term-bright' : 'text-term-ink-3 hover:text-term-ink',
              )}
            >
              {label}
              <span
                className={cx(
                  'font-mono text-2xs',
                  id === 'errors' && counts.errors > 0 ? 'text-term-red' : 'text-term-faint',
                )}
              >
                {counts[id]}
              </span>
            </button>
          ))}
        </div>
        <span className="h-px min-w-2 flex-1" />
        <span className="font-mono text-2xs text-term-faint">
          {s ? (s.cli === 'claude' ? 'stream-json' : 'exec --json') : ''} · {lines.length} lines
        </span>
        <button
          type="button"
          onClick={copy}
          disabled={visible.length === 0}
          title="Copy the visible log"
          aria-label="Copy log"
          className="inline-flex size-6 items-center justify-center rounded-md text-term-ink-3 hover:bg-term-bright/[0.08] hover:text-term-bright disabled:opacity-40"
        >
          <Copy size={13} />
        </button>
      </div>

      {/* Lines */}
      <div
        ref={boxRef}
        onScroll={onScroll}
        className={cx(
          'min-h-0 flex-1 overflow-y-auto font-mono text-xs leading-[18px] [scrollbar-color:color-mix(in_srgb,var(--color-term-bright)_18%,transparent)_transparent]',
          pad,
          compact ? 'py-2' : 'py-3',
        )}
      >
        {visible.length === 0 ? (
          <div className="flex h-full min-h-[60px] items-center justify-center text-term-faint">
            {filter !== 'all' && lines.length > 0
              ? 'Nothing of this kind yet'
              : isLive
                ? 'Waiting for the first line…'
                : 'No output yet'}
          </div>
        ) : (
          <LogLines entries={visible} open={open} onToggle={toggle} compact={compact} />
        )}
      </div>
      {running && <Activity since={lastLine?.at ?? s?.startedAt ?? null} pad={pad} />}

      {unseen > 0 || awayAt !== null ? (
        <button
          type="button"
          onClick={toBottom}
          className={cx(
            'absolute left-1/2',
            running ? 'bottom-11' : 'bottom-3',
            'z-10 inline-flex -translate-x-1/2 items-center gap-1.5 rounded-full border border-term-bright/15 bg-term-raised px-3 py-1 text-xs font-medium text-term-bright shadow-pop hover:bg-term-raised-2',
          )}
        >
          <ArrowDown size={12} /> Jump to latest{unseen > 0 ? ` (${unseen} new)` : ''}
        </button>
      ) : null}
    </div>
  );
}

/** The rendered lines; memoised so the ticking header and the "thinking" row don't re-render 2000 rows. */
const LogLines = memo(function LogLines({
  entries,
  open,
  onToggle,
  compact,
}: {
  entries: Entry[];
  open: ReadonlySet<string>;
  onToggle: (key: string) => void;
  compact: boolean;
}) {
  return (
    <div className="flex flex-col gap-[3px]">
      {entries.map((e) =>
        isDivider(e) ? (
          <div key={`div:${e.to}`} className="flex items-center gap-2 py-1.5 font-sans text-2xs text-term-blue">
            <span className="h-px flex-1 bg-term-blue/25" />
            <span>
              limit handoff · continued in <span className="font-mono font-semibold">{shortId(e.to)}</span>
            </span>
            <span className="h-px flex-1 bg-term-blue/25" />
          </div>
        ) : (
          <LogLine key={keyOf(e)} line={e} expanded={open.has(keyOf(e))} onToggle={onToggle} compact={compact} />
        ),
      )}
    </div>
  );
});

const COLLAPSE_AT = 3;

function LogLine({
  line,
  expanded,
  onToggle,
  compact,
}: {
  line: Line;
  expanded: boolean;
  onToggle: (key: string) => void;
  compact: boolean;
}) {
  const v = present(line);
  const Icon = v.icon;
  const prose = line.kind === 'text';
  const rows = v.msg.split('\n');
  const long = !prose && rows.length > COLLAPSE_AT + 1;
  const shown = long && !expanded ? rows.slice(0, COLLAPSE_AT).join('\n') : v.msg;
  return (
    <div
      data-log-line
      className={cx(
        'group flex items-start gap-2.5 rounded-md px-1.5 py-[3px] hover:bg-term-bright/[0.035]',
        prose && 'my-1 bg-term-bright/[0.03] py-1.5',
      )}
    >
      <span className={cx('shrink-0 text-term-faint tabular-nums', compact ? 'w-[56px]' : 'w-[62px]')}>
        {clock(line.at)}
      </span>
      <span
        className={cx(
          'mt-px inline-flex h-[16px] shrink-0 items-center gap-1 rounded-sm px-1 font-sans text-2xs font-semibold',
          compact ? 'w-[74px]' : 'w-[84px]',
          v.badgeCls,
        )}
        title={v.badge}
      >
        <Icon size={10} className="shrink-0" />
        <span className="truncate">{v.badge}</span>
      </span>
      <div className="min-w-0 flex-1">
        <div
          className={cx(
            'whitespace-pre-wrap break-words',
            prose ? 'font-sans text-[13px] leading-[19px]' : undefined,
            v.cls,
          )}
        >
          {prose ? (
            // Agent replies are markdown: render it (no raw HTML) instead of showing ** and backticks.
            <div className="whitespace-normal [&_p]:my-0">
              <MarkdownView body={shown} resolve={() => null} onOpen={() => {}} />
            </div>
          ) : (
            shown
          )}
        </div>
        {long && (
          <button
            type="button"
            onClick={() => onToggle(keyOf(line))}
            className="mt-0.5 font-sans text-2xs font-medium text-term-ink-3 hover:text-term-bright"
          >
            {expanded ? 'show less' : `show ${rows.length - COLLAPSE_AT} more lines`}
          </button>
        )}
      </div>
    </div>
  );
}

/** Ticking elapsed time; `end` null means still running. */
function Elapsed({ start, end }: { start: string; end: string | null }) {
  const now = useTick(end ? 0 : 1000);
  return <span>{dur((end ? Date.parse(end) : now) - Date.parse(start))}</span>;
}

/**
 * Footer while the session runs: "receiving" while lines flow, "thinking…" once nothing arrived for ~3s.
 * Always the same height, so the log above doesn't jump when it switches.
 */
function Activity({ since, pad }: { since: string | null; pad: string }) {
  const now = useTick(1000);
  const idle = since ? now - Date.parse(since) : 0;
  const thinking = idle >= 3000;
  return (
    <div
      className={cx(
        'flex h-8 shrink-0 items-center gap-2.5 border-t border-term-bright/[0.08] font-sans text-xs text-term-ink-3',
        pad,
      )}
    >
      {thinking ? (
        <>
          <span className="flex gap-1">
            {[0, 150, 300].map((d) => (
              <span
                key={d}
                className="size-1.5 animate-bounce rounded-full bg-term-green"
                style={{ animationDelay: `${d}ms` }}
              />
            ))}
          </span>
          <span className="text-term-ink-2">thinking…</span>
          <span className="font-mono text-2xs text-term-faint">{dur(idle)} since the last event</span>
        </>
      ) : (
        <>
          <span className="size-1.5 animate-pulse rounded-full bg-term-green" />
          <span>receiving</span>
        </>
      )}
    </div>
  );
}

function useTick(ms: number) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!ms) return;
    const t = setInterval(() => setNow(Date.now()), ms);
    return () => clearInterval(t);
  }, [ms]);
  return now;
}
