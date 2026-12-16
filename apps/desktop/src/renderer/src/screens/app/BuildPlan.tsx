import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate, useParams } from '@tanstack/react-router';
import {
  CircleCheck,
  CircleX,
  KeyRound,
  MessageSquare,
  Play,
  SlidersHorizontal,
  TriangleAlert,
  UserRound,
  Wallet,
} from 'lucide-react';
import type { ReactNode } from 'react';
import { useState } from 'react';
import { toast } from 'sonner';
import { AddSecretDialog } from '../../components/AddSecretDialog';
import { AgentText } from '../../components/AgentText';
import { useApp } from '../../components/AppHeader';
import { RequirementsStrip } from '../../components/RequirementsStrip';
import { StickyHeader, stickyRail } from '../../components/StickyHeader';
import { Avatar, Button, Empty, Panel, PanelHeader, Strip, StripCell, TableHead, Tag } from '../../components/ui';
import { cx, fmtTokens } from '../../lib/format';
import { useTRPC } from '../../lib/trpc';
import {
  type ModelInfo,
  type Phase,
  type RoleConfig,
  type Step,
  soonGroups,
  stackText,
  sumSteps,
  toRun,
  usd,
  type View,
  type WokenRole,
  whyBullets,
} from './buildplan/derive';
import { TechLeadCard } from './pipeline/TechLead';

type Preset = 'thrifty' | 'balanced' | 'quality';

/** Phase dots in the team colour of the phase's main crew, as in the design. */
const PHASE_DOT: Record<string, string> = {
  P0: 'bg-ink',
  P2: 'bg-research',
  P3: 'bg-plan',
  P4: 'bg-plan',
  P5: 'bg-dev',
  P6: 'bg-ship',
  P7: 'bg-ship',
  marketing: 'bg-mkt',
};

const STATUS_TAG: Record<string, { label: string; tone: 'qa' | 'plan' | 'research' | 'dev' | 'neutral' }> = {
  approved: { label: 'Signed', tone: 'qa' },
  running: { label: 'Running', tone: 'plan' },
  gate: { label: 'At gate', tone: 'research' },
  blocked: { label: 'Blocked', tone: 'dev' },
  rejected: { label: 'Re-running', tone: 'dev' },
};

const PRESETS: { id: Preset; label: string; body: string }[] = [
  {
    id: 'thrifty',
    label: 'Thrifty',
    body: 'Every role one model tier down (Opus → Sonnet, Sonnet → Haiku, GPT-6.2-Sol → GPT-6-Luna) and one effort step lower. Expect more fix loops.',
  },
  { id: 'balanced', label: 'Balanced', body: 'Opus for judgment, Sonnet to build, Codex to test.' },
  {
    id: 'quality',
    label: 'Quality',
    body: 'Every role one tier up (Sonnet → Opus, GPT-6.2-Sol → GPT-6.2-Astra) and one effort step higher.',
  },
];

