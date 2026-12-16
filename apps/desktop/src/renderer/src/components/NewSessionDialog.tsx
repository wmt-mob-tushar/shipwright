import { type Effort, harnessOfProvider } from '@shipwright/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useNavigate } from '@tanstack/react-router';
import { ChevronsUpDown, CirclePlus, FolderOpen, GitFork, Play, X } from 'lucide-react';
import { type ComponentType, type ReactNode, useEffect, useId, useState } from 'react';
import { toast } from 'sonner';
import { cx, fmtAgo, fmtTokens, fmtUsd } from '../lib/format';
import { useTRPC } from '../lib/trpc';
import { Avatar } from './ui';

const EFFORTS: Effort[] = ['low', 'medium', 'high', 'xhigh', 'max'];
const BUSY = ['queued', 'starting', 'running', 'pausing'];
/** Roles that get the QA guides (built-in QA skills) in .shipwright/guides (see @shipwright/qa-kit QA_GUIDES_BY_ROLE). */
const QA_GUIDE_ROLES = ['qa-flow', 'qa-tests', 'qa-device', 'security'];

type Mode = 'new' | 'resume' | 'fork';

const boxBase = 'relative flex h-9 w-full items-center rounded-lg border bg-surface focus-within:border-plan';
const boxCls = `${boxBase} border-border-strong`;
const boxPick = (on: unknown) => `${boxBase} ${on ? 'border-qa' : 'border-border-strong'}`;
const selBase =
  'h-full min-w-0 cursor-pointer appearance-none truncate bg-transparent text-sm text-ink outline-none disabled:cursor-default disabled:text-ink-2';
const selCls = `${selBase} w-full pr-8 pl-2.5`;
const inCls =
  'h-full w-full min-w-0 bg-transparent px-2.5 text-sm text-ink outline-none placeholder:text-ink-3 disabled:text-ink-2';

function Chevron() {
  return (
    <ChevronsUpDown size={13} className="pointer-events-none absolute top-1/2 right-2.5 -translate-y-1/2 text-ink-3" />
  );
}

function FieldBlock({
  label,
  htmlFor,
  badge,
  hint,
  children,
  className,
}: {
  label: string;
  htmlFor?: string;
  badge?: ReactNode;
  hint?: ReactNode;
  children: ReactNode;
  className?: string;
}) {
  return (
    <div className={cx('flex min-w-0 flex-1 flex-col gap-1.5', className)}>
      <div className="flex items-center gap-1.5">
        <label htmlFor={htmlFor} className="text-sm font-medium text-ink-2">
          {label}
        </label>
        {badge}
      </div>
      {children}
      {hint && <div className="text-xs text-ink-3">{hint}</div>}
    </div>
  );
}

function PickBadge({ mine, onReset }: { mine: boolean; onReset: () => void }) {
  if (!mine)
    return <span className="rounded-sm bg-qa-soft px-1.5 py-0.5 text-xs font-medium text-qa">Rivet's pick</span>;
  return (
    <button
      type="button"
      onClick={onReset}
      title="Go back to Rivet's pick"
      className="rounded-sm bg-research-soft px-1.5 py-0.5 text-xs font-medium text-research hover:underline"
    >
      Your choice · use Rivet's pick
    </button>
  );
}

function ModeCard({
  on,
  disabled,
  icon: Icon,
  title,
  sub,
  onClick,
}: {
  on: boolean;
  disabled?: boolean;
  icon: ComponentType<{ size?: number; className?: string }>;
  title: string;
  sub: string;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      disabled={disabled}
      onClick={onClick}
      aria-pressed={on}
      className={cx(
        'flex min-w-0 flex-1 flex-col items-start gap-1 rounded-xl p-3 text-left disabled:cursor-not-allowed',
        on
          ? 'bg-surface outline-[1.5px] outline-ink outline-solid'
          : 'bg-bg outline outline-border enabled:hover:outline-border-strong',
      )}
    >
      <span className={cx('flex items-center gap-1.5', disabled && 'opacity-50')}>
        <Icon size={14} className="shrink-0 text-ink" />
        <span className="text-md font-semibold text-ink">{title}</span>
      </span>
      <span className="w-full truncate text-xs text-ink-2">{sub}</span>
    </button>
  );
}

