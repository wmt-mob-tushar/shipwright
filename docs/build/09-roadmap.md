# 9. Roadmap

Screens are numbered as in the Pencil scenario map (`AZ3ld`): 37 screens in 5 stages. Each milestone ends with a working app on this machine, not a mock.

## M1: crew and sessions (in progress)

- [x] Read all 41 Pencil frames; choose the tech stack; write these build docs
- [x] Remove Sentry from the research docs
- [x] `git init`; scaffold the bun monorepo
- [x] Scaffold the electron-vite app
- [x] Generate design tokens from the Pencil variables; export the Rivet avatars
- [x] Build the shell: sidebar, apps list, model accounts widget, budget meter, ⌘K
- [x] Copy the MobPilot pieces: doctor, ADB detection, stream-json, workspace guides, learnings, QA playbook
- [x] `packages/store` (node:sqlite, event log, projections) + tests
- [x] `packages/secrets` (keychain) + tests
- [x] `packages/machine` (engine)
- [x] 01 First run screen
- [x] `packages/router`: login accounts, usage readers, health, chains, scoring, rules + tests
- [x] 02 Accounts and limits, 03 Models and routing, 04 Auto routing (proxy shown as M2)
- [x] `packages/sessions`: Claude and Codex adapters, parsers, lifecycle, caps, workspace prep + tests
- [x] 17 New session, 16 Sessions, 15 Agents board, 21 Pause or stop, 19 Model usage
- [x] 13 Home, 14 Add a secret, Needs you, notifications
- [x] 06 Meet Rivet
- [x] Live check, Claude: a real session started, streamed, finished and forked from the UI (`SW_LIVE=1 bun run test:e2e`)
- [ ] Live check, Codex: blocked on 2026-12-09 because the ChatGPT plan limit resets at 5:23 PM; rerun after the reset
- [x] Playwright smoke test: every M1 screen opens in the real Electron app and is screenshotted (11 tests)
- [ ] Pixel comparison of those screenshots against PNGs exported from the Pencil frames

**M1 extension: project memory**

- [ ] `packages/vault`: indexer, wikilinks, codegraph file imports, context-pack builder; `usage_hourly` and `context_packs` tables; session rules (building)
- [ ] 25 Project graph (building)
- [ ] 26 Memory and cache (building)

## M2: routing power and crew files

- [ ] Local proxy on 127.0.0.1:20130 (open question, needs no keys): format translation, tool-output compression, per-app tokens
- [ ] 05 Crew setup: scan `~/.claude` and `~/.codex` agents; diffs; variants
- [ ] 07 Marketplace, 08 Create agent, 09 Create skill: GitLab marketplace repo, `claude plugin eval` gate
- [ ] 18 Workspace folder graph: worktrees, ownership, codegraph
- [ ] 20 Agent workflow canvas: React Flow DAG, executions, versions

## M3: one app from idea to plan

- [ ] 10 Ideas radar (07:00 Scout, daily cap)
- [x] 11 Intake: New app wizard creates the folder, the contract skeleton, AGENTS.md/CLAUDE.md and git, and installs every woken role's crew (`installAppCrew`, `.shipwright/crew.md`)
- [x] 12 Build plan (per-role models, token/cost estimates from role caps, presets, blockers) and 22 App pipeline (timeline, steps, gates, Needs you, budget, awake now)
- [x] Pipeline engine (`apps/desktop/src/main/pipeline.ts`): P2 Research (analyst A ∥ B → reconcile) → G2 → P3 Plan (PM → architect → QA testability) → G3; steps start when their predecessors end, handoffs are followed, a failed step blocks the phase and a retry re-runs only failed steps; reject = re-run with your comment; G3 approval commits docs/
- [x] 23 G2 Research verdict (reads `docs/02-research/verdict.json`; approve / reject with comment / stop)
- [x] 24 Documents (tree, rendered markdown + wikilinks, diff vs last commit, in-app editor, G3 sign-off, QA testability, read by)
- [ ] 37 Tokens and cost
- [ ] Live run of P2 → G2 → P3 → G3 on a test app (`live-pipeline.test.ts`, running)
- [x] Accounts: one account per email; ChatGPT sign-in on another device (`codex login --device-auth` code), Claude link + pasted code

## M4: build and QA (orchestrated); publishing un-parked 2026-12-10

Done on 2026-12-09 (groundwork):
- [x] Automatic recovery: failed runs retry by themselves (15 s, 60 s), then move to the next account/model in the fallback chain; limit-waiting sessions resume when their account resets; app work interrupted by a restart resumes; a supervisor rechecks every minute
- [x] Handoffs, retries and refreshes carry the task's original instructions
- [x] Pipeline checks each step's outputs (files exist, JSON parses); missing ones re-run the step by itself (2x) and a gate without its files reopens
- [x] Every new account joins every fallback chain by itself (unless taken out of the order on purpose)
- [x] Same session on context refresh, cold resume and model change
- [x] Live log console (Sessions, Agents board, Pipeline step "Watch"); sticky page headers
- [x] Notifications: desktop alerts + live toasts + bell dropdown; each opens its exact page (gate, session log, accounts)
- [x] SWOT in research and on the G2 screen

