import { useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { MessageCircle } from 'lucide-react';
import type { ReactNode } from 'react';
import { cx } from '../lib/format';
import { openRivet } from '../lib/rivet';
import { appTone } from '../lib/theme';
import { useTRPC } from '../lib/trpc';
import { AppMenu } from './RemoveApp';
import { StickyHeader } from './StickyHeader';

/**
 * Per-app tabs from the design (22 Pipeline, 24 Documents, 25 Graph, 26 Memory, 32 Releases, 33 Store, 34 Marketing)
 * plus Design (P4 screens) and Workspace (the code and module worktrees, the design's Build tab).
 */
const TABS: { key: string; label: string; to?: string; soon?: string }[] = [
  { key: 'pipeline', label: 'Pipeline', to: '/apps/$appId' },
  { key: 'modules', label: 'Modules', to: '/apps/$appId/modules' },
  { key: 'documents', label: 'Documents', to: '/apps/$appId/docs' },
  { key: 'design', label: 'Design', to: '/apps/$appId/design' },
  { key: 'workspace', label: 'Workspace', to: '/apps/$appId/workspace' },
  { key: 'graph', label: 'Graph', to: '/apps/$appId/graph' },
  { key: 'memory', label: 'Memory', to: '/apps/$appId/memory' },
  { key: 'analytics', label: 'Analytics', to: '/apps/$appId/analytics' },
  // Shown only for apps that get an admin panel: the steps left while it is built, then the panel live.
  { key: 'admin', label: 'Admin', to: '/apps/$appId/admin' },
  { key: 'bugs', label: 'Bugs', to: '/apps/$appId/bugs' },
  { key: 'agents', label: 'Orchestrator', to: '/apps/$appId/agents' },
  { key: 'marketing', label: 'Marketing', to: '/apps/$appId/marketing' },
  { key: 'assets', label: 'Assets', to: '/apps/$appId/assets' },
  { key: 'store', label: 'Store', to: '/apps/$appId/store' },
  { key: 'tokens', label: 'Tokens', to: '/apps/$appId/agents/usage' },
  { key: 'releases', label: 'Releases', to: '/apps/$appId/releases' },
];

export function useApp(appId: string) {
  const trpc = useTRPC();
  const { data: apps = [], isLoading } = useQuery(trpc.apps.list.queryOptions());
  return { app: apps.find((a) => a.id === appId), isLoading };
}

/**
 * App identity row (40px tile, name, sub line, actions) and the per-app tab bar. `below` renders inside the same
 * sticky header, under the tabs (the Agents tab's sub-tabs), so a page never stacks two sticky headers.
 */
export function AppHeader({
  appId,
  tab,
  sub,
  tag,
  actions,
  below,
}: {
  appId: string;
  tab: string;
  sub: ReactNode;
  tag?: ReactNode;
  actions?: ReactNode;
  below?: ReactNode;
}) {
  const { app } = useApp(appId);
  const tone = appTone(app?.color);
  const trpc = useTRPC();
  const admin = useQuery({ ...trpc.adminConfig.has.queryOptions({ appId }), refetchInterval: 30_000 });
  const tabs = TABS.filter((t) => t.key !== 'admin' || admin.data?.show || tab === 'admin');
  return (
    <StickyHeader className="flex w-full flex-col gap-3.5">
      <div className="flex w-full flex-wrap items-center gap-3">
        <div
          className="flex size-10 shrink-0 items-center justify-center rounded-2xl"
          style={{ background: tone.soft }}
        >
          <span className="text-[18px] font-bold" style={{ color: tone.fg }}>
            {(app?.name ?? '?').slice(0, 1).toUpperCase()}
          </span>
        </div>
        <div className="flex min-w-0 flex-1 flex-col gap-[3px]">
          <div className="flex items-center gap-2">
            <h1 className="truncate text-[20px] font-semibold tracking-[-0.3px] text-ink">{app?.name ?? 'App'}</h1>
            {tag}
            {app && app.running > 0 && (
              <Link
                to="/apps/$appId/agents"
                params={{ appId: app.id }}
                className="flex shrink-0 items-center gap-1 rounded-full bg-qa-soft px-2 py-0.5 text-xs font-medium text-qa no-underline hover:brightness-95"
                title={`See the agents running on ${app.name}`}
              >
                <span className="size-1.5 animate-pulse rounded-full bg-qa motion-reduce:animate-none" />
                {app.running} running
              </Link>
            )}
          </div>
          <div className="truncate text-sm text-ink-3">{sub}</div>
        </div>
        <div className="flex shrink-0 flex-wrap items-center gap-2">
          {actions}
          {/* Ask Rivet about this app only (the slide-over, scoped to the app). */}
          <button
            type="button"
            onClick={() => openRivet({ appId })}
            className="inline-flex items-center gap-1.5 rounded-lg border border-border-strong bg-surface px-[11px] py-[5px] text-sm font-medium text-ink hover:bg-sunken"
            title={`Ask Rivet about ${app?.name ?? 'this app'}`}
          >
            <MessageCircle size={13} /> Ask Rivet
          </button>
          {app && <AppMenu appId={app.id} name={app.name} />}
        </div>
      </div>
      <nav className="flex w-full gap-[14px] overflow-x-auto min-[1400px]:gap-[22px] border-b border-border [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
        {tabs.map((t) =>
          t.to ? (
            <Link
              key={t.key}
              to={t.to}
              params={{ appId }}
              className={cx(
                'shrink-0 whitespace-nowrap pb-2.5 text-md',
                t.key === tab
                  ? '-mb-px border-b-2 border-ink font-semibold text-ink'
                  : 'font-medium text-ink-2 hover:text-ink',
              )}
            >
              {t.label}
            </Link>
          ) : (
            <span
              key={t.key}
              title={`Coming in ${t.soon}`}
              className="shrink-0 cursor-default whitespace-nowrap pb-2.5 text-md font-medium text-ink-3/60"
            >
              {t.label}
            </span>
          ),
        )}
      </nav>
      {below}
    </StickyHeader>
  );
}
