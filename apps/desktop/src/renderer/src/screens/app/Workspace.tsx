import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useNavigate, useParams, useSearch } from '@tanstack/react-router';
import { useSubscription } from '@trpc/tanstack-react-query';
import { FolderOpen, Loader2, Radio } from 'lucide-react';
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { toast } from 'sonner';
import { AppHeader, useApp } from '../../components/AppHeader';
import { Button, Empty, Panel } from '../../components/ui';
import { cx } from '../../lib/format';
import { useTRPC } from '../../lib/trpc';
import { Database } from './backend/Database';
import { DB_BACKENDS, servicesLabel, type WorkspaceView } from './backend/model';
import { Services } from './backend/Services';
import { tilde } from './graph/model';
import { Explorer } from './workspace/Explorer';
import { Keys } from './workspace/Keys';
import { ago, tabKey, useWorkspaceState } from './workspace/model';
import { RepoRail } from './workspace/RepoRail';
import { System } from './workspace/System';
import { Viewer } from './workspace/Viewer';

/**
 * /apps/$appId/workspace: the app's code, read-only. The app folder (`main`) and every module worktree, a lazy file
 * tree with git status, tabs with highlighted code and diffs, the branch's history and the sessions that touched a
 * file. It refreshes as agents write. `?file=<path>&root=<module|main>` opens a file (links from a session's files).
 * `?view=database` shows the schema as an ER diagram, `?view=services` the backend's local and remote services.
 */
export function Workspace() {
  const { appId } = useParams({ strict: false }) as { appId: string };
  // Tabs and the explorer's root are per app: a new app starts from its own saved state.
  return <WorkspaceScreen key={appId} appId={appId} />;
}

