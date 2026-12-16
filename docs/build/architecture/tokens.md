# Token optimisation

Agent sessions are what Shipwright pays for. This page lists every technique that cuts what they spend, where each one lives in the code, and how the saving shows up. It describes the code on disk on 2026-12-10. Older notes are in [12-tokens-and-cache.md](../12-tokens-and-cache.md).

A note on names: `packages/tokens` holds the **design** tokens (colours, theme CSS). It has nothing to do with LLM tokens. The token savers are in `apps/desktop/src/main/tokens.ts`.

## Summary

| Technique | Where | Measured by |
|---|---|---|
| Stable per-role system prompt (cache prefix) | `packages/sessions/src/workspace.ts`, `apps/desktop/src/main/tokens.ts` | `usage_hourly.cache_read_tokens` and `saved_usd`; Model usage |
| First-message context pack | `apps/desktop/src/main/memory.ts`, `packages/vault` | `context_packs` table (tokens, budget, items, left out) |
| Step result cache | `apps/desktop/src/main/stepcache.ts`, `packages/cache/src/index.ts`, `apps/desktop/src/main/pipeline.ts` | `cache_savings` kind `step` and `script`; Model usage, "Saved by cache" |
| Shared knowledge (blueprints, research) | `apps/desktop/src/main/knowledge.ts` | `cache_savings` kind `shared` (hits only) |
| Library notes (libdocs, Context7) | `apps/desktop/src/main/libdocs.ts`, `apps/desktop/src/main/tools.ts` | Step run `skipped` with reason; no token figure |
| Terse output (caveman) | `apps/desktop/src/main/tokens.ts`, `apps/desktop/src/main/engine.ts` | Not measured separately |
| RTK for agent shells | `apps/desktop/src/main/tokens.ts` | Not measured in Shipwright |
| Strict MCP and setting sources | `apps/desktop/src/main/tokens.ts`, `packages/sessions/src/commands.ts` | Not measured separately |
| Per-role tool trimming | `apps/desktop/src/main/tools.ts` | Not measured; Crew setup shows the plan |
| Token-lean device tools | `packages/device/src/mcp/tools.ts`, `packages/device/src/device.ts` | Not measured separately |
| Zero-token script steps | `apps/desktop/src/main/scripts.ts`, `apps/desktop/src/main/pipeline.ts`, `apps/desktop/src/main/naming.ts`, `apps/desktop/src/main/audits.ts`, `apps/desktop/src/main/devicelab.ts` | No session is created; `cache_savings` kind `script` on reuse |
| Same-CLI fallback with transcript carry-over | `packages/sessions/src/manager.ts`, `packages/router/src/index.ts` | Setting `sessions.handoffs` (`tokensSaved`); Model usage handoff line |
| Compact handoff (fresh context) | `packages/sessions/src/manager.ts`, `apps/desktop/src/main/memory.ts` | Event `session.context_refresh` |
| Free and local tier for light roles | `packages/router/src/free.ts`, `apps/desktop/src/main/freeapi.ts` | Free usage panel, priced against `SAVING_REFERENCE` |
| Cheap models for light roles | `packages/router/src/roles.ts` | Spend per role in Model usage |

All switches are settings with defaults in `TOKEN_DEFAULTS` (`apps/desktop/src/main/tokens.ts`). The UI is **Settings → Auto routing** (`apps/desktop/src/renderer/src/screens/settings/AutoRouting.tsx`), served by the `cache.settings` / `cache.setSettings` procedures in `apps/desktop/src/main/api.ts`.

## Techniques

### Stable per-role system prompts (prompt-cache prefix)

The provider caches the longest identical prefix of a request. `prepareContext` splits what a session reads in two. The system prompt (`--append-system-prompt`) holds only text that is the same for every task of a role: the role line, folder rules, the untrusted-content rule, the terse and RTK rules, the crew index, role instructions and a guide index with line offsets. Everything that changes per task goes into the first user message. Claude sessions also get `--exclude-dynamic-system-prompt-sections`, which moves cwd, env and git status out of the system prompt, so sessions in different folders share the prefix.

