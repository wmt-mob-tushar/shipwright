import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Check, ChevronDown, CornerDownRight, FileText, FolderOpen } from 'lucide-react';
import type { ReactNode } from 'react';
import { useEffect, useRef, useState } from 'react';
import { toast } from 'sonner';
import { cx } from '../lib/format';
import { useTRPC } from '../lib/trpc';
import { MarkdownView } from '../screens/app/documents/markdown';
import { Button, Eyebrow } from './ui';

export const LIVE_STATES = ['queued', 'starting', 'running', 'pausing'];
export const DONE_STATES = ['ended', 'stopped', 'failed'];
export const RESUMABLE = ['paused', 'waiting', 'interrupted', 'stopped', 'failed', 'ended'];

/** Claude's default prompt-cache lifetime: a resume inside this window reads the cached prefix. */
const CACHE_TTL_MS = 5 * 60_000;

/** Model label colour: Claude models in the Claude glyph brown, Codex in ink. */
export const modelTone = (provider: string | undefined) => (provider === 'claude' ? 'text-claude' : 'text-ink-2');

export function useSessionActions() {
  const trpc = useTRPC();
  const qc = useQueryClient();
  const inv = () => void qc.invalidateQueries({ queryKey: trpc.sessions.pathKey() });
  const onError = (e: { message: string }) => toast.error(e.message);
  const ok =
    (msg: string, kind: 'info' | 'success' = 'info') =>
    () => {
      inv();
      if (kind === 'success') toast.success(msg);
      else toast(msg);
    };
  return {
    pause: useMutation(
      trpc.sessions.pause.mutationOptions({ onSuccess: ok('Pausing after the current step'), onError }),
    ),
    resume: useMutation(trpc.sessions.resume.mutationOptions({ onSuccess: ok('Resumed', 'success'), onError })),
    fork: useMutation(
      trpc.sessions.fork.mutationOptions({
        onSuccess: (s) => {
          inv();
          toast.success(`Forked into ${s.id}`);
        },
        onError,
      }),
    ),
    switchModel: useMutation(
      trpc.sessions.switchModel.mutationOptions({
        onSuccess: (s) => {
          inv();
          toast.success(
            s.state === 'pausing'
              ? 'Switching model after the current step'
              : 'Continuing this session on the new model',
          );
        },
        onError,
      }),
    ),
    stop: useMutation(trpc.sessions.stop.mutationOptions({ onSuccess: ok('Stopped'), onError })),
    open: useMutation(trpc.shell.openPath.mutationOptions({ onError })),
  };
}

/** A clock that re-renders every `ms` (cache countdowns, elapsed times). */
export function useNow(ms = 1000) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), ms);
    return () => clearInterval(t);
  }, [ms]);
  return now;
}

/** Prompt-cache state of a Claude session, from the time of its last event. Codex manages its own cache. */
export function cacheInfo(
  s: { cli: string; lastEventAt: string },
  now: number,
): { warm: boolean; left: string } | null {
  if (s.cli !== 'claude') return null;
  const ms = CACHE_TTL_MS - (now - Date.parse(s.lastEventAt));
  if (ms <= 0) return { warm: false, left: '0:00' };
  const sec = Math.floor(ms / 1000);
  return { warm: true, left: `${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, '0')}` };
}

export const shortId = (id: string) => (id.startsWith('ses_') ? id.slice(4, 10) : id.slice(0, 6));
export const tildePath = (p: string) => p.replace(/^\/(home|Users)\/[^/]+/, '~');
export const hhmm = (iso: string) => new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });

