# Backend: the main process

Everything stateful runs in Electron's main process. `apps/desktop/src/main/index.ts` builds the engine, then the tRPC router, then the window. This page walks the pieces in the order a session meets them. See [overview.md](overview.md) for the map of packages and stores, [tokens.md](tokens.md) for the token savers, and [flows.md](flows.md) for sequence diagrams.

## Engine boot

Code: `apps/desktop/src/main/engine.ts` (`createEngine`), `apps/desktop/src/main/api.ts` (`createApi`)

`createEngine()` runs once, in this order:

1. Creates `SHIPWRIGHT_HOME`, opens the `Store` (`shipwright.db`) and the keychain-backed `Secrets`.
2. Merges the login shell's PATH (desktop launches miss nvm and `~/.local/bin`); the result is saved as `machine.extraPath`.
3. Creates the `Router`, gives it a harness check (a provider whose CLI is not on PATH is skipped, re-checked at most every 30 s), seeds default roles and the crew-builder role.
4. Links the CLIs already signed in on this machine: `~/.claude` (`acc_claude_default`, 4 slots) and `~/.codex` or `$CODEX_HOME` (`acc_codex_default`, 2 slots), unless you removed them (`accounts.unlinked.<id>`). Then builds fallback chains and reads usage.
5. Writes the built-in QA skills to `SHIPWRIGHT_HOME/skills`, indexes the team library and starts a background library sync.
6. Creates the cache (SQLite, plus Redis when `cache.redisUrl` is set), shared knowledge, and memory (vault, context packs, prompt-cache stats).
7. Creates the `SessionManager` with its hooks: `crew` (installs the role's crew into the session folder), `promptRules`, `contextPack`, `launchExtras` (MCP servers, allowed tools, permission mode, token savers), `resumeWarm`, `onUsage`, `onSettled`.
8. Starts the session doctor, the device ask bridge and the Pencil guard.
9. `sessions.reconcile()` marks sessions that were running at shutdown as interrupted; a recheck 5 s later resumes app work by itself. A one-minute timer re-links local logins, refreshes usage readings and runs `sessions.recheck()`.

`createApi(engine)` then creates the pipeline (`createPipeline`) and GitHub (`createGitHub(...).attach()`), syncs login identities every 30 s (one account per email: duplicates are paused), advances the pipeline 1.5 s after any app session ends, and ticks the pipeline every 30 s.

## Sessions

Code: `packages/sessions/src/manager.ts`, `packages/sessions/src/commands.ts`, `packages/sessions/src/harnesses.ts`, `packages/sessions/src/parsers.ts`, `packages/sessions/src/workspace.ts`

A session is one headless CLI conversation, recorded as a `sessions` row with its streamed `session_lines`. States (`SessionState` in `packages/shared/src/index.ts`): `queued`, `starting`, `running`, `pausing`, `paused`, `waiting`, `blocked`, `stopped`, `ended`, `failed`, `interrupted`. Lineage: `new`, `resume`, `fork`, `handoff`.

### Session lifecycle

| Operation | What happens |
|---|---|
| `start(input)` | Unless the caller fixed account and model, asks `router.decide`; no pick throws `NoCapacityError` ("No account can run …"). Builds the context (`context()`): the stable per-role system prompt plus a task preamble (context pack, crew index). Stores the exact launch as `session.<id>.launch` so a failed first turn can be retried as asked. Claude sessions get a fresh `--session-id` UUID. Starts on one login are staggered (`sessions.staggerMs`, default 1500 ms). |
| `resume(id, prompt?)` | Same account and model (warm cache). Messages you queued (`session.<id>.inbox`) go with the prompt; with no prompt it sends a continue line. |
| `send(id, text)` | Delivers now when idle, queues while running (optionally interrupting), or waits for an account. |
| `fork(id)` | A new row (lineage `fork`, `parentId` = original) on the same CLI; the model may change. Default prompt: try a different approach, read `.shipwright/progress.md` first. |
| `switchModel(id, model)` | Same session and transcript on a new model; a running session is paused after its current step first. |
| `pause` / `stop` | SIGINT after the current step (the CLI saves its transcript), SIGTERM after a grace period. |
| refresh (private) | Same row, account and model, fresh CLI context. Triggered when one request's context passes the handoff threshold (Claude only; `compactPct` of `contextWindow` in memory rules, default 70% of 400k). Continues from `.shipwright/progress.md` and `.shipwright/handoffs/`. |
| caps | Per role: `capTurns`, `capFreshTokens`, `capMinutes` (30). Hitting one stops after the step, sets `waiting` and opens an APPROVAL Needs-you item. |

### Limits, handoff and transcripts across logins

When the stream reports a usage limit, `onLimit` signals the router (`rate_limited`, with the window's reset time) and stops the CLI. On exit the session is `waiting` and `handoff(id)` runs:

1. **Same CLI first** (`keepContext`): `router.sameCli` looks for another login of the same CLI that can run the model now. `transferConversation` copies the conversation into that login's folder: Claude's `projects/<cwd-slug>/<id>.jsonl`, or Codex's newest rollout file for the id. A child session (lineage `handoff`) resumes the same CLI session id, so nothing is re-read. Other CLIs return `unknown` and skip this path.
2. **Otherwise** `router.fallback` picks the next target (the role's fallback chain, else a new pick without the failed account). A new session starts with a continue brief: the task's original instructions (`taskBrief`, from the first session of the chain), the last summary, and queued messages. It is recorded as `fresh-same-cli` or `cross-provider` in the handoff log.
3. **No target**: the session stays `waiting` with `session.<id>.wait`; `recheck()` resumes it when an account frees up or the window resets.

### Retry and recovery

A failed exit calls `recover`: up to two retries on the same account after 15 s and 60 s (`retryDelaysMs`), unless the login is expired. After that, or with a broken login, the task is handed off with `why = 'failed'` (no same-CLI path). `recheck()` (every minute) re-checks waiting sessions and resumes `interrupted` app sessions once (`session.<id>.autoResumed`).

### Harness adapters

`commands.ts` (`buildLaunch`) builds Claude Code and Codex commands; `harnesses.ts` builds Gemini CLI, OpenCode, Kimi and Ollama commands for one login folder and parses each stream format into the same events (text, tools, tokens, limits, auth failures). Kimi reports no session id or tokens and cannot resume; Ollama is chat only. Login folders for new accounts are created under `SHIPWRIGHT_HOME/accounts/<id>` (`newLoginDir` in `packages/shared/src/harnesses.ts`).

## Router

Code: `packages/router/src/index.ts`, `packages/router/src/score.ts`, `packages/router/src/roles.ts`, `packages/router/src/assign.ts`, `packages/router/src/health.ts`, `packages/router/src/usage.ts`, `packages/router/src/free.ts`, `packages/router/src/models.ts`

### Scoring

`pick()` is pure. For each (account, allowed model) it first applies hard blocks, then scores the rest:

- **Blocks**: model below the role's tier floor (two failed loops raise the floor by one); locked "must differ" rule (for example tests must use another provider than the code); account expired, paused or cooling; free tier at its limit; all slots busy; window full (used % plus reserve); Lane 1 logins above `pauseLane1AtPct` (90%); Lane 2 keys when `overflowToLane2` is off; monthly key cap.
- **Parts**: quality, cost (plan quota costs about nothing at the margin, keys pay list price), cache (warm if the same account+model ran this task within 55 minutes), headroom, speed.
- **Strategy** per role: `priority` (model order), `cheapest`, `cache`, `headroom`, or the weighted default (quality 0.4, cost 0.25, cache 0.15, headroom 0.15, speed 0.05).
- **Adjustments**: Lane 2 (API keys) minus 0.3 so keys are overflow only; same-family bonus; a crowd penalty (0.06 per start in the last 30 s) spreads parallel starts over logins; free models shift up for light roles.
- If a plan window resets within `resetWaitMinutes` (15) and the only pick is a key (or none), it waits instead.

Every pick, fallback and wait is stored in `route_decisions` with reasons and runners-up.

### Presets, roles and chains

`roles.ts` holds the Balanced role table (models, effort, floor, strategy, caps, why). Presets `thrifty` and `quality` step every role's models down or up one tier and lower or raise effort. `ensureChains()` builds four fallback chains from the logins present (`plan`: opus / gpt-6.2-astra, `build`: sonnet / gpt-6.2-sol, `cheap`: haiku / gpt-6-luna, `vision`), dropping accounts that are gone and keeping ones you excluded out (`chains.excluded`).

### Auto assignment

`assign.ts` maps a preset onto the providers that actually have a usable sign-in: edited roles are kept; models on missing providers are swapped for the closest tier on a present one; the floor drops if nothing reaches it; must-differ rules are relaxed (with a reason) when only one provider exists. `Router.autoAssign` stores the result when the signature (preset, providers, roles, edits) changes and notifies listeners; `apps/desktop/src/main/setupapi.ts` then re-installs every app's crew.

### Free and local tier

`free.ts` is a versioned catalogue of free cloud tiers and local servers. Free models (`free:<provider>/<model>`) run through OpenCode as a custom OpenAI-compatible provider; keys come from the keychain. They are added at pick time only: preferred for light roles (`triage`, `scout-sort`, `scout-shortlist`, `analyst-b`, `store`, `marketing`, `radar`, `summary`, `handoff`) when "Use free providers" is on, and as overflow for roles you opt in. Daily and per-minute limits block them. Settings UI: `apps/desktop/src/main/freeapi.ts`.

### Health, cooling and recovery

`health.ts`: Healthy → (429) Cooling with exponential backoff (5 s base for logins, 3 s for keys, at most 5 minutes; a reported reset time is used when known) → Retrying → Healthy; 401 → Expired (terminal). `Router.signal` feeds these from sessions; `recoverCooled` clears stale "cooling" once the time has passed and no window reads full. Usage windows come from Claude's `rate_limit_event` and Codex rollout `rate_limits` (`usage.ts`).

## Pipeline

Code: `apps/desktop/src/main/pipeline.ts`, `apps/desktop/src/main/modules.ts`, `apps/desktop/src/main/worktrees.ts`, `apps/desktop/src/main/scripts.ts`, `apps/desktop/src/main/stepcache.ts`, `apps/desktop/src/main/audits.ts`

State per app lives in the setting `app.<id>.pipeline`. Each phase is a DAG of steps; every step whose `after` steps are done starts at once. When all steps are done the phase waits at its gate.

| Phase | Gate | Steps (ids) |
|---|---|---|
| P0 Intake | none | Approved when `docs/00-intake.md` exists (written by the new-app intake, `apps/desktop/src/main/newapp.ts`). |
| P2 Research | G2 | `analyst-a`, `analyst-b` (independent), `reconcile` (verdict.md / verdict.json). Skipped when discovery is off. |
| P3 Plan | G3 | `brand:names` + `brand:check` (naming), `pm` (PRD), `architect` (architecture + `docs/05-modules/`), `db-designer`, `threat-model`, `tech-lead` (consistency audit), `libdocs` (Context7 notes), `qa-flow` (testability). |
| P4 Design | G4 | `design-system`, `screens:<module>` per module, `design-review`. Pencil steps hold the `pencil` lock. |
| P5 Build | G5 | `freeze` (module DAG and interface freeze, script), `foundation` + `check:foundation`, per module `dev`, `tests`, `check`, `review`, `merge` (+ `lead:<m>` when the tech lead decides), then post-build: `scan:secrets`, `scan:deps`, `security`, `device:flows`, `qa-device`. |
| P6 Release | G6 | `release:tests`, `release:build`, `release-notes`, `release:audit`, `release-post`; `distribute` (Firebase) runs when you approve G6. |
| P7 Store | G7 | `store:scan`, `store` (guideline pre-check), `store-privacy`, `listing`, `aso:audit`; `submit` at G7, only with Store connect on. |

### Step kinds

- **agent**: a session for the step's role. Its `writes` must exist afterwards.
- **script**: shell commands with no tokens (`scripts.ts` `CHECKS` per stack: pub get, build_runner, format, analyze, test; scanners). Output goes to `.shipwright/logs/<step>.log`. A missing tool skips with a reason.
- **merge**: merges a module worktree; one merge per app at a time (`merge@<appId>` lock).
- Steps can be served from the step cache (`stepcache.ts`) when their inputs are unchanged; see [tokens.md](tokens.md).

### Gates, redo and reject

`decide(appId, phase, 'approved' | 'rejected', comment)`: approving commits `docs/` with a conventional message, emits `gate.decided`, runs any `atGate` steps and starts the next phase. G2 approval also writes shared research. Rejecting needs a comment, invalidates the app's step cache tag and restarts the phase with your comment. A step that ended without its files, or failed, is redone with an explicit note up to `MAX_REDO` (2) times. The tech lead's P3 audit can send blocking issues back to the owning steps once (`MAX_CONSISTENCY_ROUNDS` = 1). `reopenIncomplete` puts a gate whose files vanished back to running.

### Worktrees, merge DAG and the fix loop

In Build every module runs in its own worktree `<app>/.shipwright/worktrees/<module>` on branch `module/<module>` (`worktrees.ts`: unsigned git, no hooks, timeouts). A module's `dev` waits for `check:foundation`, `freeze` and the `merge:` of every module it depends on, so merges follow the module DAG (`modules.ts` reads `docs/05-modules/*.md`, dropping cycle edges).

Fix loop: a failed `check:<m>` is a strike (`MAX_STRIKES` = 3). Strikes 1 and 2 re-run the developer with the failure tail. Strike 3 asks the tech lead (`lead:<m>`: retry, reassign, accept or escalate) before a debugger runs; a further failure blocks only that module. A failing merge gets up to `MAX_MERGE_FIX` (2) merge-fix sessions. After a merge the worktree is removed, `module.merged` is emitted and a blueprint is written to shared knowledge. Bugs from device QA and security go back to their module's loop at most `MAX_BUG_ROUNDS` (2) times.

### Autopilot and hold

App mode is `guided` (default) or `autopilot` (`app.<id>.mode`). `autopilotVerdict` approves only G2 to G5, and only when no check failed, no lane is blocked, the review asked for nothing, no bugs are open, nothing is in Needs you, and budget use is under 80%. G6 (send to testers) and G7 (store submission) always wait for you. When it stops it notifies once with the reasons. Hold (`app.<id>.hold`): `advance` starts nothing new; running steps finish.

## Session doctor

Code: `apps/desktop/src/main/doctor.ts`, `apps/desktop/src/main/devapi.ts` (`doctor.*`)

Listens to every session's `line` and `change` events and fixes common stalls within seconds (setting `doctor.enabled`):

- Permission denial for a safe command inside the session folder → a per-session allow rule (`session.<id>.allow`, added by `engine.ts` at the next launch) and a note; unsafe ones → a note to find another way.
- Path errors → the corrected absolute path. Command not found → the PATH fix, or a Needs-you item with the install command.
- Pencil not reachable → Needs-you to open it.
- A run that ends asking you a question with no outputs → Needs-you; the pipeline's redo waits (`doctor.wait.<id>`) and your answer is sent back (not for non-interactive sessions such as the radar Scout).
- The same error 3 times (`REPEAT_LIMIT`) → pause + Needs-you.

Limits, auth failures and lost transcripts are left to the session manager. Actions are logged as `doctor.action` events.

## Pencil guard

Code: `apps/desktop/src/main/pencilguard.ts`

A step holding the `pencil` lock starts only when Pencil's active document is the app's own `docs/06-design/app.pen` (Pencil's MCP tools act only on the active document). The guard runs the Pencil MCP server as a stdio client, calls `get_app_state`, and parses "Currently active canvas editor". If it is wrong it opens a Needs-you item with steps, re-checks every 30 s, and calls `onReady` so the pipeline starts the step. It never reads or writes `.pen` files. Off with `pencil.guard = false`.

## Device QA

Code: `apps/desktop/src/main/devicelab.ts`, `packages/device/src/`, `apps/desktop/src/device-mcp/`

- `device:flows` is a script step: `runSavedFlows` replays the saved flows in `docs/07-tests/flows` over adb with no tokens and writes `.shipwright/device/flows.json`.
- `qa-device` (agent) is skipped by `deviceAgentSkip` when every saved flow passed and every AC has a flow. Otherwise its prompt lists only the new and failed flows (`flowsBrief`). It explores, saves flows, runs them, and files bugs in `docs/08-bugs/`.
- Both hold the `device` lock. The device MCP server is `out/main/device-mcp.js` (a second Vite entry) run by Electron as Node; each role gets a tool profile (`device`, `audit`, `cases`).
- Ask bridge (`startAskBridge`): the server's `ask_user` / `request_approval` files under `SHIPWRIGHT_HOME/device` become Needs-you items; your answer is written back.
- Device lab screen: devices, thumbnails, recent runs, install newest build, run flows, logcat.

## Harness connectors

Code: `apps/desktop/src/main/harness.ts`, `apps/desktop/src/main/harnessapi.ts`, `apps/desktop/src/main/cli-login.ts`, `apps/desktop/src/main/identity.ts`, `apps/desktop/src/main/providers.ts`, `packages/shared/src/harnesses.ts`

Settings › Harnesses lists every agent CLI, where it was installed from (official, bun, npm, nvm), whether an update exists, and per harness its models, health and logins. Installs run only a command Shipwright built itself, after you confirm, never as root. Browser sign-ins for `supabase`, `gh` and `firebase` run their own CLI under a pseudo-terminal (`cli-login.ts`). `identity.ts` reads which email a Claude or Codex login belongs to from the CLI's own files. `providers.ts` computes Settings › Providers (health, flow, first-token times) from the store without starting anything.

## Ask Rivet: chat and control MCP

Code: `apps/desktop/src/main/chat.ts`, `apps/desktop/src/main/chatapi.ts`, `apps/desktop/src/main/control.ts`, `apps/desktop/src/main/controlbridge.ts`

Rivet is a normal session with role `rivet` (routed, logged, resumable) working in `SHIPWRIGHT_HOME/chats/<id>`. Your messages go to the same CLI session; its text lines become replies and its tool calls the live status line. Chats, messages and proposals are stored in migration-6 tables.

Rivet's session gets the `shipwright` control MCP server (`rivetServers`): a stdio script that forwards `tools/list` and `tools/call` to a loopback HTTP server in main (`127.0.0.1`, random port, random 24-byte token). Tools (`control.ts` `TOOLS`) call the app's own tRPC procedures through the server-side caller. Read tools answer at once (`read_status`, `read_app`, `list_sessions`, `read_needs`, `read_routing`, `read_doc`, …). Action tools (`create_app`, `start_pipeline`, `decide_gate`, `propose_change_set`, `install_skill`, `set_preset`, `propose_push`, …) record a proposal with a button; the change runs only from `chat.confirm` → `applyProposal`. Only clearly safe, reversible actions run directly (pausing a session, putting an app on hold, switching back to guided).

## Learned skills and agents

Code: `apps/desktop/src/main/learned.ts`, `apps/desktop/src/main/learnedapi.ts`, `packages/library/src/learned.ts`

When an app session ends (and once at start for every app), `harvestApp` copies skills and agents that sessions created in the app's `.claude/` (not installed by Shipwright, not already shared) to `SHIPWRIGHT_HOME/shared` as drafts with a `.source.json`. Items with bad front matter, secret-looking content or install-time scripts are skipped; nothing is run. Drafts move draft → approved → retired in Marketplace › Learned. Approved items join matching crews (`adjustCrew`: at most two skills; an agent with `replaces: <role>` leads that role).

## Naming and brand

Code: `apps/desktop/src/main/naming.ts`, `apps/desktop/src/main/namingapi.ts`

In P3 the brand namer writes `docs/10-marketing/names.json`; `brand:check` then runs zero-token checks: App Store and Google Play collisions, domains over RDAP, trademark and social links, ASO keyword fit, title length. Anything not checkable is "not-checked" and scores neutral. Results are cached 24 h in `names-checks.json`; `rankNames` weights them. Picking a name sets `app.<id>.brandName` and rewrites the intake.

## Backend and Supabase

Code: `apps/desktop/src/main/backend.ts`, `apps/desktop/src/main/backend-schema.ts`, `apps/desktop/src/main/backend-supabase.ts`, `apps/desktop/src/main/backend-cli.ts`

Workspace › Database reads the app's schema from whatever it has (SQL migrations, Prisma, Drift/Floor, Sequelize, Laravel, Firestore rules, or `docs/04-database.md`) and shows an ER diagram with RLS per table and where code uses each table. Workspace › Services drives the stack's tooling: Supabase local stack via the CLI, the remote project via the Management API (read-only; SQL only through the read-only endpoint, only `SELECT`/`WITH`), Docker Compose, Firebase emulators. Start and stop run only on a click and stream output.

## Connections

Code: `apps/desktop/src/main/connections.ts`, `apps/desktop/src/main/connect-secrets.ts`, `apps/desktop/src/main/requirements.ts`

Settings › Connections has one row per outside account: `supabase`, `github`, `firebase`, `docker`, `expo`, `codemagic`. Checks are read-only (`--version`, `auth status`, `whoami`, a GET); tokens go to the keychain and are never returned. Other features add rows with `registerConnection`. `requirements.ts` walks role → model → CLI installed → login → MCP tools → services for each phase an app will run, and `syncRequirementNeeds` keeps one Needs-you item per missing thing.

## GitHub

Code: `apps/desktop/src/main/github.ts`, `apps/desktop/src/main/githubapi.ts`, `apps/desktop/src/main/gitflow.ts`

Uses the `gh` CLI signed in on this machine; Shipwright stores no token. Per app: the repo (created automatically if Settings › Source control says so), the branch model (`main` production, `develop`, `feature/<module>`, `release/x.y.z`, `hotfix/*`), conventional commits with a co-author trailer, versions written into pubspec.yaml / app.json / package.json, and CHANGELOG.md (`gitflow.ts`, pure). `attach()` listens to store events: `module.merged` pushes develop; `gate.decided` for P6 approved opens the release PR. Everything that leaves the machine goes through `remote()`, which logs the exact command as a `github.command` event. The push guard blocks held apps, production pushes after the first, and anything the secrets scan flags. There is no force push.

## Other main modules

Code: `apps/desktop/src/main/radar.ts`, `apps/desktop/src/main/publish.ts`, `apps/desktop/src/main/design.ts`, `apps/desktop/src/main/workspace.ts`, `apps/desktop/src/main/ops.ts`, `apps/desktop/src/main/marketplace.ts`, `apps/desktop/src/main/crewbuilder.ts`, `apps/desktop/src/main/essentials.ts`, `apps/desktop/src/main/devarch.ts`

| Module | Role |
|---|---|
| `radar.ts` + `radar-sources/` | Ideas radar: zero-token collectors (Reddit, Hacker News, Product Hunt, app stores, GitHub, YouTube, trends) write a digest; a light Scout session writes `ideas.json`. Schedule off by default. |
| `publish.ts` | P6/P7 data: store-rule catalogue (`store-rules.json`), script checks, pre-check, release notes, marketing files. Does not call App Store Connect, Play Console or Firebase itself. |
| `design.ts` | Reads `docs/06-design` for the design viewer and serves `shipwright-design://` images. |
| `workspace.ts` | Read-only code view of an app or a module worktree; paths are resolved inside the root and refused if they leave it. |
| `ops.ts` | Spend and token reports per app, phase, role and model. |
| `marketplace.ts`, `crewbuilder.ts`, `essentials.ts` | skills.sh search and install, generating agents/skills with a `crew-builder` session, and recommended essentials (Context7, caveman, RTK). |
| `devarch.ts` | The Developer view's architecture scan of this repo (live, or `out/main/architecture.json` written at build time). |
