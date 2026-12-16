import { useQuery } from '@tanstack/react-query';
import { useNavigate, useSearch } from '@tanstack/react-router';
import { Download, FileText, GitFork, Pause, Play, Plus, Square, TriangleAlert } from 'lucide-react';
import type { MouseEvent } from 'react';
import { useEffect, useMemo, useState } from 'react';
import { FlowLink, glowCls } from '../components/Flow';
import { NewSessionDialog } from '../components/NewSessionDialog';
import {
  cacheInfo,
  DONE_STATES,
  hhmm,
  modelTone,
  StateDot,
  shortId,
  stateOf,
  useNow,
  useSessionActions,
} from '../components/SessionDetail';
import { useSessionNav } from '../components/SessionTabs';
import { Avatar, Button, IconBtn, Panel } from '../components/ui';
import { cx, fmtTokens, fmtUsd } from '../lib/format';
import { rememberList, scopeKey } from '../lib/sessionTabs';
import { useTRPC } from '../lib/trpc';
import { AgentsHeader, AppChip, AppFilter, EmptyLine, Seg } from './AgentsBoard';

const FILTERS = [
  ['all', 'All', null],
  ['running', 'Running', ['queued', 'starting', 'running', 'pausing']],
  ['paused', 'Paused', ['paused', 'waiting', 'blocked', 'interrupted']],
  ['ended', 'Ended', ['ended', 'stopped', 'failed']],
] as const;

