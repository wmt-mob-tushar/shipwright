# Shipwright desktop app: UI spec for Pencil

Use this file to generate every screen of the Shipwright desktop app. Shipwright is an Electron app for a mobile team: it takes an app idea through research, planning, design, parallel development and QA, and release, using Claude Code and Codex agents. Design each screen as a real, shipped desktop product, filled with the sample data given here.

- **Frames:** Desktop 1440 × 900 (main) and 1280 × 800 (minimum). Every screen is designed in both light and dark mode.
- **Platform:** Linux, Windows and macOS. Draw no OS-specific title bar. Use a custom 40 px app bar instead.
- **Tone:** calm, dense, precise, like a well-made developer tool. No illustrations or mascots, and no gradients except the pipeline line.

---

## 1. Design tokens

### Colour

| Token | Light | Dark | Use |
|---|---|---|---|
| `bg` | #FFFFFF | #0E1116 | App background |
| `surface` | #F4F6F8 | #161B22 | Sidebars, panels, cards |
| `surface-2` | #EBEEF2 | #1E242C | Hover, selected rows |
| `border` | #DFE2E6 | #2A3038 | 1 px lines |
| `ink` | #111418 | #EEF0F3 | Main text |
| `muted` | #4B525C | #A8AFB9 | Secondary text, labels |
| `research` (amber) | #FFB400 | #FFB400 | Product team, research phases, Needs-you accents |
| `plan` (blue) | #0A5CFF | #5B93FF | Planning and design phases, links, focus ring |
| `dev` (red) | #E6261F | #FF5A52 | Development, failures, errors |
| `qa` (green) | #00A05A | #2FCF86 | QA, passing checks, connected status |
| `ship` (ink) | #111418 | #EEF0F3 | Release and store |

**Rules:**
- The five line colours (research, plan, dev, qa, ship) always mean the same team or phase across the app.
- Text on amber is always #111111. Text on blue, red or green is always white.

### Type

- **Font:** Figtree for everything (Google Fonts). Use a monospace face (JetBrains Mono) only for code, commands and file names.
- **Sizes:**

  | Role | Size | Weight | Line height |
  |---|---|---|---|
  | Page title | 28 px | 800 | 1.1 |
  | Section title | 18 px | 800 | |
  | Body | 15 px | 400 | 1.5 |
  | Table and list text | 14 px | | |
  | Labels and meta | 13 px | | |

  Nothing goes below 13 px.
- **Big numbers:** KPI figures are 22–26 px, weight 800, with tabular numerals.
- **Case:** sentence case everywhere. No all-caps labels.

### Spacing, radius, elevation

- **Spacing:** 4 px grid. Panel padding 16 px, gaps 12 px, page gutter 24 px.
- **Radius:** 8 px for cards, inputs and buttons; 12 px for large panels and modals; 999 px for pills.
- **Elevation:** none on cards (border only). Modals and popovers use one soft shadow: 0 8 24 rgba(0,0,0,.12) in light mode, .4 in dark.
- **Controls:** 36 px height in dense tables, 40 px elsewhere. Visible focus ring: 2 px `plan`, offset 2.

### Status pills

| Pill | Colours |
|---|---|
| Running | blue fill, white text |
| Passed | `qa` fill |
| Failed | `dev` fill |
| Needs you | amber fill, black text |
| Waiting at gate | outlined `ink` |
| Draft | outlined `muted` |
| Approved | `qa` outline + check icon |

---

## 2. App shell (every screen)

**App bar (40 px, full width, `surface`):**
- **Left:** wordmark "Shipwright", then a breadcrumb (e.g. `Apps / PantryPal / Build`).
- **Centre:** a search field, 360 px, with the placeholder "Search apps, docs, agents, bugs" and a Ctrl K hint.
- **Right:**
  - Token meter chip: "2.9M today, $54.60 this month"
  - Bell with unread count 3
  - Needs-you chip: amber "3 need you"
  - Avatar

**Left nav (220 px, `surface`, collapsible to 64 px icons):**
- **Items:**
  1. Home
  2. Apps
  3. Needs you (badge 3)
  4. Agents board (badge 6 running)
  5. Device lab
  6. Cost and time
  7. Teams
  8. Integrations
  9. Settings
- **Below the items:** an "Apps" list of 4 apps, each with a 6 px coloured meter showing pipeline progress in its current phase colour.
- **Bottom:**
  - Accounts chip: "Accounts: 5 active, 1 cooling down", with a green dot
  - Plan quota chip: "Claude plan 62% of 5-hour window"

**Content area:** 24 px padding, max width fluid, 12-column grid.

---

## 3. Shared components

