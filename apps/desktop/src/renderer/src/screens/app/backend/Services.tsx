import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useSubscription } from '@trpc/tanstack-react-query';
import { Copy, ExternalLink, Loader2, Play, RefreshCw, Square, Terminal } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { toast } from 'sonner';
import { Button, Code, Empty, Panel, PanelHeader, Tag } from '../../../components/ui';
import { cx } from '../../../lib/format';
import { useTRPC } from '../../../lib/trpc';
import type { BackendOverview, Job, Tools } from './model';
import { SupabaseServices } from './Supabase';

/** Workspace › Services: the backend's own tooling, by stack. */
export function Services({ appId, overview }: { appId: string; overview: BackendOverview }) {
  const b = overview.backend;
  if (b === 'supabase') return <SupabaseServices appId={appId} overview={overview} />;
  if (b === 'firebase') return <FirebaseServices appId={appId} />;
  if (b === 'node' || b === 'laravel' || b === 'python') return <ComposeServices appId={appId} backend={b} />;
  return <NoBackend appId={appId} backend={b} />;
}

const CHOICES = [
  { id: 'supabase', label: 'Supabase' },
  { id: 'firebase', label: 'Firebase' },
  { id: 'node', label: 'Node' },
  { id: 'laravel', label: 'Laravel' },
  { id: 'python', label: 'Python' },
] as const;

export function NoBackend({ appId, backend }: { appId: string; backend: string | null }) {
  const trpc = useTRPC();
  const qc = useQueryClient();
  const set = useMutation(
    trpc.library.setStack.mutationOptions({
      onSuccess: () => {
        void qc.invalidateQueries();
        toast.success('Backend saved', { description: 'The crew and the Plan phase follow the new stack.' });
      },
      onError: (e) => toast.error("Couldn't set the backend", { description: e.message }),
    }),
  );
  return (
    <Panel>
      <Empty
        title={backend === 'existing' ? 'This app uses an existing backend' : 'No backend chosen'}
        body={
          backend === 'existing'
            ? 'Shipwright does not run or inspect a backend it did not build. Pick one here if the app should get its own database.'
            : 'This app has no backend in its stack, so there is no database or service to show. Pick one to add a database designer and backend developer to the crew.'
        }
        action={
          <div className="flex flex-wrap justify-center gap-2">
            {CHOICES.map((c) => (
              <Button
                key={c.id}
                disabled={set.isPending}
                onClick={() => set.mutate({ appId, stack: { backend: c.id } })}
              >
                {c.label}
              </Button>
            ))}
          </div>
        }
      />
    </Panel>
  );
}

/** A tool that's missing or not running, with the command to install it (copied, never run). */
export function InstallHint({
  what,
  problem,
  hint,
  install,
}: {
  what: string;
  problem: string;
  hint: Tools['hints']['docker'] & { runnable?: boolean };
  /** Runs the command for you (after a confirm); only for commands that need no sudo or password. */
  install?: { busy: boolean; run: () => void };
}) {
  const [confirm, setConfirm] = useState(false);
  return (
    <div
      className="flex flex-col gap-2 rounded-lg border border-research-soft bg-research-tint px-3 py-2.5"
      data-testid="install-hint"
    >
      <div className="text-sm font-medium text-research-ink">{problem}</div>
      <div className="flex items-center gap-2">
        <code className="code-surface min-w-0 flex-1 truncate rounded-md px-2.5 py-1.5 text-xs" title={hint.command}>
          {hint.command}
        </code>
        <Button
          onClick={() => {
            void navigator.clipboard.writeText(hint.command);
            toast.success('Copied', { description: `Run it in a terminal to install ${what}.` });
          }}
        >
          <Copy size={12} /> Copy
        </Button>
        {install && hint.runnable && (
          <Button kind="primary" disabled={install.busy} onClick={() => setConfirm(true)}>
            {install.busy ? <Loader2 size={12} className="animate-spin" /> : <Terminal size={12} />} Install
          </Button>
        )}
        <a href={hint.docs} target="_blank" rel="noreferrer" className="text-xs text-plan no-underline hover:underline">
          Docs <ExternalLink size={11} className="inline" />
        </a>
      </div>
      {confirm && install && (
        <div className="flex flex-wrap items-center gap-2 text-xs text-ink-2" data-testid="install-confirm">
          Shipwright runs exactly this command in your home folder, without sudo.
          <Button
            kind="primary"
            onClick={() => {
              setConfirm(false);
              install.run();
            }}
          >
            Run it
          </Button>
          <Button onClick={() => setConfirm(false)}>Cancel</Button>
        </div>
      )}
    </div>
  );
}

/** The newest start/stop job of the app, live. */
export function useJob(appId: string) {
  const trpc = useTRPC();
  const qc = useQueryClient();
  const job = useQuery(trpc.backend.job.queryOptions({ appId }));
  useSubscription(
    trpc.backend.onJob.subscriptionOptions(
      { appId },
      {
        onData: (j) => {
          qc.setQueryData(trpc.backend.job.queryKey({ appId }), j);
          if (!j.running) void qc.invalidateQueries({ queryKey: trpc.backend.pathKey() });
        },
      },
    ),
  );
  const run = useMutation(
    trpc.backend.run.mutationOptions({
      onSuccess: (j) => qc.setQueryData(trpc.backend.job.queryKey({ appId }), j),
      onError: (e) => toast.error("Couldn't start it", { description: e.message }),
    }),
  );
  return { job: job.data ?? null, run };
}

