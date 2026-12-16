/**
 * 11 New app · Intake (Pencil hLSym). Creates the app folder and its contract skeleton, registers it, and
 * installs the whole crew (team agents, skills, helpers) for the chosen stack. Nothing runs until you start.
 */
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useNavigate, useSearch } from '@tanstack/react-router';
import { AlertTriangle, ArrowLeft, Check, FolderOpen, Lightbulb } from 'lucide-react';
import { type ReactNode, useEffect, useRef, useState } from 'react';
import { toast } from 'sonner';
import { Avatar, Button, inputCls, Switch } from '../components/ui';
import { cx } from '../lib/format';
import { useTRPC } from '../lib/trpc';
import { ReusedFromApps } from './Learned';

type Mobile = 'flutter' | 'react-native' | 'native';
type BackendPick = 'supabase' | 'node-mongodb' | 'node-postgres' | 'firebase' | 'existing';

const MOBILE: { id: Mobile; label: string; body: string }[] = [
  { id: 'flutter', label: 'Flutter', body: 'Riverpod 3, go_router, freezed models. Lint catches most agent mistakes.' },
  { id: 'react-native', label: 'React Native', body: 'Expo, Expo Router, Zustand, TanStack Query.' },
  { id: 'native', label: 'Native', body: 'SwiftUI and Compose. Wakes two developers per module.' },
];

const BACKEND: { id: BackendPick; label: string; body: string; wakes: string }[] = [
  {
    id: 'supabase',
    label: 'Supabase',
    body: 'Auth, Postgres, storage and realtime out of the box',
    wakes: 'Supabase specialist, API QA',
  },
  {
    id: 'node-mongodb',
    label: 'Node.js + MongoDB',
    body: 'Custom business logic, an existing MERN team, a web admin',
    wakes: 'Backend developer (team Node lead), API QA',
  },
  {
    id: 'node-postgres',
    label: 'Node.js + PostgreSQL',
    body: 'Relational data with custom logic, NestJS + Prisma',
    wakes: 'Same as MERN, with Prisma',
  },
  {
    id: 'firebase',
    label: 'Firebase',
    body: 'Simple realtime apps already on Google',
    wakes: 'Backend developer (Firestore rules), API QA',
  },
  {
    id: 'existing',
    label: 'Existing or client API',
    body: 'Import an OpenAPI or Postman file',
    wakes: 'API QA writes contract tests first',
  },
];

const TEAMS: { key: string; label: string }[] = [
  { key: 'product', label: 'Product' },
  { key: 'design', label: 'Design' },
  { key: 'qa', label: 'QA' },
  { key: 'mobile', label: 'Mobile' },
  { key: 'backend', label: 'Backend' },
  { key: 'devops', label: 'DevOps' },
  { key: 'marketing', label: 'Marketing' },
  { key: 'rivet', label: 'Rivet' },
];

const SIGN_IN_OPTS = [
  ['guest', 'No account', 'Use it without signing in'],
  ['email', 'Email + password', ''],
  ['magic-link', 'Email link', 'No password'],
  ['google', 'Google', ''],
  ['apple', 'Apple', 'Required on iOS with other social logins'],
  ['phone', 'Phone (OTP)', 'SMS costs money'],
] as const;
type SignInId = (typeof SIGN_IN_OPTS)[number][0];
const MONEY_OPTS = [
  ['decide', 'Let the PM decide', 'From the research: free vs paid and prices'],
  ['free', 'Free', 'No payments'],
  ['freemium-subscription', 'Freemium + subscription', 'Free core, paid plan monthly or yearly (RevenueCat)'],
  ['one-time-unlock', 'One-time unlock', 'Free, one in-app purchase unlocks everything'],
  ['paid', 'Paid up front', 'Pay to install'],
  ['ads', 'Free with ads', 'Banner or rewarded ads'],
] as const;
type MoneyId = (typeof MONEY_OPTS)[number][0];

const STEPS: { n: number; label: string; soon?: string }[] = [
  { n: 1, label: 'Idea' },
  { n: 2, label: 'Stack & backend' },
  { n: 3, label: 'Login & money' },
  { n: 4, label: 'Brand & testers' },
  { n: 5, label: 'Review & create' },
];

// raw-colour: stored app colour ids (light-theme team hexes); appTone() in lib/theme maps each to its token.
const COLORS = ['#178A4C', '#2A5BD7', '#C98200', '#B83A72', '#5B5BD6', '#D23B2E'];

