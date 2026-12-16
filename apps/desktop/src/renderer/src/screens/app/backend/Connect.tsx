import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { Copy, Database as DbIcon, ExternalLink, HardDrive, Loader2, Plug, Plus, TriangleAlert } from 'lucide-react';
import { useEffect, useState } from 'react';
import { toast } from 'sonner';
import { Button, Field, inputCls, Modal, Panel, PanelHeader, Tag } from '../../../components/ui';
import { cx } from '../../../lib/format';
import { useTRPC } from '../../../lib/trpc';

const TITLES: Record<string, string> = {
  supabase: 'Supabase',
  github: 'GitHub',
  firebase: 'Firebase',
  'firebase-reauth': 'Firebase',
};

/**
 * Sign in through the tool's own CLI and the browser: Shipwright starts `supabase login` (or `gh auth login --web`,
 * `firebase login`), opens the link it prints, and types back the code the browser shows. The CLI keeps its own
 * credentials. Supabase also offers "Paste an access token instead".
 */
export function BrowserLoginDialog({ id, open, onClose }: { id: string; open: boolean; onClose: () => void }) {
  const trpc = useTRPC();
  const qc = useQueryClient();
  const name = TITLES[id] ?? id;
  const tools = useQuery({ ...trpc.backend.tools.queryOptions(), enabled: open && id === 'supabase' });
  const cliMissing = id === 'supabase' && tools.data && !tools.data.supabase.installed;
  const [paste, setPaste] = useState(false);
  const [started, setStarted] = useState(false);
  const [code, setCode] = useState('');
  const [opened, setOpened] = useState<string | null>(null);
  const done = () => {
    void qc.invalidateQueries({ queryKey: trpc.backend.pathKey() });
    void qc.invalidateQueries({ queryKey: trpc.connections.pathKey() });
  };
  const start = useMutation(
    trpc.connections.login.start.mutationOptions({
      onSuccess: () => setStarted(true),
      onError: (e) => toast.error(`Couldn't start the ${name} sign-in`, { description: e.message }),
    }),
  );
  const state = useQuery({
    ...trpc.connections.login.state.queryOptions({ id }),
    enabled: open && started,
    refetchInterval: (q) => (q.state.data && !q.state.data.running ? false : 800),
  });
  const sendCode = useMutation(trpc.connections.login.code.mutationOptions({ onSuccess: () => setCode('') }));
  const cancel = useMutation(trpc.connections.login.cancel.mutationOptions());
  const openUrl = useMutation(trpc.connections.openUrl.mutationOptions());
  const s = state.data;

  // Start when the dialog opens (unless the CLI is missing or the person chose to paste a token).
  useEffect(() => {
    if (
      open &&
      !started &&
      !start.isPending &&
      !start.isError &&
      !paste &&
      !cliMissing &&
      (id !== 'supabase' || tools.data)
    )
      start.mutate({ id });
  }, [open, started, start, paste, cliMissing, id, tools.data]);
  // Open the sign-in page once, as soon as the CLI prints it.
  useEffect(() => {
    if (s?.url && opened !== s.url) {
      setOpened(s.url);
      openUrl.mutate({ url: s.url });
    }
  }, [s?.url, opened, openUrl]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: react to the sign-in finishing, once
  useEffect(() => {
    if (s && !s.running && s.ok) {
      toast.success(`${name} connected`);
      done();
      close();
    }
  }, [s?.running, s?.ok]);
  const close = () => {
    if (s?.running) cancel.mutate({ id });
    setStarted(false);
    setOpened(null);
    setPaste(false);
    onClose();
  };

  return (
    <Modal
      open={open}
      onClose={close}
      width={560}
      title={`Connect ${name}`}
      sub={
        id === 'supabase'
          ? 'Sign in with your browser through the Supabase CLI. It keeps its own token; Shipwright only reads with it.'
          : `Sign in with your browser through the ${name} CLI. It keeps its own credentials.`
      }
      footer={<Button onClick={close}>{s?.ok ? 'Close' : 'Cancel'}</Button>}
    >
      <div className="flex flex-col gap-3 px-5 py-4" data-testid="browser-login">
        {paste ? (
          <PasteToken onDone={close} onBack={() => setPaste(false)} />
        ) : cliMissing && tools.data ? (
          <div className="flex flex-col gap-2">
            <div className="text-sm font-medium">Install the Supabase CLI first</div>
            <div className="flex items-center gap-2">
              <code className="min-w-0 flex-1 truncate rounded-md bg-night px-2.5 py-1.5 font-mono text-xs text-night-ink">
                {tools.data.hints.supabase.command}
              </code>
              <Button
                onClick={() => {
                  void navigator.clipboard.writeText(tools.data.hints.supabase.command);
                  toast.success('Copied');
                }}
              >
                <Copy size={12} /> Copy
              </Button>
            </div>
            <span className="text-xs text-ink-3">Then open this dialog again: the sign-in runs in your browser.</span>
          </div>
        ) : !s || (s.running && !s.url) ? (
          <div className="flex items-center gap-2 text-sm text-ink-3">
            <Loader2 size={14} className="animate-spin" /> Starting the sign-in…
          </div>
        ) : (
          <>
            {s.url && (
              <div className="flex flex-col gap-1.5">
                <span className="text-sm text-ink-2">
                  {s.running ? 'Your browser opened the sign-in page. If it didn’t:' : 'Sign-in page:'}
                </span>
                <div className="flex items-center gap-2">
                  <code
                    className="min-w-0 flex-1 truncate rounded-md bg-sunken px-2.5 py-1.5 font-mono text-xs"
                    title={s.url}
                    data-testid="login-url"
                  >
                    {s.url}
                  </code>
                  <Button onClick={() => openUrl.mutate({ url: s.url! })}>
                    <ExternalLink size={12} /> Open in browser
                  </Button>
                </div>
              </div>
            )}
            {s.userCode && (
              <div className="flex items-center gap-3 rounded-lg bg-sunken px-3 py-2">
                <span className="text-sm text-ink-2">Enter this code on the page</span>
                <code className="font-mono text-lg font-semibold tracking-widest" data-testid="login-user-code">
                  {s.userCode}
                </code>
              </div>
            )}
            {s.needsCode && (
              <form
                className="flex items-end gap-2"
                onSubmit={(e) => {
                  e.preventDefault();
                  if (code.trim()) sendCode.mutate({ id, code: code.trim() });
                }}
              >
                <Field label="Verification code" hint="Shown in the browser after you sign in">
                  <input
                    className={cx(inputCls, 'w-56 font-mono tracking-widest')}
                    autoComplete="off"
                    value={code}
                    onChange={(e) => setCode(e.target.value)}
                    data-testid="login-code"
                  />
                </Field>
                <Button kind="primary" type="submit" disabled={!code.trim() || sendCode.isPending}>
                  Continue
                </Button>
              </form>
            )}
            {s.running && !s.needsCode && (
              <div className="flex items-center gap-2 text-xs text-ink-3">
                <Loader2 size={12} className="animate-spin" /> Waiting for the browser…
              </div>
            )}
            {!s.running && !s.ok && (
              <div className="flex flex-col gap-2">
                <span className="text-sm text-dev">{s.error ?? 'The sign-in did not finish.'}</span>
                <Button
                  onClick={() => {
                    setOpened(null);
                    start.mutate({ id });
                  }}
                >
                  Try again
                </Button>
              </div>
            )}
          </>
        )}
        {id === 'supabase' && !paste && (
          <button
            type="button"
            className="w-fit text-xs text-plan hover:underline"
            onClick={() => {
              if (s?.running) cancel.mutate({ id });
              setStarted(false);
              setPaste(true);
            }}
          >
            Paste an access token instead
          </button>
        )}
      </div>
    </Modal>
  );
}

/** Secondary: one personal access token for the whole Supabase account, saved in the OS keychain. */
function PasteToken({ onDone, onBack }: { onDone: () => void; onBack: () => void }) {
  const trpc = useTRPC();
  const qc = useQueryClient();
  const [token, setToken] = useState('');
  const connect = useMutation(
    trpc.backend.supabase.connectAccount.mutationOptions({
      onSuccess: (r) => {
        setToken('');
        toast.success('Supabase connected', {
          description: `${r.projects} project${r.projects === 1 ? '' : 's'} on this account.`,
        });
        void qc.invalidateQueries({ queryKey: trpc.backend.pathKey() });
        void qc.invalidateQueries({ queryKey: trpc.connections.pathKey() });
        onDone();
      },
      onError: (e) => toast.error("Couldn't connect Supabase", { description: e.message }),
    }),
  );
  return (
    <form
      className="flex flex-col gap-3"
      onSubmit={(e) => {
        e.preventDefault();
        connect.mutate({ token: token.trim() });
      }}
    >
      <Field
        label="Personal access token"
        hint={
          <>
            From{' '}
            <a
              href="https://supabase.com/dashboard/account/tokens"
              target="_blank"
              rel="noreferrer"
              className="text-plan no-underline hover:underline"
            >
              Account › Access tokens <ExternalLink size={10} className="inline" />
            </a>
            . Kept in the OS keychain; agents never see it.
          </>
        }
      >
        <input
          className={cx(inputCls, 'font-mono')}
          type="password"
          autoComplete="off"
          placeholder="sbp_…"
          value={token}
          onChange={(e) => setToken(e.target.value)}
          data-testid="supabase-token"
        />
      </Field>
      <div className="flex gap-2">
        <Button kind="primary" type="submit" disabled={connect.isPending || token.trim().length < 10}>
          {connect.isPending && <Loader2 size={12} className="animate-spin" />} Save token
        </Button>
        <Button onClick={onBack}>Sign in with the browser instead</Button>
      </div>
    </form>
  );
}

/** The Supabase sign-in, for callers that only need Supabase. */
export function ConnectSupabaseDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  return <BrowserLoginDialog id="supabase" open={open} onClose={onClose} />;
}

