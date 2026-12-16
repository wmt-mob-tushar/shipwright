# Flows

Sequence diagrams for four end-to-end paths, drawn from the code on disk on 2026-12-10. The bullets under each diagram name the functions and files involved. For what each piece is, see [overview](overview.md) and [backend](backend.md). For the token side, see [tokens](tokens.md).

The phases and gates are defined in `PHASES` (`apps/desktop/src/main/pipeline.ts`):

| Phase | Name | Gate | Gate means |
|---|---|---|---|
| P0 | Intake | none | `docs/00-intake.md` exists |
| P2 | Research | G2 | Research verdict approved (P2 is skipped when discovery is off) |
| P3 | Plan | G3 | PRD, architecture, modules, database, threat model, tech lead audit, library notes |
| P4 | Design | G4 | Design system, screens per module, design review |
| P5 | Build | G5 | Module lanes merged, scans, security, device QA, bugs closed |
| P6 | Release | G6 | Approving sends the build to testers (Firebase App Distribution) |
| P7 | Store | G7 | Approving submits to the stores |

Autopilot (`app.<id>.mode = autopilot`) may approve G2 to G5 by itself (`AUTOPILOT_GATES`) when `autopilotVerdict` finds nothing wrong. G6 and G7 always wait for you.

## New app through G2 to G7

```mermaid
sequenceDiagram
  actor You
  participant UI as Renderer
  participant API as tRPC api.ts
  participant PL as Pipeline
  participant SM as SessionManager
  participant RT as Router
  participant CLI as Agent CLI
  You->>UI: Fill New app intake
  UI->>API: apps.create
  API->>API: scaffoldApp, registerApp, configureCrew
  API-->>UI: app created, nothing runs yet
  You->>UI: Start Research on Build plan
  UI->>API: pipeline.start P2
  API->>PL: start
  loop each ready step, every 30s tick or session settle
    PL->>PL: pass, cache lookup, agentSkip, locks
    PL->>SM: start role session with context pack
    SM->>RT: decide account and model
    SM->>CLI: spawn with system prompt and MCP config
    CLI-->>SM: stream events, usage, exit
    SM-->>PL: change event, advance
  end
  PL->>API: all steps done, status gate, open Needs you
  You->>UI: Approve G2
  UI->>API: pipeline.decide approved
  API->>PL: decide, commit docs, write shared research
  PL->>PL: start P3, then G3, P4, G4, P5, G5
  You->>UI: Approve G6
  PL->>PL: atGate step distribute to testers
  You->>UI: Approve G7
  PL->>PL: atGate step submit to stores
```

- Creation is `apps.create` in `apps/desktop/src/main/api.ts`. It calls `scaffoldApp` (`apps/desktop/src/main/newapp.ts`), `store.registerApp` and `configureCrew`, then `memory.ensureIndexed`. The New app screen goes to the Build plan, and `pipeline.start` runs from there (`apps/desktop/src/renderer/src/screens/app/BuildPlan.tsx`).
- `start`, `advance`, `pass`, `decide` and `tick` live in `createPipeline` (`apps/desktop/src/main/pipeline.ts`). `api.ts` calls `pipeline.advance` 1.5 s after a session ends, fails or stops, and `pipeline.tick` every 30 s.
- When every step is done, `pass` sets the phase to `gate` and opens an `APPROVAL` need. `decide` commits `docs/` (`commitDocs`) and emits `gate.decided` (the GitHub module opens the release PR at G6). On G2 it calls `knowledge.writeResearch`, then starts the next runnable phase. A reject needs a comment: it clears the `app:<id>` cache tag and re-runs the phase from your note.
- G6 and G7 run their `atGate` steps (`distribute`, `submit`) only when you approve.
- During P5, failed checks or reviews go through the fix loop (strikes 1 and 2 re-run the developer, strike 3 goes to the debugger, then the tech lead decides). Open bug files are sent back to their module lanes by `sendBugsBack` before G5 opens.

## A session hits a limit and falls back

```mermaid
sequenceDiagram
  participant CLI as Agent CLI
  participant SM as SessionManager
  participant RT as Router
  participant FS as Config folders
  participant ST as Store
  CLI-->>SM: error event with status 429
  SM->>RT: signal rate_limited with reset time
  SM->>CLI: SIGTERM
  CLI-->>SM: exit
  SM->>ST: state waiting, event session.limited
  SM->>SM: settle, write handoff note
  SM->>RT: sameCli for role, excluding failed account
  alt another login of the same CLI is free
    SM->>FS: transferConversation, copy transcript
    SM->>ST: child session, lineage handoff
    SM->>CLI: resume same CLI session id on new login
    SM->>ST: recordHandoff path same-cli with tokensSaved
  else no same-CLI login or transcript lost
    SM->>RT: fallback for role
    alt router picked a target
      SM->>CLI: new session with progress note and summary
      SM->>ST: recordHandoff fresh-same-cli or cross-provider
    else nothing can take it
      SM->>ST: wait until reset, resumes by itself
    end
  end
```

