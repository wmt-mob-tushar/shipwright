/**
 * Settings › Harnesses (frames IFwLU dark / A0UrZv light): every agent CLI Shipwright knows, whether it is
 * installed and current, its logins with their limits, and per harness its models, health, routing and import
 * state. All figures come from this machine and the store; a harness without an adapter says so.
 * `HarnessesPanel` is the body, also embedded by the welcome wizard (`embedded` hides the page header).
 */
import type { HarnessId, Provider } from '@shipwright/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import type { inferRouterOutputs } from '@trpc/server';
import {
  ArrowRight,
  ChevronLeft,
  ChevronRight,
  CircleArrowUp,
  CircleCheck,
  Copy,
  Download,
  ExternalLink,
  Loader2,
  Lock,
  Plus,
  RefreshCw,
  Search,
  Split,
  TriangleAlert,
} from 'lucide-react';
import { type ReactNode, useEffect, useMemo, useState } from 'react';
import { toast } from 'sonner';
import { BrandIcon, hasBrand } from '../../components/BrandIcon';
import { StickyHeader } from '../../components/StickyHeader';
import { Avatar, Button, Code, IconBtn, Modal, Select } from '../../components/ui';
import { cx, fmtAgo } from '../../lib/format';
import { type AppRouter, useTRPC } from '../../lib/trpc';
import { type Acc, AddLoginDialog, Dot, fmtLeft, Toggle, tilde, useNow } from './Accounts';
import { FreeLocalPanel } from './providers/FreeLocal';

type Out = inferRouterOutputs<AppRouter>;
type Harness = Out['harnesses']['list'][number];
type Detail = Out['harnesses']['detail'];
type Tab = 'account' | 'models' | 'health' | 'routing' | 'import';

const TABS: { id: Tab; label: string }[] = [
  { id: 'account', label: 'Account' },
  { id: 'models', label: 'Models' },
  { id: 'health', label: 'Health' },
  { id: 'routing', label: 'Routing' },
  { id: 'import', label: 'Import' },
];

const WINDOW_LABEL: Record<string, string> = {
  '5h': 'Session (5h)',
  '7d': 'Weekly',
  '7d_opus': 'Weekly · Opus',
  '7d_sonnet': 'Weekly · Sonnet',
};

