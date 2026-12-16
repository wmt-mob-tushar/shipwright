# Shipwright: platform overview

Shipwright is a desktop app that turns an app idea into a tested build on your testers' phones. It runs the Claude Code and Codex CLIs already on this machine as ten role agents. Each phase writes short Markdown contracts for the next phase to read, so agents never share a long chat history. Judgment calls go to the right model, and anything mechanical runs as a plain script. You approve the work at seven gates.

This is the research and product document. The build is now under way: see the [build docs](build/README.md) for the tech stack, architecture, screen map and roadmap, and [sessions/](sessions/) for the session logs. The full page with diagrams is `platform.html`.

Name alternates: **Launchyard**, **AppFoundry**.

## Pipeline

```
Intake → Discovery(G1) → Research(G2) → Plan(G3) → Design ∥ QA flow review(G4) → Build: Dev ∥ QA per module(G5) → Release: App Distribution(G6) → Store, later(G7)
                                             └──────── QA track runs from Plan to Release ────────┘
```

| Phase | What happens | Output | Gate |
|---|---|---|---|
| P0 Intake | Asks for: stack (Flutter by default, React Native/Expo, or native), platforms, backend (Supabase by default), monetisation, login methods, languages, brand, tester groups | `00-intake.md` | none |
| P1 Discovery | The Scout mines Reddit, Product Hunt, Hacker News and 1–2★ store reviews, then scores 10 ideas (skipped if you bring an idea) | `01-ideas.md` | G1 pick one |
| P2 Deep research | A Claude analyst and a Codex analyst work in parallel, then an Opus 5.5 reconcile step merges them. Covers: audience, TAM/SAM/SOM with method, competitor matrix, SWOT, trends, pricing/subscription, risks, go/no-go score | `02-research/*` | G2 go / no-go |
| P3 Plan | The PM writes the PRD, personas, MoSCoW list, milestones, subscription plan (RevenueCat), analytics events, app names, and modules with Given/When/Then criteria. The Architect adds the Supabase schema with RLS, API contracts, the dependency DAG and context packs. QA checks every criterion can be tested | `03-prd.md`, `04-architecture.md`, `05-modules/*` | G3 sign off |
| P4 Design | Pencil: the design system first, then every screen for each module, including empty, loading and error states. QA reviews each module's flow as it lands, the Designer fixes issues in the same session, and approved screens become test cases | `06-design/*`, `qa-review.md`, `07-tests/*` drafts | G4 approve screens (no open blocking QA issues) |
| P5 Build | A foundation module comes first. Then modules run the build loop in parallel, each in its own git worktree | code, tests, bugs | G5 per module |
| P6 Release | Full test suite, version bump, build, `firebase appdistribution:distribute`, release notes | `09-releases/*` | G6 send to testers |
| P7 Store (later) | Store listing and screenshots, compliance diagnosis, fastlane/EAS submit, review watch, rejection triage fed back into P5 | submission | G7 always yours |

## Architecture

- **Desktop:** Electron + React, starting from `mobpilot/apps/desktop` and reusing its packages: `core-engine`, `mcp-server` and `ai-orchestrator`.
- **Orchestrator:** Node/TS with an XState v5 state machine per project and an event log in SQLite (`.shipwright/events.db`). A task DAG decides what runs next. Concurrency caps: 3 Claude, 2 Codex, 1 per emulator. Also contains the token router, budget ledger and gate service.
- **ClaudeAdapter:** reuse `Claude-Code-Agent-Monitor/server/lib/run-spawner.js` and `stream-json-parser.js`. Runs `claude -p --output-format stream-json`, with `--resume`, `--model`, `--mcp-config`, `--allowedTools` and `--max-turns`.
- **CodexAdapter (new):** runs `codex exec --json --sandbox workspace-write -C <worktree>` and `codex exec resume`. The flag shape comes from `Cross-LLM-Bridge/codex-claude/backend_codex.go`; re-check the flags on Codex 0.172.
- **ScriptRunner:** reuse `deploy-dashboard/engine/src/lib/run.js` and `jobs.js`.
- **Tools over MCP:** Pencil, openmob, mobpilot, Supabase, Firebase, Firecrawl, codegraph.
- **Monitoring:** Agent Monitor hooks provide a live per-session token view.
- **No Cross-LLM-Bridge in the runtime.** It is a model-swap proxy, not an orchestrator, and its README flags subscription routing as a terms gray area. Shipwright calls each CLI directly.

## Agents

| Agent | Runs on | Key skills and tools |
|---|---|---|
| Scout | Haiku 5.5 sorts posts, Sonnet 5.5 picks the shortlist | Firecrawl, Reddit and Product Hunt APIs, `market-research` (new) |
| Market analyst ×2 | Sonnet 5.5 + Codex; Opus 5.5 reconciles | `swot`, `pricing-subscription` (new) |
| Product manager | Opus 5.5 for the PRD; Haiku 5.5 for the board | `to-prd`, `to-issues` |
| Architect | Opus 5.5, high effort | `supabase`, `supabase-postgres-best-practices`, `flutter-architecture` |
| Designer | Opus 5.5 for the design system, Sonnet 5.5 for screens | Pencil MCP, `ui-ux-pro-max`, `mobile-android-design` |
| Developer ×N | Sonnet 5.5, or Codex for CRUD modules | `flutter-developer` (move to Sonnet; add a Riverpod variant), `flutter-riverpod-expert`, codegraph |
| QA ×N (Plan → Release) | Sonnet 5.5 for flow review and device runs, Codex writes the tests, Haiku 5.5 triages logs | `qa-test-planner`, `interface-design:critique`, Pencil MCP (read), `flutter-testing`, openmob, mobpilot MCP, `wmt-qa-automation-mobile` |
| Reviewer | Opus 5.5, diff only | `flutter-code-reviewer`, `security-review` |
| Release manager | Scripts, plus Haiku 5.5 for notes | `firebase-app-distribution`, firebase CLI |
| Store agent (later) | Sonnet 5.5; Opus 5.5 for the compliance verdict | fastlane, `store-review-notifier`, Expo MCP |

## QA track (runs beside every phase from Plan on)

