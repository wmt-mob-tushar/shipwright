# Frontend (renderer)

How the Shipwright window is built: one React 19 app in Electron's renderer process, routed with TanStack Router, fed by TanStack Query over tRPC (electron-trpc IPC), styled with Tailwind v4 and the `@shipwright/tokens` theme. Everything here was checked against the code on 2026-12-10; items marked *(unverified)* were not.

Code: `apps/desktop/src/renderer/src/main.tsx`, `apps/desktop/src/renderer/index.html`, `apps/desktop/src/preload/index.ts`

## How a screen reaches the backend

```mermaid
flowchart LR
  S["Screen component"] -->|"useQuery(trpc.x.y.queryOptions())"| Q["TanStack Query cache"]
  Q --> C["trpcClient (ipcLink + superjson)"]
  C -->|"electron-trpc IPC"| H["createIPCHandler (main)"]
  H --> R["AppRouter: t.router in api.ts"]
  R --> E["Engine: store, sessions, pipeline, router"]
  P["preload: window.shipwright"] -.->|"shipwright:navigate"| S
```

- `apps/desktop/src/renderer/src/lib/trpc.ts` builds one `QueryClient` (`staleTime` 2 s, no refetch on window focus, `retry: 1`), one `trpcClient` with `ipcLink({ transformer: superjson })`, and `TRPCProvider` / `useTRPC` from `@trpc/tanstack-react-query`. The type `AppRouter` is imported straight from `apps/desktop/src/main/api.ts`, so every call is typed end to end.
- Main registers the handler with `createIPCHandler({ router: createApi(engine) })` in `apps/desktop/src/main/index.ts`. The window runs with `contextIsolation: true` and `sandbox: false`.
- The preload (`apps/desktop/src/preload/index.ts`) only exposes `window.shipwright` with `platform`, `user` and `onNavigate` (the `shipwright:navigate` IPC sent when you click a desktop notification). electron-trpc adds its own preload for the tRPC channel.
- CSP is set in `apps/desktop/src/renderer/index.html`: `default-src 'self'`, scripts limited to `'self'` plus the hash of the inline theme boot script, images from `'self'`, `data:` and the `shipwright-design:` protocol, inline styles allowed, fonts from `'self'` and `data:`. Anything added to the renderer (for example a diagram library) must work inside that policy: no CDN scripts, no `eval`.

## Entry point and routes

Code: `apps/desktop/src/renderer/src/main.tsx`

`main.tsx` renders `StrictMode` → `QueryClientProvider` → `TRPCProvider` → `LiveUpdates` + `RouterProvider` + sonner `Toaster` (bottom right). The router uses **hash history** (`createHashHistory`) because the packaged app loads from `file://`. `defaultPreload: 'intent'` preloads routes on hover.

The root route's component is `Shell`; every route below is its child. The `/` route has a `beforeLoad` guard: it calls `machine.firstRunDone` and redirects to `/setup` until first run is finished, then calls `startup.state` and redirects to `/startup` once per launch while the startup check is pending.

Old links that carry `?id=<session>` on `/agents`, `/agents/sessions` and the app-scoped versions redirect to the full session view (`toSession`, `toAppSession`). The app-scoped Agents tab reuses the global screens through `scopedToApp(Screen)`, which passes `appId` from the URL.

### Screens table

