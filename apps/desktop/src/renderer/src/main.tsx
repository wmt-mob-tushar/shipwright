import { QueryClientProvider, useIsMutating } from '@tanstack/react-query';
import {
  createHashHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
  redirect,
  useParams,
} from '@tanstack/react-router';
import type { ReactNode } from 'react';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { Toaster } from 'sonner';
import { Shell } from './components/Shell';
import { LiveUpdates } from './lib/live';
import { useTheme } from './lib/theme';
import { queryClient, TRPCProvider, trpcClient } from './lib/trpc';
import { ActivityScreen } from './screens/Activity';
import { AgentsBoard, AgentsLayout } from './screens/AgentsBoard';
import { AnalyticsAll } from './screens/AnalyticsAll';
import { Admin as AppAdmin } from './screens/app/Admin';
import { Analytics as AppAnalytics } from './screens/app/Analytics';
import { BuildPlan } from './screens/app/BuildPlan';
import { Design } from './screens/app/Design';
import { Documents } from './screens/app/Documents';
import { Graph } from './screens/app/Graph';
import { Memory } from './screens/app/Memory';
import { Pipeline } from './screens/app/Pipeline';
import { Plan } from './screens/app/Plan';
import { Aso } from './screens/app/publish/Aso';
import { Marketing } from './screens/app/publish/Marketing';
import { Assets, Bugs } from './screens/app/publish/Quality';
import { Releases } from './screens/app/publish/Releases';
import { Store } from './screens/app/publish/Store';
import { ResearchGate } from './screens/app/ResearchGate';
import { Workspace } from './screens/app/Workspace';
import { ChatPage } from './screens/Chat';
import { CreateAgent, CreateSkill } from './screens/CreateItem';
import { Developer } from './screens/Developer';
import { DeviceLab } from './screens/DeviceLab';
import { FirstRun } from './screens/FirstRun';
import { Home } from './screens/Home';
import { IdeasRadar } from './screens/IdeasRadar';
import { Marketplace } from './screens/Marketplace';
import { MeetRivet } from './screens/MeetRivet';
import { ModelUsage } from './screens/ModelUsage';
import { NewApp } from './screens/NewApp';
import { Sessions } from './screens/Sessions';
import { SessionView } from './screens/SessionView';
import { Startup } from './screens/Startup';
import { AutoRouting } from './screens/settings/AutoRouting';
import { Budgets } from './screens/settings/Budgets';
import { Connections } from './screens/settings/Connections';
import { Crew } from './screens/settings/Crew';
import { Harnesses } from './screens/settings/Harnesses';
import { Keychain } from './screens/settings/Keychain';
import { Models } from './screens/settings/Models';
import { Notifications } from './screens/settings/Notifications';
import { Providers } from './screens/settings/Providers';
import { SettingsLayout } from './screens/settings/SettingsLayout';
import { SourceControl } from './screens/settings/SourceControl';
import './styles.css';

const root = createRootRoute({ component: Shell });
const home = createRoute({
  getParentRoute: () => root,
  path: '/',
  component: Home,
  beforeLoad: async () => {
    const done = await trpcClient.machine.firstRunDone.query();
    if (!done) throw redirect({ to: '/setup' });
    // Once per launch: the startup check of every provider and tool (skippable; Settings can turn it off).
    const startup = await trpcClient.startup.state.query().catch(() => null);
    if (startup?.pending) throw redirect({ to: '/startup' });
  },
});
const setup = createRoute({ getParentRoute: () => root, path: '/setup', component: FirstRun });
const startup = createRoute({ getParentRoute: () => root, path: '/startup', component: Startup });
// Ask Rivet (13 Chat to start, 17 Change all apps): /chat and /chat/$chatId.
const chat = createRoute({ getParentRoute: () => root, path: '/chat/{-$chatId}', component: ChatPage });
const rivet = createRoute({ getParentRoute: () => root, path: '/about/rivet', component: MeetRivet });

