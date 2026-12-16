import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { CircleCheck, CircleX, GitBranch, RefreshCw } from 'lucide-react';
import { useEffect, useState } from 'react';
import { toast } from 'sonner';
import { Button, Field, IconBtn, inputCls, Panel, PanelHeader, Select, Switch, Tag } from '../../components/ui';
import { cx } from '../../lib/format';
import { useTRPC } from '../../lib/trpc';
import { EnvBadge, GitHubSignIn } from '../app/workspace/GitHubPanel';
import { ago } from '../app/workspace/model';
import { PlatformsCard } from './Platforms';

type BranchKey = 'production' | 'development' | 'feature' | 'release' | 'hotfix';
const BRANCH_ROWS: { key: BranchKey; label: string; kind: string; hint: string }[] = [
  {
    key: 'production',
    label: 'Production branch',
    kind: 'production',
    hint: 'Changes only through a merged pull request or the release step.',
  },
  {
    key: 'development',
    label: 'Development branch',
    kind: 'development',
    hint: 'Modules merge here; pushed after each merge.',
  },
  {
    key: 'feature',
    label: 'Feature prefix',
    kind: 'feature',
    hint: 'One branch per module (module/<m> is pushed as this).',
  },
  {
    key: 'release',
    label: 'Release prefix',
    kind: 'release',
    hint: 'release/x.y.z: the release pull request into production.',
  },
  { key: 'hotfix', label: 'Hotfix prefix', kind: 'hotfix', hint: 'Urgent fixes to production.' },
];

