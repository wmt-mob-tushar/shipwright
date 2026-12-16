/**
 * The crew as a team: each role's squad, mascot, one-line remit and what it audits. Pure data (no node imports), so
 * the renderer's Crew screen and the pipeline's audit verdicts read the same table.
 *
 * Every phase has one audit step owned by a role (PHASE_AUDITS); the Pipeline shows each audit's verdict.
 */

export const SQUADS = [
  'Market analysts',
  'Product',
  'Tech leadership',
  'Design',
  'Dev',
  'QA',
  'Security',
  'DevOps',
  'Store',
  'SEO / ASO',
  'Rivet',
] as const;
export type Squad = (typeof SQUADS)[number];

export interface CrewProfile {
  squad: Squad;
  /** A short mascot name shown on the role's card. */
  mascot: string;
  /** One line: what this role is responsible for. */
  remit: string;
  /** What this role audits, when it owns an audit (null: it builds, it doesn't audit). */
  audits: string | null;
}

export const CREW_PROFILES: Record<string, CrewProfile> = {
  'scout-sort': {
    squad: 'Market analysts',
    mascot: 'Magpie',
    remit: 'Sorts the Ideas radar posts into keep and drop',
    audits: null,
  },
  'scout-shortlist': {
    squad: 'Market analysts',
    mascot: 'Fox',
    remit: 'Picks the ideas worth researching from the sorted posts',
    audits: null,
  },
  'analyst-a': {
    squad: 'Market analysts',
    mascot: 'Hawk',
    remit: 'First independent research pass: pain, market size, competitors',
    audits: null,
  },
  'analyst-b': {
    squad: 'Market analysts',
    mascot: 'Heron',
    remit: 'Second research pass on another provider, blind to the first',
    audits: null,
  },
  reconcile: {
    squad: 'Market analysts',
    mascot: 'Owl',
    remit: 'Reconciles both analysts and decides go, narrow or no-go',
    audits: 'Market and competitor audit: claims checked, sources, disagreements settled',
  },
  'feature-scout': {
    squad: 'Product',
    mascot: 'Meerkat',
    remit: 'Finds the features users really need, scored by evidence from competitors and reviews',
    audits: 'Feature backlog: every feature scored by user need, with the reviews and sources behind it',
  },
  pm: { squad: 'Product', mascot: 'Beaver', remit: 'PRD, MoSCoW scope and acceptance criteria', audits: null },
  architect: {
    squad: 'Tech leadership',
    mascot: 'Spider',
    remit: 'Architecture, data model and one contract per module',
    audits: null,
  },
  'tech-lead': {
    squad: 'Tech leadership',
    mascot: 'Elephant',
    remit: 'Owns technical direction: system design, interface freeze, 3-strike calls',
    audits: 'Plan consistency audit: PRD, architecture, database and threat model agree',
  },
  'db-designer': {
    squad: 'Dev',
    mascot: 'Ant',
    remit: 'Schema, access rules (RLS), indexes and migrations before any code',
    audits: null,
  },
  'design-system': { squad: 'Design', mascot: 'Peacock', remit: 'Tokens, type and components in Pencil', audits: null },
  screens: { squad: 'Design', mascot: 'Chameleon', remit: 'Every screen and state of a module', audits: null },
  'qa-flow': {
    squad: 'QA',
    mascot: 'Meerkat',
    remit: 'Testability of every AC, then the design review',
    audits: 'Design review: every screen, state and AC covered, contrast and touch targets',
  },
  'mobile-dev': {
    squad: 'Dev',
    mascot: 'Otter',
    remit: 'Builds one module per lane in its own worktree',
    audits: null,
  },
  'backend-dev': { squad: 'Dev', mascot: 'Badger', remit: 'API endpoints that follow the contract', audits: null },
  'web-dev': {
    squad: 'Dev',
    mascot: 'Beaver',
    remit: 'The web admin panel: CRUD, moderation, config and audit log from the contracts',
    audits: null,
  },
  supabase: { squad: 'Dev', mascot: 'Mole', remit: 'Migrations, RLS policies and edge functions', audits: null },
  'qa-tests': {
    squad: 'QA',
    mascot: 'Woodpecker',
    remit: 'Tests each module against its contract, on another provider',
    audits: null,
  },
  'qa-device': {
    squad: 'QA',
    mascot: 'Gecko',
    remit: 'Drives a real device through every AC and saves the flows',
    audits: null,
  },
  reviewer: {
    squad: 'Dev',
    mascot: 'Hedgehog',
    remit: 'Reviews every module diff before it merges',
    audits: 'Code review: ACs met, architecture followed, no secrets, states handled',
  },
  debugger: {
    squad: 'Dev',
    mascot: 'Bloodhound',
    remit: 'Takes a module after three failed loops and finds the root cause',
    audits: null,
  },
  'native-dev': {
    squad: 'Dev',
    mascot: 'Beaver',
    remit: 'Audits and fixes the Android and iOS native layers against the current Play and App Store rules',
    audits: 'Native audit: SDK levels, permissions, privacy manifest, usage strings, signing, store rules',
  },
  security: {
    squad: 'Security',
    mascot: 'Rhino',
    remit: 'Threat model before code, scans and a security review after it',
    audits: 'Security audit: secrets, access rules, dependencies, the threat model checklist',
  },
  devops: { squad: 'DevOps', mascot: 'Crab', remit: 'Checks, merges, CI and release builds', audits: null },
  release: {
    squad: 'DevOps',
    mascot: 'Pelican',
    remit: 'Tester notes and the distribution plan',
    audits: 'Release audit: tests green, artifact built, notes and version in order, no open High bugs',
  },
  legal: {
    squad: 'Store',
    mascot: 'Owl',
    remit: 'Terms, privacy policy, subscription and refund terms, and the other legal pages, as drafts for a lawyer',
    audits: null,
  },
  store: {
    squad: 'Store',
    mascot: 'Lion',
    remit: 'Guideline pre-check, privacy labels and data safety',
    audits: 'Store pre-check: App Store and Play rules with evidence',
  },
  marketing: {
    squad: 'SEO / ASO',
    mascot: 'Parrot',
    remit: 'Positioning, listing, ASO keywords and the launch plan',
    audits: 'ASO / SEO audit: listing limits, keyword placement, sourced volumes',
  },
  'brand-namer': {
    squad: 'SEO / ASO',
    mascot: 'Hummingbird',
    remit: 'Name candidates from the research; a script checks stores and domains',
    audits: null,
  },
  triage: { squad: 'Rivet', mascot: 'Sheepdog', remit: 'Summaries, the board and notes', audits: null },
  rivet: { squad: 'Rivet', mascot: 'Dolphin', remit: 'Plans apps and changes with you', audits: null },
  'crew-builder': {
    squad: 'Rivet',
    mascot: 'Bee',
    remit: 'Drafts agents and skills for the marketplace',
    audits: null,
  },
};

export const crewProfile = (role: string): CrewProfile =>
  CREW_PROFILES[role] ?? { squad: 'Rivet', mascot: 'Robot', remit: 'Custom role', audits: null };

export type AuditPhase = 'P2' | 'P3' | 'P4' | 'P5' | 'P6' | 'P7';

/** The audit steps of each phase: the step id that produces the verdict and the role that owns it. */
export const PHASE_AUDITS: { phase: AuditPhase; id: string; role: string; label: string }[] = [
  { phase: 'P2', id: 'market', role: 'reconcile', label: 'Market and competitor audit' },
  { phase: 'P3', id: 'consistency', role: 'tech-lead', label: 'Tech-lead consistency audit' },
  { phase: 'P4', id: 'design', role: 'qa-flow', label: 'Design review' },
  { phase: 'P5', id: 'code', role: 'reviewer', label: 'Code review' },
  { phase: 'P5', id: 'security', role: 'security', label: 'Security audit' },
  { phase: 'P6', id: 'release', role: 'release', label: 'Release audit' },
  { phase: 'P7', id: 'store', role: 'store', label: 'Store pre-check' },
  { phase: 'P7', id: 'aso', role: 'marketing', label: 'ASO / SEO audit' },
];
