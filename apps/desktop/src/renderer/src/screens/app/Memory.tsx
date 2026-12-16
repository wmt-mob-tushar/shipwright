import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate, useParams } from '@tanstack/react-router';
import type { inferRouterOutputs } from '@trpc/server';
import { ChevronLeft, ChevronRight, CircleMinus, Flame, RefreshCw } from 'lucide-react';
import type { ReactNode } from 'react';
import { useEffect, useRef, useState } from 'react';
import { toast } from 'sonner';
import { AppHeader } from '../../components/AppHeader';
import { stickyRail } from '../../components/StickyHeader';
import { Avatar, Button, IconBtn, Panel, PanelHeader, StatePill } from '../../components/ui';
import { cx, fmtAgo, fmtUsd } from '../../lib/format';
import { tokenVar } from '../../lib/theme';
import { type AppRouter, useTRPC } from '../../lib/trpc';

type Overview = inferRouterOutputs<AppRouter>['memory']['overview'];
type Pack = Overview['packs'][number];
type Rules = Overview['rules'];
type RoleInfo = { role: string; label: string; team: string };

/** Pack item colours by vault group, as in the design's budget bar. */
const GROUP_HEX: Record<string, string> = {
  modules: tokenVar('dev'),
  docs: tokenVar('ink'),
  code: tokenVar('backend'),
  design: tokenVar('plan'),
  tests: tokenVar('qa'),
  bugs: tokenVar('claude'),
  sessions: tokenVar('research'),
  marketing: tokenVar('mkt'),
};

/** 7234 → "7.2k", 61_200_000 → "61.2M". */
const k1 = (n: number) =>
  n >= 1_000_000 ? `${(n / 1_000_000).toFixed(1)}M` : n >= 1000 ? `${(n / 1000).toFixed(1)}k` : `${n}`;
/** 8000 → "8k", 7500 → "7.5k". */
const kTrim = (n: number) => `${Number((n / 1000).toFixed(1))}k`;
const pct = (r: number | null) => (r === null ? '—' : `${Math.round(r * 100)}%`);
const hhmm = (d: Date) => d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false });
const countdown = (ms: number) => {
  const s = Math.max(0, Math.floor(ms / 1000));
  const m = Math.floor(s / 60);
  return m >= 60 ? `${Math.floor(m / 60)}h ${m % 60}m` : `${m}:${String(s % 60).padStart(2, '0')}`;
};

function useNow(ms = 1000) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), ms);
    return () => clearInterval(t);
  }, [ms]);
  return now;
}

export function Memory() {
  const { appId } = useParams({ strict: false }) as { appId: string };
  const trpc = useTRPC();
  const qc = useQueryClient();
  const overviewKey = trpc.memory.overview.queryKey({ appId });
  const { data, isLoading } = useQuery({ ...trpc.memory.overview.queryOptions({ appId }), refetchInterval: 15_000 });
  const { data: roles = [] } = useQuery(trpc.routing.roles.queryOptions());
  const roleOf = (id: string | null): RoleInfo => {
    const r = roles.find((x) => x.role === id);
    return { role: id ?? '', label: r?.label ?? id ?? 'Session', team: r?.team ?? 'rivet' };
  };

  const rebuild = useMutation(
    trpc.memory.rebuildPacks.mutationOptions({
      onSuccess: (r) => {
        toast.success(`Rebuilt ${r.rebuilt} ${r.rebuilt === 1 ? 'pack' : 'packs'}`, {
          description: r.sessions ? undefined : 'No paused, waiting or queued sessions in this app.',
        });
        void qc.invalidateQueries({ queryKey: overviewKey });
      },
      onError: (e) => toast.error(e.message),
    }),
  );

  return (
    <div className="flex w-full flex-col gap-6">
      <AppHeader
        appId={appId}
        tab="memory"
        sub="Agents never share a chat. They remember through the vault, start from a context pack, and reuse the prompt cache."
        actions={
          <>
            <Button onClick={() => rebuild.mutate({ appId })} disabled={rebuild.isPending}>
              <RefreshCw size={14} className={cx(rebuild.isPending && 'animate-spin')} />
              Rebuild packs
            </Button>
            <PrewarmMenu
              appId={appId}
              roles={roles}
              onDone={() => void qc.invalidateQueries({ queryKey: overviewKey })}
            />
          </>
        }
      />

      <div className="flex w-full flex-col gap-5 xl:flex-row xl:items-start">
        <div className="flex min-w-0 flex-1 flex-col gap-5">
          <ContextPack packs={data?.packs ?? []} loading={isLoading} roleOf={roleOf} />
          <CacheByRole rows={data?.byRole ?? []} roleOf={roleOf} />
        </div>
        <div className={cx('flex w-full shrink-0 flex-col gap-5 xl:w-[340px]', stickyRail)}>
          <CacheToday today={data?.today ?? null} />
          {data && (
            <SessionRules
              appId={appId}
              rules={data.rules}
              handoffTokens={data.handoffTokens}
              codegraphBin={data.codegraphBin}
              roleOf={roleOf}
            />
          )}
        </div>
      </div>
    </div>
  );
}

