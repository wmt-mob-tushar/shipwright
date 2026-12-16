# Architecture overview

Shipwright is an Electron desktop app that turns an idea into a built, tested and store-ready mobile app by running AI coding CLIs (Claude Code, Codex and others) as headless sessions. The **main process** owns everything stateful: one SQLite database, the session manager that spawns CLIs, the router that picks an account and model for every session, and the app pipeline (phases P0 to P7 with gates you approve). The **renderer** is a React UI that talks to main only through one typed tRPC router over IPC. Most of the logic lives in `packages/*` (pure, testable libraries); `apps/desktop/src/main/*` wires them together and exposes them as tRPC procedures.

Read next: [backend.md](backend.md) (main process in depth), [frontend.md](frontend.md) (renderer), [tokens.md](tokens.md) (how token use is kept low), [flows.md](flows.md) (sequence diagrams).

```mermaid
flowchart LR
  R["Renderer (React 19)"] -- "tRPC over IPC (electron-trpc)" --> M["Main process"]
  P["Preload"] --> R
  M --> DB[("shipwright.db (node:sqlite)")]
  M --> K["OS keychain"]
  M --> H["SHIPWRIGHT_HOME folders"]
  M -- spawn --> C["Agent CLIs: claude, codex, gemini, opencode, kimi, ollama"]
  C -- stdio MCP --> X["MCP servers: codegraph, pencil, device, context7, shipwright control"]
  M --> A["App folders, one per app"]
  C --> A
```

## Processes

Code: `apps/desktop/src/main/index.ts`, `apps/desktop/src/preload/index.ts`, `apps/desktop/src/renderer/src/main.tsx`

| Process | Entry | What it does |
|---|---|---|
| Main | `apps/desktop/src/main/index.ts` | Waits for Electron, builds the engine (`createEngine`), registers the tRPC IPC handler (`createIPCHandler({ router: createApi(engine) })`), the read-only `shipwright-design://` protocol for design images, the window, and desktop notifications from `store.onNotify` (off with `SHIPWRIGHT_NO_OS_NOTIFY=1`). |
| Preload | `apps/desktop/src/preload/index.ts` | Exposes only `window.shipwright` = `{ platform, user, onNavigate }` (the "open this page" signal from a clicked notification). electron-trpc registers its own preload for IPC. |
| Renderer | `apps/desktop/src/renderer/src/main.tsx` | React 19 + TanStack Router/Query + Tailwind v4. See [frontend.md](frontend.md). |

The window uses `contextIsolation: true`, `sandbox: false`, a dark background (`#111113`) so resizes never flash light, and denies `window.open` (links open in the system browser).

## Packages

Code: `packages/*/src/index.ts`

Each package is a workspace library (`@shipwright/<name>`). Internal dependencies are taken from each `package.json`.