| Route | Screen file | Main tRPC procedures |
|---|---|---|
| `/` | `screens/Home.tsx` | `sessions.list`, `spend.summary`, `needs.list` / `resolve` / `snooze`, `apps.list`, `apps.docs`, `notifications.list`, `sessions.pause` / `resume` / `stop` / `fork` |
| `/setup` | `screens/FirstRun.tsx` (+ `screens/setup/*`) | `setup.state`, `setup.setStep`, `setup.finish`, `routing.preset`, `routing.applyPreset` |
| `/startup` | `screens/Startup.tsx` | `startup.state`, `startup.run` (subscription), `startup.configure`, `machine.fix` |
| `/chat/{-$chatId}` | `screens/Chat.tsx` (+ `screens/chat/Thread.tsx`, `parts.tsx`, `Rails.tsx`) | `chat.list`, `chat.get`, `chat.send`, `chat.stop`, `chat.onChange` (subscription), `chat.preview`, `chat.confirm`, `chat.undo` |
| `/about/rivet` | `screens/MeetRivet.tsx` | none (static); Shell renders it without the frame |
| `/apps/new` | `screens/NewApp.tsx` | `apps.plan`, `apps.create`, `apps.register`, `apps.pickFolder`, `routing.models` |
| `/apps/$appId` | `screens/app/Pipeline.tsx` (+ `screens/app/pipeline/*`) | `pipeline.view`, `pipeline.start`, `pipeline.setMode`, `pipeline.setDiscovery`, `sessions.list`, `routing.roles` |
| `/apps/$appId/docs` | `screens/app/Documents.tsx` (+ `screens/app/documents/*`) | `docs.tree`, `docs.read`, `docs.write`, `docs.open`, `pipeline.view`, `library.stack` |
| `/apps/$appId/plan` | `screens/app/BuildPlan.tsx` (+ `screens/app/buildplan/derive.ts`) | `pipeline.view`, `pipeline.start`, `routing.preset`, `routing.applyPreset`, `routing.roles` |
| `/apps/$appId/gate/g2` | `screens/app/ResearchGate.tsx` | `pipeline.view`, `pipeline.decide`, `pipeline.start`, `docs.tree`, `sessions.stopAll` |
| `/apps/$appId/graph` | `screens/app/Graph.tsx` (+ `screens/app/graph/*`) | `vault.graph`, `vault.note`, `vault.reindex`, `vault.openInObsidian`, `vault.onActivity` (subscription) |
| `/apps/$appId/design` | `screens/app/Design.tsx` (+ `screens/app/design/*`) | `design.get`, `design.open`, `design.onChange` (subscription), `pipeline.view` |
| `/apps/$appId/workspace` | `screens/app/Workspace.tsx` (+ `screens/app/workspace/*`, `screens/app/backend/*`) | `workspace.roots`, `workspace.open`, `workspace.onChange` (subscription), `backend.overview`, `backend.onChange` / `onJob` (subscriptions) |
| `/apps/$appId/memory` | `screens/app/Memory.tsx` | `memory.overview`, `memory.setRules`, `memory.rebuildPacks`, `memory.prewarm`, `vault.graph` |
| `/apps/$appId/store` | `screens/app/publish/Store.tsx` | `publish.precheck`, `publish.connect`, `publish.rerun`, `publish.sendFixes`, `secrets.save` |
| `/apps/$appId/releases` | `screens/app/publish/Releases.tsx` | `publish.release`, `publish.setFirebase`, `pipeline.decide`, `pipeline.start` |
| `/apps/$appId/marketing`, `/marketing/aso` | `screens/app/publish/Marketing.tsx`, `Aso.tsx` | `publish.marketing`, `docs.open` |
| `/apps/$appId/bugs`, `/security`, `/assets` | `screens/app/publish/Quality.tsx` | `publish.bugs`, `publish.assets`, `docs.read` |
| `/agents`, `/apps/$appId/agents` | `screens/AgentsBoard.tsx` | `sessions.list`, `needs.list`, `accounts.list`, `routing.roles`, `routing.models` |
| `/agents/sessions` (+ app-scoped) | `screens/Sessions.tsx` | `sessions.list`, `accounts.list`, `routing.roles` |
| `/agents/session/$sessionId` (+ app-scoped) | `screens/SessionView.tsx` (+ `components/LiveLog.tsx`, `SessionPanels.tsx`) | `sessions.get`, `sessions.lines`, `sessions.onLine` (subscription) |
| `/agents/usage` (+ app-scoped) | `screens/ModelUsage.tsx` | `sessions.usage`, `sessions.handoffs`, `routing.decisions`, `free.overview`, `cache.stats` |
| `/radar` | `screens/IdeasRadar.tsx` (+ `screens/radar/RadarPanels.tsx`) | `radar.get`, `radar.run`, `radar.runNow`, `radar.setConfig` |
| `/devices` | `screens/DeviceLab.tsx` | `ops.lab`, `ops.thumb`, `ops.logcat`, `ops.runFlows`, `ops.installLatest`, `ops.answer` |
| `/marketplace` | `screens/Marketplace.tsx` | `market.list`, `market.remote`, `market.item`, `market.install`, `learned.list` |
| `/marketplace/new-agent`, `/new-skill` | `screens/CreateItem.tsx` | `market.item`, `market.similar`, `market.wouldLoad`, `market.saveFile`, `market.runEvals`, `market.publish` |
| `/settings/harnesses` (and `/settings/accounts`) | `screens/settings/Harnesses.tsx` | `harnesses.list`, `harnesses.detail`, `harnesses.install`, `accounts.toggles`, `accounts.setOrder` |
| `/settings/connections` | `screens/settings/Connections.tsx` | `connections.list`, `connections.setToken`, `connections.clearToken` |
| `/settings/models` | `screens/settings/Models.tsx` | `routing.roles`, `routing.models`, `routing.setRole`, `routing.preset`, `secrets.status` |
| `/settings/routing` | `screens/settings/AutoRouting.tsx` | `routing.weights`, `routing.setWeights`, `routing.preview`, `routing.decisions` |
| `/settings/crew` | `screens/settings/Crew.tsx` | `library.crew`, `library.status`, `library.sync`, `library.stack`, `library.setStack` |
| `/settings/source-control` | `screens/settings/SourceControl.tsx` | `github.auth`, `github.settings`, `github.setSettings`, `github.log`, `github.confirmOwner` |
| `/settings/providers` | `screens/settings/Providers.tsx` (full width, outside `SettingsLayout`) | `providers.overview`, `providers.test`, `providers.onChange` (subscription), `accounts.setPaused` |
| `/dev` | `screens/Developer.tsx` | `dev.architecture`, `dev.nodeStats`, `dev.file`, `dev.errors`, `dev.launch`, `dev.settings`, `dev.setSetting`, `dev.instruct`, `doctor.events` / `onEvent` |
| `/analytics` | `screens/Soon.tsx` | none (placeholder, milestone M5) |