export function JobLog({ job }: { job: Job | null }) {
  const box = useRef<HTMLPreElement>(null);
  const n = job?.lines.length ?? 0;
  // biome-ignore lint/correctness/useExhaustiveDependencies: follow new lines
  useEffect(() => {
    if (box.current) box.current.scrollTop = box.current.scrollHeight;
  }, [n]);
  if (!job) return null;
  return (
    <Panel>
      <PanelHeader
        title={
          <span className="flex items-center gap-2">
            <Terminal size={13} /> <span className="font-mono text-sm">{job.command}</span>
          </span>
        }
        actions={
          job.running ? (
            <Tag tone="plan">
              <Loader2 size={11} className="mr-1 animate-spin" /> running
            </Tag>
          ) : (
            <Tag tone={job.code === 0 ? 'qa' : 'dev'}>{job.code === 0 ? 'done' : `exit ${job.code ?? '?'}`}</Tag>
          )
        }
        divider
      />
      <pre
        ref={box}
        data-testid="job-log"
        className="m-0 max-h-56 overflow-y-auto bg-night px-4 py-3 font-mono text-xs leading-relaxed text-night-ink"
      >
        {job.lines.length ? job.lines.join('\n') : 'Starting…'}
      </pre>
    </Panel>
  );
}

export function Dot({ ok }: { ok: boolean | null }) {
  return (
    <span
      className={cx(
        'inline-block size-2 shrink-0 rounded-full',
        ok == null ? 'bg-border-strong' : ok ? 'bg-qa' : 'bg-dev',
      )}
      title={ok == null ? 'unknown' : ok ? 'up' : 'down'}
    />
  );
}

// ---------- Docker Compose (node, laravel, python) ----------

function ComposeServices({ appId, backend }: { appId: string; backend: string }) {
  const trpc = useTRPC();
  const tools = useQuery(trpc.backend.tools.queryOptions());
  const compose = useQuery({ ...trpc.backend.compose.queryOptions({ appId }), refetchInterval: 10_000 });
  const { job, run } = useJob(appId);
  const [logsFor, setLogsFor] = useState<string | null>(null);
  const logs = useQuery({
    ...trpc.backend.composeLogs.queryOptions({ appId, service: logsFor ?? undefined }),
    enabled: logsFor !== null,
  });
  const d = tools.data?.docker;
  const busy = !!job?.running;
  const anyUp = compose.data?.services.some((s) => s.state === 'running');

  return (
    <div className="flex flex-col gap-4">
      {d && !d.running && tools.data && (
        <InstallHint what="Docker" problem={d.problem ?? 'Docker is not available'} hint={tools.data.hints.docker} />
      )}
      <Panel>
        <PanelHeader
          title="Docker Compose"
          sub={
            compose.data?.file
              ? `${compose.data.file} · ${backend} backend${d?.version ? ` · Docker ${d.version}` : ''}`
              : `No compose file yet: the ${backend} backend developer adds docker-compose.yml in Build.`
          }
          actions={
            compose.data?.file && (
              <>
                <Button onClick={() => void compose.refetch()} disabled={compose.isFetching}>
                  <RefreshCw size={12} className={compose.isFetching ? 'animate-spin' : ''} /> Refresh
                </Button>
                {anyUp ? (
                  <Button disabled={busy || !d?.running} onClick={() => run.mutate({ appId, action: 'compose.stop' })}>
                    <Square size={12} /> Stop
                  </Button>
                ) : (
                  <Button
                    kind="primary"
                    disabled={busy || !d?.running}
                    onClick={() => run.mutate({ appId, action: 'compose.up' })}
                  >
                    <Play size={12} /> Start
                  </Button>
                )}
              </>
            )
          }
          divider
        />
        {compose.isPending ? (
          <div className="flex items-center gap-2 px-4 py-6 text-sm text-ink-3">
            <Loader2 size={14} className="animate-spin" /> Reading the compose file…
          </div>
        ) : !compose.data?.services.length ? (
          <div className="px-4 py-6 text-sm text-ink-3">No services.</div>
        ) : (
          <div className="divide-y divide-border" data-testid="compose-services">
            {compose.data.services.map((s) => (
              <div key={s.name} className="flex items-center gap-3 px-4 py-2.5">
                <Dot ok={s.state === 'running' ? s.health !== 'unhealthy' : s.state === 'not created' ? null : false} />
                <div className="min-w-0 flex-1">
                  <div className="text-sm font-medium">{s.name}</div>
                  <div className="truncate text-xs text-ink-3">{s.image ?? 'built from the app'}</div>
                </div>
                <span className="font-mono text-xs text-ink-2">
                  {s.published.length
                    ? s.published.map((p) => `${p.published}→${p.target}`).join(', ')
                    : s.ports.join(', ')}
                </span>
                <Tag tone={s.state === 'running' ? 'qa' : s.state === 'not created' ? 'neutral' : 'dev'}>
                  {s.health ? `${s.state} · ${s.health}` : s.state}
                </Tag>
                <Button kind="ghost" onClick={() => setLogsFor(logsFor === s.name ? null : s.name)}>
                  Logs
                </Button>
              </div>
            ))}
          </div>
        )}
        {compose.data?.problem && d?.running && (
          <div className="border-t border-border px-4 py-2 text-xs text-dev">{compose.data.problem}</div>
        )}
      </Panel>
      {logsFor && (
        <Panel>
          <PanelHeader title={`Logs · ${logsFor}`} sub="Last 80 lines" divider />
          <pre className="m-0 max-h-64 overflow-y-auto bg-night px-4 py-3 font-mono text-xs text-night-ink">
            {logs.isPending ? 'Loading…' : logs.data?.lines.join('\n') || 'No output.'}
          </pre>
        </Panel>
      )}
      <JobLog job={job} />
      <EnvPanel env={compose.data?.env ?? null} />
    </div>
  );
}

