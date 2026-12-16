import { useQuery } from '@tanstack/react-query';
import { ArrowUp, Clock, Link2, Lock, PiggyBank, Shuffle, Sparkles } from 'lucide-react';
import type { MouseEvent as ReactMouseEvent, ReactNode } from 'react';
import { useMemo, useRef, useState } from 'react';
import { ResponsiveContainer, Sankey } from 'recharts';
import { modelTone } from '../components/SessionDetail';
import { Avatar, Button, Mascot, Panel, PanelHeader } from '../components/ui';
import { cx, fmtTime, fmtUsd } from '../lib/format';
import { tokenVar } from '../lib/theme';
import { useTRPC } from '../lib/trpc';
import { AgentsHeader, AppFilter, EmptyLine, Seg } from './AgentsBoard';

/** Agent bands take their team colour (frame 19). Ink-coloured entries follow the theme. */
const TEAM_HEX: Record<string, string> = {
  rivet: tokenVar('ink'),
  product: tokenVar('research'),
  design: tokenVar('plan'),
  qa: tokenVar('qa'),
  mobile: tokenVar('dev'),
  backend: tokenVar('backend'),
  devops: tokenVar('ink-2'),
  marketing: tokenVar('mkt'),
};

/** Model nodes: Claude in browns, Codex in inks (frame 19). */
const MODEL_HEX: Record<string, string> = {
  // Fable and Haiku sit either side of the Claude browns: mixed from the tokens so they follow the theme.
  fable: 'color-mix(in srgb, var(--color-claude-ink) 70%, var(--color-ink))',
  opus: tokenVar('claude-ink'),
  sonnet: tokenVar('claude'),
  haiku: 'color-mix(in srgb, var(--color-claude) 55%, var(--color-surface))',
  'gpt-6.2-astra': tokenVar('ink-2'),
  'gpt-6.2-sol': tokenVar('ink'),
  'gpt-6.1-terra': tokenVar('ink-3'),
  'gpt-6-luna': tokenVar('border-strong'),
};

/** 78.1M / 640k: one decimal in millions, as the design prints session tokens. */
const fmtM = (n: number) =>
  n >= 100_000 ? `${(n / 1e6).toFixed(1)}M` : n >= 1000 ? `${Math.round(n / 1000)}k` : `${n}`;

/** Which reason explains a pick, and the icon for it. */
const WHY_ORDER = [
  'floor',
  'rule',
  'fallback',
  'chain',
  'overflow',
  'provider',
  'cache',
  'cost',
  'reset',
  'none',
  'quota',
];
const WHY_ICON: Record<string, ReactNode> = {
  floor: <ArrowUp size={12} />,
  rule: <Lock size={12} />,
  fallback: <Shuffle size={12} />,
  chain: <Shuffle size={12} />,
  overflow: <Shuffle size={12} />,
  provider: <Shuffle size={12} />,
  cache: <Sparkles size={12} />,
  cost: <PiggyBank size={12} />,
  reset: <Clock size={12} />,
  none: <Clock size={12} />,
};

type Node = { name: string; side: 'agent' | 'model'; label: string; color: string; tokens: number; team?: string };
type Flow = { source: number; target: number; value: number; tasks: string[] };

/** The task with the role's own label taken out ("P2 Research · Reconcile and verdict" → "P2 Research"). */
function withoutLabel(task: string, label: string): string {
  const esc = label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return task
    .replace(new RegExp(esc, 'gi'), '')
    .split('·')
    .map((part) => part.trim())
    .filter(Boolean)
    .join(' · ');
}

