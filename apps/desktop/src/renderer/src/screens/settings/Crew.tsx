/**
 * 05 Crew setup [Cfl37]: the team library's agents and skills per Shipwright role.
 *
 * Every session gets a crew: the company agentic-coding-guidelines library (team agents and skills, cloned to
 * ~/.shipwright/library) plus Shipwright's own sw-* helpers. This screen previews, per role and per app stack,
 * which team agent leads the session, which skills and helpers are copied in, and what Shipwright adds or leaves out.
 */
import { crewProfile, SQUADS } from '@shipwright/shared';
import { useMutation, useQueries, useQuery, useQueryClient } from '@tanstack/react-query';
import type { inferRouterOutputs } from '@trpc/server';
import { CircleCheck, CircleMinus, CirclePlus, CircleX, ExternalLink, FolderOpen, Info, RefreshCw } from 'lucide-react';
import { type ReactNode, useMemo, useState } from 'react';
import { toast } from 'sonner';
import { Avatar, Button, Code, inputCls, Select, Switch, Tag } from '../../components/ui';
import { cx, fmtAgo, fmtTokens } from '../../lib/format';
import { type AppRouter, useTRPC } from '../../lib/trpc';
import { CrewGaps, RoleTools } from './CrewExtras';

type Out = inferRouterOutputs<AppRouter>;
type Stack = Out['library']['stack'];
type Role = Out['routing']['roles'][number];
type LibStatus = Out['library']['status'];
type CrewOut = Out['library']['crew'];
type Model = Out['routing']['models'][number];

const TEAM_LABEL: Record<string, string> = {
  product: 'Product',
  design: 'Design',
  qa: 'QA',
  mobile: 'Mobile',
  backend: 'Backend',
  devops: 'DevOps',
  marketing: 'Marketing',
  rivet: 'Rivet',
};

// ------------------------------------------------------------------ what each role asks the library for
// The rule's wanted names come from the server (library.crew → want, from ruleFor() in packages/library).

/** Mirror of QUALITY_RULES in packages/library/src/index.ts (that module pulls in node:fs, so it can't load here). */
const QUALITY_RULES = [
  'Before saying a task is done, run the relevant checks (types, lint, the tests for what you changed) and report their result. If you could not run them, say so.',
  "Don't add features, tests, files, docs or refactors that weren't asked for.",
  'Use the sw-scout helper for searching code and reading logs or test output; it returns a summary instead of raw output.',
];

type Fit = 'ready' | 'partial' | 'shipwright';
const FIT: Record<Fit, { label: string; dot: string; text: string; soft: string; tone: 'qa' | 'research' | 'plan' }> = {
  ready: { label: 'Ready', dot: 'bg-qa', text: 'text-qa', soft: 'bg-qa-soft', tone: 'qa' },
  partial: { label: 'Partial', dot: 'bg-research', text: 'text-research', soft: 'bg-research-soft', tone: 'research' },
  shipwright: { label: 'Shipwright only', dot: 'bg-plan', text: 'text-plan', soft: 'bg-plan-soft', tone: 'plan' },
};

interface Plan {
  crew: CrewOut | undefined;
  leftOut: string[];
  missingSkills: string[];
  missingHelpers: string[];
  missingLead: string | null;
  fit: Fit;
}

function planFor(crew: CrewOut | undefined): Plan {
  const want = crew?.want ?? { lead: null, skills: [], helpers: [], leftOut: [] };
  const leftOut = want.leftOut;
  const wantSkills = want.skills;
  const haveSkills = new Set(crew?.skills.map((s) => s.name));
  const haveHelpers = new Set(crew?.helpers.map((h) => h.name));
  const missingSkills = crew ? wantSkills.filter((n) => !haveSkills.has(n)) : [];
  const missingHelpers = crew ? want.helpers.filter((n) => !haveHelpers.has(n)) : [];
  const missingLead = crew && want.lead && !crew.lead ? want.lead : null;
  const wantsTeam = !!want.lead || wantSkills.length > 0 || !!crew?.lead || !!crew?.skills.length;
  const fit: Fit = !wantsTeam
    ? 'shipwright'
    : !missingLead && !missingSkills.length && !missingHelpers.length
      ? 'ready'
      : 'partial';
  return { crew, leftOut, missingSkills, missingHelpers, missingLead, fit };
}