| Phase | What QA does at the same time | Output |
|---|---|---|
| P3 Plan | Flags criteria that can't be tested, missing error cases, and missing roles or limits (free vs Pro); lists the test data each module needs | comments on `05-modules/*`, `07-tests/test-data.md` |
| P4 Design | Walks each module's flow in Pencil as soon as its screens are done. Checks empty, loading, error, offline and long-text states; a way back from every path; paywall and limit screens against the plan; accessibility (contrast, 44 pt / 48 dp targets, large text, screen reader labels); copy; and that screens match the criteria one to one. Turns approved flows into test cases and Maestro skeletons | `06-design/qa-review.md`, `07-tests/<m>.md` drafts |
| P5 Build | Writes the tests and Maestro flows while the developer codes; runs the agentic device pass; compares each screen with its Pencil design | tests, `maestro/<m>/`, `08-bugs/*` |
| P6 Release | Runs the full Maestro regression on every release candidate, plus an exploratory pass on changed modules; writes "what to test" for testers | regression report, tester notes |
| P7 Store | Checks store screenshots match the build and the reviewer demo account works | store QA checklist |

While QA reviews module m, the Designer is already drawing module m+1, so neither waits on the other. G4 passes only when `qa-review.md` has no open blocking issues.

## Build loop (per module)

1. **Contract.** `05-modules/<m>.md` holds the scope, screens, criteria, tables and endpoints used, the files the module owns, and its context pack.
2. **Parallel start.** The developer works in `wt/<m>`. QA already drafted the test cases from the screens in Design, so it goes straight to the tests and Maestro flows, without seeing the developer's code.
3. **Script checks (0 tokens).** `dart format`, `flutter analyze`, `flutter test`, and integration tests on the emulator. Haiku 5.5 reads only the failures.
4. **Agentic run.** QA drives the app through openmob (`run_test` with evidence) and compares screenshots with the Pencil screens.
5. **Review.** Opus 5.5 reviews the diff against the contract.
6. **Failure loop.** A failure sends a bug with evidence back to the developer's resumed session. After 3 loops, it goes to your gate.
7. **Merge.** Modules merge in DAG order, and the full suite runs again. Maestro flows re-run free on every later build.

## Token economy

| Usual token burn | Shipwright instead |
|---|---|
| Agents wake on a heartbeat and re-read the state | Event-driven: a task starts only when its input files exist |
| Agents share one long conversation | Fresh session per task, started from a context pack of 8k tokens or less |
| Every agent runs on the top model | A routing table matches the model and effort to the task |
| An LLM runs and reads shell checks | ScriptRunner runs them; the model sees only the failures |
| Agents re-read the whole repo | codegraph plus the file list in the contract |
| Retries never stop | 3 loops, then your gate; budget caps stop the run |

Starting caps, in tokens per task:

| Task | Cap |
|---|---|
| Scout | 200k |
| Each research analyst | 400k |
| Reconcile | 80k |
| PRD, module map, architecture | 150k each |
| Design system | 150k |
| Screens | 100k per module |
| QA design flow review | 80k per module |
| Development | 400k per module |
| Tests | 250k per module |
| Device run | 150k per module |
| Review | 60k |
| Triage and notes | 20k |

Tune these after the M1 baseline.

### Memory

Agents never share a chat. They remember through the vault.

1. **Vault.** Contracts, notes and handoff notes are markdown files in git. They cost 0 tokens until an agent reads them.
2. **Context pack.** Each session starts from a pack of 8k tokens or less: the task's note and its graph neighbours, trimmed to the sections that matter. The pack lists what was left out and why.
3. **Prompt cache.** The agent file, skills and pack form a cached prefix per account. The default cache lasts 5 min. Long reviews use the 1-hour cache (`ENABLE_PROMPT_CACHING_1H=1`).
4. **Session.** One CLI process per task. Resume only while the cache is warm; otherwise start fresh from the handoff note.
5. **Handoff note.** At 70% of the context window the session compacts or hands off. When it ends or compacts, it writes a handoff note back to the vault, linked to the files it touched.

codegraph is indexed per app folder and attached to every session, so agents query symbols instead of re-reading the repo.

## State management

| Stack | Recommendation |
|---|---|
| Flutter | Riverpod 3 + `riverpod_generator` + `riverpod_lint` + freezed + go_router. Agent mistakes become `flutter analyze` failures, providers are small and testable, and tests override providers to mock Supabase. Keep the bloc-based WMT agents for client projects. |
| React Native | Expo Router + Zustand + TanStack Query + supabase-js |
| Native iOS | SwiftUI + `@Observable` |
| Native Android | Compose + ViewModel + StateFlow + Hilt |
| Shipwright itself | Event-sourced XState in SQLite |

## Skills and tools

- **Have:**
  - Agents: flutter-developer, flutter-test-engineer, flutter-code-reviewer, flutter-debugger.
  - Skills: flutter-riverpod-expert, flutter-testing, supabase, firebase-app-distribution, qa-test-planner, tdd, to-prd, to-issues, react-native-best-practices.
  - MCP servers: Pencil, openmob, mobpilot, Supabase, Firebase, Firecrawl, codegraph, Expo.
- **Write:** market-research, swot, pricing-subscription, module-contract, aso-store-listing, store-compliance-check, release-notes.
- **Install:**
  - Maestro
  - Fastlane (Android templates are in `tell-me/` and `wmt_vpn/`)
  - XState and better-sqlite3
  - A macOS builder or a cloud Mac for iOS

## Research sources

| Source | Access | Watch |
|---|---|---|
| Reddit | Official Data API | Commercial use needs an agreement |
| X | API v2, paid tiers | Cost |
| Instagram | Graph API, very limited | Scraping breaks its terms |
| Product Hunt | GraphQL v2 | Rate limits |
| Hacker News | Algolia API | Skews technical |
| Store reviews | Store APIs for your own apps; review feeds or data providers for competitors | Sample sizes |
| Web and trends | Firecrawl and Alexandria providers | Credits |

Read before building:
- Paperclip (github.com/paperclipai/paperclip)
- Anthropic, "Building effective agents"
- Anthropic, "How we built our multi-agent research system"
- Claude Agent SDK and Claude Code headless mode docs
- Codex CLI (github.com/openai/codex)
- MetaGPT (arXiv 2308.00352) and ChatDev (arXiv 2307.07924)
- OpenHands, LangGraph, Temporal

## Project files

```
apps/<app-slug>/
  .shipwright/events.db, context/<module>.md
  docs/00-intake.md 01-ideas.md 02-research/ 03-prd.md 04-architecture.md
       05-modules/ 06-design/ 07-tests/ 08-bugs/ 09-releases/
  app/  supabase/migrations/  maestro/<module>/  wt/<module>/
```

## Store compliance checklist (P7)