1. **Pipeline map (metro line).** The signature component. A horizontal line with 8 stations: Intake, Discovery, Research, Plan, Design, Build, Release, Store.
   - **Line:** 10 px thick. Segment colours: amber for Intake→Research, blue for Research→Plan.
   - **Parallel lines:** from Plan to Design the line splits into two 8 px parallel lines, blue (Designer) and green (QA). From Design to Release they become red (Dev) and green (QA).
   - **Last segment:** Release→Store is dashed ink, meaning "later".
   - **Stations:** 22 px white circles with a 4 px ink stroke. Design and Build are capsules spanning both parallel lines.
   - **Labels:** under or over each station, alternating: name (15/800), a short status line (13 muted), and a gate tag ("G2").
   - **States:** done stations are filled ink; the current station has a pulsing ring; future stations are hollow.
   - **Sizes:** full width at 120 px tall on app screens, and a mini version at 40 px tall in app list rows.
2. **KPI card.** Label (13 muted), value (24/800), optional delta (13, green or red), optional sparkline (40 px).
3. **Agent row.**
   - **Left to right:** team pill (colour = team) → role name → app and task → model chip ("Sonnet 5.5, medium") → live tokens → elapsed time.
   - **Actions** (ghost icons): View log, Stop, Re-run on another model.
4. **Needs-you card.** Amber 4 px left border.
   - **Content:** title (15/700), then the app and what it blocks (13 muted).
   - **Primary button by type:** Add to keychain / Review / Choose / Upload / Mark done.
   - **Type icon:** key = secret, fork = decision, check = approval, file = file, person = human-only to-do.
5. **Document row.** File icon, path in monospace (`05-modules/scanner.md`), status pill (Draft, Approved, Edited by you, In build), updated time, author avatar (agent or person).
6. **Model picker.**
   - Provider segmented control (Claude | Codex) → model select → effort select (low, medium, high, xhigh, max).
   - Under it, a read-only monospace line with the command: `claude -p --model sonnet --effort medium --output-format stream-json`.
7. **Integration card.** Service logo placeholder, name, status pill (Connected green / Connect ink / Needs you amber), one sentence of what it sets up, and a primary button.
8. **Gantt lane.** A row label (96 px) plus a 18 px track with coloured bars per team lane and an hours axis below.
9. **Toast.** Bottom-right, 360 px, one line plus an action ("Scanner merged, 3 of 8. View").
10. **Empty state.** Centered, 1 line title, 1 line help, one primary button. No illustrations.

---

## 4. Screens

### 4.1 Home (command center)

**Layout:** a 3-column grid of 3 / 6 / 3, inside the shell.

**Top row:** 4 KPI cards spanning the full width.

| Label | Value |
|---|---|
| Agents running | 6 |
| Need you | 3 |
| Tokens today | 2.9M |
| This month | $54.60, API-equivalent |

**Left column, "Apps":** one card per app, each with name, mini pipeline map, phase line, tokens, cost and a progress bar.
1. **PantryPal:** Build, 5 of 8 modules. 18.4M tokens, $14.20. Red.
2. **FitStreak:** Design, QA reviewing onboarding. 6.1M tokens, $5.10. Blue and green.
3. **QuickInvoice:** Research, analysts A and B. 3.2M tokens, $1.90. Amber.
4. **PetPal:** Released v0.3.1 to 12 testers. 41.0M tokens, $33.40. Ink.

**Centre column:**
- **"Running now":** a table of agent rows.

  | Team | Role | App and task | Model | Tokens | Time |
  |---|---|---|---|---|---|
  | Mobile | Flutter dev | PantryPal, barcode scanner | Sonnet 5.5, medium | 1.2M | 18 min |
  | QA | QA tests | PantryPal, barcode scanner | GPT-6.2-Sol, medium | 0.6M | 14 min |
  | MERN | Node API dev | PantryPal, pantry sync | Sonnet 5.5, medium | 0.8M | 11 min |
  | Design | Designer | FitStreak, streak screens | Opus 5.5, medium | 0.4M | 9 min |
  | QA | QA flow review | FitStreak, onboarding | Sonnet 5.5, medium | 0.2M | 6 min |
  | Product | Analyst B | QuickInvoice, competitors | GPT-6.2-Sol, medium | 0.9M | 22 min |

- **"Today across apps":** a stacked bar chart of tokens by team over 24 hours.

**Right column:**
- **"Needs you":** 4 cards.
  1. RevenueCat Android key. PantryPal, blocks the paywall module. Button: Add to keychain.
  2. Approve onboarding screens (G4). FitStreak, QA found 0 blocking issues. Button: Review.
  3. Pick the backend. QuickInvoice: Supabase or Node + MongoDB. Button: Choose.
  4. Create the Play Console app. PantryPal, only you can do this; needed by Release. Button: Mark done.
- **"Notifications":** a feed of 3 lines with timestamps.
  - PetPal v0.3.1 sent to 12 testers (10:42)
  - PantryPal scanner failed review twice; on loop 2 of 3 (10:31)
  - QuickInvoice research at 80% of its token cap (10:12)

**States:**
- **Empty** (no apps): "Start your first app" with a "New app" button.
- **Loading:** skeleton rows.