const agents = createRoute({ getParentRoute: () => root, path: '/agents', component: AgentsLayout });
const idSearch = (s: Record<string, unknown>): { id?: string } => ({ id: typeof s.id === 'string' ? s.id : undefined });
// Older links (notifications, Home, the palette) carry ?id=<session>: they open that session's full view now.
const toSession = ({ search }: { search: { id?: string } }) => {
  if (search.id) throw redirect({ to: '/agents/session/$sessionId', params: { sessionId: search.id } });
};
const toAppSession = ({ search, params }: { search: { id?: string }; params: { appId: string } }) => {
  if (search.id)
    throw redirect({
      to: '/apps/$appId/agents/session/$sessionId',
      params: { appId: params.appId, sessionId: search.id },
    });
};

const agentsBoard = createRoute({
  getParentRoute: () => agents,
  path: '/',
  component: AgentsBoard,
  validateSearch: idSearch,
  beforeLoad: toSession,
});
const sessions = createRoute({
  getParentRoute: () => agents,
  path: '/sessions',
  component: Sessions,
  validateSearch: (s: Record<string, unknown>): { id?: string; new?: number } => ({
    ...idSearch(s),
    new: s.new ? 1 : undefined,
  }),
  beforeLoad: toSession,
});
const sessionView = createRoute({ getParentRoute: () => agents, path: '/session/$sessionId', component: SessionView });
const usage = createRoute({ getParentRoute: () => agents, path: '/usage', component: ModelUsage });
// Agents › Workspace and the separate Orchestrator pages were merged into Agents › Orchestrator (List · Board · Graph).
const agentsWorkspace = createRoute({
  getParentRoute: () => agents,
  path: '/workspace',
  beforeLoad: () => {
    throw redirect({ to: '/agents' });
  },
});
/** One app's Agents tab: the same board, sessions and usage screens, scoped to the app in the URL. */
const scopedToApp = (Screen: (p: { appId?: string }) => ReactNode) =>
  function ScopedToApp() {
    const { appId } = useParams({ strict: false }) as { appId: string };
    return <Screen appId={appId} />;
  };