export function BuildPlan() {
  const { appId } = useParams({ strict: false }) as { appId: string };
  const trpc = useTRPC();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const { app } = useApp(appId);

  const viewQ = useQuery({ ...trpc.pipeline.view.queryOptions({ appId }), refetchInterval: 10_000 });
  const view = viewQ.data;
  const { data: preset } = useQuery(trpc.routing.preset.queryOptions());
  const { data: roles = [] } = useQuery(trpc.routing.roles.queryOptions());
  const { data: models = [] } = useQuery(trpc.routing.models.queryOptions());
  const { data: stack } = useQuery(trpc.library.stack.queryOptions({ appId }));
  const discovery = view?.discovery ?? true;
  const { data: plan } = useQuery({
    ...trpc.apps.plan.queryOptions({ stack: stack!, discovery }),
    enabled: !!stack && !!view,
  });
  const checksQ = useQuery(trpc.machine.check.queryOptions());
  const { data: needs = [] } = useQuery(trpc.needs.list.queryOptions());

  const refreshPlan = () => {
    for (const k of [trpc.pipeline.pathKey(), trpc.routing.pathKey(), trpc.apps.pathKey()])
      void qc.invalidateQueries({ queryKey: k });
  };

  const start = useMutation(
    trpc.pipeline.start.mutationOptions({
      onSuccess: (v) => {
        const p = v.phases.find((x) => x.id === v.current);
        toast.success(`${p?.name ?? 'The plan'} started`, { description: 'Follow it on the Pipeline.' });
        refreshPlan();
        void navigate({ to: '/apps/$appId', params: { appId } });
      },
      onError: (e) => toast.error(e.message),
    }),
  );
  const applyPreset = useMutation(
    trpc.routing.applyPreset.mutationOptions({
      onSuccess: (_r, input) => {
        toast.success(`${PRESETS.find((p) => p.id === input.preset)?.label} preset applied`, {
          description: 'Every role now uses its model and effort; estimates updated.',
        });
        refreshPlan();
      },
      onError: (e) => toast.error(e.message),
    }),
  );
  const setDiscovery = useMutation(
    trpc.pipeline.setDiscovery.mutationOptions({ onSuccess: refreshPlan, onError: (e) => toast.error(e.message) }),
  );

  if (viewQ.isError)
    return (
      <Empty
        title="This app has no plan"
        body={viewQ.error.message}
        action={
          <Link to="/" className="text-sm text-plan">
            Back to Home
          </Link>
        }
      />
    );
  if (!view) return <div className="py-10 text-center text-sm text-ink-3">Loading the plan…</div>;

  const phases = view.phases;
  const remaining = phases.filter(toRun);
  const runSteps = remaining.flatMap((p) => p.steps);
  const total = sumSteps(runSteps);
  const gates = remaining.filter((p) => p.gate).map((p) => p.gate as string);
  const nextPhase = phases.find((p) => p.id === view.next) ?? null;
  const usedProviders = new Set(runSteps.map((s) => s.estimate.provider));

  // Machine checks that matter for this run: the CLIs of the providers the next phases use.
  const checks = (checksQ.data ?? []).filter(
    (c) => (c.id === 'claude' || c.id === 'codex') && usedProviders.has(c.id) && c.status !== 'ok',
  );
  const blockers = checks.filter((c) => c.status === 'missing' || c.status === 'error');
  const appNeeds = needs.filter((n) => n.appId === appId && n.status !== 'resolved');

  const current = phases.find((p) => p.id === view.current);
  const reason: ReactNode = blockers.length ? (
    `Fix ${blockers.length === 1 ? 'the blocker' : `${blockers.length} blockers`} under Before you start first.`
  ) : current ? (
    <>
      {current.name} is {current.status === 'gate' ? `waiting at ${current.gate}` : current.status}.{' '}
      <Link to="/apps/$appId" params={{ appId }} className="text-plan">
        Open the Pipeline
      </Link>
    </>
  ) : !view.next ? (
    view.done ? (
      'Every phase is signed off: the app is built, released to testers and its store pack is approved.'
    ) : (
      'Nothing can start yet. Open the Pipeline to see why.'
    )
  ) : null;
  const canStart = !reason && (view.next === 'P2' || view.next === 'P3');

  const presetId: Preset = (preset as Preset | undefined) ?? 'balanced';
  const presetLabel = PRESETS.find((p) => p.id === presetId)?.label ?? 'Balanced';

  return (
    <div className="flex w-full flex-col gap-6">
      {/* ---------- header ---------- */}
      <StickyHeader className="flex w-full flex-wrap items-center gap-3.5 pb-4">
        <Avatar team="rivet" size={52} />
        <div className="flex min-w-[280px] flex-1 flex-col gap-1">
          <div className="font-mono text-2xs text-ink-3">New app · step 5 · Review plan &amp; start</div>
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="m-0 text-[22px] font-semibold tracking-[-0.4px] text-ink">
              Recommended build plan for {view.app.name}
            </h1>
            <Tag tone={presetId === 'balanced' ? 'qa' : 'neutral'}>
              {presetId === 'balanced' ? 'Balanced · recommended' : `${presetLabel} preset`}
            </Tag>
          </div>
          <p className="m-0 w-full text-sm leading-[17px] text-ink-2">
            Rivet picked a model, effort and fallback for every role from your intake: {stackText(stack)}
            {plan ? `, ${plan.woken.length} roles` : ''}.{' '}
            {discovery
              ? 'Discovery is on: two analysts research on their own and a reconcile agent gives the G2 verdict before Plan.'
              : 'Discovery is off: Research is skipped and Plan starts from your intake.'}{' '}
            Nothing runs until you approve.
          </p>
        </div>
        <div className="flex flex-col items-end gap-1.5">
          <div className="flex flex-wrap items-center gap-2.5">
            <Button size="md" onClick={() => void navigate({ to: '/settings/models' })}>
              <SlidersHorizontal size={14} />
              Customize roles
            </Button>
            <Button
              kind="primary"
              size="md"
              disabled={!canStart || start.isPending}
              title={typeof reason === 'string' ? reason : undefined}
              onClick={() => (view.next === 'P2' || view.next === 'P3') && start.mutate({ appId, phase: view.next })}
            >
              <Play size={14} />
              {start.isPending ? 'Starting…' : 'Approve plan and start'}
            </Button>
          </div>
          {reason && <div className="max-w-[420px] text-right text-xs text-ink-3">{reason}</div>}
        </div>
      </StickyHeader>

      {/* ---------- estimate strip ---------- */}
      <Strip className="grid-cols-2 md:grid-cols-3 lg:grid-cols-5 [&>*]:-mr-px [&>*]:-mb-px">
        <StripCell
          size="md"
          label="Estimated cost"
          value={usd(total.usd)}
          sub={`estimate · API-equivalent · ${remaining.map((p) => p.id).join('–') || 'nothing left'}`}
        />
        <StripCell
          size="md"
          label="Claude tokens"
          value={fmtTokens(total.claudeTokens)}
          sub="estimate · fresh, half of each role's cap"
        />
        <StripCell
          size="md"
          label="Codex tokens"
          value={fmtTokens(total.codexTokens)}
          sub="estimate · on your ChatGPT plan quota"
        />
        <StripCell
          size="md"
          label="Gates you review"
          value={gates.length}
          sub={gates.length ? `${gates.join(' · ')} · each waits for you` : 'none · autopilot passes them'}
        />
        <StripCell
          size="md"
          label="Runs first"
          value={nextPhase?.name ?? '—'}
          sub={nextPhase ? firstWave(nextPhase.steps) : 'nothing to start'}
        />
      </Strip>

      <RequirementsStrip appId={appId} phase={null} />

      <div className="flex w-full flex-col gap-5 xl:flex-row xl:items-start">
        {/* ---------- main column ---------- */}
        <div className="flex min-w-0 flex-1 flex-col gap-5">
          <Workflow
            view={view}
            woken={plan?.woken ?? []}
            models={models}
            roles={roles}
            total={total}
            gates={gates.length}
            onDiscovery={(on) => setDiscovery.mutate({ appId, on })}
            discoveryPending={setDiscovery.isPending}
          />
          <Why
            bullets={whyBullets({ woken: plan?.woken ?? [], models, roles, steps: runSteps, discovery })}
            loading={!plan}
          />
        </div>

        {/* ---------- right rail ---------- */}
        <div className={cx('flex w-full shrink-0 flex-col gap-4 xl:w-[360px]', stickyRail)}>
          <Presets
            current={presetId}
            usd={total.usd}
            pending={applyPreset.isPending ? applyPreset.variables?.preset : undefined}
            onPick={(p) => applyPreset.mutate({ preset: p })}
          />
          <TechLeadCard lead={view?.techLead} compact />
          <BeforeYouStart
            appId={appId}
            checks={checks}
            checking={checksQ.isLoading}
            needs={appNeeds}
            steps={runSteps}
            budgetUsd={app?.budgetUsd ?? null}
            spentUsd={app?.spend.costUsd ?? 0}
            estimateUsd={total.usd}
            onRecheck={() => void qc.invalidateQueries({ queryKey: trpc.machine.check.queryKey() })}
          />
        </div>
      </div>
    </div>
  );
}