### 4.2 New app wizard (Intake)

**Frame:** a modal of 880 × 680 over the Home screen, with a step rail on the left (6 steps) and the content on the right.

1. **Idea.**
   - Choice of three: "I have an idea" (textarea), "Find ideas for me" (the Scout runs), or "Start from a template". The template option opens a grid of 6 cards: Booking, Marketplace, Habit tracker, Subscription content, Delivery, Community.
   - Sample text: "A pantry tracker that scans barcodes and warns before food expires."
2. **Stack.** Three large selectable cards:
   - Flutter (default badge)
   - React Native (Expo)
   - Native (Swift + Kotlin)

   Then a platform checkboxes row: Android, iOS.
3. **Backend.** Five option cards with a "Best for" line each:
   - Supabase (default)
   - Node.js + MongoDB (MERN)
   - Node.js + PostgreSQL
   - Firebase
   - Existing API (upload OpenAPI)
4. **Product.**
   - Monetisation: Free / Freemium subscription / Paid.
   - Login methods: chips for Email, Phone OTP, Google, Apple.
   - Languages: multi-select.
   - Admin console: Add this app (default) / Supabase Studio only / None.
5. **Brand.**
   - Upload a logo (optional).
   - Reference apps (up to 3 URLs).
   - Mood chips: Calm, Bold, Playful, Premium.
6. **Team and budget.**
   - Model preset: segmented control with Balanced, Economy, Max quality, Claude only, Codex only.
   - Google Chat space selector.
   - Tester groups.
   - A live estimate card: "About 14 h of agent time, about $46 API-equivalent, 63M Claude tokens, 23M Codex tokens".

**Footer:** Back, then "Start research" as the primary button.

### 4.3 App overview (PantryPal)

- **Header:**
  - App icon placeholder and the title "PantryPal".
  - Stack chips: Flutter, Supabase, Android + iOS.
  - Buttons: Open repo, Open admin, Pause app.
- **Full-width pipeline map:** Intake to Research done; Plan and Design done; Build current, "5 of 8 modules"; Release and Store future.
- **Tabs:** Overview, Documents, Agents, Modules, Tokens and cost, Bugs, Builds and testers, Integrations, Admin console (opens the console with this app selected), Audit log, Settings.
- **Pause app** button: confirming it stops every agent for this app. A global "Pause all" lives in the app bar menu.

**Overview tab content:**
- **Row of 4 KPI cards:**
  - Modules merged: 5 of 8
  - Open bugs: 3
  - Tokens: 18.4M
  - Cost: $14.20
- **Left:** a "Modules" board with columns Queued, Building, Checks, Device run, Review, Merged. Cards: Auth (merged), Onboarding (merged), Pantry list (merged), Barcode scanner (review, loop 2 of 3), Expiry alerts (building), Recipes (queued), Paywall (blocked, amber, "needs RevenueCat key"), Settings (merged).
- **Right:** "Latest activity", a vertical timeline of 8 events with team colour dots.

### 4.4 Documents tab

- **Left (300 px):** a tree of `docs/`.
  - Top-level files: `00-intake.md`, `01-ideas.md`, `03-prd.md`, `04-architecture.md`.
  - `02-research/`: market, competitors, swot, pricing, sources, verdict.
  - `05-modules/`: 8 files.
  - `06-design/`: tokens.json, screens.md, qa-review.md.
  - `07-tests/`, `08-bugs/`, `09-releases/`, and `admin/manifest.json`.
- **Right:** a document viewer for `03-prd.md`, with rendered Markdown.
  - Top bar: status pill "Approved at G3", "Edited by you, 2 changes", buttons "Show diff", "Edit", "Approve".
  - Right margin: comments, with 2 sample threads.

### 4.5 Gate review (G4: FitStreak onboarding screens)

- **Layout:** full screen, split 7 / 5.
- **Left:** a carousel of 6 phone screen thumbnails (390 × 844 frames) for onboarding, with the selected screen large.
- **Right:**
  - **"QA review"** list: 2 items, each marked Fixed.
    - "Empty state missing on Goals screen"
    - "Back path missing from Permissions screen"
  - A green banner: "0 blocking issues".
  - A comment box: "What should change? Your comment becomes the next instruction."
- **Footer:**
  - Reject with comments (outlined red)
  - Approve and continue (primary)

### 4.6 Needs you (inbox)

- **Filters:** All, Secrets, Decisions, Approvals, Files, To-dos, and a filter by app.
- **List:** cards as in 4.1, plus "Supabase connect for QuickInvoice" and "Upload App Store Connect .p8 key".
- **Detail panel (right, 420 px) for "RevenueCat Android key":**
  - What it's for, and what it blocks: the paywall module and Release.
  - A masked secure input field with the note "Stored in the OS keychain. Agents only see the name REVENUECAT_ANDROID_KEY".
  - Save button.
  - "Remind me later" menu.