// ?idea= prefills the idea (Ideas radar's "Start research").
const newApp = createRoute({
  getParentRoute: () => root,
  path: '/apps/new',
  component: NewApp,
  validateSearch: (s: Record<string, unknown>): { idea?: string } => ({
    idea: typeof s.idea === 'string' ? s.idea : undefined,
  }),
});
const appPipeline = createRoute({
  getParentRoute: () => root,
  path: '/apps/$appId',
  component: Pipeline,
  // ?gate=g5 scrolls to the G5 sign-off card (G5 notifications and the Needs-you link).
  validateSearch: (s: Record<string, unknown>): { gate?: string } => ({
    gate: typeof s.gate === 'string' ? s.gate : undefined,
  }),
});
const appDocs = createRoute({
  getParentRoute: () => root,
  path: '/apps/$appId/docs',
  component: Documents,
  validateSearch: (s: Record<string, unknown>): { file?: string } => ({
    file: typeof s.file === 'string' ? s.file : undefined,
  }),
});
const appPlan = createRoute({ getParentRoute: () => root, path: '/apps/$appId/plan', component: BuildPlan });
const appGate = createRoute({ getParentRoute: () => root, path: '/apps/$appId/gate/g2', component: ResearchGate });
const appGraph = createRoute({ getParentRoute: () => root, path: '/apps/$appId/graph', component: Graph });
const appOrchestrator = createRoute({
  getParentRoute: () => root,
  path: '/apps/$appId/orchestrator',
  beforeLoad: ({ params }) => {
    throw redirect({ to: '/apps/$appId/agents', params: { appId: params.appId } });
  },
});
const appDesign = createRoute({ getParentRoute: () => root, path: '/apps/$appId/design', component: Design });
// ?file=<path>&root=<module|main> opens a file (links from a session's Files tab).
const appWorkspace = createRoute({
  getParentRoute: () => root,
  path: '/apps/$appId/workspace',
  component: Workspace,
  // ?view=database|services switches to the schema diagram or the backend's services (Code is the default).
  validateSearch: (
    s: Record<string, unknown>,
  ): { file?: string; root?: string; view?: 'system' | 'database' | 'services' | 'keys' } => ({
    file: typeof s.file === 'string' ? s.file : undefined,
    root: typeof s.root === 'string' ? s.root : undefined,
    view:
      s.view === 'system' || s.view === 'database' || s.view === 'services' || s.view === 'keys' ? s.view : undefined,
  }),
});
const appMemory = createRoute({ getParentRoute: () => root, path: '/apps/$appId/memory', component: Memory });
// Per-app Analytics; ?view=config opens Admin & config.
const appAnalytics = createRoute({
  getParentRoute: () => root,
  path: '/apps/$appId/analytics',
  component: AppAnalytics,
  validateSearch: (s: Record<string, unknown>): { view?: 'config' } => ({
    view: s.view === 'config' ? 'config' : undefined,
  }),
});
// The app's admin panel, live (the tab appears once it is built).
const appAdmin = createRoute({ getParentRoute: () => root, path: '/apps/$appId/admin', component: AppAdmin });
// Chat with the agents working on one app (instructions while they work).
// 36 Analytics (X4B1j): every app side by side.
const analytics = createRoute({ getParentRoute: () => root, path: '/analytics', component: AnalyticsAll });
// Publishing and the quality tabs (32 Releases, 33 Store, 34 Marketing, 35 ASO and SEO; Bugs, Assets).
const appStore = createRoute({ getParentRoute: () => root, path: '/apps/$appId/store', component: Store });
const appReleases = createRoute({ getParentRoute: () => root, path: '/apps/$appId/releases', component: Releases });
const appMarketing = createRoute({ getParentRoute: () => root, path: '/apps/$appId/marketing', component: Marketing });
const appAso = createRoute({ getParentRoute: () => root, path: '/apps/$appId/marketing/aso', component: Aso });
const appModules = createRoute({ getParentRoute: () => root, path: '/apps/$appId/modules', component: Plan });
const appBugs = createRoute({ getParentRoute: () => root, path: '/apps/$appId/bugs', component: Bugs });
// Security is an agent in the process, shown as a card on the Pipeline: old links land there.
const appSecurity = createRoute({
  getParentRoute: () => root,
  path: '/apps/$appId/security',
  beforeLoad: ({ params }) => {
    throw redirect({ to: '/apps/$appId', params });
  },
});
const appAssets = createRoute({ getParentRoute: () => root, path: '/apps/$appId/assets', component: Assets });
const appAgents = createRoute({
  getParentRoute: () => root,
  path: '/apps/$appId/agents',
  component: scopedToApp(AgentsBoard),
  validateSearch: idSearch,
  beforeLoad: toAppSession,
});
const appSessions = createRoute({
  getParentRoute: () => root,
  path: '/apps/$appId/agents/sessions',
  component: scopedToApp(Sessions),
  validateSearch: (s: Record<string, unknown>): { id?: string; new?: number } => ({
    ...idSearch(s),
    new: s.new ? 1 : undefined,
  }),
  beforeLoad: toAppSession,
});
const appSessionView = createRoute({
  getParentRoute: () => root,
  path: '/apps/$appId/agents/session/$sessionId',
  component: scopedToApp(SessionView),
});
const appUsage = createRoute({
  getParentRoute: () => root,
  path: '/apps/$appId/agents/usage',
  component: scopedToApp(ModelUsage),
});

// Temporary: a debugger view of Shipwright itself (architecture, session doctor, errors, settings).
const dev = createRoute({ getParentRoute: () => root, path: '/dev', component: Developer });
const settings = createRoute({ getParentRoute: () => root, path: '/settings', component: SettingsLayout });
// Settings › Harnesses; /settings/accounts (older links, notifications) shows the same screen.
const harnessesRoute = createRoute({ getParentRoute: () => settings, path: '/harnesses', component: Harnesses });
const connectionsRoute = createRoute({ getParentRoute: () => settings, path: '/connections', component: Connections });
const accounts = createRoute({ getParentRoute: () => settings, path: '/accounts', component: Harnesses });
// Bare /settings has no screen of its own: open the first section instead of an empty pane.
const settingsIndex = createRoute({
  getParentRoute: () => settings,
  path: '/',
  beforeLoad: () => {
    throw redirect({ to: '/settings/models' });
  },
});
const models = createRoute({ getParentRoute: () => settings, path: '/models', component: Models });
const routing = createRoute({ getParentRoute: () => settings, path: '/routing', component: AutoRouting });
const crew = createRoute({ getParentRoute: () => settings, path: '/crew', component: Crew });
// Settings › Budgets, Keychain, Notifications.
const budgetsRoute = createRoute({ getParentRoute: () => settings, path: '/budgets', component: Budgets });
const keychainRoute = createRoute({ getParentRoute: () => settings, path: '/keychain', component: Keychain });
const notificationsRoute = createRoute({
  getParentRoute: () => settings,
  path: '/notifications',
  component: Notifications,
});
// Settings › Source control: GitHub sign-in, owner, automatic repos and the branch model.
const sourceControl = createRoute({
  getParentRoute: () => settings,
  path: '/source-control',
  component: SourceControl,
});
// Full width (the flow needs it, as in frames etsqD / W5ubWy); the settings nav links to it.
const providers = createRoute({ getParentRoute: () => root, path: '/settings/providers', component: Providers });