`memory.launchExtras` sets `ENABLE_PROMPT_CACHING_1H=1` for roles in `memory.rules.longCacheRoles` (default `reviewer`). `memory.onUsage` reads whether each turn wrote 5-minute or 1-hour cache entries and uses that real TTL for "resume only while warm" (`resumeWarmOnly`). A `memory.prewarm` procedure starts a one-word session to warm a role's prefix. The `prewarmBatch` rule is stored, but no code path reads it to pre-warm automatically.

Code: `packages/sessions/src/workspace.ts`, `apps/desktop/src/main/tokens.ts`, `apps/desktop/src/main/memory.ts`, `packages/sessions/src/commands.ts`. A test checks that two tasks of one role get an identical system prompt (`packages/sessions/src/sessions.test.ts`).

Measured by: `memory.onUsage` computes the dollars saved per turn: cache reads at the input price minus the cache-read price, less the write premium (0.25x input for 5-minute writes, 1x for 1-hour writes). It stores the result in `usage_hourly.saved_usd`, next to `cache_read_tokens`, `cache_write_tokens` and `cache_write_1h_tokens`. Model usage (`apps/desktop/src/renderer/src/screens/ModelUsage.tsx`) shows cache reads.

### First-message context packs

Before a session starts, `memory.contextPack` builds a pack from the app's vault (`buildPack` in `packages/vault`). The pack has the notes in focus for the task, `.shipwright/progress.md` and the role's last handoff note. Shared knowledge is added to the same pack, and the whole pack stays inside `packBudget` (default 8,000 tokens). The pack goes at the top of the first user message, before `## Task`. It never goes into the system prompt. When the folder is indexed, the pack also tells the agent to call CodeGraph's `codegraph_explore` before grep. Module worktrees get only the shared-knowledge part.

Code: `apps/desktop/src/main/memory.ts`, `packages/vault/src/index.ts`, `packages/sessions/src/workspace.ts`, `packages/sessions/src/manager.ts`.

Measured by: each pack is stored with `store.savePack` in the `context_packs` table: its tokens, the budget, the items with a reason each, and what was left out.

### Step result cache

A pipeline step that would do exactly what it did before is not run again (setting `cache.steps`, on by default).

- Agent step: the key is `agentKey`, a sha256 of the role, prompt, model tier and the content hashes of its inputs. The inputs are the docs its prompt names plus the outputs of its `after` steps; a worktree step also hashes the worktree tree. It is a hit only if the step's `writes` still exist with the hashes they had when it finished.
- Script step: the key is `scriptKey`, built from the git tree of the folder (uncommitted work included) and the commands. It is a hit when that exact run passed before.

A hit marks the step done with `cached: true`. The cache bypasses: a gate reject or `force` start (`nocache`), fix-loop runs with a note, and `cache.steps = false`. A reject also clears the tag `app:<id>`. Storage is `TieredCache`: SQLite `cache_entries` always, plus optional Redis (`cache.redisUrl`) as a write-through second tier.

Code: `apps/desktop/src/main/stepcache.ts`, `packages/cache/src/index.ts`, `apps/desktop/src/main/pipeline.ts`.

Measured by: `store.addCacheSaving` writes to `cache_savings(day, app_id, kind, hits, tokens, usd)`. Kind `step` records the cached run's original tokens and dollars; kind `script` records hits only. The `cache.stats` procedure feeds the Model usage "Saved by cache" card.

### Shared knowledge: blueprints and research reuse

What one app learned is offered to the next. Everything lives under `<SHIPWRIGHT_HOME>/shared/`:

