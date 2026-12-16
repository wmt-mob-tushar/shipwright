import { useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { GitBranch } from 'lucide-react';
import { Avatar, Tag } from '../../../components/ui';
import { cx } from '../../../lib/format';
import { useTRPC } from '../../../lib/trpc';
import { RepoGitHub } from './GitHubPanel';
import { ago, baseName, type WsRoot } from './model';

/** Right rail: the root's branch and last 15 commits, and the sessions that read or wrote the open file. */
export function RepoRail({
  appId,
  root,
  rootInfo,
  mainBranch,
  file,
  activeCommit,
  onCommit,
}: {
  appId: string;
  root: string;
  rootInfo: WsRoot | null;
  mainBranch: string | null;
  /** The open file, if the active tab is a file. */
  file: { root: string; path: string } | null;
  activeCommit: string | null;
  onCommit: (hash: string, subject: string) => void;
}) {
  const trpc = useTRPC();
  const log = useQuery({ ...trpc.workspace.log.queryOptions({ appId, root, n: 15 }), refetchInterval: 15_000 });
  const commits = log.data?.commits ?? [];
  return (
    <aside className="flex min-h-0 w-full shrink-0 flex-col gap-3 lg:w-[264px] 2xl:w-[312px]">
      <RepoGitHub appId={appId} />
      <section
        className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-xl border border-border bg-surface"
        data-testid="ws-commits"
      >
        <header className="flex flex-col gap-1.5 border-b border-border px-3.5 py-3">
          <div className="flex items-center justify-between gap-2">
            <h3 className="m-0 text-base font-semibold text-ink">Repository</h3>
            {rootInfo?.module && <Tag tone="plan">worktree</Tag>}
          </div>
          <div className="flex min-w-0 items-center gap-1.5">
            <GitBranch size={13} className="shrink-0 text-ink-2" />
            <span className="truncate font-mono text-sm text-ink" data-testid="ws-branch">
              {log.data?.branch ?? rootInfo?.branch ?? 'not a git repo'}
            </span>
          </div>
          {rootInfo && (rootInfo.ahead > 0 || rootInfo.changed > 0 || rootInfo.module) && (
            <div className="text-xs leading-4 text-ink-3">
              {[
                rootInfo.module &&
                  `${rootInfo.ahead} commit${rootInfo.ahead === 1 ? '' : 's'} ahead of ${mainBranch ?? 'main'}`,
                rootInfo.changed > 0 && `${rootInfo.changed} uncommitted file${rootInfo.changed === 1 ? '' : 's'}`,
              ]
                .filter(Boolean)
                .join(' · ')}
            </div>
          )}
        </header>
        <div className="min-h-0 flex-1 overflow-y-auto py-1">
          {log.isLoading ? (
            <div className="px-3.5 py-3 text-xs text-ink-3">Loading history…</div>
          ) : commits.length === 0 ? (
            <div className="px-3.5 py-6 text-center text-xs leading-4 text-ink-3">
              No commits yet. Shipwright commits each module's work in its worktree and merges it when review passes.
            </div>
          ) : (
            <ol className="m-0 flex list-none flex-col p-0">
              {commits.map((c) => {
                const on = c.hash === activeCommit;
                return (
                  <li key={c.hash}>
                    <button
                      type="button"
                      onClick={() => onCommit(c.hash, c.subject)}
                      title={c.subject}
                      data-testid="ws-commit-row"
                      className={cx(
                        'flex w-full items-start gap-2 px-3.5 py-1.5 text-left',
                        on ? 'bg-plan-soft' : 'hover:bg-bg',
                      )}
                    >
                      <span
                        className={cx(
                          'mt-[5px] size-2 shrink-0 rounded-full border-2',
                          c.branchOnly ? 'border-plan bg-plan' : 'border-border-strong bg-surface',
                          c.parents.length > 1 && 'rounded-xs',
                        )}
                        title={c.branchOnly ? 'Only on this branch' : undefined}
                      />
                      <span className="flex min-w-0 flex-1 flex-col gap-px">
                        <span className={cx('truncate text-sm', on ? 'font-medium text-plan' : 'text-ink')}>
                          {c.subject}
                        </span>
                        <span className="flex min-w-0 items-center gap-1.5 text-2xs text-ink-3">
                          <span className="font-mono text-ink-2">{c.short}</span>
                          <span className="truncate">{c.author}</span>
                          <span className="shrink-0" title={new Date(c.at).toLocaleString()}>
                            · {ago(c.at)}
                          </span>
                        </span>
                      </span>
                    </button>
                  </li>
                );
              })}
            </ol>
          )}
        </div>
      </section>
      <Touches appId={appId} file={file} />
    </aside>
  );
}

function Touches({ appId, file }: { appId: string; file: { root: string; path: string } | null }) {
  const trpc = useTRPC();
  const touches = useQuery({
    ...trpc.workspace.touches.queryOptions({ appId, root: file?.root ?? 'main', path: file?.path ?? '' }),
    enabled: !!file,
    refetchInterval: 20_000,
  });
  const { data: roles = [] } = useQuery(trpc.routing.roles.queryOptions());
  const roleOf = (id: string) => {
    const r = roles.find((x) => x.role === id);
    return { label: r?.label ?? id, team: r?.team ?? 'rivet' };
  };
  const rows = touches.data ?? [];
  return (
    <section
      className="flex max-h-[42%] shrink-0 flex-col overflow-hidden rounded-xl border border-border bg-surface"
      data-testid="ws-touches"
    >
      <header className="flex items-center justify-between gap-2 px-3.5 pb-1.5 pt-3">
        <h3 className="m-0 text-base font-semibold text-ink">Sessions on this file</h3>
        {rows.length > 0 && <span className="font-mono text-xs text-ink-3">{rows.length}</span>}
      </header>
      <div className="min-h-0 flex-1 overflow-y-auto px-2 pb-2.5">
        {!file ? (
          <p className="m-0 px-1.5 text-xs leading-4 text-ink-3">Open a file to see which sessions read or wrote it.</p>
        ) : touches.isLoading ? (
          <p className="m-0 px-1.5 text-xs text-ink-3">Loading…</p>
        ) : rows.length === 0 ? (
          <p className="m-0 px-1.5 text-xs leading-4 text-ink-3">
            No session has read or written <span className="font-mono">{baseName(file.path)}</span> yet.
          </p>
        ) : (
          rows.map((s) => {
            const r = roleOf(s.role);
            return (
              <Link
                key={s.id}
                to="/agents/sessions"
                search={{ id: s.id }}
                title={s.task ?? undefined}
                className="flex items-center gap-2 rounded-md px-1.5 py-1 hover:bg-bg"
              >
                <Avatar team={r.team} size={24} />
                <span className="flex min-w-0 flex-1 flex-col">
                  <span className="truncate text-sm text-ink">{r.label}</span>
                  <span className="truncate text-2xs text-ink-3">
                    {s.state} · {ago(s.lastEventAt)}
                  </span>
                </span>
                <span className={cx('shrink-0 text-xs', s.kind === 'wrote' ? 'font-medium text-plan' : 'text-ink-3')}>
                  {s.kind}
                </span>
              </Link>
            );
          })
        )}
      </div>
    </section>
  );
}
