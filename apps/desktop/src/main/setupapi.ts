/**
 * Welcome wizard (Stage 1 · Set up the crew) and auto assignment.
 *
 * - `setup.*`: the wizard's saved step, a preview of which model and harness each role gets for a preset given only
 *   the providers signed in, and the crew that results (role → harness/account → model → team agent + skills).
 * - Auto assignment: the router recomputes roles whenever sign-ins change or the preset changes
 *   (Router.autoAssign); this module re-installs every app's crew after it so crew.md, skills and agents follow.
 */
import { type AppStack, crewFor, crewGaps, DEFAULT_STACK, type LibIndex, rolesForStack } from '@shipwright/library';
import { harnessName, MODELS, modelLabel, type Preset, type RoleAssignment } from '@shipwright/router';
import { type Provider, providerOf } from '@shipwright/shared';
import { z } from 'zod';
import type { Engine } from './engine';
import { t } from './trpc';

export const SETUP_STEPS = ['machine', 'providers', 'models', 'crew', 'rivet'] as const;
export type SetupStep = (typeof SETUP_STEPS)[number];

const PresetInput = z.enum(['thrifty', 'balanced', 'quality']);

/** One role as the wizard and the new-app intake show it. */
export function describeRole(engine: Pick<Engine, 'router'>, a: RoleAssignment) {
  const { router } = engine;
  const provider = MODELS.find((m) => m.id === a.config.models[0])?.provider ?? null;
  const account = provider
    ? (router
        .loginAccounts()
        .find((x) => providerOf(x.kind) === provider && x.health !== 'expired' && x.health !== 'paused') ?? null)
    : null;
  return {
    role: a.role,
    label: a.label,
    team: a.config.team,
    status: a.status,
    notes: a.notes,
    models: a.config.models.map((id) => ({
      id,
      label: modelLabel(id),
      provider: MODELS.find((m) => m.id === id)?.provider ?? null,
    })),
    effort: a.config.effort,
    floor: a.config.floor,
    mustDifferFrom: a.config.mustDifferFrom,
    provider,
    harness: provider ? harnessName(provider) : null,
    account: account ? { id: account.id, label: account.label } : null,
    userEdited: router.isUserEdited(a.role),
  };
}

/** The crew for a stack: each woken role with its assignment, team agent, skills and what its rule misses. */
export function crewPlan(engine: Pick<Engine, 'router'>, index: LibIndex, stack: AppStack, preset?: Preset) {
  const { router } = engine;
  const { woken, notWoken } = rolesForStack(stack);
  const byRole = new Map(router.assignment(preset).map((a) => [a.role, a]));
  const gaps = crewGaps(index, woken, stack);
  return {
    roles: woken
      .filter((r) => byRole.has(r))
      .map((r) => {
        const c = crewFor(index, r, stack);
        return {
          ...describeRole(engine, byRole.get(r)!),
          lead: c.lead?.name ?? null,
          skills: c.skills.map((s) => s.name),
          helpers: c.helpers.map((h) => h.name),
          missing: gaps.filter((g) => g.roles.includes(r)).map((g) => ({ kind: g.kind, name: g.name })),
        };
      }),
    notWoken,
    gaps,
    libraryRoot: index.root,
  };
}

export function setupRouters(engine: Engine, configureCrew: (appId: string) => unknown) {
  const { store, router } = engine;

  /** Re-installs every app's crew (apps on hold are left alone) and remembers which assignment it matches. */
  const syncCrews = () => {
    for (const app of store.apps()) {
      if (store.getSetting<boolean>(`app.${app.id}.hold`, false)) continue;
      try {
        configureCrew(app.id);
      } catch {
        /* a read-only folder keeps its old crew */
      }
    }
    store.setSetting('crew.assignSig', store.getSetting<string | null>('router.assign.sig', null));
  };
  router.onAssign(() => syncCrews());
  // Sign-ins can change without passing through the API (a session's 401, a CLI signed out in a terminal).
  router.autoAssign();
  if (store.getSetting('crew.assignSig', null) !== store.getSetting('router.assign.sig', null)) syncCrews();
  setInterval(() => {
    try {
      router.autoAssign();
    } catch {
      /* next tick */
    }
  }, 20_000).unref?.();

  return {
    setup: t.router({
      /** Where the wizard is: the saved step, and whether setup was finished once. */
      state: t.procedure.query(() => ({
        step: store.getSetting<SetupStep>('setup.step', 'machine'),
        done: store.getSetting<boolean>('firstRun.done', false),
        steps: SETUP_STEPS,
      })),
      setStep: t.procedure
        .input(z.object({ step: z.enum(SETUP_STEPS) }))
        .mutation(({ input }) => store.setSetting('setup.step', input.step)),
      /** Finishes setup: Home stops redirecting here. */
      finish: t.procedure.mutation(() => {
        store.setSetting('firstRun.done', true);
        store.setSetting('setup.step', 'rivet');
      }),
      /** "Run setup again" from Settings: back to the first step (Home keeps working meanwhile). */
      restart: t.procedure.mutation(() => store.setSetting('setup.step', 'machine')),
      /** Providers that can take work now, by harness. */
      providers: t.procedure.query(() => {
        router.autoAssign(); // looking at sign-ins re-syncs roles with them (cheap when nothing changed)
        const usable = router.usableProviders();
        const accounts = router.loginAccounts();
        const known = [...new Set(MODELS.map((m) => m.provider))];
        return known.map((p: Provider) => ({
          provider: p,
          harness: harnessName(p),
          usable: usable.includes(p),
          accounts: accounts
            .filter((a) => providerOf(a.kind) === p)
            .map((a) => ({ id: a.id, label: a.label, health: a.health })),
          models: MODELS.filter((m) => m.provider === p).map((m) => ({ id: m.id, label: m.label, tier: m.tier })),
        }));
      }),
      /** Step 3: what each role gets for a preset, from only the providers signed in. Records nothing. */
      assignment: t.procedure.input(z.object({ preset: PresetInput.optional() })).query(({ input }) => {
        const preset = input.preset ?? router.preset();
        return {
          preset,
          current: router.preset(),
          providers: router.usableProviders().map((p) => ({ provider: p, harness: harnessName(p) })),
          roles: router.assignment(preset).map((a) => describeRole(engine, a)),
        };
      }),
      /** Step 4: the crew for the default stack (or one given), with gaps. */
      crew: t.procedure
        .input(
          z.object({ stack: z.record(z.string(), z.unknown()).optional(), preset: PresetInput.optional() }).default({}),
        )
        .query(({ input }) =>
          crewPlan(engine, engine.library(), { ...DEFAULT_STACK, ...(input.stack ?? {}) } as AppStack, input.preset),
        ),
      /** Hands a role back to auto assignment (drops "kept your choice"). */
      resetRole: t.procedure.input(z.object({ role: z.string() })).mutation(({ input }) => {
        router.setUserEdited(input.role, false);
        router.autoAssign({ force: true });
      }),
      /** Recompute now (after a sign-in the wizard just finished). */
      reassign: t.procedure.mutation(() => router.autoAssign({ force: true }) ?? []),
    }),
  };
}