const newer = (a: string, b: string) => {
  const pa = a.split('.').map((x) => Number.parseInt(x, 10) || 0);
  const pb = b.split('.').map((x) => Number.parseInt(x, 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++)
    if ((pa[i] ?? 0) !== (pb[i] ?? 0)) return (pa[i] ?? 0) > (pb[i] ?? 0);
  return false;
};

/** "02:30 PM" today, "Dec 16, 10:30 PM" on another day. */
const fmtResetAt = (iso: string | null | undefined) => {
  if (!iso) return null;
  const d = new Date(iso);
  const t = d.toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit' });
  return d.toDateString() === new Date().toDateString()
    ? t
    : `${d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' })}, ${t}`;
};

const fmtTokens = (n: number) =>
  n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1e3 ? `${(n / 1e3).toFixed(1)}K` : String(n);

const isMachineLogin = (a: Acc) =>
  a.id.endsWith('_default') || /\/\.(claude|codex|gemini|kimi-code)\/?$/.test(a.configDir ?? '');

/* ---------- small pieces ---------- */

function Badge({ h, size = 28 }: { h: Pick<Harness, 'id' | 'glyph' | 'color'>; size?: 28 | 40 }) {
  // The CLI's own mark on a light tile when there is one; else its letter on the vendor colour.
  if (hasBrand(h.id))
    return (
      <span
        className={cx(
          'inline-flex shrink-0 items-center justify-center border border-border bg-surface',
          size === 40 ? 'size-10 rounded-2xl' : 'size-7 rounded-lg',
        )}
        aria-hidden
      >
        <BrandIcon id={h.id} size={size === 40 ? 24 : 17} />
      </span>
    );
  return (
    <span
      className={cx(
        // raw-colour: a white glyph on the vendor's own brand colour (h.color), the same in both themes.
        'inline-flex shrink-0 items-center justify-center font-extrabold text-white',
        size === 40 ? 'size-10 rounded-2xl text-lg' : 'size-7 rounded-lg',
        size === 28 && (h.glyph.length > 1 ? 'text-2xs' : 'text-md'),
      )}
      style={{ background: h.color }}
      aria-hidden
    >
      {h.glyph}
    </span>
  );
}

function Chip({ tone = 'muted', children }: { tone?: 'plan' | 'qa' | 'muted' | 'research'; children: ReactNode }) {
  const c = {
    plan: 'bg-plan-soft text-plan',
    qa: 'bg-qa-soft text-qa',
    research: 'bg-research-soft text-research-ink',
    muted: 'bg-sunken text-ink-2',
  }[tone];
  return <span className={cx('whitespace-nowrap rounded-sm px-1.5 py-0.5 text-xs font-medium', c)}>{children}</span>;
}

function SectionTitle({ children, right }: { children: ReactNode; right?: ReactNode }) {
  return (
    <div className="flex min-h-[30px] items-center justify-between gap-3">
      <h3 className="m-0 text-sm font-bold text-ink-2">{children}</h3>
      {right && <div className="flex items-center gap-1.5">{right}</div>}
    </div>
  );
}

function Box({ children, className }: { children: ReactNode; className?: string }) {
  return <div className={cx('rounded-2xl border border-border bg-bg', className)}>{children}</div>;
}

function UsageRow({ label, pct, resetsAt }: { label: string; pct: number; resetsAt: string | null }) {
  const p = Math.max(0, Math.min(100, pct));
  return (
    <div className="flex items-center gap-[14px]">
      <span className="w-[120px] shrink-0 truncate text-sm font-semibold text-ink">{label}</span>
      <span className="min-w-0 flex-1 truncate text-sm text-ink-3">
        {resetsAt ? `Resets ${fmtResetAt(resetsAt)}` : ''}
      </span>
      <div className="h-[6px] w-[140px] shrink-0 overflow-hidden rounded-[3px] bg-sunken">
        <div
          className={cx('h-full rounded-[3px]', p >= 90 ? 'bg-dev' : p >= 75 ? 'bg-research' : 'bg-ink')}
          style={{ width: `${p}%` }}
        />
      </div>
      <span
        className={cx(
          'w-[70px] shrink-0 text-right font-mono text-xs',
          p >= 90 ? 'text-dev' : p >= 75 ? 'text-research' : 'text-ink-2',
        )}
      >
        {Math.round(p)}% used
      </span>
    </div>
  );
}

function StatusIcon({ h }: { h: Harness }) {
  if (h.status === 'installed') return <CircleCheck size={16} className="shrink-0 text-qa" aria-label="Installed" />;
  if (h.status === 'warning')
    return <TriangleAlert size={16} className="shrink-0 text-research" aria-label="Needs attention" />;
  if (h.status === 'update')
    return <CircleArrowUp size={16} className="shrink-0 text-plan" aria-label="Update ready" />;
  return <Download size={16} className="shrink-0 text-ink-3" aria-label="Not installed" />;
}

const subOf = (h: Harness) =>
  h.status === 'missing'
    ? 'not installed'
    : h.launcherOnly
      ? 'launcher only'
      : h.status === 'update'
        ? 'update ready'
        : !h.onPath
          ? 'not on PATH'
          : h.id === 'ollama'
            ? `local · ${h.models.length} model${h.models.length === 1 ? '' : 's'}`
            : h.version
              ? `v${h.version}`
              : 'installed';

/* ---------- install / update dialog ---------- */

function InstallDialog({ h, onClose }: { h: Harness | null; onClose: () => void }) {
  const trpc = useTRPC();
  const qc = useQueryClient();
  const [confirm, setConfirm] = useState(false);
  const [started, setStarted] = useState(false);
  const run = useMutation(
    trpc.harnesses.install.mutationOptions({
      onSuccess: () => setStarted(true),
      onError: (e) => toast.error(e.message),
    }),
  );
  const status = useQuery({
    ...trpc.harnesses.installStatus.queryOptions({ id: (h?.id ?? 'claude') as HarnessId }),
    enabled: !!h && started,
    refetchInterval: (q) => (q.state.data?.running === false ? false : 1000),
  });
  const done = started && status.data && !status.data.running;
  useEffect(() => {
    if (done) void qc.invalidateQueries({ queryKey: trpc.harnesses.pathKey() });
  }, [done, qc, trpc]);
  const close = () => {
    setConfirm(false);
    setStarted(false);
    onClose();
  };
  if (!h) return null;
  const update = !!h.version;
  const cmd = h.command;
  return (
    <Modal
      open={!!h}
      onClose={close}
      title={`${update ? 'Update' : 'Install'} ${h.name}`}
      sub={
        update
          ? `Installed: v${h.version}${h.installer ? ` (${h.installer.label})` : ''}${h.latest ? ` · newest: v${h.latest}` : ''}.`
          : `${h.name} is not on this machine. This is the vendor's install command.`
      }
      width={600}
      footer={
        <>
          <Button kind="ghost" className="ml-auto" onClick={close}>
            {done ? 'Close' : 'Cancel'}
          </Button>
          {cmd && (
            <Button
              onClick={() => {
                void navigator.clipboard.writeText(cmd);
                toast('Command copied');
              }}
            >
              <Copy size={13} /> Copy command
            </Button>
          )}
          {cmd && h.canRun && !started && (
            <Button
              kind="primary"
              size="md"
              disabled={run.isPending}
              onClick={() => (confirm ? run.mutate({ id: h.id as HarnessId, command: cmd }) : setConfirm(true))}
            >
              {run.isPending && <Loader2 size={13} className="animate-spin" />}
              {confirm ? 'Yes, run it' : 'Run it for me'}
            </Button>
          )}
        </>
      }
    >
      <div className="flex flex-col gap-3 text-sm text-ink-2">
        {cmd ? <Code>{cmd}</Code> : <div>No install command is published for {h.name}; see its docs.</div>}
        {!h.canRun && cmd && (
          <div className="flex items-start gap-2 rounded-lg bg-research-soft px-3 py-2 text-xs text-research-ink">
            <Lock size={13} className="mt-px shrink-0" />
            This script asks for administrator rights, so Shipwright only copies it. Run it in your own terminal.
          </div>
        )}
        {confirm && !started && (
          <div className="rounded-lg bg-plan-soft px-3 py-2 text-xs text-ink">
            Shipwright will run exactly this command in a shell on this machine, as you, without sudo. Press "Yes, run
            it" to go ahead.
          </div>
        )}
        {started && (
          <div className="flex flex-col gap-2">
            <div className="flex items-center gap-2 text-xs">
              {status.data?.running !== false ? (
                <>
                  <Loader2 size={13} className="animate-spin" /> Running…
                </>
              ) : status.data.code === 0 ? (
                <Dot tone="qa">Finished</Dot>
              ) : (
                <Dot tone="dev">Exited with code {status.data.code}</Dot>
              )}
            </div>
            {status.data?.output && <Code>{status.data.output.slice(-3000)}</Code>}
          </div>
        )}
      </div>
    </Modal>
  );
}

/* ---------- account tab ---------- */

type WsPick = { id: string | null; name: string; plan: string | null; personal?: boolean };

/**
 * The workspaces (ChatGPT) or organisations (Claude) of this login's email, each with its plan. Each one has its own
 * limits, so each becomes its own login: "Add" signs in pinned to that ChatGPT workspace.
 */
function Workspaces({ a, onAdd }: { a: Acc; onAdd: (w: WsPick) => void }) {
  const trpc = useTRPC();
  const qc = useQueryClient();
  const codex = a.kind === 'codex_login';
  const claude = a.kind === 'claude_login';
  const q = useQuery({
    ...trpc.accounts.workspaces.queryOptions({ id: a.id }),
    enabled: (codex || claude) && !!a.configDir && !!a.identity?.email,
    staleTime: 5 * 60_000,
  });
  // The card's "Acme · Business" and the login's name come from this check: refresh them once it answers.
  const checkedAt = q.data?.at;
  useEffect(() => {
    if (checkedAt) void qc.invalidateQueries({ queryKey: trpc.accounts.list.queryKey() });
  }, [checkedAt, qc, trpc]);
  const [refreshing, setRefreshing] = useState(false);
  const refresh = async () => {
    setRefreshing(true);
    try {
      const r = await qc.fetchQuery({
        ...trpc.accounts.workspaces.queryOptions({ id: a.id, refresh: true }),
        staleTime: 0,
      });
      qc.setQueryData(trpc.accounts.workspaces.queryKey({ id: a.id }), r);
      void qc.invalidateQueries({ queryKey: trpc.accounts.list.queryKey() });
    } finally {
      setRefreshing(false);
    }
  };
  const d = q.data;
  if (!d || d.provider === 'other') return null;
  // One ChatGPT workspace, one Claude organisation: nothing more to add, only a way to add another Claude org.
  if (codex && d.list.length <= 1 && !d.error) return null;
  if (claude && d.list.length <= 1)
    return (
      <button
        type="button"
        className="self-start text-xs font-medium text-ink-2 hover:text-ink hover:underline"
        onClick={() => onAdd({ id: null, name: 'another organisation', plan: null })}
        data-testid="add-claude-org"
      >
        Another Claude organisation on {d.email}? Add it as its own login
      </button>
    );
  return (
    <div className="flex flex-col gap-1.5 rounded-lg bg-sunken px-3 py-2 text-xs" data-testid="account-workspaces">
      <div className="flex items-center gap-2">
        <span className="font-semibold text-ink">
          {codex ? `ChatGPT workspaces of ${d.email}` : `Claude organisations of ${d.email} in Shipwright`}
        </span>
        {codex && (
          <button
            type="button"
            className="ml-auto inline-flex items-center gap-1 text-ink-3 hover:text-ink disabled:opacity-60"
            onClick={refresh}
            disabled={refreshing}
            title={d.at ? `Checked ${fmtAgo(d.at)}` : 'Check again'}
            aria-label="Check workspaces again"
          >
            <RefreshCw size={11} className={refreshing ? 'animate-spin' : ''} />
          </button>
        )}
      </div>
      {d.list.map((w) => (
        <div key={w.id} className="flex min-w-0 items-center gap-2" data-testid="workspace-row">
          <span className="truncate font-medium text-ink">{w.name}</span>
          <span className="text-ink-3">{w.plan ?? 'plan unknown'}</span>
          <span className="ml-auto shrink-0">
            {w.current ? (
              <span className="font-medium text-qa">This login</span>
            ) : w.addedAs ? (
              <span className="text-ink-3">Added as {w.addedAs.label}</span>
            ) : codex ? (
              <button
                type="button"
                className="inline-flex items-center gap-1 font-semibold text-plan hover:underline"
                onClick={() => onAdd({ id: w.id, name: w.name, plan: w.plan, personal: w.personal })}
              >
                <Plus size={11} /> Add as its own login
              </button>
            ) : null}
          </span>
        </div>
      ))}
      {d.error && <span className="text-dev">Could not check the workspaces: {d.error}</span>}
      {claude && (
        <button
          type="button"
          className="self-start font-medium text-ink-2 hover:text-ink hover:underline"
          onClick={() => onAdd({ id: null, name: 'another organisation', plan: null })}
          data-testid="add-claude-org"
        >
          Add another organisation
        </button>
      )}
      <span className="text-ink-3">
        {codex
          ? 'Each workspace has its own plan and limits, so each one is its own login.'
          : "Claude reports only the organisation a login is in: add another by picking it on Claude's sign-in page."}
      </span>
    </div>
  );
}

function AccountCard({
  a,
  h,
  isDefault,
  tokens,
  now,
  onSignInAgain,
  onMakeDefault,
  onChanged,
  pauseAt,
  onAddWorkspace,
}: {
  a: Acc;
  h: Harness;
  isDefault: boolean;
  tokens: number | undefined;
  now: number;
  onSignInAgain: () => void;
  onMakeDefault: () => void;
  onChanged: () => void;
  pauseAt: number;
  onAddWorkspace: (w: WsPick) => void;
}) {
  const trpc = useTRPC();
  const qc = useQueryClient();
  const inv = () => void qc.invalidateQueries({ queryKey: trpc.accounts.pathKey() });
  const update = useMutation(trpc.accounts.update.mutationOptions({ onSuccess: inv }));
  const pause = useMutation(trpc.accounts.setPaused.mutationOptions({ onSuccess: inv }));
  // Log out asks inside the card (no browser confirm box): what happens, and for the machine login, whether the
  // CLI in your terminal is signed out too.
  const [confirming, setConfirming] = useState(false);
  // Test: one tiny real request through this login's CLI.
  const test = useMutation(
    trpc.accounts.test.mutationOptions({
      onSuccess: (r) => {
        (r.ok ? toast.success : toast.error)(`${a.label}: ${r.text}`);
        inv();
      },
      onError: (e) => toast.error(e.message),
    }),
  );
  const testable = h.provider === 'claude' || h.provider === 'codex';
  const shown = test.data ?? a.lastTest;
  const [alsoCli, setAlsoCli] = useState(false);
  const remove = useMutation(
    trpc.accounts.remove.mutationOptions({
      onSuccess: (_, v) => {
        toast.success(
          v.signOut || !isMachineLogin(a) ? `${a.label} is logged out` : `${a.label} removed from Shipwright`,
          {
            description:
              v.signOut || !isMachineLogin(a)
                ? 'Its sign-in is gone; add it again with + to use it.'
                : 'The CLI stays signed in on this machine; link it again with +.',
          },
        );
        setConfirming(false);
        inv();
        onChanged();
      },
      onError: (e) => toast.error(e.message),
    }),
  );
  const windows = a.usage.filter((u) => u.window !== 'month_usd');
  const fiveH = windows.find((u) => u.window === '5h');
  const machine = isMachineLogin(a);
  const expired = a.health === 'expired';
  const ollama = h.id === 'ollama';
  const envName = {
    claude: 'CLAUDE_CONFIG_DIR',
    codex: 'CODEX_HOME',
    gemini: 'GEMINI_CLI_HOME',
    opencode: 'XDG_DATA_HOME',
    kimi: 'KIMI_CODE_HOME',
  }[h.provider as string];
  const plan = a.plan ?? a.identity?.plan;
  const planText = plan ? plan.charAt(0).toUpperCase() + plan.slice(1) : null;
  // "Webmobtech · Business": the workspace and its plan. The label shows only when the owner named it (the
  // automatic "ChatGPT Business" would repeat the plan).
  const meta = [
    a.workspace && planText ? `${a.workspace} · ${planText}` : (planText ?? a.workspace),
    a.identity?.org && !a.identity.email ? a.identity.org : null,
    a.identity?.email && a.label !== a.identity.email && !(planText && a.label.includes(planText)) ? a.label : null,
    `${fmtTokens(tokens ?? 0)} tokens in Shipwright, last 30 days`,
    !machine && a.configDir && envName
      ? `${envName}=${tilde(a.configDir)}`
      : machine && !ollama
        ? 'this machine'
        : null,
  ].filter(Boolean);

  let alert: ReactNode = null;
  if (expired)
    alert = machine
      ? `The ${h.name} CLI on this machine is signed out. Sign in again, or run ${h.bins[0]} once.`
      : 'This login was signed out. Use "Sign in again".';
  else if (fiveH && fiveH.usedPct >= 75)
    alert = `At ${pauseAt}% new tasks wait for the window to reset or move to the next login. Running tasks finish on this account.`;

  return (
    <article
      className={cx(
        'flex min-w-0 flex-col gap-3 rounded-2xl border bg-bg px-[18px] py-4',
        expired ? 'border-dev-line' : isDefault ? 'border-plan ring-1 ring-plan' : 'border-border',
        a.health === 'paused' && 'opacity-80',
      )}
      data-testid="harness-account"
    >
      <div className="flex items-start gap-[10px]">
        <div className="flex min-w-0 flex-1 flex-col gap-[3px]">
          <div className="flex min-w-0 flex-wrap items-center gap-2">
            <span className="truncate text-base font-semibold text-ink">{a.identity?.email ?? a.label}</span>
            {isDefault && <Chip tone="plan">Default for new tasks</Chip>}
            {a.health === 'cooling' && (
              <Dot tone="research">Cooling {a.coolingUntil ? fmtLeft(a.coolingUntil, now) : ''}</Dot>
            )}
            {a.health === 'retrying' && <Dot tone="plan">Retrying</Dot>}
            {expired && <Dot tone="dev">Signed out</Dot>}
            {a.health === 'paused' && <Dot tone="muted">Paused</Dot>}
          </div>
          <span className="truncate text-sm text-ink-3" title={a.configDir ?? undefined}>
            {meta.join(' · ')}
          </span>
        </div>
        <div className="flex shrink-0 items-center gap-[14px] pt-0.5 text-sm font-semibold">
          {!ollama && a.configDir && h.signIn?.login && (
            <button type="button" className="text-ink hover:underline" onClick={onSignInAgain}>
              Sign in again
            </button>
          )}
          {testable && a.configDir && (
            <button
              type="button"
              className="inline-flex items-center gap-1 text-ink hover:underline disabled:cursor-wait disabled:opacity-60"
              disabled={test.isPending}
              onClick={() => test.mutate({ id: a.id })}
              title="Sends one tiny request through this login (uses a few tokens)"
            >
              {test.isPending && <Loader2 size={12} className="animate-spin" />}
              {test.isPending ? 'Testing…' : 'Test'}
            </button>
          )}
          {!isDefault && (
            <button type="button" className="text-ink hover:underline" onClick={onMakeDefault}>
              Make default
            </button>
          )}
          <button
            type="button"
            className="text-dev hover:underline"
            aria-expanded={confirming}
            onClick={() => setConfirming(!confirming)}
          >
            {ollama ? 'Remove' : 'Log out'}
          </button>
        </div>
      </div>

      {testable && (test.isPending || shown) && (
        <div
          className={cx(
            'flex items-center gap-2 rounded-lg px-[10px] py-1.5 text-xs',
            test.isPending ? 'bg-sunken text-ink-2' : shown?.ok ? 'bg-qa-soft text-qa' : 'bg-dev-soft text-dev',
          )}
          data-testid="account-test"
        >
          {test.isPending ? (
            <>
              <Loader2 size={12} className="animate-spin" /> Sending one tiny request through this login…
            </>
          ) : shown ? (
            <>
              {shown.ok ? <CircleCheck size={12} /> : <TriangleAlert size={12} />}
              <span className="font-medium">{shown.text}</span>
              <span className="ml-auto text-ink-3">tested {fmtAgo(shown.at)}</span>
            </>
          ) : null}
        </div>
      )}

      {(h.provider === 'claude' || h.provider === 'codex') && <Workspaces a={a} onAdd={onAddWorkspace} />}

      {confirming && (
        <div
          className="flex flex-col gap-2 rounded-lg border border-dev-line bg-dev-soft px-3 py-2.5 text-sm text-ink"
          data-testid="logout-confirm"
        >
          <span>
            {ollama
              ? `Stop using ${a.label}? Ollama stays installed; link it again with +.`
              : machine
                ? `Remove ${a.label} from Shipwright? Runs stop using it.`
                : `Log out ${a.label}? Shipwright signs it out and deletes its sign-in folder.`}
          </span>
          {machine && !ollama && (h.provider === 'claude' || h.provider === 'codex') && (
            <label className="flex items-center gap-2 text-xs text-ink-2">
              <input type="checkbox" checked={alsoCli} onChange={(e) => setAlsoCli(e.target.checked)} />
              Also sign the {h.bins[0]} CLI out on this machine (your terminal must sign in again)
            </label>
          )}
          <span className="flex gap-2">
            <Button
              kind="danger"
              disabled={remove.isPending}
              onClick={() => remove.mutate({ id: a.id, signOut: machine && alsoCli })}
            >
              {remove.isPending ? 'Logging out…' : ollama ? 'Remove' : machine && !alsoCli ? 'Remove' : 'Log out'}
            </Button>
            <Button kind="ghost" disabled={remove.isPending} onClick={() => setConfirming(false)}>
              Cancel
            </Button>
          </span>
        </div>
      )}

      {windows.length ? (
        windows.map((u) => (
          <UsageRow key={u.window} label={WINDOW_LABEL[u.window] ?? u.window} pct={u.usedPct} resetsAt={u.resetsAt} />
        ))
      ) : (
        <div className="text-sm text-ink-3">
          {h.provider === 'claude' || h.provider === 'codex'
            ? 'No limit report yet: windows appear after its next run.'
            : ollama
              ? 'Local models have no plan limits.'
              : `${h.name} doesn't report plan limits; Shipwright counts its tokens.`}
        </div>
      )}

      {a.duplicateOf && (
        <div
          className="flex items-start gap-2 rounded-lg bg-plan-soft px-[10px] py-2 text-xs leading-[15px] text-ink"
          data-testid="account-duplicate"
        >
          <TriangleAlert size={13} className="mt-px shrink-0 text-plan" />
          <span>
            Same account as <span className="font-semibold">{a.duplicateOf.label}</span>, so it shares those limits and
            is set aside. Sign this one in to a different account to add capacity, or log it out.
          </span>
        </div>
      )}
      {alert && (
        <div
          className={cx(
            'flex items-start gap-2 rounded-lg px-[10px] py-2 text-xs leading-[15px]',
            expired ? 'bg-dev-soft text-dev-ink' : 'bg-research-soft text-research-ink',
          )}
        >
          <TriangleAlert size={13} className="mt-px shrink-0" />
          <span>{alert}</span>
        </div>
      )}

      <div className="flex flex-wrap items-center gap-x-4 gap-y-2 border-t border-border pt-2.5 text-xs text-ink-3">
        <span className="whitespace-nowrap font-mono" title="Sessions running / most at once">
          Slots {a.running}/{a.slotsMax}
        </span>
        <label className="flex items-center gap-1.5 whitespace-nowrap">
          Reserve for you
          <Select
            size="xs"
            value={a.reservePct}
            onChange={(e) => update.mutate({ id: a.id, reservePct: Number(e.target.value) })}
          >
            {[0, 10, 20, 30, 40].map((p) => (
              <option key={p} value={p}>
                {p}%
              </option>
            ))}
          </Select>
        </label>
        <span className="ml-auto flex items-center gap-2">
          Use this login
          <Toggle
            on={a.health !== 'paused'}
            onChange={(v) => pause.mutate({ id: a.id, paused: !v })}
            label="Use this login"
          />
        </span>
      </div>
    </article>
  );
}

function AccountTab({
  h,
  accounts,
  ordered,
  detail,
  current,
  onAdd,
  onSignInAgain,
  onAddWorkspace,
  onInstall,
  onChange,
  goRouting,
}: {
  h: Harness;
  accounts: Acc[];
  ordered: Acc[];
  detail: Detail | undefined;
  current: Out['accounts']['currentLogins'] | undefined;
  onAdd: () => void;
  onSignInAgain: (a: Acc) => void;
  onAddWorkspace: (a: Acc, w: WsPick) => void;
  onInstall: () => void;
  onChange: () => void;
  goRouting: () => void;
}) {
  const trpc = useTRPC();
  const qc = useQueryClient();
  const now = useNow(accounts.some((a) => a.health === 'cooling' && a.coolingUntil));
  const { data: toggles } = useQuery(trpc.accounts.toggles.queryOptions());
  const refresh = useMutation(
    trpc.accounts.refresh.mutationOptions({
      onSuccess: () => {
        void qc.invalidateQueries({ queryKey: trpc.accounts.pathKey() });
        toast('Usage refreshed');
      },
    }),
  );
  const setOrder = useMutation(
    trpc.accounts.setOrder.mutationOptions({
      onSuccess: () => {
        void qc.invalidateQueries({ queryKey: trpc.accounts.pathKey() });
        onChange();
      },
      onError: (e) => toast.error(e.message),
    }),
  );
  const p = h.provider as Provider | null;
  const cur = p ? current?.[p] : undefined;
  const lastRead = accounts
    .flatMap((a) => a.usage.map((u) => u.readAt))
    .sort()
    .at(-1);
  const roles = detail?.roles ?? [];
  const modelLabels = [...new Set(roles.flatMap((r) => r.models))]
    .map((id) => detail?.models.find((m) => m.id === id)?.label ?? id)
    .join(', ');
  const pauseAt = toggles?.pauseLane1AtPct ?? 90;

  return (
    <div className="flex flex-col gap-[22px]">
      <section className="flex flex-col gap-2.5">
        <SectionTitle>Installation</SectionTitle>
        <Box className="flex items-center gap-3 px-4 py-[14px]">
          <div className="flex min-w-0 flex-1 flex-col gap-0.5">
            <span className="text-md font-semibold text-ink">
              {h.status === 'missing' ? 'Not installed' : h.launcherOnly ? 'Launcher only' : 'Installed version'}
            </span>
            <span className="truncate text-xs text-ink-3" title={h.realPath ?? undefined}>
              {h.status === 'missing'
                ? (h.install ?? 'See the docs for how to install it')
                : h.launcherOnly
                  ? `${tilde(h.path)} is on PATH but the CLI behind it is not installed`
                  : [
                      h.installer?.label,
                      tilde(h.path),
                      !h.onPath ? 'not on PATH: Shipwright finds it, your shell may not' : null,
                    ]
                      .filter(Boolean)
                      .join(' · ')}
            </span>
          </div>
          {h.version && <span className="font-mono text-md font-semibold text-ink">v{h.version}</span>}
          {h.version && !h.updateReady && h.latest && <Chip tone="qa">Latest</Chip>}
          {h.updateReady && (
            <Button kind="primary" onClick={onInstall}>
              <CircleArrowUp size={13} /> Update to v{h.latest}
            </Button>
          )}
          {(h.status === 'missing' || h.launcherOnly) && h.install && (
            <Button kind="primary" onClick={onInstall}>
              <Download size={13} /> Install
            </Button>
          )}
        </Box>
      </section>

      {!p ? (
        <section className="flex flex-col gap-2.5">
          <SectionTitle>Accounts</SectionTitle>
          <Box className="flex items-start gap-3 px-4 py-[14px]">
            <Lock size={15} className="mt-0.5 shrink-0 text-ink-3" />
            <div className="flex min-w-0 flex-col gap-1 text-sm">
              <span className="font-semibold text-ink">Shipwright can't drive {h.name} yet</span>
              <span className="text-ink-2">{h.headless}</span>
              <span className="text-ink-3">
                It is listed so you can see whether it is installed. It never runs sessions until an adapter exists.
              </span>
            </div>
          </Box>
        </section>
      ) : (
        <section className="flex flex-col gap-2.5">
          <SectionTitle
            right={
              <>
                {lastRead && <span className="mr-1 text-xs text-ink-3">updated {fmtAgo(lastRead)} ago</span>}
                <IconBtn label="Refresh usage" onClick={() => refresh.mutate()}>
                  <RefreshCw size={14} className={cx(refresh.isPending && 'animate-spin')} />
                </IconBtn>
                <IconBtn label={h.id === 'ollama' ? 'Link Ollama' : 'Add account'} onClick={onAdd}>
                  <Plus size={14} />
                </IconBtn>
              </>
            }
          >
            Accounts
          </SectionTitle>
          {cur && (!cur.signedIn || !cur.linked) && (
            <div
              className={cx(
                'flex items-center gap-2 rounded-lg px-3 py-2 text-sm',
                cur.signedIn ? 'bg-sunken text-ink-2' : 'bg-research-soft text-research-ink',
              )}
            >
              {cur.signedIn ? (
                <CircleCheck size={14} className="shrink-0 text-qa" />
              ) : (
                <TriangleAlert size={14} className="shrink-0" />
              )}
              <span className="min-w-0 flex-1">
                {h.id === 'ollama'
                  ? cur.signedIn
                    ? 'Ollama is installed on this machine but not linked.'
                    : 'Install Ollama to run local models.'
                  : cur.signedIn
                    ? `The ${h.name} CLI is signed in on this machine${cur.identity?.email ? ` as ${cur.identity.email}` : ''} (${tilde(cur.dir)}) but not linked.`
                    : `Not signed in on this machine (${tilde(cur.dir)}). Add a login with +.`}
              </span>
              {(cur.signedIn || h.id !== 'ollama') && (
                <Button className="shrink-0" onClick={onAdd}>
                  {cur.signedIn ? 'Link it' : 'Sign in'}
                </Button>
              )}
            </div>
          )}
          {ordered.length === 0 && !cur?.signedIn && (
            <Box className="px-4 py-[14px] text-sm text-ink-3">
              No {h.name} logins yet. Each login keeps its own folder; nothing is copied or shared between people.
            </Box>
          )}
          {ordered.map((a, i) => (
            <AccountCard
              key={a.id}
              a={a}
              h={h}
              isDefault={i === 0 && a.health !== 'paused'}
              tokens={detail?.tokens[a.id]}
              now={now}
              pauseAt={pauseAt}
              onSignInAgain={() => onSignInAgain(a)}
              onAddWorkspace={(w) => onAddWorkspace(a, w)}
              onMakeDefault={() =>
                p &&
                setOrder.mutate({ provider: p, ids: [a.id, ...ordered.filter((x) => x.id !== a.id).map((x) => x.id)] })
              }
              onChanged={onChange}
            />
          ))}
        </section>
      )}

      {p && (
        <section className="flex flex-col gap-2.5">
          <SectionTitle>Used by Shipwright</SectionTitle>
          <Box className="flex items-center gap-[14px] px-4 py-3">
            {roles.length > 0 && (
              <div className="flex shrink-0 -space-x-1.5">
                {roles.slice(0, 7).map((r) => (
                  <span key={r.role} title={r.label} className="rounded-full ring-2 ring-bg">
                    <Avatar team={r.team} size={28} />
                  </span>
                ))}
              </div>
            )}
            <span className="min-w-0 flex-1 text-sm leading-[17px] text-ink-2">
              {roles.length
                ? `${roles.length} role${roles.length === 1 ? '' : 's'} start sessions with ${h.name}. Models: ${modelLabels}.`
                : `No role uses ${h.name} yet. Pick one of its models for a role in Models and routing.`}
              {roles.length > 0 && toggles && toggles.pauseLane1AtPct < 100 && (p === 'claude' || p === 'codex')
                ? ` Over ${toggles.pauseLane1AtPct}% of the 5-hour window, new tasks ${toggles.overflowToLane2 ? 'move to API keys' : 'wait or move to the next login'}.`
                : ''}
            </span>
            <Button className="shrink-0" onClick={goRouting}>
              <Split size={13} /> Routing rules
            </Button>
          </Box>
        </section>
      )}
    </div>
  );
}

/* ---------- other tabs ---------- */

function ModelsTab({ h, detail }: { h: Harness; detail: Detail | undefined }) {
  const models = detail?.models ?? [];
  if (!h.provider)
    return (
      <Box className="px-4 py-[14px] text-sm text-ink-3">
        Shipwright has no models for {h.name}: it can't drive it yet.
      </Box>
    );
  return (
    <div className="flex flex-col gap-2.5">
      <SectionTitle
        right={
          <Link to="/settings/models" className="text-sm font-semibold text-ink no-underline hover:underline">
            Models and routing <ArrowRight size={12} className="inline" />
          </Link>
        }
      >
        Models Shipwright can start on {h.name}
      </SectionTitle>
      {models.length === 0 ? (
        <Box className="px-4 py-[14px] text-sm text-ink-3">
          {h.id === 'ollama' ? (
            <>
              No models pulled on this machine. Run <span className="font-mono">ollama pull &lt;model&gt;</span>, then
              refresh.
            </>
          ) : (
            'No models.'
          )}
        </Box>
      ) : (
        <Box className="overflow-hidden">
          {models.map((m) => (
            <div
              key={m.id}
              className="flex items-center gap-4 border-b border-border px-4 py-2.5 text-sm last:border-b-0"
            >
              <span className="w-[190px] shrink-0 truncate font-semibold text-ink">{m.label}</span>
              <span className="w-[120px] shrink-0 truncate font-mono text-xs text-ink-3">
                {m.cliAlias ? `--model ${m.cliAlias}` : 'login default'}
              </span>
              <span className="w-[56px] shrink-0 text-xs text-ink-2">Tier {m.tier}</span>
              <span className="w-[150px] shrink-0 text-xs text-ink-2">
                {m.price.input || m.price.output
                  ? `$${m.price.input} / $${m.price.output} per M`
                  : h.id === 'ollama'
                    ? 'local · free'
                    : 'plan quota · tokens counted'}
              </span>
              <span className="min-w-0 flex-1 truncate text-xs text-ink-3">
                {m.roles.length ? `Used by ${m.roles.join(', ')}` : 'No role uses it'}
              </span>
            </div>
          ))}
        </Box>
      )}
    </div>
  );
}

function HealthTab({ h, detail }: { h: Harness; detail: Detail | undefined }) {
  const now = useNow(!!detail?.health.accounts.some((a) => a.health === 'cooling'));
  if (!h.provider || !detail)
    return <Box className="px-4 py-[14px] text-sm text-ink-3">No sessions: Shipwright can't drive {h.name} yet.</Box>;
  const hh = detail.health;
  const kpis = [
    ['Sessions, 30 days', hh.sessions],
    ['Ended', hh.ended],
    ['Failed', hh.failed],
    ['Waiting or blocked', hh.waiting],
  ] as const;
  return (
    <div className="flex flex-col gap-[22px]">
      <div className="grid grid-cols-2 overflow-hidden rounded-2xl border border-border bg-bg xl:grid-cols-4">
        {kpis.map(([l, v], i) => (
          <div key={l} className={cx('flex flex-col gap-0.5 border-border px-4 py-3', i < 3 && 'xl:border-r')}>
            <span className="text-xs text-ink-3">{l}</span>
            <span className={cx('text-xl font-semibold tabular-nums', l === 'Failed' && v ? 'text-dev' : 'text-ink')}>
              {v}
            </span>
          </div>
        ))}
      </div>
      <section className="flex flex-col gap-2.5">
        <SectionTitle>Logins</SectionTitle>
        <Box className="overflow-hidden">
          {hh.accounts.length === 0 && <div className="px-4 py-3 text-sm text-ink-3">No logins.</div>}
          {hh.accounts.map((a) => (
            <div
              key={a.id}
              className="flex items-center gap-3 border-b border-border px-4 py-2.5 text-sm last:border-b-0"
            >
              <span className="min-w-0 flex-1 truncate font-semibold text-ink">{a.label}</span>
              {a.health === 'cooling' ? (
                <Dot tone="research">
                  Cooling {a.coolingUntil ? fmtLeft(a.coolingUntil, now) : ''} · recovers by itself
                </Dot>
              ) : a.health === 'retrying' ? (
                <Dot tone="plan">Retrying: the next task probes it</Dot>
              ) : a.health === 'expired' ? (
                <Dot tone="dev">Signed out</Dot>
              ) : a.health === 'paused' ? (
                <Dot tone="muted">Paused</Dot>
              ) : (
                <Dot tone="qa">Healthy</Dot>
              )}
              <span className="w-[110px] text-right font-mono text-xs text-ink-3">
                {a.failures} failure{a.failures === 1 ? '' : 's'}
              </span>
            </div>
          ))}
        </Box>
      </section>
      <section className="flex flex-col gap-2.5">
        <SectionTitle>Recent errors</SectionTitle>
        <Box className="overflow-hidden">
          {hh.errors.length === 0 && (
            <div className="px-4 py-3 text-sm text-ink-3">No errors from {h.name} sessions in the last 30 days.</div>
          )}
          {hh.errors.map((e) => (
            <div
              key={`${e.sessionId}:${e.at}`}
              className="flex gap-3 border-b border-border px-4 py-2 text-xs last:border-b-0"
            >
              <span className="w-[70px] shrink-0 text-ink-3">{fmtAgo(e.at)} ago</span>
              <Link
                to="/agents/session/$sessionId"
                params={{ sessionId: e.sessionId }}
                className="min-w-0 flex-1 truncate text-ink-2 no-underline hover:underline"
              >
                {e.text}
              </Link>
            </div>
          ))}
        </Box>
      </section>
    </div>
  );
}

function RoutingTab({
  h,
  ordered,
  loose,
  detail,
}: {
  h: Harness;
  ordered: Acc[];
  loose: Acc[];
  detail: Detail | undefined;
}) {
  const trpc = useTRPC();
  const qc = useQueryClient();
  const inv = () => void qc.invalidateQueries({ queryKey: trpc.accounts.pathKey() });
  const setOrder = useMutation(
    trpc.accounts.setOrder.mutationOptions({ onSuccess: inv, onError: (e) => toast.error(e.message) }),
  );
  const setToggles = useMutation(trpc.accounts.setToggles.mutationOptions({ onSuccess: inv }));
  const { data: toggles } = useQuery(trpc.accounts.toggles.queryOptions());
  const p = h.provider as Provider | null;
  if (!p)
    return (
      <Box className="px-4 py-[14px] text-sm text-ink-3">
        {h.name} is not in any routing: Shipwright can't drive it yet.
      </Box>
    );
  const ids = ordered.map((a) => a.id);
  const move = (i: number, d: -1 | 1) => {
    const next = [...ids];
    const j = i + d;
    if (j < 0 || j >= next.length) return;
    [next[i], next[j]] = [next[j]!, next[i]!];
    setOrder.mutate({ provider: p, ids: next });
  };
  return (
    <div className="flex flex-col gap-[22px]">
      <section className="flex flex-col gap-2.5">
        <SectionTitle>Fallback order</SectionTitle>
        <Box className="flex flex-col gap-2 px-4 py-3">
          {ordered.length === 0 && loose.length === 0 && (
            <span className="text-sm text-ink-3">No logins to order.</span>
          )}
          {ordered.map((a, i) => (
            <div key={a.id} className="flex items-center gap-2 text-sm">
              <span className="flex size-5 items-center justify-center rounded-full bg-ink font-mono text-2xs font-semibold text-on-ink">
                {i + 1}
              </span>
              <span
                className={cx('min-w-0 flex-1 truncate text-ink', a.health === 'paused' && 'line-through opacity-60')}
              >
                {a.label}
                {a.identity?.email ? <span className="text-ink-3"> · {a.identity.email}</span> : null}
              </span>
              <IconBtn label="Try earlier" disabled={i === 0} onClick={() => move(i, -1)}>
                <ChevronLeft size={14} />
              </IconBtn>
              <IconBtn label="Try later" disabled={i === ordered.length - 1} onClick={() => move(i, 1)}>
                <ChevronRight size={14} />
              </IconBtn>
            </div>
          ))}
          {loose.map((a) => (
            <div key={a.id} className="flex items-center gap-2 text-sm">
              <span className="size-5" />
              <span className="min-w-0 flex-1 truncate text-ink-3">{a.label} · not in the fallback order</span>
              <Button onClick={() => setOrder.mutate({ provider: p, ids: [...ids, a.id] })}>Add to fallback</Button>
            </div>
          ))}
          <span className="text-xs text-ink-3">
            The first one takes new tasks; the next is tried when it hits a limit.
          </span>
        </Box>
      </section>
      <section className="flex flex-col gap-2.5">
        <SectionTitle
          right={
            <Link to="/settings/routing" className="text-sm font-semibold text-ink no-underline hover:underline">
              Auto routing <ArrowRight size={12} className="inline" />
            </Link>
          }
        >
          Fallback chains with {h.name}
        </SectionTitle>
        <Box className="overflow-hidden">
          {(detail?.routing ?? []).map((c) => (
            <div
              key={c.role}
              className="flex items-center gap-3 border-b border-border px-4 py-2.5 text-sm last:border-b-0"
            >
              <span className="w-[90px] shrink-0 font-mono font-semibold text-ink">{c.role}</span>
              <span className="min-w-0 flex-1 truncate text-xs text-ink-2">
                {c.steps.length
                  ? c.steps.map((s) => `#${s.position} of ${c.length} · ${s.label} · ${s.model}`).join('  ·  ')
                  : `Not in this chain${c.length ? ` (${c.length} other step${c.length === 1 ? '' : 's'})` : ''}`}
              </span>
            </div>
          ))}
        </Box>
      </section>
      {toggles && (
        <section className="flex flex-col gap-2.5">
          <SectionTitle>When a limit is close</SectionTitle>
          <Box className="flex flex-col gap-3 px-4 py-3">
            <div className="flex items-center gap-[10px]">
              <span className="flex-1 text-sm text-ink">
                Pause new tasks at{' '}
                <Select
                  size="xs"
                  wrapClassName="inline-block align-middle"
                  aria-label="Pause threshold"
                  value={toggles.pauseLane1AtPct >= 100 ? 90 : toggles.pauseLane1AtPct}
                  disabled={toggles.pauseLane1AtPct >= 100}
                  onChange={(e) => setToggles.mutate({ pauseLane1AtPct: Number(e.target.value) })}
                >
                  {[75, 80, 85, 90, 95].map((v) => (
                    <option key={v} value={v}>
                      {v}%
                    </option>
                  ))}
                </Select>{' '}
                of the 5-hour window
              </span>
              <Toggle
                on={toggles.pauseLane1AtPct < 100}
                onChange={(v) => setToggles.mutate({ pauseLane1AtPct: v ? 90 : 100 })}
                label="Pause new tasks near the limit"
              />
            </div>
            <div className="flex items-center gap-[10px]">
              <span className="flex-1 text-sm text-ink">Same model family first, then the other provider</span>
              <Toggle
                on={toggles.sameFamilyFirst}
                onChange={(v) => setToggles.mutate({ sameFamilyFirst: v })}
                label="Same model family first"
              />
            </div>
            <div className="flex items-center gap-[10px]">
              <span className="flex-1 text-sm text-ink">Wait for a window that resets within</span>
              <Select
                size="xs"
                aria-label="Wait for a reset within"
                value={toggles.resetWaitMinutes}
                onChange={(e) => setToggles.mutate({ resetWaitMinutes: Number(e.target.value) })}
              >
                {[0, 5, 10, 15, 30].map((v) => (
                  <option key={v} value={v}>
                    {v ? `${v} min` : 'off'}
                  </option>
                ))}
              </Select>
            </div>
            <div className="h-px bg-border" />
            {['Share a plan login across people or machines', 'Lossy compression on contracts and code'].map((t) => (
              <div key={t} className="flex items-center gap-[10px]">
                <span className="flex-1 text-sm text-ink-3">{t}</span>
                <Toggle on={false} disabled label={`${t}: always off`} />
                <Lock size={12} className="shrink-0 text-ink-3" />
              </div>
            ))}
          </Box>
        </section>
      )}
    </div>
  );
}

function ImportTab({ h, detail }: { h: Harness; detail: Detail | undefined }) {
  const imports = detail?.imports ?? [];
  return (
    <div className="flex flex-col gap-2.5">
      <SectionTitle>History on this machine</SectionTitle>
      {imports.length === 0 ? (
        <Box className="px-4 py-[14px] text-sm text-ink-3">
          Nothing to import: Shipwright doesn't read {h.name}'s own history.
        </Box>
      ) : (
        <Box className="overflow-hidden">
          {imports.map((i) => (
            <div
              key={i.dir}
              className="flex items-center gap-3 border-b border-border px-4 py-2.5 text-sm last:border-b-0"
            >
              <span className="min-w-0 flex-1 truncate text-ink">
                {i.source} <span className="font-mono text-xs text-ink-3">{tilde(i.dir)}</span>
              </span>
              <span className="font-mono text-xs text-ink-2">
                {i.files} file{i.files === 1 ? '' : 's'}
              </span>
            </div>
          ))}
        </Box>
      )}
      <span className="text-xs text-ink-3">
        Shipwright reads sessions it starts itself. Importing earlier {h.name} sessions isn't built yet; these files are
        only counted, never changed.
      </span>
    </div>
  );
}

/* ---------- panel ---------- */

export function HarnessesPanel({ embedded = false, onChange }: { embedded?: boolean; onChange?: () => void }) {
  const trpc = useTRPC();
  const qc = useQueryClient();
  const { data: list = [], isLoading } = useQuery(trpc.harnesses.list.queryOptions({ fresh: false }));
  const { data: latest } = useQuery({
    ...trpc.harnesses.latest.queryOptions({ force: false }),
    staleTime: 6 * 3600_000,
  });
  const { data: all = [] } = useQuery({ ...trpc.accounts.list.queryOptions(), refetchInterval: 20_000 });
  const { data: rawChains = [] } = useQuery(trpc.accounts.chains.queryOptions());
  const { data: current } = useQuery({ ...trpc.accounts.currentLogins.queryOptions(), refetchInterval: 30_000 });
  const [sel, setSel] = useState<HarnessId>('claude');
  const [tab, setTab] = useState<Tab>('account');
  const [q, setQ] = useState('');
  const [login, setLogin] = useState<Provider | null>(null);
  const [relogin, setRelogin] = useState<Acc | null>(null);
  // Adding another workspace or organisation of an email as its own login.
  const [pin, setPin] = useState<WsPick | null>(null);
  const [install, setInstall] = useState<HarnessId | null>(null);

  // Merge the registry answer (fetched once per 6 h, after the list) into the list.
  const harnesses = useMemo(
    () =>
      list.map((h) => {
        const newest = latest?.[h.id] ?? h.latest;
        const updateReady = !!(h.version && newest && newer(newest, h.version));
        return {
          ...h,
          latest: newest,
          updateReady,
          status: h.status === 'installed' && updateReady ? ('update' as const) : h.status,
        };
      }),
    [list, latest],
  );
  const shown = harnesses.filter((h) => !q.trim() || h.name.toLowerCase().includes(q.trim().toLowerCase()));
  const h = harnesses.find((x) => x.id === sel) ?? harnesses[0];
  const { data: detail } = useQuery({
    ...trpc.harnesses.detail.queryOptions({ id: (h?.id ?? 'claude') as HarnessId }),
    enabled: !!h,
  });

  const accounts = h?.provider ? all.filter((a) => a.provider === h.provider && a.lane === 1) : [];
  const chained: string[] = [];
  for (const c of rawChains)
    for (const s of c.steps)
      if (!chained.includes(s.accountId) && accounts.some((a) => a.id === s.accountId)) chained.push(s.accountId);
  const ordered = chained.map((id) => accounts.find((a) => a.id === id)!);
  const loose = accounts.filter((a) => !chained.includes(a.id));
  const changed = () => {
    void qc.invalidateQueries({ queryKey: trpc.harnesses.pathKey() });
    onChange?.();
  };

  return (
    <div className={cx('flex flex-col gap-6', embedded && 'mx-auto w-full max-w-[1040px]')} data-testid="harnesses">
      {!embedded && (
        <StickyHeader contained className="flex flex-wrap items-start justify-between gap-3 pb-3">
          <div className="flex min-w-0 flex-col gap-1">
            <h1 className="m-0 text-2xl font-bold tracking-[-0.3px] text-ink">Harnesses</h1>
            <p className="m-0 text-sm text-ink-2">
              Each harness is a CLI Shipwright starts as a session. Install it, sign in, and pick which account new
              tasks use.
            </p>
          </div>
          <div className="flex items-center gap-3">
            <label className="flex h-9 w-[320px] items-center gap-2 rounded-xl border border-border bg-surface px-3">
              <Search size={15} className="shrink-0 text-ink-3" />
              <input
                className="min-w-0 flex-1 bg-transparent text-md text-ink outline-none placeholder:text-ink-3"
                placeholder="Search harnesses"
                value={q}
                onChange={(e) => setQ(e.target.value)}
                aria-label="Search harnesses"
              />
            </label>
            <fieldset
              aria-label="Where harnesses run"
              className="m-0 flex min-w-0 gap-0.5 rounded-xl border-0 bg-sunken p-[3px]"
            >
              <button
                type="button"
                aria-pressed
                className="rounded-lg bg-surface px-3.5 py-1.5 text-sm font-semibold text-ink"
              >
                Local
              </button>
              <button
                type="button"
                aria-pressed={false}
                disabled
                title="Cloud harnesses are not set up. Every session runs on this machine."
                className="cursor-not-allowed rounded-lg px-3.5 py-1.5 text-sm font-semibold text-ink-2"
              >
                Cloud
              </button>
            </fieldset>
          </div>
        </StickyHeader>
      )}

      <div className="flex min-h-[600px] overflow-hidden rounded-2xl border border-border bg-surface">
        <nav aria-label="Harnesses" className="w-[290px] shrink-0 border-r border-border bg-bg">
          {isLoading && (
            <div className="flex items-center gap-2 px-4 py-4 text-sm text-ink-3">
              <Loader2 size={14} className="animate-spin" /> Looking for CLIs…
            </div>
          )}
          {shown.map((x) => {
            const active = x.id === h?.id;
            const missing = x.status === 'missing';
            return (
              <button
                key={x.id}
                type="button"
                aria-current={active ? 'true' : undefined}
                onClick={() => {
                  setSel(x.id as HarnessId);
                  if (!x.provider && tab !== 'account') setTab('account');
                }}
                className={cx(
                  'flex h-[54px] w-full items-center gap-3 border-b border-l-2 border-b-border px-4 text-left',
                  active ? 'border-l-plan bg-surface' : 'border-l-transparent hover:bg-hover',
                )}
              >
                <span className={cx(missing && 'opacity-55')}>
                  <Badge h={x} />
                </span>
                <span className="flex min-w-0 flex-1 flex-col gap-px">
                  <span
                    className={cx(
                      'truncate text-md',
                      active ? 'font-bold text-ink' : missing ? 'font-medium text-ink-2' : 'font-medium text-ink',
                    )}
                  >
                    {x.name}
                  </span>
                  <span className={cx('truncate text-xs', x.status === 'warning' ? 'text-research' : 'text-ink-3')}>
                    {subOf(x)}
                  </span>
                </span>
                <StatusIcon h={x} />
              </button>
            );
          })}
          {!isLoading && shown.length === 0 && <div className="px-4 py-4 text-sm text-ink-3">No harness matches.</div>}
        </nav>

        {h && (
          <section className="flex min-w-0 flex-1 flex-col gap-[22px] px-7 py-6" aria-label={h.name}>
            <div className="flex items-start gap-3">
              <Badge h={h} size={40} />
              <div className="flex min-w-0 flex-1 flex-col gap-[3px]">
                <h2 className="m-0 text-xl font-bold text-ink">{h.name}</h2>
                <div className="flex flex-wrap items-center gap-1.5">
                  {h.provider ? (
                    <Chip tone="plan">{h.id === 'ollama' ? 'Lane 1 · local' : 'Lane 1 · plan login'}</Chip>
                  ) : (
                    <Chip tone="research">Shipwright can't drive it yet</Chip>
                  )}
                  <Chip>{h.vendor}</Chip>
                  {h.usedByRoles > 0 && (
                    <Chip tone="qa">
                      used by {h.usedByRoles} role{h.usedByRoles === 1 ? '' : 's'}
                    </Chip>
                  )}
                </div>
              </div>
              <a href={h.docs} target="_blank" rel="noreferrer" className="no-underline">
                <Button>
                  <ExternalLink size={13} /> Open docs
                </Button>
              </a>
            </div>

            <div role="tablist" aria-label={`${h.name} settings`} className="flex gap-6 border-b border-border">
              {TABS.map((t) => (
                <button
                  key={t.id}
                  type="button"
                  role="tab"
                  aria-selected={tab === t.id}
                  onClick={() => setTab(t.id)}
                  className={cx(
                    '-mb-px border-b-2 pb-2.5 text-md',
                    tab === t.id
                      ? 'border-ink font-bold text-ink'
                      : 'border-transparent font-medium text-ink-2 hover:text-ink',
                  )}
                >
                  {t.label}
                </button>
              ))}
            </div>

            {tab === 'account' && (
              <AccountTab
                h={h}
                accounts={accounts}
                ordered={[...ordered, ...loose]}
                detail={detail}
                current={current}
                onAdd={() => h.provider && setLogin(h.provider as Provider)}
                onSignInAgain={(a) => {
                  setRelogin(a);
                  setLogin(h.provider as Provider);
                }}
                onAddWorkspace={(_, w) => {
                  setPin(w);
                  setLogin(h.provider as Provider);
                }}
                onInstall={() => setInstall(h.id as HarnessId)}
                onChange={changed}
                goRouting={() => setTab('routing')}
              />
            )}
            {tab === 'models' && <ModelsTab h={h} detail={detail} />}
            {tab === 'health' && <HealthTab h={h} detail={detail} />}
            {tab === 'routing' && <RoutingTab h={h} ordered={ordered} loose={loose} detail={detail} />}
            {tab === 'import' && <ImportTab h={h} detail={detail} />}
          </section>
        )}
      </div>

      {!embedded && <FreeLocalPanel compact />}

      <AddLoginDialog
        provider={login}
        accounts={all}
        relogin={relogin}
        workspace={pin}
        onAdded={changed}
        onClose={() => {
          setLogin(null);
          setRelogin(null);
          setPin(null);
        }}
      />
      <InstallDialog h={harnesses.find((x) => x.id === install) ?? null} onClose={() => setInstall(null)} />
    </div>
  );
}

/** Settings › Harnesses (also served at /settings/accounts). */
export function Harnesses() {
  return <HarnessesPanel />;
}
