# Orchestrator: Design and Build

The app pipeline (`apps/desktop/src/main/pipeline.ts`) runs an app from intake to a built and tested app:
P0 Intake → P2 Research (G2) → P3 Plan (G3) → P4 Design (G4) → P5 Build (G5) → done.
Publishing is parked: P6 Release and P7 Store live in `PARKED` and come back by moving them into `PHASES`.

## The step DAG

Each phase is a list of steps with `after` edges. On every pass (`advance`: after each session settles, after
each script ends, and every 30 s from `tick`) every step whose predecessors are done starts at once, so
independent work runs in parallel. When every step is done the phase opens its gate (an APPROVAL need plus a
notification with a link); approving starts the next phase.

Step kinds:

| Kind | What runs | Done when |
|---|---|---|
| agent | a session (router picks account/model per role) | the session ended and its `writes` exist (JSON parses) and `verify` finds nothing |
| script | shell commands in the step's folder, no tokens | they pass, or are skipped (tool not installed, nothing to check) |
| merge | `git merge --no-ff module/<m>` into the main branch | the merge commit exists |

P4 and P5 are built per app from `docs/05-modules/*.md` (`modules.ts`): the id and `depends` come from front
matter, else an `id:` / `Depends on:` block in the body, else the file name. Dependencies that aren't modules
(e.g. `03-prd`) are dropped, and an edge that would close a cycle is dropped, so it is always a DAG.

**P4 Design:** `design-system` → `screens:<module>` (one per module) → `design-review` (QA) → G4. Designers work
only in the Pencil app through its MCP (`get_app_state`, `read_skill`, `execute`) and follow Pencil's own skills;
Shipwright adds no design skills. Each screen state is one frame named `<module>/<screen>--<state>`, exported to
`docs/06-design/screens/<module>/<screen>[--state].png` and listed in `docs/06-design/screens.json`
(`{ screens: [{ id, module, name, state, file, width?, height?, pencilNode?, notes?, acs? }], tokens?, pen? }`).
A screens step is done only when screens.json parses, has entries for its module, and every listed PNG exists.

**P5 Build:**

```
foundation → check:foundation
  → per module m (after its depends are merged):
      dev:m → tests:m → check:m → review:m → merge:m
  → scan:secrets (gitleaks) ∥ scan:deps (osv-scanner) → security
  ∥ qa-device (MobPilot)
→ G5
```

## Script steps (`scripts.ts`)

Commands by stack (`CHECKS`): Flutter runs `flutter pub get`, `dart run build_runner build` (only if pubspec
has build_runner), `dart format --set-exit-if-changed .`, `flutter analyze`, `flutter test` (only if `test/`
exists). Expo and web tables are there for later. Override per stack with the setting `pipeline.checks.<stack>`.
Output streams to `.shipwright/logs/<step>.log`; a failure keeps the tail of the failing command, which is fed
to the next fix attempt. A missing tool makes the step `skipped` with a reason, never failed. Scanner findings
(`failOk`) are input for the security agent, not a failure.

## Locks

A step can hold named resources (`locks`). Only one running step may hold a lock, across all apps; others queue
and start by themselves when it ends. `pencil` (one Pencil app) is held by every design step;
`merge@<app>` is held while a merge-fix session runs, so merges into an app happen one at a time.

## Worktrees and merges (`worktrees.ts`)

Each module is developed in `<app>/.shipwright/worktrees/<module>` on branch `module/<module>`, created from
the main branch when its developer starts (the app folder is made a repo with an initial commit if needed,
`.shipwright/` is git-ignored, and uncommitted work in the app folder is committed first, so the worktree has
the foundation and designs). Work is committed after each agent step (Shipwright's and the CLIs' folders are
never committed). After `review:<m>` passes, `merge:<m>` merges the branch into main. Because a module starts
only after its dependencies are merged, merges follow the DAG. A conflict aborts the merge (main stays clean)
and starts a `merge-fix` session in the worktree; when it ends the module's checks run again and the merge is
retried (2 merge-fix sessions at most, then the module blocks). The worktree is removed after the merge.

