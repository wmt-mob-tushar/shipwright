# Review: Agent Orchestrator ("Orchestrator") v0.15.10

Research date: 2026-12-10. Reviewed for Shipwright's parallel ACP adapter work and the wider roadmap.

## 0. Source, version and licence

| Item | Finding | Source |
|---|---|---|
| Bundle reviewed | Electron AppImage, `productName` "Orchestrator", `version` 0.15.10, Electron 44.7.0 | bundle `package.json`, `version` |
| Matching source | `OrchestratorInc/agent-orchestrator`, tag `v0.15.10` (commit `cfeeb1d`, released 2026-12-06). The bundle's auto-updater points at this repo | bundle `resources/app-update.yml`; <https://github.com/OrchestratorInc/agent-orchestrator/releases/tag/v0.15.10> |
| The URL in the brief | `github.com/aoagents/agent-orchestrator` now **redirects to `aoagents/ReverbCode`**, a separate, smaller Go rewrite (zellij runtime, 23 TUI adapters, no ACP, no chat host). It is not the code in the bundle | <https://github.com/aoagents/ReverbCode> `README.md` |
| Licence | The bundle's `package.json` says `"license": "MIT"`, but the repo's root `LICENSE` at `v0.15.10` is **Apache-2.0**, and GitHub reports Apache-2.0. Treat the code as Apache-2.0 (attribution and NOTICE rules apply) unless the authors say otherwise. This doc quotes no code, only identifiers and flags | <https://github.com/OrchestratorInc/agent-orchestrator/blob/v0.15.10/LICENSE> |
| Bundled third-party | `resources/acp-runtime` pins `@agentclientprotocol/claude-agent-acp` 0.70.0 plus its own Node 22.23.5; `resources/tmux` is tmux 3.5a; `resources/agent-browser` is agent-browser 0.38.1 (Apache-2.0) | bundle `resources/acp-runtime/package.json`, `.ao-acp-runtime.json`, `resources/tmux/VERSIONS.json`, `resources/agent-browser/.license-version` |

**How to read the citations.** Unless a full URL is given, a path such as `backend/internal/adapters/chatdriver/acp/driver.go` means `https://github.com/OrchestratorInc/agent-orchestrator/blob/v0.15.10/<path>`. "Bundle" means the extracted AppImage. No binaries or scripts from the bundle were run.

---

## 1. Architecture

### 1.1 Processes and binaries

| Component | What it is | Talks to | Source |
|---|---|---|---|
| `ao` (Go) | Long-running daemon plus a thin CLI. Every CLI command is an HTTP call to the daemon | REST, SSE and WebSocket on `127.0.0.1:3001` (`DefaultPort`) | `backend/internal/config/config.go`; `docs/architecture.md` ("Load-Bearing Rules" 5 and 6) |
| Electron app | Supervisor plus React 19 renderer (TanStack Router and Query, xterm, Zustand). Main process starts the daemon and discovers its port | Typed `openapi-fetch` client generated from the daemon's OpenAPI spec; SSE `GET /api/v1/events` with `Last-Event-ID` replay; WebSocket `/mux` for terminals | bundle `package.json`; `frontend/src/main/`; `docs/architecture.md` (System overview, Terminal multiplexing) |
| `ao-chat-host` | Detached per-session host that owns a Chat provider process (Codex `app-server` or any ACP agent), so a daemon or app restart does not stop an in-flight turn | Daemon connects over an ephemeral loopback TCP port, authenticated with a 256-bit capability in a mode-0600 descriptor under `~/.ao/data/chat-hosts/<session>/`. One controller at a time; 32 MiB replay buffer; unanswered provider requests (approvals) are retained and replayed | `backend/cmd/ao-chat-host/main.go`; `backend/internal/adapters/chatdriver/persistenthost/`; `docs/adr/0003-persistent-chat-provider-host.md` |
| `ao-mcp` | Small stdio MCP server (hand-written newline-delimited JSON-RPC 2.0) passed to every Chat session. Tools: `html_preview`, `html_render`, and computer-use tools such as `list_windows`, `get_window_state` when enabled | Calls the daemon's loopback API using `AO_SESSION_ID`, `AO_RUN_FILE`, `AO_DATA_DIR`; never receives credentials | `backend/cmd/ao-mcp/main.go`; `backend/internal/mcpserver/server.go`, `cua.go`; `backend/internal/session_manager/chat_spawn.go` (`mcpServerCommand`) |
| ACP runtime | Pinned `claude-agent-acp` bridge plus Node, used **only for Claude Code**. Other ACP agents are the user's own CLIs | stdio JSON-RPC | bundle `resources/acp-runtime/`; `backend/internal/adapters/chatdriver/claudeacp/driver.go` (`resolveRuntime`, `AO_ACP_RUNTIME_DIR`, `AO_CLAUDE_ACP_COMMAND`) |
| Terminal runtime | TUI sessions run in a native PTY host (ConPTY on Windows); bundled tmux is the legacy or fallback runtime | PTY host dials the daemon's mux over loopback; clients attach over WebSocket | `docs/architecture.md` (Terminal architecture); `backend/internal/tmuxbin/` |
| Browser bridge | (a) Electron `WebContentsView` per session driven over CDP; (b) the "Orchestrator Browser Bridge" Chrome extension (MV3, `nativeMessaging`, `debugger`, `tabGroups`) reaching the daemon through native-messaging host `dev.ao.browser_bridge` (`ao browser-host`); (c) agent-browser with a CDP bridge | Dedicated socket `browser.sock` (named pipe on Windows), separate from control routes; no open remote-debugging port | `docs/architecture.md` (Browser runtime bridge); `backend/internal/browserchrome/chrome.go`; bundle `resources/browser-extension/manifest.json`; `frontend/src/main/agent-browser-runtime.ts` |
| Mobile | Expo app via an opt-in authenticated LAN listener (and Cloudflare tunnel) | REST, SSE, mux | `docs/adr/0001-lan-listener-for-mobile.md`, `0004-cloudflare-tunnel-for-remote-mobile-access.md` |