/** "Analyst A ∥ Analyst B → Reconcile" from the step order. */
function firstWave(steps: Step[]): string {
  const first = steps.filter((s) => !s.after.length).map((s) => s.label);
  const rest = steps.filter((s) => s.after.length).map((s) => s.label);
  return [first.join(' ∥ '), ...rest].filter(Boolean).join(' → ');
}

// ---------- Recommended workflow ----------

const ROW = 'flex w-full items-start gap-3.5 border-b border-border px-[18px] py-3';
const COL_TOKENS = 'w-[90px] shrink-0 text-right font-mono text-xs text-ink';
const COL_COST = 'w-16 shrink-0 text-right font-mono text-sm font-semibold text-ink';
const COL_GATE = 'w-16 shrink-0 text-right font-mono text-xs text-ink-2';
const AGENTS = 'grid min-w-0 flex-1 grid-cols-[repeat(auto-fill,minmax(170px,1fr))] gap-x-3 gap-y-1.5';

function Workflow({
  view,
  woken,
  models,
  roles,
  total,
  gates,
  onDiscovery,
  discoveryPending,
}: {
  view: View;
  woken: WokenRole[];
  models: ModelInfo[];
  roles: RoleConfig[];
  total: ReturnType<typeof sumSteps>;
  gates: number;
  onDiscovery: (on: boolean) => void;
  discoveryPending: boolean;
}) {
  const inSteps = new Set(view.phases.flatMap((p) => p.steps.map((s) => s.agentRole)));
  const groups = soonGroups(woken, inSteps);
  const p2 = view.phases.find((p) => p.id === 'P2');
  const qaInPlan = view.phases.find((p) => p.id === 'P3')?.steps.find((s) => s.team === 'qa');
  const fallbackOf = (role: string) => {
    const f = roles.find((r) => r.role === role)?.fallback;
    return f ? (models.find((m) => m.id === f)?.label ?? f) : null;
  };

  return (
    <Panel>
      <PanelHeader
        title="Recommended workflow"
        sub={
          p2?.status === 'skipped' ? <span className="font-mono text-xs text-ink-3">P2 Research skipped</span> : null
        }
        actions={
          qaInPlan ? (
            <span className="text-xs text-qa">{qaInPlan.label} checks every acceptance criterion at Plan</span>
          ) : null
        }
      />
      <TableHead className="gap-3.5">
        <span className="w-[120px] shrink-0">Phase</span>
        <span className="min-w-0 flex-1">Agents and models</span>
        <span className="w-[90px] shrink-0 text-right">Tokens</span>
        <span className="w-16 shrink-0 text-right">Cost</span>
        <span className="w-16 shrink-0 text-right">Gate</span>
      </TableHead>

      {view.phases.map((p) => {
        if (p.id === 'P0')
          return (
            <div key={p.id} className={ROW}>
              <PhaseCell id={p.id} name={p.name} />
              <div className={AGENTS}>
                <Agent
                  team="rivet"
                  label="You"
                  sub={p.status === 'approved' ? 'answers saved' : 'intake not written yet'}
                  claude
                />
              </div>
              <span className={COL_TOKENS}>—</span>
              <span className={COL_COST}>$0</span>
              <span className={COL_GATE}>—</span>
            </div>
          );
        if (p.soon) {
          const g = groups[p.id as 'P4' | 'P5' | 'P6' | 'P7'] ?? [];
          return (
            <SoonRow
              key={p.id}
              id={p.id}
              name={p.name}
              soon={p.soon}
              gate={p.gate}
              roles={g}
              models={models}
              output={p.output}
            />
          );
        }
        return (
          <PhaseRow key={p.id} phase={p} fallbackOf={fallbackOf} onDiscovery={onDiscovery} pending={discoveryPending} />
        );
      })}

      {groups.marketing.length > 0 && (
        <SoonRow
          id="marketing"
          name="Marketing"
          code="beside"
          soon="P6 and P7"
          gate={null}
          roles={groups.marketing}
          models={models}
          output="positioning, ASO, SEO"
          tint="bg-mkt-tint"
        />
      )}

      <div className="flex w-full items-start gap-3.5 bg-bg px-[18px] py-3">
        <span className="w-[120px] shrink-0 text-md font-semibold text-ink">Total</span>
        <span className="min-w-0 flex-1 text-xs text-ink-3">
          Estimate for the phases that can run now: Claude {fmtTokens(total.claudeTokens)} fresh · Codex{' '}
          {fmtTokens(total.codexTokens)} on plan quota. Store connect is off: nothing is submitted to the stores.
        </span>
        <span className={cx(COL_TOKENS, 'font-semibold')}>{fmtTokens(total.claudeTokens + total.codexTokens)}</span>
        <span className={cx(COL_COST, 'font-bold')}>{usd(total.usd)}</span>
        <span className={cx(COL_GATE, 'font-semibold text-ink')}>
          {gates} {gates === 1 ? 'gate' : 'gates'}
        </span>
      </div>
    </Panel>
  );
}

