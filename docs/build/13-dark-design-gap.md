# 13. Dark design gap

The dark frames in `pencil-new.pen` (frame names ending in "— Dark", themed `mode: dark`) are the target for every screen. They use the same Pencil variables as the light frames, so most of the change is the token-level theme (see "Theme plumbing" below). This file lists, for each dark frame, where it lives in the app today and how far the current screen is from it.

PNG exports of every dark frame (1440 wide, scale 1): `/tmp/claude-1000/s/275631211590/scratchpad/pencil-dark/<nodeId>.png`. These are scratch files; re-export from Pencil if they are gone.

Status key:

- **matches**: same layout; the token theme is enough.
- **colour-only**: same layout; some hard-coded colours in the file still need to become tokens (listed under "Hard-coded colours").
- **layout differs**: same screen, but the frame's layout or content differs beyond colour.
- **screen missing**: no route, or the route is a `Soon` placeholder.

Comparison was against the Playwright screenshots in `apps/desktop/e2e/__screenshots__/actual/` (light, 1440×1000, mostly empty-state data). Where the current screenshot is an empty state, the populated layout is judged from the code.

| # | Dark frame | Route · file | Status | What differs |
|---|---|---|---|---|
| 01 | First run `c70Pfe` | `/setup` · `screens/FirstRun.tsx` | colour-only | Same greeting + tools card + "What happens after you add an app" rail. Frame shows a Shipwright key router row and "Continue to budgets" (app says "Continue to accounts"). |
| 02 | Accounts and limits `X2gEcR` | `/settings/accounts` · `screens/settings/Accounts.tsx` | layout differs | Frame: 3-tile KPI strip (plan logins, busiest 5-hour window, Lane 2 API spend), plan-login cards with 5-hour/weekly/Opus meters and warnings, "Add plan login" card, Lane 2 API-key table with spend bars, per-app budget keys, "When a limit is close" + "Always off" toggles, Fallback chains table. "Add account or key" menu (Lane 1 plan / Lane 2 API keys). Settings nav adds Providers, Budgets, Team agent files, Keychain, Notifications, Sessions and keys. |
| 03 | Models and routing `H1MSic` | `/settings/models` · `screens/settings/Models.tsx` | colour-only | Same preset switch, role table, command preview, rules and keychain panels, footer. Selected row uses `plan-tint`. |
| 04 | Auto routing `bCSnC` | `/settings/routing` · `screens/settings/AutoRouting.tsx` | layout differs | Frame is two columns: left = Default strategy (3×2 grid), Auto score weights, Rules per role table; right = Try the router (result card + runners-up) and Local proxy. App is one column with a 2-column strategy grid. |
| 05 | Providers `Vo5dk` | `/settings/providers` (none) | screen missing | Being built by the providers agent. |
| 06 | Crew setup `qSwdn` | `/settings/crew` · `screens/settings/Crew.tsx` | colour-only | Summary banner with Ready/Update/Create counts, role list by team, agent-file diff (dev-soft / qa-soft lines), Skills, Instructions, "What the adapter will run". Check the diff colours use `dev-soft`/`qa-soft` + `dev-ink`/`qa-ink`. |
| 07 | Meet Rivet `EKQA6` | `/about/rivet` · `screens/MeetRivet.tsx` | layout differs | Team outfits are one row of 7 cards on the team `-soft` colours (app: 4 per row). Avatars section is a 4×2 grid of 96/52/40/28 sets. No "Back" link in the frame. |
| 08 | Marketplace `Spco8` | `/marketplace` · `Soon` | screen missing | |
| 09 | Create agent `F4Mbs` | `/marketplace/new-agent` (none) | screen missing | |
| 10 | Create skill `ixFZz` | `/marketplace/new-skill` (none) | screen missing | |
| 11 | Ideas radar `K1SGN` | `/radar` · `Soon` | screen missing | |
| 12 | New app `l70z1` | `/apps/new` · `screens/NewApp.tsx` | layout differs (small) | Right column is "Estimate for this setup" (agent time / Claude cost / Codex) above "Agents this app will wake"; app has "Crew for this setup". Step labels: Idea, Stack & backend, Login & money, Brand & testers, Review plan & start. |
| 13 | Build plan `I1Q6I` | `/apps/:id/plan` · `screens/app/BuildPlan.tsx` | layout differs (small) | 6 KPI tiles (adds Your time + Calendar); phase rows put agents in two columns; Total row; "Why Rivet picked these" card under the workflow; "Before you start" shows blocker count chip. |
| 14 | Home `l1xIui` | `/` · `screens/Home.tsx` | colour-only | Frame has no greeting header; 5 KPI tiles incl. "Earned · Nov"; Apps matrix with phase dots, inline bug banner and document chips; Needs you cards; Running now table; Notifications. Hard-coded hexes in the file (see below). |
| 15 | Add a secret `husFm` | dialog · `components/AddSecretDialog.tsx` | colour-only | Centered modal, `scrim` overlay, `surface` + `border` + modal shadow. |
| 16 | Agents board `vcl82` | `/agents` · `screens/AgentsBoard.tsx` | layout differs | Frame has no sub-tab row on the Live board and keeps a right detail panel (header, Re-run / Pause / Stop, command, cache %, live log) next to the table; Re-run opens a model popover. Selected row = `plan-tint`, rate-limited row = `dev-tint`. |
| 17 | Sessions `nZny6` | `/agents/sessions` · `screens/Sessions.tsx` | colour-only | Same strip, table and detail with lineage. Table has a right detail panel (Session 7f3a91) in the frame. |
| 18 | New session `hYNMF` | dialog · `components/NewSessionDialog.tsx` | layout differs (small) | Frame is a centered modal (≈ 620 wide) over a `scrim`; app opens it as a full-height panel at the right. |
| 19 | Workspace `H8kA0` | `/agents/workspace`, `/apps/:id/workspace` · `screens/app/Workspace.tsx` | layout differs | Frame: Folder graph tree with owner avatars and +/- counts, code diff editor with "editing" chip, Code graph panel (impact), Build and checks list, script log. App: Explorer / Viewer / Repository rail. (Workspace agent owns this.) |
| 20 | Model usage `qVenZ` | `/agents/usage` · `screens/ModelUsage.tsx` | colour-only | Same KPIs, Sankey, share/cost, router decisions. Chart colours are hard-coded hexes (see below). |
| 21 | Pause or stop `qxcSB` | dialog · `components/PauseStopDialog.tsx` | colour-only | Centered dialog over `scrim`; selected option bordered `ink`, Stop option `dev` border. |
| 22 | App pipeline `ocbqL` | `/apps/:id` · `screens/app/Pipeline.tsx` | colour-only | Same phase rail, Needs you, App budget, Awake now. App tab set differs (frame: Pipeline, Documents, Build, Bugs, Agents, Tokens, Releases). |
| 23 | Research verdict `HdrcI` | `/apps/:id/gate/g2` · `screens/app/ResearchGate.tsx` | colour-only | G2 banner on `research-tint` with `research` border; verdict, market size, competitor matrix, "Where analysts disagree", files, comment. Verify with populated data. |
| 24 | Documents `A9IvzZ` | `/apps/:id/docs` · `screens/app/Documents.tsx` | colour-only | Same tree / rendered+diff / sign-off rail. Diff blocks use `dev-soft`/`qa-soft`. |
| 25 | Project graph `UQAnA` | `/apps/:id/graph` · `screens/app/Graph.tsx` | colour-only | Same groups / canvas / note panel. Canvas colours now come from CSS variables (theme plumbing). Right panel in frame is the note panel with "Read by sessions"; activity panel belongs to the routing-graph agent. |
| 26 | Memory and cache `EVg4T` | `/apps/:id/memory` · `screens/app/Memory.tsx` | colour-only | "How memory works" strip, context pack bar, Cache today bars, Session rules toggles, Prompt cache by role. Chart hexes (see below). |
| 27 | Design review `VB5QW` | `/apps/:id/design` · `screens/app/Design.tsx` | layout differs | Frame is the G4 gate: banner, phone previews grid with state counts, `qa-review.md` counts + issues, QA flow checks, state bar. App is a Layers / Canvas / Inspect design viewer with a G4 bar. |
| 28 | Asset studio `wrGmK` | `/apps/:id/assets` (none) | screen missing | |
| 29 | Build loop `G9L7a` | `/apps/:id/build` (none; lanes live in Pipeline P5 · `pipeline/Lanes.tsx`) | screen missing | Frame: Modules × stage grid, scanner detail (Pencil vs Pixel), last script checks, loops, Merge order DAG, Tests written by QA. |
| 30 | Security review `f6WAcS` | `/apps/:id/security` (none) | screen missing | |
| 31 | Device lab `oW0PF` | `/devices` · `Soon` | screen missing | |
| 32 | Release `AdFkb` | `/apps/:id/releases` (none) | screen missing | |
| 33 | Store guidelines `CAh4H` | `/apps/:id/store` (none) | screen missing | |
| 34 | Marketing track `ztANt` | `/apps/:id/marketing` (none) | screen missing | |
| 35 | ASO and SEO `qFy5J` | `/apps/:id/marketing/aso` (none) | screen missing | |
| 36 | Analytics `Vfsmv` | `/analytics` · `Soon` | screen missing | |
| 37 | Tokens and cost `idUAM` | `/apps/:id/tokens` (none) | screen missing | |