| Package | Owns | Depends on |
|---|---|---|
| `@shipwright/shared` (`packages/shared`) | Zod schemas and types shared by every layer: `Provider`, `AccountKind`, `Effort`, `SessionRow`, `RoleConfig`, route decisions, the harness catalogue (`harnesses.ts`), crew types, `summarizeAgentText`. | none |
| `@shipwright/store` (`packages/store`) | The SQLite database (`node:sqlite` `DatabaseSync`, WAL, foreign keys on) and its migrations; settings, events, sessions, lines, needs, notifications, usage, chats. Emits `onNotify` / `onEvent`. | shared |
| `@shipwright/router` (`packages/router`) | Picking an account + model per session: scoring (`score.ts`), model catalogue (`models.ts`), role presets (`roles.ts`), auto assignment (`assign.ts`), account health (`health.ts`), usage windows (`usage.ts`), free and local providers (`free.ts`). | shared, store |
| `@shipwright/sessions` (`packages/sessions`) | `SessionManager` (`manager.ts`): spawning CLIs, stream parsing, limits, handoff, retry, resume, fork; launch commands (`commands.ts`), adapters for Gemini/OpenCode/Kimi/Ollama (`harnesses.ts`), prompt assembly (`workspace.ts`). | shared, store, router, secrets, qa-kit |
| `@shipwright/secrets` (`packages/secrets`) | OS keychain access (service `shipwright`, via `@napi-rs/keyring`). Callers get names, never values, except `inject` (env for one spawned process). | none |
| `@shipwright/cache` (`packages/cache`) | Key/value cache with TTLs and tags: SQLite tier (`cache_entries`) plus optional Redis tier (`cache.redisUrl`). Used by the step cache and shared knowledge. | store |
| `@shipwright/library` (`packages/library`) | The team library (agentic-coding-guidelines clone): indexing, crews per role and stack, installing skills/agents into a session folder, the marketplace catalogue, learned-item reuse. | none |
| `@shipwright/vault` (`packages/vault`) | The project vault graph (markdown links, front matter, imports) and the context pack builder (8k tokens by default). | none |
| `@shipwright/device` (`packages/device`) | Android control over adb (ported from MobPilot), saved flows, UI tree parsing, the built-in device MCP server and per-role tool profiles. | machine |
| `@shipwright/machine` (`packages/machine`) | First-run machine checks, CLI lookup (`findBin`), login-shell PATH merge, Android SDK discovery. | shared |
| `@shipwright/qa-kit` (`packages/qa-kit`) | Built-in QA/security/store skills (bundled in `skills.gen.ts`), the QA playbook and the untrusted-content rule. | none |
| `@shipwright/tokens` (`packages/tokens`) | Design tokens: the light/dark palette, theme CSS, and the theme boot script. (Design tokens, not LLM tokens.) | none |

## Data stores

### SQLite (`shipwright.db`)

Code: `packages/store/src/index.ts`, `packages/store/src/migrations.ts`

One file at `<SHIPWRIGHT_HOME>/shipwright.db`. Migrations are append-only (recorded in `schema_migrations`).

| Table | Migration | Holds |
|---|---|---|
| `events` | 1 | Append-only event log (`type`, `app_id`, `subject`, JSON `data`): session transitions, `module.merged`, `gate.decided`, `doctor.action`, `github.*`. |
| `apps` | 1 | Registered apps: name, folder path, status, budget, colour. |
| `accounts` | 1 | Logins and keys: kind, config folder, keychain name, health, `cooling_until`, failures, reserve %, slots, monthly cap. |
| `usage` | 1 | Latest usage window readings per account (`5h`, `7d`, `month_usd`). |
| `roles`, `chains` | 1 | Role configs (JSON) and fallback chains per routing role. |
| `sessions`, `session_lines` | 1 (+5) | One row per CLI session (tokens, cost, state, lineage, command; `first_token_ms` from migration 5) and its streamed lines. |
| `route_decisions` | 1 | Every router pick, fallback or wait, with reasons and runners-up. |
| `needs_you` | 1 | Items waiting on a person (approvals, secrets, accounts, questions). |
| `notifications` | 1 (+3) | The in-app feed (`link` added in migration 3). |
| `spend_daily`, `usage_hourly` | 1, 2 | Spend per day and token use per hour/role/model, including cache reads/writes and `saved_usd`. |
| `settings` | 1 | Key/value JSON. Much state lives here, for example `app.<id>.pipeline`, `app.<id>.stack`, `session.<id>.launch`. |
| `context_packs` | 2 | What each session's first-message context pack contained and left out. |
| `cache_entries`, `cache_savings` | 4 | The step/knowledge cache and what each hit saved. |
| `chats`, `chat_messages`, `chat_proposals` | 6 | Ask Rivet conversations and the proposals Rivet makes. |

### SHIPWRIGHT_HOME folders

Code: `apps/desktop/src/main/engine.ts` (`SHIPWRIGHT_HOME`), plus the modules named below

`SHIPWRIGHT_HOME` is `$SHIPWRIGHT_HOME` or `~/.shipwright`. Apps themselves live elsewhere: `$SHIPWRIGHT_APPS_DIR`, setting `apps.parentDir`, or `~/shipwright-apps` (`apps/desktop/src/main/api.ts`).