function PhaseCell({ id, name, code, tag }: { id: string; name: string; code?: string; tag?: ReactNode }) {
  return (
    <div className="flex w-[120px] shrink-0 flex-col gap-1 pt-[7px]">
      <div className="flex items-center gap-2">
        <span className={cx('size-2.5 shrink-0 rounded-full', PHASE_DOT[id] ?? 'bg-ink')} />
        <span className="font-mono text-2xs text-ink-3">{code ?? id}</span>
        <span className="truncate text-md font-semibold text-ink">{name}</span>
      </div>
      {tag && <div className="pl-[18px]">{tag}</div>}
    </div>
  );
}

function Agent({
  team,
  label,
  sub,
  claude,
  title,
}: {
  team: string;
  label: string;
  sub: string;
  claude: boolean;
  title?: string;
}) {
  return (
    <div className="flex min-w-0 items-center gap-2" title={title}>
      <Avatar team={team} size={28} />
      <div className="flex min-w-0 flex-1 flex-col gap-px">
        <span className="truncate text-sm font-medium text-ink">{label}</span>
        <span className={cx('truncate text-xs', claude ? 'text-claude' : 'text-ink-2')}>{sub}</span>
      </div>
    </div>
  );
}

function PhaseRow({
  phase: p,
  fallbackOf,
  onDiscovery,
  pending,
}: {
  phase: Phase;
  fallbackOf: (role: string) => string | null;
  onDiscovery: (on: boolean) => void;
  pending: boolean;
}) {
  const st = STATUS_TAG[p.status];
  const tag = st ? <Tag tone={st.tone}>{st.label}</Tag> : null;
  const sum = sumSteps(p.steps);

  if (p.status === 'skipped')
    return (
      <div className={cx(ROW, 'bg-hover')}>
        <PhaseCell id={p.id} name={p.name} />
        <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2 pt-[5px]">
          <Tag>Skipped</Tag>
          <span className="text-xs text-ink-3">Discovery is off: no analysts run and there is no G2.</span>
          <Button kind="ghost" disabled={pending} onClick={() => onDiscovery(true)}>
            Turn on
          </Button>
        </div>
        <span className={COL_TOKENS}>—</span>
        <span className={cx(COL_COST, 'text-ink-3')}>—</span>
        <span className={COL_GATE}>—</span>
      </div>
    );

  const done = p.status === 'approved';
  return (
    <div className={ROW}>
      <PhaseCell id={p.id} name={p.name} tag={tag} />
      <div className="flex min-w-0 flex-1 flex-col gap-1.5">
        <div className={AGENTS}>
          {p.steps.map((s) => {
            const fb = fallbackOf(s.agentRole);
            return (
              <Agent
                key={s.role}
                team={s.team}
                label={s.label}
                claude={s.estimate.provider === 'claude'}
                sub={`${s.estimate.modelLabel} · ${s.estimate.effort}`}
                title={`${s.title}\nWrites ${s.writes.join(', ')}${fb ? `\nFallback: ${fb}` : ''}\nEstimate: ${fmtTokens(s.estimate.freshTokens)} fresh tokens, ${s.estimate.provider === 'codex' ? 'plan quota' : usd(s.estimate.usd)}`}
              />
            );
          })}
        </div>
        {p.id === 'P2' && p.status === 'idle' && (
          <div>
            <Button kind="ghost" disabled={pending} onClick={() => onDiscovery(false)}>
              Skip discovery
            </Button>
          </div>
        )}
      </div>
      {done ? (
        <>
          <span className={cx(COL_TOKENS, 'text-ink-3')}>{fmtTokens(p.spend.freshTokens)}</span>
          <span className={cx(COL_COST, 'flex flex-col items-end')}>
            {usd(p.spend.usd)}
            <span className="font-sans text-2xs font-normal text-ink-3">spent</span>
          </span>
        </>
      ) : (
        <>
          <span
            className={COL_TOKENS}
            title="Fresh tokens, estimate: Claude + Codex (half of each role's fresh-token cap)"
          >
            {sum.claudeTokens > 0 && fmtTokens(sum.claudeTokens)}
            {sum.claudeTokens > 0 && sum.codexTokens > 0 && ' + '}
            {sum.codexTokens > 0 && <span className="text-ink-2">{fmtTokens(sum.codexTokens)}</span>}
          </span>
          <span className={cx(COL_COST, 'flex flex-col items-end')}>
            {sum.codexSteps === p.steps.length ? 'plan quota' : usd(sum.usd)}
            {sum.codexSteps > 0 && sum.codexSteps < p.steps.length && (
              <span className="font-sans text-2xs font-normal text-ink-3">+ plan quota</span>
            )}
          </span>
        </>
      )}
      <span className={COL_GATE}>{p.gate ?? '—'}</span>
    </div>
  );
}

