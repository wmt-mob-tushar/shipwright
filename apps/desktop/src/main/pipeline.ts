/**
 * App pipeline (screens 12, 22, 23, 24): runs an app from intake to a built and tested app, one phase at a time.
 * Each phase is a DAG of steps: every step whose predecessors are done starts at once, in parallel. When all
 * steps are done the phase waits at its gate until you approve or reject; rejecting re-runs it with your
 * comment. Approving a gate starts the next phase. After G5 the app is built and tested; P6 Release (tests, release
 * builds, tester notes; Firebase distribution at G6) and P7 Store (rule scan, guideline pre-check, privacy and listing
 * drafts; submission at G7 only with Store connect on) publish it.
 *
 * Steps are agent sessions, script steps (shell commands, no tokens: analyze, test, format, scanners) or merges.
 * Design (P4) and Build (P5) are expanded per module from docs/05-modules/*.md. In Build every module is its own
 * lane in its own git worktree: dev → tests (other provider) → checks → review → merge, with a fix loop (failed
 * checks re-run the developer with the output; the third strike goes to the debugger; then only that module is
 * blocked). Shared resources (Pencil, a merge) are held by one step at a time. See docs/build/11-orchestrator.md.
 *
 * State lives in the setting `app.<id>.pipeline`. Agent steps are matched to sessions by id; a session that
 * handed off to another account (usage limit) is followed to its newest child.
 */

import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { TieredCache } from '@shipwright/cache';
import type { Device } from '@shipwright/device';
import { type AppStack, DB_BACKENDS, DEFAULT_STACK } from '@shipwright/library';
import { findBin } from '@shipwright/machine';
import { costUsd, MODELS } from '@shipwright/router';
import type { SessionRow } from '@shipwright/shared';
import { ANALYTICS_MD, architectAdminNote, PM_ADMIN_RULE, writeAdminPlan } from './admin';
import {
  ASO_AUDIT_JSON,
  asoAudit,
  CONSISTENCY_JSON,
  INTERFACES_MD,
  phaseAudits,
  RELEASE_AUDIT_JSON,
  readConsistency,
  releaseAudit,
  SYSTEM_DESIGN_MD,
} from './audits';
import { budgetBlock } from './budgets';
import {
  type ChangeNote,
  changeDocsPrompt,
  moduleAmendNote,
  readImpact,
  setChangeStatus,
  writeChangeNote,
} from './changes';
import { checklistBrief, openCriteria, writeChecklist } from './checklist';
import { CI_FILES, ciKindOf, packageIdOf, writeCiFiles } from './cicd';
import { deviceAgentSkip, flowsBrief, localDevice, runSavedFlows } from './devicelab';
import type { Engine } from './engine';
import { type BranchModel, conventionalMessage, DEFAULT_BRANCHES, stepCommitMessage } from './gitflow';
import type { Knowledge } from './knowledge';
import { keyLibraries, LIBDOCS_DIR, libdocsNote, libdocsOf, libdocsTask, publishLibdocs, syncLibdocs } from './libdocs';
import { type ModuleDef, readModules } from './modules';
import { NAMES_JSON, NAMES_MD, namesProblems, namesPrompt, runNameChecks } from './naming';
import { gitCommit } from './newapp';
import { type PencilGuard, penPath } from './pencilguard';
import { hasMac, type IosState, iosBuildSkip, iosStateOf, platformNote } from './platforms';
import {
  catalogue,
  type FirebaseState,
  firebaseState,
  platformsOf,
  type Rule,
  recordRelease,
  writeStoreScan,
} from './publish';
import {
  KEYS_RULE,
  keysMissing,
  moduleRefs,
  READINESS_JSON,
  readinessProblems,
  readinessState,
  readReadiness,
  syncSameAs,
} from './readiness';
import { CHECKS, type Command, readOrNull, runScript, SCANS, type ScriptResult, stackKey } from './scripts';
import {
  agentKey,
  docPathsIn,
  hashInputs,
  hashOutputs,
  type ScriptRecord,
  type StepRecord,
  sameOutputs,
  scriptKey,
  treeKey,
} from './stepcache';
import { DEPENDENCIES_MD, machineCheck, machineLoad, realRunner } from './toolchain';

const overloaded = () => {
  const m = machineLoad();
  return m.loadPerCore > 1.5 || m.availableMb < 1536;
};

import { skillsNote } from './tools';
import {
  commitAll,
  ensureRepo,
  ensureWorktree,
  git,
  mainBranch,
  mergeModule,
  removeWorktree,
  syncWithMain,
  worktreePath,
} from './worktrees';

export type PhaseId = 'P0' | 'P2' | 'P3' | 'P4' | 'P5' | 'P6' | 'P7';
export type GateId = 'G2' | 'G3' | 'G4' | 'G5' | 'G6' | 'G7';

/** Skills for the step's role and stack are appended to every agent prompt (see ./tools skillsNote). */
interface PromptCtx {
  name: string;
  comment: string | null;
  attempt: number;
  stack: AppStack;
  /** The app's main branch. */
  main: string;
  modules: ModuleDef[];
  /** The checks a developer runs before replying, e.g. "flutter analyze, flutter test". */
  checks: string;
  /** The app folder. */
  path: string;
  /** The app's Pencil design document (absolute path). */
  pen: string;
  /** Firebase App Distribution (P6): set up for this app or not. */
  firebase: FirebaseState;
  /** Store connect switches (settings `store.connect.apple` / `.google`, default off). */
  storeConnect: { apple: boolean; google: boolean };
  /** Your own store rules (setting `store.rules.custom`). */
  customRules: Rule[];
  /** The name you picked in Marketing › Name and brand (`app.<id>.brandName`), if any. */
  brandName?: string | null;
  /** The Android device the in-process device steps drive (null: none / no adb). */
  device: () => Device | null;
  /** Shared knowledge folder across apps (<SHIPWRIGHT_HOME>/shared), for library notes; null when there is none. */
  shared: string | null;
  /** iOS for this app: targeted, buildable here (a Mac), on in CI, or "later" (./platforms). */
  ios: IosState;
  /** Settings › Source control branch model (CI triggers). */
  branches: BranchModel;
  /** Finds a program on this machine (the login shell's PATH). */
  bin: (name: string) => string | null;
  /** The machine check (./toolchain): on in the app, off in tests; installs password-free tools when allowed. */
  machine: { on: boolean; autoInstall: boolean };
}

interface StepDef {
  /** Unique within the phase; defaults to the role. */
  id?: string;
  /** Router role of an agent step; for scripts and merges, only shown. */
  role: string;
  kind?: 'agent' | 'script' | 'merge';
  /** Short title, also the session's task line. */
  title: string;
  /** Shown instead of the role's label where one role has several steps in a phase (the tech lead's notes). */
  label?: string;
  /** Step ids that must be done first. */
  after?: string[];
  /** Files the step must leave behind, relative to the folder it runs in. */
  writes: string[];
  /** Extra output checks (e.g. every screen in screens.json exists). Returns what is wrong. */
  verify?: (dir: string) => string[];
  prompt: (ctx: PromptCtx) => string;
  /** The module lane the step belongs to ('foundation' for the skeleton). */
  module?: string;
  /** Runs in the module's git worktree instead of the app folder. */
  worktree?: boolean;
  /** Shared resources held while it runs; only one step per lock runs at a time (across apps). */
  locks?: string[];
  /** Script steps: what to run. */
  commands?: (ctx: PromptCtx) => Command[];
  /** Script findings are input for a later agent, never a failure. */
  failOk?: boolean;
  /** Agent steps: the router's locked rule holds against the provider of this step's session. */
  differFrom?: string;
  /** Wait until a real Android phone is connected before starting (emulators only with devices.allowEmulator). */
  needsDevice?: boolean;
  /** Agent steps: a reason the agent is not needed (the step counts as done without a session). */
  agentSkip?: (dir: string, ctx: PromptCtx) => string | null;
  /**
   * Agent steps of gated (non-auto) phases: runs once when the step is first seen done. It may send steps back with a
   * note (the tech lead's consistency audit routes blocking issues to the role that owns them).
   */
  onDone?: (dir: string, ctx: PromptCtx) => { redo?: { step: string; note: string }[] } | undefined;
  /** Static phases: the step runs only for stacks where this holds (e.g. the database designer). */
  when?: (stack: AppStack) => boolean;
  /** Static phases: the step is left out of this app's phase (e.g. naming turned off, or no research to name from). */
  off?: (app: { id: string; path: string; setting: <T>(key: string, fallback: T) => T }) => boolean;
  /** Script steps run in-process (no shell, no tokens), e.g. the store rule scan. */
  run?: (dir: string, ctx: PromptCtx) => ScriptResult | Promise<ScriptResult>;
  /** Script steps: a reason to skip instead of running (e.g. Firebase not connected). */
  skip?: (ctx: PromptCtx) => string | null;
  /** Script steps: env var -> keychain secret, injected when every secret is stored. */
  secretsEnv?: Record<string, string>;
  /** Script steps: after a pass. */
  onPass?: (ctx: PromptCtx) => void;
  /** Never served from the step cache (release builds: the artifact must exist). */
  nocache?: boolean;
  /** Runs when you approve the gate, not before it (Firebase distribution, store submission). */
  atGate?: boolean;
}

interface PhaseDef {
  id: PhaseId;
  name: string;
  gate: GateId | null;
  /** Milestone where the phase gets built, when it isn't yet. */
  soon?: string;
  steps: StepDef[];
  /** Steps that depend on the app (per module); used instead of `steps`. */
  build?: (b: { modules: ModuleDef[]; stack: AppStack; lanes: Record<string, Lane>; parallel?: boolean }) => StepDef[];
  /** Failed runs and start errors are retried by themselves; one module's failure doesn't stop the others. */
  auto?: boolean;
  output: string;
}

/** How many times a step that ended without its files (or failed) is re-run by itself before it stops. */
const MAX_REDO = 2;
/** Failed checks or review: strikes 1-2 re-run the developer, strike 3 goes to the debugger, then the lane blocks. */
export const MAX_STRIKES = 3;
/** Merge-fix sessions per module before the module blocks. */
const MAX_MERGE_FIX = 2;
/** Rounds of device-QA bugs sent back to a module. */
const MAX_BUG_ROUNDS = 2;
/** Narrow fix rounds the tech lead may ask for after a review passed (they are not failures, so not strikes). */
export const MAX_POLISH_ROUNDS = 2;

/** Where a gate is reviewed in the app. */
const gateLink = (appId: string, phase: PhaseId): string =>
  phase === 'P2'
    ? `/apps/${appId}/gate/g2`
    : phase === 'P3'
      ? `/apps/${appId}/docs`
      : phase === 'P4'
        ? `/apps/${appId}/design`
        : phase === 'P5'
          ? `/apps/${appId}?gate=g5`
          : phase === 'P6'
            ? `/apps/${appId}/releases`
            : phase === 'P7'
              ? `/apps/${appId}/store`
              : `/apps/${appId}`;

/** What a finished step should have written but didn't (missing, empty, or JSON that doesn't parse). */
export function missingOutputs(appPath: string, writes: string[]): string[] {
  const out: string[] = [];
  for (const w of writes) {
    const abs = join(appPath, w);
    try {
      if (w.endsWith('/')) {
        const files = existsSync(abs) ? readdirSync(abs).filter((f) => f.endsWith('.md') && f !== 'README.md') : [];
        if (!files.length) out.push(`${w} (no files in it)`);
        continue;
      }
      if (!existsSync(abs) || statSync(abs).size === 0) {
        out.push(w);
        continue;
      }
      if (w.endsWith('.json')) JSON.parse(readFileSync(abs, 'utf8'));
    } catch {
      out.push(`${w} (not valid JSON)`);
    }
  }
  return out;
}

/** One designed screen, as listed in docs/06-design/screens.json (the in-app design viewer reads this). */
export interface DesignScreen {
  id: string;
  module: string;
  name: string;
  state: string;
  /** Relative to docs/06-design. */
  file: string;
  width?: number;
  height?: number;
  pencilNode?: string;
  notes?: string;
  acs?: string[];
}

/** Problems with docs/06-design/screens.json: unparsable, entries without required fields, missing PNGs. */
export function screensProblems(dir: string, module?: string): string[] {
  const path = join(dir, 'docs', '06-design', 'screens.json');
  let data: { screens?: unknown };
  try {
    data = JSON.parse(readFileSync(path, 'utf8'));
  } catch {
    return ['docs/06-design/screens.json (missing or not valid JSON)'];
  }
  if (!Array.isArray(data.screens)) return ['docs/06-design/screens.json (no "screens" array)'];
  const out: string[] = [];
  const screens = data.screens as Partial<DesignScreen>[];
  for (const s of screens) {
    if (module && s.module !== module) continue;
    const bad = (['id', 'module', 'name', 'state', 'file'] as const).filter((k) => typeof s[k] !== 'string' || !s[k]);
    if (bad.length) out.push(`screens.json entry ${s.id ?? '?'} (no ${bad.join(', ')})`);
    else if (!existsSync(join(dir, 'docs', '06-design', s.file as string)))
      out.push(`docs/06-design/${s.file} (listed in screens.json, file missing)`);
  }
  if (module && !screens.some((s) => s.module === module))
    out.push(`docs/06-design/screens.json (no screens for module ${module})`);
  return out;
}

/** Open bugs in docs/08-bugs/*.md: front matter `module:` and `status:` (anything but fixed/closed/done). */
export function openBugs(appPath: string): { file: string; module: string | null; title: string }[] {
  const dir = join(appPath, 'docs', '08-bugs');
  if (!existsSync(dir)) return [];
  const out: { file: string; module: string | null; title: string }[] = [];
  for (const f of readdirSync(dir).filter((x) => x.endsWith('.md') && x.toLowerCase() !== 'readme.md')) {
    const text = readOrNull(join(dir, f)) ?? '';
    const fm = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text)?.[1] ?? '';
    const field = (k: string) =>
      new RegExp(`^${k}:\\s*["']?([^"'\\n]*)["']?\\s*$`, 'mi').exec(fm)?.[1]?.trim().toLowerCase() ?? '';
    if (/^(fixed|closed|done|resolved|wontfix|won't fix)$/.test(field('status'))) continue;
    const title = /^#\s+(.+)$/m.exec(text)?.[1]?.trim() ?? f.replace(/\.md$/, '');
    out.push({ file: `docs/08-bugs/${f}`, module: field('module') || null, title });
  }
  return out;
}

const RULES = `Write files only where this task says. Keep claims sourced: every number gets a source URL or the label "estimate". Do not start the app's code. When done, reply with a three-line summary.`;
/** Every visual asset is drawn in Pencil and exported; agents never hand-write SVG or image files. */
export const ART_RULE = `Visual assets (logo, app icon, splash, illustrations, empty-state art, store graphics) come only from the Pencil design, exported as PNG into docs/06-design/assets/ or docs/10-marketing/: use those files. Never hand-write SVG or image files, generate them with scripts, or draw artwork in code (CustomPainter, canvas paths); UI icons come from the stack's icon set (Material Symbols / Cupertino icons). If an asset you need is missing, use a plain placeholder and name the missing asset in your reply.`;
/** The owner tests builds on a real phone: agents never start an emulator (Shipwright waits for the phone). */
export const NO_EMULATOR_RULE =
  "Never start an Android emulator or iOS simulator (no `emulator`, `flutter emulators --launch`, `avdmanager`, `xcrun simctl boot`): the app is tested on the owner's connected phone only. If no phone is connected, stop and say so.";
const BUILD_RULES = `Work only in this folder. Keep secrets out of code and git (read them from env / --dart-define). ${ART_RULE} ${NO_EMULATOR_RULE} When done, reply with a three-line summary.`;

/** The scored feature backlog (feature radar) and the UX research the PRD and architecture are built on. */
export const FEATURES_MD = 'docs/03-features/backlog.md';
export const FEATURES_JSON = 'docs/03-features/backlog.json';
export const UX_RESEARCH = 'docs/03-ux-research.md';
/** Where user reviews of the live app are kept (store exports, support mail, in-app feedback), read by the radar. */
export const FEEDBACK_DIR = 'docs/12-feedback';

/** How the feature radar scores a feature (0-100). The PM builds every feature at or above the bar. */
export const FEATURE_SCORE_TEXT = `score = 0.35 × user need + 0.20 × reach + 0.20 × impact + 0.10 × confidence + 0.15 × ease (each 0-10, × 10).
- user need: how often and how strongly real users ask for it or complain about its absence (store reviews, Reddit, forums, support threads), weighted by recency.
- reach: the share of the target users who would use it in a normal week.
- impact: effect on activation, retention or revenue (and on the store rating).
- confidence: how good the evidence is (10 = many independent sources; 3 = one anecdote; estimates say so).
- ease: 10 = a day of work, 0 = months; the inverse of effort with today's stack.
Tiers: 70+ must (v1), 55-69 should (v1), 40-54 next (v1.1), below 40 later.`;

/** Problems with the feature backlog: missing, unparsable, too thin, or features without evidence or a score. */
export function featureProblems(dir: string): string[] {
  const out: string[] = [];
  if (!existsSync(join(dir, FEATURES_MD))) out.push(`${FEATURES_MD} is missing`);
  let data: { features?: unknown } | null = null;
  try {
    data = JSON.parse(readFileSync(join(dir, FEATURES_JSON), 'utf8'));
  } catch {
    return [...out, `${FEATURES_JSON} (missing or not valid JSON)`];
  }
  const list = Array.isArray(data?.features) ? (data.features as Record<string, unknown>[]) : null;
  if (!list) return [...out, `${FEATURES_JSON} (no "features" array)`];
  if (list.length < 12) out.push(`${FEATURES_JSON} has ${list.length} features; research at least 12`);
  const bad = list.filter(
    (f) =>
      typeof f.score !== 'number' ||
      !f.name ||
      !Array.isArray(f.evidence) ||
      (f.evidence as unknown[]).length === 0 ||
      !['must', 'should', 'next', 'later'].includes(String(f.tier)),
  );
  if (bad.length)
    out.push(
      `${FEATURES_JSON}: ${bad.length} feature(s) without name, numeric score, tier (must/should/next/later) or evidence: ${bad
        .slice(0, 5)
        .map((f) => String(f.name ?? f.id ?? '?'))
        .join(', ')}`,
    );
  return out;
}

/** The bar a modern, polished app meets: design and build both hold to it. */
export const UI_BAR = `Modern UI bar (2026): the app must look and feel like a top-10 app in its category, not a template.
- Hierarchy: one clear hero per screen (the user's content or the main action), large expressive titles, generous whitespace on the 4/8 pt grid, content-first layouts (cards, carousels, full-bleed imagery) over plain lists of buttons.
- Depth and finish: the design-system's elevation, radii and surfaces; subtle gradients or tinted surfaces where the direction calls for them; real imagery or illustrations, never grey placeholders in the shipped app.
- Motion: purposeful transitions between screens (shared-element / container transform for the main flow), animated state changes (progress, success, empty → content), 150-350 ms with standard easing; honour reduced motion.
- Feedback: skeletons (not spinners) while loading, optimistic updates, haptics on key actions, inline validation, pull to refresh where lists change, undo for destructive actions.
- Platform polish: edge-to-edge with correct insets, predictive back on Android, dynamic colour off unless the brand allows, dark mode from the tokens, 48 dp touch targets, dynamic type to 200% without clipping.
- Every state designed and built: default, empty (with an illustration and a next step), loading, error (with retry), offline.`;

/** The parameters a senior architect covers; the architecture is checked against them at the tech-lead review. */
const ARCH_BAR = `Write it the way a senior architect would, covering every one of these with concrete numbers or a decision and its reason:
1. Context and constraints: users, platforms, team size, budget, the owner's decisions; the quality attributes ranked (e.g. privacy > reliability > cost > speed).
2. Non-functional requirements with targets: cold start (e.g. < 2 s on a mid-range Android), frame rate (60 fps, no jank on scroll), API p95 latency, availability/SLO, offline behaviour, app size, battery and data use.
3. Scale and cost: expected users at launch / 6 months / 12 months, requests per user per day, storage growth, the cost per active user per month for every paid service (AI, storage, backend), and what breaks first at 10× load.
4. System design: a component diagram (Mermaid), client layers (presentation, state, domain, data), the backend services and edge functions, third-party services, and data flow for the 3 main flows (sequence diagrams).
5. Data: the model, ownership, retention and deletion, migrations, caching (what, where, TTL, invalidation), sync and conflict rules.
6. API contracts: every endpoint or function with request, response, errors, auth, rate limits and idempotency.
7. Security and privacy: auth, authorisation per table/endpoint, secrets handling, PII inventory, the threat model's top risks and their controls, store data-safety answers.
8. Reliability: error handling and retries with backoff, timeouts, idempotent payments, graceful degradation when a dependency is down, feature flags and remote config, kill switches.
9. Observability: analytics events, crash and performance reporting, structured logs, the dashboards and alerts the owner will look at.
10. Delivery: environments (dev/staging/prod), CI checks, release and rollback, database migration safety, test strategy (unit, widget, integration, device) and coverage targets.
11. Decisions: an ADR table (decision, options considered, why this one, the trade-off accepted) and the top risks with mitigations.`;

const uxResearchStep = (): StepDef => ({
  id: 'ux-research',
  role: 'design-system',
  title: 'Plan · UX research (flows and features of the best apps)',
  // Research skipped for the app (discovery off): the owner chose to plan without it.
  off: (a) => a.setting<boolean>(`app.${a.id}.discovery`, true) === false,
  writes: [UX_RESEARCH],
  verify: (dir) => {
    const p = join(dir, UX_RESEARCH);
    if (!existsSync(p)) return [`${UX_RESEARCH} is missing`];
    const links = new Set(readFileSync(p, 'utf8').match(/https?:\/\/[^\s)>\]]+/g) ?? []);
    return links.size < 8 ? [`${UX_RESEARCH} needs at least 8 reference links (has ${links.size})`] : [];
  },
  prompt: (
    c,
  ) => `You research the user experience of ${c.name} before the product is specified or the architecture is drawn. Read docs/00-intake.md and docs/02-research/verdict.md (the competitors), each if present.

Research with web search and by reading public pages (never sign in, never pay): Mobbin flows, the App Store and Google Play listings and screenshots of the 5-8 leading similar apps, their most helpful 1-3 star and 5 star reviews, YouTube walkthroughs or teardown articles, and recent highly rated Dribbble/Behance work for this category.

Write ${UX_RESEARCH} (front matter status: done, owner: design-system, depends: [00-intake, verdict]):
- ## Competitor teardown: one table per leading app: its key flows step by step (onboarding, core task, result, sharing, history, paywall, settings), the number of taps for the core task, what users love and hate about each step (quote reviews with links).
- ## Feature inventory: a matrix of features × apps (✓ / ✗ / paid), so the gaps are visible.
- ## Screens and navigation: the screen inventory ${c.name} needs for a complete, competitive product, the navigation model (tabs, stacks, sheets) and the core flow in the fewest taps.
- ## Interaction patterns: the onboarding, permission, paywall, progress/waiting, result, empty and error patterns that work best, and why.
- ## What makes it feel modern in 2026: motion, haptics, imagery, personalisation, widgets, sharing; with references.
- ## Accessibility and trust: what the category gets wrong (privacy, dark patterns, billing) and how ${c.name} avoids it.
At least 8 working reference links. Learn patterns only; never copy screens, artwork, names or copy.
${RULES}${retry(c)}`,
});

const featureScoutStep = (when: 'Plan' | 'Grow'): StepDef => ({
  id: when === 'Plan' ? 'feature-radar' : 'feature-radar:grow',
  role: 'feature-scout',
  title:
    when === 'Plan' ? 'Plan · Feature radar (scored by what users need)' : 'Grow · Feature radar from user reviews',
  off: (a) => when === 'Plan' && a.setting<boolean>(`app.${a.id}.discovery`, true) === false,
  writes: [FEATURES_MD, FEATURES_JSON],
  verify: (dir) => featureProblems(dir),
  prompt: (
    c,
  ) => `You are the feature radar for ${c.name}: you find the features its users actually need, and score each by evidence, so the product is complete and competitive rather than basic.
Read docs/00-intake.md, docs/02-research/verdict.md and both analyst files, ${UX_RESEARCH} and ${FEATURES_JSON} from an earlier run (each if present).${
    when === 'Grow'
      ? `
This is a re-run after release: read every file in ${FEEDBACK_DIR}/ (store reviews, support mail, in-app feedback, analytics notes) and the app's own public store listing and reviews if it is live. User reviews of ${c.name} itself weigh more than competitor evidence. Keep each feature's id stable, update its score and evidence, mark built ones status: shipped, and add what users ask for now.`
      : ''
  }

Research (web search and public pages, never sign in or pay):
- 1-3 star and 4-5 star reviews of the 5-8 leading competitors on Google Play and the App Store: what users ask for, what makes them leave, what makes them pay.
- Reddit, forums and Q&A threads where the target users discuss the problem; feature requests and roadmaps the competitors published; what launched recently in the category.
- Trends that change what users expect in 2026 (on-device AI, widgets, sharing, personalisation), only when they fit this app.

Write ${FEATURES_JSON}, valid JSON (no comments):
{"updated": "<ISO date>", "formula": "see ${FEATURES_MD}", "features": [{"id": "F-01", "name": "…", "problem": "the user problem in their words", "evidence": [{"quote": "…", "source": "url", "kind": "review" | "forum" | "competitor" | "trend" | "own-review", "date": "YYYY-MM-DD"}], "competitors": ["apps that have it"], "need": 8, "reach": 7, "impact": 8, "confidence": 7, "ease": 6, "score": 74, "tier": "must" | "should" | "next" | "later", "status": "proposed" | "planned" | "shipped", "notes": "risks, dependencies"}]}
Score every feature with:
${FEATURE_SCORE_TEXT}
Research at least 20 candidate features (at least 12 in the file), including the ones the intake names. Every feature needs at least one evidence item with a working link; no invented quotes.
Write ${FEATURES_MD} (front matter status: done, owner: feature-scout): the formula, a ranked table (rank, feature, score, tier, the strongest evidence), what users need most in one paragraph, and the features you rejected and why.
${RULES}${retry(c)}`,
});

const retry = (c: { comment: string | null; attempt: number }) =>
  c.comment
    ? `\n\nThis is attempt ${c.attempt}. At the gate the owner rejected the last attempt with this comment, which comes first:\n> ${c.comment.replace(/\n/g, '\n> ')}`
    : '';

const analyst = (who: 'A' | 'B', role: string): StepDef => ({
  role,
  title: `Research · Analyst ${who}`,
  writes: [`docs/02-research/${role}.md`],
  prompt: (
    c,
  ) => `You are Analyst ${who} for ${c.name}. Read docs/00-intake.md (the idea and the references to study). Research on your own: do not read the other analyst's file.

Write docs/02-research/${role}.md with front matter (status: done, owner: ${role}) and these sections:
1. Verdict: go, narrow (say the narrower audience) or no-go, with a score out of 10.
2. Scores 0-10 with one-line evidence each: Pain, Frequency, Willingness to pay, Competition (10 = open field), Build size (10 = small).
3. Market size: TAM, SAM, SOM (3 years), each with its basis and sources, or labelled estimate.
4. Competitors: a table of App | Price | Rating | Reviews | Gap from 1-2 star reviews. Include the intake's references.
5. SWOT for this app idea: Strengths, Weaknesses, Opportunities, Threats, 3-5 bullets each, each bullet tied to evidence above.
6. Claims checked: each public claim from the references, marked verified, unverified or contradicted, with the source.
7. Sources: every URL you used.
${RULES}${retry(c)}`,
});

// ---------------------------------------------------------------- P4 Design

const SCREENS_FORMAT = `docs/06-design/screens.json must be valid JSON (no comments, no trailing commas) in exactly this format:
{ "screens": [ { "id": "auth-login--error", "module": "auth", "name": "Login", "state": "error", "file": "screens/auth/login--error.png", "width": 390, "height": 844, "pencilNode": "<node id in app.pen>", "notes": "…", "acs": ["AC-auth-02"] } ], "tokens": "design-system.md", "pen": "app.pen" }
"id", "module", "name", "state" and "file" are required; "file" is relative to docs/06-design; "state" is one of default, empty, loading, error, offline; "width", "height", "pencilNode", "notes" and "acs" are optional.`;

/**
 * The design prompts' first step: work only while Pencil's active document is this app's design file (the document
 * bound to it, see ./pencilguard: a blank document Pencil had open, one you chose, or docs/06-design/app.pen).
 */
const pencilGate = (c: PromptCtx) =>
  `Your design file is ${c.pen}. Before anything else, call get_app_state. If its "Currently active canvas editor" is not that file (compare absolute paths), stop: do not call execute or anything else that changes a document, and reply "BLOCKED: Pencil's active document is <that path>; switch Pencil to ${c.pen} and keep it active." Never write to any other .pen file, and never read or write a .pen file with file tools.`;

/** UI research before the design system: what the best apps of this kind do, a moodboard in Pencil, the direction. */
export const UI_RESEARCH = 'docs/06-design/ui-research.md';
export const UI_MOODBOARD = 'docs/06-design/research/moodboard.png';
export function uiResearchProblems(dir: string): string[] {
  const out: string[] = [];
  const p = join(dir, UI_RESEARCH);
  if (!existsSync(p)) return [`${UI_RESEARCH} is missing`];
  const md = readFileSync(p, 'utf8');
  const links = new Set(md.match(/https?:\/\/[^\s)>\]]+/g) ?? []);
  if (links.size < 6) out.push(`${UI_RESEARCH} needs at least 6 reference links (has ${links.size})`);
  if (!/^\s*(?:\*\*)?Direction(?:\*\*)?\s*[:—-]/im.test(md)) out.push(`${UI_RESEARCH} needs a "Direction:" line`);
  const size = pngSize(join(dir, UI_MOODBOARD));
  if (!size) out.push(`${UI_MOODBOARD} is missing: export the "Research · UI moodboard" frame from Pencil`);
  return out;
}

const uiResearch = (): StepDef => ({
  id: 'design:research',
  role: 'design-system',
  title: 'Design · UI research (Mobbin, Dribbble, similar apps)',
  locks: ['pencil'],
  writes: [UI_RESEARCH, UI_MOODBOARD],
  verify: (dir) => uiResearchProblems(dir),
  prompt: (
    c,
  ) => `You research the UI of ${c.name} before anything is designed. Read docs/00-intake.md, docs/03-prd.md, docs/05-modules/*.md (the screens to design), docs/02-research/verdict.md (competitors) and ${UX_RESEARCH} (the competitor flows already studied: build on it, don't repeat it), each if present.

Research with web search and by reading public pages (about 20 minutes; never sign in, never pay):
1. Mobbin (mobbin.com): the public app pages and flows of the 4-6 apps closest to ${c.name} and of the best apps for each key flow it has (onboarding, paywall, the core task, results, history, settings).
2. Dribbble (dribbble.com/search/<terms>) and Behance: recent, highly liked shots for this category and its key screens; note what makes them look modern.
3. The App Store and Google Play listings of the leading similar apps (their screenshots show the real UI), plus each one's best and worst rated UX points from reviews when easy to find.
Learn patterns only: never copy a screen, a layout one-to-one, artwork, names or copy, and never paste anyone's screenshots or images into the design.

Write ${UI_RESEARCH}:
- First line: "Direction: <one or two sentences: the look and feel you chose and why>".
- ## References: a table with source (Mobbin / Dribbble / Behance / App Store / Google Play), app or shot, link, what to learn from it. At least 8 rows with working links.
- ## Patterns per screen: for each key screen or flow of ${c.name}, the pattern you will use (layout, hierarchy, components, empty/loading states) and which references it comes from.
- ## Visual language: layout grid and density, colour use, typography (characterful display face plus a readable text face, generous sizes: body 16+), imagery and illustration style, corner radius, depth, motion.
- ## Avoid: what the category does badly or what would look dated.

Then show it in Pencil. ${pencilGate(c)} Call read_skill and follow it. Find empty space (FindEmptySpace, padding 200) and add one frame named "Research · UI moodboard" (about 2400×1600) that overlaps nothing; change nothing else in the document. In it, drawn with shapes and text only: the direction as a headline; one card per reference (source, app or shot name, link, the lesson in one line); small wireframe sketches of the 4-6 key patterns you chose; the palette swatches and type samples you propose. Take one screenshot to check it, then export it: Export([frameId], "png", "${c.path}/docs/06-design/research/.export", {scale: 1}), rename the file to ${UI_MOODBOARD} and remove .export.
Only one designer uses Pencil at a time; finish and reply.
${RULES}${retry(c)}`,
});

