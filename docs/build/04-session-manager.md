# 4. Session manager and router

The session manager is Shipwright's take on OmniRoute. It borrows OmniRoute's ideas (role pools, health tracking, fallbacks), but there is **no gateway** in the path: each session is one official CLI process, started under a login that is signed in on this machine.

## Accounts

Agents run only on the Claude Code CLI and the Codex CLI, signed in on this machine, like Pencil and MobPilot. There are no API keys for agents. There is no second lane.

| What | How a session uses it | Rules |
|---|---|---|
| **Claude login** (Max, Pro or Team seat) | Claude runs with `CLAUDE_CONFIG_DIR=<folder>` | One person's login. Never pooled or rotated across people. A reserve % keeps room for your own interactive work |
| **Codex login** (ChatGPT Pro or Business) | Codex runs with `CODEX_HOME=<folder>` | Same rules |

`engine.linkLocalLogins()` runs at start and every 60 s. It links `~/.claude` as `acc_claude_default` and `~/.codex` as `acc_codex_default` when their credential files exist. If you remove one, the setting `accounts.unlinked.<id>` stops it being linked again.

`Router.loginAccounts()` keeps only login rows, so old key rows from earlier builds are ignored.

**Adding accounts** (`accounts.addLogin`, mode `current` / `browser` / `terminal`)

| Mode | How |
|---|---|
| Current login | Links the login already on this machine (`~/.claude` or `~/.codex`) |
| Browser sign-in | "Claude account" or "ChatGPT account": opens the provider's sign-in page in a new config folder |
| Terminal command | Shows the command to run once with a new `CLAUDE_CONFIG_DIR` (`/login`) or `CODEX_HOME` (`codex login`) |

**App secrets are not model access.** Keys for the app being built (for example RevenueCat) stay in the OS keychain. They are injected into a task's process through Needs you, by name. See [07-security.md](07-security.md).

**Web tools.** Research, scout, marketing and PM roles get `--allowedTools WebSearch,WebFetch`. Other roles do not.

## Session lifecycle

```
            start                 step done + pause            resume
 Queued ──────────► Running ───────────────────────► Paused ──────────► Running
   │                  │  ├─ fork ─► (new session, original kept)
   │                  │  ├─ cap reached ─► Waiting (Needs you: APPROVAL)
   │                  │  ├─ 429 ─► Cooling → handed to next target (route.fallback)
   │                  │  └─ stop ─► Stopped (work stays in the worktree)
   └─ can't start ─► Blocked (missing app secret → Needs you: SECRET)
                      └─ exit 0 ─► Ended (summary into the contract, transcript archived)
```

**Commands**

| Action | Claude Code | Codex |
|---|---|---|
| New | `claude -p --session-id <uuid> -n <app>/<module>/<role>#<n> --model <m> --effort <e> --fallback-model <f> --max-turns <n> --output-format stream-json --verbose` | `codex exec --json -m <m> -c model_reasoning_effort=<e> --sandbox workspace-write -C <dir>` (the session id comes from the first event) |
| Agent file | `--agent <name>` or `--append-system-prompt "$(cat …)"` | the agent's `.toml` in `CODEX_HOME/agents` |
| MCP servers | `--mcp-config <json>` | `[mcp_servers]` in the session's `CODEX_HOME` config |
| Resume | `claude -p --resume <id>` | `codex exec resume <id>` |
| Fork | `claude -p --resume <id> --fork-session` | `codex exec fork <id>` |
| Throwaway | `--no-session-persistence` | `--ephemeral` |
| Pause | SIGINT after the current step finishes, then SIGTERM after 10 s | same |

**Rules**
- One session per task, in one working directory.
- Always use explicit ids, never `--continue`.
- A new task always gets a fresh session; resume is only for the same task.
- Refreshes stay in the same session: a context refresh (the conversation grew too large), a cold resume and a model change all continue the same session row. Only a usage-limit handoff to another account creates a new session (lineage `handoff`), and Fork creates one on purpose.
- Change model: a running session pauses after its current step and resumes its transcript on the new model (`--resume … --model`, `codex exec resume … -m`); the first turn re-reads the conversation at the new model's price.
- Re-running on a different model starts a new session, so the running one keeps its warm cache.