// ---------- header action ----------

function PrewarmMenu({ appId, roles, onDone }: { appId: string; roles: RoleInfo[]; onDone: () => void }) {
  const trpc = useTRPC();
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const down = (e: MouseEvent) => box.current && !box.current.contains(e.target as Node) && setOpen(false);
    const key = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false);
    window.addEventListener('mousedown', down);
    window.addEventListener('keydown', key);
    return () => {
      window.removeEventListener('mousedown', down);
      window.removeEventListener('keydown', key);
    };
  }, [open]);

  const prewarm = useMutation(
    trpc.memory.prewarm.mutationOptions({
      onSuccess: (s, v) => {
        const label = roles.find((r) => r.role === v.role)?.label ?? v.role;
        toast.success(`Warming the ${label} cache`, {
          description: 'A one-turn session is writing the shared prompt prefix.',
          action: {
            label: 'Open session',
            onClick: () => void navigate({ to: '/agents/sessions', search: { id: s.id } }),
          },
        });
        onDone();
      },
      onError: (e) => toast.error(e.message),
    }),
  );

  return (
    <div ref={box} className="relative">
      <Button onClick={() => setOpen((o) => !o)} disabled={prewarm.isPending} aria-haspopup="menu" aria-expanded={open}>
        <Flame size={14} />
        Pre-warm cache
      </Button>
      {open && (
        <div
          role="menu"
          className="absolute right-0 top-[calc(100%+6px)] z-30 flex max-h-[320px] w-[220px] flex-col overflow-y-auto rounded-xl border border-border bg-surface py-1 shadow-lg"
        >
          <div className="px-3 pb-1 pt-1.5 text-2xs font-semibold uppercase tracking-[0.6px] text-ink-3">
            Warm the prefix for
          </div>
          {roles.length === 0 && <div className="px-3 py-2 text-sm text-ink-3">No roles yet.</div>}
          {roles.map((r) => (
            <button
              key={r.role}
              type="button"
              role="menuitem"
              onClick={() => {
                setOpen(false);
                prewarm.mutate({ appId, role: r.role });
              }}
              className="flex items-center gap-2 px-3 py-1.5 text-left text-sm text-ink hover:bg-sunken"
            >
              <Avatar team={r.team} size={24} />
              <span className="truncate font-medium">{r.label}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

// ---------- 2. Context pack ----------

function ContextPack({
  packs,
  loading,
  roleOf,
}: {
  packs: Pack[];
  loading: boolean;
  roleOf: (id: string | null) => RoleInfo;
}) {
  const [idx, setIdx] = useState(0);
  const [allOut, setAllOut] = useState(false);
  const i = Math.min(idx, Math.max(0, packs.length - 1));
  const p = packs[i];

  if (!p) {
    return (
      <Panel className="w-full">
        <PanelHeader title="Context pack" divider />
        <EmptyLine text={loading ? 'Loading…' : "Packs appear when a session starts in this app's folder."} />
      </Panel>
    );
  }

  const scale = Math.max(p.budget, p.tokens, 1);
  const role = roleOf(p.role);
  const out = allOut ? p.leftOut : p.leftOut.slice(0, 5);
  return (
    <Panel className="w-full">
      <PanelHeader
        title={<span className="block truncate">Context pack · {p.title}</span>}
        divider
        actions={
          <div className="flex items-center gap-2.5">
            {packs.length > 1 && (
              <div className="flex items-center gap-1">
                <IconBtn label="Newer pack" disabled={i === 0} onClick={() => setIdx(i - 1)} outlined={false}>
                  <ChevronLeft size={14} />
                </IconBtn>
                <span className="font-mono text-xs text-ink-3">
                  {i + 1}/{packs.length}
                </span>
                <IconBtn
                  label="Older pack"
                  disabled={i === packs.length - 1}
                  onClick={() => setIdx(i + 1)}
                  outlined={false}
                >
                  <ChevronRight size={14} />
                </IconBtn>
              </div>
            )}
            <span className={cx('font-mono text-sm font-semibold', p.tokens <= p.budget ? 'text-qa' : 'text-dev')}>
              {k1(p.tokens)} of {kTrim(p.budget)}
            </span>
          </div>
        }
      />
      <div className="flex min-w-0 items-center gap-2 px-4 pt-3 text-sm">
        <Avatar team={role.team} size={24} />
        <span className="shrink-0 font-medium text-ink">{role.label}</span>
        <span className="min-w-0 truncate text-ink-2" title={p.task}>
          {p.task}
        </span>
        {p.state && <StatePill state={p.state} />}
        <span className="ml-auto shrink-0 font-mono text-xs text-ink-3">{fmtAgo(p.at)} ago</span>
        <Link
          to="/agents/sessions"
          search={{ id: p.sessionId }}
          className="shrink-0 text-xs font-medium text-plan hover:underline"
        >
          Open session
        </Link>
      </div>
      <div className="px-4 pb-1 pt-3">
        <div className="flex h-2.5 w-full overflow-hidden rounded-[5px] bg-sunken">
          {p.items.map((it) => (
            <div
              key={it.path}
              title={`${it.path} · ${k1(it.tokens)}`}
              className="h-full shrink-0"
              style={{ width: `${(it.tokens / scale) * 100}%`, background: GROUP_HEX[it.group] ?? tokenVar('ink-3') }}
            />
          ))}
        </div>
      </div>
      {p.items.length === 0 && (
        <div className="px-4 py-3 text-xs text-ink-3">Nothing fitted this task: the vault had no matching notes.</div>
      )}
      {p.items.map((it) => (
        <div key={it.path} className="flex items-center gap-2.5 px-4 py-[7px]">
          <span
            className="size-2 shrink-0 rounded-full"
            style={{ background: GROUP_HEX[it.group] ?? tokenVar('ink-3') }}
            title={it.group}
          />
          <div className="flex min-w-0 flex-1 flex-col gap-px">
            <div className="truncate font-mono text-xs font-medium text-ink" title={it.path}>
              {it.path}
            </div>
            <div className="truncate text-2xs text-ink-3">{it.reason}</div>
          </div>
          <span className="shrink-0 font-mono text-xs font-semibold text-ink">{k1(it.tokens)}</span>
        </div>
      ))}
      {p.leftOut.length > 0 && (
        <div className="mt-1 flex flex-col gap-1.5 border-t border-border bg-bg px-4 pb-3.5 pt-2.5">
          <div className="text-2xs font-semibold tracking-[0.6px] text-ink-3">LEFT OUT</div>
          {out.map((o) => (
            <div key={o.path} className="flex min-w-0 items-start gap-2">
              <CircleMinus size={12} className="mt-px shrink-0 text-ink-3" />
              <span className="shrink-0 font-mono text-xs text-ink-2">{o.path}</span>
              <span className="min-w-0 truncate text-xs text-ink-3">{o.reason}</span>
            </div>
          ))}
          {p.leftOut.length > 5 && (
            <button
              type="button"
              onClick={() => setAllOut((v) => !v)}
              className="self-start text-xs font-medium text-plan hover:underline"
            >
              {allOut ? 'Show fewer' : `Show all ${p.leftOut.length}`}
            </button>
          )}
        </div>
      )}
    </Panel>
  );
}

function EmptyLine({ text }: { text: string }) {
  return (
    <div className="flex items-center gap-2.5 px-4 py-5">
      <Avatar team="rivet" size={28} />
      <span className="text-sm text-ink-2">{text}</span>
    </div>
  );
}

// ---------- 3. Cache today ----------

function CacheToday({ today }: { today: Overview['today'] | null }) {
  const now = useNow(60_000);
  const has = !!today && today.cachedReads + today.freshInput > 0;

  // UTC hour buckets → local times, padded from the first used hour to the current hour.
  const byStart = new Map((today?.hours ?? []).map((h) => [Date.parse(`${h.hour}:00Z`), h]));
  const starts = [...byStart.keys()].sort((a, b) => a - b);
  const bars: { at: number; h: Overview['today']['hours'][number] | null }[] = [];
  if (starts.length) {
    const end = Math.max(starts[starts.length - 1] ?? 0, Math.floor(now / 3_600_000) * 3_600_000);
    for (let t = starts[0] ?? 0; t <= end && bars.length < 24; t += 3_600_000)
      bars.push({ at: t, h: byStart.get(t) ?? null });
  }
  const used = bars.filter((b) => b.h && b.h.hitRate !== null);
  const low = used.reduce<(typeof bars)[number] | null>(
    (a, b) => (!a || (b.h?.hitRate ?? 1) < (a.h?.hitRate ?? 1) ? b : a),
    null,
  );
  const lowRate = low?.h?.hitRate ?? null;
  const first = bars[0];
  const last = bars[bars.length - 1];
  const saved = today?.savedUsd ?? 0;

  return (
    <Panel className="flex w-full flex-col gap-3 p-4">
      <div className="flex items-center gap-2">
        <Avatar team="rivet" size={28} />
        <span className="text-base font-semibold text-ink">Cache today</span>
      </div>
      {!has ? (
        <div className="py-2 text-sm text-ink-2">No Claude usage today yet.</div>
      ) : (
        <>
          <div className="grid grid-cols-3 gap-2.5">
            <Num v={pct(today.hitRate)} l="hit rate" />
            <Num v={k1(today.cachedReads)} l="cached reads" />
            <Num v={saved >= 10 ? `~$${Math.round(saved)}` : `~${fmtUsd(saved)}`} l="saved" tone="text-qa" />
          </div>
          <div className="flex h-[50px] w-full items-end gap-[3px]">
            {bars.map((b) => {
              const r = b.h?.hitRate ?? null;
              return (
                <div
                  key={b.at}
                  title={
                    b.h
                      ? `${hhmm(new Date(b.at))} · ${pct(r)} hit · ${k1(b.h.cacheRead)} cached · ${k1(b.h.fresh)} fresh`
                      : `${hhmm(new Date(b.at))} · no usage`
                  }
                  className={cx(
                    'min-w-0 flex-1 rounded-t-xs',
                    r === null ? 'bg-sunken' : r < 0.5 ? 'bg-research' : 'bg-qa',
                  )}
                  style={{ height: r === null ? 2 : Math.max(4, Math.round(r * 50)) }}
                />
              );
            })}
          </div>
          <div className="text-2xs text-ink-3">
            {first && last ? `${hhmm(new Date(first.at))} → ${hhmm(new Date(last.at))}` : ''}
            {low &&
              lowRate !== null &&
              (lowRate < 0.5
                ? ` · low at ${hhmm(new Date(low.at))} when caches were cold`
                : ` · lowest at ${hhmm(new Date(low.at))}, ${pct(lowRate)}`)}
          </div>
        </>
      )}
    </Panel>
  );
}

function Num({ v, l, tone = 'text-ink' }: { v: string; l: string; tone?: string }) {
  return (
    <div className="flex min-w-0 flex-col gap-px">
      <div className={cx('truncate text-[20px] font-semibold tabular-nums', tone)}>{v}</div>
      <div className="text-xs text-ink-3">{l}</div>
    </div>
  );
}

// ---------- 4. Session rules ----------

function SessionRules({
  appId,
  rules,
  handoffTokens,
  codegraphBin,
  roleOf,
}: {
  appId: string;
  rules: Rules;
  handoffTokens: number;
  codegraphBin: string | null;
  roleOf: (id: string | null) => RoleInfo;
}) {
  const trpc = useTRPC();
  const qc = useQueryClient();
  const key = trpc.memory.overview.queryKey({ appId });
  const set = useMutation(
    trpc.memory.setRules.mutationOptions({
      onSuccess: (next) => {
        qc.setQueryData(key, (old) => (old ? { ...old, rules: next } : old));
        void qc.invalidateQueries({ queryKey: trpc.memory.overview.pathKey() });
      },
      onError: (e) => toast.error(e.message),
    }),
  );
  const patch = (p: Parameters<typeof set.mutate>[0]) => set.mutate(p);
  const reviewer = rules.longCacheRoles.includes('reviewer');
  const reviewerLabel = roleOf('reviewer').label;
  const days = rules.transcriptDays;

  const items: { key: string; label: string; desc: ReactNode; on: boolean; set: (v: boolean) => void }[] = [
    {
      key: 'resume',
      label: 'Resume only while the cache is warm',
      desc: 'Otherwise the same session restarts with a fresh context from the handoff note',
      on: rules.resumeWarmOnly,
      set: (v) => patch({ resumeWarmOnly: v }),
    },
    {
      key: 'compact',
      label: `Compact at ${rules.compactPct ?? 70}% of the context window`,
      desc: `Write a handoff note, continue in a new session · hands off at ~${Math.round(handoffTokens / 1000)}k tokens${rules.compactPct ? '' : ' (library default)'}`,
      on: rules.compactPct !== null,
      set: (v) => patch({ compactPct: v ? 70 : null }),
    },
    {
      key: 'fork',
      label: 'Fork instead of retrying in place',
      desc: 'A failed loop keeps its history for comparison',
      on: rules.forkNotRetry,
      set: (v) => patch({ forkNotRetry: v }),
    },
    {
      key: 'reviewer',
      label: `1-hour cache for the ${reviewerLabel}`,
      desc: "Reviews arrive in bursts after each batch · sets ENABLE_PROMPT_CACHING_1H=1 for that role's sessions",
      on: reviewer,
      set: (v) =>
        patch({
          longCacheRoles: v
            ? [...new Set([...rules.longCacheRoles, 'reviewer'])]
            : rules.longCacheRoles.filter((r) => r !== 'reviewer'),
        }),
    },
    {
      key: 'prewarm',
      label: 'Pre-warm before a parallel batch',
      desc: 'Parallel build lanes: the first session writes the shared prefix, the rest start after its first turn and read it from the cache',
      on: rules.prewarmBatch,
      set: (v) => patch({ prewarmBatch: v }),
    },
    {
      key: 'transcripts',
      label: 'Keep transcripts',
      desc: days ? `${days} days · handoff notes forever in the vault` : 'Forever · handoff notes forever in the vault',
      on: days !== null,
      set: (v) => patch({ transcriptDays: v ? 30 : null }),
    },
    {
      key: 'codegraph',
      label: 'Index code with CodeGraph',
      desc: codegraphBin
        ? 'Attach a code map to every session · codegraph found'
        : 'codegraph binary not found on PATH · install it to index code',
      on: rules.codegraph,
      set: (v) => patch({ codegraph: v }),
    },
  ];

  return (
    <Panel className="flex w-full flex-col gap-3 p-4">
      <div className="text-base font-semibold text-ink">Session rules</div>
      {items.map((it) => (
        <div key={it.key} className="flex w-full items-start gap-2.5">
          <div className="flex min-w-0 flex-1 flex-col gap-0.5">
            <div className="text-sm font-medium leading-4 text-ink">{it.label}</div>
            <div className="text-xs leading-[15px] text-ink-3">{it.desc}</div>
          </div>
          <RuleSwitch checked={it.on} label={it.label} disabled={set.isPending} onChange={it.set} />
        </div>
      ))}
    </Panel>
  );
}

/** The design's 30×18 ink switch (ui.tsx's Switch is the larger green one). */
function RuleSwitch({
  checked,
  onChange,
  label,
  disabled,
}: {
  checked: boolean;
  onChange: (v: boolean) => void;
  label: string;
  disabled?: boolean;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className={cx(
        'flex h-[18px] w-[30px] shrink-0 rounded-[9px] p-0.5 transition-colors disabled:opacity-60',
        checked ? 'justify-end bg-ink' : 'justify-start bg-border-strong',
      )}
    >
      <span className="size-3.5 rounded-full bg-surface" />
    </button>
  );
}

// ---------- 5. Prompt cache by role ----------

function CacheByRole({ rows, roleOf }: { rows: Overview['byRole']; roleOf: (id: string | null) => RoleInfo }) {
  const now = useNow(1000);
  const head = 'text-xs font-medium text-ink-3';
  return (
    <Panel className="w-full">
      <PanelHeader title="Prompt cache by role" count="today" divider />
      {rows.length === 0 ? (
        <EmptyLine text="No prompt-cache usage in this app today." />
      ) : (
        <div className="overflow-x-auto">
          <div className="min-w-[640px]">
            <div className="flex gap-3 border-b border-border bg-bg px-4 py-2">
              <div className={cx(head, 'min-w-0 flex-1')}>Role</div>
              <div className={cx(head, 'w-[110px] shrink-0')}>Cached prefix</div>
              <div className={cx(head, 'w-16 shrink-0')}>TTL</div>
              <div className={cx(head, 'w-[110px] shrink-0')}>Hit rate</div>
              <div className={cx(head, 'w-[110px] shrink-0')}>Warm on</div>
              <div className={cx(head, 'w-16 shrink-0')}>Saved</div>
            </div>
            {rows.map((r, i) => {
              const role = roleOf(r.role);
              const warm = r.warmOn.filter((w) => w.until > now).sort((a, b) => b.until - a.until);
              const w = warm[0];
              const hit = r.hitRate;
              return (
                <div
                  key={r.role}
                  className={cx(
                    'flex items-center gap-3 px-4 py-[9px]',
                    i < rows.length - 1 && 'border-b border-border',
                  )}
                >
                  <div className="flex min-w-0 flex-1 items-center gap-2">
                    <Avatar team={role.team} size={28} />
                    <span className="truncate text-sm font-medium text-ink">{role.label}</span>
                  </div>
                  <div className="w-[110px] shrink-0 font-mono text-xs text-ink">
                    {r.cacheWrite ? k1(r.cacheWrite) : '—'}
                  </div>
                  <div
                    className={cx('w-16 shrink-0 text-sm', r.ttl === '1h' ? 'font-semibold text-plan' : 'text-ink-2')}
                  >
                    {r.ttl === '1h' ? '1 hour' : '5 min'}
                  </div>
                  <div className="flex w-[110px] shrink-0 items-center gap-2">
                    <div className="h-[5px] w-[60px] shrink-0 overflow-hidden rounded-[3px] bg-sunken">
                      {hit !== null && (
                        <div
                          className={cx('h-full rounded-[3px]', hit >= 0.85 ? 'bg-qa' : 'bg-research')}
                          style={{ width: `${Math.round(hit * 100)}%` }}
                        />
                      )}
                    </div>
                    <span className="font-mono text-xs text-ink">{pct(hit)}</span>
                  </div>
                  <div
                    className="w-[110px] shrink-0 truncate text-xs text-ink-2"
                    title={warm.map((x) => `${x.model} · ${countdown(x.until - now)}`).join('\n')}
                  >
                    {w ? (
                      <>
                        {w.model} <span className="font-mono text-qa">{countdown(w.until - now)}</span>
                        {warm.length > 1 && <span className="text-ink-3"> +{warm.length - 1}</span>}
                      </>
                    ) : (
                      <span className="text-ink-3">cold</span>
                    )}
                  </div>
                  <div
                    className={cx(
                      'w-16 shrink-0 text-right font-mono text-xs font-semibold',
                      r.savedUsd > 0 ? 'text-qa' : 'text-ink-3',
                    )}
                  >
                    {r.savedUsd > 0 ? fmtUsd(r.savedUsd) : '—'}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}
    </Panel>
  );
}