// ------------------------------------------------------------------ screen

export function Crew() {
  const trpc = useTRPC();
  const qc = useQueryClient();
  const { data: status } = useQuery(trpc.library.status.queryOptions());
  const { data: roles = [] } = useQuery(trpc.routing.roles.queryOptions());
  const { data: models = [] } = useQuery(trpc.routing.models.queryOptions());
  const { data: apps = [] } = useQuery(trpc.apps.list.queryOptions());
  const [appId, setAppId] = useState<string | null>(null);
  const [tab, setTab] = useState<'all' | 'needs'>('all');
  const [selected, setSelected] = useState('mobile-dev');

  const app = apps.find((a) => a.id === appId) ?? null;
  const { data: stack } = useQuery(trpc.library.stack.queryOptions({ appId: app?.id ?? null }));
  const crews = useQueries({
    queries: roles.map((r) => trpc.library.crew.queryOptions({ role: r.role, appId: app?.id ?? null })),
  });

  const inv = () => void qc.invalidateQueries({ queryKey: trpc.library.pathKey() });
  const sync = useMutation(
    trpc.library.sync.mutationOptions({
      onSuccess: (r) =>
        r.ok ? toast.success(`Library synced: ${r.message}`) : toast.error(`Sync failed: ${r.message}`),
      onError: (e) => toast.error(e.message),
      onSettled: inv,
    }),
  );
  const configure = useMutation(
    trpc.library.configure.mutationOptions({
      onSuccess: (r) => (r.ok ? toast.success(r.message) : toast.error(r.message)),
      onError: (e) => toast.error(e.message),
      onSettled: inv,
    }),
  );
  const setStack = useMutation(
    trpc.library.setStack.mutationOptions({ onSuccess: inv, onError: (e) => toast.error(e.message) }),
  );

  const plans = useMemo(() => {
    const m = new Map<string, Plan>();
    if (!stack) return m;
    for (const [i, r] of roles.entries()) m.set(r.role, planFor(crews[i]?.data));
    return m;
  }, [roles, stack, crews]);

  if (!status) return null;
  if (!status.root)
    return (
      <NotSynced
        status={status}
        syncing={sync.isPending || configure.isPending}
        onSync={() => sync.mutate()}
        onLocal={(p) => configure.mutate({ localPath: p })}
      />
    );

  const counts = { ready: 0, partial: 0, shipwright: 0 } as Record<Fit, number>;
  for (const p of plans.values()) counts[p.fit]++;
  const needs = roles.filter((r) => plans.get(r.role)?.fit === 'partial');
  const shown = tab === 'all' ? roles : needs;
  const role = shown.find((r) => r.role === selected) ?? shown[0] ?? roles.find((r) => r.role === selected) ?? roles[0];
  const libAgents = status.agents.filter((a) => !a.builtIn);
  const swAgents = status.agents.filter((a) => a.builtIn);
  const modelOf = (id: string | null | undefined) => (id ? models.find((m) => m.id === id) : undefined);

  return (
    <div className="@container flex min-w-0 flex-col gap-6">
      {/* Summary */}
      <section className="flex flex-col rounded-xl border border-border bg-surface">
        <div className="flex flex-wrap items-center gap-4 px-[18px] py-[14px]">
          <Avatar team="rivet" size={40} />
          <div className="flex min-w-[260px] flex-1 flex-col gap-[3px]">
            <div className="text-[15px] font-semibold text-ink">
              {roles.length} roles for {app?.name ?? 'every app'} · {libAgents.length} agent files found ·{' '}
              {status.skills.length} skills
            </div>
            <div className="text-sm text-ink-2">
              <LibrarySource status={status} />
            </div>
          </div>
          <div className="flex shrink-0 gap-2">
            {(['ready', 'partial', 'shipwright'] as Fit[]).map((f) => (
              <div
                key={f}
                className={cx('flex flex-col items-center gap-px rounded-lg px-3 py-1.5', FIT[f].soft, FIT[f].text)}
              >
                <div className="font-bold text-[16px] tabular-nums">{counts[f]}</div>
                <div className="whitespace-nowrap font-semibold text-2xs">{FIT[f].label}</div>
              </div>
            ))}
          </div>
          <div className="flex shrink-0 items-center gap-2">
            <Sel
              label="App stack to preview"
              value={appId ?? ''}
              onChange={(v) => setAppId(v || null)}
              className="w-[170px]"
            >
              <option value="">Defaults</option>
              {apps.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.name}
                </option>
              ))}
            </Sel>
            <Button kind="primary" size="md" disabled={sync.isPending} onClick={() => sync.mutate()}>
              <RefreshCw size={14} className={cx(sync.isPending && 'animate-spin')} />
              {sync.isPending ? 'Syncing…' : 'Sync library'}
            </Button>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-x-5 gap-y-2 border-border border-t bg-bg/60 px-[18px] py-2.5 text-xs text-ink-2">
          <span className="font-semibold text-2xs text-ink-3 uppercase tracking-[0.6px]">
            Stack{app ? ` · ${app.name}` : ' · defaults'}
          </span>
          {stack && (
            <>
              <StackSel
                label="Mobile"
                value={stack.mobile}
                disabled={!app}
                options={['flutter', 'react-native', 'native']}
                onChange={(v) => app && setStack.mutate({ appId: app.id, stack: { mobile: v as Stack['mobile'] } })}
              />
              <StackSel
                label="Backend"
                value={stack.backend}
                disabled={!app}
                options={['supabase', 'firebase', 'node', 'laravel', 'python', 'existing']}
                onChange={(v) => app && setStack.mutate({ appId: app.id, stack: { backend: v as Stack['backend'] } })}
              />
              <StackSel
                label="Web"
                value={stack.web}
                disabled={!app}
                options={['nextjs', 'react']}
                onChange={(v) => app && setStack.mutate({ appId: app.id, stack: { web: v as Stack['web'] } })}
              />
              <StackSel
                label="Flutter state"
                value={stack.flutterState}
                required
                disabled={!app}
                options={['riverpod', 'wmt-bloc']}
                onChange={(v) =>
                  app && setStack.mutate({ appId: app.id, stack: { flutterState: v as Stack['flutterState'] } })
                }
              />
            </>
          )}
          {!app && <span className="text-ink-3">Pick an app to change its stack.</span>}
          <span className="ml-auto flex items-center gap-2">
            <span>{status.enabled ? 'Sessions get their crew' : 'Crew is off: sessions start without team files'}</span>
            <Switch
              label="Give sessions their crew"
              checked={status.enabled}
              onChange={(v) => configure.mutate({ enabled: v })}
            />
          </span>
        </div>
      </section>

      <div className="flex flex-col items-start gap-5 @min-[880px]:flex-row">
        {/* Role list */}
        <section className="w-full shrink-0 overflow-hidden rounded-xl border border-border bg-surface @min-[880px]:w-[340px]">
          <div className="border-border border-b px-3 py-2.5">
            <div className="flex gap-0.5 rounded-lg bg-sunken p-0.5">
              {(
                [
                  ['all', `All ${roles.length}`],
                  ['needs', `Needs work ${needs.length}`],
                ] as const
              ).map(([id, label]) => (
                <button
                  key={id}
                  type="button"
                  onClick={() => setTab(id)}
                  className={cx(
                    'flex-1 whitespace-nowrap rounded-sm px-2 py-[5px] font-medium text-sm',
                    tab === id ? 'bg-surface text-ink shadow-xs' : 'text-ink-2 hover:text-ink',
                  )}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>
          {shown.length === 0 ? (
            <div className="flex items-center gap-2.5 px-[14px] py-4 text-sm text-ink-2">
              <Avatar team="rivet" size={28} />
              {roles.length ? 'Every role has what its rule asks for.' : 'No roles yet.'}
            </div>
          ) : (
            <div className="pb-1.5">
              {/* The crew reads like a team: squads in the order an app meets them, from research to the stores. */}
              {SQUADS.map((squad) => {
                const rs = shown.filter((r) => crewProfile(r.role).squad === squad);
                if (!rs.length) return null;
                return (
                  <div key={squad} data-testid={`squad-${squad}`}>
                    <div className="px-[14px] pt-2.5 pb-1 font-semibold text-2xs text-ink-3 uppercase tracking-[0.6px]">
                      {squad}
                    </div>
                    {rs.map((r) => (
                      <RoleRow
                        key={r.role}
                        r={r}
                        plan={plans.get(r.role)}
                        active={r.role === role?.role}
                        modelLabel={modelOf(r.models[0])?.label ?? r.models[0] ?? '—'}
                        onClick={() => setSelected(r.role)}
                      />
                    ))}
                  </div>
                );
              })}
            </div>
          )}
        </section>

        {/* Detail */}
        <div className="flex w-full min-w-0 flex-1 flex-col gap-4">
          {role && stack ? (
            <Detail
              role={role}
              plan={plans.get(role.role)}
              status={status}
              stack={stack}
              modelOf={modelOf}
              swCount={swAgents.length}
            />
          ) : (
            <section className="flex items-center gap-2.5 rounded-xl border border-border bg-surface px-[18px] py-4 text-sm text-ink-2">
              <Avatar team="rivet" size={28} />
              Pick a role to see its crew.
            </section>
          )}
        </div>
      </div>

      <CrewGaps appId={app?.id ?? null} appName={app?.name ?? null} />
    </div>
  );
}

function LibrarySource({ status }: { status: LibStatus }) {
  const last = status.lastSync;
  const source = status.localPath ? (
    <>
      Local folder <span className="font-mono text-xs">{status.localPath}</span>
    </>
  ) : (
    <>
      <span className="font-mono text-xs">
        {status.url.replace(/^git@|\.git$/g, '')}@{status.branch}
      </span>
      {status.commit && (
        <>
          {' · '}
          <span className="font-mono text-xs">{status.commit}</span>
        </>
      )}
    </>
  );
  return (
    <>
      {source}
      {last && (
        <span className={cx(!last.ok && 'text-dev')}>
          {' · '}
          {last.ok ? 'synced' : 'sync failed'} {fmtAgo(last.at)} ago{last.ok ? '' : `: ${last.message}`}
        </span>
      )}
      {'. '}Sessions copy in only their role's agent and skills; the library itself is never edited.
    </>
  );
}

function RoleRow({
  r,
  plan,
  active,
  modelLabel,
  onClick,
}: {
  r: Role;
  plan: Plan | undefined;
  active: boolean;
  modelLabel: string;
  onClick: () => void;
}) {
  const fit = plan?.crew ? FIT[plan.fit] : null;
  return (
    <button
      type="button"
      onClick={onClick}
      className={cx(
        'flex w-full items-center gap-2.5 px-[14px] py-[7px] text-left',
        active ? 'bg-sunken' : 'hover:bg-bg',
      )}
    >
      <Avatar team={r.team} size={28} />
      <div className="flex min-w-0 flex-1 flex-col gap-px" title={crewProfile(r.role).remit}>
        <div className="flex min-w-0 items-center gap-1.5">
          <span className="truncate font-medium text-sm text-ink">{r.label}</span>
          {crewProfile(r.role).audits && (
            <span className="shrink-0 rounded bg-plan-soft px-1 font-medium text-[10px] text-plan">audits</span>
          )}
        </div>
        <div className="truncate text-ink-3 text-xs">
          {crewProfile(r.role).mascot} · {modelLabel}
          {r.effort !== 'medium' ? ` · ${r.effort}` : ''}
        </div>
      </div>
      {fit && (
        <div className="flex shrink-0 items-center gap-[5px]">
          <span className={cx('size-1.5 rounded-full', fit.dot)} />
          <span className={cx('whitespace-nowrap font-medium text-xs', fit.text)}>{fit.label}</span>
        </div>
      )}
    </button>
  );
}

// ------------------------------------------------------------------ detail

type DiffLine = { k: ' ' | '+' | '-'; t: string };
type InstrRow = { kind: 'keep' | 'change' | 'add'; was?: string; now?: string };

function Detail({
  role,
  plan,
  status,
  stack,
  modelOf,
  swCount,
}: {
  role: Role;
  plan: Plan | undefined;
  status: LibStatus;
  stack: Stack;
  modelOf: (id: string | null | undefined) => Model | undefined;
  swCount: number;
}) {
  const trpc = useTRPC();
  const openPath = useMutation(trpc.shell.openPath.mutationOptions({ onError: (e) => toast.error(e.message) }));
  const crew = plan?.crew;
  const lead = crew?.lead ?? null;
  const m = modelOf(role.models[0]);
  const fb = modelOf(role.fallback);
  const alias = m?.cliAlias ?? role.models[0] ?? '';
  const leadAgent = lead ? status.agents.find((a) => a.name === lead.name && a.team === lead.team) : undefined;
  const leadModel = leadAgent?.model ?? null;
  const fit = plan && crew ? FIT[plan.fit] : null;
  const skillInfo = (name: string, team: string) => status.skills.find((s) => s.name === name && s.team === team);

  // Effective front matter of the session's agent, against the team agent's own.
  const diff: DiffLine[] = [{ k: ' ', t: '---' }];
  if (lead) diff.push({ k: ' ', t: `name: ${lead.name}` });
  else diff.push({ k: ' ', t: `# no team agent: Shipwright's ${role.label} prompt only` });
  if (leadModel && leadModel !== alias)
    diff.push({ k: '-', t: `model: ${leadModel}` }, { k: '+', t: `model: ${alias}` });
  else diff.push({ k: leadModel ? ' ' : '+', t: `model: ${alias}` });
  diff.push({ k: '+', t: `effort: ${role.effort}` });
  if (crew?.skills.length || plan?.leftOut.length || plan?.missingSkills.length) {
    diff.push({ k: ' ', t: 'skills:' });
    for (const s of crew?.skills ?? []) diff.push({ k: '+', t: `  - ${s.name}` });
    for (const n of plan?.leftOut ?? []) diff.push({ k: '-', t: `  - ${n}    # left out: app uses Riverpod` });
    for (const n of plan?.missingSkills ?? []) diff.push({ k: '-', t: `  - ${n}    # not in the library` });
  }
  if (crew?.helpers.length || plan?.missingHelpers.length) {
    diff.push({ k: ' ', t: 'helpers:' });
    for (const h of crew?.helpers ?? []) diff.push({ k: '+', t: `  - ${h.name}` });
    for (const n of plan?.missingHelpers ?? []) diff.push({ k: '-', t: `  - ${n}    # not in the library` });
  }
  diff.push({ k: ' ', t: '---' });
  const updates = diff.filter((d) => d.k !== ' ').length;

  // What the session's instructions keep, change and add.
  const instr: InstrRow[] = [];
  instr.push(
    lead
      ? { kind: 'keep', was: lead.description || `${lead.name} (no description in its front matter).` }
      : { kind: 'keep', was: `You are Shipwright's ${role.label}. Task: <the session's task>` },
  );
  if (plan?.leftOut.length)
    instr.push({
      kind: 'change',
      was: `Team rules: ${plan.leftOut.join(', ')} (RxDart BLoC and Redux).`,
      now: 'Shipwright apps use Riverpod, so those skills are left out of this session.',
    });
  if (leadModel && leadModel !== alias)
    instr.push({
      kind: 'change',
      was: `model: ${leadModel} in the team agent file.`,
      now: `Runs on ${m?.label ?? alias} · ${role.effort}, from Models and routing.`,
    });
  if (status.root)
    instr.push({
      kind: 'add',
      now: `Company guidelines: ${status.root}. Read its README.md index first and open only the files it lists for the topic. Read only; never edit it.`,
    });
  for (const q of QUALITY_RULES) instr.push({ kind: 'add', now: q });
  const toChange = instr.filter((i) => i.kind !== 'keep').length;

  const ctx = `.shipwright/context/${role.role}.md`;
  const cmd =
    !m || m.provider === 'claude'
      ? `claude -p --model ${alias} --effort ${role.effort}${fb && fb.provider === 'claude' && fb.id !== m?.id ? ` --fallback-model ${fb.cliAlias}` : ''} --output-format stream-json --verbose --permission-mode acceptEdits --append-system-prompt "$(cat ${ctx})"`
      : `codex exec --json -m ${alias} -c model_reasoning_effort=${role.effort === 'max' ? 'xhigh' : role.effort} --skip-git-repo-check --sandbox workspace-write -C <app folder> -   # ${ctx} goes at the top of the prompt`;

  const skillsAttached = crew?.skills.length ?? 0;
  const skillsMissing = plan?.missingSkills.length ?? 0;

  return (
    <>
      {/* Role header */}
      <section className="flex flex-wrap items-center gap-[14px] overflow-hidden rounded-xl border border-border bg-surface p-[18px]">
        <Avatar team={role.team} size={52} />
        <div className="flex min-w-[220px] flex-1 flex-col gap-1">
          <div className="flex flex-wrap items-center gap-2">
            <div className="font-semibold text-[18px] text-ink">{role.label}</div>
            {crew && (
              <Tag tone={fit?.tone ?? 'neutral'} className={cx(lead && 'font-mono')}>
                {lead ? lead.name : plan?.missingLead ? `${plan.missingLead} missing` : 'No team agent'}
              </Tag>
            )}
          </div>
          <div className="text-sm text-ink-2">
            {crewProfile(role.role).squad} · {crewProfile(role.role).mascot} · {TEAM_LABEL[role.team] ?? role.team} team
            {role.why ? ` · ${role.why}` : ''}
          </div>
          <div data-testid="crew-remit" className="text-ink text-sm">
            {crewProfile(role.role).remit}
          </div>
          {crewProfile(role.role).audits && (
            <div data-testid="crew-audits" className="text-plan text-xs">
              Audits: {crewProfile(role.role).audits}
            </div>
          )}
        </div>
        <div className="flex shrink-0 flex-col gap-[3px] rounded-xl bg-bg px-3 py-2">
          <div className="font-semibold text-2xs text-ink-3 tracking-[0.6px]">RECOMMENDED</div>
          <div className={cx('font-semibold text-md', m?.provider === 'codex' ? 'text-ink' : 'text-claude')}>
            {m?.label ?? alias} · {role.effort}
          </div>
          <div className="text-ink-3 text-xs">
            {fb ? `fallback ${fb.label} · ` : ''}cap {fmtTokens(role.capFreshTokens)} / session
          </div>
        </div>
      </section>

      {/* Agent file */}
      <section className="overflow-hidden rounded-xl border border-border bg-surface">
        <header className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 border-border border-b px-[18px] py-[14px]">
          <div className="flex min-w-0 items-center gap-2">
            <h3 className="m-0 font-semibold text-base text-ink">Agent file</h3>
            <span className="truncate font-mono text-ink-3 text-xs">
              {lead ? `${lead.team}/agents/${lead.name}.md` : 'Shipwright role prompt'} · {updates}{' '}
              {updates === 1 ? 'change' : 'changes'}
            </span>
          </div>
          <span className="font-mono text-2xs text-ink-3">→ {ctx}</span>
        </header>
        <div className="flex flex-col gap-0.5 overflow-x-auto px-[18px] py-3">
          {diff.map((d, i) => (
            <div
              // biome-ignore lint/suspicious/noArrayIndexKey: static diff lines
              key={i}
              className={cx(
                'flex min-w-max gap-2.5 rounded-[3px] px-2 py-0.5 font-mono text-sm',
                d.k === '+' && 'bg-qa-soft',
                d.k === '-' && 'bg-dev-soft',
              )}
            >
              <span className={cx('w-2.5 shrink-0', d.k === '+' ? 'text-qa' : d.k === '-' ? 'text-dev' : 'text-ink-3')}>
                {d.k === '+' ? '+' : d.k === '-' ? '−' : ''}
              </span>
              <span
                className={cx(
                  'whitespace-pre',
                  d.k === '+' ? 'text-qa-ink' : d.k === '-' ? 'text-dev-ink' : 'text-ink',
                )}
              >
                {d.t}
              </span>
            </div>
          ))}
        </div>
        <div className="flex flex-wrap items-center gap-2.5 border-border border-t bg-bg px-[18px] py-2.5">
          <Info size={14} className="shrink-0 text-ink-3" />
          <div className="min-w-[200px] flex-1 text-ink-2 text-sm">
            The library file is never changed. At session start Shipwright puts the team agent's instructions in the
            system prompt and copies these skills and helpers into the app's .claude/ folder ({swCount} Shipwright
            helpers available).
          </div>
          <Button disabled={!status.root} onClick={() => status.root && openPath.mutate({ path: status.root })}>
            <ExternalLink size={14} />
            Open library
          </Button>
        </div>
      </section>

      <div className="grid grid-cols-1 items-start gap-4 @min-[1240px]:grid-cols-2">
        {/* Skills */}
        <section className="min-w-0 overflow-hidden rounded-xl border border-border bg-surface">
          <header className="flex items-center justify-between gap-3 border-border border-b px-[18px] py-[14px]">
            <h3 className="m-0 font-semibold text-base text-ink">Skills</h3>
            <span className="text-ink-3 text-xs">
              {skillsAttached} attached{skillsMissing ? ` · ${skillsMissing} missing` : ''}
            </span>
          </header>
          {crew?.skills.map((s) => {
            const info = skillInfo(s.name, s.team);
            return (
              <SkillRow key={s.name} icon={<CircleCheck size={14} className="text-qa" />} name={s.name}>
                <span className="text-ink-3">
                  {s.team} team{info ? ` · ${info.lines} lines` : ''}
                </span>
              </SkillRow>
            );
          })}
          {plan?.missingSkills.map((n) => (
            <SkillRow key={n} icon={<CircleX size={14} className="text-dev" />} name={n} className="bg-dev-tint">
              <span className="text-dev">not in any library: find or generate it under Missing skills</span>
            </SkillRow>
          ))}
          {plan?.leftOut.map((n) => (
            <SkillRow key={n} icon={<CircleMinus size={14} className="text-ink-3" />} name={n} muted>
              <span className="text-ink-3">left out: this app uses Riverpod</span>
            </SkillRow>
          ))}
          {!skillsAttached && !skillsMissing && !plan?.leftOut.length && (
            <div className="flex items-center gap-2.5 px-4 py-3 text-ink-2 text-sm">
              <Avatar team="rivet" size={28} />
              {crew ? 'This role gets no team skills, only helpers.' : 'Loading…'}
            </div>
          )}
        </section>

        {/* Instructions */}
        <section className="min-w-0 overflow-hidden rounded-xl border border-border bg-surface">
          <header className="flex items-center justify-between gap-3 border-border border-b px-[18px] py-[14px]">
            <h3 className="m-0 font-semibold text-base text-ink">Instructions</h3>
            {toChange > 0 && (
              <Tag tone="research">
                {toChange} {toChange === 1 ? 'line' : 'lines'} to change
              </Tag>
            )}
          </header>
          {instr.map((r, i) => (
            <InstrItem
              // biome-ignore lint/suspicious/noArrayIndexKey: derived, stable order
              key={i}
              row={r}
            />
          ))}
        </section>
      </div>

      <RoleTools role={role.role} />

      {/* Command */}
      <section className="flex flex-col gap-1.5 overflow-hidden rounded-xl border border-border bg-surface px-[18px] py-3">
        <div className="font-semibold text-ink text-sm">What the adapter will run</div>
        <Code>{cmd}</Code>
        {stack.mobile !== 'flutter' && role.team === 'mobile' && (
          <div className="text-2xs text-ink-3">
            The team's Flutter agents apply only when the app's mobile stack is Flutter.
          </div>
        )}
      </section>
    </>
  );
}

