# 3. Screen map

Each of the 37 screens in `pencil-new.pen` has an entry here. Every entry gives the screen's Pencil node, its route in the app, what it shows, the engine pieces behind it, and its milestone. The scenario map (`AZ3ld`) and the storyboard frames (Stage 1–5) set the order in which a user meets the screens.

## Shared frame (on every screen)

- **Sidebar:** Home, Analytics, Ideas radar, Agents board, Device lab, Marketplace, Settings, and a "New app" button.
- **APPS list:** every registered app, each with a status dot.
- **MODEL ACCOUNTS widget:**
  - Claude Code (plan logins)
  - Codex CLI (plan logins)

  Each shows its slots in use. There is no key router.
- **Budget meter:** month spend / monthly cap.
- **Workspace chip:** "Mobile team · wmt-tushar · local".
- **Top bar:** breadcrumb and ⌘K search ("Search apps, agents, documents").
- **Per-app tabs:** Pipeline, Documents, Graph, Memory, Build, Bugs, Security, Agents, Marketing, Assets, Store, Tokens, Releases.
- **Common controls:** Pause app, Stop app, Take over.
- **Rivet:** the otter mascot. Each team has an outfit colour; Rivet is shown at 96, 52, 40 and 28 px, and below 24 px as a team dot. Rivet always appears next to the role name, never in place of it.

## Stage 1: Set up the crew (once per machine)

Tools, accounts, models, agents and skills.

| # | Screen (node) | Route | Shows and does | Engine | M |
|---|---|---|---|---|---|
| 01 | First run: machine check (`B7r6b0`) | `/setup` | Rivet's greeting, "8 checked · 3 need attention". Rows for Claude Code (version, sign-in, models), Codex CLI, Firebase CLI, Android SDK/ADB with devices, Maestro, iOS builds (Mac agent or Codemagic), Pencil MCP. Buttons: Re-check, Fix PATH, Install, Set up later, Continue to budgets | `machine.check`, `machine.fix` (MobPilot `doctor`, plus login-shell PATH resolution) | 1 |
| 02 | Accounts and limits (`RgbuA`) | `/settings/accounts` | Plan logins only, each with 5-hour, weekly and weekly-Opus meters and reset times, and its own config folder. The current login on this machine is linked on its own. "Add account" menu: Use the current login, Sign in with browser (Claude account or ChatGPT account), or Terminal command. Fallback order per routing role. "When a limit is close" toggles. "ALWAYS OFF" list. No API keys, no gateway | `accounts.*`, usage readers, login health machine, chains | 1 |
| 03 | Models and routing (`cnI7A`) | `/settings/models` | Presets Thrifty, Balanced and Quality. Role table: provider, model, effort, fallback, cap, why. Live command preview. "Rules the router enforces". Keychain names for app secrets (stored or missing). Footer estimate | `router.roles`, `router.setRole`, `router.preset` | 1 |
| 04 | Auto routing (`QkOlk`) | `/settings/routing` | Mode: Off / Auto / Auto + local proxy (open question, see 04). Strategies. Weight sliders (quality 40, cost 25, cache 15, quota 15, speed 5). Per-role rules (allowed models, floor, strategy, last pick). "Try the router" simulator. Local proxy panel (open question) | `router.simulate`, scoring; proxy in M2 | 1 (proxy M2) |
| 05 | Crew setup (`Cfl37`) | `/settings/crew` | Scans `~/.claude` and `~/.codex`: roles found, Create / Update / Ready. Agent file diff, Codex twin, skills and instructions attached or missing, and what to update. Variants go to `~/.shipwright/agents` | agent-file scanner, diff, variant writer | 2 |
| 06 | Meet Rivet (`Y0Zo7`) | `/about/rivet` | The character sheet: one otter, 7 team outfits, avatar sizes, usage rules. Shows who is working on what | `packages/tokens` avatars | 1 |
| 07 | Marketplace (`Esw1Z`) | `/marketplace` | Tabs Discover, Installed, My library, Drafts. Filters by type, team and source. Featured team pack. Detail panel with files, evals, needs and versions | registry, install and update, scopes | 2 |
| 08 | Create agent (`loCom`) | `/marketplace/new-agent` | 5 steps: Describe, Generate, Review, Test, Publish. Model, caps, tool permissions, dry run on a copy of an app | generator, sandbox test run, file-scope check | 2 |
| 09 | Create skill (`B6TS4F`) | `/marketplace/new-skill` | File tree, SKILL.md editor, "Notes from Rivet", trigger test ("Would it load?"), evals. Publishing needs all evals passing | trigger test, `claude plugin eval` | 2 |

