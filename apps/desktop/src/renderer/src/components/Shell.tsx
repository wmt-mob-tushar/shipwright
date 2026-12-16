import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, Outlet, useNavigate, useRouterState } from '@tanstack/react-router';
import { Command } from 'cmdk';
import {
  Activity,
  Bell,
  Bot,
  Bug,
  ChartColumn,
  House,
  MessageCircle,
  Moon,
  Plus,
  Radar,
  Search,
  Settings,
  Smartphone,
  Store,
  Sun,
} from 'lucide-react';
import { type ReactNode, useEffect, useState } from 'react';
import { cx, fmtUsd } from '../lib/format';
import { openRivet, toggleRivet } from '../lib/rivet';
import { appTone, useTheme } from '../lib/theme';
import { useTRPC } from '../lib/trpc';
import { AgentText } from './AgentText';
import { BrandMark } from './BrandMark';
import { noteLink, useLiveNotifications, useOpenLink } from './LiveNotifications';
import { RivetPanel } from './RivetPanel';
import { StatusBar } from './StatusBar';
import { Avatar } from './ui';

/*
 * App frame from the Pencil design (13 Home and every screen after it):
 * 224px surface sidebar (brand, primary nav, apps, model lanes, account) and a 56px top bar
 * (page title + context line, 280px search, bell, New app). Under 1024px the sidebar folds to icons.
 */

type NavItem = {
  to: string;
  match: string;
  label: string;
  icon: ReactNode;
  meta?: 'needs' | 'radar' | 'live' | 'devices';
  /** Shown with a "temp" tag: a view that will go away. */
  temp?: boolean;
};
const NAV: NavItem[] = [
  { to: '/', match: '/', label: 'Home', icon: <House size={16} />, meta: 'needs' },
  { to: '/chat', match: '/chat', label: 'Ask Rivet', icon: <MessageCircle size={16} /> },
  { to: '/analytics', match: '/analytics', label: 'Analytics', icon: <ChartColumn size={16} /> },
  { to: '/radar', match: '/radar', label: 'Ideas radar', icon: <Radar size={16} />, meta: 'radar' },
  { to: '/agents', match: '/agents', label: 'Agents board', icon: <Bot size={16} />, meta: 'live' },
  { to: '/activity', match: '/activity', label: 'Activity', icon: <Activity size={16} /> },
  { to: '/devices', match: '/devices', label: 'Device lab', icon: <Smartphone size={16} />, meta: 'devices' },
  { to: '/marketplace', match: '/marketplace', label: 'Marketplace', icon: <Store size={16} /> },
  { to: '/settings/harnesses', match: '/settings', label: 'Settings', icon: <Settings size={16} /> },
  { to: '/dev', match: '/dev', label: 'Developer', icon: <Bug size={16} />, temp: true },
];

const LIVE = ['queued', 'starting', 'running', 'pausing'];

/** New app opens the Intake screen (11); adding an existing folder lives there too. */
function useNewApp() {
  const navigate = useNavigate();
  return () => navigate({ to: '/apps/new' });
}

function Lanes() {
  const trpc = useTRPC();
  const { data: accounts = [] } = useQuery({ ...trpc.accounts.list.queryOptions(), refetchInterval: 15_000 });
  const lane = (pred: (a: (typeof accounts)[number]) => boolean) => {
    const xs = accounts.filter(pred);
    const healthy = xs.some((a) => a.health === 'healthy');
    return { n: xs.length, healthy, cooling: xs.some((a) => a.health === 'cooling') };
  };
  const rows = [
    { label: 'Claude Code', meta: 'Lane 1', ...lane((a) => a.kind === 'claude_login') },
    { label: 'Codex CLI', meta: 'Lane 1', ...lane((a) => a.kind === 'codex_login') },
    // Lane 2: API keys Shipwright injects per session (anything that isn't a plan login).
    { label: 'Key router', meta: 'Lane 2', ...lane((a) => a.lane === 2) },
  ];
  return (
    <>
      {rows.map((r) => (
        <div key={r.label} className="flex w-full items-center gap-2">
          <span
            className={cx(
              'size-1.5 shrink-0 rounded-full',
              r.healthy ? 'bg-qa' : r.cooling ? 'bg-research' : 'bg-border-strong',
            )}
          />
          <span className="text-sm text-ink">{r.label}</span>
          <span className="ml-auto font-mono text-2xs text-ink-3">{r.n ? r.meta : 'off'}</span>
        </div>
      ))}
    </>
  );
}