function backendOf(b: BackendPick) {
  if (b === 'node-mongodb') return { backend: 'node' as const, database: 'mongodb' as const };
  if (b === 'node-postgres') return { backend: 'node' as const, database: 'postgres' as const };
  return { backend: b, database: null };
}

function Radio({ on }: { on: boolean }) {
  return (
    <span
      className={cx(
        'mt-0.5 inline-block size-[18px] shrink-0 rounded-full border',
        on ? 'border-ink bg-ink shadow-[inset_0_0_0_4px_var(--color-ink)]' : 'border-border-strong bg-surface',
      )}
    />
  );
}

function Section({ title, sub, children }: { title: string; sub?: string; children: ReactNode }) {
  return (
    <section className="flex flex-col gap-2.5">
      <div className="flex items-baseline gap-2">
        <h2 className="text-md font-semibold text-ink">{title}</h2>
        {sub && <span className="text-sm text-ink-3">{sub}</span>}
      </div>
      {children}
    </section>
  );
}

export function NewApp() {
  const trpc = useTRPC();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const [step, setStep] = useState(1);
  const [name, setName] = useState('');
  const search = useSearch({ strict: false }) as { idea?: string };
  const [idea, setIdea] = useState(search.idea ?? '');
  const [references, setReferences] = useState('');
  const [category, setCategory] = useState('');
  const [discovery, setDiscovery] = useState(true);
  const [admin, setAdmin] = useState<'auto' | 'yes' | 'no'>('auto');
  const [mobile, setMobile] = useState<Mobile>('flutter');
  const [flutterState, setFlutterState] = useState<'riverpod' | 'wmt-bloc'>('riverpod');
  const [backend, setBackend] = useState<BackendPick>('supabase');
  // Platforms start from the default (Settings › Source control): Android only; iOS needs a Mac (CI/CD later).
  const platformDefault = useQuery(trpc.platforms.default.queryOptions());
  const mac = platformDefault.data?.mac ?? false;
  const [android, setAndroid] = useState(true);
  const [ios, setIos] = useState(false);
  const seeded = useRef(false);
  useEffect(() => {
    const d = platformDefault.data;
    if (!d || seeded.current) return;
    seeded.current = true;
    setAndroid(d.value.android);
    setIos(d.value.ios);
  }, [platformDefault.data]);
  const [parentDir, setParentDir] = useState<string | null>(null);
  const [color] = useState(() => COLORS[Math.floor(Math.random() * COLORS.length)]);

  const be = backendOf(backend);
  const stack = { mobile, backend: be.backend, web: null, flutterState };
  const { data: plan } = useQuery(trpc.apps.plan.queryOptions({ stack, discovery, admin, idea }));
  const folder = parentDir ?? plan?.parentDir ?? '~/shipwright-apps';
  const slug =
    name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 40) || 'app';

  const pick = useMutation(trpc.apps.pickFolder.mutationOptions({ onSuccess: (p) => p && setParentDir(p) }));
  const register = useMutation(
    trpc.apps.register.mutationOptions({
      onSuccess: (a) => {
        toast.success(`${a.name} added and its crew configured.`);
        void qc.invalidateQueries({ queryKey: trpc.apps.pathKey() });
        void navigate({ to: '/apps/$appId', params: { appId: a.id } });
      },
      onError: (e) => toast.error(e.message),
    }),
  );
  const create = useMutation(
    trpc.apps.create.mutationOptions({
      onSuccess: (r) => {
        toast.success(`${r.app.name} created`, {
          description: `${r.crew.roles.length} agents configured with ${r.crew.skills.length} team skills. Nothing runs until you start a session.`,
        });
        void qc.invalidateQueries({ queryKey: trpc.apps.pathKey() });
        void navigate({ to: '/apps/$appId/plan', params: { appId: r.app.id } });
      },
      onError: (e) => toast.error(e.message),
    }),
  );

  const ideaOk = name.trim().length >= 2 && idea.trim().length >= 10;
  const next = () => setStep((s) => Math.min(5, s + 1));
  const back = () => setStep((s) => Math.max(1, s - 1));
  // Step 3 · Login & money; step 4 · Brand & testers. Left empty, the agents decide.
  const [signIn, setSignIn] = useState<SignInId[]>([]);
  const [money, setMoney] = useState<MoneyId>('decide');
  const [monthly, setMonthly] = useState('');
  const [yearly, setYearly] = useState('');
  const [trial, setTrial] = useState('');
  const [tone, setTone] = useState('');
  const [brandColors, setBrandColors] = useState('');
  const [nameByAgent, setNameByAgent] = useState(true);
  const [testers, setTesters] = useState('');
  const testerGroups = testers
    .split(/[,\n]/)
    .map((x) => x.trim())
    .filter(Boolean)
    .slice(0, 20);
  const priceText = [
    monthly.trim() && `${monthly.trim()}${money === 'freemium-subscription' ? '/mo' : ''}`,
    money === 'freemium-subscription' && yearly.trim() && `${yearly.trim()}/yr`,
    money === 'freemium-subscription' && trial && `${trial}-day trial`,
  ]
    .filter(Boolean)
    .join(', ');
  const addExisting = async () => {
    const p = await pick.mutateAsync();
    if (p) register.mutate({ path: p });
  };

  const grouped = TEAMS.map((t) => ({ ...t, roles: (plan?.woken ?? []).filter((r) => r.team === t.key) })).filter(
    (g) => g.roles.length,
  );
  const skillCount = new Set((plan?.woken ?? []).flatMap((r) => r.skills)).size;
  const { data: models = [] } = useQuery(trpc.routing.models.queryOptions());
  const modelName = (id: string) => models.find((m) => m.id === id)?.label ?? id;
  const harnesses = [...new Set((plan?.woken ?? []).map((r) => r.harness).filter(Boolean))].join(', ');
  const leads = (plan?.woken ?? []).filter((r) => r.lead).length;

  return (
    <div className="mx-auto flex w-full max-w-[1180px] flex-col gap-6 xl:flex-row xl:items-start">
      {/* Step rail */}
      <nav className="flex shrink-0 gap-1 overflow-x-auto xl:sticky xl:top-0 xl:w-[200px] xl:flex-col">
        {STEPS.map((s) => {
          const done = s.n < step && !s.soon;
          const cur = s.n === step;
          return (
            <button
              key={s.n}
              type="button"
              disabled={!!s.soon || (s.n > 1 && !ideaOk)}
              title={s.soon ? `Coming in ${s.soon}` : undefined}
              onClick={() => setStep(s.n)}
              className={cx(
                'flex shrink-0 items-start gap-2.5 rounded-lg px-2.5 py-2 text-left',
                cur && 'border border-border bg-surface',
                s.soon && 'cursor-default',
              )}
            >
              <span
                className={cx(
                  'mt-px flex size-5 shrink-0 items-center justify-center rounded-full text-2xs font-semibold',
                  done ? 'bg-qa text-on-ink' : cur ? 'bg-ink text-on-ink' : 'bg-sunken text-ink-3',
                )}
              >
                {done ? <Check size={12} strokeWidth={3} /> : s.n}
              </span>
              <span className="flex flex-col gap-px">
                <span
                  className={cx(
                    'text-md',
                    cur || done ? 'font-semibold text-ink' : 'text-ink-3',
                    s.soon && 'opacity-60',
                  )}
                >
                  {s.label}
                </span>
                {s.n === 1 && name && <span className="text-xs text-ink-3">{name} · you bring it</span>}
                {s.n === 2 && step > 1 && (
                  <span className="text-xs text-ink-3">
                    {MOBILE.find((m) => m.id === mobile)?.label} · {BACKEND.find((b) => b.id === backend)?.label}
                  </span>
                )}
                {s.soon && <span className="text-xs text-ink-3">Coming in {s.soon}</span>}
              </span>
            </button>
          );
        })}
      </nav>

      {/* Main column */}
      <div className="flex min-w-0 flex-1 flex-col gap-6">
        {step === 1 && (
          <>
            <div className="flex flex-col gap-2">
              <h1 className="text-[24px] font-semibold tracking-[-0.4px] text-ink">What do you want to build?</h1>
              <p className="max-w-[560px] text-md text-ink-2">
                Your answers go into <code className="font-mono text-sm">docs/00-intake.md</code>. The analysts and the
                PM start from it; nothing runs until you start a session.
              </p>
            </div>
            <Section title="Name">
              <input
                className={cx(inputCls, 'h-10 max-w-[420px] text-md')}
                placeholder="SplitNest"
                value={name}
                maxLength={60}
                onChange={(e) => setName(e.target.value)}
              />
              <span className="text-xs text-ink-3">
                Folder: {folder}/{slug}
              </span>
            </Section>
            <Section title="Idea" sub="One or two sentences: who it is for and the job it does">
              <textarea
                className={cx(inputCls, 'h-24 resize-none py-2 text-md')}
                placeholder="Flatmates split rent, bills and groceries without a shared spreadsheet."
                value={idea}
                onChange={(e) => setIdea(e.target.value)}
              />
            </Section>
            <Section title="Category" sub="Optional. Apps in the same category reuse each other's research">
              <input
                className={cx(inputCls, 'text-md')}
                placeholder="habit tracker"
                value={category}
                onChange={(e) => setCategory(e.target.value)}
              />
            </Section>
            <Section title="References" sub="Products or links to study, one per line. Studied, never copied">
              <textarea
                className={cx(inputCls, 'h-20 resize-none py-2 font-mono text-sm')}
                placeholder={'https://play.google.com/store/apps/details?id=…\nCompetitor name · what to learn from it'}
                value={references}
                onChange={(e) => setReferences(e.target.value)}
              />
            </Section>
            <div className="flex items-center justify-between gap-4 rounded-lg border border-border bg-surface px-4 py-3">
              <div className="flex flex-col gap-0.5">
                <span className="text-md font-medium text-ink">Discovery</span>
                <span className="text-sm text-ink-2">
                  {discovery
                    ? 'Two analysts research the market and your references; a reconcile step merges them before the PRD.'
                    : 'Skipped: the PM writes the PRD straight from your idea.'}
                </span>
              </div>
              <Switch checked={discovery} onChange={setDiscovery} label="Run discovery" />
            </div>
            <div className="flex items-center justify-between gap-3 border-t border-border pt-5">
              <button
                type="button"
                onClick={() => void addExisting()}
                className="flex items-center gap-1.5 text-sm text-ink-2 hover:text-ink"
              >
                <FolderOpen size={14} /> Add an existing folder instead
              </button>
              <Button kind="primary" size="md" disabled={!ideaOk} onClick={next}>
                Continue to stack & backend
              </Button>
            </div>
          </>
        )}

        {step === 2 && (
          <>
            <div className="flex flex-col gap-2">
              <h1 className="text-[24px] font-semibold tracking-[-0.4px] text-ink">
                How should {name || 'this app'} be built?
              </h1>
              <p className="max-w-[560px] text-md text-ink-2">
                These answers go into 00-intake.md. The Architect reads them at Plan, and changing one later re-plans
                only the modules it affects.
              </p>
            </div>
            <div className="flex items-center gap-3 rounded-lg border border-border bg-surface px-4 py-3">
              <Lightbulb size={16} className="shrink-0 text-research" />
              <span className="min-w-0 flex-1 text-md text-ink">{idea}</span>
              <span className="shrink-0 text-sm text-ink-2">Skip Discovery</span>
              <Switch checked={!discovery} onChange={(v) => setDiscovery(!v)} label="Skip discovery" />
            </div>

            <Section title="Stack" sub="One per app">
              <div className="grid gap-3 sm:grid-cols-3">
                {MOBILE.map((m) => (
                  <button
                    key={m.id}
                    type="button"
                    onClick={() => setMobile(m.id)}
                    className={cx(
                      'flex flex-col gap-2 rounded-lg bg-surface p-3.5 text-left',
                      mobile === m.id ? 'border-2 border-ink' : 'border border-border hover:border-border-strong',
                    )}
                  >
                    <span className="flex items-center gap-2">
                      <Radio on={mobile === m.id} />
                      <span className="text-md font-semibold text-ink">{m.label}</span>
                      {m.id === 'flutter' && (
                        <span className="ml-auto rounded bg-sunken px-1.5 py-0.5 text-2xs text-ink-2">Default</span>
                      )}
                    </span>
                    <span className="text-sm text-ink-2">{m.body}</span>
                  </button>
                ))}
              </div>
              {mobile === 'flutter' && (
                <div className="flex flex-wrap items-center gap-2 text-sm text-ink-2">
                  <span>State management</span>
                  {(
                    [
                      ['riverpod', 'Riverpod (Shipwright default)'],
                      ['wmt-bloc', 'Team Redux + BLoC'],
                    ] as const
                  ).map(([id, label]) => (
                    <button
                      key={id}
                      type="button"
                      onClick={() => setFlutterState(id)}
                      className={cx(
                        'rounded-md border px-2 py-1',
                        flutterState === id
                          ? 'border-ink bg-ink text-on-ink'
                          : 'border-border-strong bg-surface text-ink',
                      )}
                    >
                      {label}
                    </button>
                  ))}
                </div>
              )}
            </Section>

            <Section title="Platforms">
              <div className="flex flex-wrap items-center gap-3">
                {(
                  [
                    ['Android', android, setAndroid, false],
                    ['iOS', ios && mac, setIos, !mac],
                  ] as const
                ).map(([label, on, set, off]) => (
                  <button
                    key={label}
                    type="button"
                    disabled={off}
                    data-testid={`platform-${label.toLowerCase()}`}
                    title={off ? (platformDefault.data?.note ?? undefined) : undefined}
                    onClick={() => !off && set(!on)}
                    className={cx(
                      'flex items-center gap-2 rounded-lg border border-border bg-surface px-3.5 py-2 text-md text-ink',
                      off && 'cursor-not-allowed opacity-50',
                    )}
                  >
                    <span
                      className={cx(
                        'flex size-4 items-center justify-center rounded border',
                        on ? 'border-ink bg-ink text-on-ink' : 'border-border-strong',
                      )}
                    >
                      {on && <Check size={11} strokeWidth={3} />}
                    </span>
                    {label}
                  </button>
                ))}
                {!mac && platformDefault.data?.note && (
                  <span className="flex max-w-[420px] items-start gap-1.5 text-sm text-ink-2" data-testid="ios-note">
                    <AlertTriangle size={14} className="mt-0.5 shrink-0 text-research" />
                    {platformDefault.data.note}
                  </span>
                )}
              </div>
            </Section>

            <Section title="Backend" sub="Supabase covers most apps">
              <div className="flex flex-col overflow-hidden rounded-lg border border-border bg-surface">
                {BACKEND.map((b, i) => (
                  <button
                    key={b.id}
                    type="button"
                    onClick={() => setBackend(b.id)}
                    className={cx(
                      'grid gap-2 px-4 py-3 text-left sm:grid-cols-[1fr_260px]',
                      i > 0 && 'border-t border-border',
                      backend === b.id ? 'bg-sunken/60' : 'hover:bg-sunken/40',
                    )}
                  >
                    <span className="flex items-start gap-3">
                      <Radio on={backend === b.id} />
                      <span className="flex flex-col gap-0.5">
                        <span className="flex items-center gap-2 text-md font-semibold text-ink">
                          {b.label}
                          {b.id === 'supabase' && (
                            <span className="rounded bg-sunken px-1.5 py-0.5 text-2xs font-normal text-ink-2">
                              Default
                            </span>
                          )}
                        </span>
                        <span className="text-sm text-ink-2">{b.body}</span>
                      </span>
                    </span>
                    <span className="flex flex-col gap-0.5 pl-[30px] sm:pl-0">
                      <span className="text-2xs font-medium uppercase tracking-[0.4px] text-ink-3">Wakes</span>
                      <span className="text-sm text-ink-2">{b.wakes}</span>
                    </span>
                  </button>
                ))}
              </div>
            </Section>

            <Section
              title="Needs an admin panel?"
              sub="A web admin on the same backend: users, the app's data, moderation, config and feature flags"
            >
              <div className="flex flex-col gap-2" data-testid="intake-admin">
                <div className="flex w-fit overflow-hidden rounded-lg border border-border bg-surface">
                  {(
                    [
                      ['auto', 'Decide at Plan'],
                      ['yes', 'Yes'],
                      ['no', 'No'],
                    ] as const
                  ).map(([v, label], i) => (
                    <button
                      key={v}
                      type="button"
                      aria-pressed={admin === v}
                      onClick={() => setAdmin(v)}
                      className={cx(
                        'px-3.5 py-1.5 text-sm font-medium',
                        i > 0 && 'border-l border-border',
                        admin === v ? 'bg-ink text-on-ink' : 'text-ink-2 hover:bg-sunken',
                      )}
                    >
                      {label}
                    </button>
                  ))}
                </div>
                <span className="text-sm text-ink-2">
                  {admin === 'auto'
                    ? plan?.admin?.needed
                      ? `Likely yes (${plan.admin.reasons.join(', ')}). Marketplaces, user content, households or teams, and payments get one; the PM confirms at Plan.`
                      : 'Likely no. Marketplaces, user content, households or teams, and payments get one; the PM decides at Plan.'
                    : admin === 'yes'
                      ? 'The architect adds an admin module; a web developer builds it in admin/ at Build.'
                      : 'No admin panel, even if a module could use one.'}
                </span>
              </div>
            </Section>

            <div className="flex items-center justify-between gap-3 border-t border-border pt-5">
              <Button size="md" onClick={back}>
                <ArrowLeft size={14} /> Back
              </Button>
              <Button kind="primary" size="md" onClick={next}>
                Continue to login & money
              </Button>
            </div>
          </>
        )}

        {step === 3 && (
          <>
            <div className="flex flex-col gap-2">
              <h1 className="text-[24px] font-semibold tracking-[-0.4px] text-ink">How do people sign in and pay?</h1>
              <p className="max-w-[560px] text-md text-ink-2">
                Optional. What you pick goes into the intake as your decision; the PM and the architect keep it. Leave
                it empty and the PM decides from the research.
              </p>
            </div>
            <Section title="Sign-in" sub="Pick any; none picked lets the PM decide">
              <div className="flex flex-wrap gap-2" data-testid="intake-signin">
                {SIGN_IN_OPTS.map(([id, label, hint]) => {
                  const on = signIn.includes(id);
                  return (
                    <button
                      key={id}
                      type="button"
                      aria-pressed={on}
                      title={hint || undefined}
                      onClick={() => setSignIn((v) => (on ? v.filter((x) => x !== id) : [...v, id]))}
                      className={cx(
                        'rounded-lg border px-3 py-1.5 text-sm font-medium',
                        on ? 'border-ink bg-ink text-on-ink' : 'border-border bg-surface text-ink-2 hover:bg-sunken',
                      )}
                    >
                      {label}
                    </button>
                  );
                })}
              </div>
              {ios && signIn.some((x) => ['google', 'phone'].includes(x)) && !signIn.includes('apple') && (
                <span className="text-sm text-research-ink">
                  On iOS, an app with a social login must also offer Sign in with Apple.
                </span>
              )}
            </Section>
            <Section title="Money" sub="How the app earns">
              <div
                className="flex flex-col overflow-hidden rounded-lg border border-border bg-surface"
                data-testid="intake-money"
              >
                {MONEY_OPTS.map(([id, label, body], i) => (
                  <button
                    key={id}
                    type="button"
                    onClick={() => setMoney(id)}
                    className={cx(
                      'flex items-start gap-3 px-4 py-2.5 text-left',
                      i > 0 && 'border-t border-border',
                      money === id ? 'bg-sunken/60' : 'hover:bg-sunken/40',
                    )}
                  >
                    <Radio on={money === id} />
                    <span className="flex flex-col gap-0.5">
                      <span className="text-md font-semibold text-ink">{label}</span>
                      <span className="text-sm text-ink-2">{body}</span>
                    </span>
                  </button>
                ))}
              </div>
            </Section>
            {['freemium-subscription', 'one-time-unlock', 'paid'].includes(money) && (
              <Section title="Prices" sub="Optional. Empty: the research suggests them">
                <div className="flex flex-wrap gap-3">
                  {(money === 'freemium-subscription'
                    ? ([
                        ['Monthly', monthly, setMonthly, '$4.99'],
                        ['Yearly', yearly, setYearly, '$29.99'],
                      ] as const)
                    : ([['Price', monthly, setMonthly, '$9.99']] as const)
                  ).map(([label, v, set, ph]) => (
                    <label key={label} className="flex flex-col gap-1 text-sm text-ink-2">
                      {label}
                      <input
                        className={cx(inputCls, 'w-[140px] text-md')}
                        placeholder={ph}
                        value={v}
                        maxLength={20}
                        onChange={(e) => set(e.target.value)}
                      />
                    </label>
                  ))}
                  {money === 'freemium-subscription' && (
                    <label className="flex flex-col gap-1 text-sm text-ink-2">
                      Free trial (days)
                      <input
                        className={cx(inputCls, 'w-[140px] text-md')}
                        placeholder="7"
                        inputMode="numeric"
                        value={trial}
                        onChange={(e) => setTrial(e.target.value.replace(/\D/g, '').slice(0, 2))}
                      />
                    </label>
                  )}
                </div>
              </Section>
            )}
            <div className="flex items-center justify-between gap-3 border-t border-border pt-5">
              <Button size="md" onClick={back}>
                <ArrowLeft size={14} /> Back
              </Button>
              <Button kind="primary" size="md" onClick={next}>
                Continue to brand & testers
              </Button>
            </div>
          </>
        )}

        {step === 4 && (
          <>
            <div className="flex flex-col gap-2">
              <h1 className="text-[24px] font-semibold tracking-[-0.4px] text-ink">Brand and testers</h1>
              <p className="max-w-[560px] text-md text-ink-2">
                Optional. The naming agent runs beside the research and suggests names and logos; you pick before design
                starts. The designer follows the feel you give here.
              </p>
            </div>
            <div className="flex items-center justify-between gap-4 rounded-lg border border-border bg-surface px-4 py-3">
              <div className="flex flex-col gap-0.5">
                <span className="text-md font-medium text-ink">Suggest names and logos</span>
                <span className="text-sm text-ink-2">
                  {nameByAgent
                    ? `The brand agent checks "${name || 'your name'}" against the stores and suggests others with logo concepts.`
                    : `Keeps "${name || 'your name'}"; no naming agent runs.`}
                </span>
              </div>
              <Switch checked={nameByAgent} onChange={setNameByAgent} label="Suggest names and logos" />
            </div>
            <Section title="How it should feel" sub="A few words, e.g. calm, minimal, warm">
              <input
                className={cx(inputCls, 'text-md')}
                placeholder="calm, minimal, warm"
                value={tone}
                maxLength={200}
                onChange={(e) => setTone(e.target.value)}
              />
            </Section>
            <Section title="Colours" sub="Optional: colours to use or avoid">
              <input
                className={cx(inputCls, 'text-md')}
                placeholder="deep teal; no red"
                value={brandColors}
                maxLength={200}
                onChange={(e) => setBrandColors(e.target.value)}
              />
            </Section>
            <Section
              title="Testers"
              sub="Firebase App Distribution group aliases, comma separated. Release sends each build to them"
            >
              <input
                className={cx(inputCls, 'font-mono text-sm')}
                placeholder="qa-team, friends"
                value={testers}
                onChange={(e) => setTesters(e.target.value)}
              />
              <span className="text-xs text-ink-3">
                Groups only: add the people to a group in the Firebase console. Connect Firebase later in Releases.
              </span>
            </Section>
            <div className="flex items-center justify-between gap-3 border-t border-border pt-5">
              <Button size="md" onClick={back}>
                <ArrowLeft size={14} /> Back
              </Button>
              <Button kind="primary" size="md" onClick={next}>
                Review & create
              </Button>
            </div>
          </>
        )}

        {step === 5 && (
          <>
            <div className="flex flex-col gap-2">
              <h1 className="text-[24px] font-semibold tracking-[-0.4px] text-ink">Create {name}</h1>
              <p className="max-w-[560px] text-md text-ink-2">
                Shipwright makes the folder, writes the intake and the document skeleton, installs every agent's team
                skills and helpers, and indexes it for CodeGraph. Nothing runs until you start a session.
              </p>
            </div>
            <div className="flex flex-col divide-y divide-border rounded-lg border border-border bg-surface">
              {[
                ['Idea', idea],
                ['References', references.trim() ? `${references.trim().split('\n').length} to study` : 'none'],
                ['Discovery', discovery ? 'Two analysts + reconcile' : 'Skipped'],
                [
                  'Admin panel',
                  admin === 'auto'
                    ? `Decide at Plan${plan?.admin?.needed ? ' (likely yes)' : ''}`
                    : admin === 'yes'
                      ? 'Yes'
                      : 'No',
                ],
                [
                  'Stack',
                  `${MOBILE.find((m) => m.id === mobile)?.label}${mobile === 'flutter' ? ` (${flutterState === 'riverpod' ? 'Riverpod' : 'Redux + BLoC'})` : ''} · ${BACKEND.find((b) => b.id === backend)?.label}`,
                ],
                [
                  'Platforms',
                  `${[android && 'Android', ios && mac && 'iOS'].filter(Boolean).join(', ') || 'none yet'}${mac ? '' : ' · iOS later through CI/CD'}`,
                ],
                [
                  'Sign-in',
                  signIn.length
                    ? signIn.map((x) => SIGN_IN_OPTS.find((o) => o[0] === x)?.[1]).join(', ')
                    : 'PM decides',
                ],
                ['Money', `${MONEY_OPTS.find((o) => o[0] === money)?.[1]}${priceText ? ` · ${priceText}` : ''}`],
                ['Brand', `${nameByAgent ? 'Names and logos suggested' : 'Keeps the name'}${tone ? ` · ${tone}` : ''}`],
                ['Testers', testerGroups.length ? testerGroups.join(', ') : 'none yet'],
                ['Agents', `${plan?.woken.length ?? 0} roles · ${leads} with a team agent · ${skillCount} team skills`],
              ].map(([k, v]) => (
                <div key={k} className="grid grid-cols-[120px_1fr] gap-3 px-4 py-2.5 text-md">
                  <span className="text-ink-3">{k}</span>
                  <span className="text-ink">{v}</span>
                </div>
              ))}
              <div className="grid grid-cols-[120px_1fr_auto] items-center gap-3 px-4 py-2.5 text-md">
                <span className="text-ink-3">Folder</span>
                <span className="truncate font-mono text-sm text-ink">
                  {folder}/{slug}
                </span>
                <Button onClick={() => pick.mutate()}>Change</Button>
              </div>
            </div>
            <div className="flex flex-col gap-1.5 text-sm text-ink-2">
              <span className="font-medium text-ink">Files written</span>
              <code className="font-mono text-xs leading-5 text-ink-2">
                docs/00-intake.md{discovery ? ' · docs/01-research.md' : ''} · docs/03-prd.md · docs/04-architecture.md
                · docs/05-modules/ · AGENTS.md · CLAUDE.md · .shipwright/crew.md · .claude/skills/ · .claude/agents/
              </code>
            </div>
            <div className="flex items-center justify-between gap-3 border-t border-border pt-5">
              <Button size="md" onClick={back}>
                <ArrowLeft size={14} /> Back
              </Button>
              <Button
                kind="primary"
                size="md"
                disabled={create.isPending || !ideaOk || (!android && !(ios && mac))}
                onClick={() =>
                  create.mutate({
                    name: name.trim(),
                    idea: idea.trim(),
                    references,
                    ...(category.trim() ? { category: category.trim() } : {}),
                    discovery,
                    admin,
                    stack,
                    database: be.database,
                    platforms: { android, ios: ios && mac },
                    parentDir: parentDir ?? undefined,
                    color,
                    signIn,
                    ...(money !== 'decide'
                      ? {
                          money: {
                            model: money,
                            ...(monthly.trim() ? { monthly: monthly.trim() } : {}),
                            ...(yearly.trim() && money === 'freemium-subscription' ? { yearly: yearly.trim() } : {}),
                            ...(trial && money === 'freemium-subscription' ? { trialDays: Number(trial) } : {}),
                          },
                        }
                      : {}),
                    ...(tone.trim() || brandColors.trim()
                      ? { brand: { tone: tone.trim(), colors: brandColors.trim() } }
                      : {}),
                    nameByAgent,
                    testerGroups,
                  })
                }
              >
                {create.isPending ? 'Creating…' : 'Create app and configure agents'}
              </Button>
            </div>
          </>
        )}
      </div>

      {/* Right rail */}
      <aside className="flex w-full shrink-0 flex-col gap-4 xl:w-[320px]">
        <div className="flex flex-col gap-3 rounded-xl border border-border bg-surface p-[18px]">
          <h3 className="text-[15px] font-semibold text-ink">Crew for this app</h3>
          <div className="grid grid-cols-3 gap-2">
            {[
              [plan?.woken.length ?? '—', 'Agents'],
              [skillCount || '—', 'Team skills'],
              [leads || '—', 'Team leads'],
            ].map(([v, l]) => (
              <div key={l} className="flex flex-col gap-0.5">
                <span className="text-[22px] font-semibold tabular-nums text-ink">{v}</span>
                <span className="text-xs text-ink-3">{l}</span>
              </div>
            ))}
          </div>
          <p className="text-xs text-ink-3">
            {plan?.libraryRoot
              ? 'Skills and team agents come from the team library and are installed in the app folder when you create it.'
              : 'The team library is not synced yet: agents get Shipwright role prompts only. Sync it in Settings › Crew.'}{' '}
            Models are assigned from the harnesses you are signed in to ({harnesses || 'none yet'}) and follow Settings
            › Models.
          </p>
        </div>
        <div className="flex flex-col gap-3 rounded-xl border border-border bg-surface p-[18px]">
          <h3 className="text-[15px] font-semibold text-ink">Agents this app will wake</h3>
          {grouped.map((g) => (
            <div key={g.key} className="flex items-start gap-2.5">
              <Avatar team={g.key} size={28} />
              <div className="flex min-w-0 flex-1 flex-col gap-1">
                <span className="text-md font-semibold text-ink">{g.label}</span>
                {g.roles.map((r) => (
                  <div
                    key={r.role}
                    data-testid={`newapp-crew-${r.role}`}
                    className="flex min-w-0 flex-col"
                    title={[
                      r.lead && `Team agent: ${r.lead}`,
                      r.skills.length && `Skills: ${r.skills.join(', ')}`,
                      ...r.notes,
                    ]
                      .filter(Boolean)
                      .join('\n')}
                  >
                    <span className="truncate text-sm text-ink-2">{r.label}</span>
                    <span className="truncate font-mono text-xs text-ink-3">
                      {modelName(r.model)} · {r.effort}
                      {r.harness ? ` · ${r.harness}` : ''}
                      {r.status === 'kept' ? ' · your choice' : r.status === 'adjusted' ? ' · adjusted' : ''}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          ))}
          {!!plan?.notWoken.length && (
            <p className="text-xs text-ink-3">Not woken: {plan.notWoken.map((r) => r.label).join(', ')}.</p>
          )}
          <ReusedFromApps stack={stack} />
        </div>
      </aside>
    </div>
  );
}
