import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import {
  type Account,
  isFreeKind,
  lane,
  nowIso,
  type Provider,
  providerOf,
  type RoleConfig,
  type RouteDecision,
} from '@shipwright/shared';
import type { Store } from '@shipwright/store';
import { assignRoles, type RoleAssignment } from './assign';
import {
  DEFAULT_FREE_POLICY,
  type FreePolicy,
  type FreeUsageToday,
  freeCoolUntil,
  freeModelsFor,
  freeProviderOf,
  freeUsage,
  freeUseFor,
  limitBlock,
  servesModel,
} from './free';
import { effectiveHealth, type HealthSignal, nextHealth } from './health';
import { counterpart, MODELS, model } from './models';
import { defaultRoles, type Preset, routingRoleOf } from './roles';
import { DEFAULT_TOGGLES, DEFAULT_WEIGHTS, pick, STAGGER_WINDOW_MS, type Toggles, type Weights } from './score';
import { readCodexUsage, type WindowReading } from './usage';

export * from './assign';
export * from './free';
export * from './health';
export * from './models';
export * from './roles';
export * from './score';
export * from './usage';

const ACTIVE = ['queued', 'starting', 'running', 'pausing'];
type PickFree = NonNullable<Parameters<typeof pick>[0]['free']>;

/** Fresh-token caps that earlier versions seeded and real runs outgrew (reconcile reads both full analyst reports). */
/**
 * Old default caps that proved too small once agents wrote in full (no terse mode) and design gained UI research
 * and Pencil drawing. A role still at exactly one of these is raised to today's default.
 */
const OUTGROWN_CAPS: Record<string, number[]> = {
  reconcile: [80_000],
  'analyst-a': [400000],
  'analyst-b': [400000],
  pm: [150000],
  architect: [250000],
  'tech-lead': [250000],
  'design-system': [150000],
  screens: [150000],
  'qa-flow': [80000],
  'qa-device': [150000],
  reviewer: [60000],
  debugger: [150000],
  security: [150000],
  release: [60000],
  store: [150000],
  marketing: [200000],
  'brand-namer': [120000],
};
const OUTGROWN_TURNS = [40];
const OUTGROWN_MINUTES = [30];

export class Router {
  constructor(
    private readonly store: Store,
    private readonly home = homedir(),
  ) {}

  /** Seeds roles and discovers the default logins on first run. Idempotent. */
  ensureDefaults(): void {
    // Roles added in a later version (e.g. db-designer) are added to older databases; the user's edits are kept.
    const have = new Set(this.store.roles().map((r) => r.role));
    for (const r of defaultRoles(this.preset())) if (!have.has(r.role)) this.store.setRole(r);
    // A cap still at an old default that proved too small is raised; a cap the user set is kept.
    for (const r of defaultRoles(this.preset())) {
      const cur = this.store.roles().find((x) => x.role === r.role);
      // Only an exact old default is raised: a cap set to any other value is the user's and stays.
      if (!cur) continue;
      const next = { ...cur };
      if (OUTGROWN_CAPS[r.role]?.includes(cur.capFreshTokens) && cur.capFreshTokens < r.capFreshTokens)
        next.capFreshTokens = r.capFreshTokens;
      if (OUTGROWN_TURNS.includes(cur.capTurns) && cur.capTurns < r.capTurns) next.capTurns = r.capTurns;
      if (OUTGROWN_MINUTES.includes(cur.capMinutes) && cur.capMinutes < r.capMinutes) next.capMinutes = r.capMinutes;
      if (
        next.capFreshTokens !== cur.capFreshTokens ||
        next.capTurns !== cur.capTurns ||
        next.capMinutes !== cur.capMinutes
      )
        this.store.setRole(next);
    }
    const accounts = new Set(this.store.accounts().map((a) => a.id));
    const claudeDir = join(this.home, '.claude');
    // A machine login the user removed stays removed (accounts.remove sets this flag).
    const unlinked = (id: string) => this.store.getSetting<boolean>(`accounts.unlinked.${id}`, false);
    if (
      !accounts.has('acc_claude_default') &&
      !unlinked('acc_claude_default') &&
      existsSync(join(claudeDir, '.credentials.json'))
    )
      this.store.upsertAccount(
        this.account({
          id: 'acc_claude_default',
          kind: 'claude_login',
          label: 'Claude (this machine)',
          configDir: claudeDir,
          slotsMax: 4,
        }),
      );
    const codexDir = process.env.CODEX_HOME || join(this.home, '.codex');
    if (!accounts.has('acc_codex_default') && !unlinked('acc_codex_default') && existsSync(join(codexDir, 'auth.json')))
      this.store.upsertAccount(
        this.account({
          id: 'acc_codex_default',
          kind: 'codex_login',
          label: 'Codex (this machine)',
          configDir: codexDir,
          slotsMax: 2,
        }),
      );
  }

