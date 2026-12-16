import { z } from 'zod';

/**
 * Providers a session can run on: one per harness (agent CLI) Shipwright has a headless adapter for.
 * claude/codex are the original two; gemini, opencode, kimi and ollama run through packages/sessions/harnesses.
 */
export const Provider = z.enum(['claude', 'codex', 'gemini', 'opencode', 'kimi', 'ollama']);
export type Provider = z.infer<typeof Provider>;

export const Effort = z.enum(['low', 'medium', 'high', 'xhigh', 'max']);
export type Effort = z.infer<typeof Effort>;

export const Team = z.enum(['rivet', 'product', 'design', 'qa', 'mobile', 'backend', 'devops', 'marketing']);
export type Team = z.infer<typeof Team>;

/** Lane 1 = plan logins through the official CLIs; Lane 2 = API keys injected per session. */
export const AccountKind = z.enum([
  'claude_login',
  'codex_login',
  'anthropic_key',
  'openai_key',
  'gemini_login',
  'opencode_login',
  'kimi_login',
  /** This machine's Ollama server: local models, no sign-in. */
  'ollama_local',
  /**
   * Free & local providers (packages/router/src/free.ts), run through OpenCode as a custom OpenAI-compatible
   * provider. `plan` holds the catalogue provider id (groq, gemini, lmstudio, …). `free_key` = a free cloud tier
   * whose key is in the OS keychain (`keyName`); `free_local` = a model server on localhost, no key.
   */
  'free_key',
  'free_local',
]);
export type AccountKind = z.infer<typeof AccountKind>;

export const Health = z.enum(['healthy', 'cooling', 'retrying', 'expired', 'paused']);
export type Health = z.infer<typeof Health>;

export const Account = z.object({
  id: z.string(),
  kind: AccountKind,
  label: z.string(),
  owner: z.string().default('you'),
  /** CLAUDE_CONFIG_DIR or CODEX_HOME for logins. */
  configDir: z.string().nullable().default(null),
  /** Keychain entry name for API keys (never the value). */
  keyName: z.string().nullable().default(null),
  plan: z.string().nullable().default(null),
  health: Health.default('healthy'),
  coolingUntil: z.string().nullable().default(null),
  reservePct: z.number().min(0).max(90).default(0),
  slotsMax: z.number().int().min(1).default(2),
  monthCapUsd: z.number().nullable().default(null),
});
export type Account = z.infer<typeof Account>;

export const lane = (kind: AccountKind): 1 | 2 => (kind === 'anthropic_key' || kind === 'openai_key' ? 2 : 1);
const PROVIDER_OF: Record<AccountKind, Provider> = {
  claude_login: 'claude',
  anthropic_key: 'claude',
  codex_login: 'codex',
  openai_key: 'codex',
  gemini_login: 'gemini',
  opencode_login: 'opencode',
  kimi_login: 'kimi',
  ollama_local: 'ollama',
  free_key: 'opencode',
  free_local: 'opencode',
};
/** Free & local provider accounts (they run through OpenCode but are not OpenCode sign-ins). */
export const isFreeKind = (kind: AccountKind): boolean => kind === 'free_key' || kind === 'free_local';
export const providerOf = (kind: AccountKind): Provider => PROVIDER_OF[kind];
/** The Lane 1 login kind for a provider (a plan sign-in, or the local server for Ollama). */
export const loginKindOf = (p: Provider): AccountKind =>
  p === 'claude'
    ? 'claude_login'
    : p === 'codex'
      ? 'codex_login'
      : p === 'ollama'
        ? 'ollama_local'
        : (`${p}_login` as AccountKind);

export const UsageWindow = z.enum(['5h', '7d', '7d_opus', '7d_sonnet', 'month_usd']);
export type UsageWindow = z.infer<typeof UsageWindow>;

export const Usage = z.object({
  accountId: z.string(),
  window: UsageWindow,
  usedPct: z.number(),
  resetsAt: z.string().nullable(),
  source: z.string(),
  readAt: z.string(),
});
export type Usage = z.infer<typeof Usage>;