Paths in the table are relative to `apps/desktop/src/renderer/src/`. The procedure list is what each screen file calls most; child components add more.

## Shell: sidebar, top bar, Rivet panel

Code: `apps/desktop/src/renderer/src/components/Shell.tsx`, `apps/desktop/src/renderer/src/components/RivetPanel.tsx`, `apps/desktop/src/renderer/src/lib/rivet.ts`, `apps/desktop/src/renderer/src/components/LiveNotifications.tsx`

- **Sidebar**: 60px icon rail below the `lg` breakpoint, 224px (`lg:w-56`) above it. Brand mark, the primary nav (`NAV`: Home, Ask Rivet, Analytics, Ideas radar, Agents board, Device lab, Marketplace, Settings, Developer with a "temp" tag), the app list, model lanes (`accounts.list`) and the account. Nav badges come from `needs.list`, live `sessions.list`, `radar.get` / `radar.run` and `ops.devices`.
- **Top bar**: a 56px (`h-14`) header with the page title and a context line (`useTitle`, which reads `apps.list` and `chat.get`), search, the theme toggle, the notifications bell (`notifications.list`) and New app.
- **Main**: `<main className="min-h-0 flex-1 overflow-y-auto px-4 py-6 lg:px-7">` holds the `<Outlet />`. It is the only scroll container, which the sticky system depends on.
- **Command palette**: Ctrl/Cmd+K opens a `cmdk` palette over sessions and apps.
- **Ask Rivet slide-over**: Ctrl/Cmd+J toggles `RivetPanel`. Its open state lives in a tiny external store in `lib/rivet.ts` (`openRivet`, `closeRivet`, `useRivetPanel` via `useSyncExternalStore`); `openRivet({ draft, send, appId })` lets any screen pre-fill or send a message.
- **Notifications**: `useLiveNotifications` subscribes to `notifications.onNew`, shows each one as a toast and refreshes the bell; `window.shipwright.onNavigate` opens the page a desktop notification is about.
- `/about/rivet` renders without the frame (Shell returns a bare `<Outlet />`).