function Sidebar() {
  const trpc = useTRPC();
  const path = useRouterState({ select: (s) => s.location.pathname });
  const { data: apps = [] } = useQuery(trpc.apps.list.queryOptions());
  const { data: spend } = useQuery({ ...trpc.spend.summary.queryOptions(), refetchInterval: 15_000 });
  const { data: needs = [] } = useQuery(trpc.needs.list.queryOptions());
  const { data: live = [] } = useQuery(trpc.sessions.list.queryOptions({ states: LIVE }));
  // Ideas in the latest radar run, and connected phones / emulators (the Device lab's own scan).
  const { data: radar } = useQuery(trpc.radar.get.queryOptions());
  const radarDate = radar?.dates[0];
  const { data: radarRun } = useQuery({
    ...trpc.radar.run.queryOptions({ date: radarDate ?? '1970-01-01' }),
    enabled: !!radarDate,
  });
  const { data: lab } = useQuery({ ...trpc.ops.devices.queryOptions(), refetchInterval: 30_000 });
  const open = needs.filter((n) => n.status === 'open');
  const newApp = useNewApp();
  const meta: Record<string, { v: number; cls: string }> = {
    needs: { v: open.length, cls: 'font-semibold text-dev' },
    radar: { v: radarDate ? (radarRun?.ideas.length ?? 0) : 0, cls: 'font-semibold text-research' },
    live: { v: live.length, cls: 'text-ink-3' },
    devices: { v: lab?.devices.filter((d) => d.state === 'device').length ?? 0, cls: 'text-ink-3' },
  };
  const user = (window as unknown as { shipwright?: { user?: string } }).shipwright?.user ?? 'you';
  const pct = ((spend?.monthUsd ?? 0) / (spend?.monthCapUsd ?? 150)) * 100;
  return (
    <aside className="flex w-[60px] shrink-0 flex-col gap-5 overflow-y-auto border-r border-border bg-surface px-2 py-[18px] lg:w-56 lg:px-3">
      <Link to="/" className="flex items-center justify-center gap-2.5 px-1.5 text-ink no-underline lg:justify-start">
        <BrandMark size={26} />
        <span className="hidden text-[15px] font-semibold tracking-[-0.2px] lg:inline">Shipwright</span>
      </Link>

      <nav className="flex flex-col gap-0.5">
        {NAV.map((n) => {
          const active = n.match === '/' ? path === '/' : path.startsWith(n.match);
          const m = n.meta ? meta[n.meta] : undefined;
          return (
            <Link
              key={n.to}
              to={n.to}
              title={n.label}
              className={cx(
                'relative flex items-center justify-center gap-2.5 rounded-lg px-2.5 py-[7px] text-md no-underline lg:justify-start',
                active
                  ? 'bg-sunken font-semibold text-ink'
                  : 'font-medium text-ink-2 hover:bg-sunken/60 hover:text-ink',
              )}
            >
              <span className={active ? 'text-ink' : 'text-ink-2'}>{n.icon}</span>
              <span className="hidden flex-1 lg:inline">{n.label}</span>
              {n.temp && (
                <span className="hidden rounded-sm bg-research-soft px-1 text-2xs font-medium text-research lg:inline">
                  temp
                </span>
              )}
              {m && m.v > 0 && <span className={cx('hidden font-mono text-xs lg:inline', m.cls)}>{m.v}</span>}
              {m && m.v > 0 && n.meta === 'needs' && (
                <span className="absolute top-1 right-1 size-1.5 rounded-full bg-dev lg:hidden" />
              )}
            </Link>
          );
        })}
      </nav>

      <div className="hidden flex-col gap-0.5 lg:flex">
        <div className="flex items-center justify-between px-2.5 pt-1 pb-1.5">
          <span className="text-xs font-semibold uppercase tracking-[0.6px] text-ink-3">Apps</span>
          <button
            type="button"
            onClick={() => void newApp()}
            className="text-ink-3 hover:text-ink"
            aria-label="Add an app"
            title="Add an app"
          >
            <Plus size={14} />
          </button>
        </div>
        {apps.length === 0 && (
          <div className="flex flex-col gap-1 px-2.5 py-2">
            <Avatar team="rivet" size={40} />
            <div className="text-sm leading-[17px] text-ink-3">
              No apps yet. Your apps will appear here with their current phase.
            </div>
          </div>
        )}
        {apps.map((a) => {
          const blocked = open.some((n) => n.appId === a.id);
          const here = path === `/apps/${a.id}` || path.startsWith(`/apps/${a.id}/`);
          return (
            <Link
              key={a.id}
              to="/apps/$appId"
              params={{ appId: a.id }}
              className={`flex items-center gap-2.5 rounded-lg px-2.5 py-[7px] text-md no-underline ${here ? 'bg-sunken font-semibold text-ink' : 'text-ink-2 hover:bg-sunken/60 hover:text-ink'}`}
              title={a.path}
            >
              <span className="size-2 shrink-0 rounded-full" style={{ background: appTone(a.color).fg }} />
              <span className="flex-1 truncate">{a.name}</span>
              {blocked && <span className="size-1.5 shrink-0 rounded-[3px] bg-dev" />}
              {a.running > 0 && (
                <span
                  className="flex shrink-0 items-center gap-1 rounded-full bg-qa-soft px-1.5 py-px font-mono text-2xs font-medium text-qa"
                  title={`${a.running} agent${a.running === 1 ? '' : 's'} running on ${a.name}`}
                >
                  <span className="size-1.5 animate-pulse rounded-full bg-qa motion-reduce:animate-none" />
                  {a.running}
                </span>
              )}
            </Link>
          );
        })}
      </div>

      <div className="flex-1" />

      <div className="hidden flex-col gap-2.5 rounded-xl border border-border bg-bg p-3 lg:flex">
        <div className="text-2xs font-semibold uppercase tracking-[0.6px] text-ink-3">Model lanes</div>
        <Lanes />
        <div className="flex flex-col gap-1.5 pt-1">
          <div className="flex justify-between text-xs">
            <span className="text-ink-2">{new Date().toLocaleString([], { month: 'short' })} budget</span>
            <span className="font-mono text-ink">
              {fmtUsd(spend?.monthUsd ?? 0)} / {fmtUsd(spend?.monthCapUsd ?? 150)}
            </span>
          </div>
          <div className="h-1 w-full rounded-xs bg-sunken">
            <div className="h-1 rounded-xs bg-ink" style={{ width: `${Math.min(100, pct)}%` }} />
          </div>
        </div>
      </div>

      <div className="flex items-center justify-center gap-2.5 px-1.5 lg:justify-start">
        <span className="flex size-[26px] shrink-0 items-center justify-center rounded-full bg-plan-soft text-2xs font-semibold text-plan">
          MT
        </span>
        <div className="hidden min-w-0 flex-col gap-px lg:flex">
          <div className="text-sm font-medium text-ink">Mobile team</div>
          <div className="truncate font-mono text-2xs text-ink-3">{user} · local</div>
        </div>
      </div>
    </aside>
  );
}

