import { type Effort, HARNESSES, harnessOfProvider, type RoleConfig } from '@shipwright/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowRight, Lock, ShieldCheck } from 'lucide-react';
import { type ReactNode, useState } from 'react';
import { toast } from 'sonner';
import { StickyHeader } from '../../components/StickyHeader';
import { Avatar, Panel, ProviderGlyph, Select } from '../../components/ui';
import { cx } from '../../lib/format';
import { useTRPC } from '../../lib/trpc';

const EFFORTS: Effort[] = ['low', 'medium', 'high', 'xhigh', 'max'];
const CAPS_K = [60, 80, 100, 150, 200, 250, 300, 400, 600, 800];
const PRESETS = [
  { id: 'thrifty', label: 'Thrifty' },
  { id: 'balanced', label: 'Balanced' },
  { id: 'quality', label: 'Quality' },
] as const;
const RULES = [
  'Analysts A and B use different providers.',
  "Test code comes from a different provider than the module's code.",
  'On a rate limit: another login in the same family first, then the same tier at the other provider.',
  "A task's model is fixed once it starts, so resumed sessions keep their cache.",
  'Two failed review loops raise the model floor one tier.',
  "The ultra effort level is off: its token use can't be planned.",
];

type Model = { id: string; provider: string; label: string; cliAlias: string };

/** Same flags as @shipwright/sessions buildLaunch for a new session (display only). */
function commandFor(r: RoleConfig, models: Model[]): string {
  const m = models.find((x) => x.id === r.models[0]);
  if (!m) return '';
  if (m.provider === 'claude') {
    const f = r.fallback ? models.find((x) => x.id === r.fallback) : undefined;
    const fb = f && f.provider === 'claude' && f.id !== m.id ? ` --fallback-model ${f.cliAlias}` : '';
    return `cd wt/<module> && claude -p --model ${m.cliAlias} --effort ${r.effort}${fb} --output-format stream-json --verbose --permission-mode acceptEdits`;
  }
  if (m.provider === 'codex')
    return `codex exec --json -m ${m.cliAlias} -c model_reasoning_effort=${r.effort === 'max' ? 'xhigh' : r.effort} --skip-git-repo-check --sandbox workspace-write -C wt/<module> -`;
  return `cd wt/<module> && ${harnessOfProvider(m.provider)?.headless.split(' (')[0] ?? m.provider}${m.cliAlias ? ` --model ${m.cliAlias}` : ''}`;
}

/** Native select dressed as the design's 5px-radius field with an up-down chevron. */
function Sel({
  value,
  onChange,
  width,
  children,
  label,
  onFocus,
}: {
  value: string;
  onChange: (v: string) => void;
  width: string;
  children: ReactNode;
  label: string;
  onFocus?: () => void;
}) {
  return (
    <Select size="sm" wrapClassName={width} aria-label={label} value={value} onFocus={onFocus} onValue={onChange}>
      {children}
    </Select>
  );
}

function ModelOptions({ models }: { models: Model[] }) {
  return (
    <>
      <optgroup label="Claude">
        {models
          .filter((m) => m.provider === 'claude')
          .map((m) => (
            <option key={m.id} value={m.id}>
              {m.label}
            </option>
          ))}
      </optgroup>
      <optgroup label="Codex">
        {models
          .filter((m) => m.provider === 'codex')
          .map((m) => (
            <option key={m.id} value={m.id}>
              {m.label}
            </option>
          ))}
      </optgroup>
      {HARNESSES.filter((h) => h.provider && h.provider !== 'claude' && h.provider !== 'codex').map((h) => {
        const mine = models.filter((m) => m.provider === h.provider);
        return mine.length ? (
          <optgroup key={h.id} label={h.name}>
            {mine.map((m) => (
              <option key={m.id} value={m.id}>
                {m.label}
              </option>
            ))}
          </optgroup>
        ) : null;
      })}
    </>
  );
}

const COLS = {
  avatar: 'w-7 shrink-0',
  role: 'w-[128px] shrink-0',
  provider: 'w-[90px] shrink-0',
  model: 'w-[130px]',
  effort: 'w-[80px]',
  fallback: 'w-[130px]',
  cap: 'w-[70px] shrink-0',
  why: 'min-w-[120px] flex-1',
};

const PROVIDER_MODES = [
  {
    id: 'all',
    label: 'All providers',
    hint: 'Claude, Codex and the others you signed in, with free models as the last fallback',
  },
  { id: 'claude', label: 'Claude only', hint: 'Only Claude logins run work: no Codex, OpenCode or free models' },
  { id: 'codex', label: 'Codex only', hint: 'Only Codex logins run work: no Claude, OpenCode or free models' },
] as const;

