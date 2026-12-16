import { useQuery } from '@tanstack/react-query';
import { useSubscription } from '@trpc/tanstack-react-query';
import { ArrowDown, Copy, FilePen, FileText, Loader, SquareTerminal } from 'lucide-react';
import { Fragment, useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { toast } from 'sonner';
import { cx } from '../lib/format';
import { ansiSpans, fileTouches, type LogLine, type ShellRun, shellRuns } from '../lib/sessionLog';
import { useTRPC } from '../lib/trpc';
import { LIVE_STATES, tildePath, useNow } from './SessionDetail';

/** Stored lines of one session plus the ones streamed since, deduped by seq. */
export function useSessionLines(id: string): LogLine[] {
  const trpc = useTRPC();
  const { data: stored } = useQuery(trpc.sessions.lines.queryOptions({ id }));
  const [live, setLive] = useState<LogLine[]>([]);
  useSubscription(
    trpc.sessions.onLine.subscriptionOptions(
      { id },
      {
        onData: (l) =>
          setLive((prev) =>
            prev.some((p) => p.seq === l.seq)
              ? prev
              : [...prev.slice(-1999), { seq: l.seq, kind: l.kind, text: l.text, at: l.at }],
          ),
      },
    ),
  );
  return useMemo(() => {
    const bySeq = new Map<number, LogLine>();
    for (const l of stored ?? []) bySeq.set(l.seq, l);
    for (const l of live) if (!bySeq.has(l.seq)) bySeq.set(l.seq, l);
    return [...bySeq.values()].sort((a, b) => a.seq - b.seq);
  }, [stored, live]);
}

/** Keeps a scroll box pinned to the bottom while the reader is there; counts what arrives while they are not. */
function useFollow(count: number) {
  const boxRef = useRef<HTMLDivElement>(null);
  const stick = useRef(true);
  const [awayAt, setAwayAt] = useState<number | null>(null);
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
    setAwayAt(atBottom ? null : count);
  };
  // biome-ignore lint/correctness/useExhaustiveDependencies: re-pin when new output arrives
  useLayoutEffect(() => {
    const el = boxRef.current;
    if (el && stick.current) el.scrollTop = el.scrollHeight;
  }, [count]);
  const unseen = awayAt === null ? 0 : Math.max(0, count - awayAt);
  return { boxRef, onScroll, toBottom, away: awayAt !== null, unseen };
}

const dur = (ms: number) => {
  const s = Math.max(0, ms / 1000);
  if (s < 1) return `${Math.round(ms)}ms`;
  if (s < 60) return `${s.toFixed(s < 10 ? 1 : 0)}s`;
  return `${Math.floor(s / 60)}m ${String(Math.floor(s % 60)).padStart(2, '0')}s`;
};
const clock = (iso: string) => new Date(iso).toLocaleTimeString([], { hour12: false });

function Ansi({ text }: { text: string }) {
  const spans = useMemo(() => ansiSpans(text), [text]);
  return (
    <>
      {spans.map((s, i) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: spans of one immutable string
        <span key={i} className={s.cls}>
          {s.text}
        </span>
      ))}
    </>
  );
}

/**
 * Read-only terminal of a session: every shell command the agent ran (Claude Bash, Codex command executions) as a
 * prompt line in the session's worktree, its output (as much as the stream keeps), exit chip and duration.
 */