  account(input: Partial<Account> & Pick<Account, 'id' | 'kind' | 'label'>): Account {
    return {
      owner: 'you',
      configDir: null,
      keyName: null,
      plan: null,
      health: 'healthy',
      coolingUntil: null,
      reservePct: 0,
      slotsMax: 2,
      monthCapUsd: null,
      ...input,
    };
  }

  weights(): Weights {
    return this.store.getSetting('router.weights', DEFAULT_WEIGHTS);
  }

  toggles(): Toggles {
    return { ...DEFAULT_TOGGLES, ...this.store.getSetting<Partial<Toggles>>('router.toggles', {}) };
  }

  preset(): Preset {
    return this.store.getSetting<Preset>('router.preset', 'balanced');
  }

  /**
   * Switches preset. Roles are recomputed from the preset and the providers signed in; roles the user edited by
   * hand are kept unless `resetEdits`.
   */
  applyPreset(preset: Preset, opts: { resetEdits?: boolean } = {}): void {
    this.store.setSetting('router.preset', preset);
    if (opts.resetEdits) for (const r of this.store.roles()) this.setUserEdited(r.role, false);
    this.autoAssign({ force: true });
  }

  // ---------- auto assignment: roles follow the providers that can run them ----------

  private assignListeners: ((changed: string[]) => void)[] = [];

  /** Called after auto assignment changed stored roles (the app re-installs each app's crew). */
  onAssign(fn: (changed: string[]) => void): void {
    this.assignListeners.push(fn);
  }

  /** Providers with at least one sign-in that can take work (not expired, paused or set aside as a duplicate). */
  usableProviders(): Provider[] {
    // Free & local accounts run through OpenCode but never make OpenCode's own models assignable.
    const ok = new Set(
      this.loginAccounts()
        .filter((a) => !isFreeKind(a.kind) && a.health !== 'expired' && a.health !== 'paused')
        .map((a) => providerOf(a.kind)),
    );
    return [...new Set(MODELS.map((m) => m.provider))].filter((p) => ok.has(p));
  }

  isUserEdited(roleId: string): boolean {
    return this.store.getSetting<boolean>(`role.${roleId}.userEdited`, false);
  }

  setUserEdited(roleId: string, on: boolean): void {
    if (this.isUserEdited(roleId) !== on) this.store.setSetting(`role.${roleId}.userEdited`, on);
  }

  /** The preset's roles, plus roles added outside the presets (crew builder) from a snapshot of their first config. */
  private baseRoles(preset: Preset) {
    const base = defaultRoles(preset);
    for (const r of this.store.roles()) {
      if (base.some((b) => b.role === r.role)) continue;
      const key = `router.roleBase.${r.role}`;
      let snap = this.store.getSetting<typeof r | null>(key, null);
      if (!snap) {
        snap = r;
        this.store.setSetting(key, r);
      }
      base.push(snap);
    }
    return base;
  }

  /** What each role gets for a preset (default: the current one) and the providers signed in. Records nothing. */
  assignment(preset: Preset = this.preset(), providers: Provider[] = this.usableProviders()): RoleAssignment[] {
    return assignRoles({
      base: this.baseRoles(preset),
      providers,
      current: this.store.roles(),
      userEdited: (r) => this.isUserEdited(r),
    });
  }

