# 10 · Team library: company agents and skills in every session

Shipwright gives each session a **crew**: the agent definition and skills from WebMobTech's
[agentic-coding-guidelines](https://gitlab.webmobtech.biz/poc1/web-poc/agentic-coding-guidelines) repository, chosen for the session's role and the app's stack, plus Shipwright's own helper agents.
Code: `packages/library`. Screen: **Settings · Crew setup** (`/settings/crew`, Pencil 05 [Cfl37]).

## Source
- Repo: `git@gitlab.webmobtech.biz:poc1/web-poc/agentic-coding-guidelines.git`, branch `development`.
  The `main` branch holds only the GitLab template README.
- Shipwright keeps a read-only clone in `~/.shipwright/library/agentic-coding-guidelines`. It clones
  `--depth 50` the first time, then `fetch` plus `merge --ff-only` at every app start and on **Sync library**.
  It never writes to the clone. The library's own rule applies: opened from another project, it is read-only.
- To use a checkout you already have, set **Use a local folder** (setting `library.path`). That folder is re-indexed, never pulled.
- Contents at commit `64612fc` (2026-12-09):
  - 21 agents and 40 skills across Flutter, Node (MERN backend), React, Next.js, Laravel, Python, DevOps and QA.
  - A token-usage study (`Claude_Code_Token_Optimization/`).

## Index
`indexLibrary(root)` walks the clone and reads two kinds of file:
- `agents/*.md`
- `skills/<name>/SKILL.md`

From each it takes the front matter: `name`, `description`, `model` and `tools`. Each file's team comes from its top folder, for example `Flutter_…` → flutter and `MERN_…/backend-…` → node.
Shipwright's own agents are always in the index, even with no clone.

## Crew per role and stack (`crewFor`)
Every app has a stack, set per app with `library.setStack`. The default is Flutter + Supabase + Riverpod.

| Shipwright role | Team agent (role instructions) | Skills copied in | Helper agents |
|---|---|---|---|
| mobile-dev (Flutter) | flutter-developer | flutter-architecture, screen-ui-guidelines, reusable-ui-components, rest-api-integration, form-validation, app-localization (+ bloc-state with the WMT BLoC stack) | sw-scout, sw-gatekeeper, flutter-code-reviewer, sw-handoff |
| backend-dev | senior-node-backend / senior-laravel-backend / senior-python-backend | nodejs-backend-developer + sequelize-db-generator / laravel-api-developer / python-api-developer | sw-scout, sw-gatekeeper, sw-handoff |
| architect | backend lead (non-Flutter) | flutter-architecture, flutter-best-practices | sw-scout, sw-spec-writer |
| design-system, screens | none | theme-colors-assets, reusable-ui-components, screen-ui-guidelines, adaptive-responsive-layout | sw-scout |
| reviewer | flutter-code-reviewer / nextjs-code-reviewer / python-code-reviewer | none | sw-scout |
| debugger | flutter-debugger / backend lead | none | sw-scout, sw-gatekeeper |
| qa-flow | qa-engineer | qa-test-case-designer, qa-exploratory-tester, qa-negative-tester | sw-scout |
| qa-tests | flutter-test-engineer (Flutter) / qa-automation-engineer | flutter-add-widget-test, qa-test-case-designer / qa-playwright-automation, qa-api-tester | sw-scout, sw-gatekeeper, qa-test-reviewer |
| qa-device | qa-engineer | qa-exploratory-tester, qa-regression-checklist, qa-bug-reporter | sw-scout |
| security | qa-security-tester | qa-security-tester | sw-scout |
| devops | devops-engineer | wmt-devops (+ firebase-app-distribution for Flutter) | sw-scout, sw-gatekeeper |
| pm | none | qa-test-planner | sw-scout, sw-spec-writer |
| marketing | none | none | sw-scout, sw-store-checker |

**Riverpod and WMT BLoC.** The team's Flutter guidelines use Redux plus RxDart BLoC. Shipwright's
default for new apps is Riverpod 3. On a Riverpod app, `bloc-state` and `redux-store` are left
out. Set an app's `flutterState` to `wmt-bloc` for client projects that follow the team stack.

## What a session gets (`installCrew`)
- **The team agent's body becomes the session's role instructions** (`## Role instructions` in the appended system prompt). Any Shipwright text passed explicitly still wins.
- **Skills are copied to `<cwd>/.claude/skills/<name>/`**, each with its references folder. Each skill costs its description on every request, so a session gets 2–7 skills, not 40.
- **Helper agents are written to `<cwd>/.claude/agents/<name>.md`.**
- **Never overwrites the app's own files.** Only files Shipwright wrote before are replaced; they are listed in `.shipwright-managed`. Everything Shipwright writes is added to `.git/info/exclude`.
- **The system prompt gets a short `## Team crew` index.** It lists the installed skills and their paths, the helpers, a pointer to the guidelines folder, and the quality rules. The pointer follows the library's own advice: "read its README.md index first and open only the files it lists for the topic".
- **Codex sessions get the same index**, and read `SKILL.md` files from those paths when a task matches.

## Shipwright's own agents (`packages/library/src/agents.ts`)
| Agent | Model | Job |
|---|---|---|
| sw-scout | sonnet | Read-only exploration. Returns `path:line` evidence in under 400 words. Taken from the token study's `scout.md`. |
| sw-spec-writer | inherit | Writes `.shipwright/specs/<slug>.md` so a fresh session implements without re-reading the repo |
| sw-gatekeeper | sonnet | Runs typecheck, lint and the nearest tests, then reports PASS or FAIL. Never fixes anything. |
| sw-handoff | sonnet | Rewrites `.shipwright/progress.md`, the only memory the next session gets |
| sw-store-checker | inherit | Pre-checks App Store and Play rules (permissions, privacy, account deletion, paywall, Sign in with Apple) |

## Token rules applied from the team study
Source: `Claude_Code_Token_Optimization/README.md`.
1. **Effort.** No role defaults to `xhigh` or `max`. Routine work runs at `medium`; review, debugging, PM and architecture at `high`. The study measured `xhigh` at about 2.5× the cost of `high` for +1.4 points.
2. **Context handoff at 300k.** When a Claude request carries 300k tokens or more, the manager stops the session after its current step. It then continues in a fresh session on the same account and model, from `.shipwright/progress.md` (lineage `handoff`). The threshold is the setting `sessions.contextHandoffTokens`; 0 turns it off.
   When the Memory rule "compact at 70%" is on, it sets the threshold instead (70% of a 400k window, about 280k). See [04-session-manager.md](04-session-manager.md).
3. **Exploration on a small model.** Every role gets `sw-scout`, and the system prompt tells the session to use it.
4. **Quality gates instead of extra effort.** Every session gets the study's two prompt lines: "run the relevant checks… and report their result" and "don't add features… that weren't asked for". Code roles also get `sw-gatekeeper`.
5. **A small per-agent base.** Only the role's skills are installed, and the guidelines are a pointer, not an `@import`.

## API (`library` router)
`status`, `sync`, `configure({localPath, url, branch, enabled, contextHandoffTokens})`, `stack({appId})`, `setStack({appId, stack})`, `crew({role, appId})`.

## Tests
`packages/library/src/library.test.ts` covers:
- front matter, team mapping, indexing;
- crew selection, including BLoC skills left out on Riverpod apps;
- install without overwriting the app's own skill, plus the git exclude;
- clone, then fast-forward;
- the real team library, when it is checked out next to Shipwright.

`packages/sessions` tests the crew index and role instructions in the launch prompt, and the context handoff.