function SoonRow({
  id,
  name,
  code,
  soon,
  gate,
  roles,
  models,
  output,
  tint = 'bg-hover',
}: {
  id: string;
  name: string;
  code?: string;
  soon: string;
  gate: string | null;
  roles: WokenRole[];
  models: ModelInfo[];
  output: string;
  tint?: string;
}) {
  return (
    <div className={cx(ROW, tint)}>
      <PhaseCell id={id} name={name} code={code} tag={<Tag>Coming in {soon}</Tag>} />
      <div className="min-w-0 flex-1 opacity-60">
        {roles.length ? (
          <div className={AGENTS}>
            {roles.map((r) => {
              const m = models.find((x) => x.id === r.model);
              return (
                <Agent
                  key={r.role}
                  team={r.team}
                  label={r.label}
                  claude={m?.provider !== 'codex'}
                  sub={`${m?.label ?? r.model} · ${r.effort}`}
                  title={`Woken for ${name}${r.lead ? ` · team agent ${r.lead}` : ''}${r.skills.length ? ` · skills: ${r.skills.join(', ')}` : ''}`}
                />
              );
            })}
          </div>
        ) : (
          <div className="pt-[7px] text-xs text-ink-3">Output: {output}. No roles are woken for it yet.</div>
        )}
      </div>
      <span className={cx(COL_TOKENS, 'text-ink-3')}>—</span>
      <span className={cx(COL_COST, 'font-normal text-ink-3')}>—</span>
      <span className={COL_GATE}>{gate ?? '—'}</span>
    </div>
  );
}