| Folder | Written by | Holds |
|---|---|---|
| `shipwright.db` | store | The database. |
| `accounts/<id>/` | `api.ts` (browser sign-in) | Config folders for extra CLI logins Shipwright created. |
| `library/agentic-coding-guidelines/` | `engine.ts` (`syncLibrary`) | Read-only clone of the team library. |
| `skills/` | `engine.ts` (`installBuiltInSkills`) | Built-in QA skills from qa-kit. |
| `shared/` | `knowledge.ts`, `learned.ts`, `libdocs.ts`, `crewapi.ts` | Cross-app knowledge: `blueprints/`, `research/`, `skills/`, `agents/`, `libdocs/`. |
| `mcp/` | `tools.ts` (`mcpLaunch`) | Per-launch MCP config files. |
| `claude/` | `tokens.ts` (`tokenLaunch`) | Per-session `--settings` files (RTK hook). |
| `chats/<id>/` | `chatapi.ts` | Ask Rivet working folders and attachments. |
| `radar/<date>/` | `radar.ts` | Ideas radar runs (`signals.json`, `analysis.json`, `digest.md`, `ideas.json`). |
| `device/` | `devicelab.ts` (`deviceControl`) | Control files for the device server's ask_user / request_approval bridge. |
| `dev-instruct/` | `devapi.ts` | Working folder for Developer view Instruct sessions. |

Inside each app folder Shipwright keeps `.shipwright/` (progress, handoffs, logs, `worktrees/<module>`, `libdocs/`) next to the app's `docs/` contracts.

### OS keychain

Code: `packages/secrets/src/index.ts`, `apps/desktop/src/main/connect-secrets.ts`

API keys and service tokens (Context7, Supabase, Codemagic, free-tier keys, Store connect keys) are stored under service `shipwright`. The database keeps only the keychain name (for example `accounts.key_name`). Values are injected into one spawned process's env at launch (`secrets.inject`). Under tests (`SHIPWRIGHT_TEST_SECRETS=1`) connection tokens live in memory instead. CLI logins (Claude Code, Codex, gh, supabase, firebase) keep their own credentials in their own folders; Shipwright never sees passwords.

## IPC: one tRPC router

Code: `apps/desktop/src/main/trpc.ts`, `apps/desktop/src/main/api.ts`, `apps/desktop/src/renderer/src/lib/trpc.ts`

- `trpc.ts` creates the single `t` instance (`initTRPC.create({ transformer: superjson, isServer: true })`). Every router is built from it so they merge.
- `createApi(engine)` in `api.ts` builds one `t.router({...})`. Feature modules return plain objects of routers that are spread in: `chatRouters`, `crewRouters`, `learnedRouters`, `setupRouters`, `providerRouters`, `harnessRouters`, `freeRouters`, `namingRouters`, `devRouters`, `backendRouters`, `githubRouters`, `connectionsRouters`, `requirementsRouters`. `api.ts` itself defines `machine`, `accounts`, `routing`, `sessions`, `apps`, `needs`, `secrets`, `notifications`, `spend`, `shell`, `pipeline`, `publish`, `docs`, `vault`, `design`, `cache`, `memory`, `library`.
- `AppRouter = ReturnType<typeof createApi>` is imported as a type by the renderer; there is no hand-written API contract.
- `index.ts` hands the router to `createIPCHandler` (electron-trpc main). The renderer uses `ipcLink({ transformer: superjson })` and `@trpc/tanstack-react-query` (`useTRPC()`).
- Subscriptions are async generators that wrap Node event emitters with `on(emitter, 'event', { signal })`, for example `doctor.onEvent` in `devapi.ts`. Files with subscriptions: `api.ts`, `chatapi.ts`, `backend.ts`, `providersapi.ts`, `devapi.ts`.
- After building the router, `api.ts` creates a server-side caller (`t.createCallerFactory(api)({})`). Ask Rivet's control tools call the same procedures through it, so their logic is never duplicated.