/** Top-bar title and context line per route, worded as in the design. */
function useTitle(): { page: string; context: string } {
  const path = useRouterState({ select: (s) => s.location.pathname });
  const trpc = useTRPC();
  const { data: apps = [] } = useQuery(trpc.apps.list.queryOptions());
  const chatId = /^\/chat\/(chat_[^/]+)/.exec(path)?.[1];
  const { data: chat } = useQuery({ ...trpc.chat.get.queryOptions({ id: chatId ?? '' }), enabled: !!chatId });
  const chatScope = chat?.chat.scope;
  const date = new Date()
    .toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short' })
    .replace(',', ',');
  if (path === '/')
    return { page: 'Home', context: `${date} · ${apps.length} app${apps.length === 1 ? '' : 's'} in flight` };
  if (path === '/apps/new') return { page: 'New app', context: 'P0 Intake · nothing runs until you start' };
  if (path === '/chat' || path.startsWith('/chat/'))
    return {
      page: 'Chat with Rivet',
      context:
        chatScope === 'all'
          ? '/ Change something across every app'
          : chatScope?.startsWith('app:')
            ? `/ Ask about ${apps.find((a) => `app:${a.id}` === chatScope)?.name ?? 'this app'}`
            : '/ Start an app from an idea and your docs',
    };
  const appMatch = /^\/apps\/(app_[^/]+)(?:\/([a-z0-9/]+?)(?:\/(ses_[^/]+))?)?$/.exec(path);
  if (appMatch) {
    const app = apps.find((a) => a.id === appMatch[1]);
    const sub: Record<string, string> = {
      graph: 'Graph',
      memory: 'Memory',
      docs: 'Documents',
      plan: 'Build plan',
      'gate/g2': 'G2 go / no-go',
      agents: 'Agents',
      'agents/sessions': 'Agents / Sessions',
      'agents/usage': 'Agents / Usage',
    };
    const name = appMatch[3] ? `Agents / Session ${appMatch[3].slice(4, 10)}` : appMatch[2] ? sub[appMatch[2]] : null;
    return { page: 'Apps', context: `/ ${app?.name ?? 'App'}${name ? ` / ${name}` : ''}` };
  }
  if (path.startsWith('/setup')) return { page: 'Welcome', context: 'First run · nothing has been built yet' };
  if (path.startsWith('/settings/accounts') || path.startsWith('/settings/harnesses'))
    return { page: 'Settings', context: '/  Harnesses  ·  the agent CLIs Shipwright can drive' };
  if (path.startsWith('/settings/models'))
    return { page: 'Settings', context: 'Defaults for every new app · change any app in its own settings' };
  if (path.startsWith('/settings/crew'))
    return { page: 'Settings', context: '/ Crew setup · company agents and skills for every role' };
  if (path.startsWith('/settings/providers'))
    return { page: 'Settings', context: '/ Providers · every model provider and how traffic flows to it' };
  if (path.startsWith('/startup')) return { page: 'Welcome', context: 'Startup check · every provider and tool' };
  if (path.startsWith('/settings/routing'))
    return { page: 'Settings', context: '/ Auto routing · picks a model each time a task starts' };
  if (path.startsWith('/agents/session/'))
    return { page: 'Agents board', context: `/ Session ${path.split('/').pop()?.replace(/^ses_/, '').slice(0, 6)}` };
  if (path.startsWith('/agents/sessions'))
    return { page: 'Agents board', context: '/ Sessions · every CLI session Shipwright has started' };
  if (path.startsWith('/agents/usage'))
    return { page: 'Agents board', context: '/ Model usage · all apps · last 30 days' };
  if (path.startsWith('/agents')) return { page: 'Orchestrator', context: "Rivet's run plan across every app" };
  if (path.startsWith('/analytics')) return { page: 'Analytics', context: 'Money, users and stores for every app' };
  if (path.startsWith('/activity')) return { page: 'Activity', context: 'Everything that happened, live' };
  if (path.startsWith('/radar')) return { page: 'Ideas radar', context: 'Daily ideas from the market' };
  if (path.startsWith('/devices'))
    return { page: 'Device lab', context: 'Connected Android phones and running emulators' };
  if (path.startsWith('/marketplace')) return { page: 'Marketplace', context: 'Agents and skills for your crew' };
  return { page: 'Shipwright', context: '' };
}

