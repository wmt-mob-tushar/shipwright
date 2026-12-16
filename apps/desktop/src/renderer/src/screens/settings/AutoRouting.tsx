import type { RoleConfig, Strategy } from '@shipwright/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  CircleAlert,
  CircleCheck,
  DatabaseZap,
  Gauge,
  ListOrdered,
  Lock,
  PiggyBank,
  Plus,
  Sparkles,
  TimerReset,
} from 'lucide-react';
import { type ComponentType, useEffect, useMemo, useState } from 'react';
import { toast } from 'sonner';
import { StickyHeader } from '../../components/StickyHeader';
import { Avatar, Button, inputCls, Panel, PanelHeader, Select, Switch } from '../../components/ui';
import { cx } from '../../lib/format';
import { useTRPC } from '../../lib/trpc';

type WeightKey = 'quality' | 'cost' | 'cache' | 'headroom' | 'speed';
type Weights = Record<WeightKey, number>;

const WEIGHTS: { key: WeightKey; label: string; short: string; sub: string }[] = [
  {
    key: 'quality',
    label: 'Quality fit for the task',
    short: 'Quality fit',
    sub: 'From the role, effort and past bug loops',
  },
  { key: 'cost', label: 'Cost', short: 'Cost', sub: 'Plan quota used, weighted by model price' },
  { key: 'cache', label: 'Cache warmth', short: 'Cache warmth', sub: 'Prompt already cached on that account' },
  {
    key: 'headroom',
    label: 'Quota headroom',
    short: 'Quota headroom',
    sub: 'How much of the 5-hour and weekly window is left',
  },
  { key: 'speed', label: 'Speed', short: 'Speed', sub: 'Model tier: smaller models answer sooner' },
];

const STRATEGIES: {
  id: Strategy;
  label: string;
  sub: string;
  icon: ComponentType<{ size?: number; className?: string }>;
}[] = [
  { id: 'auto', label: 'Auto score', sub: 'Weighs fit, cost, cache, headroom and speed. Recommended.', icon: Sparkles },
  {
    id: 'priority',
    label: 'Priority list',
    sub: 'Try models in your order; next one only on failure.',
    icon: ListOrdered,
  },
  { id: 'cheapest', label: 'Cheapest first', sub: "Lowest cost that meets the role's floor model.", icon: PiggyBank },
  {
    id: 'cache',
    label: 'Cache-aware',
    sub: 'Prefer the account that already holds this prompt in cache.',
    icon: DatabaseZap,
  },
  {
    id: 'headroom',
    label: 'Quota headroom',
    sub: 'Spread work across plan logins before any window fills up.',
    icon: Gauge,
  },
  {
    id: 'reset',
    label: 'Reset-aware',
    sub: 'If a plan window resets in under 15 min, wait instead of paying.',
    icon: TimerReset,
  },
];
const strategyLabel = (s: Strategy) => STRATEGIES.find((x) => x.id === s)?.label ?? s;

/** "Sonnet 5.5" → "Sonnet", "GPT-6.2-Sol" → "Sol", "GPT-6.1 Terra" → "Terra". */
const shortName = (label: string) =>
  label
    .replace(/ \d[\d.]*$/, '')
    .split(/[- ]/)
    .pop() ?? label;

const segBtn = 'rounded-lg px-[14px] py-[7px] text-md whitespace-nowrap';

