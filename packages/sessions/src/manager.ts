import { type ChildProcess, spawn as nodeSpawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { copyFileSync, existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { homedir, setPriority } from 'node:os';
import { dirname, join, relative } from 'node:path';
import { createInterface } from 'node:readline';
import { costUsd, isFreeKind, MODELS, newestRollout, type Router } from '@shipwright/router';
import { MissingSecretsError, type Secrets } from '@shipwright/secrets';
import {
  type Account,
  type Effort,
  type Lineage,
  lane,
  newId,
  nowIso,
  type Provider,
  providerOf,
  type RouteDecision,
  type SessionRow,
  type StreamEvent,
} from '@shipwright/shared';
import type { Store } from '@shipwright/store';
import { buildLaunch, type LaunchMode } from './commands';
import { parserFor } from './harnesses';
import { isLimitNotice, parseClaudeLine, parseCodexLine } from './parsers';
import { prepareContext } from './workspace';

/** Context pack characters a free or OpenCode model gets in its prompt (~2.5K tokens); the rest is in a file. */
export const LEAN_PACK_CHARS = 10_000;

export type SpawnFn = (bin: string, args: string[], opts: { cwd: string; env: NodeJS.ProcessEnv }) => ChildProcess;

/** What a blocked session needs to start again exactly as asked. */
interface PendingLaunch {
  systemPrompt: string | undefined;
  prompt: string;
  /** The caller's prompt without the per-task preamble (context pack), for handoffs. */
  brief?: string;
  opts: { mcpConfigPath?: string | null; secretEnv?: Record<string, string>; fallback?: string | null };
}

/** A message you sent to a session that has not reached its CLI yet (persisted in `session.<id>.inbox`). */
export interface InboxItem {
  id: string;
  text: string;
  at: string;
}

/** What happened to a message sent with `send`. */
/** An MCP server that failed to start, wants sign-in or a key, or keeps erroring (see onToolProblem). */
export interface ToolProblem {
  sessionId: string;
  appId: string | null;
  task: string;
  server: string;
  kind: 'failed' | 'needs-auth' | 'key' | 'limit' | 'error';
  detail: string;
}

const KEY_ERR =
  /api[ _-]?key|unauthori[sz]ed|\b401\b|\b403\b|forbidden|invalid (token|key)|missing (token|key)|authentication/i;
const LIMIT_ERR = /rate.?limit|\b429\b|quota|too many requests/i;
/** A result that is an error even when the server did not flag it (some return the error as plain text). */
const ERRORISH = /^\s*(error|rate.?limit|unauthori|too many requests|forbidden)/i;

export interface SendResult {
  /**
   * sent: the session resumed with it; queued: it waits for the current step (or an account) to finish;
   * interrupting: the session pauses after this step, then resumes with it; handed_off: its account can't take
   * it, so a new session on another account continues the task with it.
   */
  status: 'sent' | 'queued' | 'interrupting' | 'handed_off';
  session: SessionRow;
  /** The session that received it, when that is a handoff. */
  to?: string;
  inbox: InboxItem[];
}

/** Whether a session can take a message now, and how it would get it. */
export interface InputState {
  ok: boolean;
  /** live: queued for the end of the step; resume: resumes now; handoff: continues on another account. */
  mode: 'live' | 'resume' | 'handoff' | 'none';
  reason: string | null;
}

const asMessages = (items: InboxItem[]): string =>
  items.length === 1
    ? (items[0]?.text ?? '')
    : `The owner sent you these messages, oldest first. Act on all of them:\n\n${items.map((m, i) => `${i + 1}. ${m.text}`).join('\n\n')}`;
const withMessages = (prompt: string, items: InboxItem[]): string =>
  items.length
    ? `${prompt}\n\n## Messages from the owner, which come first\n${items.map((m) => `- ${m.text}`).join('\n')}`
    : prompt;
const CONTINUE = 'Continue the task from where you stopped. Check .shipwright/progress.md first.';

export interface ManagerDeps {
  store: Store;
  router: Router;
  secrets: Secrets;
  spawn?: SpawnFn;
  /** Resolves a CLI name to a full path (desktop-launched apps miss nvm's PATH). */
  resolveBin?: (name: string) => string;
  /** Base env for children (e.g. process.env with a login-shell PATH merged in). */
  baseEnv?: () => NodeJS.ProcessEnv;
  /** Grace period between SIGINT and SIGTERM when pausing. */
  pauseGraceMs?: number;
  /** Start a handoff session automatically when an account hits its limit. */
  autoHandoff?: boolean;
  /**
   * Gap between session starts on the same login, plus up to half of it as jitter (default 0 = no stagger). Parallel
   * starts (P5 lanes in one tick) are spaced out so one login doesn't get a burst of new CLIs at once.
   */
  staggerMs?: number;
  /** Retry failed runs and resume waiting ones by themselves (default true). */
  autoRecover?: boolean;
  /** Delay before each automatic retry of a failed run (default 15 s, then 60 s). */
  retryDelaysMs?: number[];
  /**
   * Whether this machine can reach the internet now (the app's network watch). While it can't, a session that fails
   * waits for the network instead of spending its retries and handoffs; it resumes when the network is back.
   */
  online?: () => boolean;
  /** The app is paused or stopped by its owner: its waiting sessions do not start again until it resumes. */
  held?: (appId: string) => boolean;
  /**
   * Team crew for a session: the company library's role instructions and an index of the skills and helper
   * agents installed into the session folder (see @shipwright/library). Return null to skip.
   */
  crew?: (input: {
    role: string;
    appId: string | null;
    cwd: string;
  }) => { instructions: string | null; index: string } | null;
  /**
   * Context size (tokens carried per request) at which a Claude session is handed to a fresh one.
   * The team's token study: past ~300k, cost and recall both get worse. 0 turns it off.
   */
  contextHandoffTokens?: number | (() => number);
  /**
   * How many times a session that reaches its cap continues by itself with a fresh allowance (per run) before it
   * stops and asks you. 0 always asks. Default 1. App and monthly budgets still stop work at 100%.
   */
  capAutoExtend?: number | (() => number);
  /** An MCP tool is not working for a session: Shipwright tells you (a Needs-you card), e.g. a key it needs. */
  onToolProblem?: (p: ToolProblem) => void;
  /**
   * The context pack a new session starts from (see @shipwright/vault): notes from the project vault, so the
   * session does not need earlier chats. Return null to skip.
   */
  contextPack?: (input: {
    sessionId: string;
    appId: string | null;
    role: string;
    task: string;
    cwd: string;
  }) => string | null;
  /** Extra env (e.g. the prompt-cache TTL for a role) and MCP config (e.g. CodeGraph) for a launch. */
  launchExtras?: (s: SessionRow) => {
    env?: Record<string, string>;
    /** Env var → keychain name: injected at spawn, shown as $(keychain NAME), never stored with its value. */
    secretEnv?: Record<string, string>;
    mcpConfigPath?: string | null;
    codexConfig?: string[];
    allowedTools?: string[];
    /** Claude permission mode for agent sessions (they never see the user's own settings). */
    permissionMode?: 'acceptEdits' | 'auto' | 'dontAsk' | 'plan';
    /** Claude: per-session settings file (`--settings`), e.g. the RTK hook. */
    settingsPath?: string | null;
    /** Claude: only the MCP servers Shipwright passes (`--strict-mcp-config`). */
    strictMcpConfig?: boolean;
    /** Claude: `--setting-sources` (e.g. `project,local`: no user-level hooks, plugins, skills, CLAUDE.md). */
    settingSources?: string | null;
    /** Claude: `--exclude-dynamic-system-prompt-sections`. */
    excludeDynamicSections?: boolean;
  };
  /**
   * Rules that are the same for every task of a role on a CLI (terse output, RTK for shells). They go in the
   * stable prefix of the system prompt, before the task, so the prompt cache is shared across tasks.
   */
  promptRules?: (input: { role: string; cli: Provider }) => string[];
  /** False when resuming would re-read a cold transcript; the manager then starts fresh from the handoff note. */
  resumeWarm?: (s: SessionRow) => boolean;
  /** Called once a session settles (ended, stopped, failed, waiting, paused): write the handoff note, sync indexes. */
  onSettled?: (s: SessionRow) => void;
  /** Called for every counted usage event, for prompt-cache stats. */
  onUsage?: (
    s: SessionRow,
    u: {
      input: number;
      output: number;
      cacheRead: number;
      cacheWrite: number;
      cacheWrite1h: number;
      /** False when the stream gave no 5m/1h split for the cache writes. */
      splitKnown?: boolean;
      costUsd: number;
    },
  ) => void;
}

export interface StartInput {
  appId: string | null;
  role: string;
  task: string;
  cwd: string;
  prompt: string;
  /** Override the router's pick. */
  accountId?: string;
  modelId?: string;
  effort?: Effort;
  mcpConfigPath?: string | null;
  agentInstructions?: string;
  secretEnv?: Record<string, string>;
  /** Providers the router's locked rules hold against (role → provider), e.g. this module's developer. */
  providers?: Record<string, Provider>;
  /**
   * Launch settings for this session only, over launchExtras (kept in `session.<id>.overrides`, so resumes keep
   * them), e.g. a read-only `plan` session with only Read/Glob/Grep (the Developer view's Instruct).
   */
  overrides?: { permissionMode?: 'acceptEdits' | 'auto' | 'dontAsk' | 'plan'; allowedTools?: string[] };
}

interface Live {
  child: ChildProcess;
  mode: LaunchMode;
  runCostEstimate: number;
  /** Output tokens counted from this run's message events (corrected by the result's total). */
  runOutput: number;
  startedMs: number;
  /** The session's totals when this run (launch or resume) began: caps count from here, so a resume gets room. */
  base: { turns: number; fresh: number };
  /** Automatic cap extensions used in this run. */
  extended?: number;
  /** Since when the agent waits for the owner's answer (ask_user): that time is not counted against the cap. */
  heldAt?: number;
  /** tool_use id → tool name, to tell which MCP server a result came from. */
  tools?: Map<string, string>;
  stopping: 'pause' | 'stop' | 'limit' | 'cap' | 'context' | null;
  killTimer?: NodeJS.Timeout;
  /**
   * Claude repeats a message's usage on every content block, with output growing as the message is written: count
   * input and cache once per message, and output up to the largest value seen (messageId → output counted).
   */
  seen: Map<string, number>;
  skipTurn: boolean;
  /** Runs after the process exits (e.g. resume on a new model once the pause lands). */
  then?: () => unknown;
}

/** How a handoff continued a task (see SessionManager.recordHandoff). */
export type HandoffPath = 'same-cli' | 'fresh-same-cli' | 'cross-provider';
export interface HandoffRecord {
  at: string;
  from: string;
  to: string;
  appId: string | null;
  role: string;
  path: HandoffPath;
  why: string;
  fromAccount: string;
  toAccount: string;
  toLabel: string;
  cli: Provider;
  model: string;
  /** Estimated tokens a fresh session would have spent rebuilding the context (0 unless `same-cli`). */
  tokensSaved: number;
}
/** Setting with the latest handoffs, newest first (at most 200). */
export const HANDOFF_LOG = 'sessions.handoffs';

/** Owns every CLI process Shipwright starts. One session = one task in one folder. */
/** Errors that mean the connection failed, not the task. */
export const NETWORK_ERROR =
  /\b(ENOTFOUND|EAI_AGAIN|ECONNRESET|ECONNREFUSED|ETIMEDOUT|ENETUNREACH|EHOSTUNREACH|socket hang up|fetch failed|getaddrinfo|network (error|is unreachable)|Connection error|connection (reset|refused|timed out)|Could not resolve host|stream disconnected|error sending request)\b/i;

/**
 * True when a session's next run goes to another provider than its last one and either side is a free model (its
 * OpenCode conversation carries fields, such as reasoning_content, that another provider rejects).
 */
export function movesProvider(last: string | null, next: string): boolean {
  if (!last || !(last.startsWith('free:') || next.startsWith('free:'))) return false;
  const provider = (m: string) => (m.startsWith('free:') ? m.slice(5).split('/')[0] : `plan:${m}`);
  return provider(last) !== provider(next);
}

export class SessionManager extends EventEmitter {
  private readonly live = new Map<string, Live>();
  private readonly spawnFn: SpawnFn;

  constructor(private readonly deps: ManagerDeps) {
    super();
    this.spawnFn =
      deps.spawn ?? ((bin, args, opts) => nodeSpawn(bin, args, { ...opts, stdio: ['pipe', 'pipe', 'pipe'] }));
  }

  /** Marks sessions that were running (or queued behind a stagger) when the app last closed as interrupted. */
  reconcile(): number {
    let n = 0;
    for (const s of this.deps.store.sessions({ states: ['queued', 'starting', 'running', 'pausing'] })) {
      if (this.live.has(s.id)) continue;
      this.deps.store.updateSession(s.id, { state: 'interrupted', pid: null }, 'session.interrupted');
      this.settle(s.id);
      n++;
    }
    return n;
  }

  isLive(id: string): boolean {
    return this.live.has(id);
  }

  /** Role instructions, crew index and context pack for a session's (fresh) CLI context. */
  private context(
    id: string,
    name: string,
    input: Pick<StartInput, 'appId' | 'role' | 'task' | 'cwd' | 'agentInstructions'>,
    cli?: Provider,
  ): { systemPrompt: string; taskPreamble: string } {
    const roleCfg = this.deps.router.role(input.role);
    let crew: { instructions: string | null; index: string } | null = null;
    try {
      crew = this.deps.crew?.({ role: input.role, appId: input.appId, cwd: input.cwd }) ?? null;
    } catch {
      crew = null; // the library is optional; a broken checkout never blocks a session
    }
    let contextPack: string | null = null;
    try {
      contextPack =
        this.deps.contextPack?.({
          sessionId: id,
          appId: input.appId,
          role: input.role,
          task: input.task,
          cwd: input.cwd,
        }) ?? null;
    } catch {
      contextPack = null; // a vault that cannot be read never blocks a session
    }
    // Free and OpenCode models have small request limits: a large pack makes every request "too large". They get
    // the start of the pack, and the whole pack as a file to read the parts they need.
    if (contextPack && (cli === 'opencode' || cli === 'ollama') && contextPack.length > LEAN_PACK_CHARS) {
      try {
        const dir = join(input.cwd, '.shipwright');
        mkdirSync(dir, { recursive: true });
        writeFileSync(join(dir, 'context-pack.md'), contextPack);
        contextPack = `${contextPack.slice(0, LEAN_PACK_CHARS)}\n\n[… shortened to fit this model. The full context is in .shipwright/context-pack.md: search it (grep) for the parts this task needs instead of reading it all.]`;
      } catch {
        contextPack = contextPack.slice(0, LEAN_PACK_CHARS);
      }
    }
    let promptRules: string[] = [];
    try {
      promptRules = cli ? (this.deps.promptRules?.({ role: input.role, cli }) ?? []) : [];
    } catch {
      promptRules = [];
    }
    return prepareContext({
      promptRules,
      cwd: input.cwd,
      sessionName: name,
      role: roleCfg,
      task: input.task,
      agentInstructions: input.agentInstructions ?? crew?.instructions ?? undefined,
      crewIndex: crew?.index,
      contextPack: contextPack ?? undefined,
    });
  }

  /** Routes (unless overridden), prepares the context, records the session and spawns the CLI. */
  start(input: StartInput): { session: SessionRow; decision: RouteDecision | null } {
    const { store, router } = this.deps;
    const roleCfg = router.role(input.role);
    let decision: RouteDecision | null = null;
    let accountId = input.accountId;
    let modelId = input.modelId;
    let pinNote: string | null = null;
    if (!accountId || !modelId) {
      // A model given without an account (the tech lead moved the task to another model): the account must be one
      // that runs that model, or a Claude login would be handed a GPT model and start the wrong CLI without its login.
      decision = router.decide({
        role: input.role,
        task: input.task,
        appId: input.appId,
        providers: input.providers,
        ...(modelId && !accountId ? { model: modelId } : {}),
      });
      // The given model is a preference: when no login can run it now (all at their limits), the task goes to the
      // role's usual routing instead of waiting hours for that one model.
      if (!decision.picked && modelId && !accountId) {
        const usual = router.decide({
          role: input.role,
          task: input.task,
          appId: input.appId,
          providers: input.providers,
        });
        if (usual.picked) {
          const until = decision.waitUntil ? ` until ${decision.waitUntil.slice(11, 16)} UTC` : ' now';
          pinNote = `${modelId} has no free login${until}, so this runs on ${usual.picked.model} instead.`;
          decision = usual;
          modelId = usual.picked.model;
        }
      }
      if (!decision.picked) {
        const until = decision.waitUntil ? ` until ${decision.waitUntil.slice(11, 16)}` : '';
        throw new NoCapacityError(`No account can run "${input.role}" now${until}`, decision);
      }
      accountId ??= decision.picked.accountId;
      modelId ??= decision.picked.model;
    }
    const account = store.account(accountId);
    if (!account) throw new Error(`Unknown account ${accountId}`);
    const id = newId('ses_');
    const seq =
      store.sessions({ limit: 5000 }).filter((s) => s.appId === input.appId && s.role === input.role).length + 1;
    const ctx = this.context(id, `${input.appId ?? 'local'}/${input.role}#${seq}`, input, providerOf(account.kind));
    const row: SessionRow = {
      id,
      appId: input.appId,
      role: input.role,
      task: input.task,
      cli: providerOf(account.kind),
      accountId: account.id,
      model: modelId,
      effort: input.effort ?? roleCfg.effort,
      cwd: input.cwd,
      pid: null,
      state: 'queued',
      parentId: null,
      lineage: 'new',
      cliSessionId: providerOf(account.kind) === 'claude' ? randomUUID() : null,
      turns: 0,
      freshTokens: 0,
      cacheReadTokens: 0,
      outputTokens: 0,
      costUsd: 0,
      startedAt: nowIso(),
      lastEventAt: nowIso(),
      transcriptPath: null,
      summary: null,
      command: '',
    };
    store.insertSession(row);
    // An effort given for this session (New session dialog, a hand-off of a pinned one) stays; otherwise every run
    // takes the role's current effort, so a preset change reaches the next run without pausing anything.
    if (input.effort) store.setSetting(`session.${id}.effortPinned`, true);
    if (pinNote) this.line(id, 'system', pinNote);
    if (input.overrides) store.setSetting(`session.${id}.overrides`, input.overrides);
    // Kept so a run that fails before its first turn can be retried exactly as it was started.
    // The system prompt is the same for every task of the role (cached prefix); the context pack and the task
    // line lead the first user message.
    const prompt = `${ctx.taskPreamble}${input.prompt}`;
    store.setSetting(`session.${id}.launch`, {
      systemPrompt: ctx.systemPrompt,
      prompt,
      brief: input.prompt,
      opts: { mcpConfigPath: input.mcpConfigPath, fallback: roleCfg.fallback },
    } satisfies PendingLaunch);
    this.launchStaggered(row, account, () =>
      this.launch(this.mustGet(id), account, 'new', ctx.systemPrompt, prompt, {
        mcpConfigPath: input.mcpConfigPath,
        secretEnv: input.secretEnv,
        fallback: roleCfg.fallback,
      }),
    );
    // Routed by the router (not placed on an account by hand): it may move back to a plan login later (homeCheck).
    if (decision) store.setSetting(`session.${id}.routed`, true);
    return { session: store.session(id)!, decision };
  }

  /**
   * Resumes a paused, waiting or interrupted session on the same account and model (cache stays warm). Messages
   * you queued for it go with the prompt (or are the prompt, when none is given).
   */
  resume(id: string, prompt?: string, opts: { modelId?: string } = {}): SessionRow {
    if (this.live.has(id)) throw new Error('Session is already running');
    const queued = this.inbox(id);
    const text = prompt === undefined ? (queued.length ? asMessages(queued) : CONTINUE) : withMessages(prompt, queued);
    const row = this.resumeWith(id, text, opts);
    this.delivered(id, queued);
    return row;
  }

  private resumeWith(id: string, prompt: string, opts: { modelId?: string }): SessionRow {
    let s = this.mustGet(id);
    if (opts.modelId && opts.modelId !== s.model) {
      this.deps.store.updateSession(id, { model: opts.modelId }, 'session.model_changed');
      this.line(id, 'system', `Model changed from ${s.model} to ${opts.modelId}.`);
      s = this.mustGet(id);
    } else if (this.deps.resumeWarm && !this.deps.resumeWarm(s)) {
      // The prompt cache has expired: resuming would re-send the whole transcript at full price. Refresh this
      // same session with a fresh context built from its handoff note and progress file instead.
      this.settle(id); // write its handoff note first, so the fresh context's pack includes it
      if (this.refresh(id, 'it stopped a while ago and its prompt cache has expired', prompt)) {
        this.deps.store.updateSession(id, {}, 'session.cold_resume_refresh');
        return this.mustGet(id);
      }
    }
    const account = this.deps.store.account(s.accountId);
    if (!account) throw new Error(`Its account (${s.accountId}) is no longer set up`);
    if (!s.cliSessionId || s.turns === 0) {
      // Nothing to resume yet (it stopped before its first turn): start it again exactly as it was first started.
      const spec = this.deps.store.getSetting<PendingLaunch | null>(`session.${id}.launch`, null);
      if (s.cli === 'claude') this.deps.store.updateSession(id, { cliSessionId: randomUUID() });
      this.launch(
        this.mustGet(id),
        account,
        'new',
        spec?.systemPrompt,
        spec?.prompt ? `${spec.prompt}\n\n${prompt}` : prompt,
        spec?.opts ?? {},
      );
      this.deps.store.updateSession(id, {}, 'session.restarted');
      return this.deps.store.session(id)!;
    }
    // Claude keeps a conversation in the config folder of the login that ran it: after a handoff to another login
    // the transcript is copied over first; if it is nowhere on this machine, carry on in a fresh context instead of
    // failing with "No conversation found".
    if (s.cli === 'claude' && this.ensureClaudeTranscript(s, account) === 'lost') {
      this.line(id, 'system', 'Its conversation file is gone; continuing in a fresh context from the progress notes.');
      if (this.refresh(id, 'its earlier conversation could not be found', prompt)) return this.mustGet(id);
    }
    this.launch(s, account, 'resume', undefined, prompt, {});
    this.deps.store.updateSession(id, {}, 'session.resumed');
    return this.deps.store.session(id)!;
  }

  /** Next free start time per login (ms), for spacing out a burst of starts. */
  private readonly nextStart = new Map<string, number>();

  /**
   * Runs `go` now, or after a short delay when another session started on this login moments ago (staggerMs plus
   * jitter per start already queued). The row stays `queued` meanwhile; a session stopped before then never starts.
   */
  private launchStaggered(row: SessionRow, account: Account, go: () => void): void {
    const gap = this.deps.staggerMs ?? 0;
    const now = Date.now();
    const at = Math.max(now, this.nextStart.get(account.id) ?? 0);
    this.nextStart.set(account.id, at + (gap > 0 ? gap + Math.round(Math.random() * gap * 0.5) : 0));
    const delay = at - now;
    if (delay <= 0) {
      go();
      return;
    }
    this.line(row.id, 'system', `Queued ${Math.ceil(delay / 1000)} s behind other starts on ${account.label}.`);
    setTimeout(() => {
      const cur = this.deps.store.session(row.id);
      if (cur?.state !== 'queued' || this.live.has(row.id)) return;
      try {
        go();
      } catch (e) {
        this.line(row.id, 'error', `Could not start: ${(e as Error).message}`);
        this.deps.store.updateSession(row.id, { state: 'failed' }, 'session.failed');
        this.emitChange(row.id);
      }
    }, delay).unref?.();
  }

  /**
   * Brings a session's CLI conversation into `account`'s config folder so that login can resume it: Claude's
   * transcript (projects/<cwd>/<id>.jsonl) or Codex's rollout (sessions/YYYY/MM/DD/rollout-…-<id>.jsonl, which
   * `codex exec resume <id>` finds by id under CODEX_HOME). Other CLIs keep sessions in their own stores: 'unknown'.
   */
  transferConversation(s: SessionRow, account: Account): 'ok' | 'lost' | 'unknown' {
    if (s.cli === 'claude') return this.ensureClaudeTranscript(s, account);
    if (s.cli === 'codex') return this.ensureCodexRollout(s, account);
    return 'unknown';
  }

  private ensureCodexRollout(s: SessionRow, account: Account): 'ok' | 'lost' | 'unknown' {
    if (!s.cliSessionId) return 'unknown';
    const homeOf = (a: Account) => a.configDir ?? join(homedir(), '.codex');
    const target = homeOf(account);
    if (newestRollout(target, s.cliSessionId)) return 'ok';
    for (const other of this.deps.store.accounts()) {
      if (other.kind !== account.kind || other.id === account.id) continue;
      const src = newestRollout(homeOf(other), s.cliSessionId);
      if (!src) continue;
      try {
        const dst = join(target, relative(homeOf(other), src));
        mkdirSync(dirname(dst), { recursive: true });
        copyFileSync(src, dst);
        this.line(s.id, 'system', `Brought its conversation over from ${other.label}.`);
        return 'ok';
      } catch {
        return 'unknown';
      }
    }
    return 'lost';
  }

  /** Makes sure the Claude transcript is in `account`'s config folder, copying it from another login. */
  private ensureClaudeTranscript(s: SessionRow, account: Account): 'ok' | 'lost' | 'unknown' {
    if (!s.cliSessionId) return 'unknown';
    const rel = join('projects', s.cwd.replace(/[/.]/g, '-'), `${s.cliSessionId}.jsonl`);
    const dirOf = (a: Account) => a.configDir ?? join(homedir(), '.claude');
    const target = join(dirOf(account), rel);
    if (existsSync(target)) return 'ok';
    for (const other of this.deps.store.accounts()) {
      if (other.kind !== 'claude_login' || other.id === account.id) continue;
      const src = join(dirOf(other), rel);
      if (!existsSync(src)) continue;
      try {
        mkdirSync(dirname(target), { recursive: true });
        copyFileSync(src, target);
        this.line(s.id, 'system', `Brought its conversation over from ${other.label}.`);
        return 'ok';
      } catch {
        return 'unknown';
      }
    }
    // Only a login whose CLI has written this project's folder can say the file is really gone.
    return existsSync(dirname(target)) ? 'lost' : 'unknown';
  }

  /**
   * Changes a session's model and carries on in the same session (same transcript, same row). A running session
   * is paused after its current step and resumed on the new model; a stopped one just resumes on it.
   */
  switchModel(id: string, modelId: string, prompt?: string): SessionRow {
    const s = this.mustGet(id);
    const l = this.live.get(id);
    if (l) {
      l.then = () => this.resume(id, prompt, { modelId });
      this.line(id, 'system', `Switching to ${modelId} after the current step.`);
      this.pause(id);
      return this.mustGet(id);
    }
    if (!s.cliSessionId && s.turns === 0) {
      this.deps.store.updateSession(id, { model: modelId }, 'session.model_changed');
      this.emitChange(id);
      return this.mustGet(id);
    }
    return this.resume(id, prompt, { modelId });
  }

  // --- chat: messages from you to a session -----------------------------------

  /** Messages queued for a session: sent while it ran, or while no account could take them. Oldest first. */
  inbox(id: string): InboxItem[] {
    return this.deps.store.getSetting<InboxItem[] | null>(`session.${id}.inbox`, null) ?? [];
  }

  private setInbox(id: string, items: InboxItem[]): void {
    this.deps.store.setSetting(`session.${id}.inbox`, items.length ? items : null);
  }

  /** Queued messages that reached the CLI leave the inbox and become `user` lines ("you") in the log. */
  private delivered(id: string, items: InboxItem[]): void {
    if (!items.length) return;
    const gone = new Set(items.map((m) => m.id));
    this.setInbox(
      id,
      this.inbox(id).filter((m) => !gone.has(m.id)),
    );
    for (const m of items) this.line(id, 'user', m.text);
    const w = this.deps.store.getSetting<{ reason: string } | null>(`session.${id}.wait`, null);
    if (w?.reason === 'message') this.deps.store.setSetting(`session.${id}.wait`, null);
    this.emitChange(id);
  }

  /** Takes back a queued message before it is delivered. */
  cancelQueued(id: string, messageId: string): InboxItem[] {
    const left = this.inbox(id).filter((m) => m.id !== messageId);
    this.setInbox(id, left);
    // A session that only waited to deliver your messages goes back to how it was.
    const w = this.deps.store.getSetting<{ reason: string; prev?: string } | null>(`session.${id}.wait`, null);
    const s = this.deps.store.session(id);
    if (
      !left.length &&
      ['message', 'account'].includes(w?.reason ?? '') &&
      s?.state === 'waiting' &&
      !this.live.has(id)
    ) {
      this.deps.store.setSetting(`session.${id}.wait`, null);
      this.deps.store.updateSession(
        id,
        { state: (w?.prev ?? 'ended') as SessionRow['state'] },
        'session.message_cancelled',
      );
    }
    this.emitChange(id);
    return left;
  }

  /** Its own account can run it now (healthy, or cooled down). */
  private usable(acc: Account | undefined): boolean {
    if (!acc) return false;
    if (['healthy', 'retrying'].includes(acc.health) && !acc.coolingUntil) return true;
    return (
      acc.health !== 'expired' &&
      acc.health !== 'paused' &&
      !!acc.coolingUntil &&
      Date.parse(acc.coolingUntil) <= Date.now()
    );
  }

  /** Whether a session can take a message now, and how. Reads only (no routing decision is recorded). */
  inputState(id: string): InputState {
    const s = this.deps.store.session(id);
    if (!s) return { ok: false, mode: 'none', reason: 'This session no longer exists.' };
    if (this.live.has(id) || ['queued', 'starting', 'running', 'pausing'].includes(s.state))
      return { ok: true, mode: 'live', reason: null };
    if (s.state === 'blocked')
      return { ok: false, mode: 'none', reason: 'It is waiting for a secret. Add it and the session carries on.' };
    const acc = this.deps.store.account(s.accountId);
    if (this.usable(acc)) return { ok: true, mode: 'resume', reason: null };
    const why = !acc
      ? 'Its account is no longer set up'
      : acc.health === 'expired'
        ? `${acc.label} needs signing in again`
        : acc.coolingUntil
          ? `${acc.label} is cooling down until ${new Date(acc.coolingUntil).toTimeString().slice(0, 5)}`
          : `${acc.label} is ${acc.health}`;
    let alt: { accountId: string; model: string } | undefined;
    try {
      const d = this.deps.router.preview({ role: s.role, task: s.task, appId: s.appId });
      alt = [d.picked, ...d.runnersUp].find((c) => !!c && !c.blockedBy && c.accountId !== s.accountId) ?? undefined;
    } catch {
      alt = undefined;
    }
    if (alt) {
      const label = this.deps.store.account(alt.accountId)?.label ?? alt.accountId;
      return {
        ok: true,
        mode: 'handoff',
        reason: `${why}. Your message goes to a new session on ${label} · ${alt.model}.`,
      };
    }
    return { ok: false, mode: 'none', reason: `${why}, and no other account can take it now.` };
  }

  /**
   * Sends a message to a session. A stopped one (paused, ended, failed, waiting …) resumes in the same session with
   * it as the prompt, or hands off with it when its account can't run. A running one gets it when the current
   * step finishes (or, with `interrupt`, pauses after this step and resumes with it). `queue` keeps it until an
   * account can take it. Each message lands in the log as a `user` line once the CLI gets it.
   */
  send(id: string, text: string, opts: { interrupt?: boolean; queue?: boolean } = {}): SendResult {
    const { store } = this.deps;
    const s = this.mustGet(id);
    const body = text.trim();
    if (!body) throw new Error('Write a message first');
    this.setInbox(id, [...this.inbox(id), { id: newId('msg_'), text: body, at: nowIso() }]);
    store.event('session.message', { text: body.slice(0, 500) }, { appId: s.appId, subject: id });
    const l = this.live.get(id);
    if (l || ['queued', 'starting', 'running', 'pausing'].includes(s.state)) {
      if (l && opts.interrupt && (!l.stopping || (l.stopping === 'pause' && !l.then))) {
        l.then = () => this.deliver(id);
        if (!l.stopping) {
          this.line(id, 'system', 'Pausing after the current step to give it your message.');
          this.pause(id);
        }
        return this.sent(id, 'interrupting');
      }
      return this.sent(id, 'queued');
    }
    if (s.state === 'blocked') return this.sent(id, 'queued');
    if (opts.queue) {
      this.waitForAccount(id);
      return this.sent(id, 'queued');
    }
    return this.deliver(id);
  }

  private sent(id: string, status: SendResult['status'], to?: string): SendResult {
    this.emitChange(id);
    return { status, session: this.mustGet(id), inbox: this.inbox(id), ...(to ? { to } : {}) };
  }

  /** Nobody can take the queued messages now: the supervisor (recheck) delivers them once an account can. */
  private waitForAccount(id: string): void {
    const s = this.mustGet(id);
    if (s.state === 'waiting') return; // already waiting (retry, limit): it takes the messages when it resumes
    this.deps.store.setSetting(`session.${id}.wait`, {
      reason: 'message',
      prev: s.state,
      since: nowIso(),
      checkedAt: nowIso(),
    });
    this.deps.store.updateSession(id, { state: 'waiting' }, 'session.waiting');
    this.line(id, 'system', 'Your message is queued; it goes out as soon as an account can take it.');
  }

  /** Gives a stopped session its queued messages: resume, else hand off, else wait for an account. */
  private deliver(id: string): SendResult {
    const { store, router } = this.deps;
    if (this.live.has(id) || !this.inbox(id).length) return this.sent(id, 'queued');
    const s = this.mustGet(id);
    const how = this.inputState(id);
    if (how.mode === 'resume') {
      const acc = store.account(s.accountId);
      if (acc?.coolingUntil) router.signal(acc.id, { kind: 'success' });
      store.setSetting(`session.${id}.wait`, null);
      this.resume(id);
      return this.sent(id, 'sent');
    }
    if (how.mode === 'handoff') {
      this.handoff(id, 'account');
      const child = store
        .sessions({ limit: 500 })
        .filter((x) => x.parentId === id && x.lineage === 'handoff')
        .sort((a, b) => b.startedAt.localeCompare(a.startedAt))[0];
      if (child && !this.inbox(id).length) return this.sent(id, 'handed_off', child.id);
      return this.sent(id, 'queued');
    }
    this.waitForAccount(id);
    return this.sent(id, 'queued');
  }

  /** Forks a session into a new one (the original is kept). Same CLI only; the model may change within it. */
  fork(id: string, opts: { modelId?: string; prompt?: string } = {}): SessionRow {
    const p = this.mustGet(id);
    if (!p.cliSessionId) throw new Error('This session has no CLI id yet, so it cannot be forked');
    const account = this.deps.store.account(p.accountId)!;
    const child: SessionRow = {
      ...p,
      id: newId('ses_'),
      parentId: p.id,
      lineage: 'fork',
      model: opts.modelId ?? p.model,
      state: 'queued',
      pid: null,
      turns: 0,
      freshTokens: 0,
      cacheReadTokens: 0,
      outputTokens: 0,
      costUsd: 0,
      startedAt: nowIso(),
      lastEventAt: nowIso(),
      summary: null,
      transcriptPath: null,
      command: '',
    };
    this.deps.store.insertSession(child);
    this.launch(
      child,
      account,
      'fork',
      undefined,
      opts.prompt ?? 'Try a different approach to the same task. Check .shipwright/progress.md first.',
      {},
    );
    this.deps.store.updateSession(p.id, {}, 'session.forked');
    return this.deps.store.session(child.id)!;
  }

  /** Graceful pause: interrupt after the current step; the CLI saves the transcript so resume continues it. */
  pause(id: string): void {
    const l = this.live.get(id);
    if (!l) return;
    l.stopping = 'pause';
    this.deps.store.updateSession(id, { state: 'pausing' }, 'session.pausing');
    this.emitChange(id);
    l.child.kill('SIGINT');
    l.killTimer = setTimeout(() => l.child.kill('SIGTERM'), this.deps.pauseGraceMs ?? 10_000);
  }

  /** Hard stop now. Work stays in the folder; the task can restart from its checkpoint. */
  stop(id: string): void {
    const l = this.live.get(id);
    if (!l) {
      const s = this.deps.store.session(id);
      if (s && !['ended', 'stopped', 'failed'].includes(s.state))
        this.deps.store.updateSession(id, { state: 'stopped' }, 'session.stopped');
      return;
    }
    l.stopping = 'stop';
    l.child.kill('SIGTERM');
  }

  pauseApp(appId: string | null): number {
    const ids = [...this.live.keys()].filter((id) => this.deps.store.session(id)?.appId === appId);
    for (const id of ids) this.pause(id);
    return ids.length;
  }

  stopApp(appId: string | null): number {
    const ids = [...this.live.keys()].filter((id) => this.deps.store.session(id)?.appId === appId);
    for (const id of ids) this.stop(id);
    return ids.length;
  }

  /** Called when a missing secret is saved: resumes the sessions it blocked. */
  unblock(sessionId: string): SessionRow | undefined {
    const s = this.deps.store.session(sessionId);
    if (s?.state !== 'blocked') return s;
    const account = this.deps.store.account(s.accountId)!;
    const mode: LaunchMode = s.cliSessionId && s.turns > 0 ? 'resume' : 'new';
    // Relaunch exactly what was blocked: same instructions, prompt, secret names and MCP config.
    const p = this.deps.store.getSetting<PendingLaunch | null>(`session.${sessionId}.pending`, null);
    this.deps.store.setSetting(`session.${sessionId}.pending`, null);
    const queued = this.inbox(sessionId);
    if (p && mode === 'new') this.launch(s, account, 'new', p.systemPrompt, withMessages(p.prompt, queued), p.opts);
    else
      this.launch(
        s,
        account,
        mode,
        undefined,
        withMessages('Continue the task. The missing secret is now available.', queued),
        p?.opts ?? {},
      );
    this.delivered(sessionId, queued);
    return this.deps.store.session(sessionId);
  }

  // ---------------------------------------------------------------------------

  private mustGet(id: string): SessionRow {
    const s = this.deps.store.session(id);
    if (!s) throw new Error(`Unknown session ${id}`);
    return s;
  }

  private emitChange(id: string): void {
    this.emit('change', this.deps.store.session(id));
  }

  /** A notification about a session; clicking it opens that session's live log. */
  private tell(id: string, text: string): void {
    const s = this.deps.store.session(id);
    // The supervisor rechecks waiting sessions every few minutes: say the same thing once, not on every check.
    const key = `session.${id}.told`;
    if (this.deps.store.getSetting<string | null>(key, null) === text) return;
    this.deps.store.setSetting(key, text);
    try {
      this.deps.store.notify({
        appId: s?.appId ?? null,
        source: 'Rivet',
        text: s ? `${s.role} · ${s.task}: ${text}` : text,
        link: `/agents/sessions?id=${id}`,
      });
    } catch {
      /* notifications are a convenience */
    }
  }

  private line(id: string, kind: string, text: string): void {
    const seq = this.deps.store.addLine(id, kind, text);
    this.emit('line', { sessionId: id, seq, kind, text, at: nowIso() });
  }

  private launch(
    s: SessionRow,
    account: Account,
    mode: LaunchMode,
    systemPrompt: string | undefined,
    prompt: string,
    opts: { mcpConfigPath?: string | null; secretEnv?: Record<string, string>; fallback?: string | null },
  ): void {
    const { store } = this.deps;
    // A plan login runs only its own CLI's models. A session that holds a model of the other CLI (made before
    // routing kept them together, or by an old retry) moves to a login that runs it, and starts there fresh;
    // otherwise every retry would start the wrong CLI without its sign-in and fail the same way.
    const wants = MODELS.find((m) => m.id === s.model)?.provider;
    const plan = account.kind === 'claude_login' || account.kind === 'codex_login';
    if (plan && (wants === 'claude' || wants === 'codex') && wants !== providerOf(account.kind)) {
      const d = this.deps.router.decide({ role: s.role, task: s.task, appId: s.appId, model: s.model });
      const to = d.picked ? store.account(d.picked.accountId) : undefined;
      if (to) {
        this.line(
          s.id,
          'system',
          `${s.model} runs on the ${wants} CLI, not on ${account.label}: moved to ${to.label}.`,
        );
        store.updateSession(
          s.id,
          { accountId: to.id, cli: providerOf(to.kind), cliSessionId: null },
          'session.account_changed',
        );
        s = store.session(s.id) ?? { ...s, accountId: to.id, cli: providerOf(to.kind) };
        account = to;
        if (mode !== 'new') {
          // A resume carried only "continue": the new CLI has no transcript, so give it the whole task back (its
          // context pack and brief, as first started) plus where the earlier run got to.
          const spec = store.getSetting<PendingLaunch | null>(`session.${s.id}.launch`, null);
          const words = this.lastWords(s.id);
          prompt = [
            spec?.prompt ?? '',
            `An earlier run of this task on another CLI made progress before it moved here. Read .shipwright/progress.md and the current files first, then continue; do not redo finished work.${words ? `\nIts last messages:\n${words}` : ''}`,
            prompt,
          ]
            .filter(Boolean)
            .join('\n\n');
          systemPrompt ??= spec?.systemPrompt;
          opts = { ...(spec?.opts ?? {}), ...opts };
        }
        mode = 'new';
      }
    }
    // A free model's conversation (run through OpenCode) holds provider-specific fields: an earlier provider's
    // "reasoning_content" makes another reject the whole request ("property 'reasoning_content' is unsupported").
    // Moving a free session to another provider (or between a free and a plan model) starts fresh with a handoff.
    const lastKey = `session.${s.id}.lastModel`;
    const last = store.getSetting<string | null>(lastKey, null);
    if (mode !== 'new' && movesProvider(last, s.model)) {
      const spec = store.getSetting<PendingLaunch | null>(`session.${s.id}.launch`, null);
      const words = this.lastWords(s.id);
      prompt = [
        spec?.prompt ?? '',
        `An earlier run of this task on another model (${last}) made progress before it moved here. Read .shipwright/progress.md and the current files first, then continue; do not redo finished work.${words ? `\nIts last messages:\n${words}` : ''}`,
        prompt,
      ]
        .filter(Boolean)
        .join('\n\n');
      systemPrompt ??= spec?.systemPrompt;
      opts = { ...(spec?.opts ?? {}), ...opts };
      store.updateSession(s.id, { cliSessionId: null }, 'session.account_changed');
      s = store.session(s.id) ?? { ...s, cliSessionId: null };
      this.line(s.id, 'system', `Moved from ${last} to ${s.model}: started fresh there with the progress so far.`);
      mode = 'new';
    }
    store.setSetting(lastKey, s.model);
    // Settings › Models and routing changed the role's effort (a preset, or by hand): this run uses it. A running
    // session is never paused for it; it keeps its effort until its next run (a retry, resume or hand-off).
    if (mode !== 'new' && !store.getSetting<boolean>(`session.${s.id}.effortPinned`, false)) {
      const now = this.deps.router.role(s.role).effort;
      if (now && now !== s.effort) {
        this.line(s.id, 'system', `Effort ${s.effort} → ${now}: the role's setting changed, so this run uses it.`);
        store.updateSession(s.id, { effort: now });
        s = store.session(s.id) ?? { ...s, effort: now };
      }
    }
    const extras = {
      ...(this.deps.launchExtras?.(s) ?? {}),
      ...store.getSetting<StartInput['overrides']>(`session.${s.id}.overrides`, {}),
    };
    const launch = buildLaunch({
      mode,
      account,
      modelId: s.model,
      effort: s.effort,
      cwd: s.cwd,
      sessionId: mode === 'new' && s.cli === 'claude' && s.cliSessionId ? s.cliSessionId : s.id,
      cliSessionId: s.cliSessionId,
      name: `${s.appId ?? 'local'}/${s.role}`,
      fallbackModelId: opts.fallback ?? null,
      appendSystemPrompt: systemPrompt,
      mcpConfigPath: opts.mcpConfigPath ?? extras.mcpConfigPath ?? null,
      secretEnv: { ...(extras.secretEnv ?? {}), ...(opts.secretEnv ?? {}) },
      extraEnv: extras.env,
      codexConfig: extras.codexConfig,
      allowedTools: extras.allowedTools,
      permissionMode: extras.permissionMode,
      settingsPath: extras.settingsPath ?? null,
      strictMcpConfig: extras.strictMcpConfig,
      settingSources: extras.settingSources ?? null,
      excludeDynamicSections: extras.excludeDynamicSections,
    });
    let secretEnv: Record<string, string>;
    try {
      secretEnv = this.deps.secrets.inject(launch.secretEnv);
    } catch (e) {
      if (e instanceof MissingSecretsError) {
        store.updateSession(s.id, { state: 'blocked', command: launch.display }, 'session.blocked');
        store.setSetting(`session.${s.id}.pending`, { systemPrompt, prompt, opts } satisfies PendingLaunch);
        for (const name of e.names)
          store.openNeed({
            appId: s.appId,
            type: 'SECRET',
            title: `Add ${name}`,
            detail: `${s.role} · ${s.task} is waiting for it. Only this task is paused.`,
            secretName: name,
            blocksSession: s.id,
          });
        this.emitChange(s.id);
        return;
      }
      throw e;
    }
    const env: NodeJS.ProcessEnv = { ...(this.deps.baseEnv?.() ?? process.env), ...launch.env, ...secretEnv };
    if (account.kind === 'claude_login') delete env.ANTHROPIC_API_KEY;
    if (account.kind === 'codex_login') delete env.OPENAI_API_KEY;
    const bin = this.deps.resolveBin?.(launch.bin) ?? launch.bin;
    // OpenCode and Kimi take the prompt as an argument; the others read it from stdin.
    const asArg = launch.promptAsArg;
    const argv =
      asArg === undefined || asArg === null
        ? launch.args
        : [...launch.args, ...(asArg ? [asArg] : []), `${launch.promptPrefix}${prompt}`];
    const child = this.spawnFn(bin, argv, { cwd: s.cwd, env });
    // Agents run at low CPU priority (setting \`sessions.nice\`, 0-19, default 10) so the machine stays responsive; the
    // builds and tests they start inherit it.
    const nice = this.deps.store.getSetting<number>('sessions.nice', 10);
    if (child.pid && nice > 0)
      try {
        setPriority(child.pid, Math.min(19, nice));
      } catch {
        /* not allowed here: run at normal priority */
      }
    const l: Live = {
      child,
      mode,
      runCostEstimate: 0,
      runOutput: 0,
      startedMs: Date.now(),
      base: { turns: s.turns, fresh: s.freshTokens },
      stopping: null,
      seen: new Map(),
      skipTurn: false,
    };
    this.live.set(s.id, l);
    store.updateSession(
      s.id,
      { state: 'running', pid: child.pid ?? null, command: launch.display, lastEventAt: nowIso() },
      'session.started',
    );
    this.line(
      s.id,
      'system',
      `${mode === 'new' ? 'Started' : mode === 'resume' ? 'Resumed' : 'Forked'} on ${account.label} · ${s.model}`,
    );
    this.emitChange(s.id);

    // A CLI that exits before reading stdin (bad flag, missing binary) must not crash the main process.
    child.stdin?.on('error', () => {});
    child.stdin?.end(asArg === undefined || asArg === null ? `${launch.promptPrefix}${prompt}` : '');
    // Gemini, OpenCode, Kimi and Ollama have their own parsers (./harnesses); one per run, they keep state.
    const harness = parserFor(s.cli);
    const parse = harness
      ? (x: string) => harness.stdout(x)
      : s.cli === 'claude'
        ? parseClaudeLine
        : (x: string) => parseCodexLine(x);
    if (child.stdout) {
      const rl = createInterface({ input: child.stdout });
      rl.on('line', (raw) => this.onLine(s.id, account, parse(raw)));
      if (harness?.end) rl.on('close', () => this.onLine(s.id, account, harness.end?.() ?? []));
    }
    if (child.stderr)
      createInterface({ input: child.stderr }).on('line', (raw) => {
        const t = raw.trim();
        const evs = harness?.stderr?.(raw) ?? null;
        if (evs) {
          if (evs.length) this.onLine(s.id, account, evs);
          return;
        }
        if (t && !/^\d{4}-\d{2}-\d{2}T.*\b(WARN|INFO|DEBUG)\b/.test(t)) this.line(s.id, 'stderr', t);
      });
    child.on('error', (err) => {
      this.line(s.id, 'error', `Could not start ${launch.bin}: ${err.message}`);
      store.updateSession(s.id, { state: 'failed', pid: null }, 'session.failed');
      this.live.delete(s.id);
      this.emitChange(s.id);
    });
    child.on('exit', (code, signal) => this.onExit(s.id, account, code, signal));
  }

  private onLine(id: string, account: Account, events: StreamEvent[]): void {
    const { store, router } = this.deps;
    const l = this.live.get(id);
    for (let ev of events) {
      const s = store.session(id);
      if (!s) return;
      switch (ev.kind) {
        case 'init':
          if (s.cliSessionId !== ev.cliSessionId) store.updateSession(id, { cliSessionId: ev.cliSessionId });
          for (const m of ev.mcp ?? [])
            if (m.status === 'failed' || m.status === 'needs-auth') {
              this.line(id, 'system', `MCP server ${m.name}: ${m.status}.`);
              this.toolProblem(
                s,
                m.name,
                m.status === 'needs-auth' ? 'needs-auth' : 'failed',
                `It reported "${m.status}" when the session started.`,
              );
            }
          break;
        case 'text':
          this.line(id, 'text', ev.text);
          break;
        case 'model_restricted': {
          const r = ev as Extract<StreamEvent, { kind: 'model_restricted' }>;
          // The login's organisation does not allow this model and the CLI quietly ran another: say so, record
          // what really runs, and keep the router from sending this model to this login again.
          const wanted = MODELS.find((m) => m.id === r.requested || m.cliAlias === r.requested);
          const ran = MODELS.filter((m) => m.provider === 'claude').find((m) => r.effective.includes(m.id));
          if (wanted) router.markRestricted(account.id, wanted.id);
          if (ran && ran.id !== s.model) store.updateSession(id, { model: ran.id }, 'session.model_changed');
          this.line(
            id,
            'system',
            `${wanted?.label ?? r.requested} is not allowed on ${account.label} (an organisation setting), so this run uses ${ran?.label ?? r.effective}. Later ${wanted?.label ?? r.requested} tasks go to a login that allows it.`,
          );
          break;
        }
        case 'tool':
          this.line(id, 'tool', `${ev.name} ${ev.detail}`);
          if (l && ev.id) {
            l.tools ??= new Map();
            l.tools.set(ev.id, ev.name);
          }
          break;
        case 'tool_result': {
          this.line(id, ev.isError ? 'error' : 'result', ev.detail);
          const name = ev.toolUseId ? l?.tools?.get(ev.toolUseId) : undefined;
          if (name?.startsWith('mcp__') && (ev.isError || ERRORISH.test(ev.detail))) {
            const server = name.split('__')[1] ?? name;
            const kind = KEY_ERR.test(ev.detail) ? 'key' : LIMIT_ERR.test(ev.detail) ? 'limit' : 'error';
            this.toolProblem(s, server, kind, ev.detail);
          }
          break;
        }
        case 'usage': {
          if (ev.messageId && l) {
            const counted = l.seen.get(ev.messageId);
            if (counted !== undefined) {
              l.skipTurn = true;
              if (ev.output <= counted) break;
              // Same message, more output written since: count only the extra output.
              l.seen.set(ev.messageId, ev.output);
              ev = { ...ev, input: 0, cacheRead: 0, cacheWrite: 0, cacheWrite1h: 0, output: ev.output - counted };
            } else l.seen.set(ev.messageId, ev.output);
          }
          const fresh = ev.input + ev.cacheWrite + ev.output;
          const cost = costUsd(s.model, {
            input: ev.input,
            output: ev.output,
            cacheRead: ev.cacheRead,
            cacheWrite: ev.cacheWrite,
            cacheWrite1h: ev.cacheWrite1h,
          });
          try {
            this.deps.onUsage?.(s, {
              input: ev.input,
              output: ev.output,
              cacheRead: ev.cacheRead,
              cacheWrite: ev.cacheWrite,
              cacheWrite1h: ev.cacheWrite1h ?? 0,
              splitKnown: ev.cacheWrite1h !== undefined,
              costUsd: cost,
            });
          } catch {
            /* stats only */
          }
          if (l) {
            l.runCostEstimate += cost;
            l.runOutput += ev.output;
          }
          store.updateSession(id, {
            freshTokens: s.freshTokens + fresh,
            cacheReadTokens: s.cacheReadTokens + ev.cacheRead,
            outputTokens: s.outputTokens + ev.output,
            costUsd: s.costUsd + cost,
            lastEventAt: nowIso(),
          });
          store.addSpend({
            appId: s.appId,
            provider: s.cli,
            model: s.model,
            freshTokens: fresh,
            cacheTokens: ev.cacheRead,
            outputTokens: ev.output,
            costUsd: cost,
          });
          this.checkContext(id, ev.input + ev.cacheRead + ev.cacheWrite);
          break;
        }
        case 'turn':
          if (l?.skipTurn) {
            l.skipTurn = false;
            break;
          }
          store.updateSession(id, { turns: s.turns + 1 });
          this.checkCaps(id);
          break;
        case 'rate_limit':
          router.recordWindows(account.id, ev.windows, `${s.cli} stream`);
          break;
        case 'error':
          this.line(id, 'error', ev.message);
          if (ev.status === 429) this.onLimit(id, account);
          else if (/401|unauthori[sz]ed|invalid api key|not logged in|login/i.test(ev.message))
            router.signal(account.id, { kind: 'auth_failed' });
          break;
        case 'result':
          if (ev.costUsd !== undefined && l) {
            // Claude reports the authoritative cost for the run; correct our estimate.
            const delta = ev.costUsd - l.runCostEstimate;
            if (Math.abs(delta) > 1e-9) {
              store.updateSession(id, { costUsd: Math.max(0, s.costUsd + delta) });
              store.addSpend({
                appId: s.appId,
                provider: s.cli,
                model: s.model,
                freshTokens: 0,
                cacheTokens: 0,
                outputTokens: 0,
                costUsd: delta,
              });
            }
            l.runCostEstimate = ev.costUsd;
          }
          if (ev.outputTotal !== undefined && l && ev.outputTotal > l.runOutput) {
            // Message events carry output as of the message's start; the result has what was really written.
            const more = ev.outputTotal - l.runOutput;
            const cur = store.session(id)!;
            store.updateSession(id, { outputTokens: cur.outputTokens + more });
            store.addSpend({
              appId: s.appId,
              provider: s.cli,
              model: s.model,
              freshTokens: 0,
              cacheTokens: 0,
              outputTokens: more,
              costUsd: 0,
            });
            l.runOutput = ev.outputTotal;
          }
          if (ev.text) store.updateSession(id, { summary: ev.text.slice(0, 2000) });
          break;
      }
      this.emitChange(id);
    }
  }

  private toolProblem(s: SessionRow, server: string, kind: ToolProblem['kind'], detail: string): void {
    try {
      this.deps.onToolProblem?.({ sessionId: s.id, appId: s.appId, task: s.task, server, kind, detail });
    } catch {
      /* reporting never breaks a session */
    }
  }

  /**
   * The agent waits for the owner (an ask_user question or an approval): the minutes cap stops counting until the
   * answer comes (on=false), so a question answered after lunch does not stop the task.
   */
  holdClock(id: string, on: boolean): void {
    const l = this.live.get(id);
    if (!l) return;
    if (on) l.heldAt ??= Date.now();
    else if (l.heldAt) {
      l.startedMs += Date.now() - l.heldAt;
      l.heldAt = undefined;
    }
  }

  private checkCaps(id: string): void {
    const s = this.deps.store.session(id);
    const l = this.live.get(id);
    if (!s || !l || l.stopping) return;
    const role = this.deps.router.role(s.role);
    const minutes = ((l.heldAt ?? Date.now()) - l.startedMs) / 60_000;
    // Per run: a resume after a cap gets a fresh allowance instead of hitting the cap again at once.
    const turns = s.turns - l.base.turns;
    const fresh = s.freshTokens - l.base.fresh;
    const hit =
      turns >= role.capTurns
        ? `${turns} turns of ${role.capTurns}`
        : fresh >= role.capFreshTokens
          ? `${Math.round(fresh / 1000)}k fresh tokens of ${Math.round(role.capFreshTokens / 1000)}k`
          : minutes >= role.capMinutes
            ? `${Math.round(minutes)} minutes of ${role.capMinutes}`
            : null;
    if (!hit) return;
    const x = this.deps.capAutoExtend;
    const allow = typeof x === 'function' ? x() : (x ?? 1);
    if ((l.extended ?? 0) < allow) {
      l.extended = (l.extended ?? 0) + 1;
      l.base = { turns: s.turns, fresh: s.freshTokens };
      l.startedMs = Date.now();
      this.line(
        id,
        'system',
        `Cap reached (${hit}). Continuing with a fresh allowance (automatic ${l.extended} of ${allow}); it asks you if it reaches the cap again.`,
      );
      this.deps.store.notify({
        appId: s.appId,
        source: s.role,
        text: `${s.task} reached its cap (${hit}) and continued with a fresh allowance.`,
        link: `/agents/sessions?id=${id}`,
      });
      return;
    }
    l.stopping = 'cap';
    this.line(id, 'system', `Cap reached (${hit}). Stopping after this step.`);
    this.deps.store.openNeed({
      appId: s.appId,
      type: 'APPROVAL',
      title: `${s.role} reached its cap`,
      detail: `${s.task}: ${hit}. Resume to give it more room, or stop the task.`,
      blocksSession: id,
    });
    l.child.kill('SIGINT');
    l.killTimer = setTimeout(() => l.child.kill('SIGTERM'), this.deps.pauseGraceMs ?? 10_000);
  }

  /** Hands a Claude session to a fresh one once a single request carries more context than the threshold. */
  private checkContext(id: string, context: number): void {
    const t = this.deps.contextHandoffTokens;
    const limit = typeof t === 'function' ? t() : (t ?? 300_000);
    const s = this.deps.store.session(id);
    const l = this.live.get(id);
    if (!limit || !s || !l || l.stopping || s.cli !== 'claude' || context < limit) return;
    l.stopping = 'context';
    this.line(
      id,
      'system',
      `Context reached ${Math.round(context / 1000)}k tokens. Finishing this step, then continuing in a fresh context (same session).`,
    );
    l.child.kill('SIGINT');
    l.killTimer = setTimeout(() => l.child.kill('SIGTERM'), this.deps.pauseGraceMs ?? 10_000);
  }

  private onLimit(id: string, account: Account): void {
    const l = this.live.get(id);
    if (!l || l.stopping === 'limit') return;
    const reset = this.deps.store.usage(account.id).sort((a, b) => b.usedPct - a.usedPct)[0]?.resetsAt ?? null;
    if (l.stopping) {
      // Already stopping for another reason (your Stop or Pause, a cap, a context handoff): record the limit for
      // routing, but keep that reason so no new session starts against your wish.
      this.deps.router.signal(account.id, { kind: 'rate_limited', resetsAt: reset });
      return;
    }
    l.stopping = 'limit';
    this.deps.router.signal(account.id, { kind: 'rate_limited', resetsAt: reset });
    l.child.kill('SIGTERM');
  }

  private onExit(id: string, account: Account, code: number | null, signal: NodeJS.Signals | null): void {
    const { store, router } = this.deps;
    const l = this.live.get(id);
    // Already settled (a spawn error, or a second exit event): don't overwrite the outcome.
    if (!l) return;
    if (l.killTimer) clearTimeout(l.killTimer);
    this.live.delete(id);
    const s = store.session(id);
    if (!s) return;
    const transcriptPath = this.transcriptPath(s, account);
    const base = { pid: null, transcriptPath, lastEventAt: nowIso() };
    // A successor starts only after this session's handoff note is written, so its context pack includes it.
    let next: (() => unknown) | null = null;
    if (l?.stopping === 'pause' || l?.stopping === 'cap') {
      store.updateSession(
        id,
        { ...base, state: l.stopping === 'cap' ? 'waiting' : 'paused' },
        l.stopping === 'cap' ? 'session.capped' : 'session.paused',
      );
    } else if (l?.stopping === 'stop') {
      store.updateSession(id, { ...base, state: 'stopped' }, 'session.stopped');
    } else if (l?.stopping === 'context') {
      store.updateSession(id, { ...base, state: 'paused' }, 'session.context_refresh');
      router.signal(account.id, { kind: 'success' });
      next = () => {
        const queued = this.inbox(id);
        if (this.refresh(id, undefined, queued.length ? asMessages(queued) : undefined)) this.delivered(id, queued);
      };
    } else if (l?.stopping === 'limit') {
      store.updateSession(id, { ...base, state: 'waiting' }, 'session.limited');
      this.line(id, 'system', `${account.label} hit its limit.`);
      if (this.deps.autoHandoff !== false) next = () => this.handoff(id);
    } else if (code === 0) {
      store.updateSession(id, { ...base, state: 'ended' }, 'session.ended');
      store.setSetting(`session.${id}.retries`, null);
      router.signal(account.id, { kind: 'success' });
      // Messages you sent while it worked go out now that its turn is over.
      if (this.inbox(id).length) next = () => this.deliver(id);
    } else if (signal && this.deps.autoRecover !== false && this.outsideKills(id) < 2) {
      // Killed from outside (the app quitting, the OS, someone's kill): the work itself did not fail. Resume the
      // same conversation on the same account; if the app is going down, the supervisor resumes it on next start.
      store.setSetting(`session.${id}.outsideKills`, this.outsideKills(id) + 1);
      store.setSetting(`session.${id}.autoResumed`, false); // the supervisor may resume it after a restart
      store.updateSession(id, { ...base, state: 'interrupted' }, 'session.interrupted');
      this.line(id, 'system', `Stopped from outside (${signal}); resuming by itself.`);
      next = () =>
        setTimeout(() => {
          const now = store.session(id);
          if (now?.state !== 'interrupted' || this.live.has(id)) return;
          store.setSetting(`session.${id}.autoResumed`, true);
          try {
            this.resume(id);
          } catch (e) {
            this.line(id, 'error', `Could not resume: ${(e as Error).message}`);
            store.updateSession(id, { state: 'failed' }, 'session.failed');
            this.recover(id);
          }
        }, this.deps.retryDelaysMs?.[0] ?? 5_000).unref?.();
    } else {
      store.updateSession(id, { ...base, state: 'failed' }, 'session.failed');
      this.line(id, 'error', `Exited with ${signal ?? `code ${code}`}`);
      next = () => this.recover(id);
    }
    this.settle(id);
    if (!next && l.then && l.stopping === 'pause') next = l.then;
    try {
      next?.();
    } catch (e) {
      this.line(id, 'error', (e as Error).message);
    }
    this.emitChange(id);
  }

  /** The session's last lines say the connection failed (DNS, reset, timeout), not the work. */
  private failedOnNetwork(id: string): boolean {
    const tail = this.deps.store
      .lines(id)
      .slice(-8)
      .map((l) => l.text)
      .join('\n');
    return NETWORK_ERROR.test(tail);
  }

  /** Resumes every session that waits for the network (call it when the network comes back). Returns how many. */
  networkBack(): number {
    let n = 0;
    for (const s of this.deps.store.sessions({ states: ['waiting'] })) {
      const w = this.deps.store.getSetting<{ reason: string } | null>(`session.${s.id}.wait`, null);
      if (w?.reason !== 'network') continue;
      this.recheckOne(s.id);
      n++;
    }
    return n;
  }

  /** How many times this session was killed from outside and resumed (twice at most, then it counts as failed). */
  private outsideKills(id: string): number {
    return this.deps.store.getSetting<number>(`session.${id}.outsideKills`, 0) ?? 0;
  }

  /** Runs the onSettled hook (handoff note, index sync); a failing hook never breaks the caller. */
  private settle(id: string): void {
    const settled = this.deps.store.session(id);
    if (settled)
      try {
        this.deps.onSettled?.(settled);
      } catch {
        /* the note is a convenience */
      }
  }

  /** Continues a limited session on the next target from the router (new session, lineage "handoff"). */
  private handoff(id: string, why: 'limit' | 'failed' | 'account' | 'home' = 'limit', given?: RouteDecision): void {
    const s = this.deps.store.session(id);
    if (!s) return;
    // Same CLI first: another login of this CLI resumes the same conversation (no re-reading, no lost context).
    if ((why === 'limit' || why === 'account') && this.keepContext(s, why)) return;
    const d =
      given ??
      this.deps.router.fallback({
        role: s.role,
        task: s.task,
        appId: s.appId,
        failedAccountId: s.accountId,
        failedModel: s.model,
      });
    if (!d.picked) {
      this.deps.store.updateSession(id, { state: 'waiting' }, 'session.waiting');
      this.deps.store.setSetting(`session.${id}.wait`, { reason: why, since: nowIso(), checkedAt: nowIso() });
      const msg = d.waitUntil
        ? `Waiting for the window to reset at ${d.waitUntil.slice(11, 16)}; it resumes by itself.`
        : 'No other account can take it now; it waits and resumes by itself when one can.';
      this.line(id, 'system', msg);
      this.tell(id, msg);
      this.emitChange(id);
      return;
    }
    try {
      const words = this.lastWords(id);
      const prev =
        s.summary && !isLimitNotice(s.summary)
          ? `\nLast summary from the previous session:\n${s.summary}`
          : words
            ? `\nThe previous session stopped before it could summarise; its last messages, so you continue from there:\n${words}`
            : '';
      // Messages you queued for it travel with the task.
      const queued = this.inbox(id);
      const cause =
        why === 'home'
          ? 'it ran on a fallback model while the plan logins were at their limits, and a plan login can take it again'
          : why === 'limit'
            ? 'it hit a usage limit'
            : why === 'account'
              ? 'its account cannot run it now'
              : 'it kept failing on its account or model';
      const { session } = this.start({
        appId: s.appId,
        role: s.role,
        task: s.task,
        cwd: s.cwd,
        prompt: withMessages(
          `Continue this task, which another session started and could not finish (${cause}). Read .shipwright/progress.md and the current files first, but the task below is what you must deliver.${prev}${this.taskBrief(id)}`,
          queued,
        ),
        accountId: d.picked.accountId,
        modelId: d.picked.model,
        // The role's current effort, unless this session's effort was set by hand.
        ...(this.deps.store.getSetting<boolean>(`session.${s.id}.effortPinned`, false) ? { effort: s.effort } : {}),
      });
      this.deps.store.updateSession(session.id, { parentId: s.id, lineage: 'handoff' as Lineage });
      this.deps.store.setSetting(`session.${session.id}.routed`, true);
      const to0 = this.deps.store.account(d.picked.accountId);
      this.recordHandoff(s, session, {
        path: to0 && providerOf(to0.kind) === s.cli ? 'fresh-same-cli' : 'cross-provider',
        why,
        tokensSaved: 0,
      });
      // The summary stays the session's own; the handoff target is in the lineage (child.parentId) and the log.
      this.deps.store.updateSession(id, { state: 'ended' }, 'session.handed_off');
      this.deps.store.setSetting(`session.${id}.wait`, null);
      this.delivered(id, queued);
      this.line(id, 'system', `Handed off to ${session.id} on ${d.picked.model}.`);
      const to = this.deps.store.account(d.picked.accountId)?.label ?? d.picked.accountId;
      this.deps.store.notify({
        appId: s.appId,
        source: 'Rivet',
        text:
          why === 'home'
            ? `${s.role} · ${s.task}: back on ${to} · ${d.picked.model} (a plan login is free again).`
            : `${s.role} · ${s.task}: ${why === 'limit' ? 'hit a usage limit' : why === 'account' ? "its account couldn't take your message" : 'kept failing'}; continued on ${to} · ${d.picked.model}.`,
        link: `/agents/sessions?id=${session.id}`,
      });
    } catch (e) {
      this.line(id, 'error', `Handoff failed: ${(e as Error).message}`);
    }
  }

  /**
   * Continues a limited session's conversation on another login of the same CLI: a child session (lineage
   * "handoff") with the same CLI session id resumes the copied transcript, so nothing is re-explored. Returns false
   * when no such login can take it now, or the conversation can't be moved (that CLI, or the file is gone).
   */
  private keepContext(s: SessionRow, why: 'limit' | 'account'): boolean {
    const { store, router } = this.deps;
    if (!s.cliSessionId || s.turns === 0 || !['claude', 'codex'].includes(s.cli)) return false;
    const from = store.account(s.accountId);
    let d: RouteDecision | null;
    try {
      d = router.sameCli({
        role: s.role,
        task: s.task,
        appId: s.appId,
        failedAccountId: s.accountId,
        failedModel: s.model,
      });
    } catch {
      return false;
    }
    const account = d?.picked ? store.account(d.picked.accountId) : undefined;
    if (!account) return false;
    if (this.transferConversation(s, account) !== 'ok') {
      this.line(s.id, 'system', `Could not move its conversation to ${account.label}; handing off with notes instead.`);
      return false;
    }
    const queued = this.inbox(s.id);
    const child: SessionRow = {
      ...s,
      id: newId('ses_'),
      accountId: account.id,
      pid: null,
      state: 'queued',
      parentId: s.id,
      lineage: 'handoff',
      turns: 0,
      freshTokens: 0,
      cacheReadTokens: 0,
      outputTokens: 0,
      costUsd: 0,
      startedAt: nowIso(),
      lastEventAt: nowIso(),
      transcriptPath: null,
      summary: null,
      command: '',
    };
    store.insertSession(child);
    // A retry of the child before its first turn restarts from the original launch.
    const spec = store.getSetting<PendingLaunch | null>(`session.${s.id}.launch`, null);
    if (spec) store.setSetting(`session.${child.id}.launch`, spec);
    const overrides = store.getSetting<StartInput['overrides'] | null>(`session.${s.id}.overrides`, null);
    if (overrides) store.setSetting(`session.${child.id}.overrides`, overrides);
    const prompt = withMessages(
      `${from?.label ?? 'Your previous login'} hit its usage limit, so this conversation continues on ${account.label}. Carry on from where you stopped; check .shipwright/progress.md if unsure.`,
      queued,
    );
    // The context the conversation carries: what a fresh session would have had to rebuild (estimate).
    const tokensSaved = Math.max(0, s.freshTokens + s.outputTokens);
    store.updateSession(s.id, { state: 'ended' }, 'session.handed_off');
    store.setSetting(`session.${s.id}.wait`, null);
    this.delivered(s.id, queued);
    this.recordHandoff(s, child, { path: 'same-cli', why, tokensSaved });
    const k = tokensSaved >= 1000 ? `${Math.round(tokensSaved / 1000)}k` : String(tokensSaved);
    this.line(
      s.id,
      'system',
      `Kept context on ${account.label}: ${child.id} resumes this conversation (~${k} tokens saved).`,
    );
    this.launchStaggered(child, account, () => {
      this.launch(this.mustGet(child.id), account, 'resume', undefined, prompt, {});
      this.line(
        child.id,
        'system',
        `Kept context: same conversation as ${s.id}, moved from ${from?.label ?? s.accountId}.`,
      );
    });
    store.notify({
      appId: s.appId,
      source: 'Rivet',
      text: `${s.role} · ${s.task}: ${why === 'limit' ? 'hit a usage limit' : "its account couldn't take your message"}; kept context on ${account.label} · ${s.model}.`,
      link: `/agents/sessions?id=${child.id}`,
    });
    this.emitChange(s.id);
    return true;
  }

  /**
   * Which way a handoff went, for the session lines and Model usage: `same-cli` (same conversation on another login
   * of the same CLI), `fresh-same-cli` (new session, same CLI, from the handoff note) or `cross-provider` (new
   * session on another CLI from the compact handoff note, progress and context pack; never the transcript).
   */
  private recordHandoff(
    from: SessionRow,
    to: SessionRow,
    x: { path: HandoffPath; why: string; tokensSaved: number },
  ): void {
    const { store } = this.deps;
    const acc = store.account(to.accountId);
    const rec: HandoffRecord = {
      at: nowIso(),
      from: from.id,
      to: to.id,
      appId: from.appId,
      role: from.role,
      path: x.path,
      why: x.why,
      fromAccount: from.accountId,
      toAccount: to.accountId,
      toLabel: acc?.label ?? to.accountId,
      cli: acc ? providerOf(acc.kind) : to.cli,
      model: to.model,
      tokensSaved: x.tokensSaved,
    };
    store.setSetting(`session.${to.id}.handoff`, rec);
    store.setSetting(HANDOFF_LOG, [rec, ...store.getSetting<HandoffRecord[]>(HANDOFF_LOG, [])].slice(0, 200));
  }

  /**
   * A run failed (crash, network, server error): retry it on the same account and model after a short delay, up
   * to twice, then move it to the next account or model in the fallback chain. A broken login skips the retries.
   */
  private recover(id: string): void {
    if (this.deps.autoRecover === false) return;
    const { store } = this.deps;
    const s = store.session(id);
    if (s?.state !== 'failed') return;
    if (this.deps.online && (!this.deps.online() || this.failedOnNetwork(id))) {
      store.setSetting(`session.${id}.wait`, { reason: 'network', since: nowIso() });
      store.updateSession(id, { state: 'waiting' }, 'session.network_wait');
      this.line(id, 'system', 'The network is down; this resumes by itself when it is back (no retries spent).');
      this.emitChange(id);
      return;
    }
    const acc = store.account(s.accountId);
    // The provider rejected the conversation itself (another provider's reasoning fields): resuming it fails the
    // same way every time, so the retry starts fresh with a handoff (see launch).
    const recent = store.lines(id, 0, 5000).slice(-12);
    if (
      recent.some((l) => l.kind === 'error' && /reasoning_content'? is unsupported|property 'reasoning/i.test(l.text))
    )
      store.setSetting(`session.${id}.lastModel`, 'free:unknown/previous');
    const tries = store.getSetting<number>(`session.${id}.retries`, 0) ?? 0;
    const delays = this.deps.retryDelaysMs ?? [15_000, 60_000];
    const loginBroken = !acc || acc.health === 'expired';
    if (!loginBroken && tries < delays.length) {
      const delay = delays[tries]!;
      store.setSetting(`session.${id}.retries`, tries + 1);
      store.setSetting(`session.${id}.wait`, {
        reason: 'retry',
        since: nowIso(),
        at: new Date(Date.now() + delay).toISOString(),
      });
      store.updateSession(id, { state: 'waiting' }, 'session.retry_scheduled');
      this.line(
        id,
        'system',
        `Failed. Retrying by itself in ${Math.round(delay / 1000)} s (try ${tries + 1} of ${delays.length}).`,
      );
      this.tell(
        id,
        `failed; retrying by itself in ${Math.round(delay / 1000)} s (try ${tries + 1} of ${delays.length}).`,
      );
      this.emitChange(id);
      setTimeout(() => this.recheckOne(id), delay).unref?.();
      return;
    }
    this.line(
      id,
      'system',
      loginBroken
        ? `${acc?.label ?? 'The account'} can't sign in; moving the task to the next account in the fallback chain.`
        : `Still failing after ${tries} retries; moving the task to the next account or model in the fallback chain.`,
    );
    this.handoff(id, 'failed');
  }

  /**
   * The original instructions of a task (from the first session of its handoff chain), so a session that takes it
   * over delivers the same files instead of guessing from progress notes.
   */
  /** The session's last assistant messages (up to three, newest last), for a session that continues it. */
  private lastWords(id: string, max = 2000): string {
    return this.deps.store
      .lines(id, 0, 5000)
      .filter((l) => l.kind === 'text' && !isLimitNotice(l.text))
      .slice(-3)
      .map((l) => l.text.trim())
      .join('\n\n')
      .slice(-max);
  }

  private taskBrief(id: string): string {
    const { store } = this.deps;
    let cur = store.session(id);
    const chain = cur ? [cur.id] : [];
    for (let i = 0; cur?.parentId && cur.lineage === 'handoff' && i < 20; i++) {
      cur = store.session(cur.parentId);
      if (cur) chain.unshift(cur.id);
    }
    const spec = cur ? store.getSetting<PendingLaunch | null>(`session.${cur.id}.launch`, null) : null;
    const brief = spec?.brief ?? spec?.prompt;
    // What you told the sessions of this chain still applies too (the latest five, oldest first).
    const said = chain
      .flatMap((sid) => store.lines(sid, 0, 5000).filter((l) => l.kind === 'user'))
      .slice(-5)
      .map((l) => `- ${l.text}`);
    const msgs = said.length ? `\n\n## The owner's latest messages about this task\n${said.join('\n')}` : '';
    if (!brief) return msgs;
    return `\n\n## The task, which still applies in full\n${brief}${msgs}`;
  }

  /** Retries a failed run in the same session: resumes its transcript, or restarts it as it was first started. */
  private retryNow(id: string): void {
    const { store } = this.deps;
    const s = store.session(id);
    if (!s || this.live.has(id)) return;
    const account = store.account(s.accountId);
    if (!account) return;
    store.setSetting(`session.${id}.wait`, null);
    const last = store
      .lines(id, 0, 5000)
      .filter((l) => l.kind === 'error')
      .at(-1)?.text;
    if (s.cliSessionId && s.turns > 0) {
      this.resume(
        id,
        `Your previous run stopped with an error${last ? ` (${last.slice(0, 200)})` : ''}. Check .shipwright/progress.md and the current files, then carry on.`,
      );
      return;
    }
    const spec = store.getSetting<PendingLaunch | null>(`session.${id}.launch`, null);
    if (s.cli === 'claude') store.updateSession(id, { cliSessionId: randomUUID() });
    this.line(id, 'system', 'Retrying from the start.');
    const queued = this.inbox(id);
    this.launch(
      this.mustGet(id),
      account,
      'new',
      spec?.systemPrompt,
      withMessages(spec?.prompt ?? `Do this task: ${s.task}. Check .shipwright/progress.md first.`, queued),
      spec?.opts ?? {},
    );
    this.delivered(id, queued);
  }

  /** Looks at one waiting session: a due retry runs; one waiting for capacity resumes or moves on when it can. */
  private recheckOne(id: string): void {
    const { store, router } = this.deps;
    const s = store.session(id);
    if (s?.state !== 'waiting' || this.live.has(id)) return;
    if (s.appId && this.deps.held?.(s.appId)) return;
    const w = store.getSetting<{ reason: string; at?: string; checkedAt?: string } | null>(`session.${id}.wait`, null);
    if (!w) return;
    try {
      if (w.reason === 'retry') {
        if (!w.at || Date.parse(w.at) <= Date.now() + 500) this.retryNow(id);
        return;
      }
      if (w.reason === 'network') {
        if (this.deps.online && !this.deps.online()) return;
        store.setSetting(`session.${id}.wait`, null);
        this.line(id, 'system', 'The network is back; resuming.');
        this.resume(
          id,
          'The network dropped while you worked and is back now. Check .shipwright/progress.md and what is already on disk, then carry on from there.',
        );
        return;
      }
      // Waiting for capacity (limit or failures): back on its own account if that one is usable again …
      const acc = store.account(s.accountId);
      const usable = !!acc && ['healthy', 'retrying'].includes(acc.health) && !acc.coolingUntil;
      const cooledDown = !!acc?.coolingUntil && Date.parse(acc.coolingUntil) <= Date.now();
      const busy = store
        .sessions({ states: ['starting', 'running', 'pausing'] })
        .filter((x) => x.accountId === s.accountId).length;
      if ((usable || cooledDown) && acc && busy < acc.slotsMax) {
        if (cooledDown) router.signal(acc.id, { kind: 'success' });
        store.setSetting(`session.${id}.wait`, null);
        this.line(id, 'system', `${acc.label} is available again; resuming.`);
        this.tell(id, `${acc.label} is available again; resumed by itself.`);
        // Waiting only to deliver your messages: they are the prompt.
        this.resume(
          id,
          ['message', 'account'].includes(w.reason)
            ? undefined
            : 'You were paused by a usage limit that has now reset. Check .shipwright/progress.md and carry on.',
        );
        return;
      }
      // … else on another account from the chain (checked at most every 5 minutes, so the decision log stays quiet).
      if (w.checkedAt && Date.now() - Date.parse(w.checkedAt) < 5 * 60_000) return;
      store.setSetting(`session.${id}.wait`, { ...w, checkedAt: nowIso() });
      this.handoff(
        id,
        w.reason === 'failed' ? 'failed' : ['message', 'account'].includes(w.reason) ? 'account' : 'limit',
      );
    } catch (e) {
      this.line(id, 'error', `Automatic recovery failed: ${(e as Error).message}`);
    }
  }

  /**
   * A routed session that fell back to a free model, an API key or OpenCode while the plan logins were at their
   * limits goes back to a plan login (Claude or Codex) once the router would pick one again: checked every 5 minutes,
   * switched after the current step. Off with router.returnHome = false.
   */
  private homeCheck(id: string): void {
    const { store, router } = this.deps;
    const s = store.session(id);
    const l = this.live.get(id);
    if (!s || (l && l.stopping) || !(l ? s.state === 'running' : s.state === 'waiting')) return;
    if (s.appId && this.deps.held?.(s.appId)) return;
    if (store.getSetting<boolean>('router.returnHome', true) === false) return;
    if (!store.getSetting<boolean>(`session.${id}.routed`, false) && s.lineage !== 'handoff') return;
    const acc = store.account(s.accountId);
    if (!acc || !awayFromPlan(acc)) return;
    const last = store.getSetting<string | null>(`session.${id}.homeCheckedAt`, null);
    if (last && Date.now() - Date.parse(last) < 5 * 60_000) return;
    store.setSetting(`session.${id}.homeCheckedAt`, nowIso());
    const d = router.preview({ role: s.role, task: s.task, appId: s.appId });
    const to = d.picked ? store.account(d.picked.accountId) : null;
    if (!d.picked || !to || awayFromPlan(to)) return;
    d.reasons.unshift({ factor: 'home', text: `${to.label} can take it again; moving back from ${acc.label}` });
    store.recordDecision(d, 'fallback');
    if (!l) {
      // Waiting (a failure, the network, a limit on the fallback): move now.
      this.line(id, 'system', `${to.label} is available again; moving back to it.`);
      store.setSetting(`session.${id}.wait`, null);
      this.handoff(id, 'home', d);
      return;
    }
    this.line(id, 'system', `${to.label} is available again; moving back to it after the current step.`);
    l.then = () => this.handoff(id, 'home', d);
    this.pause(id);
  }

  /**
   * The supervisor: run it every minute. Due retries run, waiting sessions resume or move on when an account can
   * take them, and pipeline work interrupted by an app restart resumes by itself.
   */
  recheck(): void {
    if (this.deps.autoRecover === false) return;
    const { store } = this.deps;
    for (const s of store.sessions({ states: ['running', 'waiting'] })) this.homeCheck(s.id);
    for (const s of store.sessions({ states: ['waiting'] })) this.recheckOne(s.id);
    for (const s of store.sessions({ states: ['interrupted'] })) {
      if (!s.appId || this.live.has(s.id) || this.deps.held?.(s.appId)) continue;
      if (store.getSetting<boolean>(`session.${s.id}.autoResumed`, false)) continue;
      store.setSetting(`session.${s.id}.autoResumed`, true);
      try {
        this.line(s.id, 'system', 'Shipwright restarted while this ran; resuming by itself.');
        this.resume(s.id);
      } catch (e) {
        this.line(s.id, 'error', `Could not resume: ${(e as Error).message}`);
      }
    }
  }

  /**
   * Same session, account and model, fresh CLI context: the conversation restarts from .shipwright/progress.md
   * and the handoff notes, but the session row (id, totals, log, lineage) stays the same.
   */
  private refresh(id: string, why = 'the conversation grew too large', note?: string): boolean {
    const s = this.deps.store.session(id);
    if (!s || this.live.has(id)) return false;
    const account = this.deps.store.account(s.accountId);
    if (!account) return false;
    try {
      const { systemPrompt, taskPreamble } = this.context(id, `${s.appId ?? 'local'}/${s.role}`, s, s.cli);
      const prev = s.summary ? `\nLast summary before the refresh:\n${s.summary}` : '';
      this.deps.store.updateSession(
        id,
        { cliSessionId: s.cli === 'claude' ? randomUUID() : null },
        'session.context_refreshed',
      );
      this.line(id, 'system', `Fresh context: ${why}. Same session, continuing from the progress file.`);
      this.launch(
        this.mustGet(id),
        account,
        'new',
        systemPrompt,
        `${taskPreamble}Continue this task in a fresh context; ${why}. Read .shipwright/progress.md, the handoff notes in .shipwright/handoffs/ and the current files first, then carry on.${prev}${this.taskBrief(id)}${note ? `\n\nThe owner's message when resuming, which comes first:\n${note}` : ''}`,
        { fallback: this.deps.router.role(s.role).fallback },
      );
      return true;
    } catch (e) {
      this.line(id, 'error', `Fresh context failed: ${(e as Error).message}`);
      return false;
    }
  }

  private transcriptPath(s: SessionRow, account: Account): string | null {
    if (!s.cliSessionId) return null;
    if (s.cli === 'claude') {
      const dir = account.configDir ?? join(homedir(), '.claude');
      const p = join(dir, 'projects', s.cwd.replace(/[/.]/g, '-'), `${s.cliSessionId}.jsonl`);
      return existsSync(p) ? p : null;
    }
    return newestRollout(account.configDir ?? join(homedir(), '.codex'), s.cliSessionId) ?? null;
  }
}

export class NoCapacityError extends Error {
  constructor(
    message: string,
    readonly decision: RouteDecision,
  ) {
    super(message);
  }
}

/** Free tiers, API keys and OpenCode are fallbacks: a session there goes back to a plan login when one is free. */
function awayFromPlan(a: Account): boolean {
  return isFreeKind(a.kind) || lane(a.kind) === 2 || a.kind === 'opencode_login';
}