const GOTO: [string, string][] = [
  ['/', 'Home'],
  ['/agents', 'Orchestrator (Agents board)'],
  ['/agents/sessions', 'Sessions'],
  ['/agents/usage', 'Model usage'],
  ['/settings/harnesses', 'Harnesses'],
  ['/settings/models', 'Models and routing'],
  ['/settings/routing', 'Auto routing'],
  ['/settings/providers', 'Providers'],
  ['/startup', 'Startup check'],
  ['/settings/crew', 'Crew setup'],
  ['/setup', 'Machine check'],
  ['/about/rivet', 'Meet Rivet'],
];

function CommandPalette({ open, setOpen }: { open: boolean; setOpen: (v: boolean) => void }) {
  const navigate = useNavigate();
  const trpc = useTRPC();
  const { data: sessions = [] } = useQuery({ ...trpc.sessions.list.queryOptions({}), enabled: open });
  const { data: apps = [] } = useQuery({ ...trpc.apps.list.queryOptions(), enabled: open });
  const [query, setQuery] = useState('');
  if (!open) return null;
  const go = (to: string, search?: Record<string, unknown>) => {
    setOpen(false);
    void navigate({ to, search });
  };
  const item = 'cursor-pointer rounded-lg px-2.5 py-2 text-md text-ink aria-selected:bg-sunken';
  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: backdrop click closes the palette; Esc does too (cmdk)
    <div
      role="presentation"
      className="fixed inset-0 z-50 flex items-start justify-center bg-scrim px-3 pt-24"
      onMouseDown={() => setOpen(false)}
    >
      <Command
        className="w-full max-w-[560px] overflow-hidden rounded-xl border border-border-strong bg-surface shadow-modal"
        onMouseDown={(e) => e.stopPropagation()}
        label="Search"
      >
        <div className="flex items-center gap-2 border-b border-border px-4">
          <Search size={14} className="text-ink-3" />
          <Command.Input
            autoFocus
            value={query}
            onValueChange={setQuery}
            placeholder="Search apps, agents, documents"
            className="h-11 w-full bg-transparent text-md outline-none placeholder:text-ink-3"
          />
        </div>
        <Command.List className="max-h-96 overflow-y-auto p-2">
          <Command.Empty className="p-3 text-sm text-ink-3">No results</Command.Empty>
          {/* Ask Rivet: always offered, with what you typed as the question. */}
          <Command.Item
            forceMount
            value={`ask rivet ${query}`}
            onSelect={() => {
              setOpen(false);
              openRivet({ draft: query.trim(), send: !!query.trim() });
              setQuery('');
            }}
            className={`${item} flex items-center gap-2`}
          >
            <MessageCircle size={14} className="text-plan" />
            {query.trim() ? `Ask Rivet: ${query.trim()}` : 'Ask Rivet'}
          </Command.Item>
          <Command.Group
            heading="Go to"
            className="[&_[cmdk-group-heading]]:px-2.5 [&_[cmdk-group-heading]]:py-1.5 [&_[cmdk-group-heading]]:text-2xs [&_[cmdk-group-heading]]:font-semibold [&_[cmdk-group-heading]]:uppercase [&_[cmdk-group-heading]]:tracking-[0.6px] [&_[cmdk-group-heading]]:text-ink-3"
          >
            {GOTO.map(([to, label]) => (
              <Command.Item key={to} onSelect={() => go(to)} className={item}>
                {label}
              </Command.Item>
            ))}
          </Command.Group>
          {apps.length > 0 && (
            <Command.Group
              heading="Apps"
              className="[&_[cmdk-group-heading]]:px-2.5 [&_[cmdk-group-heading]]:py-1.5 [&_[cmdk-group-heading]]:text-2xs [&_[cmdk-group-heading]]:font-semibold [&_[cmdk-group-heading]]:uppercase [&_[cmdk-group-heading]]:tracking-[0.6px] [&_[cmdk-group-heading]]:text-ink-3"
            >
              {apps.map((a) => (
                <Command.Item
                  key={a.id}
                  value={`app ${a.name} ${a.path}`}
                  onSelect={() => navigate({ to: '/apps/$appId', params: { appId: a.id } }).then(() => setOpen(false))}
                  className={item}
                >
                  {a.name} <span className="font-mono text-xs text-ink-3">{a.path}</span>
                </Command.Item>
              ))}
            </Command.Group>
          )}
          <Command.Group
            heading="Sessions"
            className="[&_[cmdk-group-heading]]:px-2.5 [&_[cmdk-group-heading]]:py-1.5 [&_[cmdk-group-heading]]:text-2xs [&_[cmdk-group-heading]]:font-semibold [&_[cmdk-group-heading]]:uppercase [&_[cmdk-group-heading]]:tracking-[0.6px] [&_[cmdk-group-heading]]:text-ink-3"
          >
            {sessions.slice(0, 30).map((s) => (
              <Command.Item
                key={s.id}
                value={`${s.id} ${s.role} ${s.task}`}
                onSelect={() => go('/agents/sessions', { id: s.id })}
                className={item}
              >
                {s.role} · {s.task} <span className="text-ink-3">({s.state})</span>
              </Command.Item>
            ))}
          </Command.Group>
        </Command.List>
      </Command>
    </div>
  );
}