const designSystem = (): StepDef => ({
  id: 'design-system',
  role: 'design-system',
  title: 'Design · Design system',
  locks: ['pencil'],
  writes: [
    'docs/06-design/brief.md',
    'docs/06-design/design-system.md',
    'docs/06-design/screens.json',
    'docs/06-design/assets.json',
  ],
  verify: (dir) => assetsProblems(dir),
  prompt: (
    c,
  ) => `You are the design-system designer for ${c.name}. Read docs/06-design/ui-research.md first (the UI research and direction: follow its patterns, visual language and avoid list), then docs/03-prd.md, docs/04-architecture.md and docs/05-modules/*.md, and the brand: the app name in docs/00-intake.md, the picked logo docs/10-marketing/logo.png (or logo.svg for older apps) and the palettes and icon brief in docs/10-marketing/names.json (each if present).

Before you draw anything, write docs/06-design/brief.md (front matter status: done, owner: design-system), short:
- Platform guidelines you follow: Material 3 for Android, and the Human Interface Guidelines for iOS when docs/00-intake.md lists iOS: navigation pattern, system bars, touch targets (48 dp / 44 pt minimum), type scale, motion.
- Accessibility: WCAG 2.2 AA contrast for every text/background pair in the palette, dynamic type up to 200%, screen-reader labels, no colour-only meaning.
- Typography (the owner found earlier screens too small and plain): pick a distinctive, modern font pairing from Google Fonts that fits the brand (e.g. a characterful display face for titles such as Bricolage Grotesque, Space Grotesk, Sora, Outfit, Fraunces or Clash-like grotesques, with a highly readable text face such as Inter, Manrope, DM Sans or Plus Jakarta Sans); name both in design-system.md with why. Use a generous mobile type scale at 1x: display 34-40, title 26-30, headline 20-22, body 16-17 (never below 16 for running text), label/button 15-16 semibold, caption 13-14 (the smallest size anywhere is 12, only for legal or tab labels). Line height 1.3-1.5 for body, tight 1.1-1.2 for display; clear weight contrast (700/600 titles, 400-500 body). Check every screen at 1x: text must read comfortably on a 390 pt wide phone.
- Brand: the name, the logo and how it is used (app icon, splash, empty states), the palette you take from names.json and why.
- Architecture fit: the screens per module from docs/05-modules and the states each needs, so the screen designers and developers share one map.
Then design to that brief.
${UI_BAR}

Design only in the Pencil app, through the Pencil MCP tools. ${pencilGate(c)} Then call read_skill to load Pencil's own guidance and .pen schema, and follow it; build with execute. Build the design system in that document first: colour, type scale, spacing, radius and elevation tokens, light and dark, and the shared components every screen uses (buttons, text fields, app bar, cards, list rows, sheets, and the empty, loading, error and offline views).

Then draw the app's brand assets in the same document, in a frame named "Brand · App assets" placed in empty space (FindEmptySpace, padding 200) so it overlaps nothing already there, built from the picked logo:
- "App icon": 1024×1024, the full-bleed square icon (no transparency, no rounded corners: the stores mask it).
- "App icon · foreground": 1024×1024, transparent background, the mark inside the central 66% (Android adaptive icon safe zone).
- "Splash": 1024×1024, transparent, the mark only.
- Any illustration the screens need (empty states, onboarding): one frame each, drawn with shapes or Generate("svg"/"ai") inside the frame.
Export each of these frames through Pencil's Export as PNG at scale 1 into docs/06-design/assets/.export/, then rename each <nodeId>.png to docs/06-design/assets/<kebab-name>.png (app-icon.png, app-icon-foreground.png, splash.png, …). Never write or edit image or SVG files yourself.

Write:
- docs/06-design/assets.json: {"assets": [{"file": "assets/<name>.png", "name": "<frame name>", "pencilNode": "<frame id>", "use": "where the app uses it"}]} (paths relative to docs/06-design).
- docs/06-design/design-system.md (front matter status: done, owner: design-system): every token with its value, every component with when to use it.
- docs/06-design/screens.json as {"screens": [], "tokens": "design-system.md", "pen": "<your design file path>"}: the screen designers add the screens.
${SCREENS_FORMAT}
Only one designer uses Pencil at a time; finish and reply so the screen designers can start.
${RULES}${retry(c)}`,
});

const screensStep = (m: ModuleDef): StepDef => ({
  id: `screens:${m.id}`,
  role: 'screens',
  module: m.id,
  title: `Design · Screens · ${m.id}`,
  after: ['design-system'],
  locks: ['pencil'],
  writes: ['docs/06-design/screens.json'],
  verify: (dir) => screensProblems(dir, m.id),
  prompt: (
    c,
  ) => `You design the screens of module ${m.id} for ${c.name}. Read ${m.file} (its Screens and Acceptance criteria), docs/03-prd.md, docs/06-design/ui-research.md (the patterns to use for these screens) and docs/06-design/design-system.md.

Design only in the Pencil app, through the Pencil MCP tools. ${pencilGate(c)} Then call read_skill to load Pencil's own guidance and .pen schema, and follow it; build with execute. Add this module's screens to that document, built from the design-system components.
Make one frame per screen state, for every state that applies: default, empty, loading, error and offline. Name each frame \`${m.id}/<screen>--<state>\` (lowercase, words joined with dashes, e.g. ${m.id}/login--error; the default state too: ${m.id}/login--default).
Use the fonts and type scale from design-system.md exactly: body text 16 or larger, nothing below 12, titles bold and large; screens must look modern and polished, not tiny or plain.
${UI_BAR}
Annotate each default frame with its motion (which element animates, how, duration) in a note beside it, so the developer builds it.
Any illustration or image a screen needs is drawn in Pencil too (shapes, or Generate("svg"/"ai") inside a frame), exported as PNG into docs/06-design/assets/ and added to docs/06-design/assets.json (keep the other entries). Never write SVG or image files yourself.
Export each frame as a PNG through Pencil: docs/06-design/screens/${m.id}/<screen>.png for the default state, docs/06-design/screens/${m.id}/<screen>--<state>.png for the others.
Then add one entry per exported PNG to docs/06-design/screens.json. Keep the entries other modules wrote; replace only those with "module": "${m.id}". Put the frame's id in the design file in "pencilNode" and the acceptance criteria each screen covers in "acs".
${SCREENS_FORMAT}
Only one designer uses Pencil at a time; others wait for you, so finish and reply.
${RULES}${retry(c)}`,
});

const designReview = (modules: ModuleDef[]): StepDef => ({
  id: 'design-review',
  role: 'qa-flow',
  title: 'Design · QA review',
  after: modules.length ? modules.map((m) => `screens:${m.id}`) : ['design-system'],
  writes: ['docs/06-design/review.md'],
  verify: (dir) => screensProblems(dir),
  prompt: (
    c,
  ) => `You are the QA reviewer of ${c.name}'s design. Read docs/03-prd.md, docs/05-modules/*.md, docs/06-design/design-system.md and docs/06-design/screens.json, and look at every PNG it lists.

Check: every screen and state named in the module contracts exists; every acceptance criterion is covered by at least one screen ("acs"); screens that load data have empty, loading, error and offline states; text is readable (contrast, size); touch targets are at least 44 pt; the design system is followed.
Write docs/06-design/review.md (front matter status: done, owner: qa-flow) with a table Screen | Issue | Severity | Suggestion, and one line per module: ready, or needs work and why. Do not edit the design.
${RULES}${retry(c)}`,
});

// ---------------------------------------------------------------- P5 Build

const flutterOf = (s: AppStack) => s.mobile === 'flutter';

/** The app's state-management choice, stated in every planning and build prompt so team skills can't override it. */
export const stateNote = (s: AppStack): string =>
  s.mobile === 'react-native'
    ? 'React Native stack (fixed for this app): the app is created and grown with Ignite CLI on Expo. The foundation scaffolds it with `npx ignite-cli@latest new <AppName>` (check `npx ignite-cli@latest new --help` for the current non-interactive flags and keep Expo); later screens, components and models are added with Ignite generators (`npx ignite-cli generate screen|component|model …`) and follow the structure and state management Ignite set up. Use Expo modules and EAS for native features and builds, not bare React Native CLI. Follow the Expo and React Native skills installed for this task.'
    : s.mobile !== 'flutter'
      ? ''
      : s.flutterState === 'wmt-bloc'
        ? 'State management (fixed for this app): the team stack, an RxDart BLoC per screen and Redux for app-wide state, as the team skills describe.'
        : 'State management (fixed for this app): Riverpod v3 with code generation (riverpod_annotation + riverpod_generator, @riverpod providers) and go_router. Do not use BLoC, Redux, RxDart or the provider package, even where team skills or other instructions suggest them.';

const foundationStep = (stack: AppStack, lane: Lane | undefined): StepDef => {
  const role = lane?.debugger ? 'debugger' : 'architect';
  return {
    id: 'foundation',
    role,
    module: 'foundation',
    title: lane?.debugger ? 'Build · Foundation (debugger)' : 'Build · Foundation',
    writes: flutterOf(stack) ? ['pubspec.yaml', 'lib/main.dart'] : [],
    prompt: (
      c,
    ) => `You are the lead developer for ${c.name}. Read docs/00-intake.md, docs/03-prd.md, docs/04-architecture.md, docs/05-modules/*.md and docs/06-design/design-system.md.
${stateNote(c.stack)}

Create the project skeleton every module builds on, as docs/04-architecture.md describes, in this folder (keep docs/ as it is):
${
  flutterOf(c.stack)
    ? `- If there is no pubspec.yaml, run \`flutter create --org <reverse domain> --project-name <snake_case_name> --platforms android,ios .\` here.
- Dependencies: ${c.stack.flutterState === 'wmt-bloc' ? 'rxdart and redux as the team skills describe' : 'flutter_riverpod and riverpod_annotation (Riverpod v3 with code generation; dev: riverpod_generator, build_runner, custom_lint, riverpod_lint)'}, go_router, and the backend client the architecture names.
- lib/: main.dart with a ProviderScope, a go_router router with one placeholder route per module, the theme from the design-system tokens, core/ (config read from --dart-define, never hard-coded keys) and one folder per module under lib/features/<module>/.
- One smoke widget test in test/ that pumps the app.`
    : '- The app entry, navigation, theme from the design-system tokens, config from the environment, and one folder per module.'
}
Run the checks (${c.checks}) and fix what fails. Do not build module features.
${BUILD_RULES}${retry(c)}`,
  };
};

/**
 * Modules build in parallel once the tech lead's interfaces are frozen: a developer codes against the frozen
 * interfaces of the modules it uses instead of waiting for them to merge. Its checks, review and merge still wait
 * for those modules, after syncing the worktree with the main branch. Off with setting pipeline.parallelModules.
 */
let parallelSetting: () => boolean = () => true;
const parallelModules = (appPath: string) => parallelSetting() && existsSync(join(appPath, INTERFACES_MD));

const laneSteps = (m: ModuleDef, lane: Lane | undefined, parallel = false): StepDef[] => {
  // The admin panel (docs/05-modules/admin.md, generated at P3) is a web app: the web developer builds it.
  const devRole = lane?.debugger ? 'debugger' : m.id === 'admin' ? 'web-dev' : 'mobile-dev';
  const deps = m.depends.length ? m.depends.join(', ') : 'none';
  return [
    {
      id: `dev:${m.id}`,
      role: devRole,
      module: m.id,
      worktree: true,
      title: lane?.debugger ? `Build · Debug · ${m.id}` : `Build · Develop · ${m.id}`,
      after: [
        'check:foundation',
        'freeze',
        ...(parallel ? [] : m.depends.map((d) => `merge:${d}`)),
        ...(lane?.lead ? [`lead:${m.id}`] : []),
      ],
      writes: [],
      prompt: (c) =>
        lane?.debugger
          ? `You are the debugger for module ${m.id} of ${c.name}. You work in a git worktree on branch module/${m.id}. The developer's fixes failed three times; all three failures follow. Find the root cause, not the symptom, fix it here, and run the checks (${c.checks}) until they pass. Read ${m.file} and docs/04-architecture.md for what the module must do, and docs/06-design/design-system.md with the PNGs under docs/06-design/screens/${m.id}/ for how it must look: a fix never makes a screen differ from its design.
${BUILD_RULES}`
          : `You are the developer of module ${m.id} for ${c.name}. You work in a git worktree of the app on branch module/${m.id}; stay in this folder.
${m.id === 'admin' ? 'This module is the web admin panel in admin/ (its own web project, as the contract says), not the mobile app: build it with the stack the contract names, and add its migration or admin routes to the backend.' : stateNote(c.stack)}

Read ${m.file} (your contract: scope, screens, acceptance criteria, the files you own), docs/04-architecture.md, docs/06-design/design-system.md and this module's entries in docs/06-design/screens.json (the PNGs are under docs/06-design/screens/${m.id}/). ${parallel && m.depends.length ? `Modules you build on: ${deps}. Those not merged yet are being built at the same time: code against their frozen interfaces in ${INTERFACES_MD} (exact names and signatures), and never create, stub or edit their files. A check that fails only because such a module is not merged yet is expected: say which in your reply; it is checked again once they merge.` : `Modules already merged that you build on: ${deps}.`}
Build the module's screens, state, data access and routes to match the design and every acceptance criterion. When the module has several independent screens or parts and you can start sub-agents, give each one a part with its own files (its screen, its widgets, its golden test) and run them at the same time; you own the shared pieces (state, routes, data access), integrate their work and run the checks yourself.
Design fidelity: open and look at every PNG of this module before you write its screen, and build it to match: the same layout and hierarchy, spacing, type styles, colours, radii, imagery, icons and copy, using the theme tokens (never ad-hoc colours or sizes). Ship the design's images and illustrations from docs/06-design/assets/ as app assets. Then render each screen in a golden test (test/goldens/${m.id}/<screen>.png, with the app theme and the real fonts loaded) and compare it with its PNG side by side; fix every visible difference before you reply.
${UI_BAR} Keep to the files the contract gives you; touch shared files (router, theme) only to register this module. If a bug file in docs/08-bugs/ is named below, fix it and set its front matter status: fixed.
If ${ANALYTICS_MD} lists events for module ${m.id}, log them exactly as it says (names and properties, no personal data); read config keys and feature flags the contract declares from the app's config, never hard-coded.
Before you reply run the checks (${c.checks}) and fix what fails.
${BUILD_RULES}${retry(c)}`,
    },
    {
      id: `tests:${m.id}`,
      role: 'qa-tests',
      module: m.id,
      worktree: true,
      differFrom: `dev:${m.id}`,
      title: `Build · Tests · ${m.id}`,
      after: [`dev:${m.id}`],
      writes: [],
      prompt: (
        c,
      ) => `You write the tests for module ${m.id} of ${c.name}, in a git worktree on branch module/${m.id}. A different model wrote the code: test the contract, not the code.

Read ${m.file} (acceptance criteria AC-${m.id}-NN) and the module's code. Write unit tests for the logic and providers and widget tests for each screen and state, one group per acceptance criterion named with its AC id${flutterOf(c.stack) ? `, under test/features/${m.id}/` : ''}. Run them. If a test fails because the code is wrong, keep the failing test and list it in docs/07-tests/${m.id}-failing.md; do not change the module's code.
${BUILD_RULES}`,
    },
    {
      id: `check:${m.id}`,
      role: 'devops',
      kind: 'script',
      module: m.id,
      worktree: true,
      title: `Build · Checks · ${m.id}`,
      // In parallel mode the checks wait for the modules this one uses (synced with the main branch first).
      after: [`dev:${m.id}`, `tests:${m.id}`, ...(parallel ? m.depends.map((d) => `merge:${d}`) : [])],
      writes: [],
      prompt: () => '',
    },
    {
      id: `review:${m.id}`,
      role: 'reviewer',
      module: m.id,
      worktree: true,
      title: `Build · Review · ${m.id}`,
      after: [`check:${m.id}`],
      writes: [`docs/08-reviews/${m.id}.md`, `docs/08-reviews/${m.id}.json`],
      prompt: (
        c,
      ) => `You review module ${m.id} of ${c.name} before it is merged. In this worktree (branch module/${m.id}) run \`git diff ${c.main}...HEAD\` and read ${m.file}.

Check: the acceptance criteria are met, docs/04-architecture.md is followed (state, routes, data access), no secrets or keys in code, errors and empty, loading and offline states are handled, and the tests cover the criteria.
Check the look too: for each screen of the module, open its design PNG under docs/06-design/screens/${m.id}/ and the developer's golden under test/goldens/${m.id}/ (render it with \`flutter test --update-goldens test/goldens/${m.id}\` if missing) and compare them. A screen whose layout, hierarchy, type, colours, imagery or states clearly differ from the design, or that looks plain or unfinished next to it, is a high-severity issue with the exact differences in "fix".
Write docs/08-reviews/${m.id}.md (front matter status: done, owner: reviewer) and docs/08-reviews/${m.id}.json, valid JSON:
{"verdict": "pass" | "changes", "issues": [{"file": "lib/…", "line": 12, "severity": "high" | "medium" | "low", "issue": "…", "fix": "…"}]}
Use "changes" only for what must be fixed before merging (a broken criterion, a crash, a security hole, an architecture breach); list the rest under "pass". When something is not the module's call (it needs a change to a frozen interface in ${INTERFACES_MD}, another module, or the architecture), add "escalate": [{"issue": "…", "why": "…"}]: the tech lead decides it before the merge. Do not edit code.
${BUILD_RULES}`,
    },
    {
      id: `merge:${m.id}`,
      role: 'devops',
      kind: 'merge',
      module: m.id,
      title: `Build · Merge · ${m.id}`,
      after: [`check:${m.id}`, `review:${m.id}`, ...(lane?.lead ? [`lead:${m.id}`] : [])],
      writes: [],
      prompt: () => '',
    },
  ];
};

/** What the tech lead decides for a module: after three strikes, or on a review's escalation. */
export type LeadChoice = 'retry' | 'reassign' | 'accept' | 'escalate';
export interface LeadDecision {
  module: string;
  kind: 'strikes' | 'escalation';
  decision: LeadChoice;
  guidance: string;
  model: string | null;
  at: string;
}

/** Where the tech lead writes a decision, relative to the app. */
export const leadFile = (m: string, round: number) => `docs/08-reviews/${m}.lead-${round}.json`;

/** Reads a decision; anything missing or unreadable counts as "retry" (the debugger takes over, as before). */
export function readLeadDecision(dir: string, m: string, round: number): Omit<LeadDecision, 'module' | 'kind' | 'at'> {
  try {
    const j = JSON.parse(readFileSync(join(dir, leadFile(m, round)), 'utf8')) as Record<string, unknown>;
    const d = String(j.decision ?? '').toLowerCase();
    return {
      decision: (['retry', 'reassign', 'accept', 'escalate'].includes(d) ? d : 'retry') as LeadChoice,
      guidance: String(j.guidance ?? ''),
      model: typeof j.model === 'string' && j.model ? j.model : null,
    };
  } catch {
    return { decision: 'retry', guidance: '', model: null };
  }
}

/** The tech lead's call on a module: shown only while a decision is pending (see Lane.lead). */
const leadStep = (m: string, lane: Lane): StepDef => {
  const pending = lane.lead as NonNullable<Lane['lead']>;
  const file = leadFile(m, pending.round);
  return {
    id: `lead:${m}`,
    role: 'tech-lead',
    module: m,
    title: `Build · Tech lead decides · ${m}`,
    writes: [],
    prompt: (c) =>
      pending.kind === 'strikes'
        ? `You are the tech lead for ${c.name}. Module ${m} failed its checks or review ${MAX_STRIKES} times; the failures follow, oldest first. Read docs/05-modules/${m}.md, ${INTERFACES_MD} and ${SYSTEM_DESIGN_MD}. Do not edit code.

Decide one:
- "retry": the debugger takes the module with your guidance (the root cause you suspect and where to look).
- "reassign": the debugger runs on another model (name it in "model", e.g. "opus" or "gpt-6.2-astra") because this one keeps making the same mistake.
- "escalate": a person must decide (a product or interface question no agent should settle); say exactly what to ask.
Write ${file}, valid JSON: {"decision": "retry" | "reassign" | "escalate", "guidance": "…", "model": null | "…"}

${pending.text}`
        : `You are the tech lead for ${c.name}. The review of module ${m} escalated issues that are not the module's call. Read docs/05-modules/${m}.md, ${INTERFACES_MD}, ${SYSTEM_DESIGN_MD} and the review (docs/08-reviews/${m}.md in the module's worktree .shipwright/worktrees/${m}). Do not edit code.

Decide one:
- "accept": the module goes on as it is (say why in "guidance"; record any interface change you allow in ${INTERFACES_MD}).
- "retry": the developer changes the module with your guidance.
- "reassign": the developer runs again on another model (name it in "model").
- "escalate": a person must decide; say exactly what to ask.
Write ${file}, valid JSON: {"decision": "accept" | "retry" | "reassign" | "escalate", "guidance": "…", "model": null | "…"}

${pending.text}`,
  };
};

/**
 * P5, before any lane starts: freezes the module DAG and the interfaces the tech lead wrote at P3 (no tokens). Lanes
 * build against docs/04-architecture/interfaces.md; changing it needs the tech lead (a review escalation).
 */
const freezeStep = (): StepDef => ({
  id: 'freeze',
  role: 'tech-lead',
  label: 'Tech lead: interface freeze',
  kind: 'script',
  title: 'Build · Tech lead: module DAG and interface freeze (no tokens)',
  writes: [],
  prompt: () => '',
  run: (dir) => {
    const t0 = Date.now();
    const r = writeInterfaceFreeze(dir);
    return { status: 'passed', reason: r.summary, output: r.summary, log: INTERFACES_MD, ms: Date.now() - t0 };
  },
});

/**
 * Plan and Build, first: the machine check (no tokens). Checks the toolchain this stack needs, installs what needs no
 * password, and writes docs/12-dependencies.md with the app's packages and what was added since the last check.
 * It never blocks the phase: nothing depends on it.
 */
const machineStep = (phase: 'Plan' | 'Build'): StepDef => ({
  id: 'machine',
  role: 'devops',
  label: 'Machine check',
  kind: 'script',
  title: `${phase} · Machine check: toolchain and dependencies (no tokens)`,
  writes: [],
  prompt: () => '',
  run: async (dir, c) => {
    const t0 = Date.now();
    if (!c.machine.on) return { status: 'skipped', reason: 'machine check is off here', output: '', log: '', ms: 0 };
    const r = await machineCheck(dir, {
      name: c.name,
      stack: c.stack,
      install: c.machine.autoInstall,
      runner: realRunner(c.bin),
    });
    const missing = r.tools.filter((t) => t.state === 'missing');
    const inst = r.tools.filter((t) => t.state === 'installed');
    const pk = r.packages.deps.length + r.packages.devDeps.length;
    const summary = `${r.tools.length - missing.length}/${r.tools.length} tools ready${inst.length ? `, installed ${inst.map((t) => t.name).join(', ')}` : ''}${missing.length ? `; missing ${missing.map((t) => t.name).join(', ')}` : ''} · ${pk} packages${r.added.length ? ` (+${r.added.length} since last check)` : ''}`;
    return { status: 'passed', reason: summary, output: summary, log: DEPENDENCIES_MD, ms: Date.now() - t0 };
  },
});

/** Module layers in DAG order (each layer depends only on earlier ones); a cycle ends up in one last layer. */
export function moduleLayers(modules: { id: string; depends: string[] }[]): string[][] {
  const ids = new Set(modules.map((m) => m.id));
  const done = new Set<string>();
  const layers: string[][] = [];
  let left = [...modules];
  while (left.length) {
    const ready = left.filter((m) => m.depends.every((d) => done.has(d) || !ids.has(d)));
    const layer = (ready.length ? ready : left).map((m) => m.id);
    layers.push(layer);
    for (const id of layer) done.add(id);
    left = left.filter((m) => !layer.includes(m.id));
  }
  return layers;
}

