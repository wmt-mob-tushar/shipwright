# Agent Orchestrator (Orchestrator.inc): product deep dive

Research date and access date for every link: **2026-12-10**. This page covers the product side: what it is, who makes it, how it connects to agents, how it orchestrates, its screens, pricing, licence and what users say. The source-level review of the same version (ACP client, account folders, permission policies, per-CLI launch flags) is in [agent-orchestrator-review.md](agent-orchestrator-review.md); this page does not repeat it. The summary, the comparison with Shipwright and the adopt list are also in [agentic-landscape.md §6](agentic-landscape.md).

Screenshots below were taken from the public website with a headless browser. They show the vendor's marketing renders, not this machine's install. Nothing from the product (code, UI, branding) is meant to be copied into Shipwright.

---

## 1. Identity, lineage and licence

| Item | Finding | Source |
|---|---|---|
| Name | "Orchestrator.inc", also called "Agent Orchestrator" or "AO". Desktop `productName` "Orchestrator"; CLI `ao` | [README](https://github.com/OrchestratorInc/agent-orchestrator); bundle `package.json` |
| Canonical repo | `OrchestratorInc/agent-orchestrator`, created 2026-02-13. About 15.7k stars, 2.1k forks, 1,728 open issues on 2026-12-10 | GitHub API (`gh api repos/OrchestratorInc/agent-orchestrator`) |
| Earlier names | `ComposioHQ/agent-orchestrator`, `AgentWrapper/agent-orchestrator` and `Untrivial-ai/agent-orchestrator` all redirect to `OrchestratorInc/agent-orchestrator`. It started inside Composio in Feb 2026 and moved to its creator's own organisation by June 2026 (third-party) | GitHub API redirects; [Ry Walker research](https://rywalker.com/research/agent-orchestrator) |
| The URL in the brief | `aoagents/agent-orchestrator` redirects to `aoagents/ReverbCode` (12 stars, no licence), a separate, smaller project. It is **not** the code in the AppImage. The npm package `@aoagents/ao` is the old CLI | GitHub API; [README](https://github.com/OrchestratorInc/agent-orchestrator) npm link on the website |
| Version reviewed | v0.15.10 stable (2026-12-06). Stable releases come every few days (0.14.5 on 2026-10-22 → 0.15.10 on 2026-12-06, 17 stable tags), plus daily nightlies | [Releases](https://github.com/OrchestratorInc/agent-orchestrator/releases) |
| Licence | **Apache-2.0** (repo `LICENSE`, README badge, website). The AppImage's `package.json` says MIT, which is wrong or stale. Treat it as Apache-2.0 | [LICENSE](https://github.com/OrchestratorInc/agent-orchestrator/blob/v0.15.10/LICENSE); [orchestrator.inc](https://orchestrator.inc) |
| Platforms | macOS (arm64, x64), Windows, Linux (AppImage, deb, rpm); iPhone/iPad and Android companion apps; Homebrew cask, winget | [README → Install](https://github.com/OrchestratorInc/agent-orchestrator#install) |
| Telemetry | On by default; "never your code, prompts, agent conversations, or credentials", but it **does** include an installation id and your **GitHub username** (and your AO Cloud email if signed in). Can be turned off in Settings | [README → Product telemetry](https://github.com/OrchestratorInc/agent-orchestrator#product-telemetry) |

## 2. What it is, in one paragraph

A local desktop workspace (Electron app plus a Go daemon on `127.0.0.1`) for running a **fleet** of coding agents on existing GitHub or GitLab repos. Each task becomes a **session**: one agent, one git worktree, one branch, usually one PR. A per-project **orchestrator** session (an ordinary agent with a coordination-only prompt) splits a goal into workers. A **board** sorts sessions into lanes from live facts (agent activity, PR, CI, reviews). An **SCM observer** sends CI failures, review comments and merge conflicts back to the session that owns the branch. A read-only **reviewer** agent can review every PR first. You can work in a structured **Chat** view or the agent's own **terminal UI**, and switch between them. Tagline: "Stop babysitting agents. Start merging real work." ([orchestrator.inc](https://orchestrator.inc), [README](https://github.com/OrchestratorInc/agent-orchestrator))

![Orchestrator.inc home page hero](img/ao-site-hero.jpg)

## 3. How it connects providers

Detail and per-CLI flags: [review §1–2](agent-orchestrator-review.md). Summary:

| Piece (in the AppImage `resources/`) | Role |
|---|---|
| `daemon/ao` | Go daemon and CLI. REST + SSE (`/api/v1/events`, `Last-Event-ID` replay) + WebSocket terminal mux, loopback only. Every CLI command is an HTTP call to it. All state under `~/.ao` (SQLite, triggers → change log → SSE) |
| `daemon/ao-chat-host` | Detached host per Chat session that owns the provider process, so closing the app or updating the daemon does not stop a running turn. Loopback port plus a 256-bit capability file (mode 0600) |
| `daemon/ao-mcp` | Small stdio MCP server given to every Chat session: HTML preview/render ("artifacts") and optional computer-use tools. Talks to the daemon, never gets credentials |
| `acp-runtime` | Pinned Node + `@agentclientprotocol/claude-agent-acp` bridge, used only for Claude Code. Other ACP agents (Qwen, Kimi, Copilot, OpenCode, Cursor, Droid, Grok, …) are the user's own CLIs started in ACP mode. Codex uses its own `codex app-server`, not ACP |
| `tmux` | Bundled tmux 3.5a. Terminal-UI sessions now run in a native PTY host; tmux is the legacy fallback |
| `browser-extension`, `agent-browser` | Per-session browser: an Electron view driven over CDP, an optional Chrome extension reaching the daemon by native messaging, and agent-browser. No open remote-debugging port |

Rules it keeps: it never ships or swaps the provider CLI (except the Claude ACP bridge), never reads tokens, and runs each account in its own CLI config folder whose history folders are symlinked to the machine's, so the **same conversation can move to another account** when one hits its usage limit ([review §2.6](agent-orchestrator-review.md)). The website says it "does not proxy API calls. Providers bill usage directly" ([orchestrator.inc](https://orchestrator.inc)).

Agents: the website says **38**; the README lists 44 names. Support is split into three registries: worker (terminal UI), Chat (ACP or Codex app-server, about 15) and reviewer (about 23). Gemini CLI is terminal-only until AO's ACP conformance tests pass ([STATUS.md](https://github.com/OrchestratorInc/agent-orchestrator/blob/main/docs/STATUS.md), [agent matrix](https://docs.orchestrator.inc/plugins/agents)).

## 4. Orchestration logic

| Concern | Behaviour | Source |
|---|---|---|
| Planning | An LLM orchestrator session plans and spawns workers through the `ao` CLI. No DAG, no gates. It is told not to write code and not to merge unless asked | [review §3](agent-orchestrator-review.md); site "Orchestrator" section |
| Spawning | One worktree per session at `worktrees/<project>/<session>`, branch renamed to an LLM-made slug | [architecture.md](https://github.com/OrchestratorInc/agent-orchestrator/blob/main/docs/architecture.md) |
| Status | Display status is derived on read from a few stored facts; board lanes are Working → Needs you → In review → Ready to merge | site "Board" section; [architecture.md](https://github.com/OrchestratorInc/agent-orchestrator/blob/main/docs/architecture.md) |
| Reactions | PR polled every 30 s (ETag). CI failure, review comment or conflict → message to the owning session with the failing check and log link. Messages queue per session, batch into one turn, or "steer" into the running turn | [scm-observer.md](https://github.com/OrchestratorInc/agent-orchestrator/blob/main/docs/scm-observer.md) |
| Review | Reviewer agent per PR head commit, auto-starts after the worker is idle for a minute, retry cap per head | [review §3](agent-orchestrator-review.md) |
| Merge | Squash merge from the app after checks and review; stacked-PR guard | same |
| Notifications | Durable feed: needs input, ready to merge, merged, closed, review done or changes requested; tray and mobile push | [STATUS.md](https://github.com/OrchestratorInc/agent-orchestrator/blob/main/docs/STATUS.md) |
| Usage limits | Auto-resume at the reported reset; optional hand-off of the same native conversation to another signed-in account (since 0.15.6) | [changelog](https://orchestrator.inc/changelog/) |
| Scheduling | "Automations": scheduled prompts; since 0.15.9 other services can trigger them | [changelog](https://orchestrator.inc/changelog/) |
| Concurrency | Local: unlimited by design. Cloud: 15 (Starter) or 50 (Pro) agents at once | [pricing](https://orchestrator.inc/#pricing) |

![The orchestrator splitting one goal into three workers, each on a different agent](img/ao-site-orchestrator.jpg)

![Board with lanes derived from agent, PR, CI and review facts](img/ao-site-board.jpg)

![A failed check and a review comment routed back to the owning session](img/ao-site-feedback-loop.jpg)

## 5. Feature list (v0.15.10)

- **Sessions and projects** sidebar, pinning; per-session tabs for chat, extra terminals and files; right rail with Summary, Files, Browser, Reviews, Side chat, Artifacts.
- **Chat ↔ terminal UI** switch on the same session and worktree (Claude Code and Codex); change agent, model or effort mid-session.
- **Subagents shown as a team**; **session forks with file rollback** (0.15.6).
- **Import** earlier Claude Code and Codex chats (0.15.1), and from eleven more agents (0.15.7).
- **Per-worker browser** with browser approvals (0.15.7) and per-project temporary browsers (0.15.9).
- **Artifacts** (HTML previews made by agents through `ao-mcp`), artifact search, comments on shared pages.
- **Usage page**, context meter and quota readout per session.
- **Automations** (scheduled or externally triggered prompts).
- **Mobile app** (iOS, Android): push for questions and approvals, reply, approve, open a terminal, start a worker, review PRs. Pairing by QR; same Wi-Fi, managed HTTPS tunnel (paid) or Tailscale.
- **Cloud agents** in hosted sandboxes (paid), **remote hosts** on your own Linux VM (experimental), "bring your own Coder deployment" (Pro).
- **Issue intake** from GitHub/GitLab (read-only, opt-in); Linear not supported.
- **Agent-drivable**: `ao` CLI and `ao setup --json`; "ask your coding agent to set up Orchestrator" via `orchestrator.inc/install.md`.

Sources: [README](https://github.com/OrchestratorInc/agent-orchestrator), [changelog](https://orchestrator.inc/changelog/), [docs](https://docs.orchestrator.inc/).

![Agents section: 38 agents, chat or terminal](img/ao-site-agents.jpg)

## 6. Pricing

"Free and open source for local. Pricing applies to Cloud only."

| Plan | Price | What you get |
|---|---|---|
| Free | $0 | Unlimited local agents, any supported agent, orchestrator, workers and PR reviews, 2 devices signed in, LAN/Tailscale/HTTPS tunnel, no account |
| Starter | $20/month (7-day trial) | 15 cloud agents at once, 5 cloud projects, cloud PRs/CI fixes/reviews, cloud relay, unlimited devices |
| Pro | $40/month (7-day trial) | 50 cloud agents at once, 20 cloud projects, bring your own Coder deployment |
| Enterprise | Custom | Unlimited, collaboration on cloud agents, SSO, team management, SLA, no session-hour caps |

Model usage is never resold: agents use your own plan logins or keys ([orchestrator.inc → Pricing](https://orchestrator.inc/#pricing)).

![Pricing section](img/ao-site-pricing.jpg)

## 7. Security model

| Area | What AO does | Gap or caveat |
|---|---|---|
| Network | Daemon binds to loopback; mobile is an opt-in listener with a connection password; chat hosts use a capability file | Open bug: a **revoked phone keeps full access** through the shared account token ([#8761](https://github.com/OrchestratorInc/agent-orchestrator/issues/8761)) |
| Credentials | Never reads CLI tokens; keys reach sessions only through the process environment, never argv; credential env vars blanked per account | — |
| Agent permissions | Approvals shown with the agent's own options, parked durably; policies never pick "allow always" | AO's own status doc: "native modes and prompts are not OS or network isolation" ([STATUS.md](https://github.com/OrchestratorInc/agent-orchestrator/blob/main/docs/STATUS.md)). Worktrees are not sandboxes |
| ACP surface | Advertises no `fs` and no `terminal` client capabilities, so there is no second execution path | — |
| Telemetry | Opt-out, sends GitHub username | Privacy-sensitive for some teams |

## 8. What users say

Independent discussion is thinner than the star count suggests. Most quotes are on the vendor site.

| Signal | What it says | Source |
|---|---|---|
| Website testimonials (vendor-chosen) | Clear "which agent is doing what" from orchestrator + board; splitting big features into several PRs; "shipped five features without touching a PR"; one red-team test reports human reviews dropping from 27 to 8 | [orchestrator.inc](https://orchestrator.inc) (unverified, vendor-selected) |
| Augment Code review (May 2026, via third party) | Praised the lifecycle manager for catching CI failures and retrying; saw two of four agents **idle 90+ seconds waiting for tool approval** | [Ry Walker research](https://rywalker.com/research/agent-orchestrator) citing [Augment Code](https://www.augmentcode.com/tools/open-source-agent-orchestrators) (second-hand) |
| Ry Walker research (≈June 2026, v0.9.x era) | Strengths: worktree isolation, automatic CI and review loops, many agents. Weaknesses: lost corporate sponsor, one main maintainer, ~945 open issues then, tmux needed, GitHub-first, no SSO or audit log at the time | [rywalker.com](https://rywalker.com/research/agent-orchestrator) (partly out of date: Go rewrite, mobile, cloud and SSO tier came later) |
| GitHub issues (open) | Scale: "crashes under load (40+ workers) with no concurrency cap, no worktree GC" ([#3921](https://github.com/OrchestratorInc/agent-orchestrator/issues/3921)); users ask to **stagger parallel sessions so they don't all burn through the usage limit at once** ([#8385](https://github.com/OrchestratorInc/agent-orchestrator/issues/8385)); sessions freezing in "waiting input" ([#3738](https://github.com/OrchestratorInc/agent-orchestrator/issues/3738)); orchestrator stuck after daemon restart ([#6695](https://github.com/OrchestratorInc/agent-orchestrator/issues/6695)); report batches starving delivery ([#6119](https://github.com/OrchestratorInc/agent-orchestrator/issues/6119)); Windows crash loop re-opening review chats of hundreds of exited sessions ([#10722](https://github.com/OrchestratorInc/agent-orchestrator/issues/10722)). 202 open issues carry the `bug` label | GitHub search, 2026-12-10 |
| Most-reacted requests | Label-based issue intake, Jujutsu workspaces, more harnesses (GLM ZCode), background-task controls | GitHub search sorted by reactions |

**Reading:** people like the "fleet + board + PR feedback loop" shape. The recurring pains are reliability of long-lived sessions at scale, usage-limit pile-ups when many agents start together, approval waits, and the volume of open issues from a very fast release cadence.

## 9. Verdict for Shipwright

AO is the strongest open reference for **the supervision layer** (connectors, accounts, long-lived sessions, PR feedback loop, board, mobile approvals). It has **no cost or quota routing, no pipeline, no gates and no design or device QA**, which is where Shipwright is different. The comparison table and the prioritised adopt list are in [agentic-landscape.md §6](agentic-landscape.md#6-agent-orchestrator-deep-dive-and-new-tools-2026-12-10).

## Not verified

- No AO binary was run on this machine; everything is from the website, docs, README, changelog, issues, repo metadata and the earlier source review.
- Testimonials are vendor-selected. The Augment Code observation is quoted second-hand.
- "38 agents" (website) vs 44 names (README) vs the registry counts in [the review](agent-orchestrator-review.md) differ because worker, Chat and reviewer support differ per agent.
- Cloud sandbox isolation details (VM vs container, network policy) were not found.
