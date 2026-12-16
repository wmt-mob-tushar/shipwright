# 2. Architecture

## Processes

```
┌──────────────────────────── Electron app ────────────────────────────┐
│ Renderer (React)            Preload             Main process (Node)    │
│  screens, TanStack Router ── tRPC over IPC ──►  engine host            │
│  TanStack Query, Zustand    (exposes the link)   ├─ router  (picks)    │
│                                                  ├─ sessions (CLIs)    │
│                                                  ├─ machine  (checks)  │
│                                                  ├─ store (node:sqlite)│
│                                                  └─ secrets (keychain) │
└───────────────────────────────────────────────────┬───────────────────┘
                                                    │ spawn, env, stdio
                     claude -p … --output-format stream-json     codex exec --json …
                     (one process per session, in the app's working directory)
```

- **Renderer.** The UI only: screens, forms and charts. It holds no secrets and spawns no processes.
- **Main process.** Hosts the engine packages and the tRPC router. It is the only place that spawns CLIs, reads the keychain or writes SQLite.
- **CLI sessions.** Plain `claude` and `codex` processes, signed in on this machine. Shipwright passes the account through `CLAUDE_CONFIG_DIR` or `CODEX_HOME`. It never passes an API key. It reads their JSON event stream from stdout.

## Packages

| Package | Job | Depends on |
|---|---|---|
| `packages/shared` | zod schemas and types: Session, Account, Role, RouteDecision, NeedsYou, Budget, Phase, Gate | zod |
| `packages/tokens` | Design tokens from the Pencil variables: a Tailwind theme CSS and TS constants; Rivet avatars | — |
| `packages/store` | `node:sqlite` database, migrations, append-only event log, projections and queries | shared |
| `packages/secrets` | Keychain wrapper: `set(name, value)`, `has(name)`, `inject(names) → env` | @napi-rs/keyring |
| `packages/machine` | First-run checks and fixes (based on MobPilot `doctor`): claude, codex, firebase, adb, maestro, Xcode/Codemagic, Pencil MCP, PATH | shared |
| `packages/router` | Plan logins (`loginAccounts()` ignores old key rows), usage readers, cooldowns, fallback chains, scoring, locked rules, budgets, decision log | shared, store |
| `packages/vault` | Markdown vault index: notes, wikilinks, CodeGraph file imports, context-pack builder, session read/wrote touches | — |
| `packages/library` | The team agentic-coding-guidelines crew: agents, skills and guidelines per role (see [10-team-library.md](10-team-library.md)) | shared, store |
| `packages/sessions` | Claude and Codex adapters, stream parsers, lifecycle machine, workspace preparation, transcript import, memory hooks (context pack, launch extras, warm resume, settle, usage) | shared, store, router, secrets |
| `apps/desktop` | Electron main, preload and renderer; tRPC routers that call the packages | all |

Engine packages never import from `apps/desktop`, so they can be tested in plain Node with Vitest.

## How a click becomes a session (New session → Start)

1. **UI.** The New session dialog calls `router.preview({ app, role, task })`.
2. **Router.** It scores every allowed (login, model) pair: quality fit, cost, cache warmth, quota headroom and speed. It applies the locked rules and returns the pick, its reasons and the exact command. It writes a `route.decided` event.
3. **UI.** The dialog shows "WHAT WILL RUN" and the estimate. On Start, it calls `sessions.start(preview)`.
4. **Sessions.**
   - Prepares the working directory: the role's guides, the QA playbook for QA roles, team learnings, and a `CLAUDE.md` index (MobPilot's `ensureAgentWorkspace` pattern).
   - Builds the context pack (see 04, Memory and cache), writes the MCP config (including CodeGraph), then spawns the CLI with the login's environment. App secrets named by the task come from `secrets.inject`, so they are never written to disk.
   - Writes `session.started`.
5. **Streaming.** Every stdout JSON line is parsed into a normalized event (tool call, text, tokens, cost, rate limit, error), stored, and pushed to the UI through `sessions.events`.
6. **Caps.** Turns, fresh tokens and minutes are checked on every event. At 100% the session is stopped after its step and a Needs-you APPROVAL item opens.
7. **Rate limits.** A 429 marks the account Cooling. The router picks the next target in the chain and writes `route.fallback`. The task resumes there, or waits for the window to reset.
8. **End.** A summary is stored, the transcript path is recorded, and `session.ended` is written.

## Local logins

`engine.linkLocalLogins()` runs at start and every 60 s. It links `~/.claude` as `acc_claude_default` and `~/.codex` as `acc_codex_default` when their credential files exist. Removing one sets `accounts.unlinked.<id>`, so it is not linked again.

## Event log

Every change is an append-only event. Screens read *projections*, which are tables kept up to date from the events:

- `sessions`, `accounts`, `needs_you`, `notifications`, `spend_daily`, `route_decisions`, `usage_hourly` and `context_packs`.

After a crash, the main process replays only the events newer than each projection's checkpoint. Running sessions found in the log are reconciled with their live process ids, or marked Interrupted and resumable.

## IPC surface (tRPC routers)

| Router | Procedures |
|---|---|
| `machine` | `check()`, `fix(id)` |
| `accounts` | `list()`, `refresh()`, `currentLogins()`, `addLogin({provider, label, owner, mode})` with mode `current` / `browser` / `terminal`, `loginStatus()`, `loginCode()`, `openLoginUrl()`, `cancelLogin()`, `update()`, `setPaused()`, `remove()`, `toggles()`, `setToggles()`, `chains()`, `setOrder()`. No `addKey`. |
| `router` | `roles()`, `setRole()`, `preset()`, `preview()`, `simulate()`, `decisions()`, `chains()` |
| `sessions` | `list()`, `get()`, `start()`, `pause()`, `resume()`, `fork()`, `stop()`, `importFromClaudeHome()`, subscription `events()` |
| `apps` | `list()`, `register(path)`, `pause()`, `stop()` |
| `needsYou` | `list()`, `saveSecret()`, `decide()`, `snooze()`, `markDone()` |
| `notifications` | `list()`, `markAllRead()`, subscription `feed()` |
| `spend` | `today()`, `month()`, `byModel()` |
| `vault` | `graph({appId, fresh})`, `note({appId, id})`, `reindex()`, `openNote()`, `openInObsidian()`, `openPath()` |
| `memory` | `overview({appId})`, `setRules()`, `rebuildPacks({appId})`, `prewarm({appId, role})` |