## Sticky system

Code: `apps/desktop/src/renderer/src/components/StickyHeader.tsx`, `apps/desktop/src/renderer/src/components/AppHeader.tsx`

- `StickyHeader` sticks to the top of Shell's `<main>`. It measures how far its parent sits from main's edges so it can bleed edge to edge, sticks at minus main's top padding so nothing shows above it, turns translucent with a backdrop blur and a hairline once the page has scrolled, and publishes its height as the CSS variable `--sticky-h` on `<main>` (ResizeObserver). `contained` keeps it inside its column (Settings, where the section nav sits beside it).
- `stickyRail` is a class string for side rails (Pipeline, Build plan, Memory, Documents, Graph): from `xl` up the rail sticks at `--sticky-h + 16px`, caps its height to the window and scrolls on its own.
- `AppHeader` is every per-app page's header: the app tile (colour from `appTone`), name, sub line, actions and the per-app tab bar, all inside one `StickyHeader`. Its `below` slot renders sub-tabs (the Agents tab) inside the same sticky header so a page never stacks two. `useApp(appId)` reads the app from `apps.list`.

## Theme and tokens

Code: `packages/tokens/src/palette.ts`, `packages/tokens/src/theme.css`, `packages/tokens/scripts/build-theme.ts`, `apps/desktop/src/renderer/src/lib/theme.ts`, `apps/desktop/src/renderer/src/styles.css`