/** Small floating menu under a trigger. Wrap trigger + menu in a `relative` element. */
export function Popover({
  open,
  onClose,
  children,
  className,
}: {
  open: boolean;
  onClose: () => void;
  children: ReactNode;
  className?: string;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const close = useRef(onClose);
  close.current = onClose;
  useEffect(() => {
    if (!open) return;
    const down = (e: MouseEvent) => {
      if (!ref.current?.parentElement?.contains(e.target as Node)) close.current();
    };
    const key = (e: KeyboardEvent) => e.key === 'Escape' && close.current();
    document.addEventListener('mousedown', down);
    window.addEventListener('keydown', key);
    return () => {
      document.removeEventListener('mousedown', down);
      window.removeEventListener('keydown', key);
    };
  }, [open]);
  if (!open) return null;
  return (
    <div
      ref={ref}
      className={cx(
        'absolute top-full z-30 mt-1 flex flex-col gap-px rounded-xl border border-border-strong bg-surface p-1.5 shadow-pop',
        className,
      )}
    >
      {children}
    </div>
  );
}

/** Dot + label + tone per session state (lists, tabs, the session header). */
export const SESSION_STATE: Record<string, [label: string, dot: string, tone: string]> = {
  queued: ['Queued', 'bg-ink-3', 'text-ink-3'],
  // One palette with StatePill and the Orchestrator: running is blue (plan), done is green (qa).
  starting: ['Starting', 'bg-plan', 'text-plan'],
  running: ['Running', 'bg-plan', 'text-plan'],
  pausing: ['Pausing', 'bg-research', 'text-research'],
  paused: ['Paused', 'bg-research', 'text-research'],
  waiting: ['Waiting', 'bg-research', 'text-research'],
  blocked: ['Blocked', 'bg-research', 'text-research'],
  interrupted: ['Interrupted', 'bg-research', 'text-research'],
  failed: ['Failed', 'bg-dev', 'text-dev'],
  stopped: ['Stopped', 'bg-ink-3', 'text-ink-3'],
  ended: ['Done', 'bg-qa', 'text-qa'],
};
export const stateOf = (state: string) => SESSION_STATE[state] ?? [state, 'bg-ink-3', 'text-ink-3'];
/** States that pulse: the process is doing something right now. */
export const PULSING = ['starting', 'running', 'pausing'];

/** A state dot that pings while the session works. */
export function StateDot({ state, className }: { state: string; className?: string }) {
  const dot = stateOf(state)[1];
  return (
    <span className={cx('relative flex size-2 shrink-0', className)}>
      {PULSING.includes(state) && (
        <span className={cx('absolute inline-flex size-full animate-ping rounded-full opacity-60', dot)} />
      )}
      <span className={cx('relative inline-flex size-2 rounded-full', dot)} />
    </span>
  );
}

/** "Change model" button and its menu: continues the same session on another model of the same CLI. */
export function ChangeModelMenu({ s }: { s: { id: string; cli: string; model: string; cliSessionId: string | null } }) {
  const trpc = useTRPC();
  const { data: models = [] } = useQuery(trpc.routing.models.queryOptions());
  const act = useSessionActions();
  const [menu, setMenu] = useState(false);
  const claude = models.filter((m) => m.provider === 'claude');
  const codex = models.filter((m) => m.provider === 'codex');
  const priceOf = (m: (typeof models)[number]) =>
    m.price.input || m.price.output ? `$${m.price.input} / $${m.price.output}` : 'plan quota';
  const top = (list: typeof models) => Math.max(0, ...list.map((m) => m.tier));
  const describe = (m: (typeof models)[number], list: typeof models) =>
    [m.id === s.model ? 'current' : m.tier === top(list) ? 'most capable' : null, priceOf(m)]
      .filter(Boolean)
      .join(' · ');
  return (
    <div className="relative">
      <Button onClick={() => setMenu((v) => !v)} disabled={!s.cliSessionId} aria-expanded={menu}>
        <ChevronDown size={14} /> Change model
      </Button>
      <Popover open={menu} onClose={() => setMenu(false)} className="right-0 w-[236px]">
        {(
          [
            ['Claude', claude],
            ['Codex', codex],
          ] as const
        ).map(([group, list]) =>
          list.length === 0 ? null : (
            <div key={group} className="flex flex-col gap-px">
              <Eyebrow className="px-2 pt-1.5 pb-1">{group}</Eyebrow>
              {list.map((m) => {
                const other = m.provider !== s.cli;
                return (
                  <button
                    key={m.id}
                    type="button"
                    disabled={other || m.id === s.model || act.switchModel.isPending}
                    title={
                      other
                        ? `A ${s.cli === 'claude' ? 'Claude' : 'Codex'} transcript can only re-run on its own CLI`
                        : undefined
                    }
                    onClick={() => {
                      setMenu(false);
                      act.switchModel.mutate({ id: s.id, modelId: m.id });
                    }}
                    className="flex items-center gap-2 rounded-md px-2 py-[7px] text-left enabled:hover:bg-sunken disabled:opacity-45"
                  >
                    <span className="flex min-w-0 flex-1 flex-col gap-px">
                      <span className="truncate text-sm font-medium text-ink">{m.label}</span>
                      <span className="truncate text-2xs text-ink-3">{describe(m, list)}</span>
                    </span>
                    {m.id === s.model && <Check size={13} className="shrink-0 text-ink" />}
                  </button>
                );
              })}
            </div>
          ),
        )}
        <div className="mt-1 border-t border-border px-2 pt-2 pb-1 text-2xs leading-[14px] text-ink-3">
          Continues this same session on the new model. A running session switches after its current step; the first
          turn re-reads the conversation at the new model's price. Use Fork for a separate try.
        </div>
      </Popover>
    </div>
  );
}

/**
 * The session view's right rail: facts, lineage (parents, this one, forks and handoffs), the command the adapter ran,
 * the context pack and the result. `onPick` opens another session of the lineage.
 */
export function SessionRail({ id, onPick }: { id: string; onPick: (id: string) => void }) {
  const trpc = useTRPC();
  const { data } = useQuery({ ...trpc.sessions.get.queryOptions({ id }), refetchInterval: 4000 });
  const { data: roles = [] } = useQuery(trpc.routing.roles.queryOptions());
  const { data: models = [] } = useQuery(trpc.routing.models.queryOptions());
  const act = useSessionActions();
  const now = useNow(1000);
  if (!data) return <div className="px-[18px] py-[14px] text-sm text-ink-3">Loading…</div>;

  const s = data.session;
  const role = roles.find((r) => r.role === s.role);
  const model = models.find((m) => m.id === s.model);
  const labelOf = (mid: string) => models.find((m) => m.id === mid)?.label ?? mid;
  const cache = cacheInfo(s, now);
  const acc = data.account;
  const accEnv = acc?.configDir
    ? `${acc.kind === 'codex_login' ? 'CODEX_HOME' : 'CLAUDE_CONFIG_DIR'}=${tildePath(acc.configDir)}`
    : null;
  const hasPack = s.command.includes('.shipwright/context');
  const chain = [
    ...data.lineage.map((x, i) => ({ x, depth: i })),
    { x: s, depth: data.lineage.length },
    ...data.children.map((x) => ({ x, depth: data.lineage.length + 1 })),
  ];
  const facts: [string, ReactNode, boolean?][] = [
    ['Account', [acc?.label ?? s.accountId, accEnv].filter(Boolean).join(' · ')],
    [
      'Model',
      [model?.label ?? s.model, s.effort, role?.fallback ? `fallback ${labelOf(role.fallback)}` : null]
        .filter(Boolean)
        .join(' · '),
    ],
    ['Process', [s.pid && data.live ? `pid ${s.pid}` : 'not running', `started ${hhmm(s.startedAt)}`].join(' · ')],
    ['Worktree', tildePath(s.cwd), true],
    ['Transcript', s.transcriptPath ? tildePath(s.transcriptPath) : '—', !!s.transcriptPath],
    [
      'Cache',
      !cache
        ? 'Codex keeps its own cache'
        : cache.warm
          ? `warm for ${cache.left} · resume now costs ~${model?.price.input ? Math.round((model.price.cacheRead / model.price.input) * 100) : 10}% of a cold start`
          : 'cold · a resume re-reads the context at full price',
    ],
  ];
  const section = 'flex flex-col gap-2 border-b border-border px-[18px] py-3 last:border-b-0';

  return (
    <div className="flex flex-col">
      {s.summary && (
        <div className={section}>
          <Eyebrow>{s.state === 'failed' ? 'Why it stopped' : 'Summary'}</Eyebrow>
          <div
            className={cx(
              'rounded-lg px-[10px] py-2 text-xs leading-[16px]',
              s.state === 'failed' ? 'bg-dev-soft text-dev-ink' : 'bg-bg text-ink-2',
            )}
          >
            <span className="font-semibold text-ink">Result</span>
            <div className="[&_p]:my-0 [&_p]:text-xs">
              <MarkdownView body={s.summary} resolve={() => null} onOpen={() => {}} />
            </div>
          </div>
        </div>
      )}
      <div className={section}>
        <Eyebrow>Session</Eyebrow>
        {facts.map(([k, v, mono]) => (
          <div key={k} className="flex gap-[10px] text-xs">
            <span className="w-[74px] shrink-0 text-ink-3">{k}</span>
            <span className={cx('min-w-0 flex-1 break-words leading-[15px] text-ink', mono && 'font-mono')}>{v}</span>
          </div>
        ))}
        <div className="flex flex-wrap gap-2 pt-1">
          <Button
            onClick={() => s.transcriptPath && act.open.mutate({ path: s.transcriptPath })}
            disabled={!s.transcriptPath}
          >
            <FileText size={14} /> Transcript
          </Button>
          <Button onClick={() => act.open.mutate({ path: s.cwd })}>
            <FolderOpen size={14} /> Worktree
          </Button>
        </div>
      </div>
      <div className={section}>
        <Eyebrow>Lineage</Eyebrow>
        {chain.map(({ x, depth }) => {
          const r = roles.find((q) => q.role === x.role);
          const desc = [
            r?.label ?? x.role,
            x.lineage !== 'new' ? x.lineage : null,
            labelOf(x.model),
            stateOf(x.state)[0].toLowerCase(),
          ]
            .filter(Boolean)
            .join(' · ');
          return (
            <div key={x.id} className="flex min-w-0 items-center gap-2" style={{ paddingLeft: depth * 16 }}>
              {depth > 0 && <CornerDownRight size={13} className="shrink-0 text-ink-3" />}
              <button
                type="button"
                onClick={() => onPick(x.id)}
                disabled={x.id === s.id}
                className={cx(
                  'flex min-w-0 items-center gap-2 rounded-lg px-[10px] py-[7px] text-left text-xs enabled:hover:bg-sunken',
                  x.id === s.id ? 'bg-plan-soft' : 'bg-bg',
                )}
              >
                <span className="shrink-0 font-mono font-semibold text-ink">{shortId(x.id)}</span>
                <span className="truncate text-ink-2">{desc}</span>
              </button>
            </div>
          );
        })}
      </div>
      <div className={section}>
        <Eyebrow>Command the adapter ran</Eyebrow>
        <div className="max-h-[180px] overflow-y-auto whitespace-pre-wrap break-all rounded-lg bg-bg px-[10px] py-2 font-mono text-xs leading-[17px] text-ink">
          {s.command || '—'}
        </div>
      </div>
      <div className={section}>
        <Eyebrow>Context pack</Eyebrow>
        <p className="m-0 text-xs leading-[16px] text-ink-2">
          {hasPack
            ? 'Appended to the system prompt from .shipwright/context/ in the worktree: the notes, decisions and files Rivet picked for this task.'
            : 'No context pack was appended to this session.'}
        </p>
        {hasPack && (
          <div>
            <Button onClick={() => act.open.mutate({ path: `${s.cwd}/.shipwright/context` })}>
              <FolderOpen size={14} /> Open pack folder
            </Button>
          </div>
        )}
      </div>
    </div>
  );
}