export function AutoRouting() {
  const trpc = useTRPC();
  const qc = useQueryClient();
  const { data: weights } = useQuery(trpc.routing.weights.queryOptions());
  const { data: roles = [] } = useQuery(trpc.routing.roles.queryOptions());
  const { data: accounts = [] } = useQuery(trpc.accounts.list.queryOptions());
  const { data: models = [] } = useQuery(trpc.routing.models.queryOptions());
  const { data: apps = [] } = useQuery(trpc.apps.list.queryOptions());
  const { data: decisions = [] } = useQuery(trpc.routing.decisions.queryOptions({ limit: 300 }));
  const inv = () => void qc.invalidateQueries({ queryKey: trpc.routing.pathKey() });

  const [w, setW] = useState<Weights | undefined>(weights);
  useEffect(() => setW(weights), [weights]);
  const wDirty =
    !!w && !!weights && WEIGHTS.some((x) => Math.round(w[x.key] * 100) !== Math.round(weights[x.key] * 100));
  const total = w ? Math.round(WEIGHTS.reduce((a, x) => a + w[x.key] * 100, 0)) : 100;
  const saveW = useMutation(
    trpc.routing.setWeights.mutationOptions({
      onSuccess: () => {
        inv();
        toast.success('Weights saved');
      },
    }),
  );
  const setRole = useMutation(
    trpc.routing.setRole.mutationOptions({ onSuccess: inv, onError: (e) => toast.error(e.message) }),
  );

  const modelOf = (id: string) => models.find((m) => m.id === id);
  const modelLabel = (id: string) => modelOf(id)?.label ?? id;
  const accLabel = (id: string) => accounts.find((a) => a.id === id)?.label ?? id;

  // The default strategy is the one most roles use; roles on another strategy are overrides.
  const defaultStrategy = useMemo<Strategy>(() => {
    const n = new Map<Strategy, number>();
    for (const r of roles) n.set(r.strategy, (n.get(r.strategy) ?? 0) + 1);
    return [...n.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? 'auto';
  }, [roles]);
  const applyDefault = async (s: Strategy) => {
    if (s === defaultStrategy) return;
    const follow = roles.filter((r) => r.strategy === defaultStrategy);
    try {
      for (const r of follow) await setRole.mutateAsync({ ...r, strategy: s });
      toast.success(`${strategyLabel(s)} is the default for ${follow.length} roles; overrides kept`);
    } catch {
      /* toasted */
    }
  };

  const lastPick = useMemo(() => {
    const out: Record<string, string> = {};
    for (const d of decisions) if (d.picked && !out[d.role]) out[d.role] = d.picked.model;
    return out;
  }, [decisions]);

  const [simRole, setSimRole] = useState('supabase');
  const [simTask, setSimTask] = useState('Fix RLS policy on households');
  const [simApp, setSimApp] = useState('');
  const simRoleCfg = roles.find((r) => r.role === simRole);
  const sim = useQuery({
    ...trpc.routing.preview.queryOptions({ role: simRole, task: simTask || 'task', appId: simApp || null }),
    enabled: !!simRoleCfg,
  });
  const picked = sim.data?.picked;
  const skipped = (sim.data?.reasons ?? []).filter((r) => r.factor === 'skipped' || r.factor === 'blocked');
  const why = (c: { parts: Record<string, number> }) => {
    if (!picked || !w) return '';
    const worst = WEIGHTS.map((x) => ({
      k: x.key,
      d: ((picked.parts[x.key] ?? 0) - (c.parts[x.key] ?? 0)) * w[x.key],
    })).sort((a, b) => b.d - a.d)[0];
    if (!worst || worst.d <= 0) return 'close behind on every factor';
    return {
      quality: 'a weaker fit for this role',
      cost: 'costs more for the same fit',
      cache: 'no warm cache for this task yet',
      headroom: 'less quota headroom left',
      speed: 'slower to answer',
    }[worst.k];
  };

  return (
    <div className="@container flex min-w-0 flex-col gap-6">
      <StickyHeader contained className="flex flex-wrap items-center gap-[14px] pb-3">
        <Avatar team="rivet" size={52} />
        <div className="flex min-w-[260px] flex-1 flex-col gap-1">
          <h1 className="m-0 text-[22px] font-semibold tracking-[-0.4px] text-ink">Auto model routing</h1>
          <p className="m-0 text-sm leading-[17px] text-ink-2">
            Rivet scores every allowed model when a task starts and picks the best one for the work, the budget and the
            limits left. A running session never switches model, so its cache stays warm.
          </p>
        </div>
        <div className="flex shrink-0 gap-[2px] rounded-xl bg-sunken p-[3px]">
          <button
            type="button"
            disabled
            title="Pin a role to its first model by setting its strategy to Priority list below"
            className={cx(segBtn, 'cursor-not-allowed font-medium text-ink-2')}
          >
            Off · fixed per role
          </button>
          <button type="button" className={cx(segBtn, 'border border-border bg-surface font-semibold text-ink')}>
            Auto
          </button>
          <button
            type="button"
            disabled
            title="The local proxy is coming in M2"
            className={cx(segBtn, 'cursor-not-allowed font-medium text-ink-2')}
          >
            Auto + local proxy
          </button>
        </div>
      </StickyHeader>

      <div className="flex flex-col items-start gap-5 @min-[1040px]:flex-row">
        <div className="flex w-full min-w-0 flex-1 flex-col gap-5">
          <Panel>
            <PanelHeader title={<>Default strategy</>} count="roles can override" divider />
            <div className="grid grid-cols-1 gap-2.5 p-4 @min-[560px]:grid-cols-2 @min-[1240px]:grid-cols-3">
              {STRATEGIES.map((s) => {
                const on = s.id === defaultStrategy;
                const Icon = s.icon;
                const n = roles.filter((r) => r.strategy === s.id).length;
                return (
                  <button
                    key={s.id}
                    type="button"
                    disabled={setRole.isPending}
                    onClick={() => void applyDefault(s.id)}
                    className={cx(
                      'flex flex-col gap-1.5 rounded-2xl p-[14px] text-left',
                      on
                        ? 'bg-surface outline-[1.5px] outline-ink outline-solid'
                        : 'bg-bg outline outline-border hover:outline-border-strong',
                    )}
                  >
                    <span className="flex w-full items-center gap-2">
                      <Icon size={16} className="shrink-0 text-ink" />
                      <span className="text-md font-semibold text-ink">{s.label}</span>
                      {!on && n > 0 && (
                        <span className="font-mono text-2xs text-ink-3">
                          {n} {n === 1 ? 'role' : 'roles'}
                        </span>
                      )}
                      <span className="flex-1" />
                      {on && <span className="size-[14px] shrink-0 rounded-full border-4 border-ink bg-ink" />}
                    </span>
                    <span className="text-xs leading-[15px] text-ink-2">{s.sub}</span>
                  </button>
                );
              })}
            </div>
          </Panel>

          <Panel>
            <PanelHeader
              title="Auto score weights"
              divider
              actions={
                <>
                  <span className={cx('font-mono text-xs', total === 100 ? 'text-ink-3' : 'text-research')}>
                    total {total}%
                  </span>
                  {wDirty && (
                    <>
                      <button
                        type="button"
                        className="text-sm font-medium text-ink-2 hover:text-ink"
                        onClick={() => setW(weights)}
                      >
                        Undo
                      </button>
                      <button
                        type="button"
                        disabled={saveW.isPending}
                        onClick={() => w && saveW.mutate(w)}
                        className="rounded-lg border border-ink bg-ink px-[11px] py-[5px] text-sm font-medium whitespace-nowrap text-surface disabled:opacity-50"
                      >
                        Save weights
                      </button>
                    </>
                  )}
                </>
              }
            />
            <div className="flex flex-col gap-[14px] px-[18px] pt-[14px] pb-[18px]">
              {w &&
                WEIGHTS.map((x) => {
                  const pct = Math.round(w[x.key] * 100);
                  return (
                    <div key={x.key} className="flex items-center gap-4">
                      <div className="flex w-[230px] max-w-[40%] shrink-0 flex-col gap-px">
                        <span className="text-sm font-medium text-ink">{x.label}</span>
                        <span className="text-2xs text-ink-3">{x.sub}</span>
                      </div>
                      <input
                        type="range"
                        aria-label={x.label}
                        min={0}
                        max={50}
                        value={Math.min(50, pct)}
                        onChange={(e) => setW({ ...w, [x.key]: Number(e.target.value) / 100 })}
                        style={{
                          background: `linear-gradient(to right, var(--color-ink) ${(Math.min(50, pct) / 50) * 100}%, var(--color-sunken) 0)`,
                        }}
                        className="h-1.5 min-w-[120px] flex-1 cursor-pointer appearance-none rounded-[3px] [&::-webkit-slider-thumb]:size-4 [&::-webkit-slider-thumb]:appearance-none [&::-webkit-slider-thumb]:rounded-full [&::-webkit-slider-thumb]:border-2 [&::-webkit-slider-thumb]:border-solid [&::-webkit-slider-thumb]:border-ink [&::-webkit-slider-thumb]:bg-surface"
                      />
                      <span className="w-10 shrink-0 text-right font-mono text-sm font-semibold text-ink">{pct}%</span>
                    </div>
                  );
                })}
              {wDirty && (
                <div className="text-2xs text-ink-3">
                  Weights are scaled to 100% when saved. Roles on another strategy use their own mix.
                </div>
              )}
            </div>
          </Panel>

          <Panel>
            <PanelHeader
              title="Rules per role"
              divider
              actions={
                <button
                  type="button"
                  disabled
                  title="Roles come from the crew; custom roles come later"
                  className="inline-flex cursor-not-allowed items-center gap-1.5 rounded-lg border border-border-strong bg-surface px-[11px] py-1.5 text-sm font-medium whitespace-nowrap text-ink opacity-60"
                >
                  <Plus size={14} /> Add rule
                </button>
              }
            />
            <div className="overflow-x-auto">
              <div className="min-w-[700px]">
                <div className="flex gap-3 border-b border-border bg-bg px-4 py-2 text-xs font-medium text-ink-3">
                  <span className="w-[170px] shrink-0">Role</span>
                  <span className="min-w-0 flex-1">Allowed models</span>
                  <span className="w-[80px] shrink-0">Floor</span>
                  <span className="w-[110px] shrink-0">Strategy</span>
                  <span className="w-[110px] shrink-0">Last pick</span>
                </div>
                {roles.map((r) => (
                  <RoleRow
                    key={r.role}
                    r={r}
                    models={models}
                    last={lastPick[r.role]}
                    onChange={(patch) => setRole.mutate({ ...r, ...patch })}
                  />
                ))}
                <div className="flex items-center gap-2 bg-bg px-4 py-2.5">
                  <Lock size={13} className="shrink-0 text-ink-3" />
                  <span className="text-xs leading-[15px] text-ink-2">
                    Locked rules: test code never uses the provider that wrote the module, and analysts A and B always
                    run on different providers.
                  </span>
                </div>
              </div>
            </div>
          </Panel>
        </div>

        <div className="flex w-full shrink-0 flex-col gap-5 @min-[1040px]:w-[380px]">
          <TokenSavers />
          <Panel>
            <PanelHeader
              title="Try the router"
              divider
              actions={<span className="rounded-sm bg-qa-soft px-1.5 py-0.5 text-xs font-medium text-qa">live</span>}
            />
            <div className="flex flex-col gap-2 border-b border-border px-4 py-3">
              <label className="flex items-center gap-2.5">
                <span className="w-10 shrink-0 text-xs text-ink-3">Task</span>
                <input
                  className="h-[28px] min-w-0 flex-1 rounded-lg border border-border-strong bg-surface px-[9px] text-sm text-ink outline-none focus:border-plan"
                  value={simTask}
                  onChange={(e) => setSimTask(e.target.value)}
                />
              </label>
              <label className="flex items-center gap-2.5">
                <span className="w-10 shrink-0 text-xs text-ink-3">Role</span>
                <Select
                  size="sm"
                  wrapClassName="min-w-0 flex-1"
                  value={simRole}
                  onChange={(e) => setSimRole(e.target.value)}
                >
                  {roles.map((r) => (
                    <option key={r.role} value={r.role}>
                      {r.label} · {r.effort}
                    </option>
                  ))}
                </Select>
              </label>
              <label className="flex items-center gap-2.5">
                <span className="w-10 shrink-0 text-xs text-ink-3">App</span>
                <Select
                  size="sm"
                  wrapClassName="min-w-0 flex-1"
                  value={simApp}
                  onChange={(e) => setSimApp(e.target.value)}
                >
                  <option value="">No app · any folder</option>
                  {apps.map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.name}
                    </option>
                  ))}
                </Select>
              </label>
            </div>
            {sim.data && (
              <div className="flex flex-col gap-2.5 p-4">
                {picked ? (
                  <div className="flex items-center gap-2.5 rounded-xl bg-qa-soft p-3">
                    <CircleCheck size={18} className="shrink-0 text-qa" />
                    <div className="flex min-w-0 flex-col gap-0.5">
                      <span className="text-[15px] font-semibold text-qa-ink">
                        {modelLabel(picked.model)} · {simRoleCfg?.effort}
                      </span>
                      <span className="truncate text-xs text-qa-ink">
                        on {accLabel(picked.accountId)} · score {picked.score.toFixed(2)}
                      </span>
                    </div>
                  </div>
                ) : (
                  <div className="flex items-center gap-2.5 rounded-xl bg-research-soft p-3">
                    <CircleAlert size={18} className="shrink-0 text-research" />
                    <span className="text-sm font-medium text-research">
                      {sim.data.waitUntil
                        ? `Would wait until ${new Date(sim.data.waitUntil).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`
                        : 'No account can run this now'}
                    </span>
                  </div>
                )}
                {picked &&
                  WEIGHTS.map((x) => {
                    const v = picked.parts[x.key];
                    return (
                      <div key={x.key} className="flex items-center gap-2.5">
                        <span className="w-[100px] shrink-0 text-xs text-ink-2">{x.short}</span>
                        <span className="h-[5px] min-w-0 flex-1 overflow-hidden rounded-[3px] bg-sunken">
                          <span
                            className="block h-full rounded-[3px] bg-qa"
                            style={{ width: `${Math.max(0, Math.min(1, v ?? 0)) * 100}%` }}
                          />
                        </span>
                        <span className="w-[34px] shrink-0 text-right font-mono text-xs text-ink">
                          {v === undefined ? '—' : v.toFixed(2)}
                        </span>
                      </div>
                    );
                  })}
                {picked && !Object.keys(picked.parts).length && (
                  <div className="text-xs text-ink-3">Picked by a fixed rule, not by score.</div>
                )}
                {!picked &&
                  sim.data.reasons
                    .filter((r) => r.factor !== 'skipped' && r.factor !== 'blocked')
                    .map((r) => (
                      <div key={r.text} className="text-xs text-ink-2">
                        {r.text}
                      </div>
                    ))}
                {(sim.data.runnersUp.length > 0 || skipped.length > 0) && (
                  <div className="text-2xs font-semibold tracking-[0.6px] text-ink-3 uppercase">Runners-up</div>
                )}
                {sim.data.runnersUp.map((c) => (
                  <div key={`${c.accountId}|${c.model}`} className="flex items-start gap-2">
                    <div className="flex min-w-0 flex-1 flex-col gap-px">
                      <span className="text-sm font-medium text-ink">
                        {modelLabel(c.model)} · {simRoleCfg?.effort}
                      </span>
                      <span className="truncate text-xs text-ink-3">
                        on {accLabel(c.accountId)}
                        {picked ? ` · ${why(c)}` : ''}
                      </span>
                    </div>
                    <span className="font-mono text-xs text-ink-2">{c.score.toFixed(2)}</span>
                  </div>
                ))}
                {skipped.map((r) => {
                  const i = r.text.indexOf(': ');
                  return (
                    <div key={r.text} className="flex items-start gap-2">
                      <div className="flex min-w-0 flex-1 flex-col gap-px">
                        <span className="truncate text-sm font-medium text-ink">
                          {i > 0 ? r.text.slice(0, i) : r.text}
                        </span>
                        {i > 0 && <span className="text-xs text-ink-3">{r.text.slice(i + 2)}</span>}
                      </div>
                      <span className="font-mono text-xs text-ink-2">—</span>
                    </div>
                  );
                })}
              </div>
            )}
          </Panel>
        </div>
      </div>
    </div>
  );
}