function EnvPanel({
  env,
}: {
  env: { file: string; entries: { key: string; value: string; secret: boolean; db: boolean }[] } | null;
}) {
  if (!env) return null;
  const db = env.entries.filter((e) => e.db);
  const rest = env.entries.filter((e) => !e.db);
  return (
    <Panel>
      <PanelHeader
        title="Connection settings"
        sub={`From ${env.file}. Secrets are masked; the real .env is never read.`}
        divider
      />
      <div
        className="grid grid-cols-[minmax(160px,auto)_1fr] gap-x-4 gap-y-1.5 px-4 py-3 font-mono text-xs"
        data-testid="env-entries"
      >
        {[...db, ...rest].map((e) => (
          <div key={e.key} className="contents">
            <span className={e.db ? 'text-ink' : 'text-ink-3'}>{e.key}</span>
            <span className="truncate text-ink-2">{e.value || <span className="text-ink-3">(empty)</span>}</span>
          </div>
        ))}
      </div>
    </Panel>
  );
}

// ---------- Firebase ----------

function FirebaseServices({ appId }: { appId: string }) {
  const trpc = useTRPC();
  const tools = useQuery(trpc.backend.tools.queryOptions());
  const fb = useQuery({ ...trpc.backend.firebase.queryOptions({ appId }), refetchInterval: 10_000 });
  const cli = tools.data?.firebase;
  const start = 'firebase emulators:start';
  return (
    <div className="flex flex-col gap-4">
      {cli && !cli.installed && tools.data && (
        <InstallHint
          what="the Firebase CLI"
          problem="The Firebase CLI is not installed"
          hint={tools.data.hints.firebase}
        />
      )}
      <Panel>
        <PanelHeader
          title="Firebase"
          sub={
            fb.data?.projectId
              ? `Project ${fb.data.projectId}${cli?.version ? ` · firebase-tools ${cli.version}` : ''}`
              : 'No .firebaserc yet: the backend developer links a project in Build.'
          }
          actions={
            fb.data?.consoleUrl && (
              <a
                href={fb.data.consoleUrl}
                target="_blank"
                rel="noreferrer"
                className="text-sm text-plan no-underline hover:underline"
              >
                Open the console <ExternalLink size={12} className="inline" />
              </a>
            )
          }
          divider
        />
        <div className="flex flex-col gap-2 px-4 py-3">
          <div className="text-xs font-semibold uppercase tracking-wide text-ink-3">Emulators</div>
          {!fb.data?.emulators.length ? (
            <div className="text-sm text-ink-3">No emulators configured in firebase.json.</div>
          ) : (
            <div className="flex flex-wrap gap-2" data-testid="firebase-emulators">
              {fb.data.emulators.map((e) => (
                <span
                  key={e.name}
                  className="flex items-center gap-1.5 rounded-md border border-border px-2 py-1 text-xs"
                >
                  <Dot ok={e.running} /> {e.name} <span className="font-mono text-ink-3">:{e.port}</span>
                </span>
              ))}
            </div>
          )}
          <div className="flex items-center gap-2 text-xs text-ink-3">
            Start them in a terminal in the app folder:
            <code className="rounded bg-sunken px-1.5 py-0.5 font-mono">{start}</code>
            <Button
              kind="ghost"
              onClick={() => {
                void navigator.clipboard.writeText(start);
                toast.success('Copied');
              }}
            >
              <Copy size={12} />
            </Button>
          </div>
        </div>
      </Panel>
      <Panel>
        <PanelHeader title="Firestore rules" sub={fb.data?.rulesFile ?? 'No rules file yet'} divider />
        {fb.data?.rules ? (
          <Code>{fb.data.rules}</Code>
        ) : (
          <div className="px-4 py-6 text-sm text-ink-3">The rules appear when firestore.rules is written.</div>
        )}
      </Panel>
    </div>
  );
}