- `blueprints/<kind>/<appId>.md` is written when a module merges (`writeBlueprint` in the pipeline). It holds the contract, stack, files, decisions, fix-loop lessons and tests. Module ids map to kinds through a synonym table, so login, sign-in and auth share one kind.
- `research/<category>/<appId>.{md,json}` is written when G2 is approved (`decide` in the pipeline). A later app in the same category, within `cache.researchTtlDays` (30), starts its analysts from it.
- `findSkills` searches the team library, `shared/skills` and `~/.claude/skills`.

`sharedFor` adds the one or two best matches to the context pack as pointers with short summaries, never whole files, and tells the agent to adapt, not copy. An app never gets its own items back. Setting `cache.shared`.

Code: `apps/desktop/src/main/knowledge.ts`, `apps/desktop/src/main/memory.ts`, `apps/desktop/src/main/pipeline.ts`.

Measured by: `cache_savings` kind `shared`, as the number of items injected. No token estimate is recorded for it.

### Library notes (libdocs) and Context7

At P3 the `libdocs` step (role `tech-lead`) looks up the app's key libraries through the Context7 MCP server. It writes one note per library, at most about 1.5k tokens, to `.shipwright/libdocs/<lib>@<version>.md`, and copies it to `<SHIPWRIGHT_HOME>/shared/libdocs/`. Its `agentSkip` first copies notes that another app already has. When every library is covered that way, the step is skipped and no agent runs. Developer, test and review prompts get a one-line index of the notes. Context7 is attached to developer roles by default (`tools.context7.roles`); an optional key comes from the keychain as `CONTEXT7_API_KEY`.

Code: `apps/desktop/src/main/libdocs.ts`, `apps/desktop/src/main/tools.ts`, `apps/desktop/src/main/pipeline.ts`.

Measured by: the step's run is `skipped` with the reason "All N library notes came from the shared cache". No token figure is recorded.

### Terse output (caveman)

When `tokens.terse` is on (the default), `promptRules` adds `TERSE_RULE` to every role's system prompt. Chat, progress, logs and handoff notes become terse. The rule says deliverables are written in full: PRD, architecture, contracts, design docs, verdicts, reviews, user copy, code, comments and commit messages. The engine also installs the `caveman` skill into Claude crews when it finds it (`cavemanSkill` in the engine).

Code: `apps/desktop/src/main/tokens.ts`, `apps/desktop/src/main/engine.ts`.

Measured by: nothing measures it on its own. It shows only in lower `output_tokens` overall.

### RTK for agent shells

When `tokens.rtk` is on, RTK compresses shell output before the model reads it. The default is null, meaning "on when the `rtk` binary is found".

- Claude: `tokenLaunch` writes `rtk-hook.json`, a `PreToolUse` Bash hook running `rtk hook claude`, under `<SHIPWRIGHT_HOME>/claude` and passes it with `--settings`. It is skipped when user settings load and the account already runs the hook (`accountHasRtkHook`).
- Codex has no hook flag per run, so it gets `RTK_PROMPT_LINE` in its system prompt instead.

Code: `apps/desktop/src/main/tokens.ts`, `apps/desktop/src/main/engine.ts`.

Measured by: Shipwright does not measure it. RTK keeps its own stats outside the app.

### Strict MCP and setting sources

These apply to Claude only (`tokenLaunch` returns nothing for other CLIs):

- `tokens.strictMcp` adds `--strict-mcp-config`, so only the servers Shipwright passes in `--mcp-config` load, not the person's own.
- `tokens.isolateUser` adds `--setting-sources project,local`. User-level hooks, plugins, `~/.claude/skills` and `~/.claude/CLAUDE.md` stay out. The crew's skills, installed in the session folder's `.claude/skills`, still load. `--bare` is not used because it skips OAuth logins.

Because user settings are not loaded, the engine passes a baseline allow list itself (`AGENT_BASE_TOOLS`, plus doctor-added rules).

Code: `apps/desktop/src/main/tokens.ts`, `packages/sessions/src/commands.ts`, `apps/desktop/src/main/engine.ts`.