**Blocked on a missing app secret.** The launch is stored as the setting `session.<id>.pending` (the original instructions, prompt and secret names). When you save the secret, the session relaunches with exactly those, so nothing is rewritten.

**What a session reads.** Before spawning, Shipwright prepares the working directory MobPilot's way: one guide file holding the role's sections, the QA playbook for QA roles, and team learnings. A `CLAUDE.md` indexes them by line number, so the agent reads only the section it needs.

## Usage and limits

| Source | Read from | Gives |
|---|---|---|
| Codex plan | `rate_limits` in each run's JSON events and in `CODEX_HOME/sessions/**.jsonl` | `primary` = 5-hour window (300 min), `secondary` = weekly (10,080 min), each with `used_percent` and `resets_at` |
| Claude plan | The claude.ai usage data that `claude-usage-bar` parses (`five_hour`, `seven_day`, `seven_day_opus`, `seven_day_sonnet` with `resets_at`), plus any rate-limit events in the stream, plus learned 429s | 5-hour, weekly and weekly-Opus % with reset times. This endpoint is internal, so it is treated as a hint |

## Login health

```
Healthy ──429──► Cooling(backoff 3 s → 6 → 12 … max 5 min) ──timer──► Retrying ──ok──► Healthy
   │                                                         └─fail──► Cooling (longer)
   ├─5xx streak (8)──► Provider paused 30–60 s, then one probe
   ├─model refused or not on plan──► that model locked out on this account only
   └─401 or revoked──► Expired (terminal: needs you)
```

## Router (Rivet)

**When it runs.** Once per task start. It never runs mid-task, because a task's model is fixed once it starts.

**Candidates.** Every allowed model for the role, across every login with free slots, that passes the role's model floor and the locked rules.

**Score.**

| Factor | Default weight | Meaning |
|---|---|---|
| Quality fit | 40% | Model tier against the role's floor and task difficulty (failed loops raise the floor) |
| Cost | 25% | API-equivalent $ per million blended tokens; plan quota counts as ~0 marginal cost while it has headroom |
| Cache warmth | 15% | A recent session for the same task, account and model whose cache is still warm |
| Quota headroom | 15% | Remaining % in the 5-hour and weekly windows, minus your reserve |
| Speed | 5% | Median time to first token from recent sessions |

**Strategies.**
- **Auto score.** Uses the weighted score above.
- **Priority list.** Tries targets in a fixed order.
- **Cheapest first.**
- **Cache-aware.**
- **Quota headroom.**
- **Reset-aware.** If a plan window resets within 15 minutes, the task waits instead of moving to another login.

**Locked rules (always applied).**
1. Analysts A and B use different providers.
2. Test code comes from a different provider than the code it tests.
3. A task's model is fixed once it starts.
4. Every role has a model floor. Two failed loops raise the floor (for example to Opus).
5. Ultra effort is off.
6. Plan logins are never shared between people. Free or keyless providers are never used. Contracts and code are never compressed lossily.

**When a limit is close** (toggles on screen 02):
- Pause new tasks on a login at 90%.
- Move to another login on the same CLI first.
- Same model family first, then the other provider.
- Translate Claude ↔ GPT only as a last resort.

**Fallback chains.** Each routing role has one, for example:
- `plan`: Opus 5.5 on login A → Opus 5.5 on login B → GPT-6.2-Astra.
- `build`: Sonnet 5.5 (Claude Max) → Sonnet 5.5 (login B) → GPT-6.2-Sol.

**Decision log.** Every pick and every fallback is written as an event with its reasons, for example "Cache on login A was warm", "Claude Max at 91% and login B rate limited → GPT-6.2-Sol", or "Locked: must differ from the code's provider". Screen 19 reads this log.

## Budgets and caps