- **Source of truth**: `palette.ts` holds each colour token with a `light` and a `dark` value. `theme.css` is generated from it by `bun packages/tokens/scripts/build-theme.ts` and must not be edited by hand. Components never hard-code colours.
- **CSS**: `theme.css` declares a Tailwind v4 `@theme` block (fonts, radii, type scale) and an `@theme static` block of `--color-*` variables with the light values, then overrides them under `:root[data-theme="dark"]`. Tailwind utilities such as `bg-surface`, `text-ink-2`, `border-border-strong`, `text-plan` map to these variables, so switching theme needs no re-render.
- **Tokens in use**: surfaces `bg`, `surface`, `sunken`, `hover`, `glass`, `code-bg`; lines `border`, `border-strong`; text `ink`, `ink-2`, `ink-3`, `on-ink`; team colours `research`, `plan`, `dev`, `qa`, `ship`, `backend`, `mkt`, most with a `-soft` background.
- **Fonts**: Geist Variable for text and Geist Mono Variable for code (`@fontsource-variable/*`, bundled, so the CSP's `font-src 'self'` covers them).
- **Type scale** (size / line height): `2xs` 10/13, `xs` 11/14, `sm` 12/16, `md` 13/17, `base` 14/18, `lg` 15/20, `xl` 20/26, `2xl` 22/28, `kpi` 26/34 (the large sizes carry negative letter-spacing). The line heights match what the Pencil frames measure.
- **Dark / light / system**: Dark is the default. `index.html` runs an inline boot script that reads `localStorage['shipwright.theme']` and sets `data-theme` and `data-theme-pref` on `<html>` before first paint. `lib/theme.ts` keeps them in step afterwards (`setThemePreference`, `useTheme`), follows OS changes when "System" is picked and syncs other windows via the `storage` event.
- **Helpers**: `tokenVar(token)` gives `var(--color-token)` for SVG and inline styles; `readToken` / `useTokenColors` resolve real colours for canvas drawing (the Graph's d3-force canvas redraws on theme change); `appTone(hex)` maps an app's stored colour to its theme token and soft background.
- `styles.css` imports Tailwind, the tokens theme and `lib/code.css`, and themes native `<select>` popups (`color-scheme: inherit`, option colours from the surface tokens) so dark mode never shows a white menu.

## Shared primitives

Code: `apps/desktop/src/renderer/src/components/ui.tsx`, `apps/desktop/src/renderer/src/components/AgentText.tsx`, `apps/desktop/src/renderer/src/components/CodeBlock.tsx`, `apps/desktop/src/renderer/src/lib/code.css`, `apps/desktop/src/renderer/src/lib/format.ts`

- **`ui.tsx`** is the kit every screen uses: `Panel`, `PanelHeader`, `Card`, `Strip` / `StripCell`, `TableHead`, `Heading`, `Eyebrow`, `PageHeader`, `Tabs`, `Button`, `IconBtn`, `Tag`, `Pill`, `StatePill` (session state → tone via `STATE_TONE`), `Meter`, `Kpi`, `Field`, `inputCls`, `Select`, `Switch`, `Modal`, `Empty`, `Code`, plus identity pieces (`Avatar`, `Mascot`, `ProviderGlyph`, `AVATARS`, `TEAM_DOT`).
- **`Select`** is the only dropdown: a native `<select>` dressed as a themed field with a `ChevronsUpDown` icon, sizes from `SELECT_SIZE`, and an `onValue(value)` shortcut next to `onChange`.
- **`AgentText`** shows an agent's reply as one short line (its question or first meaningful sentence, at most 160 characters, markdown stripped) with a "Show more" toggle. The toggle is a `span role="button"` that stops propagation, so the row around it can still be a link or button. `agentSummary()` gives the short line alone for toasts. Used by the bell, Home's Needs you and activity, and the Pipeline rail.
- **`CodeBlock`** renders a fenced block with Shiki tokens from `useTokens` (`screens/app/workspace/highlight.ts`). Shiki loads lazily (`createHighlighterCore`, JavaScript regex engine, grammars imported on demand, files over 400 kB shown plain) with both GitHub themes; each token carries `--shiki-light` and `--shiki-dark`, and `lib/code.css` picks one by `data-theme`. The same CSS variables (`--code-bg`, `--code-border`, diff add/del colours, `--code-inline-bg`) style the Workspace viewer, diffs and the document editor. In dark mode GitHub's token colours sit on the design's warm near-black (`#0e0e10`) instead of GitHub's blue-black.
- **Markdown**: `screens/app/documents/markdown.tsx` exports `MarkdownView` (react-markdown + remark-gfm) in the design's type: 20/16 px headings, 13/20 body text, hairline tables, task-list checkboxes, fences through `CodeBlock`, and internal links resolved by a `resolve` callback and opened with `onOpen`. It is used by Documents, Releases notes and Design Inspect.
- **`format.ts`**: `cx` (class join), `fmtTokens`, `fmtUsd`, `fmtTime`, `fmtAgo`, `fmtDuration`.

## Data fetching and live updates

Code: `apps/desktop/src/renderer/src/lib/trpc.ts`, `apps/desktop/src/renderer/src/lib/live.tsx`, `apps/desktop/src/renderer/src/components/LiveLog.tsx`, `apps/desktop/src/renderer/src/components/SessionPanels.tsx`

- **Queries**: screens call `useQuery(trpc.router.proc.queryOptions(input))`, often spread with `refetchInterval` (for example Documents and Pipeline poll every 15 s) or `enabled`. Mutations use `useMutation(trpc.router.proc.mutationOptions())` and invalidate by `trpc.router.pathKey()` afterwards.
- **One global subscription**: `LiveUpdates` (mounted once in `main.tsx`) subscribes to `sessions.onChange`. On any session change it waits 400 ms (throttle), then invalidates `sessions`, `spend`, `accounts`, `needs`, `notifications`, `apps`, `routing.decisions` and `routing.usage`. That is why most screens show live state without their own subscription.
- **Screen subscriptions** (`useSubscription(trpc.x.onY.subscriptionOptions(...))`): `sessions.onLine` (LiveLog console and session panels: stored lines from `sessions.lines`, new lines streamed), `chat.onChange` (Ask Rivet thread), `notifications.onNew`, `design.onChange`, `workspace.onChange`, `backend.onChange` and `backend.onJob`, `vault.onActivity` (Graph), `providers.onChange`, `startup.run`, `doctor.onEvent` (Developer debugger).
- Subscriptions on the main side are async generators over Node `EventEmitter`s (`for await ... of on(emitter, 'event', { signal })`), for example `doctor.onEvent` in `apps/desktop/src/main/devapi.ts`.
- Small client state that is not server data lives in plain modules with `useSyncExternalStore` (`lib/rivet.ts`, `lib/theme.ts`, `lib/sessionTabs.ts` for open session tabs). zustand is listed in `apps/desktop/package.json` but nothing under `apps/desktop/src` imports it.

## Main screens and where their data comes from

- **Home** (`screens/Home.tsx`): Needs you (`needs.list`, resolve and snooze), live and recent sessions with pause / resume / stop / fork, spend (`spend.summary`), apps with their documents (`apps.docs`), and notifications.
- **App pipeline** (`screens/app/Pipeline.tsx`): `pipeline.view` returns the phases P0–P7, each step's status, run, lane and cache hit; the page draws phase rows, step rows, lanes, the G5 card and a sticky rail, and starts or changes the pipeline with `pipeline.start` / `setMode` / `setDiscovery`. Deep links: `?gate=g5` scrolls to the G5 sign-off.
- **Documents** (`screens/app/Documents.tsx`): the app's `docs/` tree (`docs.tree`, with front-matter status and owner), a rendered or diff view of one file (`docs.read`), inline edit (`docs.write`) and "open in editor" (`docs.open`). Main refuses any path outside the app's `docs/` folder. `?file=` selects a document.
- **Build plan** (`screens/app/BuildPlan.tsx`): derives the workflow from `pipeline.view` plus routing roles and presets (`buildplan/derive.ts`).
- **Graph** (`screens/app/Graph.tsx`): the app's vault knowledge graph (`vault.graph`) drawn on a canvas with d3-force (`graph/ForceGraph.tsx`), live activity from `vault.onActivity`.
- **Workspace** (`screens/app/Workspace.tsx`): code explorer and viewer over `workspace.roots` (main and module worktrees), GitHub panel, and `?view=database|services` for the backend schema diagram and services.
- **Agents board, Sessions, Session view, Model usage**: the global or app-scoped view of sessions; Session view streams the transcript with `sessions.onLine`; Model usage reads `sessions.usage`, `sessions.handoffs`, `routing.decisions`, `free.overview` and `cache.stats`.
- **Ask Rivet** (`screens/Chat.tsx`, `screens/chat/*`, `components/RivetPanel.tsx`): chats from `chat.list` / `chat.get`, `chat.send` and `chat.stop`, live via `chat.onChange`; proposals Rivet makes are previewed and applied with `chat.preview`, `chat.confirm`, `chat.choose`, `chat.dismiss` and `chat.undo`.
- **Settings** (`screens/settings/SettingsLayout.tsx`): Harnesses, Connections, Models, Auto routing, Crew and Source control are nested routes; Providers is full width.
- **Developer** (`screens/Developer.tsx`): a temporary view of Shipwright itself. Developer view: Docs, Architecture, Debugger, Instruct tabs. Architecture is the map scanned from this repo by `apps/desktop/src/main/devarch.ts` (`dev.architecture`, `dev.nodeStats`, read-only file viewer via `dev.file`); Debugger shows doctor events, errors by class, a session's masked launch and the settings inspector; Instruct starts a read-only Claude session (permission mode `plan`, Read/Glob/Grep only) about a selected node.

## Tests

Code: `apps/desktop/e2e/`

Renderer behaviour is covered by Playwright e2e specs that launch the built Electron app (`out/main/index.js`) against a temporary `SHIPWRIGHT_HOME` seeded through `Store`, with no linked accounts so no paid CLI runs; screenshots go to `apps/desktop/e2e/__screenshots__/actual`. See `apps/desktop/e2e/developer.spec.ts` for the pattern. Unit tests (Vitest) cover main-process and package code; the renderer has no `*.test.ts(x)` files of its own.
