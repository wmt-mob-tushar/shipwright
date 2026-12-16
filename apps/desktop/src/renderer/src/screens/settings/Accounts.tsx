/**
 * Sign-in pieces shared by Settings › Harnesses (./Harnesses) and the welcome wizard: the add-login /
 * sign-in-again dialog with its browser, device-code and terminal flows, plus the small meters and switches the
 * harness screen uses. The page that used to live here (Accounts and limits) is now the Harnesses screen.
 */
import { harnessOfProvider, type Provider } from '@shipwright/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { inferRouterOutputs } from '@trpc/server';
import { Check, Copy, ExternalLink, Globe, Laptop, Loader2, RefreshCw, Smartphone, Terminal } from 'lucide-react';
import { type ReactNode, useEffect, useRef, useState } from 'react';
import { toast } from 'sonner';
import { Button, Code, Field, inputCls, Modal } from '../../components/ui';
import { cx } from '../../lib/format';
import { type AppRouter, useTRPC } from '../../lib/trpc';

type Out = inferRouterOutputs<AppRouter>;
export type Acc = Out['accounts']['list'][number];

export const tilde = (p: string | null | undefined) => (p ? p.replace(/^\/(?:home|Users)\/[^/]+/, '~') : '');

/** "14:20" today, "Mon 09:00" on another day. */
export const fmtReset = (iso: string | null | undefined) => {
  if (!iso) return null;
  const d = new Date(iso);
  const hm = d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false });
  return d.toDateString() === new Date().toDateString()
    ? hm
    : `${d.toLocaleDateString([], { weekday: 'short' })} ${hm}`;
};

export const fmtLeft = (iso: string, now: number) => {
  const s = Math.max(0, Math.round((Date.parse(iso) - now) / 1000));
  if (s < 60) return `${s} s`;
  if (s < 3600) return `${Math.ceil(s / 60)} min`;
  return `until ${fmtReset(iso)}`;
};

export function useNow(active: boolean) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!active) return;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [active]);
  return now;
}

export function Dot({ tone, children }: { tone: 'qa' | 'research' | 'dev' | 'plan' | 'muted'; children: ReactNode }) {
  const c = { qa: 'text-qa', research: 'text-research', dev: 'text-dev', plan: 'text-plan', muted: 'text-ink-3' }[tone];
  return (
    <span className={cx('inline-flex shrink-0 items-center gap-[5px] whitespace-nowrap text-xs font-medium', c)}>
      <span className="size-[7px] shrink-0 rounded-full bg-current" />
      {children}
    </span>
  );
}

/** 30×18 switch (ink when on). */
export function Toggle({
  on,
  onChange,
  disabled,
  label,
}: {
  on: boolean;
  onChange?: (v: boolean) => void;
  disabled?: boolean;
  label: string;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={on}
      aria-label={label}
      title={label}
      disabled={disabled}
      onClick={() => onChange?.(!on)}
      className={cx(
        'flex h-[18px] w-[30px] shrink-0 rounded-[9px] p-[2px] transition-colors disabled:cursor-not-allowed',
        on ? 'justify-end bg-ink' : 'justify-start bg-border-strong',
        disabled && 'opacity-50',
      )}
    >
      <span className="size-[14px] rounded-full bg-surface" />
    </button>
  );
}

/* ---------- add a login ---------- */

type LoginMode = 'current' | 'browser' | 'device' | 'terminal';

export function CopyBtn({ text, what, primary }: { text: string; what: string; primary?: boolean }) {
  return (
    <Button
      kind={primary ? 'primary' : undefined}
      onClick={() => {
        void navigator.clipboard.writeText(text);
        toast(`${what} copied`);
      }}
    >
      <Copy size={13} /> Copy {what.toLowerCase()}
    </Button>
  );
}

const CODE_TTL_MS = 15 * 60_000;
const CHATGPT_SECURITY = 'https://chatgpt.com/#settings/Security';

type LoginSt =
  | {
      url: string | null;
      code: string | null;
      deviceUnavailable?: boolean;
      canPasteCallback?: boolean;
    }
  | undefined;