| Level | Default | At 80% | At 100% |
|---|---|---|---|
| Month | $150 | alert | new tasks wait |
| App | estimate + 30% | alert (Cost watcher) | run stops at the next gate |
| Phase | from the build plan | alert | phase waits |
| Task | turns, fresh tokens, minutes (e.g. 40 turns, 300k, 30 min) | — | the session stops after its step; Needs you: APPROVAL |

## Local proxy (Milestone 2, open question)

The local proxy is an optional OpenAI-compatible endpoint at `127.0.0.1:20130/v1`. It runs on localhost only and needs a per-app token. It needs no API keys, and plan logins never go through it.

Earlier drafts described it as the key router for Lane 2. With no keys, that job is gone. What is left is:
- Format translation, for tools that can't be pointed at a CLI.
- RTK compression of tool output only.
- The same health and fallback logic as the router.

**Open question:** is it still worth building? Nothing in M1 depends on it. Decide before M2 starts. Until then, treat it as unplanned.

## Memory and cache

Agents never share a chat. They remember through files in the app folder: the vault (docs, contracts, notes), `.shipwright/progress.md`, and handoff notes. Screens 25 (Project graph) and 26 (Memory and cache) show this. Code: `packages/vault`, `apps/desktop/src/main/memory.ts`, and the memory hooks in `packages/sessions/src/manager.ts`.

```
vault ─► context pack ─► prompt cache ─► session ─► handoff note ─► vault
```

**Context pack.** Built when a session starts (hook `contextPack`) and saved in `context_packs`. Default budget: 8k tokens. Parts, in order:

| Part | Why it is in |
|---|---|
| Focus notes | Notes that match the task |
| Progress checkpoint | `.shipwright/progress.md` |
| Last handoff note for this role | What the previous session of the same role left |
| Properties and summary of 1-hop links | What the focus notes point to |

Code is left out on purpose. Agents query CodeGraph for code. Screen 26 lists what was left out and why.

**Prompt cache.**

| Item | Rule |
|---|---|
| TTL | Claude `-p` on a subscription: 1 hour by default (5 minutes once usage credits are drawn); the TTL each session really gets is read from the 5m/1h split Claude reports. Codex: 5 minutes. See [12-tokens-and-cache.md](12-tokens-and-cache.md) |
| 1 hour | `ENABLE_PROMPT_CACHING_1H=1` for roles in `longCacheRoles` (default: reviewer). Claude only |
| Cache write cost | 1.25x the input price for 5 minutes, 2x for 1 hour. Cost uses the 5-minute / 1-hour split that Claude reports |
| Stats | `onUsage` adds each turn to `usage_hourly`: tokens, cost, and money saved by cache reads |

**Session rules** (setting `memory.rules`, edited with `memory.setRules`):

| Rule | Default |
|---|---|
| Resume only while warm | On. If the cache has gone cold, the same session restarts with a fresh CLI context from the handoff note and progress file instead of re-reading a cold transcript (`resumeWarm`). The session id, totals and log stay the same |
| Hand off at 70% of the context window | On, with a 400k window: about 280k. It replaces the fixed 300k (`sessions.contextHandoffTokens`) while on |
| Fork, not retry | On. A failed task re-runs as a fork, not an in-place retry |
| Pre-warm | On. Before a parallel batch of one role, one tiny session warms the shared prefix (`memory.prewarm`) |
| Transcripts | Stored session logs are kept 30 days. Handoff notes are kept forever |

**Handoff notes.** When a session settles (ended, stopped, failed, waiting, paused), `onSettled` writes `.shipwright/handoffs/<date>-<role>-<id>.md`: front matter (session, role, model, state, tokens), the summary, the notes it read and wrote as wikilinks, and the end of `progress.md`. The next session of that role gets it in its context pack.

**CodeGraph.** Each app folder is indexed once with `codegraph init -y --local-only`. After a session writes files, `codegraph sync` runs in the background. Sessions get it as an MCP server: Claude through `--mcp-config <file>`, Codex through `-c mcp_servers.codegraph.command=…` and `-c mcp_servers.codegraph.args=["serve","--mcp"]`. The pack tells the agent to call `codegraph_explore` before grep.