### 4.7 Agents board

A full-width table of all live and recent sessions, grouped by app, with team filter chips (Product, Design, QA, Mobile, MERN, DevOps).

- **Columns:** Team, Role, App, Task, CLI, Model, Effort, Account, Session (new, resumed, forked, handed off), Tokens (fresh / cached), Cost, Elapsed, Status.
- **Selected row:** opens a log drawer at the bottom, 280 px, with monospace streaming output and the buttons "Stop" and "Re-run on…" (opens the model picker).

### 4.8 Tokens and cost (per app tab and global screen)

- **Top:** 4 KPI cards:
  - Total cost $14.20
  - Claude tokens 13.1M
  - Codex tokens 5.3M
  - Cache-read share 87%
- **Charts:**
  - Stacked bar chart: cost by phase (Discovery, Research, Plan, Design, Build, Release).
  - Donut chart: tokens by model (Opus 5.5, Sonnet 5.5, Haiku 5.5, GPT-6.2-Sol, GPT-6.1 Terra).
- **Table: by agent.** Columns: role, model, sessions, tokens, cost, % of cap. Rows over 80% get an amber bar.
- **Budget card:** "App budget $40. Used 36%." Edit button.

### 4.9 Cost and time estimator

- **Left panel (320 px), inputs:**
  - Modules (8)
  - Built in parallel (3)
  - Backend select
  - Checkboxes: "I bring the idea", "Add the app to the admin console", "Add review time per gate"
  - Codex price per M (0)
- **Right:**
  - **KPI row:** 14 h agent time, $45.54, 63M Claude tokens, 23M Codex tokens.
  - **Gantt:** lanes for Product, Design, QA, Mobile dev, Backend dev, Web admin and DevOps, with an hours axis from 0 to 14 h.
  - **Phase table:** Phase, Agent time, Claude tokens, Codex tokens, Cost.

### 4.10 Model settings (Settings → Models)

- **Top:** preset segmented control (Balanced selected).
- **Table:** 18 rows, one per role, each with the model picker component inline. Rows: Scout sort, Scout shortlist, Analyst A, Analyst B, Reconcile, Product manager, Architects, Design system, Screens, QA design flow review, Mobile developer, Backend developer, Admin console developer, QA test code, QA device run, Reviewer, DevOps, Triage.
- **Warning banner** (amber), shown when it applies: "Analysts A and B are on the same provider, so the cross-check is weaker."
- **Right side panel:** lists of Claude and Codex models with one-line descriptions, and a "Fallback order" list.

### 4.11 Integrations (per app tab)

- **Grid of 7 integration cards:**

  | Service | Status | Button |
  |---|---|---|
  | Supabase | Connect | Connect |
  | Firebase | Connected | |
  | RevenueCat | Needs you | Add key |
  | GitLab | Connected | |
  | Vercel | Connect | |
  | App Store Connect | Needs you | Upload .p8 |
  | Google Play | Needs you | Upload JSON |

- **Connect Supabase modal** (560 px, 4-step progress):
  1. Sign in with Supabase
  2. Choose organization and region (select "Mumbai, ap-south-1")
  3. Create projects (rows "pantrypal-dev ✓", "pantrypal-prod … creating")
  4. Apply schema (checklist: Migrations 12/12, RLS policies, Storage buckets, Auth providers, Seed data, Generate types)
- **Modal footer:** "Done" (disabled until step 4 completes).

### 4.12 Device lab

- **Left:** a device list, each with a status dot.
  - Pixel 8 emulator (running)
  - Galaxy A54 (USB)
  - iPhone 15 simulator (via Mac builder)
- **Centre:** a live phone screen frame (390 × 844) showing PantryPal's scanner screen, with a tap indicator.
- **Right:** "Test run: Barcode scanner", 14 test cases. Each row has an ID, a title, a status pill (12 passed, 1 running, 1 failed) and evidence thumbnails.
- **Bottom:** a log strip.

### 4.13 Teams

A tab per team: Product, Design, QA, Mobile, MERN, DevOps.

- **Each tab:** a table of roles, with columns Role, Does, Default model, Agent file (built-in or `~/.shipwright/agents/mobile/flutter-dev.md`), and Active in apps.
- **Button:** "Import agent files", which opens a file picker.

### 4.14 Notifications (Settings → Google Chat)

- **Connected account:** "Posting as app_review_bot (Chat app)", with a Switch account button.
- **Space mapping table:** Team or App → Space.
  - Mobile → "Mobile builds"
  - MERN → "Backend team"
  - DevOps → "Releases"
  - Default → "Shipwright updates"
- **Mode:** segmented control "Every update" (selected) / "Important only".
- **Quiet hours:** toggle, 22:00 to 08:00, with the note "Needs you, failures and releases always post".
- **@all:** toggle "@all on releases and rejections".
- **Preview:** a Google Chat thread card on the right showing 4 sample messages for PantryPal.