function SkillRow({
  icon,
  name,
  children,
  className,
  muted,
}: {
  icon: ReactNode;
  name: string;
  children: ReactNode;
  className?: string;
  muted?: boolean;
}) {
  return (
    <div className={cx('flex items-center gap-2.5 border-border border-b px-4 py-[9px] last:border-b-0', className)}>
      <span className="shrink-0">{icon}</span>
      <div className="flex min-w-0 flex-col gap-px">
        <div className={cx('truncate font-mono text-sm', muted ? 'text-ink-3 line-through' : 'text-ink')}>{name}</div>
        <div className="truncate text-2xs">{children}</div>
      </div>
    </div>
  );
}

function InstrItem({ row }: { row: InstrRow }) {
  const head =
    row.kind === 'keep'
      ? { icon: <CircleCheck size={13} className="text-qa" />, label: 'Keep', cls: 'text-qa' }
      : row.kind === 'change'
        ? { icon: <RefreshCw size={13} className="text-research" />, label: 'Change', cls: 'text-research' }
        : { icon: <CirclePlus size={13} className="text-plan" />, label: 'Add', cls: 'text-plan' };
  return (
    <div className="flex flex-col gap-1 border-border border-b px-4 py-2.5 last:border-b-0">
      <div className="flex items-center gap-1.5">
        {head.icon}
        <span className={cx('font-semibold text-xs', head.cls)}>{head.label}</span>
      </div>
      {row.was && (
        <div className={cx('text-sm leading-[17px]', row.kind === 'change' ? 'text-ink-3' : 'text-ink')}>{row.was}</div>
      )}
      {row.now && <div className="font-medium text-ink text-sm leading-[17px]">{row.now}</div>}
    </div>
  );
}