- **Account deletion:** in-app deletion (Apple 5.1.1(v)); Google Play also needs a web deletion link.
- **Privacy:** privacy labels and `PrivacyInfo.xcprivacy` for iOS; the Play data safety form must match the SDKs used.
- **Third-party login:** offer Sign in with Apple or an equivalent private option (Apple 4.8).
- **Subscriptions:** state price, term and auto-renewal; include a Restore button and terms/privacy links (Apple 3.1.2).
- **Permissions:** usage strings on iOS and sensitive-permission declarations on Play.
- **Build:** current Xcode and SDK, and the target API level Play currently requires.
- **Reviewer access:** a demo account and notes for reviewers.
- **Listing:** screenshots that match the build.

Re-check both stores' policies when the skill is written.

## Roadmap

| Milestone | Build | Done when |
|---|---|---|
| M1 Manual run | Write the skills and agents, then run P0–P6 by hand on one real app | One app on App Distribution, plus a token baseline |
| M2 Orchestrator | State machine, event log, both adapters, ScriptRunner, router and ledger, run headless | P0–P3 run unattended up to each gate |
| M3 Desktop app | Electron UI: pipeline map, gates inbox, agents board, token meter | A teammate runs a project without the terminal |
| M4 Parallel build | Worktrees, DAG scheduler, openmob device lab, Maestro | Three modules built in parallel |
| M5 Store | Store agent, compliance skill, fastlane, review watch | One app submitted and approved |

## Risks

| Risk | Mitigation |
|---|---|
| Terms for automating CLI subscriptions | Check Anthropic's and OpenAI's terms. Agents use CLI logins only, so use team or enterprise seats for heavy unattended runs |
| Invented market numbers | Source on every claim, two models researching separately, G2 is your call |
| iOS needs macOS | A Mac build agent, or Codemagic/EAS |
| Merge conflicts between parallel modules | File ownership per contract, foundation module first, merges in DAG order |
| Runaway cost | Per-task caps and a 3-loop limit |
| Social API cost | Start with Reddit, Product Hunt, Hacker News and store reviews |
| Secrets | Keep them in the OS keychain, never in prompts |

## Desktop app (what it shows)

- **Home:**
  - Apps list showing each app's phase, tokens and cost.
  - Running agents, with app, task, model, tokens and time.
  - **Needs you** inbox.
  - Notifications.
- **App view:**
  - Pipeline map.
  - Documents (status, your edits, approve).
  - Agents (live logs, re-run on another model).
  - Tokens and cost by phase, model and agent.
  - Bugs, builds and testers.
- **Agents board, Device lab, Settings:**
  - Model defaults and budgets.
  - Team agent files.
  - Keychain entries (names only).
  - Notification channels.
- **Needs you:**
  - At G3 the Architect writes `requirements.md`, listing every key, account and asset the app needs (Supabase, RevenueCat, Firebase, Apple team ID, keystore, Play service account). You fill these in up front.
  - Anything still missing raises a typed `needs_input` event (secret, decision, approval, file, or a to-do only you can do). Only that task pauses.
  - Secrets go to the OS keychain. Agents see only the variable name.
  - You get a desktop notification, plus an optional Google Chat or Slack webhook.

## Teams (28 roles; only the roles a project needs are started)

- **Product:** Scout, Market analyst A, Market analyst B, PM.
- **Design:** Designer.
- **QA:** QA lead, Design flow QA, Mobile QA, API QA.
- **Mobile:** Mobile architect, Flutter, React Native, iOS and Android developers, Mobile reviewer, Mobile debugger.
- **MERN:**
  - Backend architect
  - Node API developer (Express or NestJS)
  - Data modeler (MongoDB, or Postgres with Prisma)
  - Supabase specialist
  - React admin developer
  - Security reviewer
- **DevOps:** CI/CD engineer (GitLab CI, Fastlane or Codemagic), Infra engineer (Docker, environments, hosting), Release manager, Monitoring agent, Store agent, Cost watcher.

To use your own agents, put your team's `.md` files in `~/.shipwright/agents/<team>/` and map each one to a role.

## Backend choice (asked at Intake, detailed at Plan)

| Backend | Best for | Agents it wakes |
|---|---|---|
| Supabase (default) | Most apps | Supabase specialist, API QA |
| Node.js + MongoDB (MERN) | Custom logic, a web admin panel | Backend architect, Node API developer, Data modeler, React admin developer, Infra engineer, API QA |
| Node.js + PostgreSQL | Relational data (NestJS + Prisma) | Same as MERN |
| Firebase | Simple realtime apps | Data modeler, API QA |
| Existing API | A client's backend | API QA writes contract tests from the OpenAPI spec |

Plan-stage questions:
- Admin panel
- Login methods
- Payments (RevenueCat or Stripe)
- Realtime and file uploads
- Push notifications, analytics and crash reporting
- Hosting
- Environments and GitLab CI
- Languages and data rules

## Model selection

- **Per role:** each role has a provider, model and effort, plus a fallback. Presets: Balanced, Economy, Max quality, Claude only, Codex only.
- **Claude** (`claude --model <alias> --effort <level> --fallback-model ...`):

  | Model | Alias | Input / output per M |
  |---|---|---|
  | Fable 5.2 | `fable` | $8 / $40 |
  | Opus 5.5 | `opus` | $4 / $20 |
  | Sonnet 5.5 | `sonnet` | $2 / $10 |
  | Haiku 5.5 | `haiku` | $0.10 / $0.50 |

- **Codex** (`codex exec -m <model> -c model_reasoning_effort=<level>`; the model list is read from `~/.codex/models_cache.json`):

  | Model | Use |
  |---|---|
  | GPT-6.2-Astra | Most capable |
  | GPT-6.2-Sol | Fast coding default |
  | GPT-6.1 Terra | Visual understanding and computer use, for device runs |
  | GPT-6-Luna | Cheap, easy tasks |

  The `ultra` effort level is excluded because its token use is unpredictable.
- **Router rules:**
  - Analysts A and B use different providers.
  - Tests come from a different provider than the code they test.
  - On a 429 or an outage, a task retries once on the same tier at the other provider.
  - A task's model is fixed once the task starts.

## Cost and agent time (calculator on the page)

Example: 8 modules, 3 built in parallel, Balanced preset, 15 minutes of your review per gate.

| Backend | Agent time | API-equivalent cost | Claude tokens | Codex tokens |
|---|---|---|---|---|
| Supabase | about 14 h | about $43 | 59M | 23M |
| Node + MongoDB | about 14 h 10 min | about $51 | 71M | 23M |