### 4.15 Audit log (per app tab)

A table with the columns Time, Actor (agent or person), Action, Target, Detail. Sample rows:

| Time | Actor | Action |
|---|---|---|
| 10:42 | Release manager | sent v0.4.0 to 12 testers |
| 10:31 | Reviewer | rejected the scanner diff (loop 2) |
| 09:58 | You | approved G4 |
| 09:40 | Supabase specialist | applied 12 migrations |

Filters: actor, action type, date.

### 4.16 Roles (Settings → Team access)

A members table with the columns Name, Role, Can approve gates, Can see key names, Can raise budgets. The roles are Owner, Lead, Member and Viewer.

### 4.21 Build plan: recommended models, workflow and cost (gate G3)

Show this before any code is written. It is a full screen titled "PantryPal: build plan", with a status pill "Waiting for your approval".

- **Top row of 4 KPI cards:**
  - Estimated cost $45.84
  - Suggested budget cap $60 (editable)
  - Agent time 14 h 10 min
  - Tokens 58M Claude + 38M Codex
- **Left column, "Recommended workflow":** a card "Flutter + Supabase app, in the admin console (template v3), 10 modules", with a small preview of the workflow canvas and the link "Open in workflow editor".
- **Left column, "Why":** four bullets.
  - Architecture on Opus 5.5 (medium complexity)
  - Test code from Codex (independent provider)
  - Hard modules (Paywall) on Opus 5.5, simple screens on GPT-6.2-Sol
  - Subscriptions add the RevenueCat setup and store checks
- **Centre, "Modules":** a list with complexity dots (green low, amber medium, red high), the model chip, tokens and time.
  - Auth: low, GPT-6.2-Sol
  - Onboarding: low, GPT-6.2-Sol
  - Home: medium, Sonnet 5.5
  - Profile and settings: low, GPT-6.2-Sol
  - Feature 1: medium, Sonnet 5.5
  - Feature 2: medium, Sonnet 5.5
  - Paywall: high, Opus 5.5
  - Scanner: medium, Sonnet 5.5
  - Notifications: low, GPT-6.2-Sol
- **Right, "Models by role":** one row per role with the recommended model and a one-line reason. Each row has a "Change" link that opens the model picker; changing a model updates the KPIs live.
  - Analyst A: Sonnet 5.5
  - Analyst B: GPT-6.2-Sol
  - Architects: Opus 5.5
  - Design system: Opus 5.5
  - QA tests: GPT-6.2-Sol
  - Device run: GPT-6.1 Terra
  - Reviewer: Opus 5.5
- **Priority switch:** a segmented control with Lowest cost / Balanced / Best quality. Switching re-runs the recommendation.
- **Bottom:**
  - A phase cost bar.
  - A note: "Accuracy about ±20% at G3. Shipwright learns your real numbers after each app."
  - Buttons: "Adjust" and "Approve plan, models and budget" (primary).

In the New app wizard (4.2), step 6 shows the rough version of this: about ±40%, and the same KPIs.

### 4.22 Accounts and limits (Settings → Accounts)

A grid of account cards, 3 columns.

| Account | Owner | Limits shown |
|---|---|---|
| Claude Max | You | 5-hour window 62% (resets 14:20), Weekly all models 41% (resets Thu), Weekly Opus 55%; note "20% kept free for your own coding" |
| Claude Team seat | Mobile lead | 5-hour 18%, weekly 27% |
| ChatGPT Pro (Codex) | You | 5-hour 9%, weekly 4% |
| ChatGPT Business seat (Codex) | QA lead | 5-hour 96%, red meter, "Paused until 12:55; tasks moved on" |
| Anthropic API key "shipwright-prod" | Team | $38 of $150 this month, 31% of tokens per minute |
| OpenAI API key "shipwright-codex" | Team | $12 of $100 |

- **Each card:** account type, owner chip, how it connects ("Plan login, used by Claude Code"), meters with percent used and reset time (green below 60%, amber below 90%, red at 90% or more), and a "⋯" menu (Pause, Set reserve, Remove).
- **Top-right buttons:** Add Claude account, Add Codex account, Add API key. Each opens a modal with Owner, Reserve % and Use for (all apps or chosen apps). Plan logins show "Opens the normal sign-in in its own folder; your everyday login is not touched".
- **Right panel, "Fallback chain":** a vertical ladder of 5 steps.
  1. Same account, short retry
  2. Another account, same CLI
  3. The other CLI (Claude Code ↔ Codex) on the same tier
  4. API-key accounts
  5. Wait for the earliest reset

  Below it, a live line: "Last switch: Barcode scanner moved from ChatGPT Business (QA lead) to ChatGPT Pro (You), 12:41".
- **Banner at the bottom** (neutral): "Each plan belongs to one person. Use your own logins, team seats, or API keys for shared capacity."

### 4.23 Growth (per app tab)