// ------------------------------------------------------------------ controls

function Sel({
  label,
  value,
  onChange,
  children,
  className,
  disabled,
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  children: ReactNode;
  className?: string;
  disabled?: boolean;
}) {
  return (
    <Select size="lg" wrapClassName={className} aria-label={label} value={value} disabled={disabled} onValue={onChange}>
      {children}
    </Select>
  );
}

function StackSel({
  label,
  value,
  options,
  onChange,
  disabled,
  required,
}: {
  label: string;
  value: string | null;
  options: string[];
  onChange: (v: string | null) => void;
  disabled?: boolean;
  required?: boolean;
}) {
  return (
    <label className="flex items-center gap-1.5">
      <span>{label}</span>
      <Select
        size="sm"
        className="font-mono text-xs"
        aria-label={label}
        value={value ?? ''}
        disabled={disabled}
        onValue={(v) => onChange(v || null)}
      >
        {!required && <option value="">none</option>}
        {options.map((o) => (
          <option key={o} value={o}>
            {o}
          </option>
        ))}
      </Select>
    </label>
  );
}

// ------------------------------------------------------------------ not cloned yet

function NotSynced({
  status,
  syncing,
  onSync,
  onLocal,
}: {
  status: LibStatus;
  syncing: boolean;
  onSync: () => void;
  onLocal: (path: string) => void;
}) {
  const trpc = useTRPC();
  const [path, setPath] = useState(status.localPath ?? '');
  const pick = useMutation(trpc.apps.pickFolder.mutationOptions({ onSuccess: (p) => p && setPath(p) }));
  const last = status.lastSync;
  return (
    <section className="flex flex-col items-start gap-4 rounded-xl border border-border bg-surface px-[18px] py-[18px] sm:flex-row">
      <Avatar team="rivet" size={52} />
      <div className="flex min-w-0 flex-1 flex-col gap-3">
        <div className="flex flex-col gap-1">
          <div className="font-semibold text-[15px] text-ink">The team library isn't cloned yet</div>
          <div className="text-ink-2 text-sm leading-[17px]">
            {status.localPath ? (
              <>
                Shipwright reads the team library from <span className="font-mono text-xs">{status.localPath}</span>,
                but that folder can't be read.
              </>
            ) : (
              <>
                Shipwright clones <span className="font-mono text-xs">{status.url}</span> ({status.branch}) to
                ~/.shipwright/library
              </>
            )}{' '}
            and gives each session only the team agent and skills its role needs. Until then, sessions get Shipwright's
            own {status.agents.filter((a) => a.builtIn).length} helper agents only.
          </div>
          {last && !last.ok && (
            <div className="text-dev text-xs">
              Last sync {fmtAgo(last.at)} ago failed: {last.message}
            </div>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button kind="primary" size="md" disabled={syncing} onClick={onSync}>
            <RefreshCw size={14} className={cx(syncing && 'animate-spin')} />
            {syncing ? 'Syncing…' : 'Sync library'}
          </Button>
          <span className="text-ink-3 text-xs">or</span>
          <input
            aria-label="Use a local folder"
            className={cx(inputCls, 'h-[34px] min-w-[240px] flex-1 font-mono text-xs')}
            placeholder="Use a local folder, e.g. ~/work/agentic-coding-guidelines"
            value={path}
            onChange={(e) => setPath(e.target.value)}
          />
          <Button size="md" onClick={() => pick.mutate()}>
            <FolderOpen size={14} />
            Choose…
          </Button>
          <Button size="md" disabled={!path.trim() || syncing} onClick={() => onLocal(path.trim())}>
            Use folder
          </Button>
        </div>
      </div>
    </section>
  );
}