/** `appId` presets the app (opened from that app's Agents tab); its new session then opens in that app's list. */
export function NewSessionDialog({
  open,
  onClose,
  appId: preset,
}: {
  open: boolean;
  onClose: () => void;
  appId?: string;
}) {
  const trpc = useTRPC();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const ids = useId();
  const { data: apps = [] } = useQuery(trpc.apps.list.queryOptions());
  const { data: roles = [] } = useQuery(trpc.routing.roles.queryOptions());
  const { data: allAccounts = [] } = useQuery(trpc.accounts.list.queryOptions());
  // Agents run on the harness CLIs Shipwright can drive (Lane 1 logins); old API-key rows are ignored.
  const accounts = allAccounts.filter((a) => a.lane === 1);
  const { data: models = [] } = useQuery(trpc.routing.models.queryOptions());
  const { data: sessions = [] } = useQuery({ ...trpc.sessions.list.queryOptions({}), enabled: open });
  const [mode, setMode] = useState<Mode>('new');
  const [appId, setAppId] = useState<string>(preset ?? '');
  const [cwd, setCwd] = useState('');
  const [role, setRole] = useState('mobile-dev');
  const [task, setTask] = useState('');
  const [prompt, setPrompt] = useState('');
  const [override, setOverride] = useState(false);
  const [accountId, setAccountId] = useState('');
  const [modelId, setModelId] = useState('');
  const [effort, setEffort] = useState<Effort | ''>('');
  const [forkModel, setForkModel] = useState('');

  useEffect(() => {
    if (!open) return;
    const h = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', h);
    return () => window.removeEventListener('keydown', h);
  }, [open, onClose]);
  useEffect(() => {
    if (open && preset) setAppId(preset);
  }, [open, preset]);
  useEffect(() => {
    const a = apps.find((x) => x.id === appId);
    if (a) setCwd(a.path);
  }, [appId, apps]);

  const roleCfg = roles.find((r) => r.role === role);
  const preview = useQuery({
    ...trpc.routing.preview.queryOptions({ role, task: task || 'task', appId: appId || null }),
    enabled: open && !!role,
  });
  const pick = preview.data?.picked;

  // The latest finished or paused session of this agent (in this app) that the CLI can pick up again.
  const prior = sessions
    .filter(
      (s) => s.role === role && (!appId || s.appId === appId) && !s.live && !!s.cliSessionId && !BUSY.includes(s.state),
    )
    .sort((a, b) => b.lastEventAt.localeCompare(a.lastEventAt))[0];
  const m: Mode = mode !== 'new' && !prior ? 'new' : mode;
  const again = m !== 'new' && prior ? prior : null;

  const shownAccId = again ? again.accountId : override ? accountId : (pick?.accountId ?? '');
  const shownAcc = accounts.find((a) => a.id === shownAccId);
  const shownModel = again
    ? m === 'fork' && forkModel
      ? forkModel
      : again.model
    : override
      ? modelId
      : (pick?.model ?? '');
  const shownEffort = again ? again.effort : effort || roleCfg?.effort || 'medium';
  const shownCwd = again ? again.cwd : cwd;
  const modelInfo = models.find((x) => x.id === shownModel);
  const modelsForAcc = models.filter((x) => !shownAcc || x.provider === shownAcc.provider);

  const chooseAccount = (id: string) => {
    const acc = accounts.find((a) => a.id === id);
    setOverride(true);
    setAccountId(id);
    const keep = models.find((x) => x.id === shownModel && (!acc || x.provider === acc.provider));
    const fromRole = roleCfg?.models
      .map((x) => models.find((y) => y.id === x))
      .find((x) => x && (!acc || x.provider === acc.provider));
    setModelId(keep?.id ?? fromRole?.id ?? models.find((x) => !acc || x.provider === acc.provider)?.id ?? '');
  };
  const chooseModel = (id: string) => {
    setOverride(true);
    setAccountId(shownAccId);
    setModelId(id);
  };
  const resetPick = () => {
    setOverride(false);
    setEffort('');
  };

  const pickFolder = useMutation(trpc.apps.pickFolder.mutationOptions({ onSuccess: (p) => p && setCwd(p) }));
  const register = useMutation(
    trpc.apps.register.mutationOptions({
      onSuccess: (a) => {
        void qc.invalidateQueries({ queryKey: trpc.apps.pathKey() });
        setAppId(a.id);
        toast.success(`${a.name} added`);
      },
    }),
  );
  const done = (id: string, msg: string) => {
    void qc.invalidateQueries({ queryKey: trpc.sessions.pathKey() });
    toast.success(msg);
    onClose();
    // The new session opens full screen, as a tab of whichever Agents page this is.
    void (preset && appId === preset
      ? navigate({ to: '/apps/$appId/agents/session/$sessionId', params: { appId: preset, sessionId: id } })
      : navigate({ to: '/agents/session/$sessionId', params: { sessionId: id } }));
  };
  const start = useMutation(
    trpc.sessions.start.mutationOptions({
      onSuccess: (r) =>
        done(
          r.session.id,
          r.session.state === 'blocked' ? 'Waiting for a secret: see Needs you on Home' : 'Session started',
        ),
      onError: (e) => toast.error(e.message),
    }),
  );
  const resume = useMutation(
    trpc.sessions.resume.mutationOptions({
      onSuccess: (s) => done(s.id, 'Session resumed'),
      onError: (e) => toast.error(e.message),
    }),
  );
  const fork = useMutation(
    trpc.sessions.fork.mutationOptions({
      onSuccess: (s) => done(s.id, 'Session forked'),
      onError: (e) => toast.error(e.message),
    }),
  );
  const pending = start.isPending || resume.isPending || fork.isPending;

  const command = (() => {
    if (!shownAcc || !modelInfo) return '';
    const eff = shownEffort;
    const env =
      shownAcc.kind === 'codex_login' && shownAcc.configDir
        ? `CODEX_HOME=${shownAcc.configDir} `
        : shownAcc.kind === 'claude_login' && shownAcc.configDir && !/\/\.claude\/?$/.test(shownAcc.configDir)
          ? `CLAUDE_CONFIG_DIR=${shownAcc.configDir} `
          : '';
    const where = `cd ${shownCwd || '<folder>'} && ${env}`;
    if (modelInfo.provider === 'claude') {
      const head = again
        ? `--resume ${again.cliSessionId}${m === 'fork' ? ' --fork-session' : ''}`
        : '--session-id <new id>';
      const fb =
        !again &&
        roleCfg?.fallback &&
        models.find((x) => x.id === roleCfg.fallback && x.provider === 'claude' && x.id !== modelInfo.id);
      return `${where}claude -p ${head} --model ${modelInfo.cliAlias} --effort ${eff}${fb ? ` --fallback-model ${fb.cliAlias}` : ''} --output-format stream-json --verbose --permission-mode acceptEdits${again ? '' : ' --append-system-prompt "$(cat .shipwright/context/…)"'}`;
    }
    if (modelInfo.provider !== 'codex')
      return `${where}${harnessOfProvider(modelInfo.provider)?.headless.split(' (')[0] ?? modelInfo.provider}${modelInfo.cliAlias ? ` --model ${modelInfo.cliAlias}` : ''}`;
    const common = `--json -m ${modelInfo.cliAlias} -c model_reasoning_effort=${eff === 'max' ? 'xhigh' : eff} --skip-git-repo-check`;
    return again
      ? `${where}codex exec ${m} ${common} ${again.cliSessionId} -`
      : `${where}codex exec ${common} --sandbox workspace-write -C . -`;
  })();

  const contextFiles = [
    '.shipwright/context/<session>.md',
    '.shipwright/progress.md',
    ...(QA_GUIDE_ROLES.includes(role) ? ['.shipwright/guides/qa-guide.md', '.shipwright/guides/qa-playbook.md'] : []),
  ];

  const why = (preview.data?.reasons ?? []).find((r) => r.factor !== 'skipped' && r.factor !== 'blocked')?.text;
  const accHint = again
    ? m === 'resume'
      ? 'Resume keeps the same account and model, so the cache stays warm.'
      : 'A fork stays on the same CLI and account; the model can change.'
    : override
      ? pick
        ? `Rivet would pick ${accounts.find((a) => a.id === pick.accountId)?.label ?? pick.accountId}.`
        : 'Your choice; Rivet has no free account for this role now.'
      : pick
        ? `Rivet's pick: ${models.find((x) => x.id === pick.model)?.label ?? pick.model} on ${accounts.find((a) => a.id === pick.accountId)?.label ?? pick.accountId}.${why ? ` ${why}.` : ''}`
        : preview.data?.waitUntil
          ? `Nothing free; a window resets at ${new Date(preview.data.waitUntil).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}.`
          : 'No account can run this role now. Add a login or key in Accounts.';
  const fallbackLabel = roleCfg?.fallback
    ? (models.find((x) => x.id === roleCfg.fallback)?.label ?? roleCfg.fallback)
    : null;
  const modelHint = again
    ? `${again.task} · ${fmtTokens(again.freshTokens)} fresh tokens so far`
    : roleCfg
      ? `From the ${roleCfg.label} defaults.${fallbackLabel ? ` Fallback: ${fallbackLabel}.` : ''}`
      : undefined;

  const cap = roleCfg?.capFreshTokens ?? 0;
  const capCost = !shownAcc
    ? '—'
    : shownAcc.lane === 1
      ? 'on plan quota'
      : modelInfo
        ? `≤${fmtUsd((cap * modelInfo.price.input) / 1e6)} fresh input`
        : '—';
  const estimate = roleCfg
    ? `Estimate: at most ${fmtTokens(cap)} fresh tokens · ${capCost} · ${roleCfg.capMinutes} min`
    : '';

  const canStart =
    m === 'new'
      ? !!cwd && !!task && !!prompt && !pending && (override ? !!accountId && !!modelId : !!pick)
      : !!again && !pending;
  const submit = () => {
    if (m === 'resume' && again) return resume.mutate({ id: again.id, prompt: prompt || undefined });
    if (m === 'fork' && again)
      return fork.mutate({ id: again.id, modelId: forkModel || undefined, prompt: prompt || undefined });
    start.mutate({
      appId: appId || null,
      role,
      task,
      cwd,
      prompt,
      ...(override ? { accountId, modelId } : {}),
      ...(effort ? { effort } : {}),
    });
  };

  if (!open) return null;
  const shortId = prior ? prior.id.replace(/^ses_/, '').slice(0, 6) : '';

  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: clicking the backdrop closes the dialog; Escape does too
    <div
      className="fixed inset-0 z-50 flex items-start justify-center overflow-y-auto bg-scrim p-3 sm:p-6 lg:items-center"
      onMouseDown={onClose}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby={`${ids}-title`}
        className="flex w-full max-w-[720px] flex-col overflow-hidden rounded-[12px] border border-border bg-surface shadow-modal"
        onMouseDown={(e) => e.stopPropagation()}
      >
        <header className="flex items-center gap-3 border-b border-border px-5 py-4">
          <Avatar team={roleCfg?.team ?? 'rivet'} size={40} />
          <div className="flex min-w-0 flex-1 flex-col gap-0.5">
            <h2 id={`${ids}-title`} className="m-0 text-[16px] font-semibold text-ink">
              New session
            </h2>
            <p className="m-0 text-sm text-ink-2">
              Starts one CLI process in its own folder. Shipwright watches it until it ends.
            </p>
          </div>
          <button
            type="button"
            className="shrink-0 rounded p-1 text-ink-3 hover:bg-sunken hover:text-ink"
            onClick={onClose}
            aria-label="Close"
          >
            <X size={16} />
          </button>
        </header>

        <div className="flex flex-col gap-4 p-5">
          <div className="flex flex-col gap-2.5 sm:flex-row">
            <ModeCard
              on={m === 'new'}
              icon={CirclePlus}
              title="New session"
              sub="Fresh id, context pack only"
              onClick={() => setMode('new')}
            />
            <ModeCard
              on={m === 'resume'}
              disabled={!prior}
              icon={Play}
              title="Resume"
              sub={
                prior
                  ? `Continue ${shortId} · last active ${fmtAgo(prior.lastEventAt)} ago`
                  : 'No earlier session for this agent'
              }
              onClick={() => setMode('resume')}
            />
            <ModeCard
              on={m === 'fork'}
              disabled={!prior}
              icon={GitFork}
              title="Fork"
              sub={prior ? `Branch ${shortId} to try another model` : 'No earlier session to branch'}
              onClick={() => {
                setMode('fork');
                setForkModel('');
              }}
            />
          </div>

          <div className="flex flex-col gap-3 sm:flex-row">
            <FieldBlock label="App and module" htmlFor={`${ids}-app`}>
              <div className={boxCls}>
                <select id={`${ids}-app`} className={selCls} value={appId} onChange={(e) => setAppId(e.target.value)}>
                  <option value="">No app · any folder</option>
                  {apps.map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.name}
                    </option>
                  ))}
                </select>
                <Chevron />
              </div>
            </FieldBlock>
            <FieldBlock label="Agent" htmlFor={`${ids}-agent`}>
              <div className={boxCls}>
                <span className="pointer-events-none absolute top-1/2 left-1.5 -translate-y-1/2">
                  <Avatar team={roleCfg?.team ?? 'rivet'} size={28} />
                </span>
                <select
                  id={`${ids}-agent`}
                  className={cx(selBase, 'w-full pr-8 pl-10')}
                  value={role}
                  onChange={(e) => setRole(e.target.value)}
                >
                  {roles.map((r) => (
                    <option key={r.role} value={r.role}>
                      {r.label}
                    </option>
                  ))}
                </select>
                <Chevron />
              </div>
            </FieldBlock>
          </div>

          <FieldBlock
            label="Task"
            htmlFor={`${ids}-task`}
            hint={m === 'new' ? 'A short name, shown everywhere' : undefined}
          >
            <div className={boxCls}>
              <input
                id={`${ids}-task`}
                className={inCls}
                disabled={!!again}
                value={again ? again.task : task}
                onChange={(e) => setTask(e.target.value)}
                placeholder="Fix RLS policy on households"
              />
            </div>
          </FieldBlock>

          <FieldBlock
            label="What should it do?"
            htmlFor={`${ids}-prompt`}
            hint={m === 'new' ? undefined : 'Optional. Leave empty to let it pick up from .shipwright/progress.md.'}
          >
            <textarea
              id={`${ids}-prompt`}
              className="h-20 w-full resize-y rounded-lg border border-border-strong bg-surface px-2.5 py-2 text-sm text-ink outline-none placeholder:text-ink-3 focus:border-plan"
              value={prompt}
              onChange={(e) => setPrompt(e.target.value)}
              placeholder={
                m === 'new'
                  ? 'Describe the task. The agent also reads its role guide and .shipwright/progress.md.'
                  : m === 'resume'
                    ? 'Continue the task from where you stopped.'
                    : 'Try a different approach to the same task.'
              }
            />
          </FieldBlock>

          <div className="flex flex-col gap-3 sm:flex-row">
            <FieldBlock
              label="Account"
              htmlFor={`${ids}-acc`}
              badge={!again && (pick || override) ? <PickBadge mine={override} onReset={resetPick} /> : undefined}
              hint={accHint}
            >
              <div className={boxPick(!again && !override && pick)}>
                <select
                  id={`${ids}-acc`}
                  className={selCls}
                  disabled={!!again}
                  value={shownAccId}
                  onChange={(e) => chooseAccount(e.target.value)}
                >
                  {!shownAccId && <option value="">No account free</option>}
                  {accounts.map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.label} · {a.kind === 'claude_login' ? 'Claude Code' : 'Codex CLI'}
                      {a.health !== 'healthy' ? ` · ${a.health}` : ''}
                    </option>
                  ))}
                </select>
                <Chevron />
              </div>
            </FieldBlock>
            <FieldBlock
              label="Model and effort"
              htmlFor={`${ids}-model`}
              badge={
                !again && (pick || override || effort) ? (
                  <PickBadge mine={override || !!effort} onReset={resetPick} />
                ) : undefined
              }
              hint={modelHint}
            >
              <div className={boxPick(!again && !override && !effort && pick)}>
                <select
                  id={`${ids}-model`}
                  className={cx(selBase, 'flex-1 pr-1 pl-2.5')}
                  disabled={m === 'resume'}
                  value={shownModel}
                  onChange={(e) => (again ? setForkModel(e.target.value) : chooseModel(e.target.value))}
                >
                  {!shownModel && <option value="">—</option>}
                  {modelsForAcc.map((x) => (
                    <option key={x.id} value={x.id}>
                      {x.label}
                    </option>
                  ))}
                </select>
                <span className="shrink-0 text-sm text-ink-3">·</span>
                <select
                  aria-label="Effort"
                  className={cx(selBase, 'w-auto shrink-0 pr-8 pl-1.5')}
                  disabled={!!again}
                  value={again ? again.effort : effort}
                  onChange={(e) => setEffort(e.target.value as Effort | '')}
                >
                  {again ? (
                    <option value={again.effort}>{again.effort}</option>
                  ) : (
                    <>
                      <option value="">{roleCfg?.effort ?? 'medium'}</option>
                      {EFFORTS.filter((x) => x !== roleCfg?.effort).map((x) => (
                        <option key={x} value={x}>
                          {x}
                        </option>
                      ))}
                    </>
                  )}
                </select>
                <Chevron />
              </div>
            </FieldBlock>
          </div>

          <div className="flex flex-col gap-3 sm:flex-row">
            <FieldBlock
              label="Worktree"
              htmlFor={`${ids}-cwd`}
              hint={
                again ? (
                  'The folder the session ran in'
                ) : !appId && cwd ? (
                  <button
                    type="button"
                    className="text-plan hover:underline"
                    onClick={() => register.mutate({ path: cwd })}
                  >
                    Save this folder as an app
                  </button>
                ) : appId ? (
                  "The app's folder; pick another to run elsewhere"
                ) : (
                  'Pick a folder or paste its path'
                )
              }
            >
              <div className={boxCls}>
                <input
                  id={`${ids}-cwd`}
                  className={cx(inCls, 'font-mono')}
                  disabled={!!again}
                  value={shownCwd}
                  onChange={(e) => setCwd(e.target.value)}
                  placeholder="/path/to/repo"
                />
                <button
                  type="button"
                  disabled={!!again}
                  onClick={() => pickFolder.mutate()}
                  aria-label="Pick folder"
                  className="mr-1.5 shrink-0 rounded p-1 text-ink-3 hover:bg-sunken hover:text-ink disabled:opacity-40"
                >
                  <FolderOpen size={14} />
                </button>
              </div>
            </FieldBlock>
            <FieldBlock label="Limits" hint="Stops and waits for you if any limit is hit">
              <div
                className={cx(boxCls, 'px-2.5 text-sm text-ink')}
                title="Set per role in Settings · Models and routing"
              >
                <span className="truncate">
                  {roleCfg
                    ? `${roleCfg.capTurns} turns · ${fmtTokens(roleCfg.capFreshTokens)} fresh tokens · ${roleCfg.capMinutes} min`
                    : '—'}
                </span>
              </div>
            </FieldBlock>
          </div>

          <div className="flex flex-col gap-2 rounded-xl bg-bg p-3">
            <div className="flex items-start justify-between gap-3">
              <span className="text-sm font-semibold text-ink">Context pack · what the agent reads first</span>
              <span className="shrink-0 font-mono text-xs text-qa">{contextFiles.length} files</span>
            </div>
            <div className="flex flex-wrap gap-1.5">
              {contextFiles.map((f) => (
                <span
                  key={f}
                  className="rounded-md border border-border bg-surface px-2 py-1 font-mono text-2xs text-ink"
                >
                  {f}
                </span>
              ))}
            </div>
          </div>

          {command && (
            <div className="flex flex-col gap-1.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-2xs font-semibold tracking-[0.6px] text-ink-3">WHAT WILL RUN</span>
                <span className="text-2xs text-ink-3">keys come from the keychain at start</span>
              </div>
              <pre className="m-0 overflow-x-auto code-surface rounded-lg border border-[var(--code-border)] px-3 py-2.5 text-xs leading-[17px] break-all whitespace-pre-wrap">
                {command}
              </pre>
            </div>
          )}
        </div>

        <footer className="flex flex-wrap items-center gap-2.5 border-t border-border bg-bg px-5 py-[14px]">
          <span className="min-w-0 flex-1 text-sm text-ink-2">{estimate}</span>
          <button
            type="button"
            onClick={onClose}
            className="inline-flex shrink-0 items-center gap-1.5 rounded-lg border border-border-strong bg-surface px-[14px] py-2 text-md font-medium whitespace-nowrap text-ink hover:bg-sunken"
          >
            Cancel
          </button>
          <button
            type="button"
            disabled={!canStart}
            onClick={submit}
            className="inline-flex shrink-0 items-center gap-1.5 rounded-lg border border-ink bg-ink px-[14px] py-2 text-md font-medium whitespace-nowrap text-surface hover:bg-ink/90 disabled:cursor-not-allowed disabled:opacity-50"
          >
            {m === 'fork' ? <GitFork size={14} /> : <Play size={14} />}
            {m === 'new' ? 'Start session' : m === 'resume' ? 'Resume session' : 'Fork session'}
          </button>
        </footer>
      </div>
    </div>
  );
}