export function SessionTerminal({
  session: s,
  live,
}: {
  session: { id: string; cli: string; cwd: string; state: string };
  live: boolean;
}) {
  const lines = useSessionLines(s.id);
  const runs = useMemo(() => shellRuns(lines, s.cli), [lines, s.cli]);
  const outCount = runs.reduce((n, r) => n + 1 + (r.output === null ? 0 : 1), 0);
  const { boxRef, onScroll, toBottom, away, unseen } = useFollow(outCount);
  const working = live || LIVE_STATES.includes(s.state);
  const cwd = tildePath(s.cwd);
  const prompt = cwd.split('/').filter(Boolean).slice(-2).join('/') || cwd;

  const copy = () => {
    const text = runs.map((r) => `$ ${r.command}${r.output ? `\n${r.output}` : ''}`).join('\n');
    navigator.clipboard.writeText(text).then(
      () => toast.success(`Copied ${runs.length} command${runs.length === 1 ? '' : 's'}`),
      () => toast.error('Could not copy the terminal'),
    );
  };

  return (
    <div
      data-testid="session-terminal"
      className="relative flex h-full min-h-0 flex-col overflow-hidden rounded-xl bg-code-bg text-term-ink shadow-sm"
    >
      <div className="flex shrink-0 items-center gap-3 border-b border-term-bright/[0.08] px-4 py-2.5">
        <span className="flex gap-1.5" aria-hidden>
          <span className="size-2.5 rounded-full bg-term-red/80" />
          <span className="size-2.5 rounded-full bg-term-amber/80" />
          <span className="size-2.5 rounded-full bg-term-green/80" />
        </span>
        <SquareTerminal size={13} className="text-term-ink-3" />
        <span className="truncate font-mono text-xs text-term-ink" title={s.cwd}>
          {cwd}
        </span>
        <span className="rounded-sm bg-term-bright/[0.07] px-1.5 py-px text-2xs font-medium text-term-ink-3">
          read-only
        </span>
        <span className="h-px min-w-2 flex-1" />
        <span className="font-mono text-2xs text-term-faint">
          {runs.length} command{runs.length === 1 ? '' : 's'} · {s.cli === 'claude' ? 'Bash tool' : 'exec'}
        </span>
        <button
          type="button"
          onClick={copy}
          disabled={runs.length === 0}
          title="Copy the commands and their output"
          aria-label="Copy terminal"
          className="inline-flex size-6 items-center justify-center rounded-md text-term-ink-3 hover:bg-term-bright/[0.08] hover:text-term-bright disabled:opacity-40"
        >
          <Copy size={13} />
        </button>
      </div>
      <div
        ref={boxRef}
        onScroll={onScroll}
        className="min-h-0 flex-1 overflow-y-auto px-4 py-3 font-mono text-[12.5px] leading-[19px] [scrollbar-color:color-mix(in_srgb,var(--color-term-bright)_18%,transparent)_transparent]"
      >
        {runs.length === 0 ? (
          <div className="flex h-full min-h-[60px] items-center justify-center text-term-faint">
            {working
              ? 'No shell commands yet. They appear here as the agent runs them.'
              : 'This session ran no shell commands.'}
          </div>
        ) : (
          runs.map((r) => <Run key={r.seq} run={r} prompt={prompt} working={working} />)
        )}
        {working && runs.length > 0 && runs[runs.length - 1]?.output !== null && (
          <div className="flex items-center gap-2 pt-1">
            <span className="text-term-green">{prompt}</span>
            <span className="text-term-blue">$</span>
            <span className="inline-block h-[15px] w-[7px] animate-pulse bg-term-ink/70" />
          </div>
        )}
      </div>
      {away && (
        <button
          type="button"
          onClick={toBottom}
          className="absolute bottom-3 left-1/2 z-10 inline-flex -translate-x-1/2 items-center gap-1.5 rounded-full border border-term-bright/15 bg-term-raised px-3 py-1 text-xs font-medium text-term-bright shadow-pop hover:bg-term-raised-2"
        >
          <ArrowDown size={12} /> Jump to latest{unseen > 0 ? ` (${unseen} new)` : ''}
        </button>
      )}
    </div>
  );
}

