import {
  type Account,
  lane,
  type Provider,
  providerOf,
  type RoleConfig,
  type RouteCandidate,
  type RouteDecision,
  type RouteReason,
  type Usage,
} from '@shipwright/shared';
import { isFreeModelId, servesModel } from './free';
import { effectiveHealth } from './health';
import { blendedPrice, MODELS, model, modelLabel } from './models';

export interface Weights {
  quality: number;
  cost: number;
  cache: number;
  headroom: number;
  speed: number;
}
export const DEFAULT_WEIGHTS: Weights = { quality: 0.4, cost: 0.25, cache: 0.15, headroom: 0.15, speed: 0.05 };

export interface Toggles {
  /** Don't start new Lane 1 tasks on a login above this % of its busiest window. */
  pauseLane1AtPct: number;
  /** Allow API keys when plan logins are full. */
  overflowToLane2: boolean;
  /** Prefer the role's own provider before crossing over. */
  sameFamilyFirst: boolean;
  /** Wait for a plan window that resets within this many minutes instead of paying for a key. */
  resetWaitMinutes: number;
  /**
   * When no login can run a task, fall back instead of waiting: first any signed-in model at the role's floor, then
   * the same provider as the role it should differ from, then below the floor. Each step is logged as the reason.
   */
  autoFallback?: boolean;
}
export const DEFAULT_TOGGLES: Toggles = {
  pauseLane1AtPct: 90,
  overflowToLane2: true,
  sameFamilyFirst: true,
  resetWaitMinutes: 15,
  autoFallback: true,
};

export interface PickInput {
  role: RoleConfig;
  task: string;
  appId: string | null;
  accounts: Account[];
  usage: Usage[];
  /** Running sessions per account. */
  running: Record<string, number>;
  /**
   * Sessions started per account in the last few seconds (see STAGGER_WINDOW_MS). Parallel starts (P5 lanes in one
   * tick) are spread over the logins that can take them instead of all landing on the best-scored one.
   */
  recent?: Record<string, number>;
  /** Provider already used by other roles in this app (for the "must differ" rule). */
  providersByRole: Record<string, Provider>;
  /** Accounts+models with a recent session for this task, mapped to minutes since last use. */
  warm: Record<string, number>;
  /** Failed review loops so far on this task; 2+ raises the floor. */
  failedLoops?: number;
  /** Models excluded for this pick (e.g. the one that just failed). */
  exclude?: string[];
  weights?: Weights;
  toggles?: Toggles;
  now?: number;
  /**
   * Free & local models this role may use (see free.ts): `prefer` (light roles) puts them first, `overflow`
   * (roles the person opted in) only when nothing else can run. `blocked` = free accounts at their daily or
   * minute limit, with the reason.
   */
  free?: { models: string[]; use: 'prefer' | 'overflow'; blocked: Record<string, string> };
  /** Models a login refused (its organisation restricts them; the CLI would quietly run another model). */
  restricted?: Record<string, string[]>;
}

/** Starts within this window count as one burst for spreading them over logins (and for the manager's stagger). */
export const STAGGER_WINDOW_MS = 30_000;
/** Score taken off an account per start it got in the stagger window. */
export const CROWD_PENALTY = 0.06;

const speedOf = (tier: number): number => ({ 1: 1, 2: 0.85, 3: 0.7, 4: 0.5, 5: 0.35 })[tier] ?? 0.5;

/** The fullest usage window of an account. A window whose reset time has passed is empty again (0%). */
function busiest(usage: Usage[], accountId: string, now: number): { pct: number; resetsAt: string | null } {
  const w = usage
    .filter((u) => u.accountId === accountId && u.window !== 'month_usd')
    .map((u) => (u.resetsAt && Date.parse(u.resetsAt) <= now ? { ...u, usedPct: 0, resetsAt: null } : u));
  if (!w.length) return { pct: 0, resetsAt: null };
  const top = w.reduce((a, b) => (b.usedPct > a.usedPct ? b : a));
  return { pct: top.usedPct, resetsAt: top.resetsAt };
}

