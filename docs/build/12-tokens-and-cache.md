# Tokens and cache

Agents are the expensive part of Shipwright. This doc covers what keeps them from paying twice for the same work: a step result cache, shared knowledge across apps, terse output, RTK for shell output, a prompt layout that the provider's prompt cache can reuse, and fewer MCP servers and user-level extras per session. Settings live under **Settings → Auto routing → Cache and token savers**; what they saved shows in **Model usage → Saved by cache**.

## Cache layer (`packages/cache`)

One interface, two tiers:

| Tier | Where | Used for |
|---|---|---|
| L1 SQLite | `cache_entries` in `shipwright.db` (migration 4) | Always on. Sync `peek`/`put` so the pipeline's sync pass can use it |
| L2 Redis | `cache.redisUrl` (empty = off) | Optional, shared between machines. Write-through; a Redis hit is copied into SQLite |

`Cache`: `get`, `set(key, value, { ttlMs, tags })`, `del`, `invalidateTag`, `stats`. Expiry is lazy (an expired row reads as a miss) plus a prune every 10 minutes. Tags (`app:<id>`, `role:<role>`) invalidate many entries at once.

Redis is loaded lazily (`redis` package, `import()` on first use). If it can't be reached, or fails later, the cache drops it, keeps working on SQLite and sends one warning notification. Changing the URL reconnects (`cache.setSettings`).

## Step result cache

A step is skipped when it would do exactly what it already did. Setting `cache.steps` (default on).

| Step | Key | Hit when |
|---|---|---|
| Agent | sha256 of role, model tier, prompt, and the content hashes of its inputs: the docs its prompt names (globs and folders expanded) plus the outputs of the steps it runs `after`. A worktree step also keys on the git tree | Its declared outputs (`writes`) still exist with the same hashes as when it finished |
| Script (checks, scanners) | git tree hash of the working tree (uncommitted and untracked files included, Shipwright's own folders left out; `docs/` left out for the stack checks) + the commands | It passed before and its log is still there |

A hit marks the step done with `cached: true` (the pipeline row shows "cached"), sends no notification, and records the original run's tokens and cost as saved. A miss runs the step and stores the result when it ends. Steps that write code but declare no outputs are never cached.

Bypassed: a redo with a comment, a gate reject (also invalidates `app:<id>`), the fix loop and debugger (a lane note), a blocked retry, `pipeline.start({ force: true })`, and `cache.steps = false`. Saving a document in the Documents editor invalidates `app:<id>`.

## Shared knowledge across apps

Under `~/.shipwright/shared` (`apps/desktop/src/main/knowledge.ts`):

| Item | Written | Offered to |
|---|---|---|
| Module blueprint `blueprints/<kind>/<appId>.md` | When a module merges: contract scope and ACs, stack, files, key decisions from the review, lessons from the fix loop, tests | Architect (kinds in the PRD), `dev:<module>`, `tests:<module>`, debugger of the same kind |
| Research `research/<category>/<appId>.{json,md}` | At G2 approval, by the intake's Category | Analysts and reconcile of a later app in the same category, within `cache.researchTtlDays` (default 30), with "verify its claims and update the deltas, do not redo it" |
| Skills | `findSkills(query)` searches the team library, `shared/skills` and `~/.claude/skills` (read only) | Developers get the two best matches; `cache.findSkills` exposes it to the UI and the agent creator |

Module kinds go through a synonym table, so `login`, `sign-in` and `auth` share blueprints. Each item goes into the context pack as a pointer and a short summary (never the whole file), at most two, inside the pack's token budget, with "Adapt, do not copy blindly". An app never gets its own items back. Setting `cache.shared` (default on).

## Terse output

Setting `tokens.terse` (default on). Every role's system prompt gets a short rule: chat, progress, logs and handoff notes are terse (caveman style). It does not apply to deliverables: PRD, architecture, module contracts, design docs, verdicts, user-facing copy, code and commit messages. The caveman skill (`~/.claude/skills/caveman`) is also installed into each session's crew when it exists.

## RTK for agent shells

Setting `tokens.rtk` (default: on when the `rtk` binary is found). RTK compacts command output (git, grep, test runners) before the model reads it.

- **Claude**: a per-session `--settings <~/.shipwright/claude/rtk-hook.json>` adds the `PreToolUse` Bash hook `rtk hook claude`. Claude merges it with the other settings; nothing in `~/.claude` or an account's config dir is written. If user settings are loaded and already run the hook, no second hook is added.
- **Codex**: `rtk init --codex` needs an interactive trust step, so Codex gets a prompt line instead: prefix noisy commands with `rtk` (`rtk git status`, `rtk test flutter test`, `rtk err flutter analyze`).

## Prompt-cache friendly layout

The provider caches the longest identical prefix. So the system prompt is the same for every task of a role (role line, rules, terse rule, crew, guide index), and everything that changes per task goes in the first user message: the context pack, then `## Task`, then the prompt. Claude also gets `--exclude-dynamic-system-prompt-sections`, which moves its own per-machine sections out of the system prompt. A test checks that two tasks of the same role produce an identical system prompt.

Warmth: Claude `-p` on a subscription writes 1-hour cache entries by default (5 minutes once usage credits are drawn, and for subagents). Shipwright reads the 5m/1h split of each turn's cache writes and uses the TTL the session really got for "resume only while warm"; Codex is 5 minutes.

## Fewer extras per session

| Setting | Default | Claude flag | Effect |
|---|---|---|---|
| `tokens.strictMcp` | on | `--strict-mcp-config` | Only Shipwright's MCP servers load: codegraph once for every role, Pencil only for design roles, MobPilot only for device QA. User and project `.mcp.json` servers are not loaded |
| `tokens.isolateUser` | on | `--setting-sources project,local` | User-level settings, hooks, plugins and skills are not loaded. The crew's skills (copied into the session's `.claude/skills`) still are. `--bare` is not used: it skips OAuth and keychain reads, so subscription logins would fail |

## Visibility

`cache_savings` (day, app, kind) counts steps from cache, checks reused and shared items injected, with the estimated tokens and dollars saved (the cached run's original totals). Model usage shows them for all apps or one app. `cache.clear` empties the cache.

## Gaps

- Codex still loads its user-level MCP servers from `~/.codex/config.toml`; only Claude is trimmed.
- `--setting-sources project,local` and the crew skills are covered by unit tests of the arguments, not a live session run.
- Redis is tested with an in-memory fake and a failed real connection, not a live server.
- Research reuse needs a Category on the intake (optional field on New app).