/** Model usage for every app at /agents/usage, or one app's at /apps/$appId/agents/usage (`appId`, no app picker). */
export function ModelUsage({ appId: scope }: { appId?: string }) {
  const trpc = useTRPC();
  // Models with a call in flight right now: their row glows.
  const { data: allSessions } = useQuery({ ...trpc.sessions.list.queryOptions({}), refetchInterval: 4_000 });
  const liveModels = new Set(
    (allSessions ?? []).filter((x) => ['starting', 'running'].includes(x.state)).map((x) => x.model),
  );
  const [days, setDays] = useState(30);
  const [picked, setPicked] = useState<string | undefined>();
  const appId = scope ?? picked;
  const [allDecisions, setAllDecisions] = useState(false);
  const [hover, setHover] = useState<{ index: number; x: number; y: number } | null>(null);
  const chartRef = useRef<HTMLDivElement>(null);
  const { data: rows = [] } = useQuery(trpc.sessions.usage.queryOptions({ days, appId }));
  const { data: decisionsRaw = [] } = useQuery(trpc.routing.decisions.queryOptions({ limit: 2000 }));
  const { data: models = [] } = useQuery(trpc.routing.models.queryOptions());
  const { data: roles = [] } = useQuery(trpc.routing.roles.queryOptions());
  const { data: apps = [] } = useQuery(trpc.apps.list.queryOptions());
  const { data: saved } = useQuery(trpc.cache.stats.queryOptions({ days, appId }));
  const { data: free } = useQuery(trpc.free.overview.queryOptions({ fresh: false }));
  const { data: handoffs } = useQuery(trpc.sessions.handoffs.queryOptions({ days, appId }));
  const appName = apps.find((a) => a.id === appId)?.name;
  const onApp = appName ? ` on ${appName}` : '';

  const since = new Date(Date.now() - days * 86_400_000).toISOString();
  const today = new Date().toDateString();
  const roleOf = (id: string) => roles.find((r) => r.role === id);
  const modelOf = (id: string) => models.find((m) => m.id === id);

  const u = useMemo(() => {
    const tok = (s: (typeof rows)[number]) => s.freshTokens + s.cacheReadTokens;
    const total = rows.reduce((a, s) => a + tok(s), 0);
    const claude = rows.filter((s) => s.cli === 'claude').reduce((a, s) => a + tok(s), 0);
    const fresh = rows.reduce((a, s) => a + s.freshTokens, 0);
    const cache = rows.reduce((a, s) => a + s.cacheReadTokens, 0);
    const opus = models.find((m) => m.id === 'opus');
    const opusCost = opus
      ? rows.reduce(
          (a, s) =>
            a +
            (s.freshTokens * opus.price.input +
              s.cacheReadTokens * opus.price.cacheRead +
              s.outputTokens * opus.price.output) /
              1e6,
          0,
        )
      : 0;
    const actual = rows.reduce((a, s) => a + s.costUsd, 0);

    // Agent → model flows (session tokens), with the tasks behind each band.
    const byRole = new Map<string, number>();
    const byModel = new Map<string, { tokens: number; cost: number; provider: string }>();
    const flows = new Map<string, { role: string; model: string; tokens: number; tasks: Set<string> }>();
    for (const s of rows) {
      const t = tok(s);
      byRole.set(s.role, (byRole.get(s.role) ?? 0) + t);
      const m = byModel.get(s.model) ?? { tokens: 0, cost: 0, provider: s.cli };
      m.tokens += t;
      m.cost += s.costUsd;
      byModel.set(s.model, m);
      const k = `${s.role}\u0000${s.model}`;
      const f = flows.get(k) ?? { role: s.role, model: s.model, tokens: 0, tasks: new Set<string>() };
      f.tokens += t;
      f.tasks.add(s.task);
      flows.set(k, f);
    }
    const agentIds = [...byRole.entries()].filter(([, t]) => t > 0).sort((a, b) => b[1] - a[1]);
    const modelIds = [...byModel.entries()].filter(([, m]) => m.tokens > 0).sort((a, b) => b[1].tokens - a[1].tokens);
    const nodes: Node[] = [
      ...agentIds.map(([role, tokens]) => {
        const r = roles.find((x) => x.role === role);
        return {
          name: `a:${role}`,
          side: 'agent' as const,
          label: r?.label ?? role,
          team: r?.team ?? 'rivet',
          color: TEAM_HEX[r?.team ?? 'rivet'] ?? tokenVar('ink'),
          tokens,
        };
      }),
      ...modelIds.map(([id, m]) => ({
        name: `m:${id}`,
        side: 'model' as const,
        label: models.find((x) => x.id === id)?.label ?? id,
        color: MODEL_HEX[id] ?? (m.provider === 'claude' ? tokenVar('claude') : tokenVar('ink-3')),
        tokens: m.tokens,
      })),
    ];
    const idx = new Map(nodes.map((n, i) => [n.name, i]));
    const links: Flow[] = [...flows.values()]
      .filter((f) => f.tokens > 0)
      .map((f) => ({
        source: idx.get(`a:${f.role}`)!,
        target: idx.get(`m:${f.model}`)!,
        value: f.tokens,
        tasks: [...f.tasks],
      }));
    const share = modelIds.map(([id, m]) => ({ id, ...m, label: models.find((x) => x.id === id)?.label ?? id }));
    return {
      total,
      claude,
      cachePct: fresh + cache ? (cache / (fresh + cache)) * 100 : 0,
      saved: Math.max(0, opusCost - actual),
      nodes,
      links,
      share,
      agents: agentIds.length,
    };
  }, [rows, models, roles]);

  const inRange = decisionsRaw.filter((d) => d.at >= since && (!appId || d.appId === appId));
  const todays = inRange.filter((d) => new Date(d.at).toDateString() === today);
  const shown = allDecisions ? inRange : todays;
  const autoPicks = inRange.filter((d) => d.kind === 'pick').length;
  const fallbacks = inRange.filter((d) => d.kind === 'fallback').length;
  const maxShare = Math.max(1, ...u.share.map((m) => m.tokens));
  const sankeyH = Math.min(600, Math.max(300, u.agents * 58));

  const onBand = (item: unknown, type: string, e: ReactMouseEvent<SVGGraphicsElement>) => {
    const box = chartRef.current?.getBoundingClientRect();
    if (type !== 'link' || !box) return;
    setHover({ index: (item as { index: number }).index, x: e.clientX - box.left, y: e.clientY - box.top });
  };
  const hovered = hover ? u.links[hover.index] : undefined;

  const kpis: [string, ReactNode, string, string?][] = [
    ['Session tokens', fmtM(u.total), `Claude ${fmtM(u.claude)} · Codex ${fmtM(u.total - u.claude)}`],
    ['Auto picks', autoPicks, '1 per task start'],
    ['Fallbacks', fallbacks, 'next login or model after a limit'],
    [
      'Saved vs all-Opus',
      `~${u.saved >= 10 ? `$${Math.round(u.saved)}` : fmtUsd(u.saved)}`,
      'estimate, same work',
      'text-qa',
    ],
    ['Cache reads', `${Math.round(u.cachePct)}%`, 'cache-aware picks help'],
  ];

  return (
    <div className="flex flex-col gap-6">
      <AgentsHeader
        appId={scope}
        actions={
          <>
            <Seg tall value={days} onChange={setDays} items={[7, 30, 90].map((d) => ({ id: d, label: `${d} days` }))} />
            {!scope && <AppFilter value={appId} onChange={setPicked} />}
          </>
        }
      />

      <div className="overflow-hidden rounded-xl border border-border bg-surface">
        <div className="-mr-px -mb-px grid grid-cols-2 md:grid-cols-3 xl:grid-cols-5">
          {kpis.map(([label, value, sub, tone]) => (
            <div key={label} className="flex min-w-0 flex-col gap-[3px] border-r border-b border-border px-4 py-[14px]">
              <span className="truncate text-sm text-ink-2">{label}</span>
              <span className={cx('text-[22px] font-semibold tracking-[-0.4px] tabular-nums', tone ?? 'text-ink')}>
                {value}
              </span>
              <span className="truncate text-xs text-ink-3">{sub}</span>
            </div>
          ))}
        </div>
      </div>
      {free && free.saved.sessions > 0 && (
        <div className="-mt-2 flex items-center gap-2 text-sm text-ink-2" data-testid="usage-free-saved">
          <PiggyBank size={14} className="text-qa" />
          <span className="font-mono font-semibold text-qa">{fmtUsd(free.saved.usd)}</span> saved by free providers in
          the last {free.saved.days} days · {free.saved.sessions} session{free.saved.sessions === 1 ? '' : 's'} on free
          or local models (priced at the same tier on Claude's API)
        </div>
      )}

      {handoffs && handoffs.kept + handoffs.fresh + handoffs.crossed > 0 && (
        <div className="-mt-2 flex flex-wrap items-center gap-2 text-sm text-ink-2" data-testid="usage-kept-context">
          <Link2 size={14} className="text-qa" />
          {handoffs.kept > 0 ? (
            <>
              Kept context on{' '}
              {handoffs.logins.map((l, i) => (
                <span key={l.label}>
                  {i > 0 && ', '}
                  <span className="font-semibold">{l.label}</span>
                  {l.count > 1 ? ` ×${l.count}` : ''}
                </span>
              ))}
              <span>
                · <span className="font-mono font-semibold text-qa">~{fmtM(handoffs.tokensSaved)}</span> tokens not
                re-read (estimate)
              </span>
            </>
          ) : (
            <span>No limit handoff could keep its conversation</span>
          )}
          <span className="text-xs text-ink-3">
            · {handoffs.kept} kept context · {handoffs.fresh} fresh on the same CLI · {handoffs.crossed} crossed
            providers (handoff note + context pack)
          </span>
        </div>
      )}

      <div className="flex flex-col gap-5 xl:flex-row xl:items-start">
        <Panel className="min-w-0 flex-1 px-5 pb-5">
          <PanelHeader
            divider
            title="Which agent used which model"
            sub={<span className="font-mono">band = session tokens</span>}
            actions={<span className="text-xs text-ink-3">hover a band for tasks</span>}
          />
          {u.links.length === 0 ? (
            <EmptyLine>
              {scope
                ? `No agents have used tokens on ${appName ?? 'this app'} in the last ${days} days.`
                : `No sessions with tokens${onApp} in the last ${days} days.`}
            </EmptyLine>
          ) : (
            <div className="overflow-x-auto">
              <div ref={chartRef} className="relative min-w-[560px] pt-2">
                <ResponsiveContainer width="100%" height={sankeyH}>
                  <Sankey
                    data={{ nodes: u.nodes, links: u.links }}
                    nodeWidth={10}
                    nodePadding={24}
                    linkCurvature={0.5}
                    margin={{ top: 12, right: 176, bottom: 12, left: 196 }}
                    onMouseEnter={onBand}
                    onMouseLeave={() => setHover(null)}
                    node={(p) => {
                      const n = u.nodes[p.index];
                      if (!n) return <g />;
                      const cy = p.y + p.height / 2;
                      const h = Math.max(2, p.height);
                      if (n.side === 'agent')
                        return (
                          <g>
                            <rect x={p.x} y={cy - h / 2} width={p.width} height={h} rx={2} fill={n.color} />
                            <foreignObject x={p.x - 38} y={cy - 14} width={28} height={28}>
                              <Mascot team={n.team ?? 'rivet'} size={28} />
                            </foreignObject>
                            <text
                              x={p.x - 46}
                              y={cy - 2}
                              textAnchor="end"
                              fontSize={12}
                              fontWeight={600}
                              fill={tokenVar('ink')}
                            >
                              {n.label}
                            </text>
                            <text
                              x={p.x - 46}
                              y={cy + 11}
                              textAnchor="end"
                              fontSize={10}
                              fill={tokenVar('ink-3')}
                              className="font-mono"
                            >
                              {fmtM(n.tokens)}
                            </text>
                          </g>
                        );
                      const claude = modelOf(n.name.slice(2))?.provider === 'claude';
                      return (
                        <g>
                          <rect x={p.x} y={cy - h / 2} width={p.width} height={h} rx={2} fill={n.color} />
                          <text
                            x={p.x + 20}
                            y={cy - 2}
                            fontSize={13}
                            fontWeight={600}
                            fill={claude ? tokenVar('claude-ink') : tokenVar('ink')}
                          >
                            {n.label}
                          </text>
                          <text x={p.x + 20} y={cy + 12} fontSize={10} fill={tokenVar('ink-3')} className="font-mono">
                            {fmtM(n.tokens)} · {u.total ? Math.round((n.tokens / u.total) * 100) : 0}%
                          </text>
                        </g>
                      );
                    }}
                    link={(p) => {
                      const f = u.links[p.index];
                      const color = f ? (u.nodes[f.source]?.color ?? tokenVar('ink-3')) : tokenVar('ink-3');
                      return (
                        <path
                          d={`M${p.sourceX},${p.sourceY} C${p.sourceControlX},${p.sourceY} ${p.targetControlX},${p.targetY} ${p.targetX},${p.targetY}`}
                          fill="none"
                          stroke={color}
                          strokeWidth={Math.max(1, p.linkWidth)}
                          strokeOpacity={hover?.index === p.index ? 0.55 : 0.28}
                          className="cursor-pointer transition-[stroke-opacity]"
                        />
                      );
                    }}
                  />
                </ResponsiveContainer>
                {hover && hovered && (
                  <div
                    className="pointer-events-none absolute z-10 w-[240px] rounded-xl border border-border-strong bg-surface px-3 py-2.5 shadow-pop"
                    style={{
                      left: Math.min(hover.x + 14, (chartRef.current?.clientWidth ?? 600) - 250),
                      top: hover.y + 14,
                    }}
                  >
                    <div className="text-sm font-semibold text-ink">
                      {u.nodes[hovered.source]?.label} → {u.nodes[hovered.target]?.label}
                    </div>
                    <div className="mb-1.5 font-mono text-2xs text-ink-3">
                      {fmtM(hovered.value)} · {hovered.tasks.length} {hovered.tasks.length === 1 ? 'task' : 'tasks'}
                    </div>
                    {hovered.tasks.slice(0, 6).map((t) => (
                      <div key={t} className="truncate text-xs text-ink-2">
                        {t}
                      </div>
                    ))}
                    {hovered.tasks.length > 6 && (
                      <div className="text-xs text-ink-3">+{hovered.tasks.length - 6} more</div>
                    )}
                  </div>
                )}
              </div>
            </div>
          )}
        </Panel>

        {/* Rail: on xl it stays in view under the sticky tabs and fits the window; the decisions list scrolls inside. */}
        <div className="flex w-full shrink-0 flex-col gap-5 xl:sticky xl:top-[calc(var(--sticky-h,0px)_+_16px)] xl:max-h-[calc(100vh_-_56px_-_var(--sticky-h,0px)_-_40px)] xl:w-[360px]">
          <Panel className="shrink-0">
            <PanelHeader
              divider
              title="Saved by cache"
              sub={<span className="font-mono">{saved ? `${saved.backend} · ${saved.entries} entries` : ''}</span>}
            />
            <div className="grid grid-cols-2">
              {(
                [
                  ['Tokens not spent', fmtM(saved?.tokensSaved ?? 0), `~${fmtUsd(saved?.usdSaved ?? 0)} · estimate`],
                  ['Steps from cache', saved?.steps.hits ?? 0, 'agent steps not re-run'],
                  ['Checks reused', saved?.scripts.hits ?? 0, 'same code, same commands'],
                  ['Shared items', saved?.shared.hits ?? 0, 'blueprints, research, skills'],
                ] as [string, ReactNode, string][]
              ).map(([label, value, sub]) => (
                <div
                  key={label}
                  className="flex min-w-0 flex-col gap-[2px] border-b border-border px-4 py-[9px] odd:border-r"
                >
                  <span className="truncate text-xs text-ink-2">{label}</span>
                  <span className="font-mono text-md font-semibold text-qa tabular-nums">{value}</span>
                  <span className="truncate text-2xs text-ink-3">{sub}</span>
                </div>
              ))}
            </div>
            {saved?.remoteError && (
              <div className="px-4 py-2 text-xs text-ink-3">Redis not in use: {saved.remoteError}</div>
            )}
          </Panel>

          <Panel className="shrink-0">
            <PanelHeader divider title="Share and cost by model" />
            {u.share.length === 0 ? (
              <EmptyLine>No model usage yet.</EmptyLine>
            ) : (
              u.share.map((m) => {
                const plan = m.provider === 'codex' && m.cost === 0;
                const live = liveModels.has(m.id);
                return (
                  <div
                    key={m.id}
                    data-live={live || undefined}
                    className={cx(
                      'flex flex-col gap-[5px] border-b border-border px-4 py-[9px] last:border-b-0',
                      live && 'relative bg-qa-soft/40',
                    )}
                  >
                    <div className="flex items-center gap-2">
                      {live && (
                        <span
                          className="sw-glow size-2 shrink-0 rounded-full bg-qa text-qa"
                          title="Answering right now"
                        />
                      )}
                      <span className="min-w-0 flex-1 truncate text-sm font-semibold text-ink">{m.label}</span>
                      <span className="font-mono text-xs text-ink">{fmtM(m.tokens)}</span>
                      <span className={cx('w-[56px] text-right font-mono text-xs', plan ? 'text-ink-3' : 'text-ink')}>
                        {plan ? 'plan' : `$${m.cost.toFixed(2)}`}
                      </span>
                    </div>
                    <div className="h-[5px] w-full rounded-[3px] bg-sunken">
                      <div
                        className="h-[5px] rounded-[3px]"
                        style={{
                          width: `${(m.tokens / maxShare) * 100}%`,
                          background: MODEL_HEX[m.id] ?? tokenVar('ink-3'),
                        }}
                      />
                    </div>
                  </div>
                );
              })
            )}
          </Panel>

          <Panel className="flex min-h-0 flex-col">
            <PanelHeader
              divider
              className="shrink-0"
              title="Router decisions"
              sub={<span className="font-mono">{allDecisions ? `last ${days} days` : 'today'}</span>}
              actions={
                <Button onClick={() => setAllDecisions((v) => !v)} disabled={!inRange.length}>
                  {allDecisions ? `Today ${todays.length}` : `All ${inRange.length}`}
                </Button>
              }
            />
            {shown.length === 0 ? (
              <EmptyLine>
                {allDecisions
                  ? `No router decisions${onApp} in the last ${days} days.`
                  : `No router decisions${onApp} today.`}
              </EmptyLine>
            ) : (
              <div
                className={cx(
                  'xl:min-h-0 xl:overflow-y-auto',
                  allDecisions && 'max-h-[620px] overflow-y-auto xl:max-h-none',
                )}
              >
                {shown.map((d) => {
                  const r = roleOf(d.role);
                  const m = d.picked ? modelOf(d.picked.model) : undefined;
                  const why = WHY_ORDER.map((f) => d.reasons.find((x) => x.factor === f)).find(Boolean) ?? d.reasons[0];
                  const label = r?.label ?? d.role;
                  const task = withoutLabel(d.task, label);
                  return (
                    <div
                      key={`${d.at}·${d.role}·${d.task}·${d.kind}·${d.picked?.model ?? ''}`}
                      className="flex gap-[10px] border-b border-border px-4 py-[9px] last:border-b-0"
                    >
                      <Avatar team={r?.team ?? 'rivet'} size={28} />
                      <div className="flex min-w-0 flex-1 flex-col gap-[2px]">
                        <div className="flex items-center gap-1.5">
                          <span className="min-w-0 flex-1 truncate text-sm font-medium text-ink" title={label}>
                            {label}
                          </span>
                          <span className="shrink-0 font-mono text-2xs text-ink-3">{fmtTime(d.at)}</span>
                        </div>
                        {task && (
                          <div className="truncate text-xs text-ink-3" title={d.task}>
                            {task}
                          </div>
                        )}
                        <div className="flex items-center gap-1.5">
                          <span className="shrink-0 text-plan">
                            {d.kind === 'wait' ? (
                              <Clock size={12} />
                            ) : (
                              (WHY_ICON[why?.factor ?? ''] ?? <Sparkles size={12} />)
                            )}
                          </span>
                          {d.picked ? (
                            <span
                              className={cx(
                                'truncate text-sm font-semibold',
                                modelTone(m?.provider),
                                m?.provider !== 'claude' && 'text-ink!',
                              )}
                            >
                              {m?.label ?? d.picked.model}
                            </span>
                          ) : (
                            <span className="text-sm font-semibold text-research">Waited</span>
                          )}
                        </div>
                        {why && <div className="text-xs text-ink-2">{why.text}</div>}
                      </div>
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