function Run({ run: r, prompt, working }: { run: ShellRun; prompt: string; working: boolean }) {
  const now = useNow(r.endedAt || !working ? 3_600_000 : 1000);
  const running = r.output === null;
  const took = Date.parse(r.endedAt ?? new Date(now).toISOString()) - Date.parse(r.startedAt);
  const chip = running
    ? working
      ? { text: 'running', cls: 'bg-term-green/12 text-term-green' }
      : { text: 'no result', cls: 'bg-term-bright/[0.07] text-term-ink-3' }
    : r.ok
      ? { text: r.exit === null ? 'ok' : `exit ${r.exit}`, cls: 'bg-term-green/12 text-term-green' }
      : { text: r.exit === null ? 'failed' : `exit ${r.exit}`, cls: 'bg-term-red/15 text-term-red' };
  return (
    <div data-terminal-run className="group mb-2.5">
      <div className="flex items-start gap-2">
        <span className="shrink-0 text-term-green">{prompt}</span>
        <span className="shrink-0 text-term-blue">$</span>
        <span className="min-w-0 flex-1 whitespace-pre-wrap break-words text-term-bright">{r.command}</span>
        <span className="flex shrink-0 items-center gap-2 pt-px font-sans text-2xs">
          <span className={cx('inline-flex items-center gap-1 rounded-sm px-1.5 py-px font-semibold', chip.cls)}>
            {running && working && <Loader size={10} className="animate-spin" />}
            {chip.text}
          </span>
          {(!running || working) && <span className="font-mono text-term-ink-3 tabular-nums">{dur(took)}</span>}
          <span className="font-mono text-term-faint tabular-nums">{clock(r.startedAt)}</span>
        </span>
      </div>
      {r.output !== null && r.output.trim() !== '' && (
        <div
          className={cx(
            'mt-0.5 whitespace-pre-wrap break-words pl-4 text-term-ink-2',
            r.ok === false && 'text-term-red-2',
          )}
        >
          <Ansi text={r.output} />
          {r.output.endsWith('…') && (
            <span className="ml-2 font-sans text-2xs text-term-faint">trimmed by the stream log</span>
          )}
        </div>
      )}
    </div>
  );
}

/** Files the session read or wrote, each opening the app's Workspace tab on that file. */
export function SessionFiles({ session: s }: { session: { id: string; appId: string | null; cwd: string } }) {
  const lines = useSessionLines(s.id);
  const files = useMemo(() => fileTouches(lines, s.cwd), [lines, s.cwd]);
  const wrote = files.filter((f) => f.kind === 'wrote');
  const read = files.filter((f) => f.kind === 'read');
  const group = (title: string, list: typeof files) =>
    list.length === 0 ? null : (
      <Fragment key={title}>
        <div className="sticky top-0 z-[1] flex items-center gap-2 border-b border-border bg-bg px-4 py-2 text-xs font-medium text-ink-3">
          <span className="flex-1">{title}</span>
          <span className="font-mono">{list.length}</span>
        </div>
        {list.map((f) => {
          const Icon = f.kind === 'wrote' ? FilePen : FileText;
          const body = (
            <>
              <Icon size={14} className={cx('shrink-0', f.kind === 'wrote' ? 'text-plan' : 'text-ink-3')} />
              <span className="min-w-0 flex-1 truncate font-mono text-xs text-ink">{f.path}</span>
              {f.times > 1 && <span className="shrink-0 font-mono text-2xs text-ink-3">×{f.times}</span>}
              <span className="w-[64px] shrink-0 text-right font-mono text-2xs text-ink-3">{clock(f.lastAt)}</span>
            </>
          );
          const cls = 'flex items-center gap-2.5 border-b border-border px-4 py-[9px] last:border-b-0';
          return s.appId && !f.path.startsWith('/') ? (
            <a
              key={f.path}
              href={`#/apps/${s.appId}/workspace?file=${encodeURIComponent(f.path)}`}
              title={`Open ${f.path} in the Workspace`}
              className={cx(cls, 'no-underline hover:bg-hover')}
            >
              {body}
            </a>
          ) : (
            <div key={f.path} className={cls} title={f.path}>
              {body}
            </div>
          );
        })}
      </Fragment>
    );
  return (
    <div
      data-testid="session-files"
      className="flex h-full min-h-0 flex-col overflow-hidden rounded-xl border border-border bg-surface"
    >
      {files.length === 0 ? (
        <div className="flex flex-1 items-center justify-center px-4 text-sm text-ink-3">
          No files read or written yet.
        </div>
      ) : (
        <div className="min-h-0 flex-1 overflow-y-auto">
          {group('Written', wrote)}
          {group('Read', read)}
        </div>
      )}
    </div>
  );
}