/** What a fallback step loosens when nothing can run under the role's own settings. */
interface Relax {
  /** Any model a signed-in account serves, not only the role's list. */
  anyModel?: boolean;
  /** Drop the "must differ from" provider split. */
  noSplit?: boolean;
  /** Drop the model floor. */
  noFloor?: boolean;
}

const FALLBACKS: { relax: Relax; text: (i: PickInput) => string }[] = [
  { relax: { anyModel: true }, text: () => "Fallback instead of waiting: none of the role's models can run now" },
  {
    relax: { anyModel: true, noSplit: true },
    text: (i) => {
      const other = i.role.mustDifferFrom;
      const held = other ? i.providersByRole[other] : undefined;
      return held
        ? `No login outside ${held} is free now, so this run uses ${held} too instead of waiting (the "${i.role.label} differs from ${other}" rule is relaxed once)`
        : "Fallback instead of waiting: none of the role's models can run now";
    },
  },
  {
    relax: { anyModel: true, noSplit: true, noFloor: true },
    text: () => 'Fallback instead of waiting: nothing at the floor can run now, so a lower tier',
  },
];

/**
 * Picks an (account, model) for a task start. Pure: everything it needs is in the input.
 * Applies the locked rules first, then the role's strategy, and explains itself. When nothing can run, it falls back
 * step by step (see FALLBACKS) instead of waiting, unless the toggle is off or a plan window resets very soon.
 */
export function pick(input: PickInput): RouteDecision {
  const first = pickOnce(input, {});
  const t = input.toggles ?? DEFAULT_TOGGLES;
  if (first.picked || t.autoFallback === false || first.reasons.some((r) => r.factor === 'reset')) return first;
  for (const f of FALLBACKS) {
    const d = pickOnce(input, f.relax);
    if (!d.picked) continue;
    const blocked = first.reasons.filter((r) => r.factor === 'blocked').slice(0, 3);
    return {
      ...d,
      reasons: [{ factor: 'fallback', text: f.text(input) }, ...blocked, ...d.reasons],
    };
  }
  return first;
}