/** The body under the first Markdown heading whose text matches, up to the next heading of the same or a higher level. */
export function sectionUnder(md: string, title: RegExp): string {
  const lines = md.split('\n');
  const start = lines.findIndex((l) => /^#+\s/.test(l) && title.test(l.replace(/^#+\s*/, '')));
  if (start < 0) return '';
  const level = (lines[start]?.match(/^#+/)?.[0] ?? '#').length;
  const end = lines.findIndex((l, i) => i > start && /^#+\s/.test(l) && (l.match(/^#+/)?.[0].length ?? 9) <= level);
  return lines
    .slice(start + 1, end < 0 ? undefined : end)
    .join('\n')
    .trim();
}

/** Writes docs/04-architecture/interfaces.md from the module contracts and the system design's interface section. */
export function writeInterfaceFreeze(dir: string): { summary: string; cycles: boolean } {
  const modules = readModules(dir);
  const layers = moduleLayers(modules);
  const cycles = layers.some((l) => modules.some((m) => l.includes(m.id) && m.depends.some((d) => l.includes(d))));
  let design = '';
  try {
    design = readFileSync(join(dir, SYSTEM_DESIGN_MD), 'utf8');
  } catch {
    /* no system design: the DAG alone */
  }
  const iface = sectionUnder(design, /^\d*\.?\s*Interfaces/i);
  const text = [
    '---',
    'status: frozen',
    'owner: tech-lead',
    `frozenAt: ${new Date().toISOString()}`,
    '---',
    '# Interface freeze',
    '',
    "Module lanes build against this file. A change to it is the tech lead's call: reviewers escalate, they never edit it.",
    '',
    '## Module DAG',
    '',
    ...layers.map((l, i) => `${i + 1}. ${l.join(', ')}`),
    ...(cycles ? ['', 'Warning: the last layer has a dependency cycle; those modules start together.'] : []),
    '',
    '## Interfaces',
    '',
    iface || `No interface section in ${SYSTEM_DESIGN_MD}: each module's contract in docs/05-modules is its interface.`,
    '',
  ].join('\n');
  mkdirSync(join(dir, 'docs', '04-architecture'), { recursive: true });
  writeFileSync(join(dir, INTERFACES_MD), text);
  return {
    summary: `${modules.length} module${modules.length === 1 ? '' : 's'} in ${layers.length} layer${layers.length === 1 ? '' : 's'}${iface ? ', interfaces frozen' : ', contracts as interfaces'}${cycles ? ' (cycle!)' : ''}`,
    cycles,
  };
}

export const NATIVE_AUDIT = 'docs/11-technical/native-audit.md';

/** What the native audit must show: both platforms covered (or said absent), and where each rule came from. */
export function nativeProblems(dir: string): string[] {
  const t = readOrNull(join(dir, NATIVE_AUDIT));
  if (!t) return [`${NATIVE_AUDIT} is missing`];
  const out: string[] = [];
  if (!/^#+\s*Android/im.test(t)) out.push(`${NATIVE_AUDIT} has no "Android" section`);
  if (!/^#+\s*iOS/im.test(t)) out.push(`${NATIVE_AUDIT} has no "iOS" section`);
  if (!/https?:\/\//.test(t)) out.push(`${NATIVE_AUDIT} cites no source for the store rules it checked`);
  return out;
}

/**
 * The native platform engineer, after every module is merged: Android and iOS checked against the store rules in
 * force now (looked up, not remembered), fixed in the native files where that is safe, the rest asked or listed.
 */
const nativeStep = (after: string[]): StepDef => ({
  id: 'native',
  role: 'native-dev',
  title: 'Build · Native platforms · Android and iOS',
  after,
  writes: [NATIVE_AUDIT],
  verify: (dir) => nativeProblems(dir),
  agentSkip: (dir) =>
    existsSync(join(dir, 'android')) || existsSync(join(dir, 'ios'))
      ? null
      : 'no android/ or ios/ folder: a web or backend-only app has no native layer',
  prompt: (
    c,
  ) => `You are the native platform engineer for ${c.name}. Every module is merged in this folder. Your job is the Android and iOS native layers: make them meet the Google Play and App Store rules in force today, and fix them natively where needed.

1. Research first (web search; the rules change every year, do not rely on memory). Find the current: Google Play target API level requirement and its deadline; Android 16 KB memory page-size requirement; Play photo and video permissions policy; Play Billing Library minimum version (if the app sells anything); App Store minimum Xcode/SDK for uploads; Apple privacy manifest (PrivacyInfo.xcprivacy) and required-reason API rules; App Review guidelines 4.8 (Sign in with Apple), 5.1.1(v) (account deletion) and App Tracking Transparency. Note each source URL.
2. Android (android/): compileSdk and targetSdk meet the requirement, minSdk sensible for the plugins; Gradle, AGP and Kotlin versions compatible with each other and with the plugins; 16 KB page-size alignment for native libraries (AGP and NDK versions that do it); applicationId and namespace; only the permissions the app uses, runtime ones asked in context (POST_NOTIFICATIONS, camera, media), the photo picker instead of broad media access where the policy says so; android:exported on every component with an intent filter; edge-to-edge and predictive back on the target SDK; no cleartext traffic (network security config); R8/ProGuard keep rules for the plugins that need them; release signing read from key.properties or env, never committed; backup and data extraction rules; adaptive and monochrome launcher icon; the Android 12+ splash screen.
3. iOS (ios/): deployment target that every plugin supports; an honest usage-description string in Info.plist for every permission the code asks for (camera, photos, location, tracking…); PrivacyInfo.xcprivacy with the required-reason APIs and collected data types the app and its SDKs use; App Transport Security without blanket exceptions; capabilities and entitlements that match what the app uses (push, associated domains, in-app purchase, Sign in with Apple); only the background modes it uses; ITSAppUsesNonExemptEncryption set; app icons with no alpha channel; the Podfile platform matching the deployment target.
4. Fix in the native files (and the plugin or build config they come from) what is clearly wrong and safe to change. Keep the app building: run \`flutter analyze\` (or the stack's check) and, when the Android toolchain is here, \`flutter build apk --debug\`; on Linux you cannot build iOS, so check the plist files parse (plutil or a plist parser) and say so. Anything only the owner can decide or give (a bundle id, a signing key, a product choice) goes through ask_user, never guessed.
5. Write ${NATIVE_AUDIT} (front matter status: done, owner: native-dev): an "Android" and an "iOS" section, each a table of checks with Result (OK / Fixed / Needs owner / Not used), what you changed (file) and the rule's source URL; then "Sources" with every URL you used. Commit-ready: no secrets in any file.
${BUILD_RULES}`,
});

const postBuild = (modules: ModuleDef[]): StepDef[] => {
  const built = modules.length ? modules.map((m) => `merge:${m.id}`) : ['check:foundation'];
  const scan = (id: 'secrets' | 'deps'): StepDef => ({
    id: `scan:${id}`,
    role: 'security',
    kind: 'script',
    failOk: true,
    title: `Build · Scan · ${id === 'secrets' ? 'secrets (gitleaks)' : 'dependencies (osv-scanner)'}`,
    after: built,
    writes: [],
    commands: () => SCANS[id],
    prompt: () => '',
  });
  return [
    nativeStep(built),
    scan('secrets'),
    scan('deps'),
    {
      id: 'security',
      role: 'security',
      title: 'Build · Security review',
      after: ['scan:secrets', 'scan:deps'],
      writes: ['docs/09-security.md'],
      prompt: (
        c,
      ) => `You are the security reviewer for ${c.name}. All modules are merged in this folder. Read docs/04-architecture.md, docs/09-threat-model.md (if present: check every item of its "Must hold before release" list) and the code.

Check: secrets or keys in code, config or git history (gitleaks output, if it ran: .shipwright/logs/scan_secrets.log); backend access rules (Supabase RLS on every table, or Firebase rules); auth and session handling; dependency vulnerabilities (osv-scanner output, if it ran: .shipwright/logs/scan_deps.log); insecure local storage; personal data in logs or analytics.
Write docs/09-security.md (front matter status: done, owner: security) with findings High / Medium / Low, each with file, risk and fix. For every High finding that belongs to a module, also write a bug file docs/08-bugs/<module>-security-<n>.md with front matter (status: open, module: <module id from docs/05-modules>, severity: high) and sections Steps, Expected, Actual, Evidence. Do not fix code.
${BUILD_RULES}`,
    },
    {
      // Zero-token device QA: the saved flows (docs/07-tests/flows) replay in-process before any agent wakes.
      id: 'device:flows',
      role: 'qa-device',
      kind: 'script',
      failOk: true,
      needsDevice: true,
      locks: ['device'],
      title: 'Build · Device QA · saved flows',
      // Device QA tests the build with its native fixes in.
      after: [...built, 'native'],
      writes: [],
      prompt: () => '',
      run: async (dir, c) => {
        const t0 = Date.now();
        const r = await runSavedFlows(dir, { source: 'pipeline', device: c.device() });
        const log = '.shipwright/logs/device_flows.log';
        mkdirSync(join(dir, '.shipwright', 'logs'), { recursive: true });
        writeFileSync(join(dir, log), `${r.report}\n`);
        const s = r.summary;
        return {
          status: s.flows ? 'passed' : 'skipped',
          reason: s.flows
            ? `${s.passed}/${s.flows} flows passed${s.uncovered.length ? ` · ${s.uncovered.length} ACs without a flow` : ''}`
            : 'no saved flows yet: the device QA agent writes them',
          output: r.report.slice(-4000),
          log,
          ms: Date.now() - t0,
        };
      },
    },
    {
      id: 'qa-device',
      role: 'qa-device',
      title: 'Build · Device QA',
      after: ['device:flows'],
      needsDevice: true,
      locks: ['device'],
      // Woken only for new or failed flows: when every saved flow passed and every AC has one, it is done.
      agentSkip: deviceAgentSkip,
      writes: ['docs/07-tests/device-run.md'],
      prompt: (
        c,
      ) => `You are the device QA for ${c.name}. The app is built: every module is merged in this folder. Use the \`device\` MCP tools and follow the sw-device-qa skill. Build the app if there is no current APK${flutterOf(c.stack) ? ' (`flutter build apk --debug`)' : ''}, install it with install_app, and cover every acceptance criterion in docs/05-modules/*.md (and docs/07-tests/ if present), including empty, error and offline states.

${flowsBrief(c.path)}

For each AC without a flow: explore it once, save_flow a flow with \`ac: [AC-…]\` and stable selectors, run_flow it. For each failed flow: decide product bug (report_bug, keep the flow) or flow fault (fix it with save_flow, run_flow again).
Write docs/07-tests/device-run.md (front matter status: done, owner: qa-device): a table AC id | Steps | Result (pass, fail or blocked) | Evidence (flow file or screenshot path).
For every failure report_bug writes docs/08-bugs/<module>-<short-name>.md (front matter status: open, module, severity, ac; sections Steps, Expected, Actual, Evidence). Do not fix code.
${BUILD_RULES}`,
    },
  ];
};

/** P3: the database designer turns the architecture's data model into a schema, access rules and a migrations plan. */
const dbDesignStep = (): StepDef => ({
  role: 'db-designer',
  title: 'Plan · Database design',
  after: ['architect'],
  when: (s) => DB_BACKENDS.includes(s.backend as string),
  writes: ['docs/04-database.md'],
  prompt: (c) => {
    const supa = c.stack.backend === 'supabase';
    return `You are the database designer for ${c.name} (backend: ${c.stack.backend}). Read docs/03-prd.md and the data model in docs/04-architecture.md.

Write docs/04-database.md (front matter status: done, owner: db-designer, depends: [03-prd, 04-architecture]) with:
- Schema: every table with columns, types, nullability, defaults, keys and foreign keys (a Mermaid erDiagram plus one table per entity).
- Access rules: ${supa ? 'Row Level Security on every table (enable RLS, one policy per operation, using auth.uid(); no table left without policies; storage bucket policies too)' : 'who may read and write each table, enforced in the API layer (middleware or policies), never only in the client'}.
- Indexes: one line per index with the query it serves (foreign keys, filters and sorts the screens use); nothing speculative.
- Migrations plan: ordered list of migrations (${supa ? 'supabase/migrations/<timestamp>_<name>.sql' : 'the framework migration files'}) with what each creates, and how to roll back.
- Seed data and test fixtures the modules need.
Do not write migration files or app code yet; the build writes them from this plan. If docs/04-architecture.md disagrees, say so in a "Changes to the architecture" section instead of editing it.
${RULES}${retry(c)}`;
  },
});

/** P3: a threat model before any code, so the build and the security review check against it. */
const threatModelStep = (): StepDef => ({
  id: 'threat-model',
  role: 'security',
  title: 'Plan · Threat model',
  after: ['architect'],
  writes: ['docs/09-threat-model.md'],
  prompt: (
    c,
  ) => `You are the security reviewer for ${c.name}, before any code exists. Read docs/03-prd.md and docs/04-architecture.md (and docs/04-database.md if present).

Write docs/09-threat-model.md (front matter status: done, owner: security, depends: [03-prd, 04-architecture]):
- Assets and trust boundaries (device, backend, third-party services).
- STRIDE threats per boundary, each with likelihood, impact and the control that stops it.
- Data access: ${c.stack.backend === 'supabase' ? 'check that every table in the data model has RLS planned, with policies that use auth.uid(); list any table without one as High' : 'check that every table and endpoint has an access rule enforced on the server; list any without one as High'}.
- Secrets: where each key named in "Required before Build" lives (never in the client bundle or git), and the scans the build runs (gitleaks for secrets, osv-scanner for dependencies).
- A "Must hold before release" checklist the security review after the build will check.
Do not edit other files.
${RULES}${retry(c)}`,
});

/** Plan steps the tech lead's consistency audit can send back, by the role that owns them. */
export const CONSISTENCY_ROUTES: Record<string, string> = {
  pm: 'pm',
  architect: 'architect',
  'db-designer': 'db-designer',
  security: 'threat-model',
  'qa-flow': 'qa-flow',
};
/** Rounds of consistency redo notes before the tech lead's issues go to the gate as they are. */
export const MAX_CONSISTENCY_ROUNDS = 1;

/**
 * P3: the tech lead runs after PM, architect, database designer and threat model. It writes the system design
 * (components, data flow, module boundaries and the interfaces frozen for Build, env/branch model, risks) and audits
 * the plan for consistency; blocking issues go back to the owning role as a redo note (see onDone).
 */
const techLeadStep = (): StepDef => ({
  id: 'tech-lead',
  role: 'tech-lead',
  title: 'Plan · Tech lead: system design and consistency audit',
  after: ['architect', 'db-designer', 'threat-model'],
  writes: [SYSTEM_DESIGN_MD, CONSISTENCY_JSON],
  prompt: (
    c,
  ) => `You are the tech lead for ${c.name}: you own its technical direction and coordinate the PM, the architect, the database designer and security. Read docs/03-prd.md, docs/04-architecture.md, docs/05-modules/*.md, docs/04-database.md (if present) and docs/09-threat-model.md.
${stateNote(c.stack)}

Write ${SYSTEM_DESIGN_MD} (front matter status: done, owner: tech-lead, depends: [03-prd, 04-architecture]):
1. Components: each part of the app and backend, one line each.
2. Data flow: how data moves from screen to storage and back (a Mermaid flowchart).
3. Module boundaries: one row per module of docs/05-modules (module | owns | depends on | must not touch).
4. Interfaces frozen for Build: per module, the public providers/classes/functions, routes and tables or endpoints other modules may use, with signatures. Build freezes this section before the module lanes start; changing it later needs your decision.
5. Environments and branches: dev / staging / prod config (variable names only), the branch model (main, module/<id> worktrees, release tags).
6. Risks: the technical risks, each with likelihood, impact and the mitigation.

Then audit the plan for consistency: the PRD's acceptance criteria are covered by module contracts, the architecture's data model matches the database design, every table and endpoint has the access rule the threat model asks for, module dependencies form a DAG, names agree across files.
Write ${CONSISTENCY_JSON}, valid JSON (no comments, no trailing commas):
{"verdict": "pass" | "changes", "issues": [{"role": "pm" | "architect" | "db-designer" | "security" | "qa-flow", "severity": "blocking" | "minor", "file": "docs/…", "issue": "…", "fix": "the exact change"}]}
"blocking" only for what would make Build fail or contradict itself; each blocking issue goes back to its role as a redo note, so route it to the role that owns that file. Do not edit the other roles' files.
${RULES}${retry(c)}`,
  onDone: (dir) => {
    const c = readConsistency(dir);
    const blocking = (c?.issues ?? []).filter((i) => i.severity === 'blocking' && CONSISTENCY_ROUTES[i.role]);
    if (!blocking.length) return undefined;
    const byStep = new Map<string, string[]>();
    for (const i of blocking) {
      const step = CONSISTENCY_ROUTES[i.role] as string;
      byStep.set(step, [...(byStep.get(step) ?? []), `- ${i.issue}${i.fix ? ` Fix: ${i.fix}` : ''}`]);
    }
    return {
      redo: [...byStep.entries()].map(([step, lines]) => ({
        step,
        note: `IMPORTANT: the tech lead's consistency audit (${CONSISTENCY_JSON}) found blocking issues in your part of the plan. Fix them in your files, keep everything else as it is, then reply:\n${lines.join('\n')}`,
      })),
    };
  },
});

/** The owner's chat instructions for one app (Chat tab): delivered to running agents, and to every later step. */
export interface AppInstruction {
  id: string;
  text: string;
  at: string;
  /** Off: later steps no longer get it (running agents already did). */
  active: boolean;
  delivered: { sessionId: string; task: string; how: string }[];
}
export const instructionsKey = (appId: string) => `app.${appId}.instructions`;

/** The backend question Plan asks first (before any plan document), with what each answer means. */
export function backendQuestion(intake: string | null) {
  const recommended = intake && ['supabase', 'firebase', 'node'].includes(intake) ? intake : 'supabase';
  return {
    id: 'backend',
    question: 'Which backend should the app use?',
    usedFor:
      'It decides the architecture, the data model, the technical docs and which keys are asked. It is asked first so every document is written for your choice.',
    required: true,
    modules: [],
    recommended,
    options: [
      {
        id: 'supabase',
        label: 'Supabase',
        effect:
          'Postgres with row-level security, sign-in, Edge Functions and storage. Developed locally with the Supabase CLI; one hosted project per environment.',
      },
      {
        id: 'firebase',
        label: 'Firebase',
        effect:
          'Firestore with security rules, Firebase Auth, Cloud Functions and storage. Local emulators with the Firebase CLI.',
      },
      {
        id: 'node',
        label: 'Node.js API in Docker',
        effect:
          'Your own API and Postgres, run locally with Docker Compose and deployed as a container. Most control; you run, secure and pay for the server.',
      },
      {
        id: 'none',
        label: 'No backend',
        effect:
          'Everything stays on the phone. Any API key ships inside the app and purchases are checked on the device only.',
      },
    ],
  };
}

/** A backend that runs as a container (Node, Laravel, Python): how it is packaged and run locally. */
export const dockerNote = (stack: { backend?: string | null }): string =>
  stack.backend && ['node', 'laravel', 'python'].includes(stack.backend)
    ? `\n\n## Backend in Docker
- The ${stack.backend} backend lives in backend/ and runs in Docker: backend/Dockerfile (small official base image, non-root user, production install, a HEALTHCHECK) and docker-compose.yml at the app root with an "api" service (build: ./backend, env_file: .env.development, ports, healthcheck, restart: unless-stopped) plus any database or cache it needs (official images, named volumes, healthchecks).
- Add backend/.dockerignore, and npm/bun scripts or a Makefile for up, down, logs and migrate. Document them in ${'docs/11-technical'}/getting-started.md.
- Shipwright starts and stops it from Workspace › Services (docker compose up -d); keep the compose file valid for that.`
    : '';

/** The technical docs a developer works from, written before development starts. */
export const TECH_DOCS_DIR = 'docs/11-technical';
export const TECH_DOCS = [
  ['README.md', 'Index: what each document covers and the order to read them'],
  [
    'getting-started.md',
    'Prerequisites, install, run each environment, commands, environment variables and secrets (names only)',
  ],
  [
    'project-structure.md',
    'Folders and layers, naming and code conventions, state management (providers), navigation (every route)',
  ],
  [
    'data-model.md',
    'Every table: columns, types, keys, relations (a Mermaid ER diagram), access rules (RLS), storage buckets, migrations',
  ],
  [
    'api.md',
    'Every endpoint or function: method, auth, request and response bodies, errors, limits; direct table access',
  ],
  ['integrations.md', 'Each third-party service: what for, keys (names only), quotas and cost, failure handling'],
  ['testing.md', 'Test strategy per layer, how to run the tests, fixtures and test data, the acceptance criteria map'],
  ['deployment.md', 'Environments and branches, CI, builds and signing, releases, rollback, monitoring'],
] as const;

/** Missing or empty technical docs (each needs a heading and some body). */
export function techDocsProblems(dir: string): string[] {
  const out: string[] = [];
  for (const [file] of TECH_DOCS) {
    const p = join(dir, TECH_DOCS_DIR, file);
    let text = '';
    try {
      text = readFileSync(p, 'utf8');
    } catch {
      out.push(`${TECH_DOCS_DIR}/${file} is missing`);
      continue;
    }
    if (!/^#\s/m.test(text) || text.trim().split('\n').length < 8) out.push(`${TECH_DOCS_DIR}/${file} is too short`);
  }
  return out;
}

/**
 * Technical docs: the end of Plan, or in Build before any development when Plan did not write them (an app planned
 * before this step existed). Off once they are complete, so Build never waits on docs that are already there.
 */
const techDocsStep = (phase: 'Plan' | 'Build'): StepDef => ({
  id: 'tech-docs',
  role: 'tech-lead',
  label: 'Tech lead: technical docs',
  title: `${phase} · Technical docs`,
  after: phase === 'Plan' ? ['tech-lead'] : [],
  writes: TECH_DOCS.map(([f]) => `${TECH_DOCS_DIR}/${f}`),
  verify: (dir) => techDocsProblems(dir),
  ...(phase === 'Build' ? { off: (app: { path: string }) => techDocsProblems(app.path).length === 0 } : {}),
  prompt: (
    c,
  ) => `You are the tech lead for ${c.name}. Write the technical documentation developers build from, before any code is written. Read docs/00-intake.md, docs/03-prd.md, docs/04-architecture.md, docs/04-architecture/*.md, docs/04-database.md (if present), docs/05-modules/*.md, docs/09-threat-model.md, docs/12-dependencies.md and docs/06-design/design-system.md.
${stateNote(c.stack)}

Write these files under ${TECH_DOCS_DIR}/ (front matter status: done, owner: tech-lead):
${TECH_DOCS.map(([f, what]) => `- ${f}: ${what}.`).join('\n')}

Rules:
- Take every fact from the plan documents above; they win. Where they leave something open, write "Owner decision needed:" with the options, never an invented value.
- Be concrete: real table and column names, real endpoint paths with JSON examples, real commands, real route paths, the provider names the interfaces freeze in docs/04-architecture/interfaces.md (if present) and docs/04-architecture/system-design.md.
- Secrets and keys: names only, never values.
- Link between the files and to the module contracts (docs/05-modules/<id>.md) instead of repeating them.
Do not edit any other file and do not write app code. When done, reply with a three-line summary.${retry(c)}`,
});

/**
 * Before Build: the decisions the owner must make, every key the app reads (per environment, where it goes) and the
 * accounts it needs, as JSON Shipwright turns into Workspace › Keys and secrets and the Build gate. Plan writes it;
 * Build writes it first when the app was planned before this step existed (off once it is there and valid).
 */
/**
 * P3, before the architecture is written: every architecture choice the owner makes (backend first, then hosting, CI,
 * services…), as multiple choice. The architect waits for the answers (planWaits), so the plan follows them.
 * Off with app.<id>.stackAsk = false.
 */
const archQuestionsStep = (): StepDef => ({
  id: 'arch-questions',
  role: 'architect',
  label: 'Architect: questions before the plan',
  title: 'Plan · Architecture questions',
  after: ['pm'],
  writes: [READINESS_JSON],
  verify: (dir) => readinessProblems(dir),
  off: (app) => app.setting<boolean>(`app.${app.id}.stackAsk`, true) === false,
  prompt: (
    c,
  ) => `You are the architect for ${c.name}. Before you write the architecture, the owner answers every architecture choice it depends on. Read docs/00-intake.md, docs/03-prd.md, and docs/11-technical/decisions.md (answers already given: they stand).

${READINESS_JSON} already has the "backend" question (the owner may have answered it). Keep it exactly (same id and options) and add every other architecture choice the PRD leaves open, for example: where the admin panel is hosted (development and production hosts), CI, sign-in providers, file and image storage, the AI or image model provider, payments and subscriptions provider, push notifications, analytics and crash reporting, environments, data retention. Only choices that change the architecture, the data model or the keys; skip what the intake or the PRD already fixes.

Write ${READINESS_JSON}, valid JSON: {"decisions": [...], "keys": [], "accounts": []}. Each decision: {"id": "snake_case", "question": "a short question", "usedFor": "what the answer decides, one or two plain sentences", "why": "why it must be decided before the plan", "required": true, "modules": [], "options": [{"id": "…", "label": "short label", "effect": "what changes if chosen, two sentences at most"}], "recommended": "an option id"}. 2 to 4 options each, an honest effect for each, the backend question first. "required": false for a choice that can wait until Release.
Write only that file; the keys come later, from the tech lead. When done, reply with a two-line summary.${retry(c)}`,
});

const readinessStep = (phase: 'Plan' | 'Build'): StepDef => ({
  id: 'readiness',
  role: 'tech-lead',
  label: 'Tech lead: decisions and keys before Build',
  title: `${phase} · Before Build: decisions and keys`,
  after: ['tech-docs'],
  writes: [READINESS_JSON],
  verify: (dir) => readinessProblems(dir),
  ...(phase === 'Build' ? { off: (app: { path: string }) => readinessProblems(app.path).length === 0 } : {}),
  prompt: (
    c,
  ) => `You are the tech lead for ${c.name}. Before any code is written, list what the owner must decide and provide. Read docs/00-intake.md, docs/03-prd.md, docs/04-architecture.md (especially "Required before Build" and any "Decision the owner must confirm"), docs/04-architecture/system-design.md, ${TECH_DOCS_DIR}/*.md and docs/05-modules/*.md.

Write ${READINESS_JSON}, valid JSON (no comments, no trailing commas):
{
  "decisions": [{"id": "backend", "question": "a short question", "usedFor": "what the answer is used for, one or two plain sentences", "why": "why it must be decided now", "required": true, "modules": ["credits"], "options": [{"id": "supabase", "label": "short label", "effect": "what changes if chosen, two sentences at most"}], "recommended": "supabase"}],
  "keys": [{"name": "SUPABASE_URL", "holds": "…", "target": "client" | "server" | "ci", "envs": ["development", "production"], "secret": false, "required": true, "modules": ["app-shell"], "when": {"backend": ["supabase"]}, "how": "exact steps to get it", "url": "the page", "options": [], "recommended": null, "sameAs": null}],
  "accounts": [{"name": "Google Play Console", "why": "…", "url": "…"}]
}
Rules:
- ${READINESS_JSON} may already hold the architecture questions the owner answered before the plan: keep each of them exactly (same id and options), then add the rest.
- decisions: always one with id "backend" first, asking the backend stack with these options and an honest effect for each: "none" (no server), "supabase", "firebase", "node" (a Node.js API run in Docker locally and deployed as a container), plus any other the plan considered; "recommended" is the plan's choice. Then every other owner decision the plan leaves open (app id, packages to approve, model choice, brand…), each with concrete options.
- Questions are multiple choice: a short question, 2 to 4 short options, the effect of each in at most two sentences. "required": false for a decision Build can go on without (it can be settled before Release).
- "modules": the module ids from docs/05-modules that the decision or key affects (payments, purchases and subscriptions belong to the module that owns them). Use [] only when it affects the whole app.
- "when": set it on a key that exists only for some answers, e.g. {"backend": ["supabase"]} on SUPABASE_URL; leave it null for keys every answer needs. List the keys of every backend option (each with its "when"), so the right ones are asked whatever the owner picks. Read docs/11-technical/decisions.md: answers already given there win.
- A key that is a setting with a few fixed values (a provider, a mode, a flag): "secret": false, "options" with every value (["true", "false"] for a flag), and "recommended" with the value to use, e.g. {"development": "fake", "production": "gemini"} (a plain string when both are the same). The owner then clicks a value instead of typing one.
- A key whose value is the same as another key's (NEXT_PUBLIC_SUPABASE_URL is SUPABASE_URL): "sameAs": "SUPABASE_URL", so it is copied with one click.
- Keys are not asked before Build: each is asked when the first step that needs it starts (its module's development, or the first run on a device). So give every key its "modules".
- "stage": "release" for keys only the release build and the stores need (Google Play service account and package name, Play Integrity and RTDN settings, App Store Connect keys, signing keystores and passwords, distribution tokens): they are asked at Release with the production value, and development code must run without them (a mock). "stage": "build" for the rest.
- keys: every environment value the app and its backend read (client build config, server and function secrets, CI tokens), names in UPPER_SNAKE_CASE, never values. "required": false only when the app runs without it (a mock path exists).
- accounts: consoles and accounts the owner must create, in the order they are needed.
Write only that file. When done, reply with a three-line summary.${retry(c)}`,
});

/**
 * P3: library notes. Notes another app already has come from the shared folder (no tokens); the tech lead fetches
 * the rest through Context7 and they are shared back when the step ends.
 */
const libdocsStep = (): StepDef => ({
  id: 'libdocs',
  role: 'tech-lead',
  label: 'Tech lead: library notes',
  title: 'Plan · Library notes (Context7)',
  after: ['architect'],
  writes: [`${LIBDOCS_DIR}/`],
  agentSkip: (dir, c) => {
    const libs = keyLibraries(dir, c.stack);
    const r = syncLibdocs(dir, c.shared, libs);
    if (!libs.length) return 'No libraries to look up for this stack';
    return r.missing.length
      ? null
      : `All ${libs.length} library notes came from the shared cache${r.copied.length ? ` (${r.copied.map((l) => l.name).join(', ')})` : ''}`;
  },
  prompt: (c) => {
    const missing = syncLibdocs(c.path, c.shared, keyLibraries(c.path, c.stack)).missing;
    return `You are the tech lead for ${c.name}. Read docs/04-architecture.md for how the app uses its libraries.

${libdocsTask(missing)}
Write only under ${LIBDOCS_DIR}/. When done, reply with a three-line summary.${retry(c)}`;
  },
  onDone: (dir, c) => {
    publishLibdocs(dir, c.shared);
    return undefined;
  },
});

/** A JSON file the step writes must parse (agents add comments or trailing commas). */
const jsonOk =
  (...rels: string[]) =>
  (dir: string): string[] =>
    rels.flatMap((rel) => {
      try {
        JSON.parse(readFileSync(join(dir, rel), 'utf8'));
        return [];
      } catch {
        return existsSync(join(dir, rel)) ? [`${rel} is not valid JSON`] : [];
      }
    });

/** P6: Android release artifacts per stack (the iOS archive is its own step, `release:ios`). */
const releaseBuilds = (stack: AppStack): Command[] => {
  const k = stackKey(stack);
  if (k === 'flutter')
    return [
      {
        label: 'flutter build apk --release',
        bin: 'flutter',
        args: ['build', 'apk', '--release'],
        needs: 'pubspec.yaml',
      },
      {
        label: 'flutter build appbundle --release',
        bin: 'flutter',
        args: ['build', 'appbundle', '--release'],
        needs: 'pubspec.yaml',
      },
    ];
  if (k === 'expo')
    return [{ label: 'bunx expo export', bin: 'bunx', args: ['expo', 'export'], needs: 'package.json' }];
  return [{ label: 'bun run build', bin: 'bun', args: ['run', 'build'], needs: 'package.json' }];
};

const RELEASE_APK = 'build/app/outputs/flutter-apk/app-release.apk';
const LEGAL_DIR = 'docs/12-legal';

/**
 * P6: the legal agent drafts the terms, privacy policy and the other legal pages from what the app really does
 * (its data, SDKs, payments, AI use), plus ready-to-host HTML for the store listing and the in-app links. Drafts:
 * a lawyer reviews them before launch.
 */
const legalStep = (): StepDef => ({
  id: 'legal',
  role: 'legal',
  title: 'Release · Terms, privacy and legal pages',
  writes: [
    `${LEGAL_DIR}/terms.md`,
    `${LEGAL_DIR}/privacy.md`,
    `${LEGAL_DIR}/checklist.md`,
    `${LEGAL_DIR}/site/index.html`,
  ],
  prompt: (
    c,
  ) => `You are the legal drafter for ${c.name}. You write the app's legal pages as drafts a lawyer reviews before launch; you are not giving legal advice, and you never invent facts about the owner.

Read what the app really does: docs/00-intake.md, docs/03-prd.md, docs/04-architecture.md, docs/04-database.md if present, docs/11-technical/decisions.md (the owner's choices: backend, payments, AI model, hosting, regions), pubspec.yaml or package.json (every SDK: analytics, crash reporting, auth, payments, ads, AI), the code that sends data off the device, and docs/11-store/ if present.

Write in ${LEGAL_DIR}/ (front matter status: draft, owner: legal), plain language, short sections, each claim true of the code:
- terms.md: Terms of Service: who may use it (age), accounts, the paid features with prices, credits or subscriptions as the app sells them, renewal and cancellation through the store, refunds (the store's refund rules plus any app policy in the plan), acceptable use, user content and AI-generated output (ownership, no guarantee of accuracy, what is refused), termination, disclaimers, limitation of liability, changes to the terms, governing law, contact.
- privacy.md: Privacy Policy: each data type collected, why, legal basis, the processors and SDKs that receive it (named), retention, where it is stored (region), security, the user's rights (access, deletion, export, objection; GDPR and CCPA wording), how to delete the account and data, children, international transfers, changes, contact.
- Only when the app needs them: subscription-terms.md (auto-renew disclosure the stores require), acceptable-use.md (for user uploads or AI generation), data-deletion.md (the steps and the in-app path; Google Play requires a deletion page), licenses.md (open-source notices from the dependencies), cookies.md (for a web or admin panel that sets cookies).
- checklist.md: every placeholder the owner must fill or confirm ([COMPANY NAME], [ADDRESS], [CONTACT EMAIL], [GOVERNING LAW], [EFFECTIVE DATE] …), the store fields each page answers (Play: privacy policy URL, Data safety, account deletion URL; App Store: privacy policy URL, EULA), the in-app places that must link to them (sign-up, paywall, settings), and the points a lawyer should review first.
- site/: one self-contained HTML page per document (privacy.html, terms.html, and the others you wrote; inline CSS, readable on a phone, no scripts, no trackers) and an index.html linking them, ready to host. Say in checklist.md where to host them (the admin panel's host when it has one, or any static host) and that PRIVACY_POLICY_URL and TERMS_URL then point there.
Use bracketed placeholders for anything about the owner you do not know. Do not edit app code.
${RULES}${retry(c)}`,
});

/** P6 Release: the full suite, release builds, tester notes and a release post; Firebase distribution at G6. */
const releasePhase: PhaseDef = {
  id: 'P6',
  name: 'Release',
  gate: 'G6',
  output: 'docs/09-releases/',
  steps: [
    legalStep(),
    {
      id: 'release:tests',
      role: 'devops',
      kind: 'script',
      title: 'Release · Full test suite',
      writes: [],
      prompt: () => '',
    },
    {
      id: 'release:build',
      role: 'devops',
      kind: 'script',
      title: 'Release · Build release artifacts',
      after: ['release:tests'],
      nocache: true,
      writes: [],
      commands: (c) => releaseBuilds(c.stack),
      prompt: () => '',
    },
    {
      // iOS needs a Mac: without one it is skipped with a reason (never failed) and builds later in CI (./platforms).
      id: 'release:ios',
      role: 'devops',
      kind: 'script',
      title: 'Release · iOS build',
      after: ['release:tests'],
      nocache: true,
      writes: [],
      skip: (c) =>
        iosBuildSkip(c.ios) ??
        (stackKey(c.stack) !== 'flutter' ? 'No iOS build from here for this stack: use the iOS lane in CI' : null),
      commands: () => [{ label: 'flutter build ipa', bin: 'flutter', args: ['build', 'ipa'], needs: 'ios' }],
      prompt: () => '',
    },
    {
      // Zero-token CI/CD prep: Fastlane lanes and GitHub Actions (Android now, iOS gated), committed locally (./cicd).
      id: 'release:ci',
      role: 'devops',
      kind: 'script',
      title: 'Release · CI/CD files: Fastlane and GitHub Actions (no tokens)',
      nocache: true,
      writes: [],
      failOk: true,
      skip: (c) => (ciKindOf(c.stack) ? null : 'No mobile app in this stack: nothing to build in CI'),
      run: (dir, c) => {
        const t0 = Date.now();
        const kind = ciKindOf(c.stack);
        if (!kind) return { status: 'skipped', reason: 'No mobile app', output: '', log: '', ms: 0 };
        const pkg = packageIdOf(dir, c.name);
        const r = writeCiFiles(dir, { name: c.name, kind, packageId: pkg, bundleId: pkg, branches: c.branches });
        const sha =
          r.written.length && existsSync(join(dir, '.git'))
            ? gitCommit(
                dir,
                r.written,
                conventionalMessage({
                  type: 'ci',
                  subject: 'add Fastlane lanes and GitHub Actions (Android now, iOS later)',
                  role: 'devops',
                }),
              )
            : null;
        const summary = `${r.written.length} CI file${r.written.length === 1 ? '' : 's'} written${r.kept.length ? `, ${r.kept.length} kept (edited by hand)` : ''}${sha ? ` · committed ${sha.slice(0, 7)}` : ''}${c.ios.later || !c.ios.targeted ? ' · iOS workflow off until enabled' : ''}`;
        const log = '.shipwright/logs/release_ci.log';
        mkdirSync(join(dir, '.shipwright', 'logs'), { recursive: true });
        writeFileSync(
          join(dir, log),
          `${summary}\n\n${[...r.written.map((f) => `WROTE ${f}`), ...r.kept.map((f) => `KEPT  ${f}`)].join('\n')}\nDocs: ${CI_FILES.doc}\n`,
        );
        return { status: 'passed', reason: summary, output: '', log, ms: Date.now() - t0 };
      },
      prompt: () => '',
    },
    {
      id: 'release-notes',
      role: 'release',
      title: 'Release · Tester notes and distribution plan',
      writes: ['docs/09-releases/release.json', 'docs/09-releases/notes.md'],
      verify: jsonOk('docs/09-releases/release.json'),
      prompt: (
        c,
      ) => `You are the release manager for ${c.name}. Read docs/05-modules/*.md, docs/07-tests/ (device-run.md if present), docs/08-bugs/ and the git log since the last release (docs/09-releases/history.json lists earlier versions, if any). Read the version from ${stackKey(c.stack) === 'flutter' ? 'pubspec.yaml' : 'package.json'}.

Write docs/09-releases/notes.md (front matter status: draft, owner: release, version: <version>) for testers, with two sections: "What's new" (one plain line per change a tester can see) and "What to test" (steps a tester can follow, from QA's test cases and the bugs fixed).
Write docs/09-releases/release.json, valid JSON (no comments, no trailing commas), exactly this shape:
{"version": "0.3.2", "build": 18, "previous": "0.3.1" | null, "summary": "one line", "whatsNew": ["…"], "whatToTest": ["…"], "groups": [{"name": "Internal", "testers": 4, "note": "who they are"}]}
"groups" is the tester distribution plan: which Firebase App Distribution groups get this build and why (internal first, then beta). Never invent tester counts: use 0 when you don't know.
Do not bump the version or edit code.
${RULES}${retry(c)}`,
    },
    {
      // Zero-token release audit: notes and version in order, the artifact built, no open High bugs.
      id: 'release:audit',
      role: 'release',
      label: 'Release audit',
      kind: 'script',
      title: 'Release · Release audit (no tokens)',
      after: ['release-notes', 'release:build'],
      nocache: true,
      writes: [],
      failOk: true,
      run: (dir, c) => {
        const t0 = Date.now();
        const r = releaseAudit(dir, { artifact: stackKey(c.stack) === 'flutter' ? RELEASE_APK : null });
        return {
          status: r.verdict === 'fail' ? 'failed' : 'passed',
          reason: r.summary,
          output: r.checks.map((x) => `${x.result.toUpperCase()} ${x.note}`).join('\n'),
          log: RELEASE_AUDIT_JSON,
          ms: Date.now() - t0,
        };
      },
      prompt: () => '',
    },
    {
      id: 'release-post',
      role: 'marketing',
      title: 'Release · Release post and beta recruiting',
      after: ['release-notes'],
      writes: ['docs/10-marketing/release-post.md'],
      prompt: (
        c,
      ) => `You are the marketing strategist for ${c.name}, beside the release. Read docs/09-releases/notes.md, docs/03-prd.md and docs/10-marketing/ (positioning, if present).

Write docs/10-marketing/release-post.md (front matter status: draft, owner: marketing, phase: P6, summary: one line): a short "what's new" post in the app's voice for testers and the waitlist, plus a "Recruit beta testers" section with the post and where to share it. No claims the notes don't support; no invented numbers.
${RULES}${retry(c)}`,
    },
    {
      id: 'distribute',
      role: 'devops',
      kind: 'script',
      atGate: true,
      title: 'Release · Send to testers (Firebase App Distribution)',
      writes: [],
      secretsEnv: { FIREBASE_TOKEN: 'FIREBASE_TOKEN' },
      skip: (c) =>
        !c.firebase.connected
          ? `Firebase not connected${c.firebase.cli ? '' : ' (firebase CLI not installed)'}`
          : stackKey(c.stack) !== 'flutter'
            ? 'No Android release build to send from here (Flutter apps only)'
            : !existsSync(join(c.path, RELEASE_APK))
              ? `No release APK: ${RELEASE_APK} is missing`
              : null,
      commands: (c) => [
        {
          label: 'firebase appdistribution:distribute',
          bin: 'firebase',
          args: [
            'appdistribution:distribute',
            RELEASE_APK,
            '--app',
            c.firebase.appId ?? '',
            '--release-notes-file',
            'docs/09-releases/notes.md',
            ...(c.firebase.groups.length ? ['--groups', c.firebase.groups.join(',')] : []),
          ],
        },
      ],
      onPass: (c) => recordRelease(c.path, c.firebase.groups),
      prompt: () => '',
    },
  ],
};

/** P7 Store: zero-token rule scan, the store agent's pre-check, privacy drafts, the listing; submission at G7. */
const storePhase: PhaseDef = {
  id: 'P7',
  name: 'Store',
  gate: 'G7',
  output: 'docs/11-store/ · docs/10-marketing/store-listing.md',
  steps: [
    {
      id: 'store:scan',
      role: 'store',
      kind: 'script',
      title: 'Store · Rule scan (no tokens)',
      nocache: true,
      writes: [],
      run: (dir, c) => {
        const t0 = Date.now();
        const r = writeStoreScan(dir, catalogue(c.customRules), { appleLater: c.ios.later });
        return { status: 'passed', reason: null, output: r.summary, log: r.log, ms: Date.now() - t0 };
      },
      prompt: () => '',
    },
    {
      id: 'store',
      role: 'store',
      title: 'Store · Guidelines pre-check',
      after: ['store:scan'],
      writes: ['docs/11-store/precheck.json', 'docs/11-store/precheck.md'],
      verify: jsonOk('docs/11-store/precheck.json'),
      prompt: (
        c,
      ) => `You are the store agent for ${c.name}. Pre-check the app against the App Store Review Guidelines and the Google Play policies before anything is submitted.

${c.ios.later ? 'iOS is not targeted yet (no Mac; it builds later in CI), so docs/11-store/rules.json holds the Google Play rules only: check those and leave the App Store for later.\n\n' : ''}Read docs/11-store/rules.json (the rules that apply to this app, by id), docs/11-store/script-checks.json (what the zero-token checks found in the code: keep those results unless the code clearly says otherwise), docs/03-prd.md, docs/04-architecture.md, docs/05-modules/*.md and the code: manifests (AndroidManifest.xml, Info.plist, PrivacyInfo.xcprivacy), pubspec.yaml or package.json (SDKs that collect data), the paywall, sign-in, settings and onboarding screens. Read docs/12-legal/ (the terms, privacy policy and checklist) too: rules about a privacy policy, account deletion, subscription disclosures and the EULA are checked against those drafts and the in-app links to them.

Write docs/11-store/precheck.json, valid JSON (no comments, no trailing commas), one entry per rule in rules.json:
{"ranAt": "<ISO time>", "checks": [{"id": "3.1.2", "result": "pass" | "fail" | "warning" | "manual", "evidence": "what you saw, with file:line", "fix": "the exact change (for fail and warning)", "route": "mobile-dev" | "supabase" | "backend-dev" | "marketing" | "store" | "you"}]}
Use "manual" only for what a person must do in App Store Connect or Play Console (demo account, content rating). Route each fix to the agent who owns that file. Never guess a pass: without evidence, use "warning" and say what is missing.
Also write docs/11-store/precheck.md (front matter status: done, owner: store) for people: the failures and warnings first, each with its fix. Do not edit code.
${RULES}${retry(c)}`,
    },
    {
      id: 'store-privacy',
      role: 'store',
      title: 'Store · Data safety and privacy label drafts',
      after: ['store:scan'],
      writes: ['docs/11-store/data-safety.md', 'docs/11-store/privacy-labels.md'],
      prompt: (
        c,
      ) => `You are the store agent for ${c.name}. Read docs/04-architecture.md (data model), docs/04-database.md if present, pubspec.yaml or package.json (every SDK: analytics, crash reporting, auth, payments, ads) and the code that sends data off the device. Use docs/12-legal/privacy.md (the privacy policy) when present: the answers must match it, and say where they don't.

Write two drafts the owner copies into the consoles:
- docs/11-store/data-safety.md (front matter status: draft, owner: store): Google Play Data safety form answers: each data type collected or shared, purpose, optional or required, encrypted in transit, deletion request available, with the SDK or file that causes it.
- docs/11-store/privacy-labels.md (front matter status: draft, owner: store): App Store privacy "nutrition label" answers: data linked to the user, used to track, not linked, per category, with the SDK or file that causes it.
Mark anything you could not confirm as "confirm". Do not edit code.
${RULES}${retry(c)}`,
    },
    {
      id: 'listing',
      role: 'marketing',
      title: 'Store · Listing and ASO drafts',
      writes: [
        'docs/10-marketing/store-listing.md',
        'docs/10-marketing/store-listing.json',
        'docs/10-marketing/aso-keywords.json',
        'docs/10-marketing/launch-plan.json',
      ],
      verify: jsonOk(
        'docs/10-marketing/store-listing.json',
        'docs/10-marketing/aso-keywords.json',
        'docs/10-marketing/launch-plan.json',
      ),
      prompt: (
        c,
      ) => `You are the ASO and launch specialist for ${c.name}. Read docs/00-intake.md, docs/03-prd.md, docs/02-research/verdict.md if present and docs/10-marketing/.
${c.brandName ? `The owner picked the app name "${c.brandName}" in docs/10-marketing/names.json: use it as the store name and build on its tagline and positioning.\n` : ''}
Write, all valid JSON where .json (no comments, no trailing commas):
- docs/10-marketing/store-listing.json: {"apple": {"name": "≤30", "subtitle": "≤30", "keywords": "comma-separated, ≤100", "promoText": "≤170", "description": "…"}, "google": {"title": "≤30", "shortDescription": "≤80", "fullDescription": "≤4000"}}. Respect every limit.
- docs/10-marketing/store-listing.md (front matter status: draft, owner: marketing, phase: P7, summary: one line): the same listing for people, plus screenshot captions.
- docs/10-marketing/aso-keywords.json: {"sources": ["where the numbers come from"], "keywords": [{"keyword": "…", "volume": 8100, "estimate": true, "difficulty": 42, "rank": null, "placedIn": "Title" | "Subtitle" | "Keywords" | "Description" | "Skip"}]}. A volume you cannot source is an estimate (estimate: true); never present a guess as data. rank is null until the app is live.
- docs/10-marketing/launch-plan.json: {"budget": "…", "steps": [{"when": "Week -2", "title": "…", "detail": "…", "status": "todo"}]}.
${RULES}${retry(c)}`,
    },
    {
      // Store graphics are drawn in Pencil from the app's own screens and exported; nothing is hand-made.
      id: 'store:graphics',
      role: 'design-system',
      title: 'Store · Graphics in Pencil (feature graphic, screenshots)',
      locks: ['pencil'],
      after: ['listing'],
      writes: ['docs/11-store/graphics.json'],
      verify: (dir) => storeGraphicsProblems(dir),
      prompt: (
        c,
      ) => `You make the store graphics for ${c.name}. Read docs/10-marketing/store-listing.md (the screenshot captions), docs/06-design/screens.json and docs/06-design/design-system.md.

Draw only in the Pencil app, through the Pencil MCP tools. Never write image or SVG files yourself. ${pencilGate(c)} Then call read_skill, and read its execute.md, and follow it.
Find empty space (FindEmptySpace, padding 200) and add one frame named "Store · Graphics" that overlaps nothing already there; change nothing else in the document. Inside it:
- "Feature graphic": 1024×500 (Google Play), the logo, the app name and one line of value; no screenshots of other apps, no device frames from other brands.
- "Screenshot · <n>-<slug>": 4 to 6 frames of 1080×1920 (Google Play phone), each a copy of one of the app's own designed screens (Copy the screen frame from the design) under its caption from store-listing.md, on the brand background.${c.ios.later ? '' : '\n- The same screenshots again at 1320×2868 named "Screenshot iOS · <n>-<slug>" (App Store 6.9").'}
Check them with one TakeScreenshot of the "Store · Graphics" frame.

Export every one of these frames through Pencil: Export([ids], "png", "${c.path}/docs/11-store/graphics/.export", {scale: 1}); rename each <nodeId>.png to docs/11-store/graphics/<kebab frame name>.png (feature-graphic.png, screenshot-1-<slug>.png, …) and remove the .export folder.

Write docs/11-store/graphics.json: {"graphics": [{"file": "graphics/<name>.png", "pencilNode": "<frame id>", "kind": "feature" | "screenshot" | "screenshot-ios", "caption": "…"}]} (paths relative to docs/11-store).
Only one designer uses Pencil at a time; finish and reply.
${RULES}${retry(c)}`,
    },
    {
      // Zero-token ASO / SEO audit of the listing drafts: store limits, keyword placement, sourced volumes.
      id: 'aso:audit',
      role: 'marketing',
      label: 'ASO / SEO audit',
      kind: 'script',
      title: 'Store · ASO / SEO audit (no tokens)',
      after: ['listing'],
      nocache: true,
      writes: [],
      failOk: true,
      run: (dir) => {
        const t0 = Date.now();
        const r = asoAudit(dir);
        return {
          status: r.verdict === 'fail' ? 'failed' : 'passed',
          reason: r.summary,
          output: r.checks.map((x) => `${x.result.toUpperCase()} ${x.note}`).join('\n'),
          log: ASO_AUDIT_JSON,
          ms: Date.now() - t0,
        };
      },
      prompt: () => '',
    },
    {
      id: 'submit',
      role: 'store',
      kind: 'script',
      atGate: true,
      title: 'Store · Submit for review',
      writes: [],
      skip: (c) =>
        c.storeConnect.apple || c.storeConnect.google
          ? 'Store connect is on, but uploading from Shipwright is not wired: submit in App Store Connect and Play Console with docs/11-store and docs/10-marketing'
          : 'Store connect: off. Submit in App Store Connect and Play Console with the drafts in docs/11-store and docs/10-marketing',
      commands: () => [],
      prompt: () => '',
    },
    {
      // The radar again, now led by what the app's own users say: their reviews and feedback re-score the backlog.
      ...featureScoutStep('Grow'),
      after: ['listing'],
      agentSkip: (dir) => {
        const abs = join(dir, FEEDBACK_DIR);
        const files = existsSync(abs) ? readdirSync(abs).filter((f) => !f.startsWith('.')) : [];
        return files.length
          ? null
          : `no user reviews yet: put store review exports or feedback in ${FEEDBACK_DIR}/ (or once the app is live) and retry this step to re-score the backlog`;
      },
    },
  ],
};

/**
 * Naming is off when you turned it off for the app (`app.<id>.naming` false, the Skip button) or there is no
 * research verdict to name from (discovery skipped).
 */
const namingOff = (a: { id: string; path: string; setting: <T>(key: string, fallback: T) => T }) =>
  a.setting<boolean>(`app.${a.id}.naming`, true) === false;
/** Plan only names the app when Research did not run (it names it beside the analysts). */
const namingDoneOff = (a: { id: string; path: string; setting: <T>(key: string, fallback: T) => T }) =>
  namingOff(a) || existsSync(join(a.path, 'docs', '02-research', 'verdict.json'));

export const LOGOS_JSON = 'docs/10-marketing/logos.json';
/** Pixel size of a PNG file, or null when it isn't one. */
export function pngSize(path: string): { width: number; height: number } | null {
  if (!existsSync(path)) return null;
  const b = readFileSync(path);
  if (b.length < 24 || b.readUInt32BE(0) !== 0x89504e47 || b.toString('ascii', 12, 16) !== 'IHDR') return null;
  return { width: b.readUInt32BE(16), height: b.readUInt32BE(20) };
}

/** The design system's brand assets, exported from Pencil: assets.json and the app icon PNGs it must list. */
export function assetsProblems(dir: string): string[] {
  const base = join(dir, 'docs', '06-design');
  const out: string[] = [];
  let doc: { assets?: { file?: string; pencilNode?: string }[] } = {};
  try {
    doc = JSON.parse(readFileSync(join(base, 'assets.json'), 'utf8'));
  } catch {
    return ['docs/06-design/assets.json (missing or not valid JSON)'];
  }
  const files = (doc.assets ?? []).map((a) => a.file ?? '');
  for (const need of ['assets/app-icon.png', 'assets/app-icon-foreground.png'])
    if (!files.includes(need)) out.push(`docs/06-design/assets.json does not list ${need}`);
  for (const a of doc.assets ?? []) {
    const f = a.file ?? '';
    if (!/^assets\/[a-z0-9-]+\.png$/.test(f)) {
      out.push(`asset "${f}" must be assets/<name>.png, exported from Pencil`);
      continue;
    }
    const size = pngSize(join(base, f));
    if (!size) out.push(`docs/06-design/${f} is missing or not a PNG`);
    else if (/app-icon/.test(f) && (size.width < 512 || size.width !== size.height))
      out.push(`docs/06-design/${f} must be square and at least 512 px (is ${size.width}×${size.height})`);
    if (!a.pencilNode)
      out.push(`docs/06-design/assets.json: ${f} has no "pencilNode" (draw it in Pencil and export it)`);
  }
  return out;
}

/** Store graphics from Pencil: graphics.json, a 1024×500 feature graphic and at least 2 phone screenshots. */
export function storeGraphicsProblems(dir: string): string[] {
  const base = join(dir, 'docs', '11-store');
  let doc: { graphics?: { file?: string; kind?: string; pencilNode?: string }[] } = {};
  try {
    doc = JSON.parse(readFileSync(join(base, 'graphics.json'), 'utf8'));
  } catch {
    return ['docs/11-store/graphics.json (missing or not valid JSON)'];
  }
  const out: string[] = [];
  const all = doc.graphics ?? [];
  for (const g of all) {
    const f = g.file ?? '';
    const size = /^graphics\/[a-z0-9-]+\.png$/.test(f) ? pngSize(join(base, f)) : null;
    if (!size) out.push(`docs/11-store/${f || '(no file)'} is missing or not a PNG exported from Pencil`);
    else if (g.kind === 'feature' && (size.width !== 1024 || size.height !== 500))
      out.push(`docs/11-store/${f}: the feature graphic must be 1024×500 (is ${size.width}×${size.height})`);
    if (!g.pencilNode) out.push(`docs/11-store/graphics.json: ${f} has no "pencilNode"`);
  }
  if (!all.some((g) => g.kind === 'feature')) out.push('docs/11-store/graphics.json has no feature graphic');
  if (all.filter((g) => g.kind === 'screenshot').length < 2)
    out.push('docs/11-store/graphics.json needs at least 2 phone screenshots');
  return out;
}

/** A logo file path: PNG exported from Pencil (SVG only from older runs). */
/** The logo step's short research: the direction it chose, what the category looks like, the ideas it drew. */
export const LOGO_RESEARCH = 'docs/10-marketing/logo-research.md';
export const LOGO_FILE = /^docs\/10-marketing\/logos\/[a-z0-9-]+\.(png|svg)$/;

/** What a logo step must leave: logos.json with concepts exported from Pencil as PNG (older runs: plain, safe SVG). */
export function logosProblems(dir: string): string[] {
  const p = join(dir, LOGOS_JSON);
  if (!existsSync(p)) return [`${LOGOS_JSON} is missing`];
  let doc: { logos?: { file?: string; concept?: string }[] };
  try {
    doc = JSON.parse(readFileSync(p, 'utf8'));
  } catch (e) {
    return [`${LOGOS_JSON} is not valid JSON: ${(e as Error).message}`];
  }
  const logos = doc.logos ?? [];
  const out: string[] = [];
  if (logos.length < 3) out.push(`${LOGOS_JSON} needs at least 3 logos (has ${logos.length})`);
  for (const l of logos) {
    const f = l.file ?? '';
    if (!LOGO_FILE.test(f)) {
      out.push(`logo file "${f}" must be docs/10-marketing/logos/<name>.png, exported from Pencil`);
      continue;
    }
    if (f.endsWith('.png')) {
      const size = pngSize(join(dir, f));
      if (!size) out.push(`${f} is missing or not a PNG`);
      else if (size.width < 512 || size.width !== size.height)
        out.push(`${f} must be square and at least 512 px (is ${size.width}×${size.height})`);
      continue;
    }
    const svg = existsSync(join(dir, f)) ? readFileSync(join(dir, f), 'utf8') : null;
    if (!svg) out.push(`${f} is missing`);
    else if (!/<svg[\s>]/i.test(svg)) out.push(`${f} is not an SVG`);
    else if (/<script|on[a-z]+\s*=|<foreignObject|href\s*=\s*["']\s*(https?:|javascript:)/i.test(svg))
      out.push(`${f} has scripts, event handlers or external links; logos must be plain shapes`);
  }
  return out;
}

/**
 * Name and brand, beside the research analysts (P2; in P3 when research is skipped): the brand namer suggests 10–15
 * names from the intake and whatever research exists (docs/10-marketing/names.json), then a zero-token script checks
 * each (stores, domains, keyword fit, limits) and ranks them (./naming). The checks never fail the phase.
 */
const namingSteps = (phase: 'Research' | 'Plan'): StepDef[] => [
  {
    id: 'brand:names',
    role: 'brand-namer',
    title: `${phase} · Name and brand ideas`,
    writes: [NAMES_JSON, NAMES_MD],
    verify: (dir) => namesProblems(dir),
    off: phase === 'Plan' ? namingDoneOff : namingOff,
    prompt: (c) => `${namesPrompt(c.name)}\n${RULES}${retry(c)}`,
  },
  {
    id: 'brand:check',
    role: 'brand-namer',
    kind: 'script',
    title: `${phase} · Name checks: stores, domains, keywords (no tokens)`,
    after: ['brand:names'],
    writes: [],
    failOk: true,
    off: phase === 'Plan' ? namingDoneOff : namingOff,
    run: async (dir) => {
      const t0 = Date.now();
      const r = await runNameChecks(dir);
      return {
        status: r.ok ? 'passed' : 'failed',
        reason: r.ok ? null : r.summary,
        output: r.summary,
        log: r.log,
        ms: Date.now() - t0,
      };
    },
    prompt: () => '',
  },
];

/**
 * Design, first: logo concepts for the app's name, drawn in Pencil and exported as PNG, to approve or reject in
 * Design › Logo. The design system waits for the approval (see `brandWaits`), so every screen and the app icon use it.
 */
const logoStep = (): StepDef => ({
  id: 'brand:logos',
  // Drawn in Pencil: the design role has the Pencil tools (Settings › Tools) and a design-grade model.
  role: 'design-system',
  title: 'Design · Logo concepts (Pencil)',
  locks: ['pencil'],
  writes: [LOGOS_JSON, LOGO_RESEARCH],
  verify: (dir) => [
    ...logosProblems(dir),
    ...(existsSync(join(dir, LOGO_RESEARCH)) ? [] : [`${LOGO_RESEARCH} is missing: research the look before drawing`]),
  ],
  off: namingOff,
  prompt: (
    c,
  ) => `You design the logo concepts for ${c.name}. Read docs/00-intake.md (its name is the one the owner picked, when they picked one), docs/10-marketing/names.json (the ranked names, palettes and icon brief) and, if present, docs/02-research/verdict.md (audience, competitors).
Use the app's current name from the intake; if names.json ranks a clearly better name and the owner has not picked one, still use the intake name.

First, research (keep it short, about 15 minutes of reading): use web search when you have it, else what you know. Look at (1) current app-icon and logo design (2025-2026: the iOS 26 / Android 16 icon look, bold simple marks, soft depth, rich two-stop gradients, layered translucent shapes, negative-space tricks), (2) the top 8-10 apps in this category on the App Store and Google Play: their icon shapes and colours, so ${c.name} stands apart rather than blending in, and (3) what the audience in verdict.md responds to. Write ${LOGO_RESEARCH}: a first line "Direction: <one sentence: the look you chose and why>", then a short list of what the category does (to avoid) and the 3-4 ideas you will draw. Never copy or trace another app's icon.

Draw the logos only in the Pencil app, through the Pencil MCP tools. Never write SVG or image files by hand or with a script. ${pencilGate(c)} Then call read_skill, and read its execute.md and generate.md, and follow them.
In that document, find empty space (FindEmptySpace, padding 200) and add one frame named "Brand · Logo concepts" that overlaps nothing already there; change nothing else in the document. Inside it, 4 frames of 1024×1024 named "Logo · <concept-slug>" (lowercase letters, digits, dashes). Each is a finished, modern app icon, not a sketch: a full-bleed background (a rich colour or a smooth two-stop gradient from the palettes in names.json) with one bold, confident mark centred in the inner 60% (the safe zone for rounded-square and circle masks). Make it feel premium and current: clean geometry with optical balance, purposeful negative space, soft depth (one subtle layered shape or gentle highlight, no heavy drop shadows, no bevels, no clip-art, no stock icons), at most 3 colours plus white. No text or letters except in a monogram concept. It must still read clearly at 48 px and in one colour: check this by eye in the screenshot. Build each with shapes and paths, or Generate("svg", …) into the frame for the vector mark. Make the 4 concepts truly different, following your research: a symbol of the core action, a monogram letterform, an abstract geometric mark, and one bolder, more playful option. Nothing that resembles a competitor's icon. Check them with one TakeScreenshot of the "Brand · Logo concepts" frame, and redraw any that look generic or flat before exporting.

Export the 4 logo frames through Pencil: Export([ids], "png", "${c.path}/docs/10-marketing/logos/.export", {scale: 1}), then rename each <nodeId>.png to docs/10-marketing/logos/<concept-slug>.png and remove the .export folder.

Write ${LOGOS_JSON}, valid JSON: {"name": "<app name>", "logos": [{"file": "docs/10-marketing/logos/<slug>.png", "pencilNode": "<frame id>", "concept": "one line: what it shows and why it fits", "colors": ["#hex"]}]}.
Only one designer uses Pencil at a time; finish and reply.
${RULES}${retry(c)}`,
});

/** Module lanes the estimate assumes run at once (worktrees in parallel). */
const PARALLEL_LANES = 3;

export const PHASES: PhaseDef[] = [
  { id: 'P0', name: 'Intake', gate: null, steps: [], output: 'docs/00-intake.md' },
  {
    id: 'P2',
    name: 'Research',
    gate: 'G2',
    output: 'docs/02-research/',
    steps: [
      analyst('A', 'analyst-a'),
      analyst('B', 'analyst-b'),
      // The market and brand side runs beside the analysts: names to pick from by the time the verdict is ready.
      ...namingSteps('Research'),
      {
        role: 'reconcile',
        title: 'Research · Reconcile and verdict',
        after: ['analyst-a', 'analyst-b'],
        writes: ['docs/02-research/verdict.md', 'docs/02-research/verdict.json'],
        prompt: (
          c,
        ) => `You reconcile the two independent research files for ${c.name}: docs/02-research/analyst-a.md and docs/02-research/analyst-b.md (the intake is docs/00-intake.md).

Write only these two files, at exactly these paths: docs/02-research/verdict.md and docs/02-research/verdict.json. Do not write or edit any other research file, whatever older notes in .shipwright/ say.

Where they agree, keep the claim. Where they disagree, check the sources and decide; say which you took and why. Drop any number without a source unless it is labelled estimate.

Write docs/02-research/verdict.md (front matter status: done, owner: reconcile, depends: [analyst-a, analyst-b]) for people, with a combined SWOT (strengths, weaknesses, opportunities, threats), and docs/02-research/verdict.json for the gate screen. It must be valid JSON (no comments, no trailing commas), exactly this shape:
{"score": 7.4, "verdict": "go" | "narrow" | "no-go", "audience": "who, if narrowed", "summary": "one paragraph",
 "criteria": [{"name": "Pain", "score": 8, "note": "evidence"}, …Frequency, Willingness to pay, Competition, Build size],
 "market": {"tam": {"value": "$1.9B", "basis": "…", "sources": ["url"], "estimate": false}, "sam": {…}, "som": {…}},
 "competitors": [{"app": "…", "price": "…", "rating": "4.6", "reviews": "18k", "gap": "…"}],
 "disagreements": [{"topic": "…", "a": "claim A", "b": "claim B", "resolution": "what you took and why"}],
 "swot": {"strengths": ["…"], "weaknesses": ["…"], "opportunities": ["…"], "threats": ["…"]},
 "claimsChecked": [{"claim": "…", "status": "verified" | "unverified" | "contradicted", "source": "url"}],
 "sources": ["url"]}
${RULES}${retry(c)}`,
      },
    ],
  },
  {
    id: 'P3',
    name: 'Plan',
    gate: 'G3',
    output: 'docs/03-prd.md · docs/04-architecture.md · docs/05-modules/',
    steps: [
      machineStep('Plan'),
      ...namingSteps('Plan'),
      uxResearchStep(),
      { ...featureScoutStep('Plan'), after: ['ux-research'] },
      {
        role: 'pm',
        title: 'Plan · PRD',
        after: ['ux-research', 'feature-radar'],
        writes: ['docs/03-prd.md'],
        prompt: (
          c,
        ) => `You are the product manager for ${c.name}. Read docs/00-intake.md and, each if present, docs/02-research/verdict.md, ${FEATURES_MD} with ${FEATURES_JSON} (the scored feature backlog) and ${UX_RESEARCH} (competitor flows, screens and navigation).

Write docs/03-prd.md (front matter status: done, owner: pm, depends: [00-intake, verdict]): personas; a MoSCoW feature list; the money plan (when docs/00-intake.md has **Money.** or monetization:, that is the owner's choice: keep it, with their prices; otherwise free vs paid with prices from the research); sign-in (the intake's **Sign-in.** methods when given, as the owner chose them); analytics events; and the module list. For each module give acceptance criteria as Given/When/Then with ids AC-<module>-NN.
Scope v1 as a complete, competitive product, not a basic demo: every backlog feature in tier must or should is in v1 (Must or Should, and Should is built too, not "if time allows"), unless it breaks an owner decision in the intake; name each one's backlog id (F-NN). Put tier next in Could (v1.1) and later in Won't with the reason. Give every screen in ${UX_RESEARCH}'s inventory a home in a module. Add a "Feature coverage" table: backlog id, feature, score, tier, PRD item or the reason it is left out.
${PM_ADMIN_RULE}
${RULES}${retry(c)}`,
      },
      archQuestionsStep(),
      {
        role: 'architect',
        title: 'Plan · Architecture and modules',
        after: ['pm', 'arch-questions'],
        writes: ['docs/04-architecture.md', 'docs/05-modules/'],
        prompt: (
          c,
        ) => `You are the architect for ${c.name}, working as a senior solutions architect. Read docs/00-intake.md (stack and platforms), docs/03-prd.md, ${UX_RESEARCH} (screens and navigation, if present) and docs/11-technical/decisions.md (the owner's answers to the architecture questions: follow every one; never plan for an option they did not choose).

${stateNote(c.stack)}

Write docs/04-architecture.md (front matter status: done, owner: architect, depends: [03-prd]): state management, data model with tables and access rules (RLS for Supabase), API contracts, the module order as a DAG in a code block, and a "Required before Build" list of every key, account and asset the app needs (variable names only, never values).
${ARCH_BAR}
Then write one contract per module in docs/05-modules/<module>.md with front matter (id: <module>, status: todo, owner: mobile-dev, depends: [other module ids it builds on], files: [paths it owns]) and sections: Scope, Screens, Acceptance criteria (copy the AC ids from the PRD), Tables and endpoints used, Out of scope. Link related notes with [[wikilinks]].
${architectAdminNote(c.path)}
${RULES}${retry(c)}`,
      },
      {
        // No tokens: decides the admin panel, writes docs/05-modules/admin.md from the contracts' admin needs and the
        // analytics plan (docs/04-architecture/analytics.md) from their events (./admin).
        id: 'admin-plan',
        role: 'architect',
        kind: 'script',
        title: 'Plan · Admin panel and analytics plan (no tokens)',
        after: ['architect'],
        writes: [],
        prompt: () => '',
        run: (dir, c) => {
          const t0 = Date.now();
          const r = writeAdminPlan(dir, { name: c.name, stack: c.stack });
          return { status: 'passed', reason: r.summary, output: r.summary, log: ANALYTICS_MD, ms: Date.now() - t0 };
        },
      },
      dbDesignStep(),
      threatModelStep(),
      techLeadStep(),
      libdocsStep(),
      techDocsStep('Plan'),
      readinessStep('Plan'),
      {
        role: 'qa-flow',
        title: 'Plan · QA testability',
        after: ['architect'],
        writes: ['docs/07-tests/testability.md', 'docs/07-tests/testability.json'],
        prompt: (
          c,
        ) => `You are the QA lead for ${c.name}. Read docs/03-prd.md and docs/05-modules/*.md. Check every acceptance criterion: can a tester pass or fail it without asking anyone?

Write docs/07-tests/testability.md (front matter status: done, owner: qa-flow) and docs/07-tests/testability.json:
{"checked": 31, "testable": 29, "sentBack": [{"id": "AC-scanner-03", "quote": "Scanning is fast", "suggestion": "Result shows within 1.5 s on a Pixel 8 for a known barcode"}]}
Do not edit the PRD or the module files; only report.
${RULES}${retry(c)}`,
      },
    ],
  },
  {
    id: 'P4',
    name: 'Design',
    gate: 'G4',
    auto: true,
    steps: [],
    build: ({ modules }) => [
      logoStep(),
      { ...uiResearch(), after: ['brand:logos'] },
      { ...designSystem(), after: ['design:research'] },
      ...modules.map((m) => screensStep(m)),
      designReview(modules),
    ],
    output: 'docs/06-design/',
  },
  {
    id: 'P5',
    name: 'Build',
    gate: 'G5',
    auto: true,
    steps: [],
    build: ({ modules, stack, lanes, parallel }) => [
      machineStep('Build'),
      freezeStep(),
      // Before any development: the technical docs and the decisions and keys list, when Plan did not write them (each
      // is off when already there), then the owner's answers and keys (readyWaits).
      techDocsStep('Build'),
      readinessStep('Build'),
      { ...foundationStep(stack, lanes.foundation), after: ['tech-docs', 'readiness'] },
      {
        id: 'check:foundation',
        role: 'devops',
        kind: 'script',
        module: 'foundation',
        title: 'Build · Checks · foundation',
        after: ['foundation'],
        writes: [],
        prompt: () => '',
      },
      // Module developers wait for the technical docs too (an app already in Build when they were added).
      ...modules
        .flatMap((m) => laneSteps(m, lanes[m.id], parallel))
        .map((x) =>
          x.id?.startsWith('dev:') ? { ...x, after: [...new Set([...(x.after ?? []), 'tech-docs', 'readiness'])] } : x,
        ),
      ...Object.entries(lanes)
        .filter(([, l]) => l.lead)
        .map(([m, l]) => leadStep(m, l)),
      ...postBuild(modules),
    ],
    output: 'code · tests · docs/08-bugs/',
  },
  releasePhase,
  storePhase,
];

export type PhaseStatus = 'idle' | 'skipped' | 'running' | 'blocked' | 'gate' | 'approved' | 'rejected';

/** A script, merge or waiting step's state. Agent steps are tracked by session id in `steps`. */
interface RunState {
  status: 'pending' | 'running' | 'passed' | 'failed' | 'skipped' | 'waiting' | 'done';
  at: string;
  reason?: string | null;
  /** Failure output fed to the next fix attempt. */
  output?: string;
  /** Log file, relative to the folder it ran in. */
  log?: string | null;
  /** Merge: the merge-fix session. */
  session?: string | null;
  tries?: number;
  /** Guards an async result against a phase that was restarted meanwhile. */
  token?: string;
  /** Served from the step cache (same code and commands passed before). */
  cached?: boolean;
  /** Where the log is (the module's worktree, or the app). */
  dir?: string;
}

/** One module's fix loop. */
interface Lane {
  strikes: number;
  /** Failure output of every strike, oldest first. */
  failures: string[];
  /** The debugger took over after MAX_STRIKES. */
  debugger?: boolean;
  /** Why the module stopped; other modules go on. */
  blocked?: string | null;
  /** Merge commit, once merged. */
  merged?: string | null;
  /** Bug rounds sent back from device QA. */
  rounds?: number;
  /** Fix rounds the tech lead asked for after a passing review (MAX_POLISH_ROUNDS at most). */
  polish?: number;
  /** Bug files already sent back. */
  bugs?: string[];
  /** Added to the developer's next prompt. */
  note?: string | null;
  /** Start the next worktree from main again (a bug round after a merge). */
  fresh?: boolean;
  /** A decision the tech lead owes this module (three strikes, or a review escalation); the lane waits for it. */
  lead?: { kind: 'strikes' | 'escalation'; round: number; text: string; review?: string | null } | null;
  /** The tech lead's decisions for this module, oldest first. */
  decisions?: LeadDecision[];
  /** Model the tech lead reassigned the module's next runs to. */
  model?: string | null;
  /** Checklist gap rounds sent back before merge (one at most; then it merges with the gaps shown in the Plan tab). */
  gaps?: number;
}

interface PhaseState {
  status: PhaseStatus;
  attempt: number;
  comment: string | null;
  startedAt: string | null;
  steps: Record<string, string>; // step id -> first session id of this attempt
  /** Times a step was re-run by itself because it ended without writing its files (or failed). */
  redo?: Record<string, number>;
  runs?: Record<string, RunState>;
  lanes?: Record<string, Lane>;
  gate: { decision: 'approved' | 'rejected'; at: string; comment: string | null; commit: string | null } | null;
  needId: string | null;
  /** Bypass the step cache for this run (manual retry, a rejected gate, or forced). */
  nocache?: boolean;
  /** Step cache key of an agent step, taken when it started (its result is stored under it). */
  keys?: Record<string, string>;
  /** Agent steps served from the step cache. */
  cached?: Record<string, boolean>;
  /** Agent steps whose result is already stored in the cache. */
  stored?: Record<string, boolean>;
  /** Your chat messages to a step's sessions (step id → oldest first): every later run of the step gets them. */
  messages?: Record<string, { text: string; at: string }[]>;
  /** One-off notes for a step's next run (the tech lead's consistency audit sends plan steps back with one). */
  notes?: Record<string, string>;
}
type State = Partial<Record<PhaseId, PhaseState>>;

const fresh = (): PhaseState => ({
  status: 'idle',
  attempt: 0,
  comment: null,
  startedAt: null,
  steps: {},
  gate: null,
  needId: null,
});

const ENDED = ['ended'];
const BAD = ['failed', 'stopped'];

/** A change the owner asked for after work exists: documents first, then only the affected modules amend. */
export interface ChangeRequest {
  id: string;
  title: string;
  instruction: string;
  note: ChangeNote;
  at: string;
  status: 'docs' | 'applied' | 'failed' | 'reverted';
  /** The documents agent's session (null: no document change, straight to the modules). */
  docsSession: string | null;
  /** Modules the owner named; the documents agent adds the ones it finds. */
  modules: string[];
  /** Commit before the change: Revert restores the documents from it. */
  head: string | null;
  /** What happened, one line per item (Pipeline › Changes and the chat). */
  result: string[];
  /** Modules sent back to amend (their lanes reopened). */
  amended?: string[];
}
const sid = (s: StepDef) => s.id ?? s.role;
const tail = (s: string, n = 4000) => (s.length > n ? `…${s.slice(-n)}` : s);

/** Test seams; the desktop app uses the defaults. */
export interface PipelineOptions {
  /** Run the machine check step (toolchain and dependencies) for real: the app sets it; tests leave it off. */
  machineCheck?: boolean;
  /** Memory › Pre-warm before a parallel batch: same-role steps wait for the first one's cache write. */
  prewarmBatch?: () => boolean;
  /** Absolute path of a CLI, or null when it is not installed. */
  resolveBin?: (name: string) => string | null;
  stackOf?: (appId: string) => AppStack;
  /** Commands for `check:*` steps; defaults to CHECKS by stack (setting `pipeline.checks.<stack>` overrides). */
  checks?: (stack: AppStack) => Command[];
  /** Whether an Android device is connected (default: `adb devices`, probed in the background). */
  deviceReady?: () => boolean;
  /** The device for in-process device steps (default: adb on this machine). */
  device?: () => Device | null;
  /** Step result cache (default: the engine's; none = every step runs). */
  cache?: TieredCache | null;
  /** Shared cross-app knowledge (default: the engine's): blueprints at merge, research at G2. */
  knowledge?: Knowledge | null;
  /** Pencil's active-document check before a `pencil` step starts (default: the engine's; null = no check). */
  pencilGuard?: PencilGuard | null;
  /**
   * One prompt line naming the optional services that aren't connected (agents use local or mock alternatives),
   * see ./requirements optionalServicesNoteFor. Default: none.
   */
  servicesNote?: (appId: string, phase: PhaseId) => string;
  /** A Mac that can build iOS (default: ./platforms hasMac). */
  mac?: () => boolean;
}

/** Roles whose prompts get the library-notes index and the Context7 instruction (see ./libdocs). */
export const LIBDOCS_ROLES = [
  'mobile-dev',
  'backend-dev',
  'supabase',
  'debugger',
  'qa-tests',
  'reviewer',
  'architect',
  'tech-lead',
];

type Status = 'none' | 'running' | 'done' | 'failed' | 'missing' | 'waiting';

/** How an app moves through its gates (setting `app.<id>.mode`): Guided stops at every gate (the default). */
export type AppMode = 'guided' | 'autopilot';

/** Gates autopilot may approve by itself. G6 (send to testers) and G7 (store submission) always wait for you. */
export const AUTOPILOT_GATES: GateId[] = ['G2', 'G3', 'G4', 'G5'];
/** Autopilot stops at this share of the app's (or the month's) budget. */
export const AUTOPILOT_BUDGET_PCT = 80;

export interface AutopilotInput {
  mode: AppMode;
  hold: boolean;
  gate: GateId | null;
  status: PhaseStatus;
  /** Script and merge runs that failed (tests, analyzer, scans) in this phase. */
  failedRuns: number;
  /** Modules whose fix loop stopped. */
  blockedLanes: number;
  /** Bug files still open in docs/08-bugs (Build). */
  openBugs: number;
  /** A module review that asked for changes. */
  reviewChanges: number;
  /** Open Needs you items for this app other than this gate's own approval. */
  needs: { type: string; title: string }[];
  /** Highest of the app's and the month's budget use, in percent. */
  budgetPct: number;
}

/**
 * Whether autopilot approves a gate now. It approves G2–G5 only when every check passes: tests green, review passed,
 * nothing blocking in Needs you, budget under 80%. It always stops for keys and secrets, accounts, budget at 80% or
 * more, the G6 send and the G7 submission, and while the app is on hold. Guided never approves.
 */
export function autopilotVerdict(i: AutopilotInput): { approve: boolean; reasons: string[] } {
  const reasons: string[] = [];
  if (i.mode !== 'autopilot') return { approve: false, reasons: ['Guided: you approve every gate'] };
  if (i.status !== 'gate' || !i.gate) return { approve: false, reasons: ['No gate is waiting'] };
  if (i.hold) reasons.push('The app is on hold');
  if (!AUTOPILOT_GATES.includes(i.gate))
    reasons.push(
      i.gate === 'G6' ? 'G6 sends a build to testers: always yours' : 'G7 submits to the stores: always yours',
    );
  if (i.failedRuns > 0) reasons.push(`${i.failedRuns} check${i.failedRuns === 1 ? '' : 's'} failed`);
  if (i.blockedLanes > 0) reasons.push(`${i.blockedLanes} module${i.blockedLanes === 1 ? ' is' : 's are'} blocked`);
  if (i.reviewChanges > 0) reasons.push('The review asked for changes');
  if (i.openBugs > 0) reasons.push(`${i.openBugs} bug${i.openBugs === 1 ? '' : 's'} still open`);
  const secret = i.needs.filter((n) => n.type === 'SECRET');
  const account = i.needs.filter((n) => n.type !== 'SECRET' && /account|login|sign.?in/i.test(`${n.title}`));
  const other = i.needs.length - secret.length - account.length;
  if (secret.length) reasons.push(`Needs a key or secret (${secret[0]!.title})`);
  if (account.length) reasons.push(`Needs an account (${account[0]!.title})`);
  if (other > 0) reasons.push(`${other} item${other === 1 ? '' : 's'} in Needs you`);
  if (i.budgetPct >= AUTOPILOT_BUDGET_PCT) reasons.push(`Budget at ${Math.round(i.budgetPct)}%`);
  return { approve: reasons.length === 0, reasons };
}

export function createPipeline(engine: Engine, opts: PipelineOptions = {}) {
  parallelSetting = () => engine.store.getSetting<boolean>('pipeline.parallelModules', true) !== false;
  /** Last checklist audit per app (the already-built adoption runs at most once a minute). */
  const adoptedAt = new Map<string, number>();
  /** Per app and role, the session that warms the shared prompt prefix for the rest of its parallel batch. */
  const warmLeaders = new Map<string, { id: string; at: number; warm?: boolean }>();
  const WARM_WAIT_MS = 120_000;
  /** How long a warmed prefix is taken to stay in the cache (the default prompt-cache lifetime). */
  const WARM_TTL_MS = 5 * 60_000;
  const { store, sessions, router } = engine;
  const key = (appId: string) => `app.${appId}.pipeline`;
  const load = (appId: string): State => store.getSetting<State>(key(appId), {});
  const save = (appId: string, s: State) => store.setSetting(key(appId), s);
  const appOf = (appId: string) => {
    const a = store.apps().find((x) => x.id === appId);
    if (!a) throw new Error('Unknown app');
    return a;
  };
  const resolveBin = (name: string): string | null =>
    opts.resolveBin ? opts.resolveBin(name) : (engine.resolveBin?.(name) ?? findBin(name) ?? null);
  const stackOf = (appId: string): AppStack => opts.stackOf?.(appId) ?? engine.stackOf?.(appId) ?? { ...DEFAULT_STACK };
  const checksOf = (stack: AppStack): Command[] =>
    opts.checks?.(stack) ??
    store.getSetting<Command[] | null>(`pipeline.checks.${stackKey(stack)}`, null) ??
    CHECKS[stackKey(stack)];
  const stepCache: TieredCache | null = opts.cache !== undefined ? opts.cache : (engine.cache ?? null);
  const knowledge: Knowledge | null = opts.knowledge !== undefined ? opts.knowledge : (engine.knowledge ?? null);
  const guard: PencilGuard | null = opts.pencilGuard !== undefined ? opts.pencilGuard : (engine.pencilGuard ?? null);
  // Pencil now has the app's design file active: start the design step that was waiting for it.
  guard?.onReady((id) => setTimeout(() => advance(id), 0));
  /** True while a step that holds Pencil must wait for the app's design file to be Pencil's active document. */
  const pencilWaits = (appId: string, appPath: string, step: StepDef): boolean =>
    !!guard && !!step.locks?.includes('pencil') && guard.check(appId, appPath).status !== 'ok';
  /**
   * True while design must wait for you to pick a logo: the logo step left concepts (docs/10-marketing/logos.json) and
   * none is picked yet (`app.<id>.logo`). One Needs-you item asks; picking it (naming.pickLogo) resumes the phase.
   * Off with `app.<id>.brandWait = false`.
   */
  /**
   * The name comes first: the logo step (and so every Pencil step after it) waits until the owner picks the app's
   * name in Marketing › Name and brand, so the logo, the screens and the store drafts all use the final name. Only
   * when the namer ran (names.json exists); setting app.<id>.nameWait = false skips it.
   */
  const nameWaits = (appId: string, appPath: string, step: StepDef, phaseId: string): boolean => {
    // The logo, and (for an app whose design has not started) every design and build step: you see and pick the
    // final name before any UI is drawn or built. An app already designed without a pick is not held back.
    const designStarted = () =>
      Object.keys(
        store.getSetting<Record<string, { steps?: Record<string, string> }>>(`app.${appId}.pipeline`, {})?.P4?.steps ??
          {},
      ).some((k) => /^(design-system|screens|design:research)/.test(k));
    const gated =
      sid(step) === 'brand:logos' ||
      ((phaseId === 'P4' || phaseId === 'P5') && (step.kind ?? 'agent') === 'agent' && !designStarted());
    if (!gated) return false;
    if (store.getSetting<boolean>(`app.${appId}.nameWait`, true) === false) return false;
    if (store.getSetting<string | null>(`app.${appId}.brandName`, null)) return false;
    if (!existsSync(join(appPath, NAMES_JSON))) return false;
    const key = `app.${appId}.nameNeed`;
    const open = store.getSetting<string | null>(key, null);
    if (!open || !store.needs().some((n) => n.id === open && n.status !== 'resolved')) {
      const app = appOf(appId);
      const need = store.openNeed({
        appId,
        type: 'DECISION',
        title: `Pick ${app.name}'s name`,
        link: `/apps/${appId}/marketing`,
        detail:
          'Design and the build wait for the final name, so the logo, every screen and the store listing use it. Pick one of the checked names here or in Marketing › Name and brand (keep the current one by picking it).',
      });
      store.setSetting(key, need.id);
      store.notify({
        appId,
        source: 'Rivet',
        text: `${app.name}: pick the app's name first. Design and the build start once it is chosen.`,
        link: `/apps/${appId}/marketing`,
      });
    }
    return true;
  };
  /**
   * Development waits for the owner's decisions and the app's required development keys (Workspace › Keys and
   * secrets), once the readiness list exists. One Needs-you item asks; answering calls advance. Setting
   * app.<id>.readyWait = false skips it.
   */
  /**
   * Plan asks the backend first: the PRD and the architecture wait until the owner picks it, so every document is
   * written for the backend they chose. Shipwright puts the question in docs/11-technical/readiness.json (the tech
   * lead's full list replaces it later and keeps the answer, which lives in app.<id>.decisions). Off with
   * app.<id>.stackAsk = false, or once the backend is answered.
   */
  const planWaits = (appId: string, appPath: string, step: StepDef): boolean => {
    const id = sid(step);
    if (id !== 'pm' && id !== 'architect') return false;
    if (store.getSetting<boolean>(`app.${appId}.stackAsk`, true) === false) return false;
    // Asked of the owner in every mode, Autopilot too: these choices are theirs.
    const file = join(appPath, READINESS_JSON);
    if (!readReadiness(appPath)?.decisions.some((d) => d.id === 'backend')) {
      mkdirSync(dirname(file), { recursive: true });
      const q = backendQuestion(stackOf(appId).backend);
      writeFileSync(file, `${JSON.stringify({ decisions: [q], keys: [], accounts: [] }, null, 2)}\n`);
    }
    const r = readinessState(appId, appPath, (k, f) => store.getSetting(k, f), { has: () => false });
    // The PM waits for the backend; the architect for every architecture question.
    const open = r.decisions.filter((d) => !d.answer && (id === 'pm' ? d.id === 'backend' : true));
    const key = `app.${appId}.planNeed`;
    const live = store.getSetting<string | null>(key, null);
    const isLive = !!live && store.needs().some((n) => n.id === live && n.status !== 'resolved');
    if (!open.length) {
      if (isLive && live) store.resolveNeed(live, 'Questions answered');
      return false;
    }
    const app = appOf(appId);
    const title =
      id === 'pm'
        ? `Pick ${app.name}'s backend before the plan is written`
        : `${open.length} architecture question${open.length === 1 ? '' : 's'} for ${app.name}`;
    const shown = isLive ? store.needs().find((n) => n.id === live)?.title : null;
    if (shown !== title) {
      if (isLive && live) store.resolveNeed(live, 'Replaced');
      const need = store.openNeed({
        appId,
        type: 'DECISION',
        title,
        link: `/apps/${appId}`,
        detail:
          'The architecture, the technical docs and the keys follow these answers. The Pipeline asks each question with what it is for; pick an option or write your own.',
      });
      store.setSetting(key, need.id);
      store.notify({
        appId,
        source: 'Rivet',
        text: `${title}. The plan is written once you answer them in the Pipeline.`,
        link: `/apps/${appId}`,
      });
    }
    return true;
  };
  const readyWaits = (appId: string, appPath: string, step: StepDef): boolean => {
    const id = sid(step);
    const devStep = id === 'foundation' || id.startsWith('dev:');
    // Running the app on a device needs every key; a module's development needs that module's keys.
    const runStep = id === 'device:flows' || id === 'qa-device';
    // Store, console and signing keys wait for the release build (development runs on mocks without them).
    const releaseStep = ['release:build', 'release:ios', 'distribute', 'submit'].includes(id);
    if (!devStep && !runStep && !releaseStep) return false;
    if (store.getSetting<boolean>(`app.${appId}.readyWait`, true) === false) return false;
    // Keys that are the same value as another key are copied from it first, so they are never asked for.
    if (engine.secrets)
      try {
        const sec = engine.secrets;
        syncSameAs(appId, appPath, {
          has: (n) => sec.has(n),
          read: (n) => (sec.has(n) ? (sec.inject({ v: n }).v ?? null) : null),
          set: (n, v) => sec.set(n, v),
        });
      } catch {
        /* asked for as before */
      }
    const r = readinessState(appId, appPath, (k, f) => store.getSetting(k, f), {
      has: (n) => engine.secrets?.has(n) ?? false,
    });
    if (!r.file) return false;
    const live = (key: string) => {
      const open = store.getSetting<string | null>(key, null);
      return open && store.needs().some((n) => n.id === open && n.status !== 'resolved') ? open : null;
    };
    const app = appOf(appId);

    // 1. Development waits for the owner's required decisions (the backend first).
    const dKey = `app.${appId}.readyNeed`;
    if (devStep && r.missing.decisions > 0) {
      if (!live(dKey)) {
        const n = r.missing.decisions;
        const need = store.openNeed({
          appId,
          type: 'DECISION',
          title: `Before Build: ${n} question${n === 1 ? '' : 's'} for ${app.name}`,
          link: `/apps/${appId}`,
          detail:
            'Development waits for your answers. The Pipeline asks each question with what it is for. Keys are asked later, when the module that uses them starts.',
        });
        store.setSetting(dKey, need.id);
        store.notify({
          appId,
          source: 'Rivet',
          text: `${app.name}: before Build, answer ${n} question${n === 1 ? '' : 's'}. Development starts once they are in.`,
          link: `/apps/${appId}`,
        });
      }
      return true;
    }
    const dOpen = live(dKey);
    if (dOpen) store.resolveNeed(dOpen, 'Questions answered');

    // 2. Keys, when this step needs them: its module's keys, or every key before the app runs on a device.
    const module = id.startsWith('dev:') ? id.slice(4) : runStep ? '*' : releaseStep ? 'release' : null;
    const kKey = `app.${appId}.keysNeed`;
    const wKey = `app.${appId}.keysWaiting`;
    // Every step waiting for keys joins one card (all their keys at once), so no module queues behind another's.
    const allKey = `app.${appId}.keysWaitingAll`;
    const all = { ...store.getSetting<Record<string, { label: string; names: string[] }>>(allKey, {}) };
    const missing = module ? keysMissing(r, module) : [];
    const publish = (added: { label: string; names: string[] } | null) => {
      store.setSetting(allKey, all);
      const steps = Object.keys(all);
      const old = live(kKey);
      if (!steps.length) {
        store.setSetting(wKey, null);
        if (old) store.resolveNeed(old, 'Keys are in');
        return;
      }
      const labels = [...new Set(steps.map((x) => all[x]?.label ?? x))];
      const names = [...new Set(steps.flatMap((x) => all[x]?.names ?? []))];
      const label = labels.length > 1 ? `${labels.slice(0, -1).join(', ')} and ${labels.at(-1)}` : (labels[0] ?? '');
      const prev = store.getSetting<{ step: string; label: string; names: string[] } | null>(wKey, null);
      store.setSetting(wKey, { step: steps.join(', '), label, names });
      if (old && prev && prev.names.join() === names.join() && prev.label === label) return;
      if (old) store.resolveNeed(old, 'Replaced');
      const need = store.openNeed({
        appId,
        type: 'SECRET',
        title: `${app.name} needs ${names.length} key${names.length === 1 ? '' : 's'} for ${label}`,
        link: `/apps/${appId}`,
        detail: `${names.join(', ')}. The Pipeline shows each with how to get it, and the recommended value where there is a choice; a key can be skipped (the code then uses a mock).`,
      });
      store.setSetting(kKey, need.id);
      if (added)
        store.notify({
          appId,
          source: 'Keys',
          text: `${app.name}: ${added.label} needs ${added.names.join(', ')}. Add them in the Pipeline, or skip one to use a mock.`,
          link: `/apps/${appId}`,
        });
    };
    if (!missing.length) {
      if (all[id]) {
        delete all[id];
        publish(null);
      }
      return false;
    }
    const label =
      module === '*'
        ? 'running the app on a device'
        : module === 'release'
          ? 'the release build'
          : (moduleRefs(appPath).find((m) => m.id === module)?.title ?? module ?? id);
    const names = missing.map((k) => k.name);
    if (all[id]?.names.join() !== names.join()) {
      all[id] = { label, names };
      publish(all[id] ?? null);
    } else if (!live(kKey)) publish(null);
    return true;
  };
  const brandWaits = (appId: string, appPath: string, step: StepDef): boolean => {
    if (!step.locks?.includes('pencil') || sid(step) === 'brand:logos') return false;
    if (store.getSetting<boolean>(`app.${appId}.brandWait`, true) === false) return false;
    if (store.getSetting<string | null>(`app.${appId}.logo`, null)) return false;
    // No concepts on disk: hold only when this phase has a logo step that already ran (its concepts went missing, so
    // design would start with no logo); an app without the logo step designs at once.
    if (!existsSync(join(appPath, LOGOS_JSON))) {
      const ran = store.getSetting<Record<string, { steps?: Record<string, string> }>>(`app.${appId}.pipeline`, {})?.P4
        ?.steps?.['brand:logos'];
      return !!ran;
    }
    const key = `app.${appId}.brandNeed`;
    const open = store.getSetting<string | null>(key, null);
    if (!open || !store.needs().some((n) => n.id === open && n.status === 'open')) {
      const app = appOf(appId);
      const need = store.openNeed({
        appId,
        type: 'DECISION',
        title: `Approve ${app.name}'s logo`,
        link: `/apps/${appId}/design`,
        detail:
          'Design starts once the logo is approved, so every screen and the app icon use it. Design › Logo: approve one of the concepts drawn in Pencil, or reject them to redraw with a note. The name stays in Marketing › Name and brand (optional).',
      });
      store.setSetting(key, need.id);
      store.notify({
        appId,
        source: 'Rivet',
        text: `${app.name}: the logo concepts are ready in Design. Approve one so design can start, or reject them to redraw.`,
        link: `/apps/${appId}/design`,
      });
    }
    return true;
  };
  /**
   * True while the session doctor waits for your answer about this step's latest session (`doctor.wait.<id>`, an
   * open Needs-you item): no blind re-run meanwhile; your answer resumes the session itself.
   */
  const doctorWaits = (first: string | undefined): boolean => {
    const s = first ? latest(first) : undefined;
    const needId = s ? store.getSetting<string | null>(`doctor.wait.${s.id}`, null) : null;
    return !!needId && store.needs().some((n) => n.id === needId);
  };
  /** The step cache is used unless it is off (`cache.steps`) or this run bypasses it. */
  const cacheOn = (st: PhaseState) =>
    !!stepCache && !st.nocache && store.getSetting<boolean>('cache.steps', true) !== false;
  /** Keys already looked up in Redis this run (a remote lookup happens once per key). */
  const probed = new Set<string>();
  /** Tokens and cost of a step's session chain (the session and its limit handoffs). */
  const chainTotals = (id: string) => {
    const all = allSessions();
    let cur = all.find((s) => s.id === id);
    let tokens = 0;
    let usd = 0;
    for (let i = 0; cur && i < 20; i++) {
      tokens += cur.freshTokens + cur.cacheReadTokens + cur.outputTokens;
      usd += cur.costUsd;
      const parent = cur;
      cur = all.find((s) => s.parentId === parent.id && s.lineage === 'handoff');
    }
    return { tokens, usd };
  };
  // Sessions are read once per pass; starting a session clears the cache so the new row is seen.
  let cache: SessionRow[] | null = null;
  const allSessions = () => {
    cache ??= store.sessions({ limit: 5000 });
    return cache;
  };
  const fresher = () => {
    cache = null;
  };

  /** Follows limit handoffs (another account) to the newest session of a step. */
  const follow = (id: string): { session: SessionRow | undefined; handoffs: number } => {
    const all = allSessions();
    let cur = all.find((s) => s.id === id);
    let handoffs = 0;
    for (; cur && handoffs < 20; handoffs++) {
      const child = all
        .filter((s) => s.parentId === cur?.id && s.lineage === 'handoff')
        .sort((a, b) => b.startedAt.localeCompare(a.startedAt))[0];
      if (!child) break;
      cur = child;
    }
    return { session: cur, handoffs };
  };
  const latest = (id: string) => follow(id).session;

  /** Tokens and cost of a step: its first session plus every retry, handoff and fork that came from it. */
  const chainUsage = (id: string | undefined) => {
    const u = { fresh: 0, cache: 0, output: 0, tokens: 0, usd: 0, sessions: 0 };
    if (!id) return u;
    const all = allSessions();
    const seen = new Set<string>();
    const queue = [id];
    while (queue.length && seen.size < 200) {
      const cur = queue.shift() as string;
      if (seen.has(cur)) continue;
      seen.add(cur);
      const s = all.find((x) => x.id === cur);
      if (!s) continue;
      u.fresh += s.freshTokens;
      u.cache += s.cacheReadTokens;
      u.output += s.outputTokens;
      u.usd += s.costUsd;
      u.sessions++;
      for (const c of all) if (c.parentId === cur) queue.push(c.id);
    }
    u.tokens = u.fresh + u.cache + u.output;
    return u;
  };

  /** Script runs in this process; a `running` run that isn't here was cut off by a restart and runs again. */
  const liveScripts = new Set<string>();

  // A connected Android device (adb devices), probed in the background every 15 s and cached.
  let probe = { at: 0, ok: false, busy: false };
  const deviceReady = (): boolean => {
    if (opts.deviceReady) return opts.deviceReady();
    if (!probe.busy && Date.now() - probe.at > 15_000) {
      probe.busy = true;
      const lab = localDevice();
      const emulatorOk = store.getSetting<boolean>('devices.allowEmulator', false);
      (lab
        ? lab.device.list().then((ds) => ds.some((d) => d.state === 'device' && (emulatorOk || !d.emulator)))
        : Promise.resolve(false)
      )
        .catch(() => false)
        .then((ok) => {
          const was = probe.ok;
          probe = { at: Date.now(), ok, busy: false };
          if (ok && !was) tick();
        });
    }
    return probe.ok;
  };

  const modulesOf = (appPath: string) => readModules(appPath);
  const stepsOf = (phase: PhaseDef, appId: string, st: PhaseState | undefined): StepDef[] => {
    // A step that is off counts as done for the steps after it (isDone), so Plan's steps keep their identity.
    if (!phase.build)
      return phase.steps.filter(
        (x) =>
          (!x.when || x.when(stackOf(appId))) &&
          !x.off?.({ id: appId, path: appOf(appId).path, setting: (k, d) => store.getSetting(k, d) }),
      );
    const app = appOf(appId);
    const built = phase.build({
      modules: modulesOf(app.path),
      stack: stackOf(appId),
      lanes: st?.lanes ?? {},
      parallel: parallelModules(app.path),
    });
    const gone = new Set(
      built
        .filter((x) => x.off?.({ id: appId, path: app.path, setting: (k, d) => store.getSetting(k, d) }))
        .map((x) => sid(x)),
    );
    if (!gone.size) return built;
    return built
      .filter((x) => !gone.has(sid(x)))
      .map((x) => (x.after?.some((a) => gone.has(a)) ? { ...x, after: x.after.filter((a) => !gone.has(a)) } : x));
  };
  const ctxOf = (appId: string, st: PhaseState): PromptCtx => {
    const app = appOf(appId);
    const stack = stackOf(appId);
    return {
      name: app.name,
      comment: st.comment,
      attempt: st.attempt,
      stack,
      main: existsSync(join(app.path, '.git')) ? mainBranch(app.path) : 'main',
      modules: modulesOf(app.path),
      checks:
        checksOf(stack)
          .map((c) => c.label)
          .join(', ') || 'the project checks',
      path: app.path,
      pen: guard?.designFile(appId, app.path) ?? penPath(app.path),
      bin: resolveBin,
      machine: {
        on: !!opts.machineCheck,
        autoInstall: !!opts.machineCheck && store.getSetting<boolean>('machine.autoInstall', true) !== false,
      },
      device: () => (opts.device ? opts.device() : (localDevice()?.device ?? null)),
      // A getter: it asks the keychain, so only steps that need it pay for it.
      get firebase() {
        return firebaseState(
          store.getSetting<{ appId?: string; groups?: string[] } | null>(`app.${appId}.firebase`, null),
          !!resolveBin('firebase'),
          !!engine.secrets?.has('FIREBASE_TOKEN'),
        );
      },
      storeConnect: {
        apple: store.getSetting<boolean>('store.connect.apple', false) === true,
        google: store.getSetting<boolean>('store.connect.google', false) === true,
      },
      customRules: store.getSetting<Rule[]>('store.rules.custom', []),
      brandName: store.getSetting<string | null>(`app.${appId}.brandName`, null),
      shared: knowledge && store.getSetting<boolean>('cache.shared', true) !== false ? knowledge.root : null,
      ios: iosStateOf(store, appId, platformsOf(app.path).includes('apple'), opts.mac ? opts.mac() : hasMac()),
      branches: {
        ...DEFAULT_BRANCHES,
        ...(store.getSetting<{ branches?: Partial<BranchModel> }>('github.settings', {}).branches ?? {}),
      },
    };
  };
  const dirOf = (app: { path: string }, step: StepDef) =>
    step.worktree && step.module ? worktreePath(app.path, step.module) : app.path;
  const laneOf = (st: PhaseState, m: string): Lane => {
    st.lanes ??= {};
    st.lanes[m] ??= { strikes: 0, failures: [] };
    return st.lanes[m];
  };
  const problems = (app: { path: string }, step: StepDef) => {
    const dir = dirOf(app, step);
    return [...missingOutputs(dir, step.writes), ...(step.verify?.(dir) ?? [])];
  };

  const statusOf = (appId: string, phase: PhaseDef, st: PhaseState, step: StepDef): Status => {
    const id = sid(step);
    const app = appOf(appId);
    // A merged module's worktree is gone; its lane is done.
    if (step.module && step.module !== 'foundation' && st.lanes?.[step.module]?.merged) return 'done';
    const run = st.runs?.[id];
    const kind = step.kind ?? 'agent';
    if (kind === 'agent') {
      const ses = st.steps[id];
      const s = ses ? latest(ses) : undefined;
      if (!s) return run?.status === 'waiting' ? 'waiting' : run?.status === 'skipped' ? 'done' : 'none';
      if (BAD.includes(s.state)) return 'failed';
      if (ENDED.includes(s.state)) return run?.status === 'done' || !problems(app, step).length ? 'done' : 'missing';
      return 'running';
    }
    if (!run || run.status === 'pending') return 'none';
    if (run.status === 'waiting') return 'waiting';
    if (run.status === 'running') {
      if (kind === 'merge' && run.session) {
        const s = latest(run.session);
        return s && !ENDED.includes(s.state) && !BAD.includes(s.state) ? 'running' : 'none';
      }
      return liveScripts.has(`${appId}/${phase.id}/${id}`) ? 'running' : 'none';
    }
    if (run.status === 'failed') return step.failOk ? 'done' : 'failed';
    return 'done';
  };

  /** Locks held by running steps, across every app. */
  const heldLocks = (): Set<string> => {
    const held = new Set<string>();
    for (const a of store.apps()) {
      let state: State;
      try {
        state = load(a.id);
      } catch {
        continue;
      }
      for (const phase of PHASES) {
        const st = state[phase.id];
        if (st?.status !== 'running') continue;
        let steps: StepDef[];
        try {
          steps = stepsOf(phase, a.id, st);
        } catch {
          continue;
        }
        for (const step of steps)
          if (step.locks?.length && statusOf(a.id, phase, st, step) === 'running')
            for (const l of step.locks) held.add(l);
      }
    }
    return held;
  };

  const notifyOnce = (appId: string, st: PhaseState, id: string, reason: string, text: string, link: string) => {
    st.runs ??= {};
    const prev = st.runs[id];
    if (prev?.status === 'waiting' && prev.reason === reason) return;
    st.runs[id] = { status: 'waiting', at: new Date().toISOString(), reason };
    store.notify({ appId, source: 'Rivet', text, link });
  };

  const services = (appId: string, phaseId: PhaseId): string => {
    try {
      const line = opts.servicesNote?.(appId, phaseId) ?? '';
      return line ? `\n\n${line}` : '';
    } catch {
      return '';
    }
  };

  /** Starts an agent step's session. Returns the session id, or null (and says why) when it could not start. */
  const startAgent = (
    appId: string,
    phase: PhaseDef,
    step: StepDef,
    st: PhaseState,
    note?: string,
  ): { id: string | null; error?: string } => {
    const app = appOf(appId);
    const id = sid(step);
    try {
      let cwd = app.path;
      if (step.worktree && step.module) {
        const lane = laneOf(st, step.module);
        cwd = ensureWorktree(app.path, step.module, !!lane.fresh);
        lane.fresh = false;
      }
      let providers: Record<string, SessionRow['cli']> | undefined;
      if (step.differFrom) {
        const other = st.steps[step.differFrom];
        const s = other ? latest(other) : undefined;
        const lockedTo = router.role(step.role).mustDifferFrom;
        if (s && lockedTo) providers = { [lockedTo]: s.cli };
      }
      const ctx = ctxOf(appId, st);
      const skills = `${skillsNote(step.role, ctx.stack)}${LIBDOCS_ROLES.includes(step.role) ? libdocsNote(app.path) : ''}`;
      // No Mac: Android only for now, iOS later through CI (./platforms).
      const plat = platformNote(ctx.stack, ctx.ios);
      // The tech lead reassigned this module to another model.
      const model = step.module ? (st.lanes?.[step.module]?.model ?? null) : null;
      const standing = store
        .getSetting<AppInstruction[]>(instructionsKey(appId), [])
        .filter((x) => x.active)
        .slice(-10);
      const rules = standing.length
        ? `\n\n## The owner's instructions for this app (they apply to every step; they win over the documents)\n${standing.map((x) => `- ${x.text}`).join('\n')}`
        : '';
      // Build agents: the keys rule, and Docker for a Node (or other container) backend.
      const buildRules =
        phase.id === 'P5' && (step.kind ?? 'agent') === 'agent' ? `\n\n${KEYS_RULE}${dockerNote(ctx.stack)}` : '';
      // Module work: what earlier runs already built and what is still open (zero tokens, from the code).
      let checklist = '';
      if (phase.id === 'P5' && step.module && (step.kind ?? 'agent') === 'agent')
        try {
          checklist = checklistBrief(
            writeChecklist(app.path, { runs: runStates(st) }).modules.find((m) => m.id === step.module),
          );
        } catch {
          checklist = ''; // a checklist that can't be read never blocks a step
        }
      const said = (st.messages?.[id] ?? []).slice(-5);
      const owner = said.length
        ? `\n\n## The owner's messages about this step, which still apply\n${said.map((m) => `- ${m.text}`).join('\n')}`
        : '';
      const { session } = sessions.start({
        appId,
        role: step.role,
        task: `${phase.id} ${step.title}${st.attempt > 1 ? ` (attempt ${st.attempt})` : ''}`,
        cwd,
        prompt: `${step.prompt(ctx)}${skills}${plat ? `\n\n${plat}` : ''}${services(appId, phase.id)}${buildRules}${checklist}${note ? `\n\n${note}` : ''}${rules}${owner}`,
        ...(providers ? { providers } : {}),
        ...(model && step.kind !== 'script' ? { modelId: model } : {}),
      });
      fresher();
      if (st.runs) delete st.runs[id];
      return { id: session.id };
    } catch (e) {
      fresher();
      const error = (e as Error).message;
      if (!phase.auto)
        store.notify({ appId, source: 'Rivet', text: `${phase.name}: could not start ${step.title}: ${error}` });
      return { id: null, error };
    }
  };

  /** Runs a script step in the background; the result lands in the state and advances the pipeline. */
  const startScript = (appId: string, phase: PhaseDef, step: StepDef, st: PhaseState, key?: string | null): void => {
    const app = appOf(appId);
    const id = sid(step);
    const token = randomUUID();
    let dir = app.path;
    if (step.worktree && step.module) {
      const lane = laneOf(st, step.module);
      dir = ensureWorktree(app.path, step.module, !!lane.fresh);
      lane.fresh = false;
    }
    const ctx = ctxOf(appId, st);
    const skipWhy = step.skip?.(ctx) ?? null;
    const commands = skipWhy ? [] : step.commands ? step.commands(ctx) : checksOf(ctx.stack);
    let env: NodeJS.ProcessEnv | undefined;
    if (step.secretsEnv && !skipWhy)
      try {
        env = { ...process.env, ...engine.secrets?.inject(step.secretsEnv) };
      } catch {
        env = undefined; // not stored: the CLI's own login is used
      }
    st.runs ??= {};
    st.runs[id] = { status: 'running', at: new Date().toISOString(), token, dir };
    const live = `${appId}/${phase.id}/${id}`;
    liveScripts.add(live);
    const done = (r: ScriptResult) => {
      liveScripts.delete(live);
      const state = load(appId);
      const cur = state[phase.id];
      if (!cur?.runs?.[id] || cur.runs[id]?.token !== token) return; // restarted meanwhile
      cur.runs[id] = {
        status: r.status,
        at: new Date().toISOString(),
        reason: r.reason,
        output: r.output,
        log: r.log,
        dir,
      };
      if (r.status === 'passed')
        try {
          step.onPass?.(ctx);
        } catch {
          /* best effort */
        }
      // A pass is reusable while the folder's tree and the commands stay the same.
      if (key && r.status === 'passed' && stepCache)
        stepCache.put(
          key,
          { status: 'passed', log: r.log, ms: r.ms, at: new Date().toISOString() } satisfies ScriptRecord,
          {
            tags: [`app:${appId}`],
            ttlMs: 30 * 86_400_000,
          },
        );
      save(appId, state);
      try {
        advance(appId);
      } catch {
        /* the next tick tries again */
      }
    };
    const exec: Promise<ScriptResult> = skipWhy
      ? Promise.resolve({ status: 'skipped', reason: skipWhy, output: '', log: '', ms: 0 })
      : step.run
        ? new Promise<ScriptResult>((res) => res((step.run as NonNullable<StepDef['run']>)(dir, ctx)))
        : runScript({
            cwd: dir,
            name: id.replace(':', '_'),
            commands,
            resolveBin,
            read: readOrNull,
            ...(env ? { env } : {}),
          });
    exec.then(done, (e: Error) => done({ status: 'failed', reason: e.message, output: e.message, log: '', ms: 0 }));
  };

  /** Clears a step so it runs again (its session stays in history). */
  const reset = (st: PhaseState, id: string) => {
    delete st.steps[id];
    if (st.runs) delete st.runs[id];
    if (st.keys) delete st.keys[id];
    if (st.cached) delete st.cached[id];
    if (st.stored) delete st.stored[id];
  };

  /** The step cache key of an agent step, from what it reads now. Null when it can't be cached. */
  const agentStepKey = (appId: string, step: StepDef, st: PhaseState, steps: StepDef[]): string | null => {
    if (!step.writes.length) return null; // nothing to check a cached result against (e.g. code-writing steps)
    const app = appOf(appId);
    const dir = dirOf(app, step);
    if (!existsSync(dir)) return null;
    const ctx = ctxOf(appId, st);
    const prompt = `${step.prompt(ctx)}${skillsNote(step.role, ctx.stack)}`;
    const r = router.role(step.role);
    const afterWrites = (step.after ?? []).flatMap((a) => steps.find((x) => sid(x) === a)?.writes ?? []);
    const tree = step.worktree ? treeKey(dir, step.writes) : null;
    if (step.worktree && !tree) return null;
    return agentKey({
      role: step.role,
      tier: `${r.models[0] ?? ''}:${r.effort}`,
      prompt,
      inputs: hashInputs(dir, [...docPathsIn(prompt), ...afterWrites], step.writes),
      tree,
    });
  };

  /**
   * Looks an agent step up in the cache. 'hit': the step is marked done with its earlier session (its files are
   * there, unchanged). 'probing': Redis is being asked (the step waits one pass). Otherwise the key to store the
   * result under once the step finishes.
   */
  const lookupAgent = (
    appId: string,
    step: StepDef,
    st: PhaseState,
    steps: StepDef[],
  ): 'hit' | 'probing' | { key: string | null } => {
    if (!stepCache) return { key: null };
    let key: string | null;
    try {
      key = agentStepKey(appId, step, st, steps);
    } catch {
      key = null;
    }
    if (!key) return { key: null };
    const rec = stepCache.peek<StepRecord>(key);
    if (!rec) {
      if (stepCache.hasRemote && !probed.has(key)) {
        probed.add(key);
        void stepCache.get(key).then(
          (v) => v && advance(appId),
          () => undefined,
        );
        return 'probing';
      }
      return { key };
    }
    const app = appOf(appId);
    const id = sid(step);
    const dir = dirOf(app, step);
    if (!store.session(rec.sessionId) || !sameOutputs(hashOutputs(dir, step.writes), rec.outputs)) return { key };
    if (problems(app, step).length) return { key };
    st.steps[id] = rec.sessionId;
    st.cached ??= {};
    st.cached[id] = true;
    st.stored ??= {};
    st.stored[id] = true;
    if (st.runs) delete st.runs[id];
    store.addCacheSaving({ appId, kind: 'step', tokens: rec.tokens, usd: rec.usd });
    store.event(
      'pipeline.step_cached',
      { step: id, sessionId: rec.sessionId, tokens: rec.tokens },
      { appId, subject: id },
    );
    return 'hit';
  };

  /** Stores a finished agent step under the key it started with. */
  const storeAgent = (appId: string, step: StepDef, st: PhaseState): void => {
    const id = sid(step);
    const key = st.keys?.[id];
    const ses = st.steps[id];
    if (!stepCache || !key || !ses || st.stored?.[id] || st.cached?.[id]) return;
    const app = appOf(appId);
    const outputs = hashOutputs(dirOf(app, step), step.writes);
    st.stored ??= {};
    st.stored[id] = true;
    if (!Object.keys(outputs).length) return;
    const { tokens, usd } = chainTotals(ses);
    const rec: StepRecord = { sessionId: ses, role: step.role, outputs, tokens, usd, at: new Date().toISOString() };
    stepCache.put(key, rec, { tags: [`app:${appId}`, `role:${step.role}`], ttlMs: 30 * 86_400_000 });
  };

  /** A script step whose folder and commands match an earlier pass is passed again without running. */
  const lookupScript = (
    appId: string,
    step: StepDef,
    st: PhaseState,
  ): { hit: boolean; key: string | null; dir: string } => {
    const app = appOf(appId);
    const dir = dirOf(app, step);
    if (!stepCache || !existsSync(dir)) return { hit: false, key: null, dir };
    const ctx = ctxOf(appId, st);
    const commands = step.commands ? step.commands(ctx) : checksOf(ctx.stack);
    // The stack checks (analyze, test, format) don't read docs/, so documents written later don't miss the cache;
    // scanners do read everything.
    const tree = treeKey(dir, step.commands ? [] : ['docs']);
    if (!tree) return { hit: false, key: null, dir };
    const key = scriptKey(tree, commands);
    const rec = stepCache.peek<ScriptRecord>(key);
    if (!rec || rec.status !== 'passed' || (rec.log && !existsSync(join(dir, rec.log))))
      return { hit: false, key, dir };
    st.runs ??= {};
    st.runs[sid(step)] = {
      status: 'passed',
      at: new Date().toISOString(),
      reason: 'cached: same code and commands passed before',
      log: rec.log,
      dir,
      cached: true,
    };
    store.addCacheSaving({ appId, kind: 'script' });
    return { hit: true, key, dir };
  };

  /**
   * A module's checks or review failed: strikes 1-2 re-run its developer with the failure, strike 3 hands it to
   * the debugger with every failure so far, after that only this module is blocked.
   */
  const strike = (appId: string, st: PhaseState, m: string, text: string, what: string): void => {
    const app = appOf(appId);
    const lane = laneOf(st, m);
    lane.strikes += 1;
    lane.failures.push(tail(text));
    const devId = m === 'foundation' ? 'foundation' : `dev:${m}`;
    reset(st, m === 'foundation' ? 'check:foundation' : `check:${m}`);
    if (m !== 'foundation') reset(st, `review:${m}`);
    const link = `/apps/${appId}`;
    if (lane.strikes < MAX_STRIKES) {
      lane.note = `IMPORTANT: ${what} failed (strike ${lane.strikes} of ${MAX_STRIKES}). Fix the cause, then run the checks again before you reply:\n\n${tail(text)}`;
      reset(st, devId);
    } else if (lane.strikes === MAX_STRIKES) {
      lane.note = `The three failures, oldest first:\n\n${lane.failures.map((f, i) => `### Failure ${i + 1}\n${f}`).join('\n\n')}`;
      reset(st, devId);
      // The tech lead decides the handoff (retry with guidance, another model, or you) before the debugger starts.
      lane.lead = { kind: 'strikes', round: (lane.decisions?.length ?? 0) + 1, text: lane.note };
      reset(st, `lead:${m}`);
      store.notify({
        appId,
        source: 'Rivet',
        text: `${app.name}: ${m} failed its checks three times. The tech lead decides the debugger handoff from all three failures.`,
        link,
      });
    } else blockLane(appId, st, m, `${what} still failed after the debugger`);
  };

  /** Applies the tech lead's decision for a module once its `lead:<m>` step is done. */
  const applyLead = (appId: string, st: PhaseState, m: string): void => {
    const app = appOf(appId);
    const lane = laneOf(st, m);
    const pending = lane.lead;
    if (!pending) return;
    const d = readLeadDecision(app.path, m, pending.round);
    const decision: LeadDecision = { module: m, kind: pending.kind, ...d, at: new Date().toISOString() };
    // "accept" only settles an escalation; after three strikes it means "retry".
    if (pending.kind === 'strikes' && decision.decision === 'accept') decision.decision = 'retry';
    lane.decisions = [...(lane.decisions ?? []), decision];
    lane.lead = null;
    reset(st, `lead:${m}`);
    const guidance = decision.guidance ? `\n\nThe tech lead's guidance:\n${decision.guidance}` : '';
    if (decision.decision === 'reassign' && decision.model) lane.model = decision.model;
    const devId = m === 'foundation' ? 'foundation' : `dev:${m}`;
    if (decision.decision === 'escalate') {
      blockLane(appId, st, m, `the tech lead escalated it to you: ${decision.guidance || 'see the decision file'}`);
      store.openNeed({
        appId,
        type: 'DECISION',
        title: `Tech lead: decide on module ${m}`,
        link: `/apps/${appId}`,
        detail: `${app.name}: ${decision.guidance || `the tech lead could not settle module ${m}`}. Answer in the Pipeline (retry the module with a note).`,
      });
      return;
    }
    if (pending.kind === 'strikes') {
      lane.debugger = true;
      lane.note = `${lane.note ?? pending.text}${guidance}`;
      reset(st, devId);
      store.notify({
        appId,
        source: 'Rivet',
        text: `${app.name}: the tech lead hands ${m} to the debugger${decision.decision === 'reassign' && decision.model ? ` on ${decision.model}` : ''}.`,
        link: `/apps/${appId}`,
      });
      return;
    }
    // An escalation from the review.
    if (decision.decision === 'accept') {
      if (pending.review) strike(appId, st, m, pending.review, 'The review');
      return;
    }
    if (!pending.review) {
      // The review passed and only escalated a question: a narrow change the tech lead asks for before merge is a
      // fix round, not a failure. Counting it as a strike blocked modules whose code was done.
      lane.polish = (lane.polish ?? 0) + 1;
      if (lane.polish > MAX_POLISH_ROUNDS) {
        blockLane(
          appId,
          st,
          m,
          `the review passed, but the tech lead asked for changes ${lane.polish} times: decide in the Pipeline (retry with a note, or accept)`,
        );
        return;
      }
      lane.note = `The review passed. Before merge the tech lead asks for this narrow change (fix round ${lane.polish} of ${MAX_POLISH_ROUNDS}); change only what it lists and keep the reviewed code:${guidance}`;
      reset(st, devId);
      reset(st, `check:${m}`);
      reset(st, `review:${m}`);
      store.notify({
        appId,
        source: 'Rivet',
        text: `${app.name}: ${m} passed its review; the tech lead asked for one narrow change before merge (fix round ${lane.polish} of ${MAX_POLISH_ROUNDS}).`,
        link: `/apps/${appId}`,
      });
      return;
    }
    strike(appId, st, m, `${pending.review ?? pending.text}${guidance}`, 'The review (tech lead)');
  };

  const blockLane = (appId: string, st: PhaseState, m: string, reason: string) => {
    const app = appOf(appId);
    const lane = laneOf(st, m);
    if (lane.blocked) return;
    lane.blocked = reason;
    store.notify({
      appId,
      source: 'Rivet',
      text:
        m === 'foundation'
          ? `${app.name}: the foundation is blocked: ${reason}. Modules can't start; open the Pipeline to retry.`
          : `${app.name}: module ${m} is blocked: ${reason}. The other modules go on; retry it from the Pipeline.`,
      link: `/apps/${appId}`,
    });
  };

  /** Files a merge brought in, relative to the app (for the module's blueprint). */
  const mergedFiles = (appPath: string, commit: string): string[] => {
    try {
      return git(appPath, ['diff', '--name-only', `${commit}^1`, commit])
        .split('\n')
        .filter(Boolean);
    } catch {
      return [];
    }
  };

  /** Shares a merged module with later apps: shared/blueprints/<kind>/<appId>.md. Never blocks the merge. */
  const writeBlueprint = (appId: string, m: string, commit: string, lane: Lane) => {
    if (!knowledge || store.getSetting<boolean>('cache.shared', true) === false) return;
    try {
      const app = appOf(appId);
      const def = modulesOf(app.path).find((x) => x.id === m) ?? { id: m, title: m, file: `docs/05-modules/${m}.md` };
      const s = stackOf(appId);
      knowledge.writeBlueprint({
        appId,
        appName: app.name,
        appPath: app.path,
        module: def,
        commit,
        stack: [s.mobile ?? 'no mobile', s.mobile === 'flutter' ? s.flutterState : null, s.backend, s.web]
          .filter(Boolean)
          .join(' · '),
        failures: lane.failures,
        files: mergedFiles(app.path, commit),
      });
    } catch {
      /* sharing is best effort */
    }
  };

  /** Merges a reviewed module into main; a conflict starts a merge-fix session in its worktree. */
  const runMerge = (
    appId: string,
    phase: PhaseDef,
    step: StepDef,
    st: PhaseState,
  ): 'merged' | 'fixing' | 'blocked' | 'gaps' => {
    const app = appOf(appId);
    const m = step.module as string;
    const id = sid(step);
    const lane = laneOf(st, m);
    st.runs ??= {};
    // The checklist gate: every acceptance criterion needs a test that names its id. One round goes back to the
    // developer with exactly the open ones; after that it merges and the Modules tab lists what is still open.
    if (!lane.gaps && store.getSetting<boolean>('pipeline.checklistGate', true) !== false) {
      let gaps: { id: string; text: string }[] = [];
      try {
        const mod = writeChecklist(app.path, { runs: runStates(st) }).modules.find((x) => x.id === m);
        gaps = mod ? openCriteria(mod) : [];
      } catch {
        gaps = [];
      }
      if (gaps.length) {
        lane.gaps = 1;
        lane.note = `Before merge, the module checklist still has ${gaps.length} acceptance criteria that no test proves. Build what is missing for each and add a test whose name includes its id (e.g. \`test('${gaps[0]!.id} …')\`). Keep the reviewed code; change only what these need:\n${gaps.map((g) => `- ${g.id} ${g.text}`).join('\n')}`;
        for (const x of [`dev:${m}`, `tests:${m}`, `check:${m}`, `review:${m}`]) reset(st, x);
        store.notify({
          appId,
          source: 'Rivet',
          text: `${app.name}: ${m} passed review, but ${gaps.length} acceptance criteria have no test yet. One round goes back to build them before merge (see the Modules tab).`,
          link: `/apps/${appId}/modules`,
        });
        return 'gaps';
      }
    }
    const res = mergeModule(app.path, m);
    if (res.ok) {
      removeWorktree(app.path, m);
      lane.merged = res.commit;
      // Source control listens (./github): develop is pushed after each module merge.
      store.event('module.merged', { module: m, commit: res.commit }, { appId });
      writeBlueprint(appId, m, res.commit, lane);
      st.runs[id] = { status: 'done', at: new Date().toISOString() };
      store.notify({
        appId,
        source: 'Rivet',
        text:
          m === 'admin'
            ? `${app.name}: the admin panel is built. See it in the Admin tab.`
            : `${app.name}: module ${m} is merged into ${mainBranch(app.path)}.`,
        link: m === 'admin' ? `/apps/${appId}/admin` : `/apps/${appId}`,
      });
      return 'merged';
    }
    const tries = (st.runs[id]?.tries ?? 0) + 1;
    if (tries > MAX_MERGE_FIX) {
      st.runs[id] = { status: 'failed', at: new Date().toISOString(), reason: res.message, tries };
      blockLane(appId, st, m, `merge conflicts remain after ${MAX_MERGE_FIX} merge-fix sessions`);
      return 'blocked';
    }
    const main = mainBranch(app.path);
    const fix: StepDef = {
      id,
      role: 'mobile-dev',
      module: m,
      worktree: true,
      title: `Build · Merge-fix · ${m}`,
      writes: [],
      prompt: (c) =>
        `Module ${m} of ${c.name} conflicts with ${main}. In this worktree (branch module/${m}) run \`git merge ${main}\`, resolve every conflict keeping both sides' intent (${main} has the modules merged since you branched), run the checks (${c.checks}), and commit the merge.
Conflicting files: ${res.conflicts.join(', ') || 'see git status'}.
${BUILD_RULES}`,
    };
    const started = startAgent(appId, phase, fix, st);
    if (!started.id) {
      st.runs[id] = { status: 'pending', at: new Date().toISOString(), reason: started.error, tries: tries - 1 };
      return 'fixing';
    }
    st.runs[id] = { status: 'running', at: new Date().toISOString(), session: started.id, tries };
    store.notify({
      appId,
      source: 'Rivet',
      text: `${app.name}: module ${m} conflicts with ${main}. A merge-fix session is resolving it.`,
      link: `/agents/sessions?id=${started.id}`,
    });
    return 'fixing';
  };

  /** After the build: bugs from device QA and security go back to their module's fix loop (2 rounds at most). */
  const sendBugsBack = (appId: string, st: PhaseState, steps: StepDef[]): boolean => {
    const app = appOf(appId);
    const modules = new Set(steps.filter((s) => s.id?.startsWith('dev:')).map((s) => s.module as string));
    const byModule = new Map<string, { file: string; title: string }[]>();
    for (const b of openBugs(app.path)) {
      if (!b.module || !modules.has(b.module)) continue;
      const lane = laneOf(st, b.module);
      if (lane.bugs?.includes(b.file)) continue;
      byModule.set(b.module, [...(byModule.get(b.module) ?? []), b]);
    }
    let reopened = false;
    for (const [m, bugs] of byModule) {
      const lane = laneOf(st, m);
      if ((lane.rounds ?? 0) >= MAX_BUG_ROUNDS) continue;
      lane.rounds = (lane.rounds ?? 0) + 1;
      lane.bugs = [...(lane.bugs ?? []), ...bugs.map((b) => b.file)];
      Object.assign(lane, { strikes: 0, failures: [], debugger: false, merged: null, blocked: null, fresh: true });
      lane.note = `Fix these bugs found after the build (round ${lane.rounds} of ${MAX_BUG_ROUNDS}); read each file, fix the cause, add a regression test, and set its status: fixed:\n${bugs.map((b) => `- ${b.file}: ${b.title}`).join('\n')}`;
      for (const id of [`dev:${m}`, `check:${m}`, `review:${m}`, `merge:${m}`]) reset(st, id);
      reopened = true;
      store.notify({
        appId,
        source: 'Rivet',
        text: `${app.name}: ${bugs.length} bug${bugs.length === 1 ? '' : 's'} in ${m}. Its fix loop runs again (round ${lane.rounds} of ${MAX_BUG_ROUNDS}).`,
        link: `/apps/${appId}`,
      });
    }
    if (reopened) reset(st, 'qa-device');
    return reopened;
  };

  /** One pass over a running phase. Returns true when something changed that may let more steps start. */
  const pass = (
    appId: string,
    phase: PhaseDef,
    st: PhaseState,
    held: Set<string>,
  ): { changed: boolean; again: boolean } => {
    const app = appOf(appId);
    const steps = stepsOf(phase, appId, st);
    const ids = new Set(steps.map(sid));
    const status = (step: StepDef) => statusOf(appId, phase, st, step);
    const byId = new Map(steps.map((s) => [sid(s), s]));
    const isDone = (id: string) => {
      const s = byId.get(id);
      return !s || status(s) === 'done'; // a step that no longer exists (module removed) doesn't hold others up
    };
    let changed = false;
    let again = false;
    let busy = false;
    const stuck: string[] = [];

    // Already built: a module merged earlier whose checklist is fully proven (and with no change, bug or review
    // note for it now) is adopted as merged instead of being built again. Audited at most once a minute.
    if (phase.id === 'P5' && Date.now() - (adoptedAt.get(appId) ?? 0) > 60_000) {
      adoptedAt.set(appId, Date.now());
      try {
        const built = writeChecklist(app.path, { runs: runStates(st) }).modules.filter(
          (m) => m.state === 'done' && m.merged && !m.building,
        );
        const adopted: string[] = [];
        for (const m of built) {
          if (!byId.has(`dev:${m.id}`)) continue;
          const lane = laneOf(st, m.id);
          if (lane.merged || lane.note || lane.blocked || lane.lead) continue;
          lane.merged = m.merged;
          adopted.push(m.id);
        }
        if (adopted.length) {
          changed = true;
          store.notify({
            appId,
            source: 'Rivet',
            text: `${app.name}: ${adopted.join(', ')} ${adopted.length === 1 ? 'was' : 'were'} already built and merged, with every checklist item proven by a test, so ${adopted.length === 1 ? 'it is' : 'they are'} not built again.`,
            link: `/apps/${appId}/modules`,
          });
        }
      } catch {
        /* the audit is a convenience: the lanes run as before */
      }
    }

    for (const step of steps) {
      if (step.atGate) continue; // runs when you approve the gate
      const id = sid(step);
      const kind = step.kind ?? 'agent';
      const lane = step.module ? st.lanes?.[step.module] : undefined;
      if (lane?.blocked) {
        stuck.push(step.title);
        continue;
      }
      const s = status(step);
      if (s === 'running') {
        busy = true;
        continue;
      }
      if (s === 'done') {
        if (kind === 'agent' && st.keys?.[id] && !st.stored?.[id]) {
          try {
            storeAgent(appId, step, st);
            changed = true;
          } catch {
            /* caching is best effort */
          }
        }
        // First time an agent step is seen done: commit worktree work, read a review's verdict.
        // (An agent step skipped by `agentSkip` keeps its 'skipped' run and reason.)
        if (kind === 'agent' && phase.auto && st.runs?.[id]?.status !== 'done' && st.runs?.[id]?.status !== 'skipped') {
          st.runs ??= {};
          st.runs[id] = { status: 'done', at: new Date().toISOString() };
          changed = true;
          if (step.worktree && step.module) {
            try {
              commitAll(worktreePath(app.path, step.module), stepCommitMessage(step));
            } catch {
              /* nothing to commit, or the worktree is gone */
            }
          }
          if (step.module === 'foundation') {
            try {
              ensureRepo(app.path);
              commitAll(
                app.path,
                conventionalMessage({
                  type: 'feat',
                  scope: 'foundation',
                  subject: 'set up the app foundation',
                  role: step.role,
                }),
              );
            } catch {
              /* committed at the next merge */
            }
          }
          if (id.startsWith('review:') && step.module) {
            const verdict = readReview(dirOf(app, step), step.module);
            if (verdict.escalate.length) {
              // Not the module's call: the tech lead decides before anything else happens to this lane.
              const lane = laneOf(st, step.module);
              lane.lead = {
                kind: 'escalation',
                round: (lane.decisions?.length ?? 0) + 1,
                text: `The review escalated:\n${JSON.stringify(verdict.escalate, null, 2)}`,
                review: verdict.changes ? verdict.text : null,
              };
              reset(st, `lead:${step.module}`);
              again = true;
            } else if (verdict.changes) {
              strike(appId, st, step.module, verdict.text, 'The review');
              again = true;
            }
          }
          if (id.startsWith('lead:') && step.module) {
            applyLead(appId, st, step.module);
            again = true;
          }
        }
        if (
          kind === 'agent' &&
          !phase.auto &&
          step.onDone &&
          st.runs?.[id]?.status !== 'done' &&
          st.runs?.[id]?.status !== 'skipped'
        ) {
          st.runs ??= {};
          st.runs[id] = { status: 'done', at: new Date().toISOString() };
          changed = true;
          let r: ReturnType<NonNullable<StepDef['onDone']>>;
          try {
            r = step.onDone(dirOf(app, step), ctxOf(appId, st));
          } catch {
            r = undefined; // a broken hook never stops the phase
          }
          const rounds = st.redo?.[`${id}:rounds`] ?? 0;
          const redo = (r?.redo ?? []).filter((x) => ids.has(x.step));
          if (redo.length && rounds < MAX_CONSISTENCY_ROUNDS) {
            st.redo ??= {};
            st.redo[`${id}:rounds`] = rounds + 1;
            st.notes ??= {};
            for (const x of redo) {
              reset(st, x.step);
              st.notes[x.step] = x.note;
            }
            reset(st, id); // the audit runs again after the fixes
            store.notify({
              appId,
              source: 'Rivet',
              text: `${app.name}: the tech lead sent ${redo.map((x) => x.step).join(', ')} back with blocking issues; ${step.title} runs again after.`,
              link: `/apps/${appId}`,
            });
            again = true;
          }
        }
        continue;
      }
      if (s === 'missing' || s === 'failed') {
        const missing = s === 'missing' ? problems(app, step) : [];
        st.redo ??= {};
        const n = st.redo[id] ?? 0;
        const canRedo = kind === 'agent' && (s === 'missing' || phase.auto) && n < MAX_REDO;
        if (kind === 'script' && s === 'failed' && step.module) {
          const run = st.runs?.[id];
          strike(
            appId,
            st,
            step.module,
            `${run?.reason ?? 'checks failed'}\n${run?.output ?? ''}\nFull log: ${run?.log ?? ''}`,
            'The checks',
          );
          changed = true;
          again = true;
          continue;
        }
        if (kind === 'agent' && doctorWaits(st.steps[id])) {
          busy = true; // the doctor asked you; your answer resumes the session
          continue;
        }
        if (canRedo && pencilWaits(appId, app.path, step)) {
          busy = true;
          continue;
        }
        if (canRedo) {
          st.redo[id] = n + 1;
          const note =
            s === 'missing'
              ? `IMPORTANT: a previous run of this step ended without writing ${missing.join(', ')}. Write exactly the files listed in this task, at exactly those paths, before you reply. Do not write other files instead.`
              : 'IMPORTANT: a previous run of this step failed before it finished. Check .shipwright/progress.md and the files already written, then finish the task.';
          const started = startAgent(appId, phase, step, st, `${lane?.note ? `${lane.note}\n\n` : ''}${note}`);
          store.notify({
            appId,
            source: 'Rivet',
            text: `${app.name}: ${step.title} ${s === 'missing' ? `ended without ${missing.join(', ')}` : 'failed'}. Running it again by itself (${n + 1} of ${MAX_REDO}).`,
            link: started.id ? `/agents/sessions?id=${started.id}` : `/apps/${appId}`,
          });
          if (started.id) {
            st.steps[id] = started.id;
            busy = true;
            if (step.locks) for (const l of step.locks) held.add(l);
          } else stuck.push(step.title);
          changed = true;
          continue;
        }
        if (phase.auto && step.module && step.module !== 'foundation') {
          blockLane(
            appId,
            st,
            step.module,
            `${step.title} ${s === 'missing' ? `ended without ${missing.join(', ')}` : 'failed'} after ${MAX_REDO} automatic re-runs`,
          );
          changed = true;
        }
        stuck.push(step.title);
        continue;
      }
      // none or waiting: start it when everything before it is done.
      if (lane?.lead && id !== `lead:${step.module}`) {
        busy = true; // the tech lead decides this module first
        continue;
      }
      if (!(step.after ?? []).every(isDone)) continue;
      if (step.locks?.some((l) => held.has(l))) {
        busy = true; // queued behind another step holding the same resource
        continue;
      }
      if (nameWaits(appId, app.path, step, phase.id)) {
        busy = true; // waiting for the owner's name pick (Needs-you); picking it calls advance
        continue;
      }
      if (planWaits(appId, app.path, step)) {
        busy = true; // waiting for the owner's backend choice before the plan is written (Needs-you)
        continue;
      }
      if (readyWaits(appId, app.path, step)) {
        busy = true; // waiting for the owner's decisions and keys (Needs-you); saving them calls advance
        continue;
      }
      if (brandWaits(appId, app.path, step)) {
        busy = true; // waiting for the owner's logo pick (Needs-you); picking it calls advance
        continue;
      }
      if (pencilWaits(appId, app.path, step)) {
        busy = true; // Pencil's active document isn't this app's design file yet; the guard re-checks every 30 s
        continue;
      }
      if (kind === 'merge') {
        if (held.has(`merge@${appId}`)) {
          busy = true;
          continue;
        }
        const run = st.runs?.[id];
        if (run?.status === 'running' && run.session) {
          // The merge-fix session ended: check the module again, then merge.
          const s2 = latest(run.session);
          if (s2 && BAD.includes(s2.state) && (run.tries ?? 0) >= MAX_MERGE_FIX) {
            blockLane(appId, st, step.module as string, 'the merge-fix session failed');
            changed = true;
            continue;
          }
          st.runs ??= {};
          st.runs[id] = { status: 'pending', at: new Date().toISOString(), tries: run.tries ?? 1 };
          reset(st, `check:${step.module}`);
          changed = true;
          again = true;
          continue;
        }
        const r = runMerge(appId, phase, step, st);
        changed = true;
        if (r === 'merged' || r === 'gaps') again = true;
        if (r === 'fixing') {
          held.add(`merge@${appId}`);
          busy = true;
        }
        continue;
      }
      if (step.needsDevice && !deviceReady()) {
        // No emulator is opened: the owner connects their phone, and testing starts by itself once it shows up.
        notifyOnce(
          appId,
          st,
          id,
          'connect your phone',
          `${app.name}: connect your Android phone (USB debugging on) to test the build. ${step.title} starts by itself once it is connected.`,
          '/devices',
        );
        const nKey = `app.${appId}.deviceNeed`;
        const open = store.getSetting<string | null>(nKey, null);
        if (!open || !store.needs().some((n) => n.id === open && n.status === 'open')) {
          const need = store.openNeed({
            appId,
            type: 'HUMAN_ONLY',
            title: `Connect your phone to test ${app.name}`,
            link: '/devices',
            detail: `${step.title} is waiting for an Android phone with USB debugging on. Plug it in and testing starts by itself; no emulator is opened.`,
          });
          store.setSetting(nKey, need.id);
        }
        busy = true;
        changed = true;
        continue;
      }
      if (step.needsDevice) {
        const nKey = `app.${appId}.deviceNeed`;
        const open = store.getSetting<string | null>(nKey, null);
        if (open) {
          if (store.needs().some((n) => n.id === open && n.status === 'open'))
            store.resolveNeed(open, 'Phone connected');
          store.setSetting(nKey, null);
        }
      }
      if (kind === 'script') {
        let key: string | null = null;
        if (cacheOn(st) && !step.run && !step.skip && !step.nocache) {
          try {
            const r = lookupScript(appId, step, st);
            if (r.hit) {
              changed = true;
              again = true;
              continue;
            }
            key = r.key;
          } catch {
            key = null;
          }
        }
        // Parallel lanes: bring the module branch up to date with the main branch (the modules it uses merged
        // meanwhile) before its checks. A conflict goes back to the developer, with the files, to resolve.
        if (step.id?.startsWith('check:') && step.module && step.module !== 'foundation' && parallelModules(app.path)) {
          const sync = syncWithMain(app.path, step.module);
          if (!sync.ok) {
            const lane = laneOf(st, step.module);
            lane.note = `Merging ${mainBranch(app.path)} into module/${step.module} conflicts in: ${sync.conflicts.join(', ') || sync.message}. The merge is in progress in your worktree: resolve each conflict (keep both sides' intent), run the checks, and commit.`;
            for (const x of [`dev:${step.module}`, `tests:${step.module}`]) reset(st, x);
            changed = true;
            again = true;
            continue;
          }
        }
        startScript(appId, phase, step, st, key);
        busy = true;
        changed = true;
        continue;
      }
      let skipWhy: string | null = null;
      try {
        skipWhy = step.agentSkip?.(dirOf(app, step), ctxOf(appId, st)) ?? null;
      } catch {
        skipWhy = null; // a broken check never skips work
      }
      if (skipWhy) {
        st.runs ??= {};
        st.runs[id] = { status: 'skipped', at: new Date().toISOString(), reason: skipWhy };
        changed = true;
        again = true;
        continue;
      }
      const note = lane?.note ?? st.notes?.[id] ?? undefined;
      // Step cache: not for fix-loop runs (a note), steps you sent messages to, the debugger, or runs that bypass it.
      let key: string | null = null;
      // A cached result was made without the owner's standing instructions: run the step for real when there are any.
      const instructed = store.getSetting<AppInstruction[]>(instructionsKey(appId), []).some((x) => x.active);
      if (!note && !instructed && !st.messages?.[id]?.length && !lane?.debugger && cacheOn(st)) {
        const r = lookupAgent(appId, step, st, steps);
        if (r === 'hit') {
          changed = true;
          again = true;
          continue;
        }
        if (r === 'probing') {
          busy = true;
          continue;
        }
        key = r.key;
      }
      // Machine overloaded (load per core over 1.5, or under 1.5 GB of memory free) while other agents run: hold new
      // steps until one finishes, so Shipwright doesn't make the computer unusable. Setting \`machine.guard\` false: off.
      if (opts.machineCheck && store.getSetting<boolean>('machine.guard', true) !== false && overloaded()) {
        const live = store.sessions({ states: ['starting', 'running'] }).length;
        if (live > 0) {
          notifyOnce(
            appId,
            st,
            id,
            'machine',
            `${app.name}: ${step.title} waits until the computer is less busy (${live} agent${live === 1 ? '' : 's'} running). It starts by itself.`,
            '/orchestrator',
          );
          busy = true;
          continue;
        }
      }
      // Offline: no new agent step starts (it would fail at once); the network watch advances again when it is back.
      if (engine.online && !engine.online()) {
        busy = true;
        continue;
      }
      // Settings › Budgets: at a reached cap (stop on), no new agent step starts; running ones finish.
      const overBudget = budgetBlock(store, appId);
      if (overBudget) {
        notifyOnce(
          appId,
          st,
          id,
          'budget',
          `${app.name}: ${step.title} is waiting: ${overBudget}. Raise the budget in Settings › Budgets, or it starts next month.`,
          '/settings/budgets',
        );
        busy = true;
        changed = true;
        continue;
      }
      // Pre-warm: the first session of a role starts alone; the rest of its batch waits for its first turn (the
      // shared prefix is then in the cache and each of them reads it instead of writing it again), at most 2 minutes.
      const warmKey = `${appId}:${step.role}`;
      const leader = warmLeaders.get(warmKey);
      const prewarm = !!opts.prewarmBatch?.();
      let lead = prewarm;
      if (leader && prewarm) {
        const ls = store.session(leader.id);
        if (leader.warm && Date.now() - leader.at < WARM_TTL_MS)
          lead = false; // warm: start right away
        else if (
          !leader.warm &&
          ls &&
          ['queued', 'starting', 'running'].includes(ls.state) &&
          ls.turns === 0 &&
          Date.now() - leader.at < WARM_WAIT_MS
        ) {
          busy = true;
          continue;
        } else warmLeaders.delete(warmKey);
      }
      const started = startAgent(appId, phase, step, st, note);
      if (started.id) {
        if (lead) warmLeaders.set(warmKey, { id: started.id, at: Date.now() });
        st.steps[id] = started.id;
        if (key) {
          st.keys ??= {};
          st.keys[id] = key;
        }
        if (lane && note) lane.note = null;
        if (st.notes?.[id]) delete st.notes[id];
        if (step.locks) for (const l of step.locks) held.add(l);
        busy = true;
        changed = true;
      } else if (phase.auto) {
        notifyOnce(
          appId,
          st,
          id,
          started.error ?? 'could not start',
          `${app.name}: ${step.title} is waiting: ${started.error}. It starts by itself when it can.`,
          `/apps/${appId}`,
        );
        busy = true;
        changed = true;
      } else stuck.push(step.title);
    }

    if (again) return { changed: true, again };
    const allDone = steps
      .filter((s) => !s.atGate)
      .every((s) => !st.lanes?.[s.module ?? '']?.blocked && status(s) === 'done');
    if (allDone && phase.id === 'P5' && sendBugsBack(appId, st, steps)) return { changed: true, again: true };
    if (allDone) {
      st.status = 'gate';
      const need = store.openNeed({
        appId,
        type: 'APPROVAL',
        title: `${phase.gate} · ${phase.name} is ready for your review`,
        link: gateLink(appId, phase.id),
        detail: `${app.name}: approve to go on, or reject with a comment and the agents run ${phase.name} again from your note.`,
      });
      st.needId = need.id;
      const left = phase.id === 'P5' ? openBugs(app.path) : [];
      store.notify({
        appId,
        source: 'Rivet',
        text: `${app.name}: ${phase.name} finished. ${phase.gate} is waiting for you.${left.length ? ` ${left.length} bug${left.length === 1 ? '' : 's'} still open in docs/08-bugs/.` : ''}`,
        link: gateLink(appId, phase.id),
      });
      return { changed: true, again: false };
    }
    if (!busy && stuck.length) {
      st.status = 'blocked';
      const blockedLanes = Object.entries(st.lanes ?? {})
        .filter(([m, l]) => l.blocked && (m === 'foundation' || ids.has(`dev:${m}`)))
        .map(([m]) => m);
      const failed = [...new Set(stuck)];
      store.notify({
        appId,
        source: 'Rivet',
        text: `${app.name}: ${phase.name} stopped. ${blockedLanes.length ? `Blocked: ${blockedLanes.join(', ')}. ` : ''}${failed.slice(0, 4).join(', ') || 'A step'} failed after automatic retries. Open the Pipeline to retry.`,
        link: `/apps/${appId}`,
      });
      return { changed: true, again: false };
    }
    return { changed, again: false };
  };

  /** Starts every step whose predecessors are done; moves the phase to its gate when all are. */
  const advance = (appId: string): void => {
    // On hold (setting `app.<id>.hold`): nothing new starts; running steps finish and the pipeline waits.
    if (store.getSetting<boolean>(`app.${appId}.hold`, false)) return;
    fresher();
    progressChanges(appId);
    for (let round = 0; round < 4; round++) {
      const state = load(appId);
      const held = heldLocks();
      let changed = false;
      let again = false;
      for (const phase of PHASES) {
        const st = state[phase.id];
        if (st?.status !== 'running') continue;
        const r = pass(appId, phase, st, held);
        changed ||= r.changed;
        again ||= r.again;
      }
      if (changed) save(appId, state);
      if (!again) break;
      fresher();
    }
    autopilot(appId);
  };

  /** The checks autopilot reads for a phase waiting at its gate. */
  const autopilotInput = (appId: string, phase: PhaseDef, st: PhaseState): AutopilotInput => {
    const app = appOf(appId);
    const month = `${new Date().toISOString().slice(0, 7)}-01`;
    const spent = store.spend({ since: month, appId }).costUsd;
    const all = store.spend({ since: month }).costUsd;
    const cap = store.getSetting<number>('budget.monthUsd', 150);
    const budgetPct = Math.max(app.budgetUsd > 0 ? (spent / app.budgetUsd) * 100 : 0, cap > 0 ? (all / cap) * 100 : 0);
    const lanes = Object.entries(st.lanes ?? {});
    let reviewChanges = 0;
    if (phase.id === 'P5')
      for (const [m, l] of lanes) if (!l.merged && readReview(app.path, m).changes) reviewChanges++;
    return {
      mode: store.getSetting<AppMode>(`app.${appId}.mode`, 'guided'),
      hold: store.getSetting<boolean>(`app.${appId}.hold`, false),
      gate: phase.gate,
      status: st.status,
      failedRuns: Object.values(st.runs ?? {}).filter((r) => r.status === 'failed').length,
      blockedLanes: lanes.filter(([, l]) => l.blocked).length,
      openBugs: phase.id === 'P5' ? openBugs(app.path).length : 0,
      reviewChanges,
      needs: store
        .needs()
        .filter((n) => n.appId === appId && n.status === 'open' && n.id !== st.needId)
        .map((n) => ({ type: n.type, title: n.title })),
      budgetPct,
    };
  };

  /**
   * Autopilot (setting `app.<id>.mode` = autopilot): approves a waiting G2–G5 gate when every check passes, else
   * says once why it stopped. Guided apps are untouched. Returns the gates it approved.
   */
  const autopilot = (appId: string): string[] => {
    if (store.getSetting<AppMode>(`app.${appId}.mode`, 'guided') !== 'autopilot') return [];
    const approved: string[] = [];
    for (let i = 0; i < PHASES.length; i++) {
      const state = load(appId);
      const phase = PHASES.find((p) => state[p.id]?.status === 'gate');
      const st = phase ? state[phase.id] : undefined;
      if (!phase || !st) break;
      const v = autopilotVerdict(autopilotInput(appId, phase, st));
      if (!v.approve) {
        const key = `app.${appId}.autopilot.stopped`;
        const why = `${phase.gate}: ${v.reasons.join('; ')}`;
        if (store.getSetting<string>(key, '') !== why) {
          store.setSetting(key, why);
          store.notify({
            appId,
            source: 'Rivet',
            text: `${appOf(appId).name}: autopilot stopped at ${phase.gate} · ${v.reasons.join('; ')}.`,
            link: gateLink(appId, phase.id),
          });
        }
        break;
      }
      decide(appId, phase.id, 'approved', 'Autopilot: every check passed');
      approved.push(phase.gate ?? phase.id);
    }
    return approved;
  };

  const readReview = (dir: string, m: string): { changes: boolean; escalate: unknown[]; text: string } => {
    try {
      const j = JSON.parse(readFileSync(join(dir, 'docs', '08-reviews', `${m}.json`), 'utf8')) as {
        verdict?: string;
        issues?: unknown[];
        escalate?: unknown[];
      };
      const changes = String(j.verdict ?? '').toLowerCase() === 'changes';
      const escalate = Array.isArray(j.escalate) ? j.escalate : [];
      return { changes, escalate, text: `Review asked for changes:\n${JSON.stringify(j.issues ?? [], null, 2)}` };
    } catch {
      return { changes: false, escalate: [], text: '' };
    }
  };

  const discovery = (appId: string) => store.getSetting<boolean>(`app.${appId}.discovery`, true);

  const runnable = (phase: PhaseDef | undefined) => !!phase && !phase.soon && (phase.steps.length > 0 || !!phase.build);

  /** `force` re-runs every step without the step cache; `again` re-runs a finished phase on purpose (cache allowed). */
  const start = (
    appId: string,
    phaseId: PhaseId,
    comment: string | null = null,
    o: { force?: boolean; again?: boolean } = {},
  ) => {
    fresher();
    const phase = PHASES.find((p) => p.id === phaseId);
    if (!phase || !runnable(phase)) throw new Error(`${phaseId} can't be started yet`);
    const state = load(appId);
    const prev = state[phaseId] ?? fresh();
    if (prev.status === 'running') throw new Error(`${phase.name} is already running`);
    // Finished work is never redone by accident: a phase at its gate or signed off starts again only when asked
    // (force, or a rejection's note), never as a side effect of another gate or a restart of Shipwright.
    if (['gate', 'approved'].includes(prev.status) && !comment && !o.force && !o.again)
      throw new Error(`${phase.name} already finished: reject its gate with a note, or run it again on purpose`);
    const app = appOf(appId);
    if (prev.status === 'blocked' && !comment) {
      // Retry only the steps that failed or were stopped; finished work is kept.
      const kept: Record<string, string> = {};
      const steps = stepsOf(phase, appId, prev);
      for (const [id, ses] of Object.entries(prev.steps)) {
        const step = steps.find((x) => sid(x) === id);
        if (ENDED.includes(latest(ses)?.state ?? '') && step && !problems(app, step).length) kept[id] = ses;
      }
      const runs = Object.fromEntries(
        Object.entries(prev.runs ?? {}).filter(([, r]) => ['passed', 'skipped', 'done'].includes(r.status)),
      );
      // A blocked module starts its loop again from its developer, with the last failure as a note.
      const lanes: Record<string, Lane> = {};
      for (const [m, l] of Object.entries(prev.lanes ?? {})) {
        if (!l.blocked) {
          lanes[m] = l;
          continue;
        }
        const last = l.failures.at(-1);
        lanes[m] = {
          ...l,
          blocked: null,
          strikes: 0,
          failures: [],
          debugger: false,
          note: last ? `IMPORTANT: earlier attempts at this module failed. The last failure:\n\n${last}` : null,
        };
        const ids =
          m === 'foundation'
            ? ['foundation', 'check:foundation']
            : ['dev', 'check', 'review', 'merge'].map((x) => `${x}:${m}`);
        for (const id of ids) {
          delete kept[id];
          delete runs[id];
        }
      }
      // A manual retry runs what it re-runs for real (no step cache).
      state[phaseId] = { ...prev, status: 'running', steps: kept, redo: {}, runs, lanes, nocache: true };
    } else
      state[phaseId] = {
        ...fresh(),
        status: 'running',
        attempt: prev.attempt + 1,
        comment,
        startedAt: new Date().toISOString(),
        // A rejected gate (comment) or a forced run never reuses cached results.
        ...(comment || o.force ? { nocache: true } : {}),
        // Your chat messages to the steps still apply to the next attempt.
        ...(prev.messages ? { messages: prev.messages } : {}),
      };
    const publishing =
      phase.id === 'P6' ? ['09-releases', '10-marketing'] : phase.id === 'P7' ? ['10-marketing', '11-store'] : [];
    for (const d of [
      '02-research',
      '05-modules',
      '07-tests',
      ...(phase.auto ? ['06-design', '08-bugs'] : []),
      ...publishing,
    ])
      mkdirSync(join(app.path, 'docs', d), { recursive: true });
    save(appId, state);
    if (phase.auto)
      store.notify({
        appId,
        source: 'Rivet',
        text: `${app.name}: ${phase.name} started.`,
        link: `/apps/${appId}`,
      });
    advance(appId);
    return view(appId);
  };

  const commitDocs = (path: string, message: string) => gitCommit(path, ['docs'], message);

  const decide = (appId: string, phaseId: PhaseId, decision: 'approved' | 'rejected', comment: string | null) => {
    fresher();
    const phase = PHASES.find((p) => p.id === phaseId);
    const state = load(appId);
    const st = state[phaseId];
    if (!phase || !st || st.status !== 'gate') throw new Error('This gate is not waiting for a decision');
    if (decision === 'rejected' && !comment?.trim())
      throw new Error('Say what to change: the agents start again from your note');
    const app = appOf(appId);
    if (st.needId)
      store.resolveNeed(st.needId, decision === 'approved' ? `${phase.gate} approved` : `${phase.gate} rejected`);
    const commit =
      decision === 'approved'
        ? commitDocs(
            app.path,
            conventionalMessage({ type: 'docs', scope: phase.gate, subject: `sign off ${phase.name}`, role: 'rivet' }),
          )
        : null;
    st.gate = { decision, at: new Date().toISOString(), comment, commit };
    // Source control listens (./github): G6 opens the release pull request.
    store.event('gate.decided', { phase: phaseId, gate: phase.gate, decision }, { appId });
    st.status = decision;
    save(appId, state);
    store.notify({
      appId,
      source: 'You',
      text: `${app.name}: ${phase.gate} ${decision}${comment ? ` · "${comment.slice(0, 80)}"` : ''}`,
    });
    if (decision === 'rejected') {
      stepCache?.invalidateTagNow(`app:${appId}`);
      return start(appId, phaseId, comment);
    }
    if (phaseId === 'P2' && knowledge && store.getSetting<boolean>('cache.shared', true) !== false)
      try {
        knowledge.writeResearch({ appId, appName: app.name, appPath: app.path });
      } catch {
        /* sharing is best effort */
      }
    // Steps that run when you approve (Firebase distribution at G6, submission at G7).
    const atGate = stepsOf(phase, appId, st).filter((s) => s.atGate);
    if (atGate.length) {
      for (const s of atGate) startScript(appId, phase, s, st);
      save(appId, state);
    }
    if (phaseId === 'P5')
      store.notify({ appId, source: 'Rivet', text: `${app.name} is built and tested.`, link: `/apps/${appId}` });
    const next = PHASES[PHASES.indexOf(phase) + 1];
    // A phase can run ahead (Design overlaps Plan): one that is running, at its gate or signed off keeps its work.
    // Approving this gate only starts the next phase when it hasn't run yet (or was rejected / stopped).
    const nextStatus = next ? (state[next.id]?.status ?? 'idle') : 'idle';
    if (next && runnable(next) && ['running', 'gate', 'approved'].includes(nextStatus)) {
      if (nextStatus === 'gate')
        store.notify({
          appId,
          source: 'Rivet',
          text: `${app.name}: ${next.name} already finished. ${next.gate} is waiting for you.`,
          link: `/apps/${appId}`,
        });
      return view(appId);
    }
    if (next && runnable(next)) return start(appId, next.id);
    if (!next)
      store.notify({
        appId,
        source: 'Rivet',
        text: `${app.name}: the store pack is signed off at ${phase.gate}.`,
        link: `/apps/${appId}/store`,
      });
    return view(appId);
  };

  const readJson = (path: string) => {
    try {
      return existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) : null;
    } catch {
      return null;
    }
  };

  /** Rough estimate per step: the role's fresh-token cap at its first model, half of it used, cache reads 4x. */
  const estimate = (role: string) => {
    const r = router.role(role);
    const model = r.models[0] ?? 'sonnet';
    const fresh = Math.round(r.capFreshTokens * 0.5);
    const m = MODELS.find((x) => x.id === model);
    const usd = costUsd(model, {
      input: fresh,
      output: Math.round(fresh * 0.15),
      cacheRead: fresh * 4,
      cacheWrite: Math.round(fresh * 0.3),
    });
    return {
      model,
      modelLabel: m?.label ?? model,
      provider: m?.provider ?? 'claude',
      effort: r.effort,
      freshTokens: fresh,
      usd,
    };
  };
  const noEstimate = { model: '', modelLabel: 'no model', provider: 'claude', effort: 'low', freshTokens: 0, usd: 0 };

  /**
   * What building the whole app on Shipwright should cost from here: every agent step of every phase not yet
   * approved, priced with `estimate`. Modules come from docs/05-modules once Plan wrote them, else from the research
   * verdict's proposed module list (tech.modules), else six. Wall time assumes 30 min per step with module lanes
   * running in parallel (up to `parallel` at once).
   */
  const buildEstimate = (appId: string, verdict: unknown) => {
    const app = appOf(appId);
    const state = load(appId);
    const known = modulesOf(app.path);
    const proposed = (((verdict as { tech?: { modules?: unknown } } | null)?.tech?.modules ?? []) as unknown[])
      .map((m) =>
        typeof m === 'string' ? m : ((m as { id?: string; name?: string })?.id ?? (m as { name?: string })?.name),
      )
      .filter((m): m is string => typeof m === 'string' && !!m.trim())
      .slice(0, 30);
    const source: 'plan' | 'research' | 'default' = known.length ? 'plan' : proposed.length ? 'research' : 'default';
    const modules: ModuleDef[] = known.length
      ? known
      : (proposed.length ? proposed : ['auth', 'onboarding', 'home', 'core-feature', 'settings', 'notifications']).map(
          (id) => ({ id: id.toLowerCase().replace(/[^a-z0-9]+/g, '-'), title: id, depends: [], file: '' }),
        );
    let usd = 0;
    let fresh = 0;
    let steps = 0;
    let serialSteps = 0;
    const phases: { id: string; name: string; steps: number; usd: number; freshTokens: number }[] = [];
    for (const p of PHASES) {
      if (p.id === 'P0') continue;
      const st = state[p.id as PhaseId];
      if (st && ['approved', 'skipped'].includes(st.status)) continue;
      const defs = (p.build ? p.build({ modules, stack: stackOf(appId), lanes: {} }) : stepsOf(p, appId, st)).filter(
        (d) => (d.kind ?? 'agent') === 'agent',
      );
      const e = defs.map((d) => estimate(d.role));
      const pUsd = e.reduce((n, x) => n + x.usd, 0);
      const pFresh = e.reduce((n, x) => n + x.freshTokens, 0);
      usd += pUsd;
      fresh += pFresh;
      steps += defs.length;
      // Module steps run in parallel lanes; the rest one after another.
      const shared = defs.filter((d) => !d.module).length;
      const perModule = modules.length ? Math.ceil((defs.length - shared) / modules.length) : 0;
      serialSteps += shared + perModule * Math.ceil(modules.length / PARALLEL_LANES);
      phases.push({ id: p.id, name: p.name, steps: defs.length, usd: pUsd, freshTokens: pFresh });
    }
    return {
      modules: modules.map((m) => m.id),
      moduleSource: source,
      steps,
      usd,
      freshTokens: fresh,
      /** Fresh tokens plus the cache reads they bring (estimate: 4x fresh), what plan limits count. */
      totalTokens: fresh * 5,
      hours: Math.round(serialSteps * 0.5 * 2) / 2,
      phases,
    };
  };

  const view = (appId: string) => {
    fresher();
    const app = appOf(appId);
    const state = load(appId);
    const all = store.sessions({ appId, limit: 2000 });
    const phases = PHASES.map((p) => {
      let st = state[p.id] ?? fresh();
      if (p.id === 'P0')
        st = { ...st, status: existsSync(join(app.path, 'docs', '00-intake.md')) ? 'approved' : 'idle' };
      if (p.id === 'P2' && st.status === 'idle' && !discovery(appId)) st = { ...st, status: 'skipped' };
      let defs: StepDef[] = [];
      try {
        defs = stepsOf(p, appId, st);
      } catch {
        defs = [];
      }
      const steps = defs.map((s) => {
        const id = sid(s);
        const kind = s.kind ?? 'agent';
        const run = st.runs?.[id];
        const first = kind === 'merge' ? (run?.session ?? undefined) : st.steps[id];
        const { session: cur, handoffs } = first ? follow(first) : { session: undefined, handoffs: 0 };
        const r = kind === 'agent' ? router.role(s.role) : null;
        const lane = s.module ? st.lanes?.[s.module] : undefined;
        return {
          // `role` is the step's id (unique in the phase; the same as the role for Research and Plan); the
          // router role is `agentRole`.
          id,
          role: id,
          agentRole: s.role,
          kind,
          module: s.module ?? null,
          label: s.label ?? r?.label ?? (kind === 'merge' ? 'Merge' : 'Checks'),
          team: r?.team ?? 'devops',
          title: s.title,
          after: s.after ?? [],
          writes: s.writes,
          locks: s.locks ?? [],
          run: run
            ? {
                status: run.status,
                reason: run.reason ?? null,
                log: run.log ?? null,
                at: run.at,
                tries: run.tries ?? 0,
              }
            : null,
          blocked: lane?.blocked ?? null,
          /** Served from the step cache: no agent or script ran for it this time. */
          cached: kind === 'agent' ? !!st.cached?.[id] : !!run?.cached,
          /** Tokens and cost of this step, retries and handoffs included. */
          usage: chainUsage(first),
          session: cur
            ? {
                id: cur.id,
                state: cur.state,
                model: cur.model,
                cli: cur.cli,
                startedAt: cur.startedAt,
                lastEventAt: cur.lastEventAt,
                summary: cur.summary,
              }
            : null,
          handoffs,
          /** Runs when you approve the gate, not before it. */
          atGate: !!s.atGate,
          estimate: kind === 'agent' ? estimate(s.role) : noEstimate,
        };
      });
      const phaseSessions = all.filter((x) => x.task.startsWith(`${p.id} `));
      return {
        id: p.id,
        name: p.name,
        gate: p.gate,
        soon: p.soon ?? null,
        output: p.output,
        status: st.status,
        attempt: st.attempt,
        comment: st.comment,
        startedAt: st.startedAt,
        decision: st.gate,
        steps,
        lanes: Object.entries(st.lanes ?? {}).map(([module, l]) => ({
          module,
          strikes: l.strikes,
          debugger: !!l.debugger,
          blocked: l.blocked ?? null,
          merged: l.merged ?? null,
          rounds: l.rounds ?? 0,
          /** Each strike's failure (checks or review), oldest first, cut to its last 600 characters. */
          failures: (l.failures ?? []).map((f) => tail(f, 600)),
          /** A decision the tech lead owes this module, and the ones it made. */
          lead: l.lead ? { kind: l.lead.kind, round: l.lead.round } : null,
          decisions: l.decisions ?? [],
          model: l.model ?? null,
        })),
        /** Tokens and cost per module in this phase (steps with a module), biggest first. */
        moduleSpend: [
          ...steps
            .reduce((m, x) => {
              if (!x.module) return m;
              const c = m.get(x.module) ?? { module: x.module, tokens: 0, fresh: 0, cache: 0, usd: 0, sessions: 0 };
              c.tokens += x.usage.tokens;
              c.fresh += x.usage.fresh;
              c.cache += x.usage.cache;
              c.usd += x.usage.usd;
              c.sessions += x.usage.sessions;
              return m.set(x.module, c);
            }, new Map<
              string,
              { module: string; tokens: number; fresh: number; cache: number; usd: number; sessions: number }
            >())
            .values(),
        ].sort((a, b) => b.tokens - a.tokens),
        /** This phase's audit steps and their verdicts (see ./audits). */
        audits: p.id === 'P0' ? [] : phaseAudits(app.path, p.id as Exclude<PhaseId, 'P0'>),
        spend: {
          freshTokens: phaseSessions.reduce((n, s) => n + s.freshTokens, 0),
          cacheReadTokens: phaseSessions.reduce((n, s) => n + s.cacheReadTokens, 0),
          usd: phaseSessions.reduce((n, s) => n + s.costUsd, 0),
          minutes: Math.round(
            phaseSessions.reduce((n, s) => n + Math.max(0, Date.parse(s.lastEventAt) - Date.parse(s.startedAt)), 0) /
              60_000,
          ),
        },
      };
    });
    // The next phase you can start: the first one not yet approved or skipped, if it is idle or blocked.
    const open = phases.find((p) => p.id !== 'P0' && !['approved', 'skipped'].includes(p.status));
    const startable =
      open && !open.soon && open.steps.length && ['idle', 'blocked'].includes(open.status) ? open : null;
    const research = join(app.path, 'docs', '02-research');
    return {
      app: { id: app.id, name: app.name, path: app.path, status: app.status },
      discovery: discovery(appId),
      /** Guided (stop at every gate) or autopilot (approve G2–G5 when every check passes). */
      mode: store.getSetting<AppMode>(`app.${appId}.mode`, 'guided'),
      hold: store.getSetting<boolean>(`app.${appId}.hold`, false),
      /** How the app is held: paused (sessions finish their step) or stopped (ended now); null when it runs. */
      holdKind: store.getSetting<boolean>(`app.${appId}.hold`, false)
        ? (store.getSetting<'pause' | 'stop' | null>(`app.${appId}.holdKind`, null) ?? 'pause')
        : null,
      phases,
      current: phases.find((p) => ['running', 'gate', 'blocked'].includes(p.status))?.id ?? null,
      next: startable?.id ?? null,
      /** Every phase is approved (or skipped): the app is built and tested. */
      done: phases.every((p) => ['approved', 'skipped'].includes(p.status)),
      verdict: readJson(join(research, 'verdict.json')),
      /** Cost, tokens and time to build the rest of the app on Shipwright (see buildEstimate). */
      buildEstimate: buildEstimate(appId, readJson(join(research, 'verdict.json'))),
      testability: readJson(join(app.path, 'docs', '07-tests', 'testability.json')),
      techLead: techLeadView(app.path, state),
      totals: {
        freshTokens: all.reduce((n, s) => n + s.freshTokens, 0),
        usd: all.reduce((n, s) => n + s.costUsd, 0),
      },
    };
  };

  /** The tech lead's card: the system design, the consistency audit, the freeze, and every module decision. */
  const techLeadView = (appPath: string, state: State) => {
    const p3 = state.P3;
    const p5 = state.P5;
    const decisions = Object.values(p5?.lanes ?? {})
      .flatMap((l) => l.decisions ?? [])
      .sort((a, b) => a.at.localeCompare(b.at));
    const pending = Object.entries(p5?.lanes ?? {})
      .filter(([, l]) => l.lead)
      .map(([module, l]) => ({ module, kind: (l.lead as NonNullable<Lane['lead']>).kind }));
    const c = readConsistency(appPath);
    return {
      systemDesign: existsSync(join(appPath, SYSTEM_DESIGN_MD)) ? SYSTEM_DESIGN_MD : null,
      consistency: c
        ? {
            verdict: c.verdict,
            blocking: c.issues.filter((i) => i.severity === 'blocking').length,
            minor: c.issues.filter((i) => i.severity === 'minor').length,
            issues: c.issues.slice(0, 8),
            /** Plan steps the audit sent back with a redo note. */
            rounds: p3?.redo?.['tech-lead:rounds'] ?? 0,
          }
        : null,
      freeze: existsSync(join(appPath, INTERFACES_MD)) ? INTERFACES_MD : null,
      libdocs: libdocsOf(appPath),
      decisions,
      pending,
    };
  };

  /** A gate that opened without its files (an older run, or files deleted since) goes back to running. */
  const reopenIncomplete = (appId: string): void => {
    fresher();
    const state = load(appId);
    const app = appOf(appId);
    let changed = false;
    for (const phase of PHASES) {
      const st = state[phase.id];
      if (st?.status !== 'gate') continue;
      // Worktree steps are checked before their merge; after it their worktree is gone.
      const bad = stepsOf(phase, appId, st).filter(
        (x) => (x.kind ?? 'agent') === 'agent' && !x.worktree && problems(app, x).length,
      );
      if (!bad.length) continue;
      for (const x of bad) reset(st, sid(x));
      st.status = 'running';
      if (st.needId) store.resolveNeed(st.needId, 'Reopened: files missing');
      st.needId = null;
      store.notify({
        appId,
        source: 'Rivet',
        text: `${app.name}: ${phase.gate} was waiting without ${bad.map((x) => x.writes.join(', ')).join('; ')}. Running ${bad.map((x) => x.title).join(', ')} again by itself.`,
      });
      changed = true;
    }
    if (changed) {
      save(appId, state);
      advance(appId);
    }
  };

  const tick = () => {
    for (const a of store.apps()) {
      try {
        reopenIncomplete(a.id);
        const s = load(a.id);
        if (Object.values(s).some((p) => p?.status === 'running')) advance(a.id);
      } catch {
        /* one app's broken folder never stops the others */
      }
    }
  };

  /**
   * A chat message you sent to a session: when that session runs a pipeline step (itself or a handoff of it), the
   * message joins the step's notes, so a redo or a new attempt of the step still gets it. Returns the step id.
   */
  const noteMessage = (sessionId: string, text: string): string | null => {
    fresher();
    let cur = store.session(sessionId);
    if (!cur?.appId) return null;
    const appId = cur.appId;
    for (let i = 0; cur?.parentId && cur.lineage === 'handoff' && i < 20; i++) cur = store.session(cur.parentId);
    const root = cur?.id;
    if (!root) return null;
    const state = load(appId);
    for (const st of Object.values(state)) {
      const stepId = st && Object.entries(st.steps).find(([, first]) => first === root)?.[0];
      if (!st || !stepId) continue;
      st.messages ??= {};
      st.messages[stepId] = [...(st.messages[stepId] ?? []), { text, at: new Date().toISOString() }].slice(-20);
      save(appId, state);
      return stepId;
    }
    return null;
  };

  /**
   * Runs one step again because you are not happy with it: that step and every step after it in its phase start
   * over (step cache bypassed), with your note when you give one. A phase at its gate or already decided opens again.
   */
  const rerun = (appId: string, phaseId: PhaseId, stepId: string, note: string | null) => {
    fresher();
    const phase = PHASES.find((p) => p.id === phaseId);
    const state = load(appId);
    const st = state[phaseId];
    if (!phase || !st || st.status === 'idle' || st.status === 'skipped')
      throw new Error('This phase has not run yet: start it instead');
    const steps = stepsOf(phase, appId, st);
    const step = steps.find((x) => sid(x) === stepId);
    if (!step) throw new Error('No such step in this phase');
    const down = new Set([stepId]);
    for (let grew = true; grew; ) {
      grew = false;
      for (const x of steps)
        if (!down.has(sid(x)) && (x.after ?? []).some((a) => down.has(a))) {
          down.add(sid(x));
          grew = true;
        }
    }
    const busy = steps.filter((x) => down.has(sid(x)) && statusOf(appId, phase, st, x) === 'running');
    if (busy.length) throw new Error(`${busy.map((x) => x.title).join(', ')} is still running: stop it first`);
    const app = appOf(appId);
    const said = note?.trim() ?? '';
    st.notes ??= {};
    for (const id of down) {
      reset(st, id);
      if (st.redo) delete st.redo[id];
      const x = steps.find((y) => sid(y) === id);
      if (x && (x.kind ?? 'agent') === 'agent')
        // A note also keeps the step cache from handing back the result you asked to replace.
        st.notes[id] =
          id === stepId
            ? `The owner asked for this step again: the last result was not good enough.${said ? ` What to change: ${said}` : ' Do it again from the inputs, more thoroughly, and do not copy the previous output.'}`
            : `${step.title} was run again; redo yours from its new output.`;
    }
    const reopened = st.status !== 'running';
    if (st.status === 'gate' && st.needId)
      store.resolveNeed(st.needId, `${phase.gate} reopened: ${step.title} runs again`);
    st.status = 'running';
    save(appId, state);
    const later = PHASES.slice(PHASES.indexOf(phase) + 1).filter((p) => (state[p.id]?.status ?? 'idle') !== 'idle');
    store.notify({
      appId,
      source: 'You',
      text: `${app.name}: ${step.title} runs again${down.size > 1 ? ` with ${down.size - 1} step(s) after it` : ''}${said ? ` · "${said.slice(0, 80)}"` : ''}.${reopened ? ` ${phase.gate} waits for you again.` : ''}${later.length ? ` ${later.map((p) => p.name).join(', ')} keep what they made; run their steps again too if this changes them.` : ''}`,
      link: `/apps/${appId}`,
    });
    advance(appId);
    return view(appId);
  };

  // ---------- change requests (Ask Rivet › propose_app_change, Pipeline › Changes) ----------

  const changesKey = (appId: string) => `app.${appId}.changes`;
  const changesOf = (appId: string) => store.getSetting<ChangeRequest[]>(changesKey(appId), []);
  const saveChanges = (appId: string, list: ChangeRequest[]) => store.setSetting(changesKey(appId), list.slice(-30));
  const headOf = (dir: string): string | null => {
    try {
      return (
        execFileSync('git', ['rev-parse', 'HEAD'], {
          cwd: dir,
          encoding: 'utf8',
          stdio: ['ignore', 'pipe', 'ignore'],
        }).trim() || null
      );
    } catch {
      return null;
    }
  };

  /**
   * Sends the change's modules back to their fix loop with the amend note (like a bug round: dev, check, review and
   * merge run again for that module only; its tests too, when the module has a tests step). Modules not built yet
   * need nothing: they read the updated documents and the change note when they start.
   */
  const amendModules = (appId: string, c: ChangeRequest, summary: string): string[] => {
    const state = load(appId);
    const st = state.P5;
    if (!st || st.status === 'idle' || st.status === 'skipped') return [];
    const phase = PHASES.find((p) => p.id === 'P5') as PhaseDef;
    const steps = stepsOf(phase, appId, st);
    const known = new Set(steps.filter((s) => s.module).map((s) => s.module as string));
    const started = c.modules.filter((m) => known.has(m) && (st.steps[`dev:${m}`] || st.steps[`tests:${m}`]));
    if (!started.length) return [];
    const busy = steps.filter(
      (x) => x.module && started.includes(x.module) && statusOf(appId, phase, st, x) === 'running',
    );
    // A module working right now gets the change as a message instead (its run carries on with it).
    for (const x of busy) {
      const first = st.steps[sid(x)];
      if (first) {
        try {
          sessions.send(first, moduleAmendNote({ ...c, summary }));
        } catch {
          /* it ended meanwhile: the reset below covers it */
        }
      }
    }
    const idle = started.filter((m) => !busy.some((x) => x.module === m));
    const note = moduleAmendNote({ ...c, summary });
    for (const m of idle) {
      const lane = laneOf(st, m);
      Object.assign(lane, {
        strikes: 0,
        failures: [],
        debugger: false,
        merged: null,
        blocked: null,
        fresh: true,
        lead: null,
      });
      lane.polish = 0;
      lane.note = note;
      for (const id of [`tests:${m}`, `dev:${m}`, `check:${m}`, `review:${m}`, `merge:${m}`]) {
        reset(st, id);
        if (st.redo) delete st.redo[id];
      }
    }
    // Device QA and the later checks see the amended build again.
    if (idle.length) reset(st, 'qa-device');
    if (idle.length && st.status !== 'running') {
      if (st.status === 'gate' && st.needId)
        store.resolveNeed(st.needId, `${phase.gate} reopened: a change is applied`);
      st.status = 'running';
    }
    st.nocache = true;
    save(appId, state);
    return started;
  };

  /** The documents are updated (or there were none to update): send the affected modules back to amend. */
  const applyChange = (appId: string, c: ChangeRequest) => {
    const app = appOf(appId);
    const imp = readImpact(app.path, c.note.impact);
    c.modules = [...new Set([...c.modules, ...imp.modules])];
    // Commit the updated documents and the note: module worktrees start from the branch and must see them.
    gitCommit(app.path, ['docs'], `docs(change): ${c.title.slice(0, 60)}`);
    const amended = amendModules(appId, c, imp.summary);
    c.amended = amended;
    c.status = 'applied';
    if (imp.files.length) c.result.push(`Documents updated: ${imp.files.slice(0, 8).join(', ')}`);
    if (imp.summary) c.result.push(imp.summary);
    c.result.push(
      amended.length
        ? `Amending ${amended.join(', ')} (only these modules run again)`
        : c.modules.length
          ? `${c.modules.join(', ')} not built yet: they follow the change when they start`
          : 'No module code changes: later steps follow the updated documents',
    );
    setChangeStatus(app.path, c.note.file, 'applied');
    store.notify({
      appId,
      source: 'You',
      text: `${app.name}: "${c.title}" applied. ${c.result.at(-1)}.`,
      link: `/apps/${appId}`,
    });
  };

  /**
   * A change after work exists, applied where it lands instead of re-running everything: a note every agent of the
   * app reads, then (unless `docs` is false) one documents session that updates the plan in place, then only the
   * affected modules amend their code. Returns the request.
   */
  const change = (
    appId: string,
    input: { title: string; instruction: string; modules?: string[]; docs?: boolean; from?: string },
  ): ChangeRequest => {
    fresher();
    const app = appOf(appId);
    const note = writeChangeNote(app.path, {
      title: input.title,
      instruction: input.instruction,
      from: input.from ?? 'Ask Rivet',
    });
    const c: ChangeRequest = {
      id: newChangeId(),
      title: input.title,
      instruction: input.instruction,
      note,
      at: new Date().toISOString(),
      status: 'docs',
      docsSession: null,
      modules: [...new Set(input.modules ?? [])],
      head: headOf(app.path),
      result: [],
    };
    if (input.docs !== false) startChangeDocs(appId, c);
    else applyChange(appId, c);
    saveChanges(appId, [...changesOf(appId), c]);
    store.notify({
      appId,
      source: 'You',
      text: `${app.name}: change "${input.title}" started. ${c.docsSession ? 'The plan documents are updated first, then only the modules it touches.' : (c.result.at(-1) ?? '')}`,
      link: `/apps/${appId}`,
    });
    return c;
  };
  /** Starts the documents session; when no login can take it now, the change waits and advance() tries again. */
  const startChangeDocs = (appId: string, c: ChangeRequest): boolean => {
    const app = appOf(appId);
    if (store.getSetting<boolean>(`app.${appId}.hold`, false)) {
      const why = 'Waiting to start the documents session: the app is on hold (it starts when you resume)';
      if (!c.result.includes(why)) c.result = [...c.result.filter((r) => !r.startsWith('Waiting to start')), why];
      return false;
    }
    try {
      const { session } = sessions.start({
        appId,
        role: 'architect',
        task: `Change · ${c.title.slice(0, 60)} · documents`,
        cwd: app.path,
        prompt: changeDocsPrompt({
          app: app.name,
          title: c.title,
          instruction: c.instruction,
          note: c.note,
          modules: c.modules,
        }),
      });
      c.docsSession = session.id;
      c.result = [...c.result.filter((r) => !r.startsWith('Waiting to start')), 'Updating the plan documents in place'];
      return true;
    } catch (e) {
      const why = `Waiting to start the documents session: ${(e as Error).message}`;
      if (!c.result.includes(why)) c.result = [...c.result.filter((r) => !r.startsWith('Waiting to start')), why];
      return false;
    }
  };
  let changeSeq = 0;
  const newChangeId = () => `chg_${Date.now().toString(36)}${(changeSeq++).toString(36)}`;

  /** advance(): a change whose documents session ended goes on to its modules; a failed one says so. */
  const progressChanges = (appId: string): boolean => {
    const list = changesOf(appId);
    let moved = false;
    for (const c of list) {
      if (c.status !== 'docs') continue;
      if (!c.docsSession) {
        const before = c.result.join('|');
        if (startChangeDocs(appId, c) || c.result.join('|') !== before) moved = true;
        continue;
      }
      const s = store.session(c.docsSession);
      if (!s || ENDED.includes(s.state)) {
        applyChange(appId, c);
        moved = true;
      } else if (BAD.includes(s.state)) {
        c.status = 'failed';
        c.result.push(`The documents session ${s.state}: run the change again from the Pipeline or Ask Rivet`);
        moved = true;
      }
    }
    if (moved) saveChanges(appId, list);
    return moved;
  };

  /**
   * Revert: stops the change's documents session, restores the documents it changed from the commit before the
   * change, clears the amend note of modules that have not run yet, and marks the note reverted. Code a module
   * already amended and merged stays (say so); its next change or a git revert undoes it.
   */
  const revertChange = (appId: string, changeId: string): ChangeRequest => {
    const app = appOf(appId);
    const list = changesOf(appId);
    const c = list.find((x) => x.id === changeId);
    if (!c) throw new Error('No such change');
    if (c.docsSession) {
      const s = store.session(c.docsSession);
      if (s && ['queued', 'starting', 'running', 'pausing'].includes(s.state)) sessions.stop(s.id);
    }
    const files = readImpact(app.path, c.note.impact).files.filter((f) => /^docs\/[\w./-]+$/.test(f));
    if (c.head && files.length)
      try {
        execFileSync('git', ['checkout', c.head, '--', ...files], { cwd: app.path, stdio: 'ignore' });
        gitCommit(app.path, ['docs'], `docs(change): revert ${c.title.slice(0, 60)}`);
        c.result.push(`Documents restored: ${files.join(', ')}`);
      } catch (e) {
        c.result.push(`Could not restore the documents: ${(e as Error).message.split('\n')[0]}`);
      }
    const state = load(appId);
    const st = state.P5;
    const kept: string[] = [];
    for (const m of c.amended ?? []) {
      const lane = st?.lanes?.[m];
      if (lane?.note?.includes(c.note.file) && !st?.steps[`dev:${m}`]) lane.note = null;
      else kept.push(m);
    }
    if (st) save(appId, state);
    if (kept.length)
      c.result.push(`${kept.join(', ')} already started amending: their code changes stay until you change it back`);
    c.status = 'reverted';
    setChangeStatus(app.path, c.note.file, 'reverted');
    saveChanges(appId, list);
    store.notify({ appId, source: 'You', text: `${app.name}: change "${c.title}" reverted.`, link: `/apps/${appId}` });
    return c;
  };

  /**
   * A new name or a new logo after design work exists: everything drawn from the old one is redone. Stops the live
   * sessions of `stepId` and every step after it, removes their old outputs (and, for the logo step, the old logos,
   * the approved logo and its brand kit), then re-runs them with `note`. Waits up to `waitMs` for stopped sessions to
   * exit. Returns false when P4 has not started (nothing to redo: the first run uses the new choice anyway).
   */
  const redo = async (
    appId: string,
    stepId: 'brand:logos' | 'design-system',
    note: string,
    waitMs = 60_000,
  ): Promise<boolean> => {
    const state = load(appId);
    const st = state.P4;
    if (!st || st.status === 'idle' || st.status === 'skipped') return false;
    const phase = PHASES.find((p) => p.id === 'P4') as PhaseDef;
    const steps = stepsOf(phase, appId, st);
    if (!steps.some((x) => sid(x) === stepId)) return false;
    const down = new Set<string>([stepId]);
    for (let grew = true; grew; ) {
      grew = false;
      for (const x of steps)
        if (!down.has(sid(x)) && (x.after ?? []).some((a) => down.has(a))) {
          down.add(sid(x));
          grew = true;
        }
    }
    const live = () =>
      [...down]
        .map((id) => st.steps?.[id])
        .filter((id): id is string => !!id)
        .map((id) => store.session(id))
        .filter((x) => !!x && ['starting', 'running', 'pausing', 'queued'].includes(x.state));
    for (const x of live()) if (x) sessions.stop(x.id);
    const until = Date.now() + waitMs;
    while (live().length && Date.now() < until) await new Promise((r) => setTimeout(r, 500));
    const app = appOf(appId);
    const gone = (rel: string) => rmSync(join(app.path, rel), { recursive: true, force: true });
    // The design outputs every redone step writes again.
    for (const rel of [
      'docs/06-design/brief.md',
      'docs/06-design/design-system.md',
      'docs/06-design/screens.json',
      'docs/06-design/assets.json',
      'docs/06-design/assets',
      'docs/06-design/screens',
    ])
      gone(rel);
    if (stepId === 'brand:logos') {
      for (const rel of [
        UI_RESEARCH,
        'docs/06-design/research',
        'docs/10-marketing/logos',
        LOGOS_JSON,
        LOGO_RESEARCH,
        'docs/10-marketing/logo.png',
        'docs/10-marketing/logo.svg',
        'docs/10-marketing/brand',
      ])
        gone(rel);
      store.setSetting(`app.${appId}.logo`, null);
      const need = store.getSetting<string | null>(`app.${appId}.brandNeed`, null);
      if (need) store.resolveNeed(need, 'Superseded: the logo is drawn again');
      store.setSetting(`app.${appId}.brandNeed`, null);
    }
    rerun(
      appId,
      'P4',
      stepId,
      `${note} Before drawing, delete the frames this app's earlier runs drew in its Pencil design file (${stepId === 'brand:logos' ? '"Brand · Logo concepts", "Research · UI moodboard", "Brand · App assets" and the screen frames' : '"Brand · App assets" and the screen frames'}); they were made from the old choice. Change nothing else in the document.`,
    );
    return true;
  };

  /**
   * One switch for a whole app (Orchestrator, Pipeline, the app menu):
   * - pause: hold the pipeline (nothing new starts) and pause every live session after its current step;
   * - stop: hold it and stop every live session now (work stays in the folder);
   * - resume: release the hold, continue each step whose session was paused or stopped in place (same CLI session,
   *   same context), then let the pipeline go on;
   * - restart: stop everything, then run the current phase again from scratch (every step, no step cache).
   * Returns how many sessions it acted on.
   */
  const control = async (
    appId: string,
    action: 'pause' | 'stop' | 'resume' | 'restart',
    waitMs = 30_000,
  ): Promise<{ sessions: number; phase: string | null }> => {
    fresher();
    const app = appOf(appId);
    const LIVE = ['queued', 'starting', 'running', 'pausing'];
    const live = () => store.sessions({ appId, states: LIVE, limit: 200 });
    const holdKey = `app.${appId}.hold`;
    const heldKey = `app.${appId}.heldSessions`;
    if (action === 'pause' || action === 'stop') {
      store.setSetting(holdKey, true);
      store.setSetting(`app.${appId}.holdKind`, action);
      const ids = live().map((x) => x.id);
      for (const id of ids) action === 'pause' ? sessions.pause(id) : sessions.stop(id);
      // Sessions waiting for a retry, a login or a start slot would otherwise start while the app is held.
      const parked = store
        .sessions({ appId, states: ['waiting', 'queued'], limit: 200 })
        .filter((x) => !ids.includes(x.id));
      for (const x of parked) {
        store.setSetting(`session.${x.id}.wait`, null);
        store.updateSession(x.id, { state: action === 'pause' ? 'paused' : 'stopped' }, 'session.held_with_app');
      }
      // Resume continues exactly these (pipeline steps and the app's other sessions, such as a change request's).
      store.setSetting(heldKey, [
        ...new Set([...store.getSetting<string[]>(heldKey, []), ...ids, ...parked.map((x) => x.id)]),
      ]);
      store.notify({
        appId,
        source: 'You',
        text:
          action === 'pause'
            ? `${app.name} is paused: ${ids.length} session(s) finish their current step and wait. Resume continues them where they stopped.`
            : `${app.name} is stopped: ${ids.length} session(s) ended now; the work stays in the folder. Resume continues them, Restart runs the phase again.`,
        link: `/apps/${appId}`,
      });
      return { sessions: ids.length, phase: null };
    }
    const state = load(appId);
    const current = [...PHASES]
      .reverse()
      .find((p) => ['running', 'gate', 'blocked'].includes(state[p.id]?.status ?? 'idle'));
    if (action === 'resume') {
      store.setSetting(holdKey, false);
      store.setSetting(`app.${appId}.holdKind`, null);
      // A pause still finishing its step: wait for it to settle, so it is continued instead of left paused.
      const pausingUntil = Date.now() + Math.min(waitMs, 15_000);
      while (store.sessions({ appId, states: ['pausing'], limit: 50 }).length && Date.now() < pausingUntil)
        await new Promise((r) => setTimeout(r, 300));
      const ids = new Set<string>(store.getSetting<string[]>(heldKey, []));
      for (const p of PHASES) {
        const st = state[p.id];
        if (!st || !['running', 'blocked'].includes(st.status)) continue;
        for (const ses of Object.values(st.steps ?? {})) {
          const row = ses ? latest(ses) : undefined;
          if (row) ids.add(row.id);
        }
      }
      store.setSetting(heldKey, []);
      let n = 0;
      for (const id of ids) {
        const row = store.session(id);
        // A session without a CLI conversation yet starts again as it was first started (sessions.resume).
        if (!row || !['paused', 'stopped', 'interrupted'].includes(row.state)) continue;
        try {
          sessions.resume(row.id, 'You were paused or stopped by the owner. Continue the task from where you stopped.');
          n++;
        } catch {
          /* already running, or gone: the pipeline re-runs the step */
        }
      }
      store.notify({
        appId,
        source: 'You',
        text: `${app.name} resumed${n ? `: ${n} session(s) continue where they stopped` : ''}.`,
        link: `/apps/${appId}`,
      });
      advance(appId);
      return { sessions: n, phase: current?.id ?? null };
    }
    // restart
    if (!current) throw new Error(`${app.name} has no phase in progress to restart`);
    store.setSetting(holdKey, true);
    const ids = live().map((x) => x.id);
    for (const id of ids) sessions.stop(id);
    const until = Date.now() + waitMs;
    while (live().length && Date.now() < until) await new Promise((r) => setTimeout(r, 500));
    fresher();
    const fresh = load(appId);
    const st = fresh[current.id] as PhaseState;
    const steps = stepsOf(current, appId, st);
    st.notes = {};
    for (const x of steps) {
      reset(st, sid(x));
      if (st.redo) delete st.redo[sid(x)];
      if ((x.kind ?? 'agent') === 'agent')
        // A note also keeps the step cache from handing back the earlier result.
        st.notes[sid(x)] =
          'The owner restarted this phase from scratch: do this step again from its inputs; do not reuse or copy the earlier output.';
    }
    if (st.status === 'gate' && st.needId) store.resolveNeed(st.needId, `${current.name} restarted`);
    st.status = 'running';
    st.attempt = (st.attempt ?? 0) + 1;
    save(appId, fresh);
    store.setSetting(holdKey, false);
    store.notify({
      appId,
      source: 'You',
      text: `${app.name}: ${current.name} restarted from scratch (${steps.length} steps, ${ids.length} session(s) stopped).`,
      link: `/apps/${appId}`,
    });
    advance(appId);
    return { sessions: ids.length, phase: current.id };
  };

  /** True (once) when this session led a pre-warm batch and has now written the cache: advance to fan out. */
  const warmed = (sessionId: string): boolean => {
    for (const v of warmLeaders.values())
      if (v.id === sessionId && !v.warm) {
        v.warm = true;
        v.at = Date.now();
        return true;
      }
    return false;
  };

  return {
    PHASES,
    view,
    start,
    decide,
    advance,
    tick,
    estimate,
    noteMessage,
    autopilot,
    warmed,
    rerun,
    redo,
    control,
    change,
    revertChange,
    changes: changesOf,
  };
}

export type Pipeline = ReturnType<typeof createPipeline>;

/** Step run states by step id (passed, done, failed …), for the checklist audit. */
function runStates(st: PhaseState): Record<string, string | undefined> {
  return Object.fromEntries(Object.entries(st.runs ?? {}).map(([k, r]) => [k, r?.status]));
}