/** Every CLI session at /agents/sessions, or one app's at /apps/$appId/agents/sessions (`appId`, no app picker). */
export function Sessions({ appId: scope }: { appId?: string }) {
  const trpc = useTRPC();
  const navigate = useNavigate();
  const search = useSearch({ strict: false }) as { new?: number };
  const { data: all = [] } = useQuery({ ...trpc.sessions.list.queryOptions({}), refetchInterval: 5000 });
  const { data: roles = [] } = useQuery(trpc.routing.roles.queryOptions());
  const { data: accounts = [] } = useQuery(trpc.accounts.list.queryOptions());
  const { data: models = [] } = useQuery(trpc.routing.models.queryOptions());
  const { data: apps = [] } = useQuery(trpc.apps.list.queryOptions());
  const [filter, setFilter] = useState<(typeof FILTERS)[number][0]>('all');
  const [picked, setPicked] = useState<string | undefined>();
  const appId = scope ?? picked;
  const act = useSessionActions();
  const now = useNow(1000);

  const scoped = appId ? all.filter((s) => s.appId === appId) : all;
  const states = FILTERS.find((f) => f[0] === filter)?.[2];
  const rows = states ? scoped.filter((s) => (states as readonly string[]).includes(s.state)) : scoped;
  const accLabel = (id: string) => accounts.find((a) => a.id === id)?.label ?? id;
  const slots = accounts.map((a) => `${a.label} ${a.running}/${a.slotsMax}`).join(' · ');
  const appName = apps.find((a) => a.id === appId)?.name;
  const { toSession } = useSessionNav(scope);
  useEffect(() => rememberList(scopeKey(scope), 'sessions'), [scope]);
  // New session and the dialog stay on whichever list this is: all apps or this app's.
  const go = (q: { new?: number }) =>
    void (scope
      ? navigate({ to: '/apps/$appId/agents/sessions', params: { appId: scope }, search: q })
      : navigate({ to: '/agents/sessions', search: q }));
  const stop = (e: MouseEvent, f: () => void) => {
    e.stopPropagation();
    f();
  };

  return (
    <div className="flex flex-col gap-6">
      <AgentsHeader
        appId={scope}
        actions={
          <>
            <Button disabled title="Importing existing ~/.claude transcripts is not wired up yet">
              <Download size={14} /> Import from ~/.claude
            </Button>
            <Button kind="primary" onClick={() => go({ new: 1 })}>
              <Plus size={14} /> New session
            </Button>
          </>
        }
      />

      <SessionsPulse sessions={scoped} />

      <Panel className="min-w-0 overflow-visible!">
        <div className="flex flex-wrap items-center gap-[10px] border-b border-border px-4 py-[10px]">
          <Seg
            value={filter}
            onChange={setFilter}
            items={FILTERS.map(([id, label, st]) => ({
              id,
              label: `${label} ${st ? scoped.filter((s) => (st as readonly string[]).includes(s.state)).length : scoped.length}`,
            }))}
          />
          {!scope && <AppFilter value={appId} onChange={setPicked} />}
          <div className="flex-1" />
          {slots && (
            <span className="min-w-0 max-w-full truncate font-mono text-2xs text-ink-2" title={`Slots · ${slots}`}>
              Slots · {slots}
            </span>
          )}
        </div>
        <div className="overflow-x-auto rounded-b-xl">
          <div className="min-w-[1000px]">
            <div className="flex gap-[10px] border-b border-border bg-bg px-4 py-2 text-xs font-medium text-ink-3">
              <span className="w-[86px] shrink-0">Session</span>
              <span className="min-w-0 flex-1">Agent</span>
              <span className="-ml-2 mr-1 w-[28px] shrink-0" />
              <span className="w-[150px] shrink-0">Account · model</span>
              <span className="w-[64px] shrink-0">Started</span>
              <span className="w-[70px] shrink-0 text-right">Tokens</span>
              <span className="w-[56px] shrink-0 text-right">Cost</span>
              <span className="w-[78px] shrink-0 pl-2">Cache</span>
              <span className="w-[92px] shrink-0">State</span>
              <span className="w-[60px] shrink-0" />
            </div>
            {rows.length === 0 ? (
              <EmptyLine>
                {scope && scoped.length === 0
                  ? `No agents have worked on ${appName ?? 'this app'} yet. Start one with New session.`
                  : all.length === 0
                    ? 'No sessions yet. Start one with New session.'
                    : 'No sessions here.'}
              </EmptyLine>
            ) : (
              rows.map((s) => {
                const r = roles.find((x) => x.role === s.role);
                const m = models.find((x) => x.id === s.model);
                const done = DONE_STATES.includes(s.state) && s.state !== 'failed';
                const cache = DONE_STATES.includes(s.state) ? null : cacheInfo(s, now);
                const [stateLabel, , tone] = stateOf(s.state);
                const folder = s.cwd.split('/').filter(Boolean).slice(-2).join('/');
                const live = ['queued', 'starting', 'running', 'pausing'].includes(s.state);
                const resumable = ['paused', 'waiting', 'blocked', 'interrupted'].includes(s.state);
                const app = scope ? undefined : apps.find((a) => a.id === s.appId);
                const open = () => toSession(s.id);
                return (
                  // biome-ignore lint/a11y/useSemanticElements: a table row that holds its own buttons
                  <div
                    key={s.id}
                    role="button"
                    tabIndex={0}
                    data-session-row={s.id}
                    onClick={open}
                    onKeyDown={(e) => (e.key === 'Enter' || e.key === ' ') && open()}
                    className="flex cursor-pointer items-center gap-[10px] border-b border-border px-4 py-[9px] last:border-b-0 hover:bg-hover"
                  >
                    <span className={cx('w-[86px] shrink-0 font-mono text-xs', done ? 'text-ink-3' : 'text-ink')}>
                      {shortId(s.id)}
                    </span>
                    <div className="flex min-w-0 flex-1 items-center gap-2">
                      <Avatar team={r?.team ?? 'rivet'} size={28} />
                      <div className="flex min-w-0 flex-col gap-px">
                        <span className="truncate text-sm font-medium text-ink">
                          {r?.label ?? s.role}
                          {s.lineage !== 'new' ? ` · ${s.lineage}` : ''}
                        </span>
                        <div className="flex min-w-0 items-center gap-1.5">
                          {app && <AppChip name={app.name} color={app.color} />}
                          <span className="truncate text-xs text-ink-3">
                            {[s.task, folder].filter(Boolean).join(' · ')}
                          </span>
                        </div>
                      </div>
                    </div>
                    <FlowLink
                      active={['starting', 'running'].includes(s.state)}
                      title={['starting', 'running'].includes(s.state) ? `Calling ${m?.label ?? s.model}` : undefined}
                      className="-ml-2 mr-1"
                    />
                    <div className="flex w-[150px] shrink-0 flex-col gap-px">
                      <span className="truncate text-sm text-ink">{accLabel(s.accountId)}</span>
                      <span className={cx('truncate text-xs', modelTone(m?.provider ?? s.cli))}>
                        {m?.label ?? s.model}
                      </span>
                    </div>
                    <span className="w-[64px] shrink-0 font-mono text-xs text-ink-2">{hhmm(s.startedAt)}</span>
                    <span className="w-[70px] shrink-0 text-right font-mono text-xs text-ink">
                      {fmtTokens(s.freshTokens + s.cacheReadTokens)}
                    </span>
                    <span className="w-[56px] shrink-0 text-right font-mono text-xs text-ink">
                      ${s.costUsd.toFixed(2)}
                    </span>
                    <span
                      className={cx(
                        'w-[78px] shrink-0 whitespace-nowrap pl-2 font-mono text-xs',
                        cache?.warm ? 'text-qa' : 'text-ink-3',
                      )}
                    >
                      {!cache ? '—' : cache.warm ? `warm ${cache.left}` : 'cold'}
                    </span>
                    <span className="flex w-[92px] shrink-0 items-center gap-[6px]">
                      <StateDot state={s.state} />
                      <span className={cx('truncate text-xs font-medium', tone)}>{stateLabel}</span>
                    </span>
                    <div className="flex w-[60px] shrink-0 justify-end gap-1">
                      {live && (
                        <>
                          {s.state !== 'queued' && (
                            <IconBtn
                              label="Pause after this step"
                              disabled={s.state === 'pausing'}
                              onClick={(e) => stop(e, () => act.pause.mutate({ id: s.id }))}
                            >
                              <Pause size={12} />
                            </IconBtn>
                          )}
                          <IconBtn label="Stop" onClick={(e) => stop(e, () => act.stop.mutate({ id: s.id }))}>
                            <Square size={12} />
                          </IconBtn>
                        </>
                      )}
                      {resumable && (
                        <>
                          <IconBtn label="Resume" onClick={(e) => stop(e, () => act.resume.mutate({ id: s.id }))}>
                            <Play size={12} />
                          </IconBtn>
                          <IconBtn
                            label="Fork"
                            disabled={!s.cliSessionId}
                            onClick={(e) => stop(e, () => act.fork.mutate({ id: s.id }))}
                          >
                            <GitFork size={12} />
                          </IconBtn>
                        </>
                      )}
                      {s.state === 'failed' && (
                        <IconBtn
                          label={s.summary || 'See why it failed'}
                          className="text-dev!"
                          onClick={(e) => stop(e, open)}
                        >
                          <TriangleAlert size={12} />
                        </IconBtn>
                      )}
                      {done && (
                        <>
                          <IconBtn
                            label="Open transcript"
                            disabled={!s.transcriptPath}
                            onClick={(e) =>
                              stop(e, () => s.transcriptPath && act.open.mutate({ path: s.transcriptPath }))
                            }
                          >
                            <FileText size={12} />
                          </IconBtn>
                          <IconBtn
                            label="Fork"
                            disabled={!s.cliSessionId}
                            onClick={(e) => stop(e, () => act.fork.mutate({ id: s.id }))}
                          >
                            <GitFork size={12} />
                          </IconBtn>
                        </>
                      )}
                    </div>
                  </div>
                );
              })
            )}
          </div>
        </div>
      </Panel>
      <NewSessionDialog open={!!search.new} onClose={() => go({})} appId={scope} />
    </div>
  );
}

