import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import {
  CircleCheck,
  CircleDot,
  CircleX,
  ExternalLink,
  GitBranch,
  GitPullRequest,
  LoaderCircle,
  RefreshCw,
  Rocket,
  Tag as TagIcon,
  Upload,
} from 'lucide-react';
import { useEffect, useState } from 'react';
import { toast } from 'sonner';
import { Button, IconBtn, Modal, PanelHeader, Tag } from '../../../components/ui';
import { cx } from '../../../lib/format';
import { useTRPC } from '../../../lib/trpc';
import { ago } from './model';

type Kind = 'production' | 'development' | 'feature' | 'release' | 'hotfix' | 'other';
export const ENV_BADGE: Record<
  Kind,
  { label: string; tone: 'ship' | 'plan' | 'backend' | 'research' | 'dev' | 'neutral' }
> = {
  production: { label: 'Production', tone: 'ship' },
  development: { label: 'Development', tone: 'plan' },
  feature: { label: 'Feature', tone: 'backend' },
  release: { label: 'Release', tone: 'research' },
  hotfix: { label: 'Hotfix', tone: 'dev' },
  other: { label: 'Branch', tone: 'neutral' },
};

export function EnvBadge({ kind }: { kind: string }) {
  const b = ENV_BADGE[(kind as Kind) in ENV_BADGE ? (kind as Kind) : 'other'];
  return <Tag tone={b.tone}>{b.label}</Tag>;
}

function Checks({ checks }: { checks: string }) {
  if (checks === 'pass') return <CircleCheck size={13} className="shrink-0 text-qa" aria-label="checks pass" />;
  if (checks === 'fail') return <CircleX size={13} className="shrink-0 text-dev" aria-label="checks fail" />;
  if (checks === 'pending')
    return <CircleDot size={13} className="shrink-0 text-research" aria-label="checks running" />;
  return <CircleDot size={13} className="shrink-0 text-ink-3" aria-label="no checks" />;
}

/** Shared GitHub state and actions for an app (status, push, release PR, release, connect). */
function useGitHub(appId: string) {
  const trpc = useTRPC();
  const qc = useQueryClient();
  const status = useQuery({ ...trpc.github.status.queryOptions({ appId }), refetchInterval: 30_000 });
  const auth = useQuery(trpc.github.auth.queryOptions({ fresh: false }));
  const invalidate = () => {
    void qc.invalidateQueries({ queryKey: trpc.github.pathKey() });
    void qc.invalidateQueries({ queryKey: trpc.workspace.pathKey() });
  };
  const opts = <T,>(ok: (v: T) => string) => ({
    onSuccess: (v: T) => {
      toast.success(ok(v));
      invalidate();
    },
    onError: (e: { message: string }) => {
      toast.error(e.message);
      invalidate();
    },
  });
  const connect = useMutation(
    trpc.github.connect.mutationOptions(opts((r: { fullName: string }) => `Connected to ${r.fullName}`)),
  );
  const push = useMutation(trpc.github.push.mutationOptions(opts((r: { branch: string }) => `Pushed ${r.branch}`)));
  const openPr = useMutation(
    trpc.github.openPr.mutationOptions(
      opts((r: { number: number; version: string }) => `Release PR #${r.number} (v${r.version}) is open`),
    ),
  );
  const release = useMutation(
    trpc.github.createRelease.mutationOptions(opts((r: { tag: string }) => `${r.tag} released`)),
  );
  const refresh = useMutation(
    trpc.github.refresh.mutationOptions({ onSuccess: invalidate, onError: (e) => toast.error(e.message) }),
  );
  const open = useMutation(trpc.github.open.mutationOptions({ onError: (e) => toast.error(e.message) }));
  return { status, auth, connect, push, openPr, release, refresh, open };
}