// ---------- Why Rivet picked these ----------

function Why({ bullets, loading }: { bullets: string[]; loading: boolean }) {
  return (
    <Panel className="flex flex-col gap-2.5 p-[18px]">
      <div className="flex items-center gap-2">
        <Avatar team="rivet" size={28} />
        <h3 className="m-0 text-base font-semibold text-ink">Why Rivet picked these</h3>
      </div>
      {loading ? (
        <div className="text-sm text-ink-3">Reading the roles…</div>
      ) : (
        bullets.map((b, i) => (
          <div key={b} className="flex w-full gap-2">
            <span className="w-3 shrink-0 font-mono text-xs text-ink-3">{i + 1}</span>
            <p className="m-0 min-w-0 flex-1 text-sm leading-[18px] text-ink-2">{b}</p>
          </div>
        ))
      )}
    </Panel>
  );
}

// ---------- Compare presets ----------

function Presets({
  current,
  usd: estimate,
  pending,
  onPick,
}: {
  current: Preset;
  usd: number;
  pending: Preset | undefined;
  onPick: (p: Preset) => void;
}) {
  return (
    <Panel>
      <PanelHeader title="Compare presets" divider />
      {PRESETS.map((p) => {
        const on = p.id === current;
        return (
          <button
            key={p.id}
            type="button"
            disabled={on || !!pending}
            onClick={() => onPick(p.id)}
            className={cx(
              'flex w-full flex-col gap-1 border-b border-border px-4 py-3 text-left',
              on ? 'bg-qa-soft' : 'bg-surface hover:bg-bg disabled:hover:bg-surface',
              pending && !on && 'cursor-wait',
            )}
          >
            <div className="flex w-full items-center gap-2">
              <span
                className={cx(
                  'size-3.5 shrink-0 rounded-full',
                  on ? 'bg-ink' : 'border-[1.5px] border-border-strong bg-surface',
                )}
              />
              <span className="text-md font-semibold text-ink">{p.label}</span>
              {p.id === 'balanced' && (
                <span className="rounded-sm bg-surface px-1.5 py-0.5 text-xs font-medium text-qa">Recommended</span>
              )}
              <span className="flex-1" />
              {on ? (
                <>
                  <span className="font-mono text-md font-semibold text-ink">{usd(estimate)}</span>
                  <span className="font-mono text-xs text-ink-3">estimate</span>
                </>
              ) : pending === p.id ? (
                <span className="text-xs text-ink-3">Applying…</span>
              ) : (
                <span className="text-xs text-ink-3">pick to estimate</span>
              )}
            </div>
            <span className="text-xs leading-4 text-ink-2">{p.body}</span>
          </button>
        );
      })}
      <div className="px-4 py-2.5 text-xs leading-[15px] text-ink-3">
        Picking a preset resets every role's model and effort to it, for all apps. Fine-tune single roles in Customize
        roles.
      </div>
    </Panel>
  );
}