type Model = { id: string; provider: string; label: string; tier: number };

function RoleRow({
  r,
  models,
  last,
  onChange,
}: {
  r: RoleConfig;
  models: Model[];
  last?: string;
  onChange: (patch: Partial<RoleConfig>) => void;
}) {
  const allowed = [...new Set([...r.models, ...(r.fallback ? [r.fallback] : [])])];
  const home = models.find((m) => m.id === r.models[0])?.provider ?? 'claude';
  const tierName = (t: number) => {
    const m = models.find((x) => x.tier === t && x.provider === home) ?? models.find((x) => x.tier === t);
    return m ? shortName(m.label) : `tier ${t}`;
  };
  const lastModel = last ? models.find((m) => m.id === last) : undefined;
  return (
    <div className="flex min-h-[45.5px] items-center gap-3 border-b border-border px-4 py-[9px]">
      <span className="flex w-[170px] shrink-0 items-center gap-2">
        <Avatar team={r.team} size={28} />
        <span className="min-w-0 text-sm font-medium text-ink">{r.label}</span>
      </span>
      <span className="flex min-w-0 flex-1 flex-wrap items-center gap-[5px]">
        {allowed.map((id) => {
          const m = models.find((x) => x.id === id);
          return (
            <span
              key={id}
              className={cx(
                'rounded-md px-[7px] py-[3px] text-xs font-medium whitespace-nowrap',
                m?.provider === 'claude' ? 'bg-claude-chip text-claude-ink' : 'bg-sunken text-ink',
              )}
            >
              {m?.label ?? id}
            </span>
          );
        })}
        {r.mustDifferFrom && (
          <Lock
            size={11}
            className="shrink-0 text-ink-3"
            aria-label={`Must use a different provider from ${r.mustDifferFrom}`}
          />
        )}
      </span>
      <select
        aria-label={`${r.label} floor`}
        title="Lowest model tier this role may use"
        value={r.floor}
        onChange={(e) => onChange({ floor: Number(e.target.value) })}
        className="w-[80px] shrink-0 cursor-pointer appearance-none truncate bg-transparent text-sm text-ink-2 outline-none hover:text-ink"
      >
        {[1, 2, 3, 4, 5].map((t) => (
          <option key={t} value={t}>
            {tierName(t)}
          </option>
        ))}
      </select>
      <select
        aria-label={`${r.label} strategy`}
        value={r.strategy}
        onChange={(e) => onChange({ strategy: e.target.value as Strategy })}
        className="w-[110px] shrink-0 cursor-pointer appearance-none truncate bg-transparent text-sm text-ink outline-none"
      >
        {STRATEGIES.map((s) => (
          <option key={s.id} value={s.id}>
            {s.label}
          </option>
        ))}
      </select>
      <span
        className={cx(
          'w-[110px] shrink-0 truncate text-sm font-medium',
          !lastModel ? 'text-ink-3' : lastModel.provider === 'claude' ? 'text-claude' : 'text-ink',
        )}
      >
        {lastModel?.label ?? '—'}
      </span>
    </div>
  );
}