/** A button that opens the connect dialog (Home, Pipeline, Database, Connections). */
export function ConnectSupabaseButton({
  kind = 'primary',
  label = 'Connect Supabase',
}: {
  kind?: 'primary' | 'secondary';
  label?: string;
}) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button kind={kind} onClick={() => setOpen(true)}>
        <Plug size={12} /> {label}
      </Button>
      <ConnectSupabaseDialog open={open} onClose={() => setOpen(false)} />
    </>
  );
}

/** Not connected: the account, then the app's project, plus "Use local only". */
export function SupabaseAccountGate({ appId }: { appId: string }) {
  const trpc = useTRPC();
  const qc = useQueryClient();
  const status = useQuery(trpc.backend.supabase.status.queryOptions({ appId }));
  const localOnly = useMutation(
    trpc.backend.supabase.localOnly.mutationOptions({
      onSuccess: () => void qc.invalidateQueries({ queryKey: trpc.backend.pathKey() }),
    }),
  );
  if (!status.data) return null;
  if (status.data.localOnly)
    return (
      <Panel>
        <PanelHeader
          title={
            <span className="flex items-center gap-2">
              Remote project <Tag>local only</Tag>
            </span>
          }
          sub="This app runs on the local stack only. Link a remote project when it's ready to ship."
          actions={<Button onClick={() => localOnly.mutate({ appId, on: false })}>Link a remote project</Button>}
        />
      </Panel>
    );
  if (!status.data.hasToken)
    return (
      <Panel>
        <div className="flex flex-wrap items-center gap-4 px-5 py-4" data-testid="supabase-not-connected">
          <span className="flex size-10 shrink-0 items-center justify-center rounded-xl bg-backend-soft text-backend">
            <Plug size={18} />
          </span>
          <div className="min-w-0 flex-1">
            <div className="text-md font-semibold">Supabase isn't connected</div>
            <div className="text-sm text-ink-2">
              Connect your account once to pick this app's project and see its health, analytics, advisors and logs.
              Read-only.
            </div>
          </div>
          <Button disabled={localOnly.isPending} onClick={() => localOnly.mutate({ appId, on: true })}>
            <HardDrive size={12} /> Use local only
          </Button>
          <ConnectSupabaseButton />
        </div>
      </Panel>
    );
  return <ProjectPicker appId={appId} />;
}