## Stage 2: Start an app

Find an idea, describe it, approve the plan before anything runs.

| # | Screen (node) | Route | Shows and does | Engine | M |
|---|---|---|---|---|---|
| 10 | Ideas radar (`B8y4vs`) | `/radar` | Daily ideas and breakout apps from 6 platforms, scored with sources. 07:00 Scout run: posts read, pain clusters, new ideas, breakout apps, cost against the daily cap. Idea cards with scores and estimates. "Start research" is gate G1 | scheduler, sources, Haiku classify and Sonnet shortlist | 3 |
| 11 | New app: intake (`hLSym`) | `/apps/new` | Stack, platforms and backend in 5 steps: Idea, Stack and backend, Login and money, Brand and testers, Review. "Wakes" list per choice. Live estimate | intake → `00-intake.md`, estimator | 3 |
| 12 | Build plan (`rAQpE`) | `/apps/:app/plan` | Recommended models and workflow. Cost range, tokens, agent time, your time. Per-phase table, "Why Rivet picked these", preset compare, "Before you start" checklist, suggested budget | estimator, router presets, readiness checks | 3 |

## Stage 3: Run the crew (every day)

Watch, unblock, start, pause and stop agents.

| # | Screen (node) | Route | Shows and does | Engine | M |
|---|---|---|---|---|---|
| 13 | Home: command center (`f6Z7hv`) | `/` | KPIs (agents running, need you, tokens today, month spend, earned). App × phase matrix. "Running now" with account slots. Needs you. Notifications | `sessions.list`, `needsYou.list`, `spend.*`, `notifications.feed` | 1 |
| 14 | Add a secret (`tjsCp`) | modal over Home | Variable name, masked value with format detection, "Use for" (one app, or shared). "Save and resume" resumes only the blocked task | `needsYou.saveSecret` → keychain → resume session | 1 |
| 15 | Agents board (`CvKwh`) | `/agents` | Running / Waiting / Queued / Done. Rows with fresh tokens against the cap. Detail: the exact command, cache %, live stream log. Pause, Re-run on…, Stop | `sessions.events` subscription | 1 |
| 16 | Sessions (`AJTIo`) | `/agents/sessions` | "How a session works" strip. Table with account, model, cache warmth and state (new, running, paused, resumed, forked, ended). Detail with account, config folder, worktree, context pack, transcript and lineage. Resume, Fork, Transcript, Import from `~/.claude` | sessions lifecycle | 1 |
| 17 | New session (`bkjX2`) | dialog | New / Resume / Fork. App, module, agent, task. Account ("Rivet's pick" with its reason), model and effort, worktree, limits, context pack. "WHAT WILL RUN" | `router.preview`, `sessions.start` | 1 |
| 18 | Workspace: folder graph (`Pkq98`) | `/agents/workspace` | Folder tree with git status, owners and worktrees. Live code diff, build output and script checks. codegraph impact | worktrees, file locks, codegraph | 2 |
| 19 | Model usage (`dlUKv`) | `/agents/usage` | Tokens by provider, auto picks, savings against an all-Opus run, cache %. Sankey (agent → model). Router decision log with reasons | `router.decisions`, `spend.byModel` | 1 |
| 20 | Agent workflow (`YQuHe`) | `/apps/:app/workflow` | n8n-style canvas of the build loop: nodes, joins, IF, loop. Node panel. Editor / Executions / Versions | workflow DAG engine | 2 |
| 21 | Pause or stop (`AV5Ua`) | dialog | Pause: each agent finishes its step, then resumes later. Stop: ends now; work stays in the worktree. "Pause until": I resume / window reset / tomorrow 09:00 | lifecycle, croner | 1 |

## Stage 4: Build one app, gate by gate

PantryPal, QuickInvoice, FitStreak and PetPal show every gate once.