Token counts are session tokens, which include cache reads.

- **Assumptions:** about 88% cache reads, 8% fresh input and 4% output. Effort multiplies tokens: low ×0.6, high ×1.4, xhigh ×1.8, max ×2.4. Replace the estimates with M1 measurements.
- **Not included:** Apple $99/year, Google Play $25 once, Supabase Pro from $25/month if needed, and Node hosting.

## Similar projects (GitHub stars on 7 Dec 2026)

| Project | Stars |
|---|---|
| github/spec-kit | 154k |
| paperclipai/paperclip | 120k |
| OpenHands | 95k |
| ruvnet/ruflo (claude-flow) | 83k |
| MetaGPT | 72k |
| BMAD-METHOD | 56k |
| wshobson/agents | 43k |
| claude-code-router | 39k |
| ChatDev | 35k |
| gpt-pilot | 34k |
| vibe-kanban | 29k |
| claude-task-master | 29k |
| Archon | 24k |
| gastown | 19k |
| Maestro | 17k |
| mobile-mcp | 11k |
| claude-squad | 9k |
| ccpm | 8k |
| container-use | 4k |
| crystal / Nimbalyst | 3k |

Underrated:

| Project | Stars | Note |
|---|---|---|
| salmanashraf/mobile-ai-agents | 40 | The closest match: idea to device QA to release, 19 agents, works with Claude Code and Codex |
| callstack agent-skills | 1.7k | React Native skills |
| vibra-code | 162 | |
| agetor | 144 | |
| groundcrew | 70 | |
| chipping-orchestrator | 19 | |

**GitLab Duo Agent Platform:** YAML custom flows went GA in GitLab 19.2 (July 2026) and run from GitLab events and CI/CD. Use GitLab CI for the merge checks and releases.

**Verdict:** no project covers the whole loop. Take BMAD's contracts, Task Master's model roles, Vibe Kanban's board and Paperclip's budgets, and run them event-driven instead of on heartbeats.

## OmniRoute (superseded: Shipwright does not install it as a gateway; its ideas are built into the session manager below)