function ProjectPicker({ appId }: { appId: string }) {
  const trpc = useTRPC();
  const qc = useQueryClient();
  const projects = useQuery({ ...trpc.backend.supabase.projects.queryOptions(), retry: false });
  const [create, setCreate] = useState(false);
  const inv = () => void qc.invalidateQueries({ queryKey: trpc.backend.pathKey() });
  const link = useMutation(
    trpc.backend.supabase.link.mutationOptions({
      onSuccess: (p) => {
        toast.success(`Linked ${p.name}`, {
          description: `${p.region} · ${p.status.toLowerCase().replace(/_/g, ' ')}`,
        });
        inv();
      },
      onError: (e) => toast.error("Couldn't link the project", { description: e.message }),
    }),
  );
  const localOnly = useMutation(trpc.backend.supabase.localOnly.mutationOptions({ onSuccess: inv }));
  return (
    <Panel>
      <PanelHeader
        title="Pick this app's Supabase project"
        sub="From your connected account. Shipwright reads it; nothing changes on the project."
        actions={
          <>
            <Button onClick={() => localOnly.mutate({ appId, on: true })}>
              <HardDrive size={12} /> Use local only
            </Button>
            <Button kind="primary" onClick={() => setCreate(true)}>
              <Plus size={12} /> Create a new project
            </Button>
          </>
        }
        divider
      />
      {projects.isPending ? (
        <div className="flex items-center gap-2 px-4 py-5 text-sm text-ink-3">
          <Loader2 size={14} className="animate-spin" /> Listing your projects…
        </div>
      ) : projects.isError ? (
        <div className="px-4 py-4 text-sm text-dev">{projects.error.message}</div>
      ) : !projects.data.length ? (
        <div className="px-4 py-5 text-sm text-ink-3">
          No projects on this account yet. Create one, or keep the app local only.
        </div>
      ) : (
        <div className="divide-y divide-border" data-testid="supabase-projects">
          {projects.data.map((p) => (
            <div key={p.ref} className="flex items-center gap-3 px-4 py-2.5">
              <DbIcon size={14} className="shrink-0 text-ink-3" />
              <div className="min-w-0 flex-1">
                <div className="text-sm font-medium">{p.name}</div>
                <div className="truncate font-mono text-xs text-ink-3">
                  {p.ref} · {p.region}
                  {p.organization ? ` · ${p.organization}` : ''}
                </div>
              </div>
              <Tag tone={p.status === 'ACTIVE_HEALTHY' ? 'qa' : p.status === 'INACTIVE' ? 'neutral' : 'research'}>
                {p.status.toLowerCase().replace(/_/g, ' ')}
              </Tag>
              <Button disabled={link.isPending} onClick={() => link.mutate({ appId, projectRef: p.ref })}>
                Use this
              </Button>
            </div>
          ))}
        </div>
      )}
      <CreateProjectDialog appId={appId} open={create} onClose={() => setCreate(false)} />
    </Panel>
  );
}