### 1.2 Backend shape

- **Ports and adapters.** Core code depends on `backend/internal/ports/`; adapters (agent, chat driver, runtime, workspace, SCM, tracker, reviewer) are leaves (`docs/architecture.md`, "Port-based design", rule 8).
- **Durable facts, derived status.** Only a few facts are stored (`activity_state`, `is_terminated`, session mode and generation, PR, check and comment rows). Display status (`working`, `needs_input`, `ci_failed`, `mergeable`, …) is computed on read (`docs/architecture.md`, "Mental model", "Status derivation").
- **CDC.** SQLite triggers append to `change_log`; a poller and broadcaster fan out to SSE (`backend/internal/cdc/`; `docs/architecture.md`, "Change data capture").
- **Two session modes.** TUI (agent CLI in a PTY, activity from the agent's own hooks calling `ao hooks <agent> <event>`) and Chat (native protocol controller: ACP or Codex `app-server`). A session can be handed between modes without a new session (`docs/architecture.md`, "Session interface handoff"; `backend/internal/adapters/agent/claudecode/hooks.go`).
- **All state under `~/.ao`** (rule 4). Hooks files that adapters write must be git-ignored (rule 9).

---

## 2. How it connects to each agent CLI

### 2.1 Which protocol per CLI (Chat mode)

`backend/internal/adapters/chatdriver/registry/registry.go` is the whole gate: a harness with no entry there is TUI-only.

| CLI | Chat transport | Launch command (v0.15.10) | Notes | Source |
|---|---|---|---|---|
| Claude Code | ACP via bundled `claude-agent-acp` 0.70.0 | `node <runtime>/node_modules/@agentclientprotocol/claude-agent-acp/dist/index.js`, env `CLAUDE_CODE_EXECUTABLE=<user's claude>` | Needs Node ≥ 22. Standing instructions go in `session/new` `_meta.systemPrompt` as `{type:"preset", preset:"claude_code", append:…}` (keeps Claude's own prompt). Sets `CLAUDE_CODE_ENABLE_TODO_TOOLS=1`, `CLAUDE_CODE_ENTRYPOINT=agent-orchestrator`, `CLAUDE_CODE_ARTIFACT=0`, and `ANTHROPIC_CUSTOM_MODEL_OPTION` / `CLAUDE_MODEL_CONFIG` for model lists. Mode ids: `acceptEdits`, `auto`, `bypassPermissions` (default leaves the user's mode) | `chatdriver/claudeacp/driver.go` (`claudeACPLaunchEnv`, `claudeSessionMeta`, `claudeSessionMode`, `resolveRuntime`) |
| Codex | **Not ACP.** Codex's own `app-server` JSON-RPC | `codex app-server` (managed accounts add `-c cli_auth_credentials_store="file"`) | Accept-edits and auto map to `approvalPolicy:"on-request"` + `workspace-write`; other modes map to `never` + `danger-full-access`. Auto adds Codex's `auto_review` approval reviewer | `chatdriver/codexappserver/driver.go` (`approvalSettings`, `approvalReviewer`), `account.go` |
| Gemini CLI | **Not registered for Chat.** TUI only | TUI: `--prompt-interactive`, `--resume`, `--skip-trust`, `--model`; minimum Gemini 0.60.0 | A live test only checks that `gemini --help` lists `--acp`, then fails on purpose until a full conformance matrix (initialize/auth, load, streaming, permissions, cancel, restart, replay) passes | `docs/gemini-cli.md`; `chatdriver/geminiacp/live_test.go`; `adapters/agent/gemini/version.go` |
| Qwen Code | Native ACP | `qwen --acp [--approval-mode auto-edit\|auto\|yolo] [--model M] [--append-system-prompt P]` | Minimum 0.16.0. Qwen's own default is `auto`, so AO selects mode `default` explicitly. Qwen asks the user questions through `session/request_permission`, which AO special-cases | `chatdriver/qwenacp/driver.go`, `version.go`; `adapters/agent/qwen/qwen.go` (`AppendSessionFlags`); `chatdriver/acp/qwen_questions.go` |
| Kimi Code | Native ACP | `kimi acp` | Only the default mode is accepted. Kimi ignores `session/new` `_meta`, so instructions go into `.kimi-code/AGENTS.md` and, when the project owns that file, as an embedded resource in the first prompt (`SessionPreamble`). Model through legacy `session/set_model` | `chatdriver/kimiacp/driver.go`; `adapters/agent/kimi/hooks.go` (`PrepareACPInstructions`) |
| GitHub Copilot CLI | Native ACP | `copilot --acp --no-auto-update [--allow-tool write \| --allow-all-tools]` | Minimum 1.0.93, checked from `initialize` `agentInfo.version`. Under `--acp` Copilot ignores `--model` and `--agent`, so both are set as config options (`model`, `agent`) and unadvertised values are refused. A `--allow-all` launch can't leave bypass, so bypass is switched on at runtime instead. Close the session before a second `session/load` ("already loaded") | `chatdriver/copilotacp/driver.go`, `version.go`; `adapters/agent/copilot/copilot.go` (`ApprovalArgs`) |
| OpenCode | Native ACP | `opencode acp`, env `OPENCODE_CONFIG_CONTENT=<inline JSON>` | AO merges four agents (`ao-default`, `ao-accept-edits`, `ao-auto`, `ao-bypass`) with its prompt into the inline overlay and sets `default_agent`; only bypass writes `permission:"allow"`. Models must be `provider/model`. Set `model` before `effort` (setting the model resets the variant). Discovery probes create real sessions, so AO deletes them (`opencode session delete <id>`) | `chatdriver/opencodeacp/driver.go`; `adapters/agent/opencode/opencode.go` (`PrepareACPConfigContent`) |
| Cursor | Native ACP | `cursor-agent [--auto-review \| --force] acp` | Plan approval via extension `cursor/create_plan` | `chatdriver/cursoracp/driver.go`, `extensions.go` |
| Droid | Native ACP | `droid exec --output-format acp-daemon [--skip-permissions-unsafe] [--append-system-prompt-file F]` | | `chatdriver/droidacp/driver.go` |
| Grok | Native ACP | `grok agent [--always-approve] stdio` | | `chatdriver/grokacp/driver.go` |
| Others with Chat | Pi, OMP, Kimchi, Command Code, DeepSeek Harness, Hermes, Agy, Docker Agent, built-in "Unreal Agent" | — | | `registry.go` (`Build`) |
| Aider and ~25 more | TUI only | Aider: `--model`, `--no-check-update`, `--no-stream`, `--no-pretty`, `--notifications-command …`, `--read <prompt file>`, `--yes-always` | | `adapters/agent/aider/aider.go` |

**Rule AO keeps everywhere:** it never downloads, packages or substitutes the provider CLI (except the Claude ACP bridge). Login, models, settings and updates stay with the user's install (`chatdriver/nativeacp/driver.go` package doc).

### 2.2 The ACP client (one generic transport)

`backend/internal/adapters/chatdriver/acp/` (Go, on `github.com/coder/acp-go-sdk` v0.13.5, `backend/go.mod`).

- **Spawn.** The process runs in the worktree. stdout carries ACP; **stderr is always drained** so a chatty adapter cannot fill its pipe and deadlock the protocol. Stop = close stdin, wait 3 s, then kill the process tree (`acp/process.go`).
- **`initialize`** (`acp/driver.go` ~L1105): `protocolVersion` = SDK `ProtocolVersionNumber` = **1** ([acp-go-sdk constants_gen.go](https://github.com/coder/acp-go-sdk/blob/v0.13.5/constants_gen.go)); `clientInfo` name `agent-orchestrator`. `clientCapabilities` sets **no `fs` and no `terminal`**: the file and terminal callbacks all return an error, on purpose, so agents use their own tools inside the worktree and AO adds no second execution path (`acp/client.go` top comment). It does advertise `elicitation` (form and URL), `plan`, and `_meta` opt-ins (`terminal_output`, `subagent-transcript`, `parameterizedModelPicker`, and a JetBrains "air" block that makes `claude-agent-acp` report retryable API failures).
- **Version gate.** `ValidateInitialize` checks `agentInfo` after the handshake, which AO prefers to running `--version` because "many stdio agents" don't implement it and may print protocol bytes (`acp/driver.go`, `Config.ValidateInitialize`). Handshake timeout 60 s.
- **`session/new`** sends `cwd` (worktree), `additionalDirectories` (only if the agent supports them, else they must be inside `cwd`), `mcpServers`, and optional `_meta` (`acp/driver.go` `openNewSession`; `acp/session_setup.go`).
- **`mcpServers`.** stdio entries always send `args: []`, never null, because Claude Code skips a server whose `args` is null. HTTP and SSE entries are sent only if `agentCapabilities.mcpCapabilities.http`/`sse` is true; otherwise AO fails the launch (`acp/session_setup.go`, `normalizeMCPServers`). AO's own entry is `{name:"ao", type:"stdio", command:"ao-mcp"}` (`session_manager/chat_spawn.go`).
- **Resume.** `session/load` when `loadSession` is advertised, else `session/resume`; standing context is re-sent on resume because it isn't transcript history (`acp/driver.go`, `Config.SessionMeta` doc).
- **Settings.** Prefers `session/set_config_option` with exactly the advertised type. A shim keeps legacy `session/set_model` working for agents such as Kimi, because SDK 0.13.5 dropped it (`acp/legacy.go`, `acp/config_options.go`). If a setter returns `-32601` at session start, AO continues, because launch flags may already have applied it (`ErrACPSetterUnsupported`).

### 2.3 Permission requests

`acp/client.go` (`RequestPermission`):

1. No options → answer `cancelled`.
2. Qwen "ask user" questions → separate question flow.
3. A per-binding **policy** may answer automatically. It must pick an option the agent actually offered; choosing one it didn't offer is an error.
4. Otherwise the request is **parked durably** as an approval (stable id from the request `_meta`, so it survives a daemon restart through the chat host). The UI shows the agent's own options (`optionId`, `name`, `kind`); the chosen `optionId` is returned. An error or empty choice → `cancelled`.

Policies seen:
- **OpenCode** accept-edits answers `allow_once` only for tool kinds `edit`, `delete`, `move`; auto answers `allow_once` for everything. It **never picks `allow_always`**, so nothing persists and the user's own denies still hold (`opencodeacp/driver.go`, `permissionPolicy`).
- **Claude reviewer sessions** (read-only): mode pinned to `default`; allow once only for the exact `execute` command that submits the review; otherwise `reject_once`, then `reject_always`, then cancel. A request is never left waiting for a human. `allowedTools`/`disallowedTools` go through `_meta.claudeCode.options` (`claudeacp/driver.go`, `reviewerPermissionPolicy`, `claudeSessionMeta`).
- Approval vocabulary: `default`, `acceptEdits`, `auto`, `bypassPermissions`, mapped per agent to mode ids or flags (tables in §2.1; `docs/gemini-cli.md` for Gemini's `auto_edit` and `yolo`).

### 2.4 Session updates → UI events

`acp/client.go` (`session/update` switch, ~L760–950) and `acp/conversation.go`:

| ACP update | AO event | Notes |
|---|---|---|
| `agent_message_chunk` | `MessageDelta` | Chunks with a parent tool-use id in `_meta` become a nested "Subagent response" activity. Item id = `messageId`, or a per-turn segment counter when the agent omits it |
| `agent_thought_chunk` | `ActivityStarted(kind=reasoning)` + `ReasoningDelta` | Dropped while a compaction turn runs |
| `tool_call` / `tool_call_update` | Tool activity (status, kind, locations, raw input/output) + diff events from `content` | `_meta.terminal_output` streams command output; background tools are tracked separately |
| `plan` | `PlanUpdated` | Claude's plan carries across turns (`PlansSpanTurns`) |
| `usage_update` | `Usage{contextUsed, contextWindow, cost}` + `RateLimits` from Claude `_meta` | Drives a context meter and quota readout |
| `PromptResponse.usage` | `Usage{input, output, cachedRead+cachedWrite, total}` | Copilot reports usage on every response |
| `session_info_update` | Thread title; retry or limit notices; compaction status | Not replayed as live status during history replay |
| `config_option_update`, `available_commands_update` | Replace the whole catalog | They are full replacements, not deltas |
| `stopReason` | `end_turn` → completed; `cancelled` → interrupted; anything else (`max_tokens`, `refusal`, …) → failed | `turnState` in `conversation.go` |

### 2.5 Detecting installs and logins

- **Binary.** `binaryutil.ResolveBinary` searches PATH, then known npm, Volta, nvm, bun and Homebrew paths and AO's managed launchers (`adapters/agent/binaryutil/binaryutil.go`). Because a GUI-launched app has a thin PATH, AO resolves the login-shell environment and pins its own `ao` first using ZDOTDIR and BASH_ENV wrappers (`docs/daemon-environment.md`; `backend/internal/agentlaunch/loginshell.go`).
- **Auth.** Each adapter runs its own bounded status command and never reads secrets into logs: `claude auth status --json`, `codex login status`, `opencode auth list`, `gh auth token` (Copilot). Otherwise it checks files: `~/.gemini/oauth_creds.json` or `GEMINI_API_KEY`, `~/.qwen/settings.json` or `QWEN_HOME` plus ~10 key env vars, Kimi `credentials/kimi-code.json`, `~/.copilot` (`COPILOT_HOME`). "Configured" means credentials are present, not valid; the real launch is the final check (`adapters/agent/authprobe/authprobe.go`; `adapters/agent/{claudecode,codex,opencode,copilot,gemini,qwen,kimi}/auth*.go`).

### 2.6 Accounts and per-account config isolation (Claude and Codex)

`backend/internal/adapters/agentaccount/`. Package rule: each account is a CLI config folder that holds only its own login; everything a conversation needs to resume is a **symlink to the machine's own folder**; AO never reads a token (`share.go` package doc).

**Claude** (`agentaccount/claude.go`):
- Launch env: `CLAUDE_CONFIG_DIR=<home>` **and** `CLAUDE_SECURESTORAGE_CONFIG_DIR=<home>`, both the exact same string, because the macOS Keychain entry is keyed on that path text. These are blanked so they can't override the folder's login: `ANTHROPIC_API_KEY`, `ANTHROPIC_AUTH_TOKEN`, `CLAUDE_CODE_OAUTH_TOKEN`, `ANTHROPIC_BASE_URL`, `CLAUDE_CODE_USE_BEDROCK`, `CLAUDE_CODE_USE_VERTEX`, `CLAUDE_CODE_USE_FOUNDRY` (`LaunchEnv`, `claudeCredentialEnv`).
- Shared by symlink to `~/.claude`: `projects`, `sessions`, `session-env`, `file-history`, `shell-snapshots`, `todos`, `paste-cache`, `tasks`, `plans`, `transcripts`, `history.jsonl`, `*.md`, and also `skills`, `plugins`, `agents`, `commands`, `output-styles`, `hooks` (`claudeSharedDirs`). As a result, `claude --resume <id>` works under any account.
- `settings.json` is merged key by key, without login keys (`apiKeyHelper`, `awsAuthRefresh`, `awsCredentialExport`, `forceLoginMethod`, `forceLoginOrgUUID`) or credential env entries. `mcpServers` and `theme` are copied into the account's `.claude.json`, and `hasCompletedOnboarding:true` is set (`Prepare`, `shareSettings`, `shareGlobalConfig`).
- Sign-in: `claude auth login`. A setup token (`sk-ant-oat…`, from `claude setup-token`) is stored as `<home>/.ao-oauth-token` (0600) and passed as `CLAUDE_CODE_OAUTH_TOKEN` (`SaveSetupToken`).
- **Refresh-token race.** The refresh token is single-use. If a probe and a session both try to refresh it, the account can be signed out about 8 h after sign-in (AO issue #8724). AO therefore skips identity and limit checks on any account whose access token has expired but can still be renewed (`renewalPending`).
- **Limits without an internal web endpoint.** Starts `claude --output-format stream-json --verbose --input-format stream-json` in a temp cwd and writes the stdin control request `{"type":"control_request",…,"request":{"subtype":"get_usage"}}`. It parses `rate_limits.five_hour`, `seven_day`, `seven_day_opus`, `seven_day_sonnet`, `model_scoped`, and `spend` (`Limits`, `claudeUsageBody`).

**Codex** (`agentaccount/codex.go`): `CODEX_HOME=<home>`, with `OPENAI_API_KEY`, `CODEX_API_KEY`, `CODEX_ACCESS_TOKEN` blanked. Shared: `sessions`, `archived_sessions`, `sqlite`, `shell_snapshots`, `worktrees`, `skills`, `plugins`, `cache`, `logs`, lock dirs, `config.toml`, `history.jsonl`. Private: `auth.json`, `models_cache.json`, `memories`, `tmp`, and the `app-server-*`/`ipc` control files, so a terminal on one account never attaches to another account's daemon. Login: `codex login --device-auth`. Identity, plan and limits come from the `app-server` account and capacity methods.

**Other CLIs:** Kimi chats run in an AO-owned `KIMI_CODE_HOME` whose credential store is **symlinked, never copied**, because Kimi rotates its refresh token and two copies sign each other out (`adapters/agent/kimi/hooks.go`, `ShareCredentials`). OpenCode keeps the user's `OPENCODE_CONFIG` untouched and only adds an inline overlay (§2.1).

**API keys and local models.** Keys are stored by AO and given to sessions only through the process environment (for tmux, a 0600 file the pane reads and deletes), never in argv or API responses. A "subscription key" (one that would switch a harness from plan to API billing) reaches a harness only if that harness's own panel saved it (`backend/internal/providerkeys/store.go`, `session.go`). There is an allow-list of ~150 provider env names, including `OLLAMA_BASE_URL`, `OLLAMA_API_KEY`, `OLLAMA_CLOUD_*` (`adapters/agent/providerenv/providerenv.go`). **Ollama is not a harness.** It is reached through harnesses that support it (Aider `OLLAMA_API_BASE`, Copilot BYOK, OpenCode providers, the built-in Unreal Agent) (`adapters/agent/modelcatalog/aider_providers.go`; `adapters/agent/copilot/auth.go`; `service/agentauth/plans.go`).

---

## 3. How it orchestrates

| Concern | How AO does it | Source |
|---|---|---|
| Unit of work | A **session** = one agent + one git worktree at `worktrees/<project>/<session>` on branch `ao/<session>/root`. A background step renames it to `ao/<slug>/root` with an LLM-generated slug (20 s deadline, local fallback; skipped once pushed) | `docs/architecture.md` ("Session spawn flow") |
| Planner | An **orchestrator session**: an ordinary agent with a coordination-only system prompt that drives the daemon through the `ao` CLI (`ao status`, `ao spawn --name … --prompt …`, `ao send`, `ao session interrupt/kill`, `ao review trigger`, `ao session claim-pr`). It is told not to edit code, not to use its own subagents for implementation, and not to merge unless asked | `backend/internal/session_manager/prompt.go` (`orchestratorSystemPrompt`) |
| Queue | No global task queue or DAG. Each session has a **message queue** in SQLite: typed user messages get their own turn; agent, orchestrator, review and conflict messages waiting next to each other are batched into one turn; "steer" appends the queue to the running turn | `docs/architecture.md` ("Feedback routing flow") |
| Parallelism | Unbounded by design (one session per task); bounded worker pools only for background jobs (e.g. 4 auto-resume workers) | `service/chat/usage_limit.go` (`usageLimitAutoResumeWorkers`) |
| Feedback loop | SCM observer polls each session's PR every 30 s (ETag, semantic diff); the lifecycle manager sends the owning agent a nudge for **CI failure, review comments, merge conflict**. The runtime reaper probes every 5 s | `docs/architecture.md` ("Observation flow"); `docs/scm-observer.md` |
| Review | Native adversarial reviewer (Claude Code or Codex, read-only) per PR head SHA. Auto-review starts after a worker is idle for 1 min (sweep every 1 min), skips drafts, has a retry limit per head, and supports several reviewers per head. Runs have their own lifecycle (`queued → launching → running → completed/failed/cancelled/superseded`) with time limits and process-tree force-stop | `backend/internal/autoreview/coordinator.go`; `backend/internal/review/planner.go`, `run_lifecycle.go` |
| Merge | `POST /prs/{id}/merge`: re-fetch SCM state, require readiness (checks, review), **squash by default**, stacked-PR guard | `backend/internal/service/pr/action_service.go` (`Merge`), `stack.go` |
| Notifications | Durable rows: `needs_input`, `ready_to_merge`, `pr_merged`, `pr_closed_unmerged`, `review_completed`, `review_changes_requested`; live over SSE; tray and mobile push | `backend/internal/domain/notification*.go`; `backend/internal/notify/` |
| Usage limits | A failed turn can be armed to **auto-resume at the reported reset** (30 s backoff, early account check every 5 min). Optional **account handoff** moves the *same native conversation* to another signed-in account with room (this works because history folders are shared, §2.6); if the retry there is limited too, it stays put | `service/chat/usage_limit.go`, `account_handoff.go` |
| Retries and robustness | Startup-exit retry option per binding; persistent hosts replay acknowledged prompts; a failed probe is a fact, not a death; dirty worktrees are never force-deleted | `acp/driver.go` (`RetryStartupExit`); ADR 0003; `docs/architecture.md` rules 2 and 3 |
| Scheduling | "Automations": time-zone-aware scheduled prompts that spawn sessions | `backend/internal/service/automation/` |
| Cost routing | **None across providers.** The user picks harness and model per project or spawn; AO only reads limits and hands off between accounts of the same harness | `session_manager/agent_choice.go`; `service/chat/account_handoff.go` |

---

## 4. UI concepts (described, not copied)

- **Sessions board**: a kanban with four lanes derived from facts (building → validating → needs review → ready), with empty-state guidance (`packages/product-ui/src/session-presentation.ts`, `boardKanbanColumnOrder`; `frontend/src/renderer/components/SessionsBoard.tsx`).
- **Session view**: a chat timeline (messages, reasoning, tool runs, diffs, plan, subagent team and transcripts), a terminal tab, a TUI↔Chat switch, an inspector rail (PR, CI, reviewers, changed files, file tree, artifacts, background tasks, account, memory), a context meter, a quota readout and usage-limit notice, a queued-message dock with "steer", side chats, a fork/branch navigator, and an elicitation dock for agent questions (`frontend/src/renderer/components/chat/*`, `SessionInspector*.tsx`).
- **Orchestrator** chat with a "children" section listing the workers it spawned; in-app deep links `ao://sessions/<project>/<session>` (`OrchestratorChildrenSection.tsx`; `prompt.go`).
- **PR surfaces**: PR tab and pills, CI summary, comments, merge actions, stacked PRs.
- **Global**: notification centre, usage page, automations, artifacts gallery (HTML previews rendered via `ao-mcp`), browser panel per session, command palette, onboarding checklist (system requirements, CLI installs and logins), settings per agent account, mobile companion (`frontend/src/renderer/routes/`).

---

## 5. Comparison with Shipwright

Shipwright context: [02-architecture](../build/02-architecture.md), [04-session-manager](../build/04-session-manager.md), [11-orchestrator](../build/11-orchestrator.md), [agentic-landscape](agentic-landscape.md), `packages/sessions/src/commands.ts`, `packages/router/src/index.ts`.

| Dimension | Agent Orchestrator | Shipwright |
|---|---|---|
| Goal | General supervisor for many coding agents on existing repos, PR-centred | Opinionated idea → research → plan → design → build → QA pipeline for new apps |
| Agents | ~45 adapters; ~20 with Chat (ACP or Codex app-server), the rest TUI | Claude and Codex headless (`-p … stream-json`, `exec --json`); ACP adapter in progress |
| Transport | Long-lived interactive sessions (ACP or PTY), persistent hosts | One headless process per step; resume and fork by id |
| Orchestration | An LLM orchestrator driving a CLI; no DAG; PR/CI observer nudges | Deterministic step DAG, locks, gates, fix loop with strikes, local merges in DAG order |
| Routing | Manual harness and model choice; same-harness account handoff | Scoring router (quality, cost, cache, quota, speed), fallback chains, locked cross-provider rules, budgets |
| Accounts | Config folders with shared history symlinks; setup tokens; real usage readers | Config folders (`CLAUDE_CONFIG_DIR`, `CODEX_HOME`); Claude usage from an internal web endpoint (hint only) |
| Knowledge | Per-session memory panel; standing prompts | Vault, context packs, handoff notes, CodeGraph per app, team library |
| Review | Adversarial reviewer per PR head SHA, auto after idle | Review step per module, tests from the other provider |
| Store | Go + SQLite, triggers → CDC → SSE | `node:sqlite` append-only event log + projections |

### 5.1 What it does better than Shipwright

1. **Breadth through one ACP transport** with small per-CLI bindings, each a few dozen lines of flags, mode maps and quirks (§2.1–2.2).
2. **Multi-account done carefully**: Keychain-safe env pair, blanking credential env, symlinked history so a conversation can **move** to another account, single-use-refresh-token safety, Kimi symlinked credentials (§2.6). Shipwright's usage-limit handoff starts a new session (lineage `handoff`) and loses the native transcript.
3. **First-party usage reading** through Claude's `get_usage` control request and Codex `app-server` capacity, instead of an internal web endpoint (§2.6).
4. **Long-lived sessions survive restarts** (detached hosts, replay buffer, durable approvals) (ADR 0003).
5. **Human-in-the-loop is native**: permissions shown with the agent's own options, elicitation, steering, queued messages, and a TUI fallback to take over by hand.
6. **External feedback loop**: CI, review comments and conflicts are routed back to the owning agent automatically.
7. **GUI-launch PATH and login-shell handling** and wide binary discovery (§2.5).

### 5.2 What Shipwright does better

1. **Cost and quota routing**: scoring router, fallback chains across providers, reset-aware waiting, budgets from month down to task, decision log. AO has none of these (§3, last row).
2. **A deterministic pipeline**: phases, gates, step DAG, locks, script steps with zero tokens, strike-based fix loop, debugger escalation, per-module blocking. AO relies on an LLM orchestrator following a prompt.
3. **Cross-provider verification as locked rules** (analysts on different providers, tests from the other provider). AO's reviewer choice is per pass.
4. **Knowledge reuse**: vault, context packs, handoff notes, CodeGraph MCP, team library. AO passes standing instructions only.
5. **Design and device QA** as first-class steps (Pencil, MobPilot).
6. **Smaller and testable**: engine packages run in plain Node with stub sessions. AO is a very large codebase (the ACP package alone is ~25k lines including tests, `acp/*.go`).

---

## 6. ACP pitfalls for the parallel Shipwright adapter

1. **Not every CLI is ACP.** Claude needs the `claude-agent-acp` bridge (Node ≥ 22, `CLAUDE_CODE_EXECUTABLE` set to the user's binary). Codex is best driven through `codex app-server` (or keep Shipwright's `exec --json`). Gemini's `--acp` exists, but AO keeps Gemini Chat **disabled** until a conformance matrix passes. Treat Gemini as experimental and test it live.
2. **Launch flags per CLI:** `qwen --acp`, `kimi acp`, `opencode acp`, `copilot --acp --no-auto-update`, `cursor-agent acp`, `droid exec --output-format acp-daemon`, `grok agent stdio` (§2.1). Many ignore `--model` in ACP mode (Copilot ignores both `--model` and `--agent`); set the model with `session/set_config_option` and check it against the advertised options.
3. **`protocolVersion: 1`.** Gate versions using `initialize` `agentInfo.version`, not `--version`. Known minimums: Qwen 0.16.0, Copilot 1.0.93, Gemini 0.60.0 (TUI).
4. **Client capabilities:** advertising no `fs` and no `terminal` is the safer default; agents then use their own tools inside the worktree, and Shipwright doesn't have to implement file or terminal callbacks.
5. **`session/new`:** absolute `cwd`; `mcpServers` stdio entries with `args: []` (null makes Claude skip the server); send `env` as a `[{name,value}]` array; only send HTTP or SSE servers if `mcpCapabilities` says so. CodeGraph, Pencil and MobPilot fit as stdio entries.
6. **System prompt varies by agent:** Claude through `_meta.systemPrompt` preset+append; Qwen through `--append-system-prompt`; OpenCode through `OPENCODE_CONFIG_CONTENT` agents; Copilot through an agent-profile file and the `agent` option; Kimi through `.kimi-code/AGENTS.md` and a first-prompt resource. Re-send it on resume.
7. **Permissions:** answer only with an offered `optionId`; for "auto" prefer `allow_once` (never `allow_always`, which persists); reject in reviewer roles; `cancelled` when no options; in unattended steps, never leave a request waiting with no one to answer it (map it to a Needs-you APPROVAL or a role policy). Map Shipwright's `acceptEdits` to each agent's mode id (Claude `acceptEdits`, Qwen `auto-edit`, Gemini `auto_edit`; Kimi has none).
8. **Updates:** `config_option_update` and `available_commands_update` replace the whole catalog; `messageId` may be missing; subagent chunks carry a parent id in `_meta`; usage arrives in two places (`usage_update` for context and cost, `PromptResponse.usage` for tokens including cached); `stopReason` values other than `end_turn` and `cancelled` mean failure.
9. **Process hygiene:** always drain stderr; on stop, close stdin, wait, then kill the process group; a 60 s handshake timeout; tolerate `-32601` from setters; keep the legacy `session/set_model` path for Kimi-style agents.
10. **Side effects:** OpenCode stores every `session/new`, so delete probe sessions; Copilot fails a second `session/load` on one connection unless the session is closed first.
11. **Accounts:** for each new CLI decide **share vs private** per folder, blank credential env vars, and symlink (never copy) rotating credential stores (Kimi, Claude).

---

## 7. Adopt list (highest value first)

| # | Adopt | Value | Effort | Where in Shipwright |
|---|---|---|---|---|
| 1 | **ACP binding table + rules from §6** as the design of the generic adapter: one transport plus small per-CLI configs (args, env overlay, mode map, prompt channel, version gate, quirks) | Avoids weeks of trial and error per provider | M (2–3 d on top of the current effort) | new `packages/sessions/src/acp/` (transport + `bindings/*.ts`); `commands.ts` `buildLaunch` dispatches by provider |
| 2 | **Account folders that share history**: set `CLAUDE_SECURESTORAGE_CONFIG_DIR` next to `CLAUDE_CONFIG_DIR`; blank credential env vars; symlink `projects`, `sessions`, `todos`, `file-history`, … to `~/.claude` (and the Codex equivalents) so a usage-limit handoff can `--resume` the same session on another login. Keep Shipwright's own isolation choice for `skills`/`plugins` ([landscape rec. 1](agentic-landscape.md)) rather than sharing them as AO does | Warm handoffs, less re-reading, a simpler lineage | M (1–2 d) | `packages/sessions/src/commands.ts` (`accountEnv`); `accounts.addLogin` in `apps/desktop`; `packages/router` (`ensureDefaults`); [04](../build/04-session-manager.md) "usage-limit handoff" rule |
| 3 | **First-party usage readers**: Claude `get_usage` control request over `--input-format stream-json`; Codex `app-server` capacity. Replace the internal claude.ai endpoint hint | Accurate quota headroom for the router | S–M (1 d) | `packages/router/src/usage.ts`; [04](../build/04-session-manager.md) "Usage and limits" |
| 4 | **Token-refresh safety**: no probes on expired-but-renewable logins; symlink rotating credential stores; never copy them | Prevents mystery sign-outs with many parallel sessions | S (½ d) | router health checks, `linkLocalLogins`, future Kimi/Qwen account code |
| 5 | **Permission policy layer** keyed by role and mode (auto = `allow_once`, reviewer = reject everything except whitelisted commands, unanswered → Needs-you APPROVAL with a stable request id) | Lets ACP agents run unattended safely | M (1–2 d) | `packages/sessions` (ACP client), `needsYou` router, `tools.ts` per-role policy |
| 6 | **Auto-resume at reset per step**, plus "stay put when the target account is limited too" | Fewer manual restarts at window resets | S–M (1 d) | `packages/router` reset-aware strategy; `pipeline.ts` step retry |
| 7 | **GUI PATH resolution and wider binary search** (login-shell env once at start; npm, nvm, volta, bun, Homebrew paths) | Works when launched from the dock, finds CLIs reliably | S (½–1 d) | `packages/machine` doctor checks; Electron main spawn env |
| 8 | **Review keyed by commit SHA** (skip heads already reviewed, allow several reviewers, retry limit per head, start only after the developer is idle) | Fewer duplicate reviews in fix loops | S (½ d) | `apps/desktop/src/main/stepcache.ts`, `pipeline.ts` `review:<m>` |
| 9 | **Read-only reviewer via allow/deny tool lists** plus mode `default` (not `auto`, whose classifier approves shell commands) | Safer clean-context reviewer (landscape rec. 10) | S | `tools.ts`, `commands.ts` (`--allowedTools`/`--disallowedTools`) |
| 10 | **Message queue with batching and steer** for Needs-you answers to a running session | Better live interaction once sessions are long-lived | M (2 d) | `packages/sessions/src/manager.ts` |
| 11 | **Detached per-session provider host** so app restarts don't kill steps | Robustness for long builds | L (1–2 wk) | new `packages/sessions/src/host/`; [02](../build/02-architecture.md) crash recovery |
| 12 | **SCM observer loop** (CI, review comments, conflicts → owning session) for when P6/P7 publishing returns | Needed only once Shipwright opens PRs | L | parked P6/P7 in `pipeline.ts` |

Not recommended: copying AO's LLM-orchestrator-as-planner (Shipwright's deterministic DAG is stronger for its goal), its "unbounded sessions" stance (conflicts with Shipwright's per-login slots and plan-usage position), or sharing user `skills`/`plugins` into agent sessions (conflicts with landscape rec. 1).

---

## 8. Claims not verified

- Runtime behaviour was not observed. Everything here comes from reading source at tag `v0.15.10` and bundle metadata; no binary or script was run.
- The `get_usage` control request and `CLAUDE_SECURESTORAGE_CONFIG_DIR` are behaviours of Claude Code that AO relies on. They are not checked against Anthropic docs here and should be probed once on this machine before Shipwright depends on them.
- The licence conflict (MIT in `package.json`, Apache-2.0 in `LICENSE`) is unresolved upstream.
- The `aoagents/ReverbCode` repo (the brief's URL) was only skimmed; it shares concepts but not the ACP or account code.