/** Not connected yet: sign in first, or connect (held apps never). */
function ConnectRow({ appId, gh }: { appId: string; gh: ReturnType<typeof useGitHub> }) {
  const s = gh.status.data;
  const a = gh.auth.data;
  if (s?.held)
    return (
      <p className="m-0 text-xs leading-4 text-ink-3">
        On hold: no repo is created and nothing is pushed until the hold is released.
      </p>
    );
  if (a && !a.signedIn)
    return (
      <div className="flex flex-col gap-2">
        <p className="m-0 text-xs leading-4 text-ink-3">
          {a.installed
            ? 'Sign in with the GitHub CLI to create a repo for this app.'
            : 'Install the GitHub CLI (gh) to connect GitHub.'}
        </p>
        <Link to="/settings/source-control" className="text-xs font-medium text-plan no-underline hover:underline">
          Settings › Source control
        </Link>
      </div>
    );
  return (
    <div className="flex flex-col gap-2">
      <p className="m-0 text-xs leading-4 text-ink-3">
        Creates a private repo, pushes <span className="font-mono">main</span> (production) and{' '}
        <span className="font-mono">develop</span> (development) after a secrets scan.
      </p>
      <Button
        kind="primary"
        disabled={gh.connect.isPending || !a?.signedIn}
        onClick={() => gh.connect.mutate({ appId })}
        data-testid="gh-connect"
        className="self-start"
      >
        {gh.connect.isPending ? <LoaderCircle size={13} className="animate-spin" /> : <GitBranch size={13} />}
        Connect to GitHub
      </Button>
    </div>
  );
}

/** Workspace repo rail: the GitHub repo, the current branch against origin, open PRs, Push now / Open PR. */
export function RepoGitHub({ appId }: { appId: string }) {
  const gh = useGitHub(appId);
  const s = gh.status.data;
  const cur = s?.branches.find((b) => b.name === s.current);
  return (
    <section
      className="flex shrink-0 flex-col gap-2 rounded-xl border border-border bg-surface px-3.5 py-3"
      data-testid="ws-github"
    >
      <header className="flex items-center justify-between gap-2">
        <h3 className="m-0 text-base font-semibold text-ink">GitHub</h3>
        {s?.connected && (
          <IconBtn
            label="Fetch and refresh"
            outlined={false}
            onClick={() => gh.refresh.mutate({ appId })}
            disabled={gh.refresh.isPending}
          >
            <RefreshCw size={13} className={cx(gh.refresh.isPending && 'animate-spin')} />
          </IconBtn>
        )}
      </header>
      {!s ? (
        <p className="m-0 text-xs text-ink-3">Loading…</p>
      ) : !s.connected ? (
        <ConnectRow appId={appId} gh={gh} />
      ) : (
        <>
          <button
            type="button"
            onClick={() => s.repo && gh.open.mutate({ url: s.repo.url })}
            className="flex min-w-0 items-center gap-1.5 text-left font-mono text-sm text-ink hover:text-plan"
            data-testid="gh-repo"
            title={s.repo?.url}
          >
            <span className="truncate">{s.repo?.fullName}</span>
            <ExternalLink size={12} className="shrink-0 text-ink-3" />
          </button>
          {cur && (
            <div className="flex flex-wrap items-center gap-1.5 text-xs text-ink-2" data-testid="gh-current">
              <EnvBadge kind={cur.kind} />
              <span className="font-mono">{cur.name}</span>
              <span className="text-ink-3">
                {cur.tracked ? `${cur.ahead} ahead · ${cur.behind} behind origin` : 'not on GitHub yet'}
              </span>
            </div>
          )}
          <div className="text-2xs text-ink-3">
            {s.repo?.lastPush ? `Last push ${s.repo.lastPush.branch} · ${ago(s.repo.lastPush.at)}` : 'Not pushed yet'} ·
            v{s.version.version} (build {s.version.build})
          </div>
          {s.prs.length > 0 && (
            <ul className="m-0 flex list-none flex-col gap-1 p-0" data-testid="gh-prs">
              {s.prs.slice(0, 3).map((p) => (
                <li key={p.number}>
                  <button
                    type="button"
                    onClick={() => gh.open.mutate({ url: p.url })}
                    className="flex w-full min-w-0 items-center gap-1.5 text-left text-xs text-ink hover:text-plan"
                    title={`${p.head} → ${p.base}`}
                  >
                    <Checks checks={p.checks} />
                    <span className="shrink-0 font-mono text-ink-3">#{p.number}</span>
                    <span className="truncate">{p.title}</span>
                  </button>
                </li>
              ))}
            </ul>
          )}
          <div className="flex flex-wrap gap-1.5 pt-0.5">
            <Button
              disabled={gh.push.isPending || s.held}
              onClick={() => gh.push.mutate({ appId })}
              data-testid="gh-push"
            >
              {gh.push.isPending ? <LoaderCircle size={13} className="animate-spin" /> : <Upload size={13} />}
              Push now
            </Button>
            <Button
              disabled={gh.openPr.isPending || s.held}
              onClick={() => gh.openPr.mutate({ appId })}
              data-testid="gh-open-pr"
            >
              <GitPullRequest size={13} />
              {s.repo?.releasePr ? `PR #${s.repo.releasePr.number}` : 'Open PR'}
            </Button>
          </div>
        </>
      )}
    </section>
  );
}

