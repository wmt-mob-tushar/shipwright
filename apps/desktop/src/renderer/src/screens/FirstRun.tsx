/**
 * Welcome wizard (Stage 1 · Set up the crew, once per machine): Machine check → Providers and accounts → Models and
 * routing → Crew → Meet Rivet. The step is saved (`setup.step`) so setup resumes where it stopped, and Settings can
 * run it again. Roles are assigned to models and harnesses from the providers signed in (Router.autoAssign).
 */
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useNavigate } from '@tanstack/react-router';
import { Check, ChevronLeft, ChevronRight, Lock, Rocket } from 'lucide-react';
import { type ReactNode, useEffect, useState } from 'react';
import { toast } from 'sonner';
import { Avatar, Button } from '../components/ui';
import { cx } from '../lib/format';
import { useTRPC } from '../lib/trpc';
import { CrewStep, ModelsStep, type PresetId, RivetStep } from './setup/CrewSteps';
import { MachineStep } from './setup/MachineStep';
import { ProvidersStep } from './setup/ProvidersStep';

type StepId = 'machine' | 'providers' | 'models' | 'crew' | 'rivet';

const STEPS: { id: StepId; label: string; hi: string; say: string; title: string; body: string }[] = [
  {
    id: 'machine',
    label: 'Machine check',
    hi: "Hi, I'm Rivet.",
    say: "I'll check this machine first, then we'll sign in and set up your crew.",
    title: 'Shipwright runs the CLIs already on this machine',
    body: "Agents are short-lived agent CLI sessions. Builds, tests and uploads run as plain scripts. Here's what we found, and what each tool is for.",
  },
  {
    id: 'providers',
    label: 'Providers & accounts',
    hi: 'Who can do the work?',
    say: 'I only give roles to harnesses you are signed in to.',
    title: 'Sign in to the harnesses you pay for',
    body: 'Each sign-in adds capacity on your own plan. Two providers keep research and test code independent; one is enough to start.',
  },
  {
    id: 'models',
    label: 'Models & routing',
    hi: 'How hard should they think?',
    say: 'Pick a preset. I map it onto the models you can actually run.',
    title: 'Models and routing',
    body: 'Every role gets a first-choice model and fallbacks from the providers signed in. Roles you edit by hand are kept.',
  },
  {
    id: 'crew',
    label: 'Crew',
    hi: "Here's your crew.",
    say: 'Each role, who runs it, and the team agent and skills it gets.',
    title: 'The crew every app starts with',
    body: 'Team agents and skills come from the team library. Fill a gap now or later in Settings › Team agent files.',
  },
  {
    id: 'rivet',
    label: 'Meet Rivet',
    hi: 'All set.',
    say: "I'll keep the crew in step when sign-ins change.",
    title: 'Ready for your first app',
    body: 'Add an app and I take it through eight phases. You approve the work at seven gates.',
  },
];

function Stepper({ at, reached, onGo }: { at: number; reached: number; onGo: (i: number) => void }) {
  return (
    <ol className="m-0 flex list-none flex-wrap items-center gap-1.5 p-0" aria-label="Setup steps">
      {STEPS.map((s, i) => {
        const done = i < at || (i <= reached && i !== at);
        return (
          <li key={s.id} className="flex items-center gap-1.5">
            <button
              type="button"
              data-testid={`stepper-${s.id}`}
              aria-current={i === at ? 'step' : undefined}
              disabled={i > reached}
              onClick={() => onGo(i)}
              className={cx(
                'flex items-center gap-2 rounded-full border px-2.5 py-1 text-sm font-medium transition-colors disabled:cursor-default',
                i === at
                  ? 'border-ink bg-ink text-on-ink'
                  : done
                    ? 'border-border bg-surface text-ink hover:bg-sunken'
                    : 'border-border text-ink-3',
              )}
            >
              <span
                className={cx(
                  'flex size-[18px] items-center justify-center rounded-full font-mono text-2xs',
                  i === at ? 'bg-on-ink text-ink' : done ? 'bg-qa text-on-ink' : 'bg-sunken text-ink-3',
                )}
              >
                {done ? <Check size={11} strokeWidth={3} /> : i + 1}
              </span>
              {s.label}
            </button>
            {i < STEPS.length - 1 && <span className="h-px w-4 bg-border-strong" />}
          </li>
        );
      })}
    </ol>
  );
}