function CreateProjectDialog({ appId, open, onClose }: { appId: string; open: boolean; onClose: () => void }) {
  const trpc = useTRPC();
  const qc = useQueryClient();
  const orgs = useQuery({ ...trpc.backend.supabase.organizations.queryOptions(), enabled: open, retry: false });
  const regions = useQuery({ ...trpc.backend.supabase.regions.queryOptions(), enabled: open });
  const app = useQuery({
    ...trpc.apps.list.queryOptions(),
    enabled: open,
    select: (l) => l.find((a) => a.id === appId),
  });
  const [name, setName] = useState('');
  const [org, setOrg] = useState('');
  const [region, setRegion] = useState('eu-central-1');
  const [sure, setSure] = useState(false);
  useEffect(() => {
    if (open && !name && app.data) setName(app.data.name);
  }, [open, name, app.data]);
  useEffect(() => {
    if (!org && orgs.data?.[0]) setOrg(orgs.data[0].slug);
  }, [org, orgs.data]);
  const ready = !!name.trim() && !!org && !!region;
  const preview = useQuery({
    ...trpc.backend.supabase.createPreview.queryOptions({
      name: name.trim() || 'x',
      organizationSlug: org || 'x',
      region: region as 'eu-central-1',
    }),
    enabled: open && ready,
  });
  const create = useMutation(
    trpc.backend.supabase.createProject.mutationOptions({
      onSuccess: (p) => {
        toast.success(`Created ${p.name}`, {
          description: `${p.ref} · ${p.region}. It takes a minute or two to come up.`,
        });
        void qc.invalidateQueries({ queryKey: trpc.backend.pathKey() });
        setSure(false);
        onClose();
      },
      onError: (e) => toast.error("Couldn't create the project", { description: e.message }),
    }),
  );
  const call = preview.data;
  return (
    <Modal
      open={open}
      onClose={onClose}
      width={620}
      title="Create a Supabase project"
      sub="Runs only when you confirm below. A new project can add to your Supabase bill."
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button
            kind="primary"
            disabled={!ready || !sure || create.isPending}
            onClick={() =>
              create.mutate({
                appId,
                name: name.trim(),
                organizationSlug: org,
                region: region as 'eu-central-1',
                confirm: true,
              })
            }
          >
            {create.isPending && <Loader2 size={12} className="animate-spin" />} Create project
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-4 px-5 py-4" data-testid="supabase-create">
        <div className="grid gap-3 sm:grid-cols-3">
          <Field label="Name">
            <input className={inputCls} value={name} onChange={(e) => setName(e.target.value)} />
          </Field>
          <Field label="Organization">
            <select className={inputCls} value={org} onChange={(e) => setOrg(e.target.value)}>
              {(orgs.data ?? []).map((o) => (
                <option key={o.slug} value={o.slug}>
                  {o.name}
                </option>
              ))}
            </select>
          </Field>
          <Field label="Region">
            <select className={inputCls} value={region} onChange={(e) => setRegion(e.target.value)}>
              {(regions.data ?? []).map((r) => (
                <option key={r} value={r}>
                  {r}
                </option>
              ))}
            </select>
          </Field>
        </div>
        {orgs.isError && <div className="text-xs text-dev">{orgs.error.message}</div>}
        <div className="flex flex-col gap-1.5">
          <span className="text-xs font-medium text-ink-2">The exact call</span>
          <pre
            className="m-0 overflow-x-auto rounded-md bg-night px-3 py-2.5 font-mono text-xs leading-relaxed text-night-ink"
            data-testid="supabase-create-call"
          >
            {call
              ? `${call.method} ${call.url}\n${JSON.stringify(call.body, null, 2)}`
              : 'Fill in the fields to see it.'}
          </pre>
          <span className="text-2xs text-ink-3">The database password is generated and kept in the OS keychain.</span>
        </div>
        <label className="flex items-start gap-2 rounded-lg border border-research-soft bg-research-tint px-3 py-2 text-sm text-research-ink">
          <input type="checkbox" className="mt-0.5" checked={sure} onChange={(e) => setSure(e.target.checked)} />
          <span>
            <TriangleAlert size={13} className="mr-1 inline" />I want to create this project on my Supabase account.
          </span>
        </label>
      </div>
    </Modal>
  );
}