  /**
   * Recomputes every role's models from the preset and the providers that can run them, and stores what changed.
   * Cheap when nothing moved (a signature of preset + providers + edits is compared first). Returns the roles
   * it changed, or null when it skipped.
   */
  autoAssign(opts: { force?: boolean } = {}): string[] | null {
    const preset = this.preset();
    // Once: roles edited before edits were tracked (not equal to any preset's defaults) count as the user's choice.
    if (!this.store.getSetting<boolean>('router.assign.v1', false)) {
      const presets = (['thrifty', 'balanced', 'quality'] as const).map((p) => defaultRoles(p));
      for (const r of this.store.roles()) {
        const defaults = presets.map((rs) => rs.find((x) => x.role === r.role)).filter(Boolean);
        if (defaults.length && !defaults.some((d) => JSON.stringify(d) === JSON.stringify(r)))
          this.setUserEdited(r.role, true);
      }
      this.store.setSetting('router.assign.v1', true);
    }
    const providers = this.usableProviders();
    const stored = this.store.roles();
    const sig = JSON.stringify({
      preset,
      providers,
      roles: stored.map((r) => r.role),
      edited: stored.filter((r) => this.isUserEdited(r.role)).map((r) => r.role),
    });
    if (!opts.force && this.store.getSetting<string | null>('router.assign.sig', null) === sig) return null;
    const changed: string[] = [];
    this.store.tx(() => {
      for (const a of this.assignment(preset, providers)) {
        if (a.status === 'kept') continue;
        const cur = stored.find((r) => r.role === a.role);
        if (cur && JSON.stringify(cur) === JSON.stringify(a.config)) continue;
        this.store.setRole(a.config);
        changed.push(a.role);
      }
      this.store.setSetting('router.assign.sig', sig);
      this.store.setSetting('router.assign.providers', providers);
    });
    if (changed.length)
      for (const fn of this.assignListeners)
        try {
          fn(changed);
        } catch {
          /* a listener's failure must not undo the assignment */
        }
    return changed;
  }

  role(roleId: string): RoleConfig {
    const r = this.store.roles().find((x) => x.role === roleId);
    if (!r) throw new Error(`Unknown role ${roleId}`);
    return r;
  }

  private running(): Record<string, number> {
    const out: Record<string, number> = {};
    for (const s of this.store.sessions({ states: ACTIVE })) out[s.accountId] = (out[s.accountId] ?? 0) + 1;
    return out;
  }

  /** Sessions started per account within the stagger window (a burst of parallel starts). */
  recentStarts(now = Date.now()): Record<string, number> {
    const out: Record<string, number> = {};
    for (const s of this.store.sessions({ limit: 200 }))
      if (now - Date.parse(s.startedAt) < STAGGER_WINDOW_MS) out[s.accountId] = (out[s.accountId] ?? 0) + 1;
    return out;
  }

  private warm(appId: string | null, roleId: string): Record<string, number> {
    const out: Record<string, number> = {};
    const now = Date.now();
    for (const s of this.store.sessions({ limit: 200 })) {
      if (s.role !== roleId || s.appId !== appId) continue;
      // A session that just started (no turn yet) has not written the prompt cache: a burst of parallel starts must
      // not all follow it onto one login.
      if (s.turns === 0 && now - Date.parse(s.startedAt) < STAGGER_WINDOW_MS) continue;
      const k = `${s.accountId}|${s.model}`;
      const age = (now - Date.parse(s.lastEventAt)) / 60_000;
      if (out[k] === undefined || age < out[k]) out[k] = age;
    }
    return out;
  }

  private providersByRole(appId: string | null): Record<string, Provider> {
    const out: Record<string, Provider> = {};
    for (const s of this.store.sessions({ appId: appId ?? undefined, limit: 300 }).reverse()) out[s.role] = s.cli;
    return out;
  }

  /**
   * Accounts the router may use: the Claude Code and Codex CLI logins (this machine's, or extra ones signed in
   * through the browser). Shipwright no longer runs agents on API keys; old key rows are ignored.
   */
  loginAccounts() {
    // Every Lane 1 login (plan sign-ins and local Ollama). A harness login is only picked when a role lists one
    // of its models, so adding one never changes where Claude/Codex work goes. A login whose CLI (harness) is not
    // installed can't run anything, so it is left out: the router never routes to a missing harness.
    const only = this.providerMode();
    return this.store
      .accounts()
      .filter(
        (a) =>
          lane(a.kind) === 1 &&
          this.harnessReady(providerOf(a.kind)) &&
          (only === 'all' || (!isFreeKind(a.kind) && providerOf(a.kind) === only)),
      );
  }