/** Quick Dark / Light switch in the top bar. Settings → Appearance also offers System. */
function ThemeToggle() {
  const { theme, setPreference } = useTheme();
  const next = theme === 'dark' ? 'light' : 'dark';
  return (
    <button
      type="button"
      onClick={() => setPreference(next)}
      className="flex size-8 shrink-0 items-center justify-center rounded-lg border border-border text-ink-2 hover:bg-sunken hover:text-ink"
      aria-label={`Switch to ${next} theme`}
      title={`Switch to ${next} theme`}
    >
      {theme === 'dark' ? <Sun size={15} /> : <Moon size={15} />}
    </button>
  );
}

function NotificationsButton() {
  const trpc = useTRPC();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const openLink = useOpenLink();
  const [open, setOpen] = useState(false);
  const { data: notes = [] } = useQuery({ ...trpc.notifications.list.queryOptions(), refetchInterval: 20_000 });
  const { data: apps = [] } = useQuery(trpc.apps.list.queryOptions());
  const refresh = () => void qc.invalidateQueries({ queryKey: trpc.notifications.pathKey() });
  const markRead = useMutation(trpc.notifications.markRead.mutationOptions({ onSuccess: refresh }));
  const markAll = useMutation(trpc.notifications.markAllRead.mutationOptions({ onSuccess: refresh }));
  const unread = notes.filter((n) => !n.read).length;
  return (
    <div className="relative">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className="relative flex size-8 shrink-0 items-center justify-center rounded-lg border border-border text-ink-2 hover:bg-sunken"
        aria-label={`Notifications${unread ? `, ${unread} unread` : ''}`}
        aria-expanded={open}
        title="Notifications"
      >
        <Bell size={15} />
        {unread > 0 && (
          <span className="absolute -top-1 -right-1 flex h-4 min-w-4 items-center justify-center rounded-full bg-dev px-1 font-mono text-[10px] font-semibold text-on-ink">
            {unread > 9 ? '9+' : unread}
          </span>
        )}
      </button>
      {open && (
        <>
          <button
            type="button"
            aria-label="Close notifications"
            className="fixed inset-0 z-40 cursor-default"
            onClick={() => setOpen(false)}
          />
          <div className="absolute top-10 right-0 z-50 flex max-h-[70vh] w-[380px] flex-col overflow-hidden rounded-xl border border-border-strong bg-surface shadow-pop">
            <div className="flex items-center gap-2 border-b border-border px-4 py-3">
              <span className="text-base font-semibold text-ink">Notifications</span>
              {unread > 0 && <span className="font-mono text-xs text-ink-3">{unread} new</span>}
              <button
                type="button"
                className="ml-auto text-xs text-ink-2 hover:text-ink hover:underline disabled:opacity-40"
                disabled={!unread}
                onClick={() => markAll.mutate()}
              >
                Mark all read
              </button>
            </div>
            <div className="flex flex-col overflow-y-auto">
              {notes.length === 0 && <div className="px-4 py-6 text-center text-sm text-ink-3">Nothing yet</div>}
              {notes.slice(0, 30).map((n) => {
                const app = apps.find((a) => a.id === n.appId)?.name;
                return (
                  <button
                    key={n.id}
                    type="button"
                    onClick={() => {
                      setOpen(false);
                      if (!n.read) markRead.mutate({ id: n.id });
                      const link = noteLink(n);
                      if (link) openLink(link);
                    }}
                    className="flex gap-2.5 border-b border-border px-4 py-2.5 text-left last:border-b-0 hover:bg-sunken"
                  >
                    <span
                      className={cx('mt-1.5 size-1.5 shrink-0 rounded-full', n.read ? 'bg-transparent' : 'bg-plan')}
                    />
                    <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                      <AgentText
                        text={n.text}
                        className={cx('text-sm leading-[17px]', n.read ? 'text-ink-2' : 'font-medium text-ink')}
                      />
                      <span className="truncate text-xs text-ink-3">
                        {[n.source, app, new Date(n.at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })]
                          .filter(Boolean)
                          .join(' · ')}
                      </span>
                    </span>
                  </button>
                );
              })}
            </div>
            <button
              type="button"
              className="border-t border-border px-4 py-2.5 text-xs text-ink-2 hover:bg-sunken hover:text-ink"
              onClick={() => {
                setOpen(false);
                void navigate({ to: '/activity' });
              }}
            >
              All activity
            </button>
          </div>
        </>
      )}
    </div>
  );
}