/** Releases tab: version and next version, branches with environments, PRs, release history, environments. */
export function SourceControlCard({ appId }: { appId: string }) {
  const trpc = useTRPC();
  const qc = useQueryClient();
  const gh = useGitHub(appId);
  const [secrets, setSecrets] = useState(false);
  const s = gh.status.data;
  const log = useQuery({
    ...trpc.github.log.queryOptions({ appId, limit: 6 }),
    enabled: !!s?.connected,
    refetchInterval: 30_000,
  });
  const envs = useMutation(
    trpc.github.environments.mutationOptions({
      onSuccess: (r) => {
        toast.success(
          `Environments: ${r.environments.join(', ')}${r.secrets.length ? ` · ${r.secrets.length} secrets set` : ''}`,
        );
        setSecrets(false);
        void qc.invalidateQueries({ queryKey: trpc.github.pathKey() });
      },
      onError: (e) => toast.error(e.message),
    }),
  );
  const envProd = useMutation(
    trpc.github.writeEnvProduction.mutationOptions({
      onSuccess: (r) =>
        toast.success(
          `.env.production written (${r.written.length} keys${r.missing.length ? `, missing ${r.missing.join(', ')}` : ''})`,
        ),
      onError: (e) => toast.error(e.message),
    }),
  );
  if (!s) return null;
  const rel = s.repo?.releasePr;
  const releaseWhy = !rel
    ? 'Open the release pull request first'
    : s.gates.g6 !== 'approved'
      ? 'Approve G6 first: a release is created after the release gate'
      : 'Merge the release PR on GitHub, tag it and create the release';
  return (
    <section
      className="flex min-w-0 flex-col overflow-hidden rounded-xl border border-border bg-surface"
      data-testid="gh-card"
    >
      <PanelHeader
        title="Source control"
        sub={s.connected ? s.repo?.fullName : 'GitHub not connected'}
        divider
        actions={
          s.connected ? (
            <IconBtn
              label="Fetch and refresh"
              onClick={() => gh.refresh.mutate({ appId })}
              disabled={gh.refresh.isPending}
            >
              <RefreshCw size={13} className={cx(gh.refresh.isPending && 'animate-spin')} />
            </IconBtn>
          ) : null
        }
      />
      <div className="flex flex-col gap-4 px-[18px] py-4">
        <div className="flex items-center gap-3" data-testid="gh-version">
          <div className="flex size-10 shrink-0 items-center justify-center rounded-lg bg-sunken">
            <TagIcon size={16} className="text-ink-2" />
          </div>
          <div className="flex min-w-0 flex-col">
            <span className="text-md font-semibold text-ink">
              v{s.version.version} <span className="font-normal text-ink-3">build {s.version.build}</span>
            </span>
            <span className="text-xs text-ink-3">
              {s.version.released ? `released ${ago(s.version.released)}` : 'not released yet'} · next v{s.next.version}{' '}
              (build {s.next.build}) · {s.unreleased} commit{s.unreleased === 1 ? '' : 's'} since
            </span>
          </div>
        </div>

        {!s.connected ? (
          <ConnectRow appId={appId} gh={gh} />
        ) : (
          <>
            <div className="flex flex-col gap-1.5" data-testid="gh-branches">
              <span className="text-2xs font-semibold uppercase tracking-[0.6px] text-ink-3">Branches</span>
              {s.branches.map((b) => (
                <div key={b.name} className="flex min-w-0 items-center gap-2 text-sm">
                  <span className="w-[86px] shrink-0">
                    <EnvBadge kind={b.kind} />
                  </span>
                  <span
                    className="min-w-0 flex-1 truncate font-mono text-ink"
                    title={b.remote !== b.name ? `pushed as ${b.remote}` : undefined}
                  >
                    {b.name}
                  </span>
                  <span className="shrink-0 font-mono text-xs text-ink-3">
                    {b.tracked ? `↑${b.ahead} ↓${b.behind}` : 'local'}
                  </span>
                </div>
              ))}
            </div>

            <div className="flex flex-col gap-1.5" data-testid="gh-pr-list">
              <span className="text-2xs font-semibold uppercase tracking-[0.6px] text-ink-3">
                Open pull requests{' '}
                {s.prError && <span className="normal-case tracking-normal text-dev">· {s.prError}</span>}
              </span>
              {s.prs.length === 0 ? (
                <span className="text-xs text-ink-3">None open.</span>
              ) : (
                s.prs.map((p) => (
                  <button
                    key={p.number}
                    type="button"
                    onClick={() => gh.open.mutate({ url: p.url })}
                    className="flex min-w-0 items-center gap-2 text-left text-sm text-ink hover:text-plan"
                  >
                    <Checks checks={p.checks} />
                    <span className="shrink-0 font-mono text-xs text-ink-3">#{p.number}</span>
                    <span className="min-w-0 flex-1 truncate">{p.title}</span>
                    <span className="shrink-0 font-mono text-2xs text-ink-3">
                      {p.head} → {p.base}
                    </span>
                  </button>
                ))
              )}
            </div>

            <div className="flex flex-wrap gap-2">
              <Button disabled={gh.push.isPending || s.held} onClick={() => gh.push.mutate({ appId })}>
                <Upload size={13} />
                Push now
              </Button>
              <Button
                disabled={gh.openPr.isPending || s.held || !!rel}
                onClick={() => gh.openPr.mutate({ appId })}
                title="release/x.y.z → main with the version bump and CHANGELOG.md"
              >
                {gh.openPr.isPending ? (
                  <LoaderCircle size={13} className="animate-spin" />
                ) : (
                  <GitPullRequest size={13} />
                )}
                {rel ? `Release PR #${rel.number} open` : `Open release PR v${s.next.version}`}
              </Button>
              <Button
                kind="primary"
                disabled={!s.canRelease || gh.release.isPending || s.held}
                onClick={() => gh.release.mutate({ appId })}
                title={releaseWhy}
                data-testid="gh-release"
              >
                {gh.release.isPending ? <LoaderCircle size={13} className="animate-spin" /> : <Rocket size={13} />}
                Create release
              </Button>
            </div>
            <p className="m-0 text-2xs leading-4 text-ink-3">
              {s.model.production} changes only through the release pull request; Create release merges it on GitHub
              after G6, tags v{rel?.version ?? s.next.version} and merges it back into {s.model.development}. A
              pre-release until G7 is approved.
            </p>

            <div className="flex flex-col gap-1.5 border-t border-border pt-3" data-testid="gh-envs">
              <span className="text-2xs font-semibold uppercase tracking-[0.6px] text-ink-3">Environments</span>
              {s.environments.map((e) => (
                <div key={e.name} className="flex min-w-0 items-center gap-2 text-xs text-ink-2">
                  <EnvBadge kind={e.name === 'production' ? 'production' : 'development'} />
                  <span className="font-mono">{e.branch}</span>
                  <span className="font-mono text-ink-3">{e.envFile}</span>
                  <span className="min-w-0 flex-1 truncate text-ink-3" title={e.backend}>
                    {e.backend}
                  </span>
                </div>
              ))}
              <div className="flex flex-wrap gap-2 pt-1">
                <Button onClick={() => envs.mutate({ appId, copySecrets: false })} disabled={envs.isPending || s.held}>
                  GitHub environments
                </Button>
                <Button
                  onClick={() => setSecrets(true)}
                  disabled={envs.isPending || s.held || s.envKeys.length === 0}
                  title={s.envKeys.length ? s.envKeys.join(', ') : 'List the keys in .env.example first'}
                >
                  Copy secrets to GitHub
                </Button>
                <Button kind="ghost" onClick={() => envProd.mutate({ appId })} disabled={envProd.isPending}>
                  Write .env.production
                </Button>
              </div>
            </div>

            {((s.repo?.releases.length ?? 0) > 0 || (log.data?.length ?? 0) > 0) && (
              <div className="flex flex-col gap-1.5 border-t border-border pt-3" data-testid="gh-activity">
                <span className="text-2xs font-semibold uppercase tracking-[0.6px] text-ink-3">Activity</span>
                {s.repo?.releases.slice(0, 3).map((r) => (
                  <div key={r.tag} className="flex items-center gap-2 text-xs text-ink-2">
                    <Rocket size={12} className="shrink-0 text-ink-3" />
                    <span className="font-mono text-ink">{r.tag}</span>
                    {r.prerelease && <Tag>pre-release</Tag>}
                    <span className="text-ink-3">{ago(r.at)}</span>
                  </div>
                ))}
                {log.data
                  ?.filter((e) => e.type === 'command')
                  .slice(0, 4)
                  .map((e) => (
                    <div
                      key={e.seq}
                      className="flex min-w-0 items-center gap-2 text-2xs"
                      title={String(e.data.output ?? '')}
                    >
                      {e.data.ok ? (
                        <CircleCheck size={11} className="shrink-0 text-qa" />
                      ) : (
                        <CircleX size={11} className="shrink-0 text-dev" />
                      )}
                      <span className="min-w-0 flex-1 truncate font-mono text-ink-2">{String(e.data.command)}</span>
                      <span className="shrink-0 text-ink-3">{ago(e.at)}</span>
                    </div>
                  ))}
              </div>
            )}
          </>
        )}
      </div>
      <Modal
        open={secrets}
        onClose={() => setSecrets(false)}
        width={520}
        title="Copy production secrets to GitHub"
        sub="Sets GitHub Actions secrets in the production environment from your keychain. Values go to gh on stdin; they are never logged or committed."
        footer={
          <>
            <Button onClick={() => setSecrets(false)}>Cancel</Button>
            <Button kind="primary" disabled={envs.isPending} onClick={() => envs.mutate({ appId, copySecrets: true })}>
              Copy {s.envKeys.length} secret{s.envKeys.length === 1 ? '' : 's'}
            </Button>
          </>
        }
      >
        <div className="flex flex-wrap gap-1.5">
          {s.envKeys.map((k) => (
            <Tag key={k} className="font-mono">
              {k}
            </Tag>
          ))}
        </div>
      </Modal>
    </section>
  );
}