| # | Screen (node) | Route | Shows and does | Engine | M |
|---|---|---|---|---|---|
| 22 | App pipeline (`B048r`) | `/apps/:app` | Phases P0–P7 with tokens, cost, time, outputs and the QA line. App budget, Needs you, "Awake now" | pipeline machine | 3 |
| 23 | Research verdict, G2 (`wwreR`) | `/apps/:app/gates/g2` | Reconciled verdict and scores, TAM/SAM/SOM with sources, competitor matrix, where the two analysts disagree. Approve / Reject with comments | two analysts + reconcile, gate | 3 |
| 24 | Documents, G3 (`a0mbqB`) | `/apps/:app/docs` | Contract tree `00`–`09`, rendered view and a diff of your edits, "Read by" list, QA testability, context packs under 8k | contracts store, pack builder | 3 |
| 25 | Project graph (`QxSaE`) | `/apps/:app/graph` | Obsidian-style graph of contracts, code, tests, bugs and sessions with backlinks. Groups Docs, Modules, Design, Tests, Bugs, Code, Marketing and Sessions, each with a switch. View: whole vault or local, link depth, show orphans, live sessions. Edges: links, and session read / wrote. Note panel: properties (status, owner, depends, files), links out, backlinks, and the sessions that read it with their cache warmth. "Open vault in Obsidian" | `packages/vault`: indexer, wikilinks, codegraph file imports, context-pack builder; `usage_hourly` and `context_packs` tables; session rules | 1 (extension) |
| 26 | Memory and cache (`CUFsc`) | `/apps/:app/memory` | Vault, context packs, prompt cache, sessions and handoff notes. "How memory works" strip: vault → context pack → prompt cache → session → handoff note. Context pack (≤8k) with each part, its size and why it is in, and what was left out and why. Cache today: hit rate, cached reads, saved, with hourly bars. Session rules. Prompt cache by role (cached prefix, TTL 5 min or 1 h, hit rate, warm on, saved). Rebuild packs, Pre-warm cache | `vault.*` router; `packages/vault`: indexer, wikilinks, codegraph file imports, context-pack builder | 1 (extension) |
| 27 | Design review, G4 (`iD0Xf`) | `/apps/:app/gates/g4` | Phone previews and state checklist, `qa-review.md` counts. Approve screens once QA has no blocking issues | Pencil read, QA flow review | 4 |
| 28 | Asset studio (`yLcrb`) | `/apps/:app/assets` | Required assets, prompt editor (OpenAI / Google / Pencil), variants, crop and export, licences, image budget | image models, Flaticon MCP, exporters | 4 |
| 29 | Build loop, G5 (`m3KhdK`) | `/apps/:app/build` | Module × stage grid (contract → merge), merge order, test counts, detail with design-vs-build match, script output, loop and cap. Bugs loop back with evidence | worktrees, scripts (0 tokens), 3 strikes, merge DAG | 4 |
| 30 | Security review (`LkX2D`) | `/apps/:app/security` | Findings by severity (secrets, RLS, dependencies, auth and permissions); high findings block G6. What it checks, agent guardrails | gitleaks, osv-scanner, RLS checks, transcript scan | 4 |
| 31 | Device lab (`TSgEA`) | `/devices` | Devices (emulator, USB, iPhone via Mac), queue, live run of TC steps with Pencil match %. QA drives a real device and compares screens with the design | openmob, mobpilot-mcp, Maestro | 4 |
| 32 | Release, G6 (`XYBNl`) | `/apps/:app/releases` | Release steps (scripts), tester notes, tester groups, previous releases, Send to testers | Firebase App Distribution | 4 |

## Stage 5: Launch and grow

Marketing from day one, then users, money and spend.

| # | Screen (node) | Route | Shows and does | Engine | M |
|---|---|---|---|---|---|
| 33 | Store guidelines, G7 pre-check (`xjHys`) | `/apps/:app/store` | Built-in App Store and Google Play rules, checked with evidence: pass / fail / warning / manual, with an owner per rule. Rule changes since the last sync. Send fixes to agents | MobPilot `build-audit`, store agent | 5 |
| 34 | Marketing track (`nnrcw`) | `/apps/:app/marketing` | 4 marketing agents beside every phase, phase lane with outputs and hand-offs, messages between agents, ideas | marketing roles, `10-marketing/` | 5 |
| 35 | ASO and SEO (`s7Xz1`) | `/apps/:app/marketing/aso` | Keywords, listing draft with character counters, landing SEO score, articles, launch plan | Firecrawl, store suggest | 5 |
| 36 | Analytics (`X4B1j`) | `/analytics` | Net, MRR, paying users, MAU, build cost against earnings. Per-app revenue, retention, funnel, Clarity signals. Data sources with sync times | RevenueCat, store APIs, Firebase/BigQuery, Clarity | 5 |
| 37 | Tokens and cost (`f9EjNd`) | `/apps/:app/tokens` | Session against fresh tokens, cache %, cost against the app budget, zero-token steps. Spend by phase and model, caps by phase, top agents | `spend.*` | 3 |

## Design-to-code rules

- The colours, fonts and spacing in the Pencil variables are the only source of tokens. `packages/tokens` is generated from them; no colour literals in components.
- The reusable Pencil components (Nav Item, Button, Tag, the Rivet avatars) become React components with the same names.
- A screen is done when its Playwright screenshot matches the PNG exported from its Pencil frame, apart from the live data.