function WorkspaceScreen({ appId }: { appId: string }) {
  const search = useSearch({ strict: false }) as { file?: string; root?: string; view?: WorkspaceView };
  const view: WorkspaceView = search.file ? 'code' : (search.view ?? 'code');
  const navigate = useNavigate();
  const trpc = useTRPC();
  const qc = useQueryClient();
  const { app } = useApp(appId);
  const backend = useQuery(trpc.backend.overview.queryOptions({ appId }));
  const readiness = useQuery({ ...trpc.readiness.state.queryOptions({ appId }), refetchInterval: 30_000 });
  const adminHas = useQuery(trpc.adminConfig.has.queryOptions({ appId }));
  // The backend's tabs follow the owner's answer: none while the backend question is open.
  const backendQ = readiness.data?.decisions.find((d) => d.id === 'backend');
  const decided = !backendQ || !!backendQ.answer;
  const be = decided ? (backend.data?.backend ?? null) : null;
  const roots = useQuery({ ...trpc.workspace.roots.queryOptions({ appId }), refetchInterval: 15_000 });
  const pipeline = useQuery({ ...trpc.pipeline.view.queryOptions({ appId }), refetchInterval: 15_000 });
  const lanes = pipeline.data?.phases.find((p) => p.id === 'P5')?.lanes ?? [];
  const ws = useWorkspaceState(appId);
  const [reveal, setReveal] = useState<{ path: string; n: number } | null>(null);
  const [updatedAt, setUpdatedAt] = useState<number | null>(null);

  const list = roots.data?.roots ?? [];
  // A merged module's worktree is removed: fall back to the app folder.
  const root = list.length && !list.some((r) => r.id === ws.root) ? 'main' : ws.root;
  const rootInfo = list.find((r) => r.id === root) ?? null;

  const openFile = useCallback(
    (r: string, path: string) => {
      ws.open({ kind: 'file', root: r, path });
      ws.setRoot(r);
      setReveal((v) => ({ path, n: (v?.n ?? 0) + 1 }));
    },
    [ws.open, ws.setRoot],
  );

  // Deep link: open the file, then drop the search so the same link works again.
  useEffect(() => {
    if (!search.file) return;
    openFile(search.root || 'main', search.file.replace(/^\/+/, ''));
    void navigate({ to: '/apps/$appId/workspace', params: { appId }, search: {}, replace: true });
  }, [search.file, search.root, appId, navigate, openFile]);

  // Live: the tree, status, open file and history refresh while agents write.
  useSubscription(
    trpc.workspace.onChange.subscriptionOptions(
      { appId, root },
      {
        enabled: !!rootInfo,
        onData: () => {
          void qc.invalidateQueries({ queryKey: trpc.workspace.pathKey() });
          setUpdatedAt(Date.now());
        },
      },
    ),
  );

  const openFolder = useMutation(
    trpc.workspace.open.mutationOptions({
      onError: (e) => toast.error("Couldn't open the folder", { description: e.message }),
    }),
  );
  const fill = useFillHeight(!!roots.data?.exists);
  const active = ws.active;
  const where = rootInfo?.module
    ? `${rootInfo.rel}/ · ${rootInfo.branch ?? ''}`
    : `${tilde(app?.path ?? roots.data?.path ?? '')}/ · ${rootInfo?.branch ?? 'no git yet'}`;

  return (
    <div className="flex flex-col gap-6">
      <AppHeader
        appId={appId}
        tab="workspace"
        sub={`Code and worktrees, read-only · ${where}`}
        below={
          <ViewSwitch
            view={view}
            database={!!be && DB_BACKENDS.includes(be)}
            services={be && be !== 'existing' ? servicesLabel(be) : null}
            pending={!decided}
            onView={(v) =>
              void navigate({
                to: '/apps/$appId/workspace',
                params: { appId },
                search: v === 'code' ? {} : { view: v },
              })
            }
          />
        }
        actions={
          <>
            <LiveTag updatedAt={updatedAt} />
            <Button
              onClick={() => openFolder.mutate({ appId, root })}
              disabled={!rootInfo || openFolder.isPending}
              title="Open this folder in your file manager"
            >
              <FolderOpen size={13} /> Open folder
            </Button>
          </>
        }
      />
      {view === 'keys' ? (
        <Keys appId={appId} />
      ) : view === 'system' ? (
        <System appId={appId} admin={!!adminHas.data?.show} />
      ) : view !== 'code' && !decided ? (
        <Panel>
          <div className="flex flex-col gap-1 p-6 text-sm text-ink-2">
            <span className="font-medium text-ink">The backend isn't chosen yet</span>
            Answer the backend question in the Pipeline (or Keys and secrets). Its database and its own tab (Supabase,
            Firebase or Docker) appear here once you pick it.
          </div>
        </Panel>
      ) : view !== 'code' ? (
        backend.data ? (
          view === 'database' ? (
            <Database appId={appId} overview={backend.data} />
          ) : (
            <Services appId={appId} overview={backend.data} />
          )
        ) : (
          <Panel>
            <div className="flex h-[420px] items-center justify-center gap-2 text-sm text-ink-3">
              <Loader2 size={14} className="animate-spin" /> Reading the backend…
            </div>
          </Panel>
        )
      ) : roots.isPending ? (
        <Panel>
          <div className="flex h-[420px] items-center justify-center gap-2 text-sm text-ink-3">
            <Loader2 size={14} className="animate-spin" /> Reading the workspace…
          </div>
        </Panel>
      ) : roots.isError ? (
        <Panel>
          <Empty title="Couldn't read this app's folder" body={roots.error.message} />
        </Panel>
      ) : !roots.data.exists ? (
        <Panel>
          <Empty
            title="The app folder is missing"
            body={
              <>
                <span className="font-mono">{tilde(roots.data.path)}</span> isn't on this machine any more.
              </>
            }
          />
        </Panel>
      ) : (
        <div
          ref={fill.ref}
          className="flex w-full flex-col gap-4 lg:flex-row lg:items-stretch"
          style={{ height: fill.h ?? undefined }}
        >
          <Explorer
            appId={appId}
            roots={list}
            lanes={lanes}
            root={root}
            onRoot={ws.setRoot}
            selected={active?.kind === 'file' && active.root === root ? active.path : null}
            reveal={reveal}
            onOpen={(p) => openFile(root, p)}
          />
          <Viewer
            appId={appId}
            tabs={ws.tabs}
            active={active}
            roots={list}
            hasCode={roots.data.hasCode}
            onActivate={(k) => {
              ws.activate(k);
              const t = ws.tabs.find((x) => tabKey(x) === k);
              if (t && list.some((r) => r.id === t.root)) ws.setRoot(t.root);
            }}
            onClose={ws.close}
            onOpenFile={openFile}
          />
          <RepoRail
            appId={appId}
            root={root}
            rootInfo={rootInfo}
            mainBranch={list[0]?.branch ?? null}
            file={active?.kind === 'file' ? { root: active.root, path: active.path } : null}
            activeCommit={active?.kind === 'commit' && active.root === root ? active.hash : null}
            onCommit={(hash, subject) => ws.open({ kind: 'commit', root, hash, subject })}
          />
        </div>
      )}
    </div>
  );
}