/** "Sign in with GitHub": runs `gh auth login --web` and shows the one-time code (like the harness sign-in). */
export function GitHubSignIn({
  label = 'Sign in with GitHub',
  kind = 'primary',
}: {
  label?: string;
  kind?: 'primary' | 'secondary';
}) {
  const trpc = useTRPC();
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  const start = useMutation(
    trpc.github.login.mutationOptions({ onSuccess: () => setOpen(true), onError: (e) => toast.error(e.message) }),
  );
  const cancel = useMutation(trpc.github.cancelLogin.mutationOptions());
  const go = useMutation(trpc.github.open.mutationOptions({ onError: (e) => toast.error(e.message) }));
  const state = useQuery({
    ...trpc.github.loginState.queryOptions(),
    enabled: open,
    refetchInterval: open ? 1500 : false,
  });
  const st = state.data;
  useEffect(() => {
    if (st?.state === 'done') {
      toast.success('Signed in to GitHub');
      setOpen(false);
      void qc.invalidateQueries({ queryKey: trpc.github.pathKey() });
    }
  }, [st?.state, qc, trpc]);
  return (
    <>
      <Button kind={kind} onClick={() => start.mutate()} disabled={start.isPending} data-testid="gh-signin">
        <GitBranch size={13} />
        {label}
      </Button>
      <Modal
        open={open}
        onClose={() => {
          cancel.mutate();
          setOpen(false);
        }}
        width={520}
        title="Sign in with GitHub"
        sub="Runs gh auth login --web. Copy the code, open GitHub, paste it and authorize. Shipwright stores no token: gh keeps the login."
        footer={
          <Button
            onClick={() => {
              cancel.mutate();
              setOpen(false);
            }}
          >
            Cancel
          </Button>
        }
      >
        <div className="flex flex-col items-start gap-3" data-testid="gh-signin-dialog">
          {st?.code ? (
            <div
              className="rounded-lg border border-border bg-sunken px-4 py-2 font-mono text-[22px] font-semibold tracking-[3px] text-ink"
              data-testid="gh-code"
            >
              {st.code}
            </div>
          ) : (
            <div className="flex items-center gap-2 text-sm text-ink-2">
              <LoaderCircle size={14} className="animate-spin" /> Waiting for the one-time code…
            </div>
          )}
          <div className="flex gap-2">
            <Button
              kind="primary"
              disabled={!st?.code}
              onClick={() => {
                if (st?.code) void navigator.clipboard?.writeText(st.code).catch(() => undefined);
                go.mutate({ url: st?.url ?? 'https://github.com/login/device' });
              }}
            >
              <ExternalLink size={13} />
              Copy code and open GitHub
            </Button>
          </div>
          <span className="text-xs text-ink-3">
            {st?.state === 'failed' ? 'Sign-in stopped. Try again.' : 'Waiting for you to authorize on github.com…'}
          </span>
          {st?.output && (
            <pre className="m-0 max-h-32 w-full overflow-auto rounded-md bg-sunken p-2 font-mono text-2xs text-ink-3">
              {st.output}
            </pre>
          )}
        </div>
      </Modal>
    </>
  );
}