/** ChatGPT sign-in with a one-time code: works from any PC or phone, nothing points at localhost. */
function CodeSignIn({
  st,
  since,
  onNewCode,
  onCallback,
  callbackBusy,
}: {
  st: LoginSt;
  since: number;
  onNewCode: () => void;
  onCallback: (url: string) => void;
  callbackBusy: boolean;
}) {
  const [now, setNow] = useState(Date.now());
  const [pasted, setPasted] = useState('');
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);
  const left = Math.max(0, CODE_TTL_MS - (now - since));
  const expired = left === 0;
  const mmss = `${Math.floor(left / 60_000)}:${String(Math.floor((left % 60_000) / 1000)).padStart(2, '0')}`;

  if (st?.deviceUnavailable)
    return (
      <div className="flex flex-col gap-3 rounded-2xl border border-research/40 bg-research-soft p-4">
        <div className="text-md font-semibold text-ink">Code sign-in is turned off for this ChatGPT account</div>
        <ol className="m-0 flex list-decimal flex-col gap-2 pl-5 text-sm text-ink">
          <li>
            On chatgpt.com, signed in as the account you want to add, open <b>Settings → Security</b> and turn on{' '}
            <b>Device code authorization</b> (for a workspace account, the admin turns it on).
            <span className="mt-1.5 flex flex-wrap items-center gap-2">
              <span className="rounded-sm bg-surface px-2 py-1 font-mono text-xs select-all">{CHATGPT_SECURITY}</span>
              <CopyBtn text={CHATGPT_SECURITY} what="Link" />
            </span>
          </li>
          <li>
            Come back and get a new code.
            <div className="mt-1.5">
              <Button kind="primary" onClick={onNewCode}>
                <RefreshCw size={13} /> Get a new code
              </Button>
            </div>
          </li>
        </ol>
        {st.url && st.canPasteCallback && (
          <details className="text-sm text-ink-2">
            <summary className="cursor-pointer select-none">Can't turn it on? Sign in with a link instead</summary>
            <ol className="mt-2 mb-0 flex list-decimal flex-col gap-2 pl-5">
              <li>
                Open this link on the other PC and sign in:
                <span className="mt-1 flex items-center gap-2">
                  <span className="min-w-0 flex-1 truncate rounded-sm bg-surface px-2 py-1 font-mono text-xs text-ink">
                    {st.url}
                  </span>
                  <CopyBtn text={st.url} what="Link" />
                </span>
              </li>
              <li>
                The browser ends on a page that won't load (it starts with{' '}
                <span className="font-mono">http://localhost</span>
                ). Copy that page's address and paste it here:
                <form
                  className="mt-1.5 flex gap-2"
                  onSubmit={(e) => {
                    e.preventDefault();
                    if (pasted.trim()) onCallback(pasted.trim());
                  }}
                >
                  <input
                    className={cx(inputCls, 'flex-1 font-mono text-xs')}
                    value={pasted}
                    onChange={(e) => setPasted(e.target.value)}
                    placeholder="http://localhost:1455/auth/callback?code=…"
                  />
                  <Button kind="primary" type="submit" disabled={!pasted.trim() || callbackBusy}>
                    Finish
                  </Button>
                </form>
              </li>
            </ol>
          </details>
        )}
      </div>
    );

  const share =
    st?.url && st.code
      ? `Sign in to ChatGPT for Shipwright:\n1. Open ${st.url}\n2. Sign in with the ChatGPT account to add\n3. Enter the code ${st.code}\n(The code expires in 15 minutes.)`
      : '';
  return (
    <div className="flex flex-col items-center gap-4 rounded-2xl border border-border bg-surface px-5 py-5 text-center">
      {!st?.code ? (
        <div className="flex items-center gap-2 py-6 text-sm text-ink-2">
          <Loader2 size={14} className="animate-spin" /> Getting a code…
        </div>
      ) : (
        <>
          <div className="text-sm text-ink-2">Your one-time code</div>
          <div
            className={cx(
              'rounded-xl border border-border-strong bg-bg px-5 py-2.5 font-mono text-[34px] font-semibold tracking-[4px] text-ink select-all',
              expired && 'line-through opacity-50',
            )}
          >
            {st.code}
          </div>
          <div className="font-mono text-xs text-ink-3">
            {expired ? 'expired' : `expires in ${mmss}`} · open{' '}
            <span className="text-ink select-all">{st.url?.replace(/^https:\/\//, '')}</span>
          </div>
          {expired ? (
            <Button kind="primary" onClick={onNewCode}>
              <RefreshCw size={13} /> Get a new code
            </Button>
          ) : (
            <div className="flex flex-wrap justify-center gap-2">
              <CopyBtn text={share} what="All" primary />
              <CopyBtn text={st.code} what="Code" />
              {st.url && <CopyBtn text={st.url} what="Link" />}
            </div>
          )}
          <ol className="m-0 flex w-full max-w-[420px] list-decimal flex-col gap-1.5 pl-5 text-left text-sm text-ink">
            <li>
              Open <span className="font-mono">{st.url?.replace(/^https:\/\//, '')}</span> on any PC or phone
            </li>
            <li>Sign in with the ChatGPT account you want to add</li>
            <li>Type the code above</li>
          </ol>
          <div className="text-xs text-ink-3">
            "Copy all" copies the link, the code and these steps to send to someone.
          </div>
        </>
      )}
    </div>
  );
}

function ModeOption({
  selected,
  disabled,
  icon,
  title,
  body,
  onSelect,
}: {
  selected: boolean;
  disabled?: boolean;
  icon: ReactNode;
  title: ReactNode;
  body: ReactNode;
  onSelect: () => void;
}) {
  return (
    <button
      type="button"
      aria-pressed={selected}
      disabled={disabled}
      onClick={onSelect}
      className={cx(
        'flex w-full items-start gap-3 rounded-2xl border bg-surface p-[14px] text-left transition-colors disabled:cursor-not-allowed',
        selected ? 'border-ink ring-1 ring-ink' : 'border-border hover:border-border-strong',
        disabled && 'bg-hover opacity-70',
      )}
    >
      <span
        className={cx(
          'flex size-8 shrink-0 items-center justify-center rounded-xl',
          selected ? 'bg-ink text-surface' : 'bg-sunken text-ink-2',
        )}
      >
        {icon}
      </span>
      <span className="flex min-w-0 flex-1 flex-col gap-1">
        <span className="text-md font-semibold text-ink">{title}</span>
        <span className="text-sm leading-[17px] text-ink-2">{body}</span>
      </span>
      <span
        className={cx(
          'mt-1 flex size-4 shrink-0 items-center justify-center rounded-full border',
          selected ? 'border-ink bg-ink text-surface' : 'border-border-strong',
        )}
      >
        {selected && <Check size={10} strokeWidth={3} />}
      </span>
    </button>
  );
}

/** Ways each harness can add a login (Gemini and OpenCode sign in interactively, so only in a terminal). */
const MODES: Record<Provider, LoginMode[]> = {
  claude: ['current', 'browser', 'device', 'terminal'],
  codex: ['current', 'browser', 'device', 'terminal'],
  gemini: ['current', 'terminal'],
  opencode: ['current', 'terminal'],
  kimi: ['current', 'device', 'terminal'],
  ollama: ['current'],
};

/**
 * Adds a login for a harness, or signs an existing one in again (`relogin`). Claude Code and Codex keep their
 * browser, device-code and terminal flows; Kimi signs in with a device code; Gemini CLI and OpenCode sign in in a
 * terminal; Ollama links this machine's server. Every new login gets its own folder; nothing is copied.
 */
export function AddLoginDialog({
  provider,
  accounts,
  onClose,
  relogin = null,
  onAdded,
  workspace = null,
}: {
  provider: Provider | null;
  accounts: Acc[];
  onClose: () => void;
  /** Sign this login in again in its own folder instead of adding a new one. */
  relogin?: Acc | null;
  /** Called once a login was added, linked or signed in again. */
  onAdded?: () => void;
  /**
   * Add another workspace of an email as its own login: a ChatGPT workspace (id: the sign-in offers only it) or
   * another Claude organisation (id null: picked on Claude's sign-in page).
   */
  workspace?: { id: string | null; name: string; plan: string | null; personal?: boolean } | null;
}) {
  const trpc = useTRPC();
  const qc = useQueryClient();
  const claude = provider === 'claude';
  const codex = provider === 'codex';
  const h = provider ? harnessOfProvider(provider) : undefined;
  const name = claude ? 'Claude' : codex ? 'ChatGPT' : (h?.name ?? '');
  const cli = h?.bins[0] ?? provider ?? '';
  const current = useQuery({ ...trpc.accounts.currentLogins.queryOptions(), enabled: !!provider });
  const cur = provider ? current.data?.[provider] : undefined;
  const linkedAs = cur?.linked
    ? accounts.find((a) => (provider === 'ollama' ? a.kind === 'ollama_local' : a.configDir === cur.dir))
    : undefined;
  const allowed = (provider ? MODES[provider] : []).filter((m) => (!relogin && !workspace) || m !== 'current');
  const can = (m: LoginMode) => allowed.includes(m);

  const [picked, setPicked] = useState<LoginMode | null>(null);
  // ChatGPT: the code sign-in is the default, because its browser link only works on this PC (localhost callback).
  const fallbackMode: LoginMode = claude
    ? 'browser'
    : codex || provider === 'kimi'
      ? 'device'
      : provider === 'ollama'
        ? 'current'
        : 'terminal';
  const mode: LoginMode =
    picked ?? (!relogin && cur?.signedIn && !cur.linked ? 'current' : can(fallbackMode) ? fallbackMode : allowed[0]!);
  const [label, setLabel] = useState('');
  const [owner, setOwner] = useState('you');
  const [pending, setPending] = useState<{
    id: string;
    mode: 'browser' | 'device' | 'terminal';
    command: string;
  } | null>(null);
  const [code, setCode] = useState('');
  const [pendingSince, setPendingSince] = useState(0);
  const finished = useRef(false);

  const done = () => {
    setPicked(null);
    setLabel('');
    setOwner('you');
    setPending(null);
    setCode('');
    onClose();
  };
  const invalidate = () => void qc.invalidateQueries({ queryKey: trpc.accounts.pathKey() });

  const status = useQuery({
    ...trpc.accounts.loginStatus.queryOptions({ id: pending?.id ?? '' }),
    enabled: !!pending,
    refetchInterval: 1500,
  });
  const cancel = useMutation(trpc.accounts.cancelLogin.mutationOptions({ onSettled: invalidate }));
  const openUrl = useMutation(trpc.accounts.openLoginUrl.mutationOptions({ onError: (e) => toast.error(e.message) }));
  const sendCode = useMutation(
    trpc.accounts.loginCode.mutationOptions({
      onSuccess: () => {
        setCode('');
        toast('Code sent. Waiting for the CLI to finish…');
      },
      onError: (e) => toast.error(e.message),
    }),
  );
  const callback = useMutation(
    trpc.accounts.loginCallback.mutationOptions({
      onSuccess: () => toast('Address accepted. Finishing the sign-in…'),
      onError: (e) => toast.error(e.message),
    }),
  );
  const add = useMutation(
    trpc.accounts.addLogin.mutationOptions({
      onSuccess: (r) => {
        invalidate();
        if (r.mode === 'current') {
          toast.success(
            provider === 'ollama'
              ? `${label || name} linked. Shipwright runs this machine's Ollama models.`
              : `${label || name} linked. Shipwright uses the login in ${tilde(r.dir)}.`,
          );
          onAdded?.();
          done();
          return;
        }
        finished.current = false;
        setPendingSince(Date.now());
        setPending({ id: r.id, mode: r.mode, command: r.command });
      },
      onError: (e) => toast.error(e.message),
    }),
  );
  const again = useMutation(
    trpc.accounts.reLogin.mutationOptions({
      onSuccess: (r) => {
        finished.current = false;
        setPendingSince(Date.now());
        setPending({ id: r.id, mode: r.mode, command: r.command });
      },
      onError: (e) => toast.error(e.message),
    }),
  );

  const ok = !!pending && !!status.data?.ok;
  const duplicate = pending ? (status.data?.duplicate ?? null) : null;
  const signedInAs = status.data?.email ?? null;
  // Signed in to an account that is already added: Shipwright removed the copy; ask for a different account.
  useEffect(() => {
    if (!duplicate || finished.current) return;
    finished.current = true;
    toast.error(`${duplicate.email} is already added as "${duplicate.label}".`, {
      description:
        'The same account in the same workspace shares one set of limits, so it adds no capacity. Sign in with a different account, or pick another workspace or organisation of this email (for example Business instead of Pro).',
      duration: 10_000,
    });
    void qc.invalidateQueries({ queryKey: trpc.accounts.pathKey() });
    setPending(null);
    setCode('');
  }, [duplicate, qc, trpc]);
  useEffect(() => {
    if (!ok || finished.current) return;
    finished.current = true;
    toast.success(`Signed in as ${signedInAs ?? (label || name)}. It is active.`);
    void qc.invalidateQueries({ queryKey: trpc.accounts.pathKey() });
    onAdded?.();
    setPending(null);
    setPicked(null);
    setLabel('');
    setCode('');
    onClose();
  }, [ok, label, name, qc, trpc, onClose, signedInAs, onAdded]);

  const close = () => {
    if (pending && !status.data?.ok) cancel.mutate({ id: pending.id });
    done();
  };

  const st = status.data;
  const asksForCode =
    !!st && st.running && /paste|enter (the |your )?(authori[sz]ation )?code|code here/i.test(st.output);
  const ended = !!pending && !!st && !st.running && !st.ok && pending.mode !== 'terminal';
  const onDevice = pending?.mode === 'device';
  const defaultLabel =
    mode === 'current'
      ? (linkedAs?.label ??
        (claude ? 'Claude Code (this machine)' : codex ? 'Codex CLI (this machine)' : `${h?.name} (this machine)`))
      : codex && workspace?.id
        ? `ChatGPT ${workspace.plan ?? 'login'}${workspace.personal ? '' : ` · ${workspace.name}`}`
        : // Named after its plan once signed in (ChatGPT Business, Claude Max…); this is only the name until then.
          claude
          ? 'Claude login'
          : codex
            ? 'ChatGPT login'
            : `${h?.name} login`;
  const busy = add.isPending || again.isPending;
  const canSubmit = !busy && (mode !== 'current' || !!cur?.signedIn);
  const submit = (m: LoginMode) => {
    if (!provider) return;
    if (relogin) {
      if (m !== 'current') again.mutate({ id: relogin.id, mode: m });
      return;
    }
    add.mutate({
      provider,
      label: label.trim() || defaultLabel,
      owner: owner.trim() || 'you',
      mode: m,
      ...(codex && workspace?.id ? { workspaceId: workspace.id } : {}),
    });
  };

  return (
    <Modal
      open={!!provider}
      onClose={close}
      title={
        relogin
          ? `Sign in again · ${relogin.identity?.email ?? relogin.label}`
          : workspace?.id
            ? `Add the ${workspace.name} workspace${workspace.plan ? ` (${workspace.plan})` : ''}`
            : workspace
              ? 'Add another Claude organisation'
              : `Add a ${name} account`
      }
      sub={
        relogin
          ? `Runs ${cli}'s own sign-in for this login's folder (${tilde(relogin.configDir)}). Nothing else changes.`
          : workspace?.id
            ? `A new login pinned to ${workspace.name}: the ChatGPT sign-in offers only this workspace, and its runs use its own plan and limits. Sign in with the same email.`
            : workspace
              ? "Sign in with the same email, then pick the other organisation on Claude's page. Each organisation has its own plan and limits, so each one is its own login."
              : claude
                ? 'Agents run on the Claude Code CLI with your Claude plan. Shipwright never copies credentials; each login keeps its own CLI profile.'
                : codex
                  ? 'Agents run on the Codex CLI with your ChatGPT plan. Shipwright never copies credentials; each login keeps its own CODEX_HOME.'
                  : provider === 'ollama'
                    ? "Agents run Ollama's local models on this machine. No sign-in and nothing leaves the machine."
                    : `Agents run on the ${h?.name} CLI with this login. Shipwright never copies credentials; each login keeps its own folder.`
      }
      width={640}
      footer={
        pending ? (
          <>
            <span className="flex items-center gap-2 text-xs text-ink-2">
              <Loader2 size={13} className="animate-spin" />
              {pending.mode === 'browser'
                ? 'Waiting for the browser sign-in…'
                : pending.mode === 'device'
                  ? 'Waiting for you to sign in on the other device…'
                  : 'Waiting for the sign-in in your terminal…'}
            </span>
            <Button kind="ghost" className="ml-auto" onClick={close}>
              Cancel
            </Button>
          </>
        ) : (
          <>
            {mode !== 'terminal' && can('terminal') && (claude || codex || mode !== 'current') && (
              <button
                type="button"
                className="text-xs text-ink-2 underline-offset-2 hover:text-ink hover:underline"
                onClick={() => setPicked('terminal')}
              >
                <Terminal size={12} className="mr-1 inline align-[-2px]" />
                Run it in a terminal instead
              </button>
            )}
            <Button kind="ghost" className="ml-auto" onClick={close}>
              Cancel
            </Button>
            <Button kind="primary" size="md" disabled={!canSubmit} onClick={() => submit(mode)}>
              {busy && <Loader2 size={13} className="animate-spin" />}
              {mode === 'current'
                ? linkedAs
                  ? 'Save and turn on'
                  : 'Use this login'
                : mode === 'browser'
                  ? 'Open browser sign-in'
                  : mode === 'device'
                    ? claude
                      ? 'Get a sign-in link'
                      : 'Get a sign-in code'
                    : 'Show the command'}
            </Button>
          </>
        )
      }
    >
      {!pending ? (
        <div className="flex flex-col gap-4">
          <fieldset aria-label="How to add the login" className="m-0 flex min-w-0 flex-col gap-2.5 border-0 p-0">
            {can('current') && (
              <ModeOption
                selected={mode === 'current'}
                disabled={!cur?.signedIn}
                onSelect={() => setPicked('current')}
                icon={<Laptop size={16} />}
                title="Use the current login on this machine"
                body={
                  <>
                    <span className="mb-1.5 flex flex-wrap items-center gap-x-2 gap-y-1">
                      <span className="rounded-sm bg-sunken px-1.5 py-0.5 font-mono text-2xs text-ink">
                        {provider === 'ollama' ? 'ollama' : tilde(cur?.dir) || h?.signIn?.machineDir}
                      </span>
                      {current.isLoading ? (
                        <span className="text-xs text-ink-3">checking…</span>
                      ) : cur?.signedIn ? (
                        <Dot tone="qa">signed in{cur.identity?.email ? ` as ${cur.identity.email}` : ''}</Dot>
                      ) : (
                        <Dot tone="muted">not signed in</Dot>
                      )}
                      {cur?.linked && (
                        <span className="rounded-sm bg-plan-soft px-1.5 py-0.5 text-2xs font-medium text-plan">
                          already linked{linkedAs ? ` as ${linkedAs.label}` : ''}
                        </span>
                      )}
                    </span>
                    {provider === 'ollama'
                      ? cur?.signedIn
                        ? 'Runs the models pulled with `ollama pull` on this machine. Nothing is sent anywhere.'
                        : 'Ollama is not installed on this machine. Install it from the Installation card first.'
                      : !cur?.signedIn
                        ? `The ${cli} CLI on this machine isn't signed in yet. Sign in below, or run ${cli} once and log in first.`
                        : cur.linked
                          ? 'Shipwright already uses this login. Saving renames it and turns it back on if it was paused.'
                          : `Links the account ${cli} is already signed in to. Nothing is copied and your everyday sign-in keeps working.`}
                  </>
                }
              />
            )}
            {can('browser') && (
              <ModeOption
                selected={mode === 'browser' || mode === 'terminal'}
                onSelect={() => setPicked('browser')}
                icon={<Globe size={16} />}
                title="Sign in with the browser"
                body={
                  <>
                    A new, separate account. Shipwright runs{' '}
                    <span className="font-mono text-xs">
                      {cli} {claude ? 'auth login' : 'login'}
                    </span>{' '}
                    in its own profile folder, and your browser opens to sign in. Use this for a team seat or a second
                    plan.
                  </>
                }
              />
            )}
            {!can('browser') && can('terminal') && (
              <ModeOption
                selected={mode === 'terminal'}
                onSelect={() => setPicked('terminal')}
                icon={<Terminal size={16} />}
                title={relogin ? 'Sign in again in a terminal' : 'Sign in with a new folder'}
                body={
                  <>
                    {relogin ? 'Shipwright shows' : 'A new, separate login. Shipwright makes its own folder and shows'}{' '}
                    the command to run in a terminal; {h?.name} signs in interactively there. This window picks it up as
                    soon as the sign-in is saved.
                  </>
                }
              />
            )}
            {can('device') && (
              <ModeOption
                selected={mode === 'device'}
                onSelect={() => setPicked('device')}
                icon={<Smartphone size={16} />}
                title={claude ? 'Sign in on another device' : 'Sign in with a code (any PC or phone)'}
                body={
                  claude
                    ? 'For a remote or headless machine. Shipwright shows a sign-in link: open it on any PC or phone, sign in, then paste the code that page shows back here.'
                    : codex
                      ? 'Recommended. Shipwright shows a link and a one-time code you can share: open the link on any PC or phone, sign in to ChatGPT and type the code.'
                      : `Shipwright runs ${cli} login in ${relogin ? "this login's" : 'its own'} folder and shows the link and code to open on any PC or phone.`
                }
              />
            )}
          </fieldset>
          {mode === 'terminal' && can('browser') && (
            <div className="-mt-1.5 flex items-center gap-2 rounded-lg bg-sunken px-3 py-2 text-xs text-ink">
              <Terminal size={12} className="shrink-0" /> You'll run the sign-in command in a terminal yourself.
              <button type="button" className="ml-auto text-ink-2 underline" onClick={() => setPicked('browser')}>
                Let Shipwright open the browser instead
              </button>
            </div>
          )}
          <div className={cx('grid grid-cols-1 gap-3 sm:grid-cols-2', relogin && 'hidden')}>
            <Field label="Name" hint="Shown in fallback order and on sessions">
              <input
                className={inputCls}
                value={label}
                onChange={(e) => setLabel(e.target.value)}
                placeholder={defaultLabel}
              />
            </Field>
            <Field label="Owner" hint="The person whose plan this is">
              <input className={inputCls} value={owner} onChange={(e) => setOwner(e.target.value)} placeholder="you" />
            </Field>
          </div>
        </div>
      ) : pending.mode === 'browser' || pending.mode === 'device' ? (
        <div className="flex flex-col gap-3">
          {onDevice && !ended && codex && (
            <CodeSignIn
              st={st}
              since={pendingSince}
              onNewCode={() => {
                setPending(null);
                submit('device');
              }}
              onCallback={(url) => pending && callback.mutate({ id: pending.id, url })}
              callbackBusy={callback.isPending}
            />
          )}
          {onDevice && !ended && !codex && (
            <div className="flex flex-col gap-3 rounded-2xl border border-border bg-surface p-[14px]">
              <div className="text-md font-semibold text-ink">Sign in on any device</div>
              <ol className="m-0 flex list-decimal flex-col gap-2.5 pl-5 text-sm text-ink-2">
                <li>
                  Open this link on any PC or phone:
                  {st?.url ? (
                    <span className="mt-1 flex items-center gap-2">
                      <span className="min-w-0 flex-1 truncate rounded-sm bg-sunken px-2 py-1 font-mono text-xs text-ink select-all">
                        {st.url}
                      </span>
                      <CopyBtn text={st.url} what="Link" />
                    </span>
                  ) : (
                    <span className="ml-1 text-ink-3">getting the link…</span>
                  )}
                </li>
                {st?.code && (
                  <li>
                    Enter the code{' '}
                    <span className="rounded-sm bg-sunken px-1.5 py-0.5 font-mono text-md font-semibold text-ink select-all">
                      {st.code}
                    </span>
                  </li>
                )}
                <li>
                  {claude
                    ? 'Sign in with the Claude account you want to add, then paste the code the page shows below.'
                    : `Sign in with the ${name} account you want to use.`}
                </li>
                <li>This window updates on its own when the sign-in is saved.</li>
              </ol>
            </div>
          )}
          <div
            className={cx(
              'flex items-start gap-3 rounded-2xl border border-border bg-bg p-[14px]',
              onDevice && !ended && 'hidden',
            )}
          >
            <Globe size={18} className="mt-0.5 shrink-0 text-ink-2" />
            <div className="flex min-w-0 flex-1 flex-col gap-1">
              <div className="text-md font-semibold text-ink">
                {ended ? 'The sign-in stopped before it finished' : 'Finish signing in in your browser'}
              </div>
              <div className="text-sm leading-[17px] text-ink-2">
                {ended
                  ? `${cli} exited without saving a login. Check the output below, then try again or use a terminal.`
                  : `${name} should have opened in your browser. Sign in with the plan you want to add; this window updates on its own when it's done.`}
              </div>
              {st?.code && !asksForCode && (
                <div className="mt-1 text-sm text-ink-2">
                  If the page asks for a code, enter{' '}
                  <span className="rounded-sm bg-surface px-1.5 py-0.5 font-mono text-md font-semibold text-ink">
                    {st.code}
                  </span>
                </div>
              )}
            </div>
          </div>
          {asksForCode && (
            <form
              className="flex items-end gap-2"
              onSubmit={(e) => {
                e.preventDefault();
                if (code.trim()) sendCode.mutate({ id: pending.id, code });
              }}
            >
              <div className="flex-1">
                <Field
                  label={onDevice ? 'Paste the code the sign-in page showed' : 'Paste the code from the browser'}
                  hint={`${cli} is waiting for it`}
                >
                  <input
                    className={cx(inputCls, 'font-mono')}
                    value={code}
                    onChange={(e) => setCode(e.target.value)}
                    placeholder="Paste code here"
                  />
                </Field>
              </div>
              <Button
                kind="primary"
                size="md"
                type="submit"
                disabled={!code.trim() || sendCode.isPending}
                className="mb-[18px]"
              >
                Send code
              </Button>
            </form>
          )}
          <div className="flex flex-wrap items-center gap-2">
            {st?.url && !onDevice && (
              <Button onClick={() => openUrl.mutate({ url: st.url! })}>
                <ExternalLink size={13} /> Open sign-in page again
              </Button>
            )}
            {st?.url && !onDevice && (
              <Button
                kind="ghost"
                onClick={() => {
                  void navigator.clipboard.writeText(st.url!);
                  toast('Sign-in link copied');
                }}
              >
                <Copy size={13} /> Copy link
              </Button>
            )}
            {ended && (
              <Button
                kind="primary"
                onClick={() => {
                  setPending(null);
                  submit(pending.mode === 'device' ? 'device' : 'browser');
                }}
              >
                <RefreshCw size={13} /> Try again
              </Button>
            )}
          </div>
          {st?.output && (
            <details className="text-xs text-ink-2" open={ended}>
              <summary className="cursor-pointer select-none">CLI output</summary>
              <div className="mt-2">
                <Code>{st.output}</Code>
              </div>
            </details>
          )}
        </div>
      ) : (
        <div className="flex flex-col gap-3 text-sm text-ink-2">
          <div>Run this in a terminal and sign in. This window picks up the login as soon as it's saved.</div>
          <Code>{pending.command}</Code>
          <div>
            <Button
              onClick={() => {
                void navigator.clipboard.writeText(pending.command);
                toast('Command copied');
              }}
            >
              <Copy size={13} /> Copy command
            </Button>
          </div>
        </div>
      )}
    </Modal>
  );
}