## Fix loop

When `check:<m>` fails (or the review answers `"verdict": "changes"` in `docs/08-reviews/<m>.json`), that is a
strike: strikes 1 and 2 re-run the developer with the failure output; strike 3 hands the module to the
`debugger` role with all three failures (and notifies); if the checks still fail, only that module is blocked
(notification with link) and the other modules go on. The phase stops only when nothing else can move; retrying
it gives each blocked module a fresh loop from its developer. The foundation has the same loop.

Agent steps in P4/P5 that fail (after the session manager's own retries and account handoffs) or end without
their files are re-run by themselves twice. A step that can't start (no account free) waits and retries on its
own; nothing needs a click except the gates.

## After the build

`security` and `qa-device` run in parallel once every module is merged. `qa-device` waits (reason "start
MobPilot", one notification) until MobPilot's API answers, then starts by itself. Bugs it (or security) writes to
`docs/08-bugs/*.md` with `module:` and `status: open` reopen that module's loop with the bug list (fresh worktree
from main, 2 rounds per module), and device QA runs again. Bugs left after that are named at G5. Approving G5
sends "<App> is built and tested".

## Per-role tools (`tools.ts`)

`engine.launchExtras` builds each session's MCP servers from its role:

| Role | MCP servers |
|---|---|
| every role | CodeGraph (when the app folder is indexed; module worktrees use the app's index) |
| `design-system`, `screens` | + Pencil (`tools.pencil.command`, `tools.pencil.args`) |
| `qa-device` | + MobPilot (`tools.mobpilot.command`/`args`, env from `mobpilot.api`, `.token`, `.projectId`, `.sessionId`, `.platform`, `.deviceId`) |

Claude Code gets one `--mcp-config` file per tool set (in `~/.shipwright/mcp/`) and `--allowedTools mcp__<server>`;
Codex gets `-c mcp_servers.<name>.command/args/env.*`. A tool whose binary (or server script) is missing is left
out. Prompts list skills per role: developers get the stack's (Flutter: Riverpod v3 + codegen, go_router,
testing; use the Claude Code skills for the stack), QA roles get the MobPilot QA playbook
(`tools.qaPlaybook`) when it exists. Tests for a module are routed to the other provider than that module's
developer (`providers` passed to the router's locked rule).

## Pencil guard (`pencilguard.ts`)

Pencil's MCP tools act only on the Pencil app's **active document** (`filePath` is ignored) and Pencil can't open or
create files from the CLI. So before a step holding the `pencil` lock starts (first run or an automatic redo), the
guard spawns the Pencil MCP server (`tools.pencil.command` / `tools.pencil.args`) as an MCP stdio client, calls
`get_app_state` and reads `Currently active canvas editor: `<path>``. The step starts only when that path is the
app's `docs/06-design/app.pen` (realpath). Otherwise the step waits and the guard opens a Needs-you item with the
exact steps (Pencil › File › New, save as that absolute path, keep it active; "Pencil is not running" when the
server can't reach the app), notifies with a link to `/apps/<id>/design`, re-checks every 30 s and starts the step
by itself once it matches (the item resolves itself). The design prompts also begin with the same check: call
`get_app_state`; if the active editor isn't the app's app.pen, stop without calling `execute` and reply BLOCKED.
Shipwright never reads or writes a `.pen` file. Off: setting `pencil.guard` = false.

## Session doctor (`doctor.ts`)

Wired in `engine.ts`; on unless setting `doctor.enabled` = false. It listens to every session line and acts within
seconds. Each action is a `system` line `doctor: …` in the session log and a `doctor.action` event (Developer view
› Debugger, `doctor.events` / `doctor.onEvent`).

| Class (real LeafDoc messages) | Action |
|---|---|
| Permission denied (`This command requires approval`, `Permission to use Bash has been denied`) for a safe command inside the session folder | Per-session allow rule (`session.<id>.allow`, merged into `--allowedTools` by `engine.ts` at the next launch) and a note to the agent (interrupts, so the resume carries the rule). Compound `cd … &&` commands get "run plain commands". Unsafe ones (sudo, rm -r, paths outside the folder, `~`) get "find another way". |
| MCP tool of a server Shipwright doesn't give (e.g. firecrawl) | Allows WebFetch/WebSearch for the session and says so |
| `File does not exist. Note: your current working directory is …` | Finds the file under the session folder and sends the corrected absolute path (or a cwd note) |
| Command not found | Installed elsewhere: PATH refresh + the absolute path. Missing: Needs-you with the install command (one item per command) |
| `failed to connect to running Pencil app … transport not connected` | Needs-you "Open Pencil" + "stop, don't retry" to the agent |
| Run ends asking the user (`To unblock`, `I need you to…`, a question) with no outputs (no Write/Edit/execute) | Needs-you + notification; `doctor.wait.<sessionId>` holds the pipeline's automatic redo (no blind re-runs). Resolving the item sends your note to the agent, which resumes |
| Same error 3× in a session | Pauses the session + Needs-you; resolving it resumes with your note |
| Usage limits, auth, `No conversation found` | Ignored: the session manager's recovery (handoff, retry, transcript copy/refresh) owns them |

Codex launches always pass `-c approval_policy="never"` and `-c sandbox_mode="workspace-write"` (after any other
`-c`, so nothing re-enables approvals): `codex exec` is non-interactive and rejects every approval request ("This
thread is configured to ask a human for approval"), and `never` also overrides a resumed thread's saved policy.

## Developer view (temporary, `/dev`)

A debugger for Shipwright itself, in the sidebar as "Developer" with a *temp* tag (`screens/Developer.tsx`,
routers in `devapi.ts`).
- **Architecture**: processes, packages, main modules, external CLIs, MCP servers, SQLite tables and
  SHIPWRIGHT_HOME folders (`devarch.ts`). Edges are derived, never drawn by hand: package.json dependencies, a
  static import scan of the repo (found from `app.getAppPath()`), spawn/MCP/table/folder references in the code. A
  packaged build falls back to `out/main/architecture.json`, written by the same scan at build time
  (`electron.vite.config.ts`). A node shows its purpose (file header comment), key files (read-only viewer), tests,
  edges, live stats (sessions, errors, tool calls, CLI detection and version, settings keys its code reads).
- **Debugger**: doctor actions (live), errors across apps grouped by the doctor's classes, a session's exact launch
  (command and env with secrets masked, `session.<id>.launch`, overrides, allow rules) and log, and a settings
  inspector (write only after a confirmation step).
- **Instruct**: a read-only Claude session about the selected node (`overrides`: permission mode `plan`, tools
  Read/Glob/Grep only; model `dev.instruct.model`, default haiku) with the node's files as context; it runs in
  `~/.shipwright/dev-instruct` so nothing lands in the repo, and the answer shows inline.

`SessionManager.start({ overrides })` keeps per-session launch overrides in `session.<id>.overrides` (resumes keep
them).

## Tests

`modules.test.ts` (parser), `scripts.test.ts`, `worktrees.test.ts` (real git in temp folders), `tools.test.ts`,
and `pipeline-build.test.ts`: P4 with the Pencil lock and screens.json checks, P5 lanes in parallel with merges in
DAG order, the fix loop to the debugger and a blocked module, review changes, a merge conflict and merge-fix,
MobPilot waiting, bug rounds, and the done notification. All with stub sessions and `sh` as the checks.

`doctor.test.ts` (every class with the real messages above), `pencilguard.test.ts` (a fake Pencil MCP server
script over stdio: wrong document, not running, then ready), `pipeline-build.test.ts` (a Pencil step waits for the
guard; no redo while the doctor waits), `devarch.test.ts`, the Codex approval and launch-override tests in
`packages/sessions`, and `e2e/developer.spec.ts` (screenshots `dev-*.png`).