- **Top:**
  - A Growth timeline across phases: Research (audience, keywords) → Plan (names, positioning, launch plan) → Design (store and landing layouts) → Build (SEO landing page and waitlist, articles) → Release (beta campaign) → Store (ASO listing) → After launch (weekly report).
  - KPI cards: Waitlist 412, Landing visitors 7 days 3,180, Top keyword rank 14 ("pantry tracker app"), Store rating 4.6.
- **Left, "Keywords":** a table with keyword, monthly searches, difficulty and current rank.
  - pantry tracker app: 2,400, medium, #14
  - food expiry reminder: 1,300, low, #6
  - grocery inventory app: 880, medium, not ranked
- **Centre, "Content calendar":** a week grid of draft posts per channel (Instagram, X, Reddit, LinkedIn). Each post has a status: Draft, Waiting for approval, Scheduled.
- **Right, "Ideas from the Growth lead":** 3 cards.
  - "Add a share-your-pantry referral: 1 free Pro month each"
  - "Free expiry-date lookup page for SEO"
  - "Partner with 2 recipe creators for launch"

  Each card has the buttons Add to plan and Dismiss.
- **Landing page card:** preview thumbnail, URL "pantrypal.app", Lighthouse scores (Performance 98, SEO 100), and a button "Open".

### 4.24 Sessions and folder graph

There are two tabs: **Sessions** and **Folder graph**.

**Sessions tab:**
- **Table** of every session. Columns: Name (`pantrypal/scanner/flutter-dev#2`), Status pill (Running, Resumed, Forked, Handed off, Paused, Stalled, Done, Archived), CLI, Model, Account, Worktree, Parent session (for forks and handoffs), Tokens, Started, Last event.
- **Row actions:** Open log, Resume, Fork, Hand off to…, Stop.
- **Selected row:** a lineage strip at the bottom: "Flutter dev #1 (Codex, ChatGPT Business) → handed off at 12:41 → Flutter dev #2 (Codex, ChatGPT Pro) → resumed for bug loop 2".

**Folder graph tab** (left to right):
- The root `pantrypal/` (main branch).
- The folders `docs/`, `app/lib/features/`, `supabase/`, `admin/`, `wt/`.
- Four worktree nodes under `wt/`: scanner, expiry-alerts, paywall, admin-subs. Each has a border in its team colour and shows the folder it owns (`features/scanner/**`).
- A session card linked to each worktree:

  | Worktree | Session card |
  |---|---|
  | scanner | "Flutter dev #2, resumed for bug loop 2", with "Claude Code, Sonnet 5.5, account Claude Max (You), 1.2M" |
  | expiry-alerts | "Flutter dev #1, running", with "Codex, GPT-6.2-Sol, account ChatGPT Pro (You), 0.9M" |
  | paywall | "Paused: needs RevenueCat Android key" (amber) |
  | admin-subs | "QA tests #1, running" |

- **Conflict state:** a red edge and the badge "touches features/alerts/**, owned by expiry-alerts".
- **View switcher** at the top: Folders / Modules (dependency DAG with status colours) / Docs (PRD → modules → screens → test cases → bugs).
- **Interaction:** clicking a node opens a right panel with its files, changed-file count, session log and buttons.

### 4.25 Idea radar (Ideas tab, refreshed daily at 07:00)

- **Hero card, "Idea of the day":**
  - Amber border, the score "8.1 / 10" in large type, the title "Shared fridge for flatmates" and a one-line summary.
  - Six score bars: Demand 8.4, Pain 7.8, Gap vs. competitors 8.1, Momentum of similar apps 7.6, Willingness to pay 6.2, Fit with our stacks 9.5.
  - Four evidence bullets, each with a source icon (Reddit, Search, Store reviews, Launches).
  - A build estimate line: "9 modules, about $44 and 13 h of agent time".
  - Buttons: Start research (primary), Save, Dismiss.
- **Right, "Runners-up":** 4 rows, each with a score and a quick Start button.
  - Voice notes to invoice for tradespeople, 7.6
  - Medicine reminder for parents, 7.4 (regulated)
  - Gym-buddy streak challenge, 7.1
  - Local lost-pet alerts, 6.9
- **Below, "New apps doing well":** a table with columns App, Launched, Signal and Gap to fill.
  - SplitNest: 48 days, up 120 places in Finance
  - StreakSquad: 33 days, top 50 in Health
  - QuoteVoice: 71 days, fast review growth
- **Left filter rail:** Categories, Countries, Sources (Reddit, Product Hunt, Fix My Itch, YC Requests for Startups, App Store, Google Play, Store reviews, Hacker News, Search trends, X, TikTok and Instagram, News), Min score, Fits our stacks only.
- **History strip:** the last 14 ideas of the day, as small cards marked Started, Saved or Dismissed.
- **Footer note:** "Every claim links to its source. Rising apps are studied for gaps, never copied."