Measured by: nothing measures it separately. Codex still loads its user-level MCP servers from its own config *(unverified: no Codex equivalent of strict MCP found in `apps/desktop/src/main/tools.ts`)*.

### Per-role tool trimming

Each role gets only the MCP servers its job needs, from `tools.<server>.roles` settings:

| Server | Default roles |
|---|---|
| CodeGraph | every role (`*`), when the folder is indexed |
| Context7 | architect, tech-lead, mobile-dev, backend-dev, supabase, db-designer, debugger, reviewer, qa-tests, crew-builder |
| Pencil | design-system, screens |
| Device | qa-device, qa-flow, security, store |

A server whose binary is missing is left out. Claude gets one `--mcp-config` file per tool set, with `allowedTools` limited to `mcp__<server>`. Codex gets `-c mcp_servers.<name>.…` overrides. WebSearch and WebFetch are allowed only for web roles (`WEB_ROLES` in the engine). Ask Rivet runs with Read, Glob, Grep and `mcp__shipwright` only.

Code: `apps/desktop/src/main/tools.ts`, `apps/desktop/src/main/engine.ts`, `apps/desktop/src/main/chatapi.ts`.

Measured by: nothing measures it. `toolPlan` and `mcpOverview` show who gets what on the Crew setup screen.

### Token-lean device tools

Shipwright's device MCP server is built to keep its replies small:

- `get_screen` returns a numbered element list (ref, label, tap point, selector), built by `Device.describe`, instead of XML. The XML or a screenshot comes only on request.
- Actions accept `screen: true` to return the new screen in the same call.
- `run_flow` runs a whole saved flow in one call.

Each role gets a profile with a subset of the tools (`PROFILE_TOOLS`: `device`, `cases`, `audit`), chosen by `deviceProfile(role)` and passed as `SHIPWRIGHT_DEVICE_PROFILE`.

Code: `packages/device/src/mcp/tools.ts`, `packages/device/src/device.ts`, `packages/device/src/mcp/main.ts`, `apps/desktop/src/main/tools.ts`.

Measured by: nothing measures it separately.

### Zero-token script steps

Steps of `kind: 'script'` run inside the main process. They start no CLI session:

