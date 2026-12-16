# Shipwright build docs

This folder explains how Shipwright is built: the desktop app, its engine, and how each screen in the Pencil design becomes working software. For *what* Shipwright is and why, see the research docs: [PLATFORM.md](../PLATFORM.md), the [platform page](../index.html) and the [Pencil UI spec](../UI-SPEC-PENCIL.md).

The source design is the Pencil file `pencil-new.pen`. It has 43 frames: 37 product screens, the Rivet character sheet, a scenario map and 5 storyboard stages. The scenario map (`AZ3ld`) sets the screen numbers.

## Architecture (how it works today)

Written from the code on disk and checked against it; anything not confirmed is marked *(unverified)*. In the app, open **Developer → Docs** to read these with rendered Mermaid diagrams, search, and "Read about this" links from the Architecture map.

| Doc | What it answers |
|---|---|
| [Overview](architecture/overview.md) | Processes, packages and what each owns, data stores (SQLite tables, SHIPWRIGHT_HOME, keychain), the tRPC IPC, external CLIs and MCP servers |
| [Backend](architecture/backend.md) | Main process: engine boot, SessionManager, router, pipeline P0–P7, doctor, Pencil guard, device QA, harnesses, Ask Rivet/control MCP, learned skills, naming, Supabase, connections, GitHub |
| [Frontend](architecture/frontend.md) | Renderer: routes, Shell and sticky system, theme tokens and type scale, shared primitives, TanStack Query + tRPC subscriptions, screens and their data |
| [Tokens](architecture/tokens.md) | Token optimisation end to end: what each technique does, where it lives in code, how savings are measured, and the gaps |
| [Flows](architecture/flows.md) | Sequence diagrams: new app through G2–G7, limit and fallback, Ask Rivet proposal and confirm, device QA replay |

The numbered docs below are the original build plan; where they disagree with the architecture set, the architecture set reflects the current code.

## Reading order

| # | Doc | What it answers |
|---|---|---|
| 1 | [Tech stack](01-tech-stack.md) | Which tools and libraries, which versions, and why |
| 2 | [Architecture](02-architecture.md) | Processes, packages, IPC, event log; how a click becomes a CLI session |
| 3 | [Screen map](03-screen-map.md) | All 37 screens: Pencil node, route, data, engine pieces, milestone |
| 4 | [Session manager](04-session-manager.md) | Accounts (CLI logins), sessions, router (the OmniRoute-like part), budgets, memory and cache |
| 5 | [Data model](05-data-model.md) | SQLite tables and events |
| 6 | [Integrations](06-integrations.md) | Every CLI, MCP server and external API, and the code reused from MobPilot and other projects |
| 7 | [Security](07-security.md) | Keychain (app secrets), agent guardrails, plan-terms rules |
| 8 | [Dev setup](08-dev-setup.md) | Prerequisites, install, run, test, package |
| 9 | [Roadmap](09-roadmap.md) | Milestones M1–M5 as checklists |
| 10 | [Team library](10-team-library.md) | Company agents and skills (agentic-coding-guidelines) in every session, Shipwright agents, token rules |
| 11 | [Orchestrator](11-orchestrator.md) | Design and Build: the step DAG, script steps, locks, module worktrees, fix loop, per-role tools |
| 12 | [Tokens and cache](12-tokens-and-cache.md) | Step result cache (SQLite, optional Redis), shared knowledge across apps, terse output, RTK, prompt-cache layout, MCP trim |
| Research | [Agentic landscape](../research/agentic-landscape.md) | Best practices, token and cost reduction, similar tools compared, how Shipwright differs, ranked recommendations (2026-12-10) |
| Research | [Agent Orchestrator deep dive](../research/agent-orchestrator.md) | Orchestrator.inc (Agent Orchestrator): what it is, connectors, orchestration, screens, pricing, licence, what users say; links to the comparison and adopt list in landscape §6 (2026-12-10) |
| Research | [Agent Orchestrator source review](../research/agent-orchestrator-review.md) | v0.15.10 internals: ACP client, per-CLI launch flags, account folders, permission policies, ACP pitfalls for Shipwright's adapter (2026-12-10) |

## Session logs

Every working session gets a log in [../sessions/](../sessions/), recording the decisions made, what was built, and what comes next.

- [2026-12-09](../sessions/2026-12-09.md): the Pencil design was reviewed, the tech stack chosen, and Milestone 1 planned.