  /** Which providers run work: all signed-in ones, or only Claude or only Codex logins (no free or other models). */
  providerMode(): ProviderMode {
    return this.store.getSetting<ProviderMode>('router.providerMode', 'all');
  }

  /** Switches the provider mode; roles move to the models that mode can run (your own role edits are kept). */
  setProviderMode(mode: ProviderMode): void {
    this.store.setSetting('router.providerMode', mode);
    this.ensureChains();
    this.autoAssign({ force: true });
  }

  private harnessReady: (provider: Provider) => boolean = () => true;

  /**
   * Tells the router which providers' CLIs are installed (the app checks PATH). Default: every one. Logins of a
   * provider whose CLI is missing are skipped by pick, fallback and usableProviders (see apps/desktop requirements).
   */
  setHarnessCheck(fn: (provider: Provider) => boolean): void {
    this.harnessReady = fn;
  }

  /** Scores candidates for a task start. Does not record anything. */
  preview(input: {
    role: string;
    task: string;
    appId: string | null;
    failedLoops?: number;
    exclude?: string[];
    /**
     * Providers to hold a locked rule against, over the app's latest session per role: e.g. a module's tests
     * must differ from that module's developer, not whichever developer ran last.
     */
    providers?: Record<string, Provider>;
    /** Only this model (the tech lead reassigned the task): picks an account that can run it. */
    model?: string;
  }): RouteDecision {
    const role = this.role(input.role);
    const args = {
      role: input.model ? { ...role, models: [input.model], fallback: null } : role,
      task: input.task,
      appId: input.appId,
      accounts: this.loginAccounts(),
      usage: this.store.usage(),
      running: this.running(),
      recent: this.recentStarts(),
      providersByRole: { ...this.providersByRole(input.appId), ...(input.providers ?? {}) },
      warm: this.warm(input.appId, input.role),
      failedLoops: input.failedLoops,
      exclude: input.exclude,
      weights: this.weights(),
      // Fallback instead of waiting (see score.ts FALLBACKS). Off with router.splitFallback = false, and for a
      // reassigned model: the session manager falls back to the role's usual routing itself.
      toggles: {
        ...this.toggles(),
        ...((input.model || this.store.getSetting<boolean>('router.splitFallback', true) === false) && {
          autoFallback: false,
        }),
      },
      free: this.freeFor(input.role),
      restricted: this.restricted(),
    };
    return pick(args);
  }

  /** Models each login refused, by account id (see markRestricted). */
  restricted(): Record<string, string[]> {
    return this.store.getSetting<Record<string, string[]>>('router.restricted', {});
  }

  /**
   * A login's organisation does not allow this model (the CLI said so and ran another): later picks skip that
   * login for it, so the model goes to a login that allows it.
   */
  markRestricted(accountId: string, modelId: string): void {
    const all = this.restricted();
    const list = all[accountId] ?? [];
    if (list.includes(modelId)) return;
    this.store.setSetting('router.restricted', { ...all, [accountId]: [...list, modelId] });
  }

  // ---------- free & local providers (free.ts) ----------

  freePolicy(): FreePolicy {
    return { ...DEFAULT_FREE_POLICY, ...this.store.getSetting<Partial<FreePolicy>>('free.policy', {}) };
  }

  setFreePolicy(patch: { enabled?: boolean; role?: { id: string; on: boolean | null } }): FreePolicy {
    const cur = this.freePolicy();
    const roles = { ...cur.roles };
    if (patch.role) {
      if (patch.role.on === null) delete roles[patch.role.id];
      else roles[patch.role.id] = patch.role.on;
    }
    const next: FreePolicy = { enabled: patch.enabled ?? cur.enabled, roles };
    this.store.setSetting('free.policy', next);
    return next;
  }

  /** Free & local accounts (any health). */
  freeAccounts(): Account[] {
    return this.store.accounts().filter((a) => isFreeKind(a.kind));
  }

  /** Today's requests and tokens per free account (sessions + Test clicks). */
  freeUsageToday(now = Date.now()): Record<string, FreeUsageToday> {
    const day = new Date(now).toISOString().slice(0, 10);
    const ids = this.freeAccounts().map((a) => a.id);
    const tests = Object.fromEntries(
      ids.map((id) => [id, this.store.getSetting<number>(`free.tests.${id}.${day}`, 0)]),
    );
    return freeUsage(this.store.sessions({ limit: 2000 }), ids, now, tests);
  }