export function FirstRun() {
  const trpc = useTRPC();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const state = useQuery(trpc.setup.state.queryOptions());
  const currentPreset = useQuery(trpc.routing.preset.queryOptions());
  const [at, setAt] = useState<number | null>(null);
  const [reached, setReached] = useState(0);
  const [preset, setPreset] = useState<PresetId | null>(null);

  // Resume where setup stopped.
  useEffect(() => {
    if (at !== null || !state.data) return;
    const i = Math.max(
      0,
      STEPS.findIndex((s) => s.id === state.data.step),
    );
    setAt(i);
    setReached(i);
  }, [state.data, at]);
  useEffect(() => {
    if (preset === null && currentPreset.data) setPreset(currentPreset.data as PresetId);
  }, [currentPreset.data, preset]);

  const save = useMutation(trpc.setup.setStep.mutationOptions());
  const apply = useMutation(
    trpc.routing.applyPreset.mutationOptions({
      onSuccess: () => {
        void qc.invalidateQueries({ queryKey: trpc.setup.pathKey() });
        void qc.invalidateQueries({ queryKey: trpc.routing.pathKey() });
      },
      onError: (e) => toast.error(e.message),
    }),
  );
  const finish = useMutation(
    trpc.setup.finish.mutationOptions({
      onSuccess: () => void qc.invalidateQueries({ queryKey: trpc.machine.firstRunDone.queryKey() }),
    }),
  );

  const i = at ?? 0;
  const step = STEPS[i]!;
  const go = (n: number, keep = true) => {
    const next = Math.max(0, Math.min(STEPS.length - 1, n));
    // Leaving Models and routing: the chosen preset is applied (roles you edited are kept). Skip leaves it as it was.
    if (keep && step.id === 'models' && preset && preset !== currentPreset.data) apply.mutate({ preset });
    setAt(next);
    setReached((r) => Math.max(r, next));
    save.mutate({ step: STEPS[next]!.id });
  };
  const seen = useMutation(trpc.startup.seen.mutationOptions());
  const done = async (to: '/' | '/apps/new') => {
    await finish.mutateAsync();
    // The machine was just checked here: skip this launch's startup check.
    await seen.mutateAsync().catch(() => null);
    void navigate({ to });
  };

  let body: ReactNode;
  if (step.id === 'machine') body = <MachineStep onAccounts={() => go(1)} />;
  else if (step.id === 'providers') body = <ProvidersStep />;
  else if (step.id === 'models') body = <ModelsStep preset={preset ?? 'balanced'} onPreset={setPreset} />;
  else if (step.id === 'crew') body = <CrewStep />;
  else body = <RivetStep />;
  const last = i === STEPS.length - 1;
  const aside = step.id === 'machine' || step.id === 'rivet';

  return (
    <div
      className="flex flex-col gap-8 xl:flex-row xl:items-start lg:px-5 lg:py-4"
      data-testid={`setup-step-${step.id}`}
    >
      <div className="flex min-w-0 flex-1 flex-col gap-6">
        <div className="flex flex-col gap-2">
          <div className="flex items-center gap-[14px] pb-2">
            <span className="flex size-24 shrink-0 items-center justify-center overflow-hidden rounded-full bg-sunken">
              <Avatar team="rivet" size={96} />
            </span>
            <div className="flex flex-col gap-[3px] rounded-[12px_12px_12px_4px] border border-border bg-surface px-[14px] py-[10px]">
              <div className="text-base font-semibold text-ink">{step.hi}</div>
              <div className="text-sm text-ink-2">{step.say}</div>
            </div>
          </div>
          <Stepper at={i} reached={reached} onGo={go} />
          <div className="pt-2 text-xs font-semibold uppercase tracking-[0.6px] text-ink-3">
            Step {i + 1} of {STEPS.length} · {step.label}
          </div>
          <h1 className="m-0 text-[28px] font-semibold leading-tight tracking-[-0.6px] text-ink">{step.title}</h1>
          <p className="m-0 max-w-[640px] text-base leading-[21px] text-ink-2">{step.body}</p>
        </div>

        {at === null ? null : body}

        <div className="flex flex-wrap items-center gap-3">
          <div className="flex min-w-0 flex-1 items-center gap-2 text-sm text-ink-3">
            <Lock size={14} className="shrink-0" />
            Sign-ins stay in each CLI's own folder. Agents only ever see variable names.
          </div>
          {!last && (
            <Button
              size="md"
              kind="ghost"
              data-testid="setup-later"
              title="Finish setup now; Settings › Run setup again brings this back"
              onClick={() => void done('/')}
              disabled={finish.isPending}
            >
              Set up later
            </Button>
          )}
          {i > 0 && (
            <Button size="md" kind="ghost" data-testid="setup-back" onClick={() => go(i - 1)}>
              <ChevronLeft size={15} /> Back
            </Button>
          )}
          {last ? (
            <>
              <Button size="md" data-testid="setup-home" onClick={() => void done('/')} disabled={finish.isPending}>
                Go to Home
              </Button>
              <Button
                kind="primary"
                size="md"
                data-testid="setup-start"
                onClick={() => void done('/apps/new')}
                disabled={finish.isPending}
              >
                <Rocket size={15} /> Start your first app
              </Button>
            </>
          ) : (
            <>
              <Button size="md" data-testid="setup-skip" onClick={() => go(i + 1, false)}>
                Skip for now
              </Button>
              <Button kind="primary" size="md" data-testid="setup-next" onClick={() => go(i + 1)}>
                Continue to {STEPS[i + 1]!.label.toLowerCase()} <ChevronRight size={15} />
              </Button>
            </>
          )}
        </div>
      </div>

      {aside && <PhasesPanel />}
    </div>
  );
}