/** Cache and token savers (docs/build/12-tokens-and-cache.md): step cache, shared knowledge, terse, RTK, Redis. */
function TokenSavers() {
  const trpc = useTRPC();
  const qc = useQueryClient();
  const { data: c } = useQuery(trpc.cache.settings.queryOptions());
  const [redis, setRedis] = useState<string | null>(null);
  const refresh = () => qc.invalidateQueries({ queryKey: trpc.cache.settings.queryKey() });
  const set = useMutation(
    trpc.cache.setSettings.mutationOptions({ onSuccess: refresh, onError: (e) => toast.error(e.message) }),
  );
  const clear = useMutation(
    trpc.cache.clear.mutationOptions({
      onSuccess: () => {
        toast.success('Cache cleared: the next run of every step is a real one');
        qc.invalidateQueries({ queryKey: trpc.cache.stats.queryKey() });
      },
      onError: (e) => toast.error(e.message),
    }),
  );
  if (!c) return null;
  const rows: {
    key: 'steps' | 'shared' | 'terse' | 'rtk' | 'strictMcp' | 'isolateUser';
    label: string;
    sub: string;
    on: boolean;
  }[] = [
    { key: 'steps', label: 'Step cache', sub: 'Skip steps and checks whose inputs did not change', on: c.steps },
    { key: 'shared', label: 'Shared knowledge', sub: 'Blueprints and research from earlier apps', on: c.shared },
    {
      key: 'terse',
      label: 'Terse agent output',
      sub: 'Caveman style for chat and notes, never deliverables',
      on: c.terse,
    },
    {
      key: 'rtk',
      label: 'RTK for agent shells',
      sub: c.rtkBin ? 'Compact command output (rtk installed)' : 'rtk is not installed',
      on: c.rtk !== false && !!c.rtkBin,
    },
    { key: 'strictMcp', label: 'Only Shipwright’s MCP servers', sub: 'Claude: --strict-mcp-config', on: c.strictMcp },
    {
      key: 'isolateUser',
      label: 'Skip your own Claude setup',
      sub: 'No user hooks, plugins or skills in agent sessions',
      on: c.isolateUser,
    },
  ];
  const url = redis ?? c.redisUrl;
  return (
    <Panel>
      <PanelHeader
        title="Cache and token savers"
        divider
        actions={
          <Button kind="danger" onClick={() => clear.mutate()} disabled={clear.isPending}>
            Clear cache
          </Button>
        }
      />
      {rows.map((r) => (
        <div key={r.key} className="flex items-center gap-3 border-b border-border px-4 py-2.5">
          <div className="flex min-w-0 flex-1 flex-col">
            <span className="text-sm font-medium text-ink">{r.label}</span>
            <span className="truncate text-xs text-ink-3">{r.sub}</span>
          </div>
          <Switch label={r.label} checked={r.on} onChange={(v) => set.mutate({ [r.key]: v })} />
        </div>
      ))}
      <div className="flex flex-col gap-1.5 px-4 py-3">
        <span className="text-sm font-medium text-ink">Redis (optional, shared cache)</span>
        <div className="flex gap-2">
          <input
            className={cx(inputCls, 'min-w-0 flex-1 font-mono')}
            placeholder="redis://127.0.0.1:6379"
            value={url}
            onChange={(e) => setRedis(e.target.value)}
          />
          <Button
            disabled={set.isPending || url === c.redisUrl}
            onClick={() => set.mutate({ redisUrl: url }, { onSuccess: () => setRedis(null) })}
          >
            Save
          </Button>
        </div>
        <span className="text-2xs text-ink-3">
          Empty = SQLite only. If Redis can’t be reached, the cache stays on SQLite.
        </span>
      </div>
    </Panel>
  );
}