  /** What free models a role may use right now, or undefined when none. */
  freeFor(roleId: string): PickFree | undefined {
    const use = freeUseFor(roleId, this.freePolicy());
    if (use === 'never') return undefined;
    const accounts = this.freeAccounts();
    if (!accounts.length) return undefined;
    const usage = this.freeUsageToday();
    const blocked: Record<string, string> = {};
    const models: string[] = [];
    for (const a of accounts) {
      const p = freeProviderOf(a);
      if (!p) continue;
      const why = limitBlock(p, usage[a.id]);
      if (why) blocked[a.id] = why;
      models.push(...freeModelsFor(a));
    }
    return models.length ? { models, use, blocked } : undefined;
  }

  /** Picks and records the decision (screen 19 reads these). */
  decide(input: {
    role: string;
    task: string;
    appId: string | null;
    failedLoops?: number;
    providers?: Record<string, Provider>;
    model?: string;
  }): RouteDecision {
    const d = this.preview(input);
    this.store.recordDecision(d, d.picked ? 'pick' : 'wait');
    return d;
  }

  /**
   * Same-CLI first: another login of the same CLI (same account kind) that can take the session's model now, so the
   * conversation continues there with its context (the CLI resumes the copied transcript). Null when none can.
   * Records the decision only when it picks.
   */
  sameCli(input: {
    role: string;
    task: string;
    appId: string | null;
    failedAccountId: string;
    failedModel: string;
  }): RouteDecision | null {
    const failed = this.store.account(input.failedAccountId);
    if (!failed || lane(failed.kind) !== 1 || isFreeKind(failed.kind)) return null;
    const accounts = this.loginAccounts().filter((a) => a.kind === failed.kind && a.id !== failed.id);
    if (!accounts.length) return null;
    const role = this.role(input.role);
    const d = pick({
      // The same model: the transcript continues as it was, only the login changes.
      role: { ...role, models: [input.failedModel], fallback: null, mustDifferFrom: null },
      task: input.task,
      appId: input.appId,
      accounts,
      usage: this.store.usage(),
      running: this.running(),
      recent: this.recentStarts(),
      providersByRole: {},
      warm: {},
      weights: this.weights(),
      toggles: this.toggles(),
      restricted: this.restricted(),
    });
    if (!d.picked) return null;
    const to = accounts.find((a) => a.id === d.picked?.accountId);
    d.role = input.role;
    d.reasons.unshift({
      factor: 'same-cli',
      text: `${failed.label} hit a limit; kept the conversation on ${to?.label ?? d.picked.accountId} (same ${providerOf(failed.kind)} CLI, context kept)`,
    });
    this.store.recordDecision(d, 'fallback');
    return d;
  }