function pickOnce(input: PickInput, relax: Relax): RouteDecision {
  const now = input.now ?? Date.now();
  const w = input.weights ?? DEFAULT_WEIGHTS;
  const t = input.toggles ?? DEFAULT_TOGGLES;
  const role = input.role;
  const reasons: RouteReason[] = [];
  const floor = relax.noFloor ? 1 : Math.min(5, role.floor + ((input.failedLoops ?? 0) >= 2 ? 1 : 0));
  if (floor > role.floor) reasons.push({ factor: 'floor', text: `Two failed loops raise the floor to tier ${floor}` });

  const mustDiffer = role.mustDifferFrom && !relax.noSplit ? input.providersByRole[role.mustDifferFrom] : undefined;
  const homeProvider = model(role.models[0]!).provider;
  const allowed = [
    ...new Set([
      ...role.models,
      ...(role.fallback ? [role.fallback] : []),
      ...(input.free?.models ?? []),
      ...(relax.anyModel ? [...MODELS].sort((a, b) => b.tier - a.tier).map((x) => x.id) : []),
    ]),
  ].filter((m) => (MODELS.some((x) => x.id === m) || isFreeModelId(m)) && !(input.exclude ?? []).includes(m));

  const candidates: RouteCandidate[] = [];
  let soonestReset: string | null = null;

  for (const acc of input.accounts) {
    const provider = providerOf(acc.kind);
    const health = effectiveHealth({ health: acc.health, coolingUntil: acc.coolingUntil, failures: 0 }, now);
    const isLogin = lane(acc.kind) === 1;
    const { pct, resetsAt } = busiest(input.usage, acc.id, now);
    for (const m of allowed) {
      const info = model(m);
      // Free accounts serve only their own provider's free models; other accounts never serve free models.
      const serves = servesModel(acc, m);
      if (serves === false || (serves === null && info.provider !== provider)) continue;
      const isFree = serves === true;
      const block = (blockedBy: string) =>
        candidates.push({ accountId: acc.id, model: m, score: 0, parts: {}, blockedBy });
      if (info.tier < floor) {
        block(`below floor (tier ${info.tier} < ${floor})`);
        continue;
      }
      if (input.restricted?.[acc.id]?.includes(m)) {
        block(`${info.label} is restricted on this login by its organisation`);
        continue;
      }
      if (mustDiffer && provider === mustDiffer) {
        block(`locked: must differ from ${role.mustDifferFrom}'s provider (${mustDiffer})`);
        continue;
      }
      if (health === 'expired' || health === 'paused') {
        block(`account ${health}`);
        continue;
      }
      if (health === 'cooling') {
        block(`cooling until ${acc.coolingUntil}`);
        continue;
      }
      if (isFree && input.free?.blocked[acc.id]) {
        block(`free tier: ${input.free.blocked[acc.id]}`);
        continue;
      }
      if ((input.running[acc.id] ?? 0) >= acc.slotsMax) {
        block(`all ${acc.slotsMax} slots busy`);
        continue;
      }
      if (isLogin && pct + acc.reservePct >= 100) {
        block(`window full (${pct}% used + ${acc.reservePct}% reserve)`);
        if (resetsAt && (!soonestReset || resetsAt < soonestReset)) soonestReset = resetsAt;
        continue;
      }
      if (isLogin && pct >= t.pauseLane1AtPct) {
        block(`paused new Lane 1 tasks at ${t.pauseLane1AtPct}% (now ${pct}%)`);
        if (resetsAt && (!soonestReset || resetsAt < soonestReset)) soonestReset = resetsAt;
        continue;
      }
      if (!isLogin && !t.overflowToLane2) {
        block('overflow to Lane 2 is off');
        continue;
      }
      if (!isLogin && acc.monthCapUsd != null) {
        const spent = input.usage.find((u) => u.accountId === acc.id && u.window === 'month_usd')?.usedPct ?? 0;
        if (spent >= 100) {
          block('monthly key cap reached');
          continue;
        }
      }

      const desired = Math.max(floor, model(role.models[0]!).tier);
      const quality = info.tier >= desired ? 1 - 0.12 * (info.tier - desired) : 0.6 - 0.15 * (desired - info.tier);
      // Plan quota with headroom costs ~nothing at the margin; keys pay list price.
      const price = isLogin ? 0 : blendedPrice(m);
      const maxPrice = Math.max(...MODELS.map((x) => blendedPrice(x.id)), 0.0001);
      const cost = 1 - price / maxPrice;
      const warmMin = input.warm[`${acc.id}|${m}`];
      const cache = warmMin === undefined ? 0 : warmMin <= 55 ? 1 : 0.2;
      const headroom = isLogin
        ? Math.max(0, (100 - pct - acc.reservePct) / 100)
        : 1 - (input.usage.find((u) => u.accountId === acc.id && u.window === 'month_usd')?.usedPct ?? 0) / 100;
      const speed = speedOf(info.tier);
      const familyBonus = t.sameFamilyFirst && provider === homeProvider ? 0.08 : 0;
      const orderBonus = (allowed.length - allowed.indexOf(m)) * 0.01;

      let score: number;
      switch (role.strategy) {
        case 'priority':
          score = 1 - allowed.indexOf(m) * 0.1 + (isLogin ? 0.05 : 0);
          break;
        case 'cheapest':
          score = cost * 0.7 + headroom * 0.2 + quality * 0.1;
          break;
        case 'cache':
          score = cache * 0.45 + quality * 0.3 + headroom * 0.15 + cost * 0.1;
          break;
        case 'headroom':
          score = headroom * 0.6 + quality * 0.3 + cost * 0.1;
          break;
        default:
          score = quality * w.quality + cost * w.cost + cache * w.cache + headroom * w.headroom + speed * w.speed;
      }
      // Lane 2 is overflow: a key only wins when no login can take the task.
      const lanePenalty = isLogin ? 0 : 0.3;
      // Free models: first for light roles, overflow (behind every plan login) for roles opted in.
      const freeShift = isFree ? (input.free?.use === 'prefer' ? 0.35 : -0.6) : 0;
      // Spread a burst of starts: each start on this account in the stagger window costs a little.
      const crowd = (input.recent?.[acc.id] ?? 0) * CROWD_PENALTY;
      score += familyBonus + orderBonus - lanePenalty + freeShift - crowd;
      candidates.push({
        accountId: acc.id,
        model: m,
        score: Math.round(score * 1000) / 1000,
        parts: { quality, cost, cache, headroom, speed },
        blockedBy: null,
      });
    }
  }

  const open = candidates.filter((c) => !c.blockedBy).sort((a, b) => b.score - a.score);
  const picked = open[0] ?? null;
  const resetSoon =
    soonestReset && Date.parse(soonestReset) - now <= t.resetWaitMinutes * 60_000 && Date.parse(soonestReset) > now
      ? soonestReset
      : null;

  // Reset-aware: if the best option is a paid key but a plan window resets very soon, wait instead.
  const pickedIsKey = picked && lane(input.accounts.find((a) => a.id === picked.accountId)!.kind) === 2;
  if (t.resetWaitMinutes > 0 && resetSoon && (!picked || pickedIsKey)) {
    reasons.push({ factor: 'reset', text: `A plan window resets at ${resetSoon}; waiting instead of paying` });
    return {
      role: role.role,
      task: input.task,
      appId: input.appId,
      picked: null,
      waitUntil: resetSoon,
      reasons,
      runnersUp: open.slice(0, 3),
    };
  }

  if (!picked) {
    reasons.push({ factor: 'none', text: 'No account can run this now' });
    for (const c of candidates.slice(0, 4))
      reasons.push({ factor: 'blocked', text: `${c.accountId} · ${modelLabel(c.model)}: ${c.blockedBy}` });
    return {
      role: role.role,
      task: input.task,
      appId: input.appId,
      picked: null,
      waitUntil: soonestReset,
      reasons,
      runnersUp: [],
    };
  }

  const acc = input.accounts.find((a) => a.id === picked.accountId)!;
  const p = picked.parts;
  if ((p.cache ?? 0) >= 1) reasons.push({ factor: 'cache', text: `Cache on ${acc.label} was warm` });
  const crowded = Object.entries(input.recent ?? {}).filter(([id, n]) => n > 0 && id !== acc.id);
  if (crowded.length && open.some((c) => c.accountId !== acc.id))
    reasons.push({
      factor: 'spread',
      text: `Spread over logins: other logins just started ${crowded.reduce((n, [, x]) => n + x, 0)} session(s)`,
    });
  const pickedFree = servesModel(acc, picked.model) === true;
  if (pickedFree)
    reasons.push({
      factor: 'free',
      text:
        input.free?.use === 'prefer'
          ? `Free tier first for this light role: ${acc.label}`
          : `Overflow to free tier (opted in): plan logins can't take it`,
    });
  else if (lane(acc.kind) === 1)
    reasons.push({
      factor: 'quota',
      text: `${acc.label} has ${Math.round((p.headroom ?? 0) * 100)}% headroom after reserve`,
    });
  else reasons.push({ factor: 'overflow', text: `Plan logins full or busy; using API key ${acc.label}` });
  if (mustDiffer)
    reasons.push({ factor: 'rule', text: `Locked: must differ from ${role.mustDifferFrom} (${mustDiffer})` });
  if (!pickedFree && model(picked.model).provider !== homeProvider)
    reasons.push({
      factor: 'provider',
      text: `Crossed to ${model(picked.model).provider}: ${homeProvider} unavailable`,
    });
  if (role.strategy === 'cheapest') reasons.push({ factor: 'cost', text: 'Cheapest model that meets the floor' });
  for (const b of candidates.filter((c) => c.blockedBy).slice(0, 2))
    reasons.push({
      factor: 'skipped',
      text: `${input.accounts.find((a) => a.id === b.accountId)?.label ?? b.accountId} · ${modelLabel(b.model)}: ${b.blockedBy}`,
    });

  return {
    role: role.role,
    task: input.task,
    appId: input.appId,
    picked,
    waitUntil: null,
    reasons,
    runnersUp: open.slice(1, 4),
  };
}