export function Models() {
  const trpc = useTRPC();
  const qc = useQueryClient();
  const { data: roles = [] } = useQuery(trpc.routing.roles.queryOptions());
  const { data: models = [] } = useQuery(trpc.routing.models.queryOptions());
  const { data: preset = 'balanced' } = useQuery(trpc.routing.preset.queryOptions());
  const [draft, setDraft] = useState<Record<string, RoleConfig>>({});
  const [selected, setSelected] = useState('qa-tests');
  const inv = () => void qc.invalidateQueries({ queryKey: trpc.routing.pathKey() });
  const apply = useMutation(
    trpc.routing.applyPreset.mutationOptions({
      onSuccess: (_d, v) => {
        setDraft({});
        inv();
        toast.success(`${PRESETS.find((p) => p.id === v.preset)?.label} applied to every role`);
      },
    }),
  );
  const setRole = useMutation(trpc.routing.setRole.mutationOptions());
  const { data: mode = 'all' } = useQuery(trpc.routing.providerMode.queryOptions());
  const setMode = useMutation(
    trpc.routing.setProviderMode.mutationOptions({
      onSuccess: (_d, v) => {
        setDraft({});
        inv();
        toast.success(
          v.mode === 'all'
            ? 'Every signed-in provider runs work again'
            : `Only ${v.mode === 'claude' ? 'Claude' : 'Codex'} logins run work now; roles moved to its models`,
        );
      },
    }),
  );
  const autoExtend = useQuery(trpc.routing.capAutoExtend.queryOptions());
  const setAutoExtend = useMutation(
    trpc.routing.setCapAutoExtend.mutationOptions({
      onSuccess: () => void qc.invalidateQueries({ queryKey: trpc.routing.capAutoExtend.queryKey() }),
    }),
  );
  const rows = roles.map((r) => draft[r.role] ?? r);
  const dirty = Object.keys(draft).length;
  const edit = (r: RoleConfig, patch: Partial<RoleConfig>) => {
    setSelected(r.role);
    setDraft((d) => ({ ...d, [r.role]: { ...r, ...patch } }));
  };
  const save = async () => {
    try {
      for (const r of Object.values(draft)) await setRole.mutateAsync(r);
      setDraft({});
      toast.success(`Saved ${dirty} ${dirty === 1 ? 'role' : 'roles'}`);
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      inv();
    }
  };
  const modelOf = (id: string | null | undefined) => (id ? models.find((m) => m.id === id) : undefined);
  const sel = rows.find((r) => r.role === selected) ?? rows[0];
  const presetLabel = PRESETS.find((p) => p.id === preset)?.label ?? 'Balanced';
  const onClaude = rows.filter((r) => modelOf(r.models[0])?.provider === 'claude').length;

  return (
    <div className="@container flex min-w-0 flex-col gap-5">
      <StickyHeader contained className="flex flex-wrap items-end gap-4 pb-3">
        <div className="flex min-w-[280px] flex-1 flex-col gap-1">
          <h1 className="m-0 text-[20px] font-semibold tracking-[-0.3px] text-ink">Models and routing</h1>
          <p className="m-0 text-sm leading-[17px] text-ink-2">
            Each role has a primary model and a fallback. Judgment goes to the right model; anything mechanical runs as
            a script.
          </p>
        </div>
        <div className="flex shrink-0 gap-[2px] rounded-lg bg-sunken p-[2px]">
          {PRESETS.map((p) => (
            <button
              key={p.id}
              type="button"
              disabled={apply.isPending}
              onClick={() => apply.mutate({ preset: p.id })}
              className={cx(
                'rounded-sm px-3 py-[5px] text-sm font-medium whitespace-nowrap',
                preset === p.id ? 'bg-surface text-ink' : 'text-ink-2 hover:text-ink',
              )}
            >
              {p.label}
            </button>
          ))}
        </div>
        <fieldset aria-label="Providers" className="m-0 flex shrink-0 gap-[2px] rounded-lg border-0 bg-sunken p-[2px]">
          {PROVIDER_MODES.map((m) => (
            <button
              key={m.id}
              type="button"
              title={m.hint}
              aria-pressed={mode === m.id}
              disabled={setMode.isPending}
              onClick={() => setMode.mutate({ mode: m.id })}
              className={cx(
                'rounded-sm px-3 py-[5px] text-sm font-medium whitespace-nowrap',
                mode === m.id ? 'bg-surface text-ink' : 'text-ink-2 hover:text-ink',
              )}
            >
              {m.label}
            </button>
          ))}
        </fieldset>
      </StickyHeader>

      <div className="flex flex-wrap items-center gap-3 rounded-xl bg-qa-soft px-[14px] py-3">
        <Avatar team="rivet" size={28} />
        <p className="m-0 min-w-[240px] flex-1 text-sm leading-[17px] text-qa-ink">
          You don't have to pick models by hand. Each new app gets a recommended plan from its intake, with cost and
          tokens shown before anything runs. Change a row here only to override the default.
        </p>
        <button
          type="button"
          disabled
          title="Build plans arrive with app intake"
          className="inline-flex shrink-0 cursor-not-allowed items-center gap-1.5 rounded-lg border border-border-strong bg-surface px-[11px] py-1.5 text-sm font-medium whitespace-nowrap text-ink opacity-70"
        >
          <ArrowRight size={14} /> Open a build plan
        </button>
      </div>

      <div className="flex flex-wrap items-center gap-2 text-sm text-ink-2" data-testid="cap-auto-extend">
        <span>
          <span className="font-medium text-ink">Cap</span> is fresh tokens per run (turns and minutes are guarded too).
          When a task reaches it:
        </span>
        <select
          aria-label="When a task reaches its cap"
          value={autoExtend.data ?? 1}
          onChange={(e) => setAutoExtend.mutate({ times: Number(e.target.value) })}
          className="rounded-md border border-border-strong bg-surface px-2 py-1 text-sm text-ink"
        >
          <option value={0}>Stop and ask me</option>
          <option value={1}>Continue once by itself, then ask me</option>
          <option value={2}>Continue up to 2 times, then ask me</option>
          <option value={3}>Continue up to 3 times, then ask me</option>
        </select>
        <span className="text-xs text-ink-3">App and monthly budgets still stop work at 100%.</span>
      </div>

      <Panel>
        <div className="overflow-x-auto">
          <div className="min-w-[900px]">
            <div className="flex gap-[14px] border-b border-border bg-bg px-[18px] py-[9px] text-xs font-medium text-ink-3">
              <span className={COLS.avatar} />
              <span className={COLS.role}>Role</span>
              <span className={COLS.provider}>Provider</span>
              <span className={cx(COLS.model, 'shrink-0')}>Model</span>
              <span className={cx(COLS.effort, 'shrink-0')}>Effort</span>
              <span className={cx(COLS.fallback, 'shrink-0')}>Fallback</span>
              <span className={COLS.cap}>Cap</span>
              <span className={COLS.why}>Why</span>
            </div>
            {rows.map((r) => {
              const m = modelOf(r.models[0]);
              return (
                // biome-ignore lint/a11y/useKeyWithClickEvents lint/a11y/noStaticElementInteractions: row selection mirrors focus on its selects
                <div
                  key={r.role}
                  onClick={() => setSelected(r.role)}
                  className={cx(
                    'flex min-h-[45.5px] items-center gap-[14px] border-b border-border px-[18px] py-[9px]',
                    sel?.role === r.role ? 'bg-plan-soft' : draft[r.role] && 'bg-hover',
                  )}
                >
                  <span className={COLS.avatar}>
                    <Avatar team={r.team} size={28} />
                  </span>
                  <span className={cx(COLS.role, 'text-sm font-medium text-ink')}>
                    {r.label}
                    {draft[r.role] && (
                      <span className="ml-1 text-research" title="Not saved yet">
                        •
                      </span>
                    )}
                  </span>
                  <span className={cx(COLS.provider, 'flex items-center gap-1.5 text-sm text-ink')}>
                    <ProviderGlyph provider={m?.provider ?? 'claude'} />
                    {m?.provider === 'codex'
                      ? 'Codex'
                      : m?.provider && m.provider !== 'claude'
                        ? (harnessOfProvider(m.provider)?.name ?? m.provider)
                        : 'Claude'}
                  </span>
                  <Sel
                    label={`${r.label} model`}
                    width={COLS.model}
                    value={r.models[0] ?? ''}
                    onFocus={() => setSelected(r.role)}
                    onChange={(v) => edit(r, { models: [v, ...r.models.filter((x) => x !== v)] })}
                  >
                    <ModelOptions models={models} />
                  </Sel>
                  <Sel
                    label={`${r.label} effort`}
                    width={COLS.effort}
                    value={r.effort}
                    onFocus={() => setSelected(r.role)}
                    onChange={(v) => edit(r, { effort: v as Effort })}
                  >
                    {EFFORTS.map((x) => (
                      <option key={x} value={x}>
                        {x}
                      </option>
                    ))}
                  </Sel>
                  <Sel
                    label={`${r.label} fallback`}
                    width={COLS.fallback}
                    value={r.fallback ?? ''}
                    onFocus={() => setSelected(r.role)}
                    onChange={(v) => edit(r, { fallback: v || null })}
                  >
                    <option value="">None</option>
                    <ModelOptions models={models} />
                  </Sel>
                  <span className={cx(COLS.cap, 'relative')}>
                    <select
                      aria-label={`${r.label} fresh-token cap`}
                      title="Fresh-token cap per session"
                      value={r.capFreshTokens}
                      onFocus={() => setSelected(r.role)}
                      onChange={(e) => edit(r, { capFreshTokens: Number(e.target.value) })}
                      className="w-full cursor-pointer appearance-none bg-transparent font-mono text-xs text-ink outline-none"
                    >
                      {[...new Set([...CAPS_K, Math.round(r.capFreshTokens / 1000)])]
                        .sort((a, b) => a - b)
                        .map((k) => (
                          <option key={k} value={k * 1000}>
                            {k}k
                          </option>
                        ))}
                    </select>
                  </span>
                  <span className={cx(COLS.why, 'flex items-start gap-1 text-xs text-ink-2')}>
                    {r.mustDifferFrom && (
                      <Lock
                        size={11}
                        className="mt-px shrink-0 text-ink-3"
                        aria-label={`Must differ from ${r.mustDifferFrom}`}
                      />
                    )}
                    {r.why}
                  </span>
                </div>
              );
            })}
            <div className="flex min-h-[45.5px] items-center gap-[14px] px-[18px] py-[9px]">
              <span className={COLS.avatar}>
                <Avatar team="devops" size={28} />
              </span>
              <span className={cx(COLS.role, 'text-sm font-medium text-ink')}>Analyze, test, build, upload</span>
              <span className={cx(COLS.provider, 'flex items-center gap-1.5 text-sm text-ink')}>
                <span className="inline-flex size-4 shrink-0 items-center justify-center rounded-sm bg-qa-soft font-mono text-[9px] font-semibold text-qa">
                  $
                </span>
                Script
              </span>
              <span className={cx(COLS.model, 'shrink-0 px-2 text-sm text-ink-3')}>—</span>
              <span className={cx(COLS.effort, 'shrink-0 px-2 text-sm text-ink-3')}>—</span>
              <span className={cx(COLS.fallback, 'shrink-0 px-2 text-sm text-ink-3')}>—</span>
              <span className={cx(COLS.cap, 'font-mono text-xs text-ink')}>0</span>
              <span className={cx(COLS.why, 'text-xs text-ink-2')}>No judgment needed</span>
            </div>
          </div>
        </div>
      </Panel>

      {sel && (
        <Panel className="flex flex-col gap-2 px-[18px] py-[14px]">
          <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1">
            <div className="text-sm font-semibold text-ink">Command for the selected row · {sel.label}</div>
            <div className="text-xs text-ink-3">updates as you change the row</div>
          </div>
          <pre className="m-0 overflow-x-auto code-surface rounded-lg border border-[var(--code-border)] px-3 py-2.5 text-sm leading-[18px] whitespace-pre-wrap">
            {commandFor(sel, models)}
          </pre>
        </Panel>
      )}

      {/* Keys live per app (its Keys card) and per workspace; this screen only routes models. */}
      <Panel className="flex flex-col gap-2.5 p-4">
        <h3 className="m-0 text-base font-semibold text-ink">Rules the router enforces</h3>
        {RULES.map((t) => (
          <div key={t} className="flex items-start gap-2">
            <ShieldCheck size={14} className="mt-px shrink-0 text-qa" />
            <span className="text-sm leading-[17px] text-ink-2">{t}</span>
          </div>
        ))}
      </Panel>

      <div className="flex flex-wrap items-center gap-2.5">
        <div className="min-w-[240px] flex-1 text-sm text-ink-2">
          {dirty
            ? `${dirty} ${dirty === 1 ? 'row' : 'rows'} changed and not saved yet`
            : `${presetLabel}: ${rows.length} roles, ${onClaude} on Claude and ${rows.length - onClaude} on Codex. Cost and hours per app come from its build plan.`}
        </div>
        <button
          type="button"
          disabled={apply.isPending}
          onClick={() => apply.mutate({ preset: 'balanced' })}
          className="inline-flex shrink-0 items-center gap-1.5 rounded-lg border border-border-strong bg-surface px-[14px] py-2 text-md font-medium whitespace-nowrap text-ink hover:bg-sunken disabled:opacity-50"
        >
          Reset to Balanced
        </button>
        <button
          type="button"
          disabled={!dirty || setRole.isPending}
          onClick={() => void save()}
          className="inline-flex shrink-0 items-center gap-1.5 rounded-lg border border-ink bg-ink px-[14px] py-2 text-md font-medium whitespace-nowrap text-surface hover:bg-ink/90 disabled:cursor-not-allowed disabled:opacity-50"
        >
          Save defaults
        </button>
      </div>
    </div>
  );
}