export function Shell() {
  const path = useRouterState({ select: (s) => s.location.pathname });
  const { page, context } = useTitle();
  const [open, setOpen] = useState(false);
  const newApp = useNewApp();
  useLiveNotifications();
  useEffect(() => {
    const h = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setOpen((v) => !v);
      }
      // Ask Rivet from any screen.
      if ((e.metaKey || e.ctrlKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'j') {
        e.preventDefault();
        toggleRivet();
      }
    };
    window.addEventListener('keydown', h);
    return () => window.removeEventListener('keydown', h);
  }, []);
  // Meet Rivet is a character sheet in the design, shown without the app frame.
  if (path.startsWith('/about/rivet')) return <Outlet />;
  const mac = (window as unknown as { shipwright?: { platform?: string } }).shipwright?.platform === 'darwin';
  return (
    <div className="flex h-full">
      <Sidebar />
      <div className="flex min-w-0 flex-1 flex-col">
        <header className="flex h-14 shrink-0 items-center gap-4 border-b border-border bg-surface px-4 lg:px-7">
          <div className="flex min-w-0 flex-1 items-center gap-2">
            <span className="shrink-0 text-[15px] font-semibold text-ink">{page}</span>
            <span className="truncate text-md text-ink-3">{context}</span>
          </div>
          <StatusBar />
          <button
            type="button"
            onClick={() => setOpen(true)}
            className="flex h-8 w-8 shrink-0 items-center justify-center gap-2 rounded-lg border border-border bg-bg px-2.5 text-sm text-ink-3 hover:border-border-strong md:w-[220px] md:justify-start 2xl:w-[280px]"
            aria-label="Search"
          >
            <Search size={14} className="shrink-0" />
            <span className="hidden flex-1 truncate text-left md:inline">Search apps, agents, documents</span>
            <kbd className="hidden rounded-sm border border-border bg-surface px-[5px] py-px font-mono text-2xs text-ink-3 md:inline">
              {mac ? '⌘K' : 'Ctrl K'}
            </kbd>
          </button>
          <button
            type="button"
            onClick={() => toggleRivet()}
            className="flex h-8 shrink-0 items-center gap-1.5 rounded-lg border border-border px-2.5 text-sm text-ink hover:bg-sunken"
            title={`Ask Rivet about this page (${mac ? '⌘J' : 'Ctrl J'})`}
          >
            <MessageCircle size={14} />
            <span className="hidden lg:inline">Ask Rivet</span>
            <kbd className="hidden rounded-sm border border-border bg-surface px-[5px] py-px font-mono text-2xs text-ink-3 xl:inline">
              {mac ? '⌘J' : 'Ctrl J'}
            </kbd>
          </button>
          <ThemeToggle />
          <NotificationsButton />
          <button
            type="button"
            onClick={() => void newApp()}
            className="flex shrink-0 items-center gap-1.5 rounded-lg border border-ink bg-ink px-3 py-[7px] text-sm font-medium text-on-ink hover:bg-ink/90"
          >
            <Plus size={14} /> <span className="hidden sm:inline">New app</span>
          </button>
        </header>
        <main className="min-h-0 flex-1 overflow-y-auto px-4 py-6 lg:px-7">
          <Outlet />
        </main>
      </div>
      <CommandPalette open={open} setOpen={setOpen} />
      <RivetPanel />
    </div>
  );
}