  /**
   * After a rate limit or failure, picks the next target: the role's fallback chain if one is set, else the
   * router again without the failed account (same family first, then the other provider's same tier).
   */
  fallback(input: {
    role: string;
    task: string;
    appId: string | null;
    failedAccountId: string;
    failedModel: string;
  }): RouteDecision {
    const chain = this.store.chain(routingRoleOf(input.role));
    const accounts = this.loginAccounts();
    const idx = chain.findIndex((c) => c.accountId === input.failedAccountId && c.model === input.failedModel);
    const busy = this.running();
    const free = this.freeFor(input.role);
    const restricted = this.restricted();
    for (const raw of chain.slice(idx + 1)) {
      const acc = accounts.find((a) => a.id === raw.accountId);
      if (!acc) continue;
      // Same checks as pick(): a free account runs only its own free models (never "opencode-default", which
      // starts OpenCode with no provider), only for roles allowed free models, and not when its tier is too small
      // for one agent request; other accounts only run their own provider's models.
      let step = raw;
      if (isFreeKind(acc.kind)) {
        if (!free || free.blocked[acc.id]) continue;
        if (servesModel(acc, step.model) !== true) {
          const own = freeModelsFor(acc).find((m) => free.models.includes(m));
          if (!own) continue;
          step = { ...raw, model: own };
        }
      } else if (MODELS.some((m) => m.id === step.model) && model(step.model).provider !== providerOf(acc.kind))
        continue;
      if (
        restricted[acc.id]?.includes(step.model) ||
        (step.model === input.failedModel && acc.id === input.failedAccountId)
      )
        continue;
      // Same bar as pick(): paused, expired and still-cooling accounts are skipped, and so are full ones.
      const health = effectiveHealth({ health: acc.health, coolingUntil: acc.coolingUntil, failures: 0 });
      if ((health === 'healthy' || health === 'retrying') && (busy[acc.id] ?? 0) < acc.slotsMax) {
        const d: RouteDecision = {
          role: input.role,
          task: input.task,
          appId: input.appId,
          picked: { accountId: acc.id, model: step.model, score: 1, parts: {}, blockedBy: null },
          waitUntil: null,
          reasons: [
            {
              factor: 'chain',
              text: `Fallback chain "${routingRoleOf(input.role)}": next is ${acc.label} · ${model(step.model).label}`,
            },
          ],
          runnersUp: [],
        };
        this.store.recordDecision(d, 'fallback');
        return d;
      }
    }
    const d = this.preview({ role: input.role, task: input.task, appId: input.appId });
    d.reasons.unshift({
      factor: 'fallback',
      text: `${input.failedAccountId} hit a limit on ${model(input.failedModel).label}`,
    });
    if (!d.picked) {
      const other = counterpart(input.failedModel);
      if (other)
        d.reasons.push({ factor: 'hint', text: `Same tier on the other provider would be ${model(other).label}` });
    }
    this.store.recordDecision(d, d.picked ? 'fallback' : 'wait');
    return d;
  }

  /** Feeds a health signal from a session (429, 401, 5xx, success). */
  signal(accountId: string, signal: HealthSignal): void {
    const acc = this.store.account(accountId);
    if (!acc) return;
    // A free tier's 429 cools until its window resets: the daily reset when today's count is near the limit.
    const fp = freeProviderOf(acc);
    const sig: HealthSignal =
      fp && signal.kind === 'rate_limited' && !signal.resetsAt && !signal.retryAfterMs
        ? { ...signal, resetsAt: freeCoolUntil(fp, this.freeUsageToday()[acc.id]) }
        : signal;
    const next = nextHealth(
      { health: acc.health, coolingUntil: acc.coolingUntil, failures: this.store.accountFailures(accountId) },
      sig,
      lane(acc.kind) === 1,
    );
    if (next.health !== acc.health || next.coolingUntil !== acc.coolingUntil || sig.kind !== 'success')
      this.store.setAccountHealth(accountId, next.health, next.coolingUntil, next.failures);
    // An expired sign-in may take the last account of a provider with it: roles move to what still runs.
    if (next.health !== acc.health && (next.health === 'expired' || acc.health === 'expired')) this.autoAssign();
    if (sig.kind === 'rate_limited')
      this.store.notify({
        source: 'Key router',
        text: `${acc.label} is cooling until ${next.coolingUntil?.slice(11, 16)} (rate limited)`,
        link: '/settings/accounts',
      });
  }

  /**
   * An account whose cooldown has passed is healthy again, unless a current window still reads full. Without this
   * the stored state kept saying "cooling" (and the UI "limit reached") long after the limit reset; only the router
   * treated it as retrying. Returns the accounts it recovered.
   */
  recoverCooled(now = Date.now()): string[] {
    const recovered: string[] = [];
    for (const acc of this.store.accounts()) {
      if (acc.health !== 'cooling' && acc.health !== 'retrying') continue;
      if (acc.coolingUntil && Date.parse(acc.coolingUntil) > now) continue;
      const stillFull = this.store
        .usage(acc.id)
        .some((u) => u.window !== 'month_usd' && u.usedPct >= 100 && u.resetsAt && Date.parse(u.resetsAt) > now);
      if (stillFull) continue;
      this.store.setAccountHealth(acc.id, 'healthy', null, 0);
      recovered.push(acc.id);
    }
    return recovered;
  }

  /** Stores window readings for an account (from a stream event or a rollout file). */
  recordWindows(accountId: string, readings: WindowReading[], source: string): void {
    const readAt = nowIso();
    for (const r of readings)
      this.store.setUsage({ accountId, window: r.window, usedPct: r.usedPct, resetsAt: r.resetsAt, source, readAt });
  }