Next, in order:
- [x] ~~Publishing parked~~ Un-parked on 2026-12-10: P6 Release and P7 Store are back in the pipeline (see below)
- [x] Orchestrator: dynamic steps (one per module from docs/05-modules), script steps (0 tokens: analyze, test, format, scanners; missing tools are skipped), fix loops (3 strikes → debugger → module blocked, others go on), resource locks (one Pencil step at a time, one merge at a time), git worktree per module, merge in DAG order with merge-fix sessions ([11-orchestrator.md](11-orchestrator.md))
- [x] Per-role tools: Pencil MCP for design roles, MobPilot MCP (app API on :8686) for device QA, codegraph for all; stack skills for developers, MobPilot QA playbook for QA
- [x] P4 Design + G4 (engine): design-system → screens per module (Pencil, its own skills) → QA design review; screens.json contract checked
- [ ] P4 in-app canvas to pan/zoom the screens with states and specs (Pencil/Figma-style) — separate work
- [x] P5 Build + G5 (engine): foundation → modules in parallel worktrees (dev → tests by the other provider → checks → review → merge) → security (gitleaks + osv-scanner, security agent) ∥ device QA with MobPilot (waits for MobPilot; bugs in docs/08-bugs reopen the module, 2 rounds)
- [ ] Pipeline screen: G5 sign-off and retry buttons for P4/P5 (the API takes P4/P5 now), module lanes and script-step results
- [ ] Live Graph: running sessions glow, touched files light up (building)
- [ ] End-to-end: build a test app through P2 → P5 and check every module runs

- [ ] Context7 MCP for every developer role (current library docs), plus an agent creator: it describes a new role, searches the existing skills (team library, ~/.claude/skills, marketplace) and reuses one if it fits, otherwise generates the skill, then writes the agent and adds it to the crew (requested 2026-12-09)
- [x] Token savers ([12-tokens-and-cache.md](12-tokens-and-cache.md)): step result cache (SQLite + optional Redis, `cached` steps, reused checks), shared blueprints/research/skills across apps, terse output (caveman), RTK in agent shells, stable per-role system prompt for the prompt cache, strict MCP and no user-level extras, "Saved by cache" on Model usage
- [ ] Token savers, next: trim Codex's user-level MCP servers; live-run check of `--setting-sources project,local` with crew skills; Redis against a real server
- [ ] Per-app Agents view (/apps/<id>/agents, sessions and usage for that app only); the global Agents board stays for all apps (in progress)

Publishing, un-parked on 2026-12-10 (store connect off):
- [x] P6 Release + G6: full test suite and release builds (script steps, no tokens), tester notes and distribution plan (`release` role, docs/09-releases/release.json + notes.md), release post (marketing); Firebase App Distribution runs only when you approve G6 and only if Firebase is connected (setting `app.<id>.firebase`, firebase CLI, optional FIREBASE_TOKEN in the keychain), otherwise the step says "Firebase not connected" with a Connect action; sent releases land in docs/09-releases/history.json
- [x] P7 Store + G7: zero-token rule scan (targetSdk, Info.plist purpose strings, account deletion, privacy manifest, Sign in with Apple, background modes, restricted and photo permissions, listing limits), the `store` agent's guideline pre-check (docs/11-store/precheck.json), data safety and privacy label drafts, listing/ASO/launch drafts (docs/10-marketing)
- [x] Rule catalogue: versioned apps/desktop/src/main/store-rules.json (App Store sections, Play policy areas, rule changes); your own rules in setting `store.rules.custom`
- [x] Screens: 32 Releases, 33 Store guidelines (send fixes to the routed agents, manual items to Needs you, export report), 34 Marketing track, 35 ASO and SEO; Bugs, Security and Assets tabs read the app folder
- [x] Store connect: off by default (settings `store.connect.apple` / `store.connect.google`); turning on needs ASC_ISSUER_ID, ASC_KEY_ID, ASC_PRIVATE_KEY or PLAY_SERVICE_ACCOUNT_JSON in the keychain. The G7 submit step never talks to the stores; submission is by hand
- [ ] Store connect uploads and review status (App Store Connect API, Play Developer API) once keys are stored
- [ ] Marketing steps beside P2–P5 (positioning, names, screenshot captions, waitlist); today marketing runs in P6 and P7
- [ ] Monthly re-sync of the rule catalogue by the store agent (today the catalogue ships with Shipwright)
- [ ] Analytics

## M5: launch and grow

- [x] 33 G7 Store guidelines, 34 Marketing track, 35 ASO and SEO (built 2026-12-10, store connect off)
- [ ] 36 Analytics (RevenueCat, the stores, Firebase/BigQuery, Clarity)
- [ ] Shared admin console, Google Chat updates, store submission