- The parsers turn plan-limit messages into `{ kind: 'error', status: 429 }` (`packages/sessions/src/parsers.ts`). `SessionManager` calls `onLimit`, which signals the router (`packages/router/src/health.ts`: the account cools with backoff) and kills the process.
- `onExit` with `stopping === 'limit'` sets the session to `waiting` and calls `handoff(id)` when `autoHandoff` is on.
- `handoff` tries `keepContext` first (Claude and Codex only, and only if the session had a turn). That uses `router.sameCli` and `transferConversation`, and the estimate is `tokensSaved = freshTokens + outputTokens`. Otherwise `router.fallback` picks a target and the new session gets "Continue this task…".
- Each path is logged by `recordHandoff` to the setting `sessions.handoffs`, which Model usage shows. A notification names the new account and model.
- A context overflow is a different path. `checkContext` stops the session at the `memory.handoffTokens()` threshold, and `refresh` continues it in a fresh context. A resume after the prompt cache went cold does the same (`resume` with `resumeWarm`).

## Ask Rivet: tool call, proposal, confirm

```mermaid
sequenceDiagram
  actor You
  participant UI as Ask Rivet screen
  participant CA as chatapi.ts
  participant SM as SessionManager
  participant RV as Rivet CLI session
  participant BR as Control MCP bridge
  participant CT as control.ts
  You->>UI: Send message
  UI->>CA: chat.send
  CA->>SM: start role rivet, or send to its session
  SM->>RV: prompt with chat context
  RV->>BR: tools/call over stdio MCP
  BR->>CT: POST /call with token, runTool
  alt read tool
    CT-->>RV: live data from the app API
  else action tool
    CT->>CA: chats.propose, reply with action button
    CT-->>RV: waiting for the person to click
  end
  RV-->>CA: text lines become Rivet reply
  CA-->>UI: reply with action button
  You->>UI: Click the button
  UI->>CA: chat.confirm proposalId
  CA->>CT: applyProposal
  CT->>CT: run through ControlApi, the app's own procedures
  CA-->>UI: status message with results
  CA->>SM: queue Applied note to Rivet
```

- `toRivet` in `apps/desktop/src/main/chatapi.ts` starts a `rivet` session in the chat's folder with `RIVET_INSTRUCTIONS`, permission mode `dontAsk` and allowed tools Read, Glob, Grep and `mcp__shipwright`. Later messages go to the same session with `sessions.send`.
- `startControlBridge` (`apps/desktop/src/main/controlbridge.ts`) serves a loopback HTTP `/call` endpoint guarded by a random token. The generated stdio script, `CONTROL_SCRIPT`, forwards `tools/list` and `tools/call` to it. `runTool` (`apps/desktop/src/main/control.ts`) runs each call scoped to the chat.
- Action tools call `proposeAction`, which records the proposal with `chats.propose` and posts an `action` part. Nothing changes until `chat.confirm` runs `applyProposal` (change sets, plans, name picks, and more). A few safe, reversible actions run at once: pausing a session, putting an app on hold, and switching a chat back to guided. `chat.undo` reverses an applied proposal.
- Rivet's text lines become chat replies through the `sessions.on('line')` listener in `chatapi.ts`.

## Device QA: saved flows first, agent only for failures

```mermaid
sequenceDiagram
  participant PL as Pipeline P5
  participant DL as devicelab.ts
  participant FL as device flow runner
  participant DEV as Android device
  participant SM as SessionManager
  participant QA as qa-device agent
  participant MCP as Device MCP server
  PL->>DL: script step device:flows, runSavedFlows
  DL->>DL: readFlows, acceptance criteria, coverage
  loop each saved flow in docs/07-tests/flows
    DL->>FL: run steps in-process, no tokens
    FL->>DEV: adb taps, input, asserts
    DEV-->>FL: UI tree
  end
  DL-->>PL: passed or skipped, report in device_flows.log
  PL->>DL: qa-device agentSkip, deviceAgentSkip
  alt all flows passed and every AC covered
    DL-->>PL: skip reason, step done, no agent
  else failures or uncovered ACs
    PL->>SM: start qa-device with flowsBrief
    SM->>QA: prompt lists only failed and uncovered
    QA->>MCP: run_flow, get_screen, save_flow
    MCP->>DEV: drive device
    QA->>MCP: report_bug for product bugs
    MCP-->>QA: bug file in docs/08-bugs
    QA-->>PL: device-run.md written
    PL->>PL: sendBugsBack to module lanes
  end
```

- The `device:flows` step (`kind: 'script'`, `failOk`, lock `device`) is in the P5 post-build steps (`apps/desktop/src/main/pipeline.ts`). It calls `runSavedFlows` (`apps/desktop/src/main/devicelab.ts`), which runs each flow with the in-process runner in `packages/device/src/flow.ts`.
- The `qa-device` step runs after `device:flows`. Its `agentSkip` is `deviceAgentSkip`, which skips the agent when every saved flow passed, every AC has a flow, nothing is unreadable, and `docs/07-tests/device-run.md` exists. Otherwise `flowsBrief` tells the agent what failed and what has no flow yet, and to leave passing flows alone.
- The agent uses the device MCP server, `device` profile (`packages/device/src/mcp/tools.ts`). For a failure it decides between a product bug (`report_bug` writes `docs/08-bugs/<module>-<name>.md`) and a fault in the flow (`save_flow`, then `run_flow` again).
- Open bug files go back to their module's lane through `sendBugsBack` before G5 can open. The Device lab can also replay saved flows by hand (`runSavedFlows` from `apps/desktop/src/main/api.ts`, source `lab`).