### 4.26 Asset studio (per app tab)

- **Toolbar:**
  - Filters: All, App icon, Illustrations, UI icons, Store images, Marketing.
  - "Image model" picker: Gemini image, Codex image generation, Canva.
  - "Icon source" picker: Flaticon pack "Rounded Line".
- **Asset board:** a grid of tiles, each with a preview, the asset name, its source line and a status pill.

  | Tile | Source | Status |
  |---|---|---|
  | App icon | 6 concepts | "Exported 23 sizes" (green) |
  | Onboarding, 3 illustrations | Gemini image, style locked | "2 of 3 picked" (blue) |
  | Empty states, 4 | Codex image generation | "Waiting for your pick" (amber) |
  | UI icons, 38 | Flaticon | "Icon font built" |
  | Store screenshots, 6 | | "Rendering" |
  | Feature graphic and OG images | Canva | "Done" |

- **Pick modal**, for "Empty state: no items in pantry":
  - Three candidate images side by side, each with Pick, Regenerate and Edit prompt.
  - The prompt in a monospace box, with chips for the locked style.
  - The cost per image, and the model used.
- **Export panel:** after a pick, a checklist.
  - Android mipmaps, adaptive icon layers (108 dp, 72 dp safe-zone overlay shown), monochrome icon, Play 512.
  - iOS AppIcon set.
  - Flutter 1x–4x folders, splash.
  - RN @2x and @3x.
  - Web favicons.
  - WebP, PNG and SVG optimised, with a size per file.
- **Licences tab:** a table with the columns Asset, Source, Licence, Attribution needed, Model and prompt.

### 4.27 Analytics (per app tab) and Portfolio (on Home)

**Per-app tab:**
- **KPI row** of 8 cards, each with a delta in green or red:

  | Metric | Value | Delta |
  |---|---|---|
  | Revenue, 30 days | $2,140 | +18% |
  | MRR | $1,960 | +9% |
  | Daily active users | 3,912 | +6% |
  | New installs, 7 days | 1,284 | −3% |
  | Trial to paid | 11.4% | +1.2 pts |
  | Crash-free | 99.6% | +0.1 |
  | Rating | 4.6, from 312 reviews | |
  | Day-7 retention | 38% | −2 pts |

- **Charts:**
  - Daily revenue over 30 days (bars).
  - Active users (line).
  - A funnel: install → onboarding done → first scan → trial → paid.
- **Clarity panel:** the top 3 frustration screens, with rage-tap counts and a heatmap thumbnail, plus an "Open in Clarity" link.
- **Sources strip:** RevenueCat, App Store Connect, Google Play, Firebase, Clarity. Each has a green "synced 07:00" dot.
- **Alerts list:** for example, "Rage taps up 3× on Scanner screen", with a "Create task" button.

**Portfolio card on Home:** a table with the columns App, MRR, Active users, Installs (30 days), Rating, Build cost, Payback.
- PantryPal: $1,960, 3,912, 5,410, 4.6, $46, paid back in week 1
- PetPal: $640, 1,180, 1,930, 4.4, $51, paid back in week 2
- FitStreak: in design

### 4.19 Workflow editor (n8n-style canvas)

Full-screen canvas with a dotted grid background.

- **Left palette (240 px):** node types grouped as Triggers, Agents (by team colour), Flow (Parallel, Merge, For each, If, Switch, Wait, Sub-flow), Gates and Needs you, Scripts, Integrations, Notify, Code. Search box at the top.
- **Canvas:** the default workflow, laid out left to right in two rows.
  - Row 1: Trigger "New app" → Intake → Research A and Research B in parallel → Reconcile → Gate G2 → PM + Architects → Gate G3.
  - Row 2: For each module "Designer + QA review" → Gate G4 → sub-flow box "Build loop, per module" → Release → Google Chat.
  - The build loop box contains: Developer ∥ QA tests → Checks → Device + review → If "pass?", with a dashed red loop back to Developer labelled "max 3".
- **Nodes:** 160 × 64, 8 px radius, a 3 px border in the team colour, a title, one sub-line (model or detail), and connection ports on the left and right. Gates are filled amber at 18% opacity. Triggers and Notify are pill-shaped.
- **Node states:** a run-status dot (green done, blue running with a spinner, red failed, amber waiting) and small token and cost text under the node: "0.9M, $0.61".
- **Right panel (380 px)** for the selected node, "Research A":
  - **Parameters tab:** role, model picker, skills chips, token cap, input files, output files.
  - **Run data tab:** input and output preview, logs, time, tokens and cost.
  - Buttons: Run node, Re-run on another model, Pin output.
- **Top bar:** workflow name "Flutter + Supabase app (v3)", version dropdown, buttons Test run, Save, Publish to team.
- **Bottom-right controls:** zoom and fit, plus a minimap.

### 4.20 Board

A kanban across all apps.