// ---------- Before you start ----------

type Check = { id: string; label: string; status: string; detail: string; fix: { id: string; label: string } | null };
type Need = {
  id: string;
  appId: string | null;
  type: string;
  title: string;
  detail: string;
  secretName: string | null;
  blocksSession: string | null;
};

function BeforeYouStart({
  appId,
  checks,
  checking,
  needs,
  steps,
  budgetUsd,
  spentUsd,
  estimateUsd,
  onRecheck,
}: {
  appId: string;
  checks: Check[];
  checking: boolean;
  needs: Need[];
  steps: Step[];
  budgetUsd: number | null;
  spentUsd: number;
  estimateUsd: number;
  onRecheck: () => void;
}) {
  const trpc = useTRPC();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const [secret, setSecret] = useState<Need | null>(null);
  const fix = useMutation(
    trpc.machine.fix.mutationOptions({
      onSuccess: (r) => {
        if (r.path) toast.success('PATH fixed from your login shell');
        else toast.error('Nothing to fix automatically. Open setup for the steps.');
        onRecheck();
      },
      onError: (e) => toast.error(e.message),
    }),
  );
  const resolve = useMutation(
    trpc.needs.resolve.mutationOptions({
      onSuccess: () => void qc.invalidateQueries({ queryKey: trpc.needs.pathKey() }),
      onError: (e) => toast.error(e.message),
    }),
  );

  const blockers = checks.filter((c) => c.status === 'missing' || c.status === 'error').length;
  const warnings = checks.length - blockers + needs.length;
  const whoNeeds = (provider: string) => {
    const labels = [...new Set(steps.filter((s) => s.estimate.provider === provider).map((s) => s.label))];
    return labels.length ? ` Needed by ${labels.join(', ')}.` : '';
  };

  const after = budgetUsd !== null ? spentUsd + estimateUsd : 0;
  const budgetPct = budgetUsd ? Math.round((estimateUsd / budgetUsd) * 100) : 0;

  return (
    <Panel>
      <PanelHeader
        title="Before you start"
        divider
        actions={
          checking ? (
            <span className="text-xs text-ink-3">Checking…</span>
          ) : blockers ? (
            <Tag tone="dev">
              {blockers} {blockers === 1 ? 'blocker' : 'blockers'}
            </Tag>
          ) : warnings ? (
            <Tag tone="research">{warnings} to check</Tag>
          ) : (
            <Tag tone="qa">Ready</Tag>
          )
        }
      />

      {checks.map((c) => {
        const blocker = c.status === 'missing' || c.status === 'error';
        const signIn = /not signed in/.test(c.detail);
        return (
          <Item
            key={c.id}
            icon={
              blocker ? (
                <CircleX size={16} className="text-dev" />
              ) : (
                <TriangleAlert size={16} className="text-research" />
              )
            }
            title={`${c.label}: ${blocker ? 'not installed' : signIn ? 'not signed in' : 'not on PATH'}`}
            body={`${c.detail}${/[.!?]$/.test(c.detail) ? '' : '.'}${whoNeeds(c.id)}`}
            action={
              c.fix ? (
                <Button
                  kind={blocker ? 'primary' : 'secondary'}
                  disabled={fix.isPending}
                  onClick={() => c.fix && fix.mutate({ id: c.fix.id })}
                >
                  {c.fix.label}
                </Button>
              ) : (
                <Button
                  kind={blocker ? 'primary' : 'secondary'}
                  onClick={() => void navigate({ to: signIn ? '/settings/accounts' : '/setup' })}
                >
                  {signIn ? 'Sign in' : 'Open setup'}
                </Button>
              )
            }
          />
        );
      })}

      {needs.map((n) => (
        <Item
          key={n.id}
          icon={
            n.type === 'SECRET' ? (
              <KeyRound size={16} className="text-research" />
            ) : n.type === 'APPROVAL' ? (
              <CircleCheck size={16} className="text-plan" />
            ) : n.type === 'DECISION' ? (
              <MessageSquare size={16} className="text-plan" />
            ) : (
              <UserRound size={16} className="text-ink-2" />
            )
          }
          title={n.title}
          body={<AgentText text={n.detail} />}
          action={
            n.type === 'SECRET' ? (
              <Button onClick={() => setSecret(n)}>Add</Button>
            ) : n.type === 'APPROVAL' ? (
              <Button
                onClick={() =>
                  void (n.title.startsWith('G2')
                    ? navigate({ to: '/apps/$appId/gate/g2', params: { appId } })
                    : navigate({ to: '/apps/$appId', params: { appId } }))
                }
              >
                Review
              </Button>
            ) : (
              <Button disabled={resolve.isPending} onClick={() => resolve.mutate({ id: n.id, note: 'Done' })}>
                Done
              </Button>
            )
          }
        />
      ))}

      {!checking && !checks.length && !needs.length && (
        <Item
          icon={<CircleCheck size={16} className="text-qa" />}
          title="Nothing blocks this run"
          body="The CLIs the next phases use are installed and signed in, and this app has nothing open for you."
        />
      )}

      <div className="flex w-full items-center gap-2.5 bg-bg px-4 py-2.5">
        <Wallet size={14} className="shrink-0 text-ink-3" />
        <span className="min-w-0 flex-1 text-xs leading-[15px] text-ink-2">
          {budgetUsd === null
            ? 'Loading the app budget…'
            : budgetUsd > 0
              ? `App budget ${usd(budgetUsd)} · ${usd(spentUsd)} spent this month. This estimate is about ${budgetPct}% of it${after > budgetUsd ? ', which would take the app past its budget' : ''}. Codex steps use plan quota, not budget.`
              : 'This app has no budget set. Estimates are API-equivalent; Codex steps use plan quota.'}
        </span>
      </div>

      <AddSecretDialog need={secret} onClose={() => setSecret(null)} />
    </Panel>
  );
}

function Item({ icon, title, body, action }: { icon: ReactNode; title: string; body: ReactNode; action?: ReactNode }) {
  return (
    <div className="flex w-full items-start gap-2.5 border-b border-border px-4 py-2.5">
      <span className="mt-px shrink-0">{icon}</span>
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="text-sm font-semibold text-ink">{title}</span>
        <span className="text-xs leading-[15px] text-ink-2">{body}</span>
      </div>
      {action && <div className="shrink-0">{action}</div>}
    </div>
  );
}