/** A model the router can pick. `tier` orders quality: 1 = cheapest/fastest, 4 = most capable. */
export const ModelInfo = z.object({
  id: z.string(),
  provider: Provider,
  label: z.string(),
  cliAlias: z.string(),
  tier: z.number().int().min(1).max(5),
  /** USD per million tokens. */
  price: z.object({ input: z.number(), output: z.number(), cacheRead: z.number() }),
});
export type ModelInfo = z.infer<typeof ModelInfo>;

export const Strategy = z.enum(['auto', 'priority', 'cheapest', 'cache', 'headroom', 'reset']);
export type Strategy = z.infer<typeof Strategy>;

export const RoleConfig = z.object({
  role: z.string(),
  label: z.string(),
  team: Team,
  /** Allowed model ids, in priority order. The first is the default. */
  models: z.array(z.string()).min(1),
  effort: Effort,
  fallback: z.string().nullable(),
  /** Minimum model tier. */
  floor: z.number().int().min(1).max(5),
  strategy: Strategy,
  capTurns: z.number().int().positive(),
  capFreshTokens: z.number().int().positive(),
  capMinutes: z.number().int().positive(),
  /** Role whose provider this role must differ from (e.g. tests vs code). */
  mustDifferFrom: z.string().nullable().default(null),
  why: z.string().default(''),
});
export type RoleConfig = z.infer<typeof RoleConfig>;

export const SessionState = z.enum([
  'queued',
  'starting',
  'running',
  'pausing',
  'paused',
  'waiting',
  'blocked',
  'stopped',
  'ended',
  'failed',
  'interrupted',
]);
export type SessionState = z.infer<typeof SessionState>;

export const Lineage = z.enum(['new', 'resume', 'fork', 'handoff']);
export type Lineage = z.infer<typeof Lineage>;

export const SessionRow = z.object({
  id: z.string(),
  appId: z.string().nullable(),
  role: z.string(),
  task: z.string(),
  cli: Provider,
  accountId: z.string(),
  model: z.string(),
  effort: Effort,
  cwd: z.string(),
  pid: z.number().nullable(),
  state: SessionState,
  parentId: z.string().nullable(),
  lineage: Lineage,
  cliSessionId: z.string().nullable(),
  turns: z.number(),
  freshTokens: z.number(),
  cacheReadTokens: z.number(),
  outputTokens: z.number(),
  costUsd: z.number(),
  startedAt: z.string(),
  lastEventAt: z.string(),
  transcriptPath: z.string().nullable(),
  summary: z.string().nullable(),
  command: z.string(),
});
export type SessionRow = z.infer<typeof SessionRow>;

/** A normalized line from either CLI's JSON stream. */
export const StreamEvent = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('init'),
    cliSessionId: z.string(),
    model: z.string().optional(),
    /** MCP servers and how they started (connected, failed, needs-auth, pending). */
    mcp: z.array(z.object({ name: z.string(), status: z.string() })).optional(),
  }),
  z.object({ kind: z.literal('text'), text: z.string() }),
  z.object({ kind: z.literal('tool'), name: z.string(), detail: z.string(), id: z.string().optional() }),
  z.object({
    kind: z.literal('tool_result'),
    detail: z.string(),
    isError: z.boolean(),
    toolUseId: z.string().optional(),
  }),
  z.object({
    kind: z.literal('usage'),
    /** API message id; Claude repeats one message's usage on each content block. */
    messageId: z.string().optional(),
    input: z.number(),
    output: z.number(),
    cacheRead: z.number(),
    cacheWrite: z.number(),
    /** Part of cacheWrite written with the one-hour TTL (Claude reports the 5 min / 1 h split). */
    cacheWrite1h: z.number().optional(),
  }),
  z.object({ kind: z.literal('turn') }),
  /** Claude: the login's organisation restricts the requested model; the CLI runs `effective` instead. */
  z.object({ kind: z.literal('model_restricted'), requested: z.string(), effective: z.string() }),
  z.object({
    kind: z.literal('rate_limit'),
    windows: z.array(z.object({ window: UsageWindow, usedPct: z.number(), resetsAt: z.string().nullable() })),
  }),
  z.object({ kind: z.literal('error'), message: z.string(), status: z.number().optional() }),
  z.object({
    kind: z.literal('result'),
    ok: z.boolean(),
    text: z.string(),
    costUsd: z.number().optional(),
    turns: z.number().optional(),
    /** Claude: the run's real output tokens (message events report output before it is written). */
    outputTotal: z.number().optional(),
  }),
]);
export type StreamEvent = z.infer<typeof StreamEvent>;