/** Settings › Source control: the gh login, the owner and visibility of new repos, automatic repos, branch model. */
export function SourceControl() {
  const trpc = useTRPC();
  const qc = useQueryClient();
  const auth = useQuery(trpc.github.auth.queryOptions({ fresh: false }));
  const settings = useQuery(trpc.github.settings.queryOptions());
  const log = useQuery({ ...trpc.github.log.queryOptions({ appId: null, limit: 30 }), refetchInterval: 20_000 });
  const { data: apps = [] } = useQuery(trpc.apps.list.queryOptions());
  const invalidate = () => void qc.invalidateQueries({ queryKey: trpc.github.pathKey() });
  const recheck = useMutation({
    mutationFn: () => qc.fetchQuery(trpc.github.auth.queryOptions({ fresh: true })),
    onSuccess: invalidate,
  });
  const save = useMutation(
    trpc.github.setSettings.mutationOptions({
      onSuccess: () => {
        toast.success('Saved');
        invalidate();
      },
      onError: (e) => toast.error(e.message),
    }),
  );
  const confirm = useMutation(
    trpc.github.confirmOwner.mutationOptions({
      onSuccess: (s) => {
        toast.success(`New apps get a repo under ${s.owner}`);
        invalidate();
      },
      onError: (e) => toast.error(e.message),
    }),
  );
  const a = auth.data;
  const s = settings.data;
  const owners = a?.signedIn ? [a.login ?? '', ...a.orgs].filter(Boolean) : [];
  const owner = s?.owner || a?.login || '';
  const [pattern, setPattern] = useState('');
  const [branches, setBranches] = useState<Record<BranchKey, string> | null>(null);
  useEffect(() => {
    if (s) {
      setPattern(s.namePattern);
      setBranches(s.branches);
    }
  }, [s]);
  const appName = (id: string | null) => apps.find((x) => x.id === id)?.name ?? '';
  const preview = (pattern || '{slug}')
    .replace('{slug}', 'splitnest')
    .replace('{name}', 'split-nest')
    .replace('{id}', '9f2b');

  return (
    <div className="flex min-w-0 flex-col gap-5" data-testid="source-control">
      <div className="flex flex-col gap-1">
        <h1 className="m-0 text-[22px] font-semibold tracking-[-0.3px] text-ink">Source control</h1>
        <p className="m-0 max-w-[720px] text-sm text-ink-2">
          Every app gets a GitHub repo with <span className="font-mono">main</span> as production and{' '}
          <span className="font-mono">develop</span> as development. Shipwright uses the GitHub CLI login on this
          machine and stores no token. Everything that leaves the machine is logged below with the exact command.
        </p>
      </div>

      <Panel>
        <PanelHeader
          title="GitHub account"
          divider
          actions={
            <IconBtn label="Check again" onClick={() => recheck.mutate()} disabled={recheck.isPending}>
              <RefreshCw size={13} className={cx(recheck.isPending && 'animate-spin')} />
            </IconBtn>
          }
        />
        <div className="flex flex-wrap items-center gap-4 px-[18px] py-4" data-testid="gh-account">
          <div className="flex size-10 shrink-0 items-center justify-center rounded-lg bg-sunken">
            <GitBranch size={18} className="text-ink-2" />
          </div>
          <div className="flex min-w-[240px] flex-1 flex-col gap-0.5">
            {!a ? (
              <span className="text-sm text-ink-3">Checking gh auth status…</span>
            ) : a.signedIn ? (
              <>
                <span className="flex items-center gap-1.5 text-md font-semibold text-ink">
                  <CircleCheck size={15} className="text-qa" /> Signed in as {a.login}
                  {a.name && <span className="font-normal text-ink-3">({a.name})</span>}
                </span>
                <span className="text-xs text-ink-3">
                  gh login on this machine{a.orgs.length ? ` · organisations: ${a.orgs.join(', ')}` : ''}
                </span>
              </>
            ) : (
              <>
                <span className="flex items-center gap-1.5 text-md font-semibold text-ink">
                  <CircleX size={15} className="text-dev" />{' '}
                  {a.installed ? 'Not signed in' : 'GitHub CLI not installed'}
                </span>
                <span className="text-xs text-ink-3">
                  {a.installed
                    ? 'Sign in once; every app uses the same login.'
                    : 'Install gh (cli.github.com), then sign in.'}
                </span>
              </>
            )}
          </div>
          {a?.installed && !a.signedIn && <GitHubSignIn />}
        </div>
      </Panel>

      {s && (
        <Panel>
          <PanelHeader title="New repos" divider />
          <div className="flex flex-col gap-4 px-[18px] py-4">
            {a?.signedIn && !s.ownerConfirmed && (
              <div
                className="flex flex-wrap items-center gap-3 rounded-lg border border-plan/40 bg-plan-soft px-3.5 py-2.5"
                data-testid="gh-confirm"
              >
                <span className="min-w-[240px] flex-1 text-sm text-ink">
                  Confirm the owner once and every new app gets its repo automatically under <b>{owner}</b>.
                </span>
                <Button kind="primary" disabled={!owner || confirm.isPending} onClick={() => confirm.mutate({ owner })}>
                  Use {owner}
                </Button>
              </div>
            )}
            <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
              <Field label="Owner" hint="Your account or an organisation">
                <Select
                  value={owner}
                  disabled={!owners.length}
                  onValue={(v) => save.mutate({ owner: v })}
                  data-testid="gh-owner"
                >
                  {(owners.length ? owners : [owner || '—']).map((o) => (
                    <option key={o} value={o}>
                      {o}
                    </option>
                  ))}
                </Select>
              </Field>
              <Field label="Visibility" hint="Private by default">
                <Select
                  value={s.visibility}
                  onValue={(v) => save.mutate({ visibility: v as 'private' | 'public' | 'internal' })}
                >
                  <option value="private">Private</option>
                  <option value="internal">Internal (organisations)</option>
                  <option value="public">Public</option>
                </Select>
              </Field>
              <Field label="Repo name" hint={`{slug}, {name}, {id} · e.g. ${preview}`}>
                <input
                  className={inputCls}
                  value={pattern}
                  onChange={(e) => setPattern(e.target.value)}
                  onBlur={() => pattern && pattern !== s.namePattern && save.mutate({ namePattern: pattern })}
                />
              </Field>
            </div>
            <Toggle
              label="Create a repo for every new app automatically"
              hint={
                s.ownerConfirmed
                  ? 'Held apps are always skipped. Existing apps: Connect to GitHub in their Workspace.'
                  : 'Starts once you confirm the owner above.'
              }
              checked={s.autoCreate && s.ownerConfirmed}
              disabled={!s.ownerConfirmed}
              onChange={(v) => save.mutate({ autoCreate: v })}
            />
          </div>
        </Panel>
      )}

      {s && branches && (
        <Panel>
          <PanelHeader title="Branches, merges and pushes" divider />
          <div className="flex flex-col gap-4 px-[18px] py-4">
            <div className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-3">
              {BRANCH_ROWS.map((r) => (
                <Field
                  key={r.key}
                  label={r.label}
                  hint={
                    <span className="flex items-center gap-1.5">
                      <EnvBadge kind={r.kind} /> {r.hint}
                    </span>
                  }
                >
                  <input
                    className={cx(inputCls, 'font-mono')}
                    value={branches[r.key]}
                    onChange={(e) => setBranches({ ...branches, [r.key]: e.target.value })}
                    onBlur={() =>
                      branches[r.key] !== s.branches[r.key] && save.mutate({ branches: { [r.key]: branches[r.key] } })
                    }
                  />
                </Field>
              ))}
            </div>
            <Toggle
              label="Protect production and development"
              hint="Branch protection (no force pushes, no deletion; production needs a pull request). Free private repos do not allow it: shown as unavailable."
              checked={s.protect}
              onChange={(v) => save.mutate({ protect: v })}
            />
            <Toggle
              label="Push development after each module merge"
              hint="The secrets scan runs before every push; a hit blocks it and tells you where."
              checked={s.autoPush}
              onChange={(v) => save.mutate({ autoPush: v })}
            />
            <Toggle
              label="Module pull requests"
              hint="Also push feature/<module> and open a pull request into development for each module (a history of what each module changed)."
              checked={s.modulePrs}
              onChange={(v) => save.mutate({ modulePrs: v })}
            />
            <p className="m-0 text-xs leading-4 text-ink-3">
              Commits are conventional (feat, fix, docs, chore, test) with your git identity and a Co-Authored-By:
              Shipwright &lt;role&gt; trailer. At G6 Shipwright opens the release pull request (release/x.y.z →
              production) with the version bump and CHANGELOG.md; Create release merges it on GitHub, tags vX.Y.Z and
              merges it back. There is no force push.
            </p>
          </div>
        </Panel>
      )}

      <PlatformsCard />

      <Panel>
        <PanelHeader title="Command log" count={log.data?.length ?? 0} sub="what left this machine" divider />
        <div className="flex flex-col py-1" data-testid="gh-log">
          {(log.data ?? []).length === 0 ? (
            <p className="m-0 px-[18px] py-4 text-sm text-ink-3">
              Nothing yet: no repo was created and nothing was pushed.
            </p>
          ) : (
            log.data?.map((e) => (
              <div
                key={e.seq}
                className="flex min-w-0 items-center gap-2.5 px-[18px] py-1.5 text-sm"
                title={String(e.data.output ?? '')}
              >
                {e.type === 'command' ? (
                  e.data.ok ? (
                    <CircleCheck size={13} className="shrink-0 text-qa" />
                  ) : (
                    <CircleX size={13} className="shrink-0 text-dev" />
                  )
                ) : (
                  <Tag>{e.type}</Tag>
                )}
                {e.appId && <span className="w-[110px] shrink-0 truncate text-xs text-ink-2">{appName(e.appId)}</span>}
                <span className="min-w-0 flex-1 truncate font-mono text-xs text-ink">
                  {e.type === 'command'
                    ? String(e.data.command)
                    : e.type === 'blocked'
                      ? `push of ${String(e.data.branch)} blocked by the secrets scan`
                      : e.type === 'push'
                        ? `pushed ${String(e.data.branch)}`
                        : JSON.stringify(e.data).slice(0, 140)}
                </span>
                <span className="shrink-0 text-xs text-ink-3">{ago(e.at)}</span>
              </div>
            ))
          )}
        </div>
      </Panel>
    </div>
  );
}

function Toggle({
  label,
  hint,
  checked,
  disabled,
  onChange,
}: {
  label: string;
  hint: string;
  checked: boolean;
  disabled?: boolean;
  onChange: (v: boolean) => void;
}) {
  return (
    <div className={cx('flex items-start gap-3', disabled && 'opacity-60')}>
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="text-sm font-medium text-ink">{label}</span>
        <span className="text-xs text-ink-3">{hint}</span>
      </div>
      <Switch checked={checked} label={label} onChange={(v) => !disabled && onChange(v)} />
    </div>
  );
}
