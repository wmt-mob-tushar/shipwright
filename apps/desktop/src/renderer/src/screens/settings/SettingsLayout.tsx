import { Link, Outlet, useRouterState } from '@tanstack/react-router';
import {
  Bell,
  Cpu,
  Gauge,
  GitBranch,
  KeyRound,
  type LucideIcon,
  Network,
  Plug,
  Route,
  Server,
  Users,
  Wallet,
} from 'lucide-react';
import { cx } from '../../lib/format';
import { type ThemePreference, useTheme } from '../../lib/theme';
import { RunSetupAgain } from './RunSetupAgain';

const ITEMS: { to?: string; label: string; icon: LucideIcon }[] = [
  { to: '/settings/models', label: 'Models and routing', icon: Cpu },
  { to: '/settings/routing', label: 'Auto routing', icon: Route },
  { to: '/settings/harnesses', label: 'Harnesses', icon: Gauge },
  { to: '/settings/providers', label: 'Providers', icon: Server },
  { to: '/settings/connections', label: 'Connections', icon: Plug },
  { to: '/settings/source-control', label: 'Source control', icon: GitBranch },
  { to: '/settings/budgets', label: 'Budgets', icon: Wallet },
  { to: '/settings/crew', label: 'Team agent files', icon: Users },
  { to: '/settings/keychain', label: 'Keychain', icon: KeyRound },
  { to: '/settings/notifications', label: 'Notifications', icon: Bell },
  { label: 'Sessions and keys', icon: Network },
];

const itemCls =
  'flex shrink-0 items-center gap-[10px] whitespace-nowrap rounded-lg border px-[9px] py-[6px] text-md no-underline lg:w-full';

/** Appearance: Dark (default) / Light / System, saved on this machine and applied before the first paint. */
function Appearance() {
  const { preference, setPreference } = useTheme();
  const options: { id: ThemePreference; label: string }[] = [
    { id: 'dark', label: 'Dark' },
    { id: 'light', label: 'Light' },
    { id: 'system', label: 'System' },
  ];
  return (
    <div className="flex shrink-0 items-center gap-2 pl-2 lg:mt-4 lg:flex-col lg:items-stretch lg:gap-1.5 lg:border-t lg:border-border lg:pt-4 lg:pl-0">
      <span id="appearance-label" className="px-[9px] text-2xs font-semibold uppercase tracking-[0.6px] text-ink-3">
        Appearance
      </span>
      <div role="radiogroup" aria-labelledby="appearance-label" className="flex gap-px rounded-lg bg-sunken p-[2px]">
        {options.map((o) => (
          <button
            key={o.id}
            type="button"
            role="radio"
            aria-checked={preference === o.id}
            onClick={() => setPreference(o.id)}
            className={cx(
              'flex-1 rounded-md px-2.5 py-1 text-sm font-medium whitespace-nowrap',
              preference === o.id
                ? 'border border-border bg-surface text-ink'
                : 'border border-transparent text-ink-2 hover:text-ink',
            )}
          >
            {o.label}
          </button>
        ))}
      </div>
    </div>
  );
}

export function SettingsLayout() {
  const path = useRouterState({ select: (s) => s.location.pathname });
  return (
    <div className="flex flex-col gap-5 lg:flex-row lg:items-start lg:gap-7">
      <nav
        aria-label="Settings"
        className="sticky -top-6 z-20 -mx-4 -mt-6 flex gap-0.5 overflow-x-auto bg-bg px-4 pt-6 pb-2 lg:top-0 lg:mx-0 lg:mt-0 lg:max-h-[calc(100vh_-_56px_-_48px)] lg:w-[200px] lg:shrink-0 lg:flex-col lg:self-start lg:overflow-y-auto lg:bg-transparent lg:px-0 lg:pt-0 lg:pb-0"
      >
        {ITEMS.map(({ to, label, icon: Icon }) => {
          if (!to)
            return (
              <span
                key={label}
                className={cx(itemCls, 'cursor-default border-transparent font-medium text-ink-3')}
                title="Coming soon"
                aria-disabled="true"
              >
                <Icon size={15} strokeWidth={1.75} className="shrink-0" />
                <span className="truncate">{label}</span>
                <span className="ml-auto pl-1 text-2xs font-normal text-ink-3/80">soon</span>
              </span>
            );
          const active =
            path === to ||
            path.startsWith(`${to}/`) ||
            (to === '/settings/harnesses' && path.startsWith('/settings/accounts'));
          return (
            <Link
              key={label}
              to={to}
              className={cx(
                itemCls,
                active
                  ? 'border-border bg-surface font-semibold text-ink'
                  : 'border-transparent font-medium text-ink-2 hover:bg-surface/60 hover:text-ink',
              )}
            >
              <Icon size={15} strokeWidth={1.75} className={cx('shrink-0', active ? 'text-ink' : 'text-ink-2')} />
              <span className="truncate">{label}</span>
            </Link>
          );
        })}
        <Appearance />
        <RunSetupAgain />
      </nav>
      <div className="flex min-w-0 flex-1 flex-col gap-5">
        <Outlet />
      </div>
    </div>
  );
}
