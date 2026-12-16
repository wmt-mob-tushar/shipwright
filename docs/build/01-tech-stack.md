# 1. Tech stack

Versions are the current releases on 2026-12-09 and are pinned when the repo is scaffolded. The Node used for scripts and tests is v22.23; Electron 45 bundles Node 24.

## Summary

| Layer | Choice | Version | Why |
|---|---|---|---|
| Package manager and scripts | Bun workspaces | 1.3.x | Team preference; fast installs and one lockfile |
| Language | TypeScript | 7.0 | Types across UI, IPC and engine |
| Lint and format | Biome | 2.6 | One fast tool replaces ESLint and Prettier |
| Unit tests | Vitest | 5.1 | Fast; runs the engine packages in plain Node |
| E2E tests | Playwright (Electron mode) | 1.65 | Drives the real desktop app and takes screenshots |
| Desktop shell | Electron | 45.6 | Same as MobPilot, so its Node code is reused directly |
| Build | electron-vite (Vite 8) | 6.0 | Main, preload and renderer in one config, with hot reload |
| Packaging | electron-builder | 26.18 | AppImage, deb, Windows installer |
| UI framework | React | 19.3 | |
| Styling | Tailwind CSS v4, with the theme generated from the Pencil variables | 4.3 | Design tokens map 1:1 to utilities |
| Components | shadcn/ui on Radix primitives, restyled to the design | — | Accessible dialogs, selects, switches, tabs and tooltips |
| Icons | lucide-react | 1.89 | The Pencil design uses Lucide-style icons |
| Fonts | Geist and Geist Mono (fontsource) | 5.3 | The design's font variables |
| Command palette, toasts | cmdk, sonner | 1.1, 2.0 | ⌘K search; notifications |
| Routing (UI) | TanStack Router | 1.171 | Typed routes for 37 screens and per-app tabs |
| Server state (UI) | TanStack Query | 5.108 | Caches IPC queries and refetches on events |
| UI-only state | Zustand | 5.1 | Sidebar, dialogs, filters |
| Main ↔ UI | tRPC v11 over Electron IPC (electron-trpc) | 11.36, 1.0 | Typed procedures, plus subscriptions for live session streams |
| Validation | zod | 4.6 | One schema for IPC, storage rows and CLI output |
| State machines | XState | 5.33 | Session lifecycle now; app pipelines and gates in M3 |
| Process supervision | Node `child_process` and execa | 10.2 | Spawn and watch `claude` and `codex` |
| Scheduling | croner | 11.1 | "Pause until the 5-hour window resets", 07:00 radar |
| Storage | **`node:sqlite`** (built into Node and Electron) with SQL migrations | — | No native module to rebuild for Electron, and the same code runs in Vitest |
| Secrets | OS keychain via `@napi-rs/keyring` | 2.1 | N-API, prebuilt, works in Node and Electron; holds app secrets only (not model access); agents only see names |
| Git | simple-git (worktrees from M2/M3) | 4.3 | One worktree per module |
| Charts | Recharts (bars, lines, Sankey) | 3.11 | Model usage, spend, analytics |
| Canvas | React Flow (@xyflow/react) | 13.0 | Workflow canvas and folder graph (M2) |
| Project memory | Markdown vault, CodeGraph (`codegraph init -y --local-only`) | — | Context packs, handoff notes, code search for agents. See 04 |
| Docs in app | react-markdown, remark-gfm; Monaco later | 10.1, 4.0 | Contract viewer and diffs |
| Local proxy (M2, open question) | Fastify on 127.0.0.1:20130 | — | Optional format translation and compression. It needs no keys. See the open question in 04 |
| Admin console (M5) | Next.js 15 and shadcn/ui | — | One console for all apps |

## Decisions and the reasoning behind them

- **Electron, not Tauri.** The whole engine is Node: it spawns CLIs, runs git, reads SQLite and talks to MCP servers. MobPilot already has working Node packages for the Claude CLI, ADB, machine checks and QA tools. Tauri would push all of that into a sidecar process.
- **`node:sqlite` instead of better-sqlite3.** better-sqlite3 is a native module. It must be rebuilt for Electron's ABI, and then it no longer loads in plain Node for tests. `node:sqlite` is built in, synchronous and fast, and runs in both. The storage layer is small (an event log plus projections), so we use plain SQL with zod-parsed rows instead of an ORM.
- **tRPC over IPC.** The UI calls typed procedures such as `sessions.start` and `router.pick`, and subscribes to live streams such as `sessions.events`. There is no hand-written `ipcMain.handle` plumbing, and types flow from engine to UI.
- **XState for lifecycles.** Sessions (and later app pipelines and gates) are explicit state machines, so pause, resume, fork and stop can't reach invalid states. Each transition is persisted as an event, so the app resumes correctly after a crash.
- **No gateway in Milestone 1.** Each session is one CLI process that runs under a signed-in Claude Code or Codex CLI login, chosen through `CLAUDE_CONFIG_DIR` or `CODEX_HOME`. There are no API keys for agents. The built-in proxy (M2) is optional and is flagged as an open question in 04.

## Generated apps (what the agents build, M3+)

| Stack | Defaults |
|---|---|
| Flutter | Riverpod 3 with code generation, go_router, freezed, drift |
| React Native | Expo, Expo Router, Zustand, TanStack Query |
| Native | SwiftUI with `@Observable`; Jetpack Compose with ViewModel and StateFlow |
| Backend | Supabase (default), Node.js with MongoDB or PostgreSQL (NestJS + Prisma), Firebase, or an existing API |