`KeOGp` (Sidebar) and `I6fvUF` (Content) are the shared chrome inside frame 36; they match `components/Shell.tsx` once the tokens switch (sidebar and top bar on `surface` with a `border` hairline, page on `bg`, model-lanes card on `bg`). The other ids in the brief (`n5pi2q`, `cn9Az`, `lK6PU`, `eeaWu`, `WLZtB`, `OUIV4`) do not exist in the document any more.

## Theme plumbing (for screen builders)

- Use the Tailwind colour tokens only. Every token switches with `[data-theme]` on `<html>`; no per-component dark styles.
- Tokens: `bg surface sunken hover border border-strong ink ink-2 ink-3 on-ink`, team colours `research plan dev qa ship backend mkt claude` with `-soft`, plus `research-tint plan-tint dev-tint mkt-tint`, `research-ink qa-ink dev-ink claude-ink`, `dev-line qa-line mkt-line`, `claude-chip devops-soft glass code-bg scrim`, and the fixed night palette `night night-2 night-3 night-line`.
- Primary buttons: `bg-ink text-on-ink`. Code / terminal blocks: `bg-code-bg` (never `bg-ink`, which turns light in dark). Modal overlays: `bg-scrim`.
- Elevation: cards are `surface` + `border`; popovers `surface` + `border-strong` + `shadow-pop`; modals `surface` + `border` + `shadow-modal`.
- Canvas / chart code: read colours with `useTokenColors()` from `lib/theme.ts` (re-renders on theme change), or pass `tokenVar('plan')` (`var(--color-plan)`) to SVG and inline styles.

## Hard-coded colours still in screens

Listed so the screen builders can swap them while they rebuild. Mapping: `#FBFAF7/#FBFAF6 → hover`, `#FFFAF9 → dev-tint`, `#E9B9B3 → dev-line`, `#8F2219 → dev-ink`, `#0F5C33 → qa-ink`, `#8A5A00 → research-ink`, `#B4562B → claude`, `#F3E3D6 → claude-soft`, `#F7EBE1 → claude-chip`, `#8A3E1A → claude-ink`, `#FFFFFFE6 → glass`, `#EEEDE7 → sunken`, `#E4E3DE → devops-soft`, `#CFCCC2 → border-strong`, `#17171B → ink` (or `code-bg` for code), `#55555D → ink-2`, `#8A8A91 → ink-3`, team hexes → their team token.

(Updated at the end of the theme work with what is left.)