type PulseSession = {
  state: string;
  cli: string;
  freshTokens: number;
  cacheReadTokens: number;
  outputTokens: number;
  costUsd: number;
};

/** Live numbers for the sessions in view: running now, tokens (fresh vs cache), cost, problems, and per provider. */
function SessionsPulse({ sessions }: { sessions: PulseSession[] }) {
  const p = useMemo(() => {
    const byCli = new Map<string, { tokens: number; cost: number; n: number }>();
    const liveCli = new Set<string>();
    let live = 0;
    let fresh = 0;
    let cache = 0;
    let out = 0;
    let cost = 0;
    let bad = 0;
    for (const s of sessions) {
      if (['queued', 'starting', 'running', 'pausing'].includes(s.state)) live++;
      if (s.state === 'failed') bad++;
      fresh += s.freshTokens;
      cache += s.cacheReadTokens;
      out += s.outputTokens;
      cost += s.costUsd;
      if (['starting', 'running'].includes(s.state)) liveCli.add(s.cli);
      const c = byCli.get(s.cli) ?? { tokens: 0, cost: 0, n: 0 };
      byCli.set(s.cli, {
        tokens: c.tokens + s.freshTokens + s.cacheReadTokens + s.outputTokens,
        cost: c.cost + s.costUsd,
        n: c.n + 1,
      });
    }
    const total = fresh + cache + out;
    return {
      live,
      liveCli,
      fresh,
      cache,
      out,
      cost,
      bad,
      total,
      byCli: [...byCli.entries()].sort((a, b) => b[1].tokens - a[1].tokens),
    };
  }, [sessions]);
  const pct = (n: number) => (p.total ? Math.round((n / p.total) * 100) : 0);
  const cell = 'flex min-w-0 flex-col gap-1 px-4 py-3';
  return (
    <div
      className="grid grid-cols-2 overflow-hidden rounded-xl border border-border bg-surface md:grid-cols-[repeat(4,minmax(0,1fr))_minmax(0,2fr)] [&>*+*]:border-l [&>*]:border-border"
      data-testid="sessions-pulse"
    >
      <div className={cell}>
        <span className="text-xs text-ink-3">Running now</span>
        <span className="flex items-center gap-2 text-2xl font-semibold tabular-nums text-ink">
          {p.live > 0 && <span className="size-2 animate-pulse rounded-full bg-qa" />}
          {p.live}
        </span>
        <span className="text-2xs text-ink-3">{sessions.length} in view</span>
      </div>
      <div className={cell}>
        <span className="text-xs text-ink-3">Tokens</span>
        <span className="text-2xl font-semibold tabular-nums text-ink">{fmtTokens(p.total)}</span>
        <span className="text-2xs text-ink-3">
          {fmtTokens(p.fresh)} fresh · {fmtTokens(p.out)} out
        </span>
      </div>
      <div className={cell}>
        <span className="text-xs text-ink-3">From cache</span>
        <span className="text-2xl font-semibold tabular-nums text-qa">{pct(p.cache)}%</span>
        <span className="text-2xs text-ink-3">{fmtTokens(p.cache)} cache reads</span>
      </div>
      <div className={cell}>
        <span className="text-xs text-ink-3">Cost</span>
        <span className="text-2xl font-semibold tabular-nums text-ink">{fmtUsd(p.cost)}</span>
        <span className={cx('text-2xs', p.bad ? 'text-dev' : 'text-ink-3')}>
          {p.bad ? `${p.bad} failed` : 'no failures'}
        </span>
      </div>
      <div className={cx(cell, 'col-span-2 md:col-span-1 justify-center')}>
        <span className="text-xs text-ink-3">By provider</span>
        <div className="flex h-2 w-full overflow-hidden rounded-full bg-sunken">
          {p.byCli.map(([cli, v], i) => (
            <span
              key={cli}
              title={`${cli}: ${fmtTokens(v.tokens)} tokens · ${fmtUsd(v.cost)} · ${v.n} sessions`}
              className={PROVIDER_BAR[i % PROVIDER_BAR.length]}
              style={{ width: `${p.total ? (v.tokens / p.total) * 100 : 0}%` }}
            />
          ))}
        </div>
        <div className="flex flex-wrap gap-x-3 gap-y-0.5">
          {p.byCli.map(([cli, v], i) => (
            <span
              key={cli}
              data-live={p.liveCli.has(cli) || undefined}
              title={p.liveCli.has(cli) ? `${cli} is answering right now` : undefined}
              className={cx(
                'flex items-center gap-1 px-1 text-2xs',
                p.liveCli.has(cli)
                  ? cx('font-semibold text-ink', glowCls(true), PROVIDER_TEXT[i % PROVIDER_TEXT.length])
                  : 'text-ink-2',
              )}
            >
              <span className={cx('size-1.5 rounded-full', PROVIDER_BAR[i % PROVIDER_BAR.length])} />
              <span className="text-ink">{cli}</span>{' '}
              <span className="font-mono text-ink-3">{fmtTokens(v.tokens)}</span>
            </span>
          ))}
          {!p.byCli.length && <span className="text-2xs text-ink-3">No sessions yet</span>}
        </div>
      </div>
    </div>
  );
}

const PROVIDER_BAR = ['bg-plan', 'bg-qa', 'bg-research', 'bg-mkt', 'bg-backend', 'bg-dev'];
const PROVIDER_TEXT = ['text-plan', 'text-qa', 'text-research', 'text-mkt', 'text-backend', 'text-dev'];
