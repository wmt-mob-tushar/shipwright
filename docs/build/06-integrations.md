# 6. Integrations and reused code

## CLIs and tools on the machine

| Tool | Used for | How Shipwright calls it | Auth | Milestone |
|---|---|---|---|---|
| Claude Code (`claude`) | Agent sessions | `claude -p … --output-format stream-json` per session | Login in `CLAUDE_CONFIG_DIR`, or `ANTHROPIC_API_KEY` | 1 |
| Codex CLI (`codex`) | Agent sessions | `codex exec --json …`, `exec resume`, `exec fork` | Login in `CODEX_HOME`, or `OPENAI_API_KEY` | 1 |
| git | Worktrees, branches, merge | simple-git | local | 2–4 |
| Android SDK / adb | Devices, installs | MobPilot `core-engine` | — | 1 (detect), 4 |
| Maestro | Re-runnable UI flows | `maestro test` | — | 4 |
| Flutter / Dart | Build, analyze, test | Script runner (0 tokens) | — | 4 |
| Firebase CLI | App Distribution, project setup | `firebase appdistribution:distribute …` | `firebase login` | 4 |
| gitleaks, osv-scanner | Security checks | Script runner | — | 4 |
| Codemagic or a Mac build agent | iOS builds | API, or SSH to the Mac | token | 4 |

## MCP servers given to agents

| Server | Roles | Purpose |
|---|---|---|
| `mobpilot-mcp` (MobPilot) | QA roles | `ask_user`, `request_approval` (mapped to Needs you and gates), `save_test_cases`, `report_bug`, device control, `run_script`, `web_*`, `get_build_audit` |
| openmob | QA device runs | Tap, type, UI tree, `run_test` with evidence |
| Pencil | Designer, design QA | Read `app.pen` frames for previews and design-match |
| codegraph | Developers, reviewer, debugger | `codegraph explore` instead of reading whole files |
| Firecrawl | Scout, analysts, marketing | Search and scrape public pages |
| Supabase | Supabase specialist | Migrations, RLS, types |
| Flaticon (user-attached) | Asset studio | Icons |
| Context7 | All developers | Current library docs |

## External APIs (later milestones)

RevenueCat, App Store Connect, Google Play Developer (and Reporting), Firebase Analytics through the BigQuery export, Crashlytics, Microsoft Clarity data export, Reddit Data API, Product Hunt API, Hacker News (Algolia), and the Google Chat API (posting as a Chat app; webhooks are blocked in the WebMob Workspace).

## Code reused from other projects

Each reused piece is **copied** into this repo, not linked, so Shipwright builds on its own. The source and commit are recorded in a header comment in each copied file.

| From | Piece | Becomes |
|---|---|---|
| `mobpilot` @ `342bef1` | `.claude/skills/qa-playbook/SKILL.md` (with its MIT licence files) | Built-in skill for the QA roles and the security reviewer |
| `mobpilot` | `packages/ai-orchestrator/src/skills.ts`: guide sections `mobpilot-qa-workflow`, `test-case-writer`, `bug-reporter`, `appium-script-author`, `playwright-script-author`, `locator-healer`, `security-tester` | QA role guides |
| `mobpilot` | `ai-orchestrator/src/workspace.ts` (`ensureAgentWorkspace`) | Workspace preparation for every session: one guide file plus a line-number index in `CLAUDE.md` |
| `mobpilot` | `ai-orchestrator/src/learnings.ts` | Team learnings loaded into every session |
| `mobpilot` | `ai-orchestrator/src/{process,session,stream-json,prompt}.ts` | Base of the Claude adapter and the stream parser |
| `mobpilot` | `packages/doctor` (`runChecks`, `runFix`, `findClaudeBin`, `guessAndroidHome`, `detectJavaHome`) | Base of `packages/machine` |
| `mobpilot` | `packages/core-engine` (ADB, emulators) | Device detection, then the device lab |
| `mobpilot` | `packages/build-audit` | Security review and the store pre-check (M4–M5) |
| `Claude-Code-Agent-Monitor` | `server/lib/{run-spawner,stream-json-parser,claude-home}.js` | Concurrency cap, replay buffer, "Import from ~/.claude" |
| `claude-usage-bar` | `src/parser.js` | Claude plan limit parsing |
| `deploy-dashboard` | `engine/src/lib/{run,jobs}.js` | Streaming script runner (0-token steps) |
| `store-review-notifier` | `src/chat.js` | Google Chat posting (M5) |