/** Cards for what a Supabase app is missing: the account, its project, Docker, the CLI. Renders nothing when all set. */
export function BackendNudges({ appId, className, only }: { appId?: string; className?: string; only?: string[] }) {
  const trpc = useTRPC();
  const nudges = useQuery({ ...trpc.backend.nudges.queryOptions({ appId }), refetchInterval: 60_000 });
  const list = (nudges.data ?? []).filter((n) => !only || only.includes(n.kind));
  if (!list.length) return null;
  return (
    <div className={cx('flex flex-col gap-2', className)} data-testid="backend-nudges">
      {list.map((n) => (
        <div
          key={n.kind}
          className="flex flex-wrap items-center gap-3 rounded-xl border border-border bg-surface px-4 py-3"
          data-nudge={n.kind}
        >
          <span
            className={cx(
              'flex size-8 shrink-0 items-center justify-center rounded-lg',
              n.kind.startsWith('supabase-') && n.kind !== 'supabase-cli'
                ? 'bg-backend-soft text-backend'
                : 'bg-research-soft text-research',
            )}
          >
            {n.kind === 'docker' ? <HardDrive size={15} /> : <Plug size={15} />}
          </span>
          {/* A floor on the text width: in a narrow rail the button wraps under it instead of squeezing it. */}
          <div className="min-w-[180px] flex-1">
            <div className="text-sm font-semibold text-ink">{n.title}</div>
            <div className="text-xs text-ink-2">{n.body}</div>
          </div>
          {n.kind === 'supabase-account' && <ConnectSupabaseButton />}
          {n.kind === 'supabase-link' && n.appId && (
            <Link
              to="/apps/$appId/workspace"
              params={{ appId: n.appId }}
              search={{ view: 'services' }}
              className="no-underline"
            >
              <Button kind="primary">Pick a project</Button>
            </Link>
          )}
          {n.fix && (
            <Button
              onClick={() => {
                void navigator.clipboard.writeText(n.fix!.command);
                toast.success('Copied', { description: n.fix!.command });
              }}
              title={n.fix.command}
            >
              <Copy size={12} /> Copy command
            </Button>
          )}
        </div>
      ))}
    </div>
  );
}