export const NeedsYouType = z.enum(['SECRET', 'APPROVAL', 'DECISION', 'HUMAN_ONLY']);
export type NeedsYouType = z.infer<typeof NeedsYouType>;

export const NeedsYou = z.object({
  id: z.string(),
  appId: z.string().nullable(),
  type: NeedsYouType,
  title: z.string(),
  detail: z.string(),
  /** For SECRET items: the variable name to store. */
  secretName: z.string().nullable(),
  blocksSession: z.string().nullable(),
  /** The in-app page where it is answered (e.g. /apps/app_1/design); the card's Open button goes there. */
  link: z.string().nullable().optional(),
  status: z.enum(['open', 'snoozed', 'resolved']),
  snoozedUntil: z.string().nullable(),
  createdAt: z.string(),
});
export type NeedsYou = z.infer<typeof NeedsYou>;

export const App = z.object({
  id: z.string(),
  name: z.string(),
  path: z.string(),
  status: z.enum(['active', 'paused', 'stopped']),
  budgetUsd: z.number(),
  color: z.string(),
});
export type App = z.infer<typeof App>;

export const Notification = z.object({
  id: z.string(),
  at: z.string(),
  appId: z.string().nullable(),
  source: z.string(),
  text: z.string(),
  read: z.boolean(),
  /** In-app path it is about (gate, session, settings page); clicking the notification opens it. */
  link: z.string().nullable().optional(),
});
export type Notification = z.infer<typeof Notification>;

export const CheckStatus = z.enum(['ok', 'warn', 'missing', 'error']);
export type CheckStatus = z.infer<typeof CheckStatus>;

export const MachineCheck = z.object({
  id: z.string(),
  label: z.string(),
  status: CheckStatus,
  detail: z.string(),
  version: z.string().nullable(),
  fix: z.object({ id: z.string(), label: z.string() }).nullable(),
});
export type MachineCheck = z.infer<typeof MachineCheck>;

export const RouteReason = z.object({ factor: z.string(), text: z.string() });
export type RouteReason = z.infer<typeof RouteReason>;

export const RouteCandidate = z.object({
  accountId: z.string(),
  model: z.string(),
  score: z.number(),
  parts: z.record(z.string(), z.number()),
  blockedBy: z.string().nullable(),
});
export type RouteCandidate = z.infer<typeof RouteCandidate>;

export const RouteDecision = z.object({
  role: z.string(),
  task: z.string(),
  appId: z.string().nullable(),
  picked: RouteCandidate.nullable(),
  /** When nothing is available but a plan window resets soon. */
  waitUntil: z.string().nullable(),
  reasons: z.array(RouteReason),
  runnersUp: z.array(RouteCandidate),
});
export type RouteDecision = z.infer<typeof RouteDecision>;

export * from './harnesses';

export const nowIso = (): string => new Date().toISOString();
export const newId = (prefix = ''): string => `${prefix}${crypto.randomUUID().replace(/-/g, '').slice(0, 12)}`;

/** One designed screen state (P4 Design writes these to docs/06-design/screens.json). */
export const DesignScreen = z.object({
  id: z.string().min(1),
  module: z.string().min(1),
  name: z.string().min(1),
  /** default | empty | loading | error | offline, or any other state the designer names. */
  state: z.string().min(1).default('default'),
  /** Image path relative to docs/06-design, e.g. "screens/auth/login.png". */
  file: z.string().min(1),
  width: z.number().positive().optional(),
  height: z.number().positive().optional(),
  pencilNode: z.string().optional(),
  notes: z.string().optional(),
  /** Acceptance-criteria ids this screen covers. */
  acs: z.array(z.string()).optional(),
});
export type DesignScreen = z.infer<typeof DesignScreen>;

/** docs/06-design/screens.json. Paths are relative to docs/06-design. */
export const DesignManifest = z.object({
  screens: z.array(DesignScreen),
  tokens: z.string().optional(),
  pen: z.string().optional(),
});
export type DesignManifest = z.infer<typeof DesignManifest>;

export * from './crew';
export { type AgentTextSummary, clampText, SUMMARY_MAX, summarizeAgentText } from './summarize';