/** Code · Database · Services (named after the backend: Supabase, Firebase, Docker). */
function ViewSwitch({
  view,
  database,
  services,
  pending,
  onView,
}: {
  view: WorkspaceView;
  /** The chosen backend has a database to draw. */
  database: boolean;
  /** The backend's own tab (Supabase, Firebase, Docker), or null when it has none or isn't chosen. */
  services: string | null;
  pending: boolean;
  onView: (v: WorkspaceView) => void;
}) {
  const items: { id: WorkspaceView; label: string }[] = [
    { id: 'code', label: 'Code' },
    { id: 'system', label: 'System' },
    ...(database ? [{ id: 'database' as const, label: 'Database' }] : []),
    ...(services ? [{ id: 'services' as const, label: services }] : []),
    { id: 'keys', label: 'Keys and secrets' },
  ];
  return (
    <div
      role="tablist"
      aria-label="Workspace view"
      className="flex w-fit gap-0.5 rounded-lg bg-sunken p-0.5"
      data-testid="ws-views"
    >
      {items.map((i) => (
        <button
          key={i.id}
          type="button"
          role="tab"
          aria-selected={view === i.id}
          onClick={() => onView(i.id)}
          className={cx(
            'rounded-md px-3 py-1 text-sm font-medium transition-colors',
            view === i.id ? 'bg-surface text-ink shadow-sm' : 'text-ink-2 hover:text-ink',
          )}
        >
          {i.label}
          {i.id === 'keys' && pending && (
            <span
              className="ml-1.5 inline-block size-1.5 rounded-full bg-research align-middle"
              title="The backend is not chosen yet"
            />
          )}
        </button>
      ))}
    </div>
  );
}

function LiveTag({ updatedAt }: { updatedAt: number | null }) {
  const [, tick] = useState(0);
  useEffect(() => {
    const id = setInterval(() => tick((n) => n + 1), 15_000);
    return () => clearInterval(id);
  }, []);
  return (
    <span
      className="flex items-center gap-1.5 rounded-full bg-qa-soft px-2 py-0.5 text-xs font-medium text-qa"
      title="Files refresh as they change on disk"
      data-testid="ws-live"
    >
      <Radio size={12} />
      {updatedAt ? `Updated ${ago(new Date(updatedAt).toISOString())}` : 'Live'}
    </span>
  );
}

/** Height that fills the window under the header, so each column scrolls on its own and the page doesn't. */
function useFillHeight(ready: boolean) {
  const ref = useRef<HTMLDivElement>(null);
  const [h, setH] = useState<number | null>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: the columns mount once the roots have loaded
  useLayoutEffect(() => {
    const el = ref.current;
    const main = el?.closest('main');
    if (!el || !main) return;
    const measure = () => {
      const top = el.getBoundingClientRect().top + main.scrollTop - main.getBoundingClientRect().top;
      const pad = Number.parseFloat(getComputedStyle(main).paddingBottom) || 0;
      setH(Math.max(520, Math.floor(main.clientHeight - top - pad)));
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(main);
    window.addEventListener('resize', measure);
    return () => {
      ro.disconnect();
      window.removeEventListener('resize', measure);
    };
  }, [ready]);
  return { ref, h };
}
