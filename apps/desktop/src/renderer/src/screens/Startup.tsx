import type { VerifyEvent, VerifyGroup, VerifyResult } from '@shipwright/machine';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate } from '@tanstack/react-router';
import { useSubscription } from '@trpc/tanstack-react-query';
import { ChevronRight, CircleCheck, CircleX, Loader2, Lock, Minus, RefreshCw, TriangleAlert } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { toast } from 'sonner';
import { Avatar, Button, Panel, Switch } from '../components/ui';
import { cx } from '../lib/format';
import { useTRPC } from '../lib/trpc';
import { PhasesPanel } from './FirstRun';

type Line =
  | { type: 'group'; key: string; group: VerifyGroup }
  | { type: 'checking'; key: string; id: string; text: string }
  | ({ type: 'result'; key: string; ms: number } & VerifyResult);

const GLYPH: Record<string, { ch: string; cls: string }> = {
  ok: { ch: '✓', cls: 'text-qa' },
  warn: { ch: '!', cls: 'text-research' },
  fail: { ch: '✗', cls: 'text-dev' },
  skip: { ch: '–', cls: 'text-ink-3' },
};

/** Streams one run of the startup check; remounted (new key) to re-run. Unmounting aborts it. */
function Run({ onEvent }: { onEvent: (e: VerifyEvent) => void }) {
  const trpc = useTRPC();
  useSubscription(trpc.startup.run.subscriptionOptions(undefined, { onData: (e) => onEvent(e as VerifyEvent) }));
  return null;
}

/**
 * Startup verification: every provider CLI, plan login, device tool and system check, printed terminal-style
 * as each one runs. Skippable at any time; a clean run continues on its own. Opens once per launch while
 * "Check at startup" is on (Settings, or the switch here).
 */