[OmniRoute](https://github.com/cheaper-inference/OmniRoute) (92.7k stars, MIT, TypeScript) is a local gateway. Agents call one endpoint, `http://localhost:20128/v1`, which translates between the OpenAI, Claude, Gemini and Responses APIs.

**How it works:**
- **Combos:** a saved model name that maps to a list of targets plus a strategy. There are 22 strategies, for example `priority`, `fill-first`, `cost-optimized`, `cache-optimized`, `headroom`, `reset-aware`, and `auto` (a 16-factor score).
- **Resilience, in three layers:**
  - Provider circuit breaker: opens after 8–12 server errors, then probes again after 30–60 s.
  - Per-key cooldown with backoff.
  - Per-model lockout.
- **Spend:** spend per key, team cost centres, quota cards.
- **Compression:** RTK and Caveman.

**How Shipwright uses it:**
- **Logins only (superseded plan):** plan logins go straight to the official CLIs. The Lane 2 idea (API keys, overflow, extra slots through OmniRoute) is dropped.
- **Roles map to combos:**

  | Combo | Strategy | Chain |
  |---|---|---|
  | `sw-plan` | priority | Opus keys, then GPT-6.2-Astra |
  | `sw-build` | cache-optimized | Sonnet keys, then GPT-6.2-Sol |
  | `sw-cheap` | cost-optimized | Haiku, then GPT-6-Luna |
  | `sw-vision` | | GPT-6.1 Terra, then Sonnet |

  Fallback stays in the same model family first; translating to the other provider is the last resort.
- **Per-app keys:** dropped. Per-app cost comes from the session ledger.
- **Compression:** RTK on tool output only. Contracts, code and diffs are never compressed.

**Project-only setup:** never run `omniroute configure claude|codex`, because it rewrites `~/.claude/settings.json` and `~/.codex/config.toml` for every project. Instead, set the gateway on each process Shipwright starts:

```bash
ANTHROPIC_BASE_URL=http://localhost:20128 ANTHROPIC_AUTH_TOKEN="$OMNIROUTE_KEY_APP" claude -p --model sw-build ...
OMNIROUTE_KEY="$OMNIROUTE_KEY_APP" codex exec --json -c model_provider=omniroute \
  -c 'model_providers.omniroute={name="OmniRoute",base_url="http://localhost:20128/v1",env_key="OMNIROUTE_KEY",wire_api="responses"}' -m sw-tests
omniroute run claude --model sw-build --dry-run   # confirm the exact env and args
```

**Keep these off:**
- Routing subscription logins through the gateway (this may break the plan's terms).
- TLS stealth, and providers flagged `tos: avoid`.
- Free and keyless providers, since they would send client code to unknown hosts.
- `auto/chaos`, `fusion` and `pipeline` (multiple upstream calls per request).
- Lossy compression modes.

## Admin dashboard (generated for every app, in the app's theme)

Every app gets a web admin dashboard. All admins come from one template; the app's `tokens.json` (colour, font, radius, light or dark) makes each one look like its app.

**How it's built:**
1. **Schema to manifest.** After G3 the Architect writes `admin/manifest.json` from the Supabase schema, or from the OpenAPI spec for a Node backend. It lists entities, fields, list columns, filters, row actions and per-role visibility. You can edit it at the gate.
2. **Pages from templates, with zero tokens.** Templates generate Next.js 15 list, detail, create and edit pages with shadcn/ui and TanStack Table.
3. **Theme.** `tokens.json` becomes CSS variables for light and dark, along with the logo and icon.
4. **Agents only for custom pages.** The React admin developer builds the Overview charts, the moderation queue and other special workflows. QA writes Playwright tests.
5. **Security.**
   - Login goes through Supabase Auth with an `admin` role claim.
   - RLS policies apply to admin users.
   - The service key is used only in server routes.
   - Every change goes to an audit log.
6. **Deploy.** DevOps deploys the admin to Vercel or Cloudflare for each environment, reusing the `deploy-dashboard` engine. The URL goes into the desktop app and the release notes.

**Modules:**

| Module | What it covers |
|---|---|
| Overview | Signups, active users, MRR, churn, crash-free rate |
| Users | Search, roles, ban, delete, export |
| Entity pages | One page per entity, generated from the schema |
| Subscriptions | RevenueCat customers, entitlements, promo access |
| Notifications | FCM push to segments, scheduled |
| App config | Force update, maintenance mode, feature flags |
| Feedback and reviews | In-app feedback and store reviews |
| Audit log | Who changed what |
| Team and roles | Owner, admin, support, viewer |

**Calculator:** adds about 1.0M tokens plus 0.3M per module (×1.3 for fixes), 0.5M for Playwright tests and 0.3M for deploy. It runs in its own lane: 45 minutes plus 15 minutes per module. Optional alternative: Refine with its Supabase data provider.

## Connect buttons (Integrations tab)

Each app's `requirements.md` decides which cards appear. A click sets up the service and stores the keys in the keychain. Steps only a person can do go to Needs you.

| Service | How it connects | What Shipwright then does |
|---|---|---|
| Supabase | OAuth sign-in | Creates dev and prod projects through the Management API, applies migrations, RLS, buckets and auth providers, seeds data, runs `supabase gen types`. The free plan allows 2 active projects per organization. |
| Firebase | Firebase CLI login | Creates the project and the Android and iOS apps, downloads their config files, enables FCM and App Distribution. |
| RevenueCat | Paste a secret key (Needs you) | Creates the project, entitlements and offerings, wherever the API allows. |
| GitLab | Access token | Creates the repo, protected branches, masked CI variables and the pipeline. |
| Vercel or Cloudflare | Token | Deploys the admin for each environment. |
| App Store Connect | Upload the `.p8` key (Needs you) | Builds and TestFlight. |
| Google Play | Create the app in Play Console and upload a service account JSON (Needs you) | Internal testing. |

## Google Chat (every update)

**Delivery:** reuses `store-review-notifier/src/chat.js`. It posts through the Google Chat API, as a Chat app or as a signed-in account, because incoming webhooks are blocked in the WebMob Workspace.

- **Spaces:** one per team or one per app, set in Settings → Notifications.
- **Threads:** one per app, with the app slug as the thread key.
- **Modes:**
  - **Every update** (default): phases, gates, Needs you, design QA results, module merges, bug loops, token alerts, integrations, builds and releases, store status, and a 09:00 daily digest.
  - **Important only:** gates, Needs you, failures, releases, and caps at 100%.
- **Quiet hours:** 22:00–08:00 holds routine posts. Needs you, failures and releases still post. Releases and rejections can @mention everyone.
- **Links:** every card links back to the matching screen in Shipwright.

## Ether by Eternal (Zomato and Blinkit): a similar concept

- **What it is:** Eternal's internal AI platform for building apps, workflows and agents, opened to outside businesses on 2 Dec 2026. Users describe what they want in plain words, or customise a ready-made app. Ether then builds, tests and maintains it.
- **Where it runs:** Eternal's cloud, the customer's VPC, or on-premises.
- **Features:**
  - More than 1,100 connectors, plus custom ones.
  - Model choice, with your own API keys or self-hosted models.
  - Apps inherit the organisation's permissions.
  - Spending limits, audit logs, and a switch to pause any app at once.
- **Adoption (company-reported):** more than 5,000 apps, workflows and agents since March 2026, 3,363 builders across 92 teams, and more than 15,000 users.
- **Availability:** no public pricing or named outside customers yet.

**What Shipwright takes:**
- Ready-made app templates that Intake customises.
- A pause switch per app and globally.
- An audit log of every agent action and gate decision.
- Roles in the desktop app: who can approve gates, see key names, or raise budgets.
- Maintenance after release: the Monitoring agent turns crashes and store reviews into bug tasks.

Sources: [Let's Data Science](https://letsdatascience.com/news/eternal-opens-ether-its-internal-enterprise-ai-platform-to-o-ba74f9d2), [Magica](https://magica.com/news/eternal-opens-ether-enterprise-ai-platform)

## Faster development

| Speed-up | What it does |
|---|---|
| Context7 MCP (66k stars) | Current, version-matched library docs before any code is written, so fewer bug loops from outdated APIs |
| Starter repos per stack | Flutter + Riverpod 3 + Supabase, Expo + Zustand + TanStack, NestJS + Prisma or Express + Mongoose, and the Next.js admin. Each starts with auth, theme, CI and tests already in place. The foundation module drops from 60 to ~20 min, the admin scaffold from 45 to 15 |
| Dart MCP | Analyze, hot reload, widget inspector |
| Codegen | `build_runner watch` |
| Tests | Only the affected module's tests in the loop; the full suite at merge |
| Caches | Gradle, pub and CocoaPods caches shared across worktrees; emulator quick-boot snapshots |
| Skills | Only each role's skills load (`claude --plugin-dir`); `claude plugin details` shows their token cost |
| Compression | RTK on command output, Caveman on chat (never on code) |
| Capacity | More logins (one per teammate, or team seats) |
| Code search | codegraph |

Calculator result for 8 modules: starters plus Context7 bring it to about 13 h 20 min and $42, against 14 h and $46 without them.

**Skill collections** (stars on 7 Dec 2026):

| Collection | Stars | Use in Shipwright |
|---|---|---|
| mattpocock/skills | 342k | to-prd, tdd, triage |
| obra/superpowers | 334k | debugging and TDD only |
| anthropics/skills | 205k | skill-creator, frontend-design, webapp-testing |
| ui-ux-pro-max-skill | 160k | design |
| caveman | 125k | shorter chat replies |
| rtk | 89k | command-output compression |
| context7 | 66k | library docs |
| awesome-claude-code | 60k | finding more skills |
| playwright-mcp | 41k | web testing |
| vercel-labs/agent-skills | 36k | React, Next.js, React Native |
| awesome-claude-code-subagents | 27k | 100+ subagents |
| expo/skills | 4.3k | Expo and EAS |
| flutter/agent-plugins | 3.2k | Flutter |
| supabase/agent-skills | 3.2k | Supabase |
| callstack agent-skills | 1.7k | React Native |
| firebase/agent-skills | 0.5k | Firebase |

## Skills and agents marketplace (generated from each app's requirements)

1. **Plan.** After G3, the skill planner reads the intake, PRD, architecture and `requirements.md`, and lists the skills each role needs.
2. **Match.** It checks, in order: installed skills, the team marketplace, trusted public collections, then Context7.
3. **Generate.** For anything missing, `skill-creator` writes a SKILL.md from Context7 docs and the architecture. Missing agents are generated, or seeded from the subagent collections.
4. **Test.** `claude plugin eval` compares the skill against a no-plugin baseline; the skill is kept only if it beats the baseline. `claude plugin details` records its token cost.
5. **Review.** A Lead approves the skill. Scripts, network calls and hooks get flagged. Imports are pinned to a commit.
6. **Save.** The skill goes into the GitLab marketplace repo. Teammates add it with `claude plugin marketplace add <repo>` or `codex plugin marketplace add`, and refresh it with `update`.
7. **Attach.** Each role's manifest lists its skills. Each session runs `claude --plugin-dir <role pack> --agents <role.json>`, and Codex uses the same plugin from the marketplace.
8. **Import from a website.** Paste a URL. A GitHub repo or a skills directory is imported and pinned. A docs or blog page is fetched with Firecrawl and turned into a new skill, which then goes through the same eval and review.
9. **Learn.** If the same bug cause appears twice, Shipwright proposes a new rule for the relevant skill.

Repo layout:
- `.claude-plugin/marketplace.json`
- `plugins/{product,design,qa,mobile,mern,devops}/{agents,skills}`
- `evals/<skill>/`
- `SOURCES.md` (URL, commit, licence and reviewer for each import)

## Workflow and Board (two views of one engine)

**Workflow.** An n8n-style canvas, built with React Flow ([xyflow](https://github.com/xyflow/xyflow), 39k stars, MIT).

- **Default flow:** Trigger → Intake → Research A ∥ B → Reconcile → G2 → PM + Architects → G3 → for each module (Designer + QA review) → G4 → build-loop sub-flow (Dev ∥ QA tests → Checks → Device + review → If pass, else loop, max 3) → Release → Google Chat.
- **Node types:**
  - Trigger: new app, schedule, GitLab issue or label, webhook, store rejection, crash spike.
  - Agent: role, model, effort, skills, cap, input and output files.
  - Flow control: Parallel/Merge, For each (with a concurrency limit), If/Switch, Wait (until a time or until quota resets), Sub-flow.
  - People: Gate, Needs you.
  - Work steps: Script (0 tokens), Integration, Notify, Code.
- **Runs:**
  - Each node's inputs, outputs, logs, model, tokens, cost and time are recorded.
  - A node can be re-run, or re-run on another model.
  - A node's output can be pinned, so the nodes after it can be tested without re-running everything before.
- **Storage:** workflows are JSON files in the marketplace repo's `flows/` folder, versioned and pinned per app. A running app keeps the version it started with.
- **Templates:**
  - Flutter + Supabase
  - React Native + MERN
  - Client app on an existing API
  - Hotfix from a store rejection
  - Weekly maintenance
  - Add a feature to a released app
- **Execution:** the durable engine turns the canvas into its task DAG. Sessions, worktrees, retries and budgets stay in the engine.

**Board.** A kanban across all apps, grouped by app, team or phase.

- **Columns:** Queued, Agent running, Checks and device, Review, Needs you, Done.
- **Cards:** app, role, model, tokens. Clicking a card opens that node in the workflow.
- **Rules:** dragging a queued card changes its priority. A card can't skip a gate.

**n8n (213k stars, already set up here):** use it at the edges only.

- In: a ClickUp or GitLab ticket starts a Shipwright workflow through its webhook trigger.
- Out: Shipwright events go to n8n for CRM, sheets or client emails.
- The build engine stays out of n8n. Hour-long CLI sessions, worktrees and the device lab don't fit its execution model. n8n's licence also covers internal use only; embedding it in a product you sell needs an n8n licence.

## Recommended plan before building (models, workflow, cost)

You don't pick the models yourself. Shipwright recommends them, then shows the cost and time before any code is written. This happens twice:
- **At Intake:** a rough estimate (about ±40%).
- **At G3:** "approve plan, models and budget", based on the real module list (about ±20%).

After the first runs, Shipwright calibrates these estimates from your measured tokens per module. The ±40% and ±20% figures are design targets.

**Inputs:**
- Stack
- Backend
- Number of app-specific feature modules
- Features. Hard: subscriptions, payments, realtime chat, offline sync, AI. Medium: maps, camera or scanner, media, feed. Low: push notifications.
- Regulated data (health, finance or children's data)
- Admin dashboard
- Priority: Lowest cost, Balanced or Best quality

**Rules:**
- **Modules.** Base modules are Auth, Onboarding, Profile (low) and Home (medium). App features count as medium. Each chosen feature adds a module with its own complexity.
- **Developer model by complexity:**

  | Priority | Low | Medium | High |
  |---|---|---|---|
  | Balanced | GPT-6.2-Sol | Sonnet 5.5 | Opus 5.5 |
  | Lowest cost | GPT-6.2-Sol low | GPT-6.2-Sol | Sonnet 5.5 high |
  | Best quality | Sonnet 5.5 | Opus 5.5 | Opus 5.5 high |

- **Per-module estimates:** low 2.0M tokens / 80 min; medium 3.0M / 110 min; high 4.5M / 150 min.
- **Architecture.** Uses Fable 5.2 (high) when the app is regulated or has 2 or more hard modules, unless the priority is Lowest cost.
- **Regulated apps.** The security reviewer is on, store compliance checks are on, and code review runs at higher effort.
- **Test code.** Always written on the other provider from most of the module code.
- **Budget cap.** Set to the estimate +25%.

**Example:** Flutter + Supabase with subscriptions, scanner, push and an admin dashboard, Balanced priority.

| Item | Estimate |
|---|---|
| Modules | 10 |
| Cost | about $46 |
| Budget cap | $60 |
| Agent time | 14 h 10 min |
| Tokens | 58M Claude + 38M Codex |

Making the same app regulated, on Node + MongoDB, with chat, gives about $69 and 16 h.

**Current models (7 Dec 2026):**
- **Claude:**
  - Fable 5.2 ($8 / $40): the most capable widely released model
  - Mythos 5.2: verified organizations only
  - Opus 5.5 ($4 / $20)
  - Sonnet 5.5 ($2 / $10)
  - Haiku 5.5 ($0.10 / $0.50)
- **Codex:** from `~/.codex/models_cache.json`, refreshed on 7 Dec 2026 by Codex 0.174.
  - Current: GPT-6.2-Astra, GPT-6.2-Sol, GPT-6.1 Terra, GPT-6-Luna
  - Older: GPT-6.1-Sol, GPT-6-Astra, GPT-6-Sol, GPT-5.6-Luna

## Accounts and limits (multiple Claude and Codex accounts, falling back to each other)

**Account types (CLI logins only, no API keys):**
- Claude plan logins (Claude Code CLI)
- ChatGPT plan logins for Codex (Codex CLI)

The logins already on this machine (`~/.claude`, `~/.codex`) are linked automatically at start and every 60 s. More accounts are added with browser sign-in (Claude account or ChatGPT account) or a terminal command. Removing a linked login keeps it removed.

Each account has an owner and an optional reserve, the share of a plan kept free for your own interactive work. It can be limited to chosen apps.

**Keeping logins separate from your own:**
- Claude: `CLAUDE_CONFIG_DIR=~/.shipwright/accounts/claude-<name>`.
- Codex: its own `CODEX_HOME`.
- Your everyday `~/.claude` and `~/.codex` logins are linked as the default accounts. Shipwright reads their credentials and usage and does not rewrite their settings.
- App secrets (for example RevenueCat keys) live in the keychain and are injected per task through Needs you. That is not model access.

**Reading the limits:**
- **Codex:** each run's JSON events include `rate_limits`. The primary limit is the 5-hour window and the secondary is the weekly window, each with used % and reset time. (Confirmed in this machine's Codex session logs.)
- **Claude plans:** Claude Code's usage report, or the claude.ai usage data that `claude-usage-bar` already parses (5-hour, weekly, weekly Opus, weekly Sonnet, with reset times). That endpoint is internal, so it is treated as a hint, and Shipwright also learns from rate-limit errors.

**Fallback chain:**
1. Same account, short retry.
2. Another account on the same CLI and model family. Choose by most headroom or earliest reset.
3. The other CLI on the same tier: Opus ↔ GPT-6.2-Astra, Sonnet ↔ GPT-6.2-Sol, Haiku ↔ GPT-6-Luna. This works because the contract, the worktree and the agent's `progress.md` checkpoint hold all the state.
4. Wait for the earliest reset. A Wait node posts the delay to Needs you and Google Chat.

The independence rules still hold after a switch: code and tests stay on different providers, and so do analysts A and B. Every switch is written to the audit log.

**Plan terms:** a subscription belongs to one person. Don't pool one person's plan across the team or stack personal plans. Use each teammate's own login, or Team, Business or Enterprise seats, for shared capacity. Check the current terms.

## Growth track (marketing, SEO, ASO from start to end)

The Growth team runs beside every phase, like QA:

| Phase | Growth work |
|---|---|
| Research | Personas, competitor messaging, SEO and ASO keyword research, channels |
| Plan | Name shortlist (domain and store checks), positioning, pricing copy, launch plan, targets |
| Design | Brand voice, store screenshots, landing page, OG images |
| Build | SEO landing page and waitlist: Next.js server-rendered, meta tags, schema.org MobileApplication, sitemap, Core Web Vitals, UTM tracking. Also 2–3 keyword articles, waitlist emails, social drafts |
| Release | Beta recruiting, plain-language release notes, Product Hunt kit |
| Store | ASO listing per language, A/B test plan |
| After launch | Weekly growth report, review-reply drafts, content calendar |

**Roles:**
- Growth lead (Sonnet): gives ideas in every phase.
- SEO and content writer (Sonnet).
- ASO specialist (Sonnet).
- Social media agent (Haiku drafts, Sonnet edits; images from Canva).
- Community and reviews agent (Haiku).

**Rules:**
- Every public post, email and review reply goes through a gate.
- No fake reviews or fake accounts.
- Follow each platform's rules.

**Calculator:** adds about 5M tokens (about $3) to the example app, and no extra time.

## Session manager (replaces the OmniRoute gateway plan)

There is no gateway. Each CLI talks to its provider directly, using the login of the account it runs under. Shipwright's own session manager borrows OmniRoute's concepts:
- **Role pools:** each role has an ordered list of accounts and models (OmniRoute calls these combos).
- **Picking:** a task sticks to one account so its cache stays warm. Otherwise the pool picks the account with the most headroom, or the earliest reset.
- **Three-layer resilience:**
  - A streak of provider 5xx errors pauses that provider for 60 s.
  - A 429 puts that account into cooldown with backoff.
  - A refused model is skipped on that account.
- **Spend tracking:** per session, account and app, taken from the CLIs' usage events.

**Session commands:**

| Action | Claude Code | Codex |
|---|---|---|
| New | `claude -p --session-id <uuid> -n <app>/<module>/<role>#<n> --model … --output-format stream-json` | `codex exec --json -m … -C <worktree>` |
| Resume (same task only) | `claude -p --resume <id>` | `codex exec resume <id>` |
| Fork | `--resume <id> --fork-session` | `codex exec fork <id>` |
| Throwaway | `--no-session-persistence` | `--ephemeral` |

- **Hand off:** start a new session on another account or CLI, seeded with the contract, `progress.md` and a diff summary.
- **Stop:** send SIGINT, then SIGTERM after 10 s. The worktree is kept.
- **Archive:** copy the transcript to `.shipwright/sessions/<id>.jsonl`, or run `codex archive`.
- **Account isolation:** every account runs in its own `CLAUDE_CONFIG_DIR` or `CODEX_HOME`.

**Rules:**
- One session per task per worktree.
- Always use explicit session IDs, never `--continue`.
- Start fresh by default.
- Write a `progress.md` checkpoint after each step.
- If a session sends no stream event for 5 min, it is stalled: nudge it once, then hand off.
- Respect the caps per account, machine and app, and the user's reserve.

**Graph views:**
- **Folders:** worktrees, the live sessions in them, owned folders and conflicts. A red edge means a diff touched another module's folder.
- **Modules:** the dependency DAG with status.
- **Docs:** PRD → modules → screens → test cases → bugs.
- **Vault:** an Obsidian-style graph of the whole project. Every markdown contract, module, test, bug, handoff note and code file is a node. Wikilinks and code imports are the edges. Each session is linked to the files it read or wrote. You can open the same folder in Obsidian.

## Idea radar (one scored idea every morning)

The radar runs as a scheduled workflow every day at 07:00. Each morning it produces an idea of the day, four runners-up, and a list of new apps that are doing well.

**Sources:**
- Reddit (official API)
- Product Hunt (GraphQL)
- App Store top-chart risers (Apple's public RSS feeds, or a provider)
- Google Play risers and review velocity (provider)
- 1–2★ review themes for the top apps in each category
- Hacker News (Algolia)
- Search trends and news (Firecrawl, Alexandria)
- X, TikTok and Instagram, through paid or limited APIs only. No scraping that breaks a platform's terms.

**Pipeline:**
1. Scripts fetch everything since yesterday (no tokens).
2. Haiku sorts the items, tags them, and clusters them by problem and audience.
3. Sonnet scores each cluster on six factors: demand, pain, gap, momentum of similar new apps, willingness to pay, and fit with our stacks. It drops ideas already seen or dismissed.
4. The recommender estimates modules, cost and time for each idea.
5. The results are posted to Google Chat, the desktop Ideas tab and the daily radar page.
6. Start, Save and Dismiss clicks feed back into the scoring.

**Cost:** about 1.5M Haiku tokens and 0.3M Sonnet tokens a day, roughly $0.25/day or $8/month at API prices. Paid data sources are extra.

**Rules:**
- Every claim links to its source.
- Rising apps are studied for the gap they leave, never cloned.

## Asset studio (find, generate, crop and export every asset)

After G4, the asset planner reads the screens, tokens and brand voice, then writes `06-design/assets.json`. That file lists every asset with its size, where it's used, its style and its source.

**Sources:**

| Asset | First choice | Fallback |
|---|---|---|
| UI icons | Flaticon MCP (you're attaching it), using one pack or family so all icons match | `icon-generator` SVG |
| App icon | 6 concepts from an image model, you pick at a gate, then cleaned up as a vector | |
| Illustrations | Google Gemini image ("Nano Banana", through the `image-gen` project), or Codex image generation (`image_generation` is enabled here; runs on your ChatGPT plan). 3 candidates each, with a locked style prompt and a reference image | Canva `generate-image` |
| Store screenshots | Real device-lab screens in Pencil frames, with captions from the ASO specialist | |
| Feature graphic, OG and social images | Canva brand kit | |

**Processing (scripts, no tokens):**
- Background removal (Canva or a local tool), safe-zone crop, dark variants.
- Android: mipmap mdpi–xxxhdpi, adaptive icon layers (108 dp canvas, 72 dp safe zone), monochrome icon, Play 512.
- iOS: AppIcon set from the 1024 master, launch screen.
- Flutter: 1x–4x assets, `flutter_native_splash`, the `flutter_polyicon` icon font, asset constants and pubspec entries.
- React Native: @2x and @3x, SVG components.
- Web: favicons.
- Optimisation: svgo, oxipng and WebP, with a size budget per asset.

**Roles:**
- Asset planner (Sonnet).
- Image director (Sonnet with vision): writes prompts, locks the style, presents the best 3 candidates.
- Icon curator.
- Asset processor (scripts).

These bring the team to 36 roles across 7 teams.

**Licences:** `06-design/assets-licences.md` records the source, licence and attribution for every asset. Flaticon's free licence needs attribution; premium doesn't. For AI images, the model and prompt are recorded. `icon-grabber` is used only on sites you have rights to, and competitor assets are never copied.

## Idea sources added: Fix My Itch and YC Requests for Startups

- **Fix My Itch (Razorpay):** razorpay.com/m/fix-my-itch. Over 10,000 verified unsolved problems in India, grouped by industry, each with an Itch Score. There's no API, so Shipwright reads the public pages politely through Firecrawl after checking the site's terms and robots rules, and cites each problem. A high Itch Score adds weight to an idea's pain score.
- **YC Requests for Startups:** read weekly.
- **Startup Sahayak (also Razorpay):** its idea is now part of the P2 research. For apps launching in India, research lists the government schemes, grants and startup programmes that fit.

## Analytics (money, users, behaviour for every app)

Shipwright syncs these sources daily:

| Source | What it provides |
|---|---|
| RevenueCat | Revenue, MRR, trials, trial-to-paid, churn, refunds |
| App Store Connect API reports | Sales, installs, conversion, crashes |
| Play Developer Reporting API and Play's monthly financial reports (exported to Cloud Storage) | Earnings, installs, ratings, crash and ANR rates |
| Firebase Analytics and Crashlytics (BigQuery export or the Data API) | Active users, retention, funnels, crash-free rate |
| Microsoft Clarity mobile SDK | Heatmaps, session recordings, rage and dead taps |
| `store-review-notifier` | Reviews |
| Clarity or GA4 on the landing page | Landing page traffic |

Clarity's data-export API only returns the last 1–3 days and allows a few calls per project per day. Shipwright therefore stores a daily snapshot and links to Clarity for the session recordings.

**Where the numbers appear:**
- **Analytics tab, per app:** money, users, retention, funnels, crashes, ratings and Clarity frustration screens.
- **Portfolio on Home:** MRR, users, installs, and build cost against earnings for each app.
- **Admin dashboard Overview.**
- **Google Chat alerts:** revenue −20% week on week, crash-free below 99%, a rating drop, or a rage-tap spike.
- **Back into the build:** a problem the alerts reveal becomes a task for the next release, and the idea radar learns which kinds of app earn.

**Build setup:**
- The PRD's analytics events are added module by module, and QA checks that each one fires.
- Clarity masks sensitive fields by default.
- The privacy labels, data safety form and privacy policy must declare analytics, Crashlytics and Clarity, and the compliance check verifies this.
- Apps handling children's or health data use stricter defaults.
- A Connect card for Microsoft Clarity is added.

## Change: one admin console for all apps (replaces the per-app admin dashboards)

There is no longer a separate admin panel per app. Shipwright runs one admin console, shown as the Admin tab in the desktop app and as one web console for support staff.

- **App switcher:** All apps, plus one entry per app. The left menu changes with the selected app.
- **Adding an app:** the app's `admin/manifest.json` (from its schema or OpenAPI spec) generates that app's pages under `/apps/<slug>/`, using templates and no tokens. The app is registered with its name, logo, accent colour and backend connector.
- **Look:** Shipwright's own design system throughout. Each app's logo and accent colour mark where you are.
- **Connectors per backend:**
  - Supabase: a service key, kept on the server only.
  - Node: an admin token and an OpenAPI client.
  - Firebase: the Admin SDK.
  - An existing API.

  User data is never copied between apps.
- **Access:** one Google Workspace sign-in, with roles per app (owner, admin, support, viewer). The All apps view is for owners only and shows portfolio numbers, a single feedback queue, config switches and one audit log.
- **Building:** custom pages only where an app needs them (for example, moderation), plus Playwright tests per app.
- **Deploying:** the console is deployed once (dev and prod) to Vercel or Cloudflare. A new app's pages go live with the next console release.
- **Calculator:** an app now costs about 0.5M + 0.3M tokens per module in its admin lane, takes 30 min (10 with starters) + 15 min per module, and adds 0.2M for the release.