| Router file | Namespaces |
|---|---|
| `apps/desktop/src/main/api.ts` | `machine`, `accounts`, `routing`, `sessions`, `apps`, `needs`, `secrets`, `notifications`, `spend`, `shell`, `pipeline`, `publish`, `docs`, `vault`, `design`, `cache`, `memory`, `library` |
| `apps/desktop/src/main/chatapi.ts` | `chat` |
| `apps/desktop/src/main/crewapi.ts` | `crew`, `market`, `radar` |
| `apps/desktop/src/main/learnedapi.ts` | `learned` |
| `apps/desktop/src/main/setupapi.ts` | `setup` |
| `apps/desktop/src/main/providersapi.ts` | `providers`, `startup` |
| `apps/desktop/src/main/harnessapi.ts` | `harnesses` |
| `apps/desktop/src/main/freeapi.ts` | `free` |
| `apps/desktop/src/main/namingapi.ts` | `naming` |
| `apps/desktop/src/main/devapi.ts` | `doctor`, `dev` |
| `apps/desktop/src/main/backend.ts` | `backend` (with `backend.supabase`) |
| `apps/desktop/src/main/githubapi.ts` | `github` |
| `apps/desktop/src/main/connections.ts` | `connections` (with `connections.login`) |
| `apps/desktop/src/main/requirements.ts` | `requirements` |

## External CLIs

Code: `packages/shared/src/harnesses.ts`, `packages/sessions/src/commands.ts`, `packages/sessions/src/harnesses.ts`, `apps/desktop/src/main/devarch.ts`

| CLI | Used for |
|---|---|
| `claude` (Claude Code) | Agent sessions (`-p`, stream-json, `--session-id`, `--resume`, `--strict-mcp-config`). Primary provider. |
| `codex` | Agent sessions (`codex exec`, resume by rollout id). |
| `gemini`, `opencode`, `kimi`, `ollama` | Agent sessions through the adapters in `packages/sessions/src/harnesses.ts`. Free and local models run through OpenCode. Kimi and Ollama cannot resume. |
| `copilot`, `cursor`, `aider`, `amp`, `droid` | Listed and detected in Settings › Harnesses only: no headless adapter (`packages/shared/src/harnesses.ts`). |
| `git`, `gh` | Worktrees and merges (`worktrees.ts`); GitHub repos, pushes, release PRs (`github.ts`). |
| `adb` | Device control (`packages/device`). |
| `flutter`, `dart`, `bun`, others | Zero-token script steps (`scripts.ts`). |
| `supabase`, `docker`, `firebase`, `eas` | Workspace › Services and Settings › Connections checks (`backend-cli.ts`, `connections.ts`). |
| `rtk` | Compact shell output hook for agent sessions (`tokens.ts`). |

The Developer view's map lists `claude`, `codex`, `copilot`, `opencode`, `kimi`, `gemini`, `ollama` as CLI nodes (`CLIS` in `devarch.ts`).

## MCP servers given to sessions

Code: `apps/desktop/src/main/tools.ts`, `apps/desktop/src/main/controlbridge.ts`, `packages/device/src/mcp/`

| Server | Who gets it (defaults) | Notes |
|---|---|---|
| `codegraph` | every role (`tools.codegraph.roles: ['*']`) when the folder is indexed | Code graph queries. |
| `pencil` | `design-system`, `screens` | Pencil desktop app MCP binary (`tools.pencil.command`). |
| `device` | `qa-device`, `qa-flow`, `security`, `store` | Built-in server: `out/main/device-mcp.js`, run with Electron as Node. Tool set per role profile (`device`, `audit`, `cases`). |
| `context7` | architect, tech-lead, developers, db-designer, debugger, reviewer, qa-tests, crew-builder | `npx -y @upstash/context7-mcp`; optional `CONTEXT7_API_KEY` from the keychain. |
| `shipwright` (control) | role `rivet` only | stdio script that forwards to a loopback HTTP port in main, guarded by a random token. |

Claude sessions load only these (`--strict-mcp-config`); Codex gets `-c mcp_servers.<name>…` overrides.