export function Startup() {
  const trpc = useTRPC();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const state = useQuery(trpc.startup.state.queryOptions());
  const configure = useMutation(
    trpc.startup.configure.mutationOptions({
      onSuccess: () => void qc.invalidateQueries({ queryKey: trpc.startup.state.queryKey() }),
      onError: (e) => toast.error(e.message),
    }),
  );
  const fix = useMutation(
    trpc.machine.fix.mutationOptions({
      onSuccess: () => {
        toast.success('PATH fixed from your login shell');
        setRun((r) => r + 1);
      },
    }),
  );
  const seen = useMutation(trpc.startup.seen.mutationOptions());
  const [run, setRun] = useState(1);
  const [lines, setLines] = useState<Line[]>([]);
  const [total, setTotal] = useState(0);
  const [done, setDone] = useState<Extract<VerifyEvent, { type: 'done' }> | null>(null);
  const [auto, setAuto] = useState<number | null>(null);
  const [showLog, setShowLog] = useState(false);
  const end = useRef<HTMLDivElement>(null);

  // biome-ignore lint/correctness/useExhaustiveDependencies: mark the check seen once on open
  useEffect(() => {
    seen.mutate();
  }, []);
  // biome-ignore lint/correctness/useExhaustiveDependencies: a new run clears the terminal
  useEffect(() => {
    setLines([]);
    setDone(null);
    setAuto(null);
  }, [run]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: follow the newest line
  useEffect(() => {
    end.current?.scrollIntoView({ block: 'nearest' });
  }, [lines.length]);
  // A clean run carries on to Home by itself after a short countdown.
  useEffect(() => {
    if (auto === null) return;
    if (auto <= 0) {
      void navigate({ to: '/' });
      return;
    }
    const t = setTimeout(() => setAuto((a) => (a === null ? null : a - 1)), 1000);
    return () => clearTimeout(t);
  }, [auto, navigate]);

  const onEvent = (e: VerifyEvent) => {
    if (e.type === 'plan') {
      setTotal(e.steps.length);
      return;
    }
    if (e.type === 'done') {
      setDone(e);
      if (!e.fail && !e.warn) setAuto(3);
      return;
    }
    setLines((ls) => {
      const out = [...ls];
      if (e.type === 'checking') {
        out.push({ type: 'checking', key: `c${e.id}`, id: e.id, text: e.text });
        return out;
      }
      const i = out.findIndex((l) => l.type === 'checking' && l.id === e.id);
      if (i >= 0) out.splice(i, 1);
      const lastGroup = [...out].reverse().find((l) => l.type === 'group') as
        | Extract<Line, { type: 'group' }>
        | undefined;
      if (lastGroup?.group !== e.group) out.push({ type: 'group', key: `g${e.group}`, group: e.group });
      out.push({ ...e, type: 'result', key: `r${e.id}` });
      return out;
    });
  };

  const skipped = state.data?.skipped ?? [];
  const toggleSkip = (id: string) =>
    configure.mutate({ skipped: skipped.includes(id) ? skipped.filter((s) => s !== id) : [...skipped, id] });
  const results = lines.filter((l): l is Extract<Line, { type: 'result' }> => l.type === 'result');

  const attention = results.filter((r) => r.status === 'warn' || r.status === 'fail').length;
  const checkingNow = lines.filter((l) => l.type === 'checking') as Extract<Line, { type: 'checking' }>[];

  return (
    <div className="flex flex-col gap-6 xl:flex-row xl:items-start" data-testid="startup-check">
      <Run key={run} onEvent={onEvent} />
      <div className="flex min-w-0 flex-1 flex-col gap-5 xl:max-w-[748px]">
        <div className="flex items-center gap-3.5">
          <Avatar team="rivet" size={96} />
          <div className="rounded-[14px_14px_14px_4px] border border-border bg-surface px-[14px] py-[10px]">
            <div className="text-md font-semibold text-ink">Welcome back.</div>
            <div className="text-sm text-ink-2">
              {done
                ? done.fail
                  ? `${done.fail} check${done.fail === 1 ? '' : 's'} need you before agents can run everywhere.`
                  : done.warn
                    ? 'Everything that matters answers. A few things could be better.'
                    : 'Every provider and tool answers. Carrying on.'
                : 'I’m checking every provider, login and tool before we start.'}
            </div>
          </div>
        </div>

        <div className="flex flex-col gap-1.5">
          <div className="text-2xs font-semibold uppercase tracking-[0.6px] text-ink-3">
            Startup check · every launch
          </div>
          <h1 className="m-0 text-2xl font-semibold tracking-[-0.4px] text-ink">
            Every provider and tool, checked before agents run
          </h1>
          <p className="m-0 max-w-[620px] text-md text-ink-2">
            Read-only: versions, sign-ins and device lists. No agent runs and nothing is spent. Fix anything that needs
            you here, or carry on and fix it later in Settings.
          </p>
        </div>

        <Panel>
          <div className="flex items-center gap-2 border-b border-border px-[18px] py-3">
            <span className="text-md font-semibold text-ink">Connections</span>
            <span className="font-mono text-xs text-ink-3" data-testid="startup-progress">
              {done
                ? `${results.length} checked · ${attention} need attention${done.skip ? ` · ${done.skip} skipped` : ''} · ${(done.ms / 1000).toFixed(1)} s`
                : `checking ${results.length}/${total || '…'}`}
            </span>
            <span className="flex-1" />
            <Button onClick={() => setRun((r) => r + 1)} disabled={!done}>
              <RefreshCw size={14} className={cx(!done && 'animate-spin')} /> Re-check
            </Button>
          </div>
          <div className="flex flex-col" data-testid="startup-rows">
            {results.map((r) => (
              <ConnectorRow
                key={r.key}
                r={r}
                skipped={skipped.includes(r.id)}
                onSkip={() => toggleSkip(r.id)}
                onFixPath={() => fix.mutate({ id: 'fix-path' })}
              />
            ))}
            {checkingNow.map((c) => (
              <div
                key={c.key}
                className="flex items-center gap-3 border-t border-border px-[18px] py-3 first:border-t-0"
              >
                <Loader2 size={16} className="shrink-0 animate-spin text-ink-3" />
                <span className="font-mono text-xs text-ink-3">{c.text}…</span>
              </div>
            ))}
          </div>
          <details
            className="group border-t border-border"
            open={showLog}
            onToggle={(e) => setShowLog(e.currentTarget.open)}
          >
            <summary className="flex cursor-pointer list-none items-center gap-1.5 px-[18px] py-2 text-xs text-ink-3 hover:text-ink">
              <ChevronRight size={12} className="transition-transform group-open:rotate-90" />
              Connection log
            </summary>
            <div
              className="code-surface flex max-h-[320px] flex-col overflow-y-auto px-[18px] py-3 text-xs leading-[20px]"
              role="log"
              aria-live="polite"
              data-testid="startup-terminal"
            >
              <div className="text-ink-3">$ shipwright verify</div>
              {lines.map((l) =>
                l.type === 'group' ? (
                  <div key={l.key} className="mt-1.5 text-ink-3">
                    ── {l.group}
                  </div>
                ) : l.type === 'checking' ? (
                  <div key={l.key} className="flex gap-2 text-ink-3">
                    <span className="w-3 animate-pulse">›</span>
                    <span>{l.text}…</span>
                  </div>
                ) : (
                  <div key={l.key} className="flex gap-2" data-testid={`startup-line-${l.id}`}>
                    <span className={cx('w-3 shrink-0 font-semibold', GLYPH[l.status]!.cls)}>
                      {GLYPH[l.status]!.ch}
                    </span>
                    <span className={cx('min-w-0 flex-1', l.status === 'skip' && 'text-ink-3')}>{l.line}</span>
                    <span className="shrink-0 text-ink-3">{l.status === 'skip' ? '' : `${l.ms} ms`}</span>
                  </div>
                ),
              )}
              {done && (
                <div className="mt-1.5">
                  <span className={done.fail ? 'text-dev' : done.warn ? 'text-research' : 'text-qa'}>●</span> done in{' '}
                  {(done.ms / 1000).toFixed(1)} s · {done.ok} ok · {done.warn} warn · {done.fail} fail
                </div>
              )}
              <div ref={end} />
            </div>
          </details>
        </Panel>

        <div className="flex flex-wrap items-center gap-3">
          <Lock size={13} className="shrink-0 text-ink-3" />
          <span className="min-w-0 flex-1 text-xs text-ink-3">
            Keys go to the OS keychain. Agents only ever see variable names. Live health in{' '}
            <Link to="/settings/providers" className="text-plan no-underline hover:underline">
              Settings › Providers
            </Link>
            ; Supabase, GitHub, Docker and store accounts in{' '}
            <Link to="/settings/connections" className="text-plan no-underline hover:underline">
              Settings › Connections
            </Link>
            .
          </span>
          <div className="flex items-center gap-2 text-sm text-ink-2">
            <Switch
              checked={state.data?.enabled ?? true}
              onChange={(v) => configure.mutate({ enabled: v })}
              label="Check at startup"
            />
            Check at startup
          </div>
          <Button size="md" onClick={() => void navigate({ to: '/' })}>
            Skip for now
          </Button>
          <Button kind="primary" size="md" onClick={() => void navigate({ to: '/' })} disabled={!done}>
            {done && auto !== null ? `Continue (${auto})` : 'Continue'}
          </Button>
        </div>
      </div>
      <PhasesPanel />
    </div>
  );
}

/** What each check is for, in the words of the first-run screen. */
const PURPOSE: [RegExp, string][] = [
  [/^claude$/, 'Lane 1 · agents for planning, design, build, review'],
  [/^codex$/, 'Lane 1 · analyst B, test code, device runs'],
  [/^(gemini|opencode|copilot|kimi|ollama|qwen)/, 'Extra provider · used when a connector is set up'],
  [/^login:/, 'Plan login · routed by Rivet with fallbacks'],
  [/^adb$/, 'Device lab · QA device runs'],
  [/^flutter$/, 'Build · format, analyze, test scripts'],
  [/^pencil$/, 'Design · screens and QA flow review'],
  [/^codegraph$/, 'Every role · code map instead of file dumps'],
  [/^rtk$/, 'Token saver · compact command output'],
  [/^git$/, 'Build · worktree per module, merges'],
  [/^keychain$/, 'Secrets · API keys never leave the OS store'],
  [/^disk$/, 'Worktrees, builds and logs'],
];
const purposeOf = (id: string) => PURPOSE.find(([re]) => re.test(id))?.[1] ?? '';

const ICON = {
  ok: <CircleCheck size={18} className="shrink-0 text-qa" />,
  warn: <TriangleAlert size={18} className="shrink-0 text-research" />,
  fail: <CircleX size={18} className="shrink-0 text-dev" />,
  skip: <Minus size={18} className="shrink-0 text-ink-3" />,
} as const;

/** One connector, as a row of the first-run "Tools" card: status, name and detail, what it's for, its fix. */
function ConnectorRow({
  r,
  skipped,
  onSkip,
  onFixPath,
}: {
  r: Extract<Line, { type: 'result' }>;
  skipped: boolean;
  onSkip: () => void;
  onFixPath: () => void;
}) {
  // "claude 2.1.341 · signed in as Max" → detail after the tool's own name.
  // "claude 2.1.341 · signed in as Max" → "2.1.341 · signed in as Max": the row's name already says which tool.
  const detail = r.line.startsWith(r.label)
    ? r.line.slice(r.label.length).replace(/^\s*·?\s*/, '')
    : r.line.replace(/^(claude login|pencil MCP|[a-z][\w.-]*)\s+(·\s+)?/, '');
  const a = r.action;
  return (
    <div
      className={cx(
        'group flex items-center gap-3 border-t border-border px-[18px] py-3 first:border-t-0',
        r.status === 'fail' && 'bg-dev-tint',
      )}
      data-testid={`startup-row-${r.id}`}
    >
      {ICON[r.status]}
      <div className="flex w-[230px] min-w-0 shrink-0 flex-col gap-0.5">
        <span className={cx('truncate text-md font-semibold', r.status === 'skip' ? 'text-ink-3' : 'text-ink')}>
          {r.label}
        </span>
        <span
          className={cx(
            'line-clamp-2 font-mono text-xs',
            r.status === 'warn' ? 'text-research' : r.status === 'fail' ? 'text-dev' : 'text-ink-3',
          )}
          title={r.line}
        >
          {detail || (r.status === 'skip' ? 'skipped' : '')}
        </span>
      </div>
      <span className="min-w-0 flex-1 text-sm text-ink-2">{purposeOf(r.id)}</span>
      <button
        type="button"
        className="shrink-0 text-xs text-ink-3 opacity-0 hover:text-ink focus:opacity-100 group-hover:opacity-100"
        onClick={onSkip}
      >
        {skipped ? 'check again' : 'skip next time'}
      </button>
      {a?.kind === 'fix-path' && <Button onClick={onFixPath}>Fix PATH</Button>}
      {a?.kind === 'sign-in' && (
        <Link to="/settings/accounts" className="no-underline">
          <Button>Sign in</Button>
        </Link>
      )}
      {(a?.kind === 'install' || a?.kind === 'open') && a.cmd && (
        <Button
          kind={r.status === 'fail' ? 'primary' : undefined}
          onClick={() => {
            void navigator.clipboard.writeText(a.cmd!);
            toast.success('Install command copied');
          }}
        >
          {r.status === 'fail' ? 'Install' : 'Copy install'}
        </Button>
      )}
    </div>
  );
}