  /** Refreshes what can be read without running anything: Codex rollout files, key spend this month. */
  refreshUsage(): void {
    this.recoverCooled();
    const monthStart = `${nowIso().slice(0, 7)}-01`;
    for (const acc of this.store.accounts()) {
      if (acc.kind === 'codex_login' && acc.configDir) {
        const w = readCodexUsage(acc.configDir);
        if (w.length) this.recordWindows(acc.id, w, 'codex rollout');
      }
      if (lane(acc.kind) === 2 && acc.monthCapUsd) {
        const spent = this.keySpend(acc.id, monthStart);
        this.store.setUsage({
          accountId: acc.id,
          window: 'month_usd',
          usedPct: Math.min(100, (spent / acc.monthCapUsd) * 100),
          resetsAt: null,
          source: 'ledger',
          readAt: nowIso(),
        });
      }
    }
  }

  keySpend(accountId: string, since: string): number {
    return this.store
      .sessions({ limit: 5000 })
      .filter((s) => s.accountId === accountId && s.startedAt >= since)
      .reduce((a, s) => a + s.costUsd, 0);
  }

  /** Default fallback chains from the accounts that exist (screen 02). */
  ensureChains(): void {
    // Drop steps that point at accounts the router no longer uses (old API keys, removed logins).
    const usable = new Set(this.loginAccounts().map((a) => a.id));
    for (const [role, steps] of Object.entries(this.store.chains())) {
      const kept = steps.filter((st) => usable.has(st.accountId));
      if (kept.length !== steps.length) this.store.setChain(role, kept);
    }
    const existing = this.store.chains();
    const accounts = this.loginAccounts();
    const by = (p: Provider, laneNo: 1 | 2) =>
      accounts.filter((a) => providerOf(a.kind) === p && lane(a.kind) === laneNo);
    const plan: { accountId: string; model: string }[] = [];
    const build: { accountId: string; model: string }[] = [];
    const cheap: { accountId: string; model: string }[] = [];
    const vision: { accountId: string; model: string }[] = [];
    for (const laneNo of [1, 2] as const) {
      for (const a of by('claude', laneNo)) {
        plan.push({ accountId: a.id, model: 'opus' });
        build.push({ accountId: a.id, model: 'sonnet' });
        cheap.push({ accountId: a.id, model: 'haiku' });
        vision.push({ accountId: a.id, model: 'sonnet' });
      }
    }
    for (const laneNo of [1, 2] as const) {
      for (const a of by('codex', laneNo)) {
        plan.push({ accountId: a.id, model: 'gpt-6.2-astra' });
        build.push({ accountId: a.id, model: 'gpt-6.2-sol' });
        cheap.push({ accountId: a.id, model: 'gpt-6-luna' });
        vision.unshift({ accountId: a.id, model: 'gpt-6.1-terra' });
      }
    }
    const want = { plan, build, cheap, vision };
    // Accounts the owner took out of the fallback order on purpose stay out; every other account joins by itself.
    const excluded = new Set(this.store.getSetting<string[]>('chains.excluded', []));
    for (const [k, steps] of Object.entries(want)) {
      const have = existing[k] ?? [];
      if (!have.length) {
        if (steps.length)
          this.store.setChain(
            k,
            steps.filter((st) => !excluded.has(st.accountId)),
          );
        continue;
      }
      const missing = steps.filter(
        (st) => !excluded.has(st.accountId) && !have.some((h) => h.accountId === st.accountId),
      );
      if (!missing.length) continue;
      // A new account goes right after the last step of its own provider (same tier), else at the end.
      const next = [...have];
      for (const st of missing) {
        const p = providerOf(accounts.find((a) => a.id === st.accountId)!.kind);
        let at = -1;
        next.forEach((h, i) => {
          const acc = accounts.find((a) => a.id === h.accountId);
          if (acc && providerOf(acc.kind) === p) at = i;
        });
        next.splice(at < 0 ? next.length : at + 1, 0, st);
      }
      this.store.setChain(k, next);
    }
    // Sign-ins changed (added, removed, expired, set aside): roles follow the providers that can still run them.
    this.autoAssign();
  }
}

/** Provider mode next to the Thrifty / Balanced / Quality presets. */
export type ProviderMode = 'all' | 'claude' | 'codex';

export const knownModelIds = MODELS.map((m) => m.id);
