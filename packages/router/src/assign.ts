import { harnessOfProvider, type Provider, type RoleConfig } from '@shipwright/shared';
import { MODELS, modelLabel } from './models';

/**
 * Auto assignment: turns a preset's role defaults into the role configs this machine can actually run, given the
 * providers (harnesses) that have a usable sign-in. Pure; Router.autoAssign stores the result.
 *
 * Rules, in order:
 * 1. A role the user edited by hand is kept as it is ("kept your choice").
 * 2. No usable provider: the preset defaults are kept unchanged (nothing to assign yet).
 * 3. Each model whose provider is not signed in is swapped for the closest tier on a signed-in provider
 *    (same tier first, then the higher one), so a role never points only at models nothing can run.
 * 4. If no signed-in model reaches the role's floor, the floor drops to the best tier available.
 * 5. Locked "must differ" rules (analyst B vs A, tests vs code) keep their provider split when two or more
 *    providers are usable; with one provider the rule is relaxed and the reason recorded.
 */

export type AssignStatus = 'auto' | 'adjusted' | 'kept' | 'waiting';

export interface RoleAssignment {
  role: string;
  label: string;
  status: AssignStatus;
  /** Why the role differs from the preset (plain sentences, for the UI and crew.md). */
  notes: string[];
  config: RoleConfig;
}

/** Display name of a provider's harness (the CLI that runs it). */
export const harnessName = (p: string): string => harnessOfProvider(p)?.name ?? p.charAt(0).toUpperCase() + p.slice(1);

const providerOfModel = (id: string): Provider | null => MODELS.find((m) => m.id === id)?.provider ?? null;
const tierOf = (id: string): number => MODELS.find((m) => m.id === id)?.tier ?? 3;

/**
 * `id` if its provider is signed in; else the signed-in model closest in tier (same tier, then higher, then lower),
 * preferring a provider other than `avoid`.
 */
export function substitute(id: string, providers: Provider[], avoid?: Provider | null): string | null {
  const p = providerOfModel(id);
  if (p && providers.includes(p)) return id;
  const pool = MODELS.filter((m) => providers.includes(m.provider));
  const preferred = avoid ? pool.filter((m) => m.provider !== avoid) : pool;
  const from = preferred.length ? preferred : pool;
  if (!from.length) return null;
  const t = tierOf(id);
  return [...from].sort(
    (a, b) =>
      Math.abs(a.tier - t) - Math.abs(b.tier - t) ||
      b.tier - a.tier ||
      providers.indexOf(a.provider) - providers.indexOf(b.provider),
  )[0]!.id;
}

const same = (a: RoleConfig, b: RoleConfig) => JSON.stringify(a) === JSON.stringify(b);

export function assignRoles(input: {
  /** Preset defaults (plus any extra roles' own base configs). */
  base: RoleConfig[];
  /** Providers with a usable sign-in, in preference order. */
  providers: Provider[];
  /** What is stored now (used for roles the user edited). */
  current?: RoleConfig[];
  userEdited?: (role: string) => boolean;
}): RoleAssignment[] {
  const { base, providers } = input;
  const current = new Map((input.current ?? []).map((r) => [r.role, r]));
  const edited = input.userEdited ?? (() => false);
  const out = new Map<string, RoleAssignment>();
  const missing = (ms: string[]) =>
    [...new Set(ms.map(providerOfModel).filter((p): p is Provider => !!p && !providers.includes(p)))]
      .map(harnessName)
      .join(' and ');

  const assign = (raw: RoleConfig): RoleAssignment => {
    // A preset can step two models onto the same one (Quality: sonnet, opus → opus, opus): list it once.
    const models0 = [...new Set(raw.models)];
    const b: RoleConfig =
      models0.length === raw.models.length ? raw : { ...raw, models: models0, fallback: models0[1] ?? null };
    const cur = current.get(b.role);
    if (cur && edited(b.role)) {
      const notes = ['Kept your choice'];
      if (providers.length && !cur.models.some((m) => providers.includes(providerOfModel(m) as Provider)))
        notes.push(`None of its models can run: ${missing(cur.models)} is not signed in`);
      return { role: b.role, label: cur.label, status: 'kept', notes, config: cur };
    }
    if (!providers.length)
      return {
        role: b.role,
        label: b.label,
        status: 'waiting',
        notes: ['No harness is signed in yet; the preset is kept until one is'],
        config: b,
      };

    const notes: string[] = [];
    let avoid: Provider | null = null;
    let mustDifferFrom = b.mustDifferFrom;
    if (b.mustDifferFrom) {
      const target = out.get(b.mustDifferFrom)?.config ?? base.find((r) => r.role === b.mustDifferFrom);
      const targetLabel = target?.label ?? b.mustDifferFrom;
      const targetHome = target ? providerOfModel(target.models[0]!) : null;
      if (providers.length < 2) {
        mustDifferFrom = null;
        notes.push(
          `Only ${harnessName(providers[0]!)} is signed in, so it can't use a different provider from ${targetLabel}. The rule comes back when a second harness is signed in.`,
        );
      } else avoid = targetHome;
    }

    const models = [...new Set(b.models.map((m) => substitute(m, providers, avoid)).filter((m): m is string => !!m))];
    // A split rule needs the first model off the other role's provider; keep the others as fallbacks.
    if (avoid && providerOfModel(models[0]!) === avoid) {
      const i = models.findIndex((m) => providerOfModel(m) !== avoid);
      if (i > 0) models.unshift(...models.splice(i, 1));
    }
    const swapped = b.models.filter((m) => !models.includes(m));
    if (swapped.length) {
      const why = missing(swapped);
      notes.push(
        `${swapped.map(modelLabel).join(', ')} → ${models.map(modelLabel).join(', ')}${why ? ` (${why} not signed in)` : ''}`,
      );
    }
    const best = Math.max(...models.map(tierOf));
    let floor = b.floor;
    if (best < floor) {
      floor = best;
      notes.push(`Floor lowered to tier ${best}: no signed-in model reaches tier ${b.floor}`);
    }
    const config: RoleConfig = { ...b, models, fallback: models[1] ?? null, floor, mustDifferFrom };
    return {
      role: b.role,
      label: b.label,
      status: same(config, b) ? 'auto' : 'adjusted',
      notes,
      config,
    };
  };

  // Roles other roles must differ from go first, so the split can see where they landed.
  const first = base.filter((r) => !r.mustDifferFrom);
  const later = base.filter((r) => r.mustDifferFrom);
  for (const r of [...first, ...later]) out.set(r.role, assign(r));
  return base.map((r) => out.get(r.role)!);
}