- **Toolbar:** Group by (App, Team, Phase), filters (app, team, model), search.
- **Columns:** Queued 3, Agent running 4, Checks and device 1, Review 1, Needs you 3, Done 5. Use the sample cards from the doc:
  - PantryPal: Expiry alerts; Pantry sync API; Barcode scanner (in both Checks and Review, rejected loop 2 of 3); Paywall (needs RevenueCat key).
  - FitStreak: Onboarding review; G4 approval.
  - QuickInvoice: Competitor matrix; backend choice.
  - PetPal: v0.3.1 released.
- **Cards:** a 4 px left border by status (blue running, red failed, amber needs you, green done), an app chip, role and model, tokens, and a small "Open in workflow" link.
- **Swimlane variant:** one row per app.

### 4.18 Skills and agents marketplace

- **Tabs:** Installed, Team marketplace, Discover, Requests.
- **Card grid**, 3 columns. Each card shows the name, a source pill (Team, mattpocock/skills, anthropics/skills, Generated), stars, pinned version, eval score against baseline ("+18% vs no skill"), token cost ("2.1k tokens"), and "Used by" role chips.
- **Sample cards:**
  - riverpod-3 (Team, generated): used by Flutter developer
  - revenuecat-paywall (Generated, waiting for review)
  - supabase (supabase/agent-skills)
  - skill-creator (anthropics/skills)
  - tdd (mattpocock/skills)
  - systematic-debugging (obra/superpowers)
- **Requests tab:** rows from the skill planner, e.g. "PantryPal needs: Barcode scanning with mobile_scanner", with the buttons Generate and Find existing.
- **Top-right buttons:** "Import from URL" (a modal with a URL field and a preview of what will be imported) and "Generate skill".
- **Generate skill modal:** fields for Name, What it should know, Source docs (Context7 library picker plus URLs), and Attach to roles. A progress list underneath: Fetch docs, Write SKILL.md, Run eval, Waiting for review.

### 4.17 Builds and testers (per app tab)

- **Table of builds:** Version, Platform, Status, Testers, Date, Notes.
  - v0.4.0, Android, Sent to 12 testers
  - v0.4.0, iOS, Waiting for Mac builder
  - v0.3.2, Android, Sent
- **Right:** tester groups (QA team 6, Client 4, Internal 2) and the "What to test" notes for the selected build.

---

## 5. Admin console (one console for all apps)

Design this as a separate file. It is a single web admin (1440 × 900), also shown as the "Admin" tab inside the desktop app. It uses Shipwright's own design tokens from section 1, not each app's theme.

- **Top bar:**
  - The title "Admin console".
  - An **app switcher** of pill chips: All apps, PantryPal (green dot #1F9D55, selected), FitStreak (orange dot #FF6A3D), PetPal (violet dot #7A5CFF).
  - An environment pill (Dev / Prod), search, and an avatar.
  - The selected app's accent colour marks the active chip, the active nav item and the primary buttons.
- **Left nav (200 px):** changes with the selected app.
  - **PantryPal:** Overview, Users, Pantry items, Recipes, Subscriptions, Notifications, App config, Feedback and reviews, Audit log, Team and roles.
  - **FitStreak:** Workouts and Challenges instead of Pantry items and Recipes.

**Screens:**
1. **Overview (PantryPal).**
   - KPIs: signups 7 days 1,284; active today 3,912; MRR $1,960; crash-free 99.6%.
   - Charts: a signups line and a subscriptions bar.
2. **Users.**
   - Table: Name, Email, Plan, Joined, Status, Actions.
   - Sample rows: Aarav Shah, Meera Iyer, Rohan Das (Billing retry).
3. **Entity list** (Pantry items), with filters, a table, and a generated form in an edit drawer.
4. **Subscriptions**, with a "Grant promo access" dialog.
5. **Notifications:** a compose form beside a phone preview.
6. **App config:** Maintenance mode, Force update (min version), Feature flags.
7. **Feedback and reviews:** a merged list with stars and a source pill.
8. **All apps** (owners only):
   - A portfolio table: app, users, MRR, open feedback, maintenance status.
   - One feedback queue across apps, with an app chip on every row.
   - An audit log with an App column.
9. **Team and roles:** a members × apps grid, with a role per cell (Owner, Admin, Support, Viewer, None).
10. **Login:** "Admin console", "Sign in with Google".
---

## 6. Rules for every screen

- Use the sample data above. No lorem ipsum, and no empty tables except on screens that are explicitly empty states.
- Team colours stay consistent: amber Product, blue Design and planning, green QA, red Mobile and Dev, ink MERN, DevOps and Release.
- Numbers are right-aligned with tabular numerals. Times, prices and token counts never wrap.
- Every list or table screen also gets a loading state (skeleton) and an error state (one line plus a Retry button).
- Dark mode is the same layout with dark tokens, not a different design.
- Icons: one consistent outline set (Lucide style), 16 px in tables and 20 px in nav.