// 08 Marketplace, 09 Create agent, 10 Create skill (?name= opens a draft), 11 Ideas radar.
const radar = createRoute({ getParentRoute: () => root, path: '/radar', component: IdeasRadar });
const activity = createRoute({ getParentRoute: () => root, path: '/activity', component: ActivityScreen });
const orchestrator = createRoute({
  getParentRoute: () => root,
  path: '/orchestrator',
  beforeLoad: () => {
    throw redirect({ to: '/agents' });
  },
});
// 31 Device lab (oW0PF / TSgEA): built-in, no MobPilot.
const deviceLab = createRoute({ getParentRoute: () => root, path: '/devices', component: DeviceLab });
const marketplace = createRoute({ getParentRoute: () => root, path: '/marketplace', component: Marketplace });
const nameSearch = (s: Record<string, unknown>): { name?: string } => ({
  name: typeof s.name === 'string' ? s.name : undefined,
});
const newAgent = createRoute({
  getParentRoute: () => root,
  path: '/marketplace/new-agent',
  validateSearch: nameSearch,
  component: function NewAgentRoute() {
    return <CreateAgent name={newAgent.useSearch().name} />;
  },
});
const newSkill = createRoute({
  getParentRoute: () => root,
  path: '/marketplace/new-skill',
  validateSearch: nameSearch,
  component: function NewSkillRoute() {
    return <CreateSkill name={newSkill.useSearch().name} />;
  },
});

const routeTree = root.addChildren([
  activity,
  orchestrator,
  home,
  dev,
  setup,
  startup,
  providers,
  rivet,
  chat,
  newApp,
  appPipeline,
  appDocs,
  appPlan,
  appGate,
  appGraph,
  appOrchestrator,
  appDesign,
  appWorkspace,
  appMemory,
  appAnalytics,
  appAdmin,
  appStore,
  appReleases,
  appMarketing,
  appAso,
  appModules,
  appBugs,
  appSecurity,
  appAssets,
  appAgents,
  appSessions,
  appSessionView,
  appUsage,
  agents.addChildren([agentsBoard, sessions, sessionView, usage, agentsWorkspace]),
  settings.addChildren([
    settingsIndex,
    harnessesRoute,
    accounts,
    models,
    routing,
    crew,
    connectionsRoute,
    sourceControl,
    budgetsRoute,
    keychainRoute,
    notificationsRoute,
  ]),
  analytics,
  radar,
  deviceLab,
  marketplace,
  newAgent,
  newSkill,
]);

// Hash history: the packaged app loads from file://, where path-based routing can't work.
const router = createRouter({ routeTree, defaultPreload: 'intent', history: createHashHistory() });

declare module '@tanstack/react-router' {
  interface Register {
    router: typeof router;
  }
}

/** Toasts follow the app theme (sonner defaults to light); their colours come from the tokens in styles.css. */
/** A thin bar at the top while any action you started is still running. */
function BusyBar() {
  const busy = useIsMutating();
  if (!busy) return null;
  return (
    <div
      role="progressbar"
      aria-label={`${busy} action${busy === 1 ? '' : 's'} running`}
      className="pointer-events-none fixed inset-x-0 top-0 z-[100] h-0.5 animate-pulse bg-plan motion-reduce:animate-none"
    />
  );
}

function ThemedToaster() {
  const { theme } = useTheme();
  return <Toaster position="bottom-right" richColors closeButton theme={theme} />;
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <TRPCProvider trpcClient={trpcClient} queryClient={queryClient}>
        <LiveUpdates />
        <RouterProvider router={router} />
        <BusyBar />
        <ThemedToaster />
      </TRPCProvider>
    </QueryClientProvider>
  </StrictMode>,
);