- Checks per stack (`CHECKS` in `scripts.ts`: pub get, build_runner, analyze, test, and so on) as `check:<module>`, `check:foundation` and `release:tests`. A missing tool means a skip, not a failure. The tail of a failure's log feeds the next fix attempt.
- Scans: `scan:secrets` (gitleaks) and `scan:deps` (osv-scanner).
- The tech lead's interface freeze (`writeInterfaceFreeze`).
- Device saved flows (`device:flows`, `runSavedFlows`), described in [flows](flows.md#device-qa-saved-flows-first-agent-only-for-failures).
- Naming checks after the brand namer: store collisions, domains over RDAP, trademark links, ASO fit, handles. These are cached for 24 hours in `docs/10-marketing/names-checks.json`.
- The release audit, the store rule scan and the ASO/SEO audit (`apps/desktop/src/main/audits.ts`).

Agent steps can also skip themselves with `agentSkip`, as `libdocs` and `qa-device` do. The run is then marked `skipped` with a reason.

Code: `apps/desktop/src/main/scripts.ts`, `apps/desktop/src/main/pipeline.ts`, `apps/desktop/src/main/naming.ts`, `apps/desktop/src/main/audits.ts`, `apps/desktop/src/main/devicelab.ts`.

Measured by: no session row exists, so there is no spend. A reused passing script adds `cache_savings` kind `script`.

### Same-provider fallback: transcript carry-over vs fresh handoff

When a session hits a limit, `SessionManager.handoff` tries the cheapest continuation first:

1. **Same CLI, same conversation** (`keepContext`, path `same-cli`, Claude and Codex only). `router.sameCli` picks another login of the same CLI. `transferConversation` copies the transcript into that login's config folder. A child session (lineage `handoff`) then resumes the same CLI session id, so nothing is re-read. The estimate is `tokensSaved = freshTokens + outputTokens` of the old session.
2. **Fresh session** (`router.fallback`, path `fresh-same-cli` or `cross-provider`). A new session gets "Continue this task…", the last summary and the task brief, and reads `.shipwright/progress.md`. `tokensSaved` is 0.
3. Nothing can take it: the session waits and resumes by itself at the window reset.

The **compact handoff** is separate. When one request carries more context than `memory.handoffTokens()` (70% of a 400k window by default, `compactPct`), `checkContext` stops a Claude session gracefully. `refresh` then continues the same session in a fresh context, built from its handoff note and progress file. `resume` does the same when the prompt cache has gone cold (`resumeWarm`), rather than re-sending the whole transcript at full price.

Code: `packages/sessions/src/manager.ts`, `packages/router/src/index.ts`, `packages/router/src/health.ts`, `apps/desktop/src/main/memory.ts`.

Measured by: `recordHandoff` writes each handoff to the setting `sessions.handoffs` (newest 200) with `path` and `tokensSaved`. The `sessions.handoffs` procedure feeds the Model usage line: "N kept context · N fresh on the same CLI · N crossed", with tokens not spent. A context refresh is logged as the event `session.context_refresh`.

### Free and local tier for light roles

Free models (`free:<provider>/<model>`) run through OpenCode with a per-process config, and the key is read from the keychain at spawn time. They never appear in a role's model list. When "Use free providers" is on (`DEFAULT_FREE_POLICY` has it off), `freeUseFor` returns `prefer` for `LIGHT_ROLES` (triage, scout-sort, scout-shortlist, analyst-b, store, marketing, radar, summary, handoff). Other roles opted in get `overflow`, used only when plan logins can't take the work. Daily and per-minute limits come from the catalogue (`limitBlock`), and a 429 cools the account (`freeCoolUntil`).

Code: `packages/router/src/free.ts`, `packages/router/src/index.ts`, `apps/desktop/src/main/freeapi.ts`.

Measured by: `freeUsage` counts requests and tokens per free account per UTC day. `freeapi.ts` prices free sessions against the same-tier paid model (`SAVING_REFERENCE`: tiers 1 and 2 → haiku, 3 → sonnet, 4 and 5 → opus) to show dollars saved.

### Haiku and other cheap models for light roles

There is no separate set of Haiku helper agents. The built-in `sw-*` helpers in `packages/library/src/agents.ts` run on sonnet or inherit their model, including `sw-scout`, which its own description calls a small model. Cheap models are chosen through routing instead:

- Roles whose first model is `haiku`: `scout-sort`, `release` and `triage`.
- `routingRoleOf` maps scout-sort, triage, release and brand-namer to the `cheap` fallback chain, which uses haiku on Claude and `gpt-6-luna` on Codex.
- The **Thrifty** preset moves every role down a tier and lowers its effort.
- The Developer view's Instruct runs on `dev.instruct.model`, which defaults to `haiku`.

The `triage` role ("summaries only") is defined in routing, but no code in `apps/desktop/src/main` starts a triage session. Handoff notes are written as files by `memory.onSettled`, with no model call *(summary sessions under triage: not implemented)*.

Code: `packages/router/src/roles.ts`, `packages/router/src/index.ts`, `packages/library/src/agents.ts`, `apps/desktop/src/main/devapi.ts`.

Measured by: spend per role and model in `usage_hourly`, shown in Model usage.

## Gaps

- Terse output, RTK, strict MCP, tool trimming and the device-tool design have no saving figure of their own. They show only in overall token totals.
- Shared knowledge records hits, not tokens.
- Automatic pre-warming of parallel batches (`prewarmBatch`) is not wired up. Only the manual `memory.prewarm` procedure exists.
- Strict MCP and setting isolation apply to Claude only.