/** Station ring colour, then the rail colour below it (design: research → plan → dev → ink). */
export const PHASES: { code: string; name: string; desc: string; gate?: string; ring: string; line?: string }[] = [
  { code: 'P0', name: 'Intake', desc: 'Stack, backend, login, money', ring: 'border-ink', line: 'bg-research' },
  {
    code: 'P1',
    name: 'Discovery',
    desc: 'Scout scores 10 ideas',
    gate: 'G1',
    ring: 'border-research',
    line: 'bg-research',
  },
  {
    code: 'P2',
    name: 'Research',
    desc: 'Two analysts, one verdict',
    gate: 'G2',
    ring: 'border-research',
    line: 'bg-plan',
  },
  { code: 'P3', name: 'Plan', desc: 'PRD, modules, schema', gate: 'G3', ring: 'border-plan', line: 'bg-plan' },
  {
    code: 'P4',
    name: 'Design',
    desc: 'Screens in Pencil, QA alongside',
    gate: 'G4',
    ring: 'border-plan',
    line: 'bg-dev',
  },
  { code: 'P5', name: 'Build', desc: 'Modules in parallel loops', gate: 'G5', ring: 'border-dev', line: 'bg-ink' },
  { code: 'P6', name: 'Release', desc: 'App Distribution to testers', gate: 'G6', ring: 'border-ink', line: 'bg-ink' },
  { code: 'P7', name: 'Store', desc: 'Listing, compliance, submit', gate: 'G7', ring: 'border-ink' },
];

/** "What happens after you add an app": the eight phases and seven gates (design 01 · First run, right column). */
export function PhasesPanel() {
  return (
    <aside className="flex flex-col rounded-xl border border-border bg-surface p-5 xl:w-[340px] xl:shrink-0">
      <div className="text-base font-semibold text-ink">What happens after you add an app</div>
      <div className="text-sm leading-[17px] text-ink-3">Eight phases. You approve the work at seven gates.</div>
      <ol className="m-0 mt-3 flex list-none flex-col p-0">
        {PHASES.map((p) => (
          <li key={p.code} className="flex min-h-[52px] gap-3">
            <div className="flex w-[14px] shrink-0 flex-col items-center">
              <span className={cx('mt-0.5 size-[14px] shrink-0 rounded-full border-[3px] bg-surface', p.ring)} />
              {p.line && <span className={cx('w-[3px] flex-1', p.line)} />}
            </div>
            <div className="flex min-w-0 flex-1 flex-col gap-0.5 pb-[14px]">
              <div className="flex items-center gap-1.5">
                <span className="font-mono text-2xs text-ink-3">{p.code}</span>
                <span className="text-md font-semibold text-ink">{p.name}</span>
                {p.gate && (
                  <span className="ml-auto rounded-sm bg-sunken px-1.5 py-0.5 text-xs font-medium text-ink-2">
                    {p.gate}
                  </span>
                )}
              </div>
              <div className="text-sm text-ink-2">{p.desc}</div>
            </div>
          </li>
        ))}
      </ol>
    </aside>
  );
}
