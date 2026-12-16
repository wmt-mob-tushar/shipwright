/**
 * Routers for Settings › Providers (overview, Test all, live changes) and the startup verification terminal
 * (every CLI, login and tool checked at app start, streamed one by one, skippable). Merged into ./api.
 * Read-only: no CLI session is started and nothing is spent; `--version` and login-file checks only.
 */
import { EventEmitter, on } from 'node:events';
import { existsSync } from 'node:fs';
import { delimiter, join } from 'node:path';
import {
  regressions,
  type VerifyContext,
  type VerifyEvent,
  type VerifyStatus,
  verifyMachine,
  verifySteps,
} from '@shipwright/machine';
import { isFreeKind, lane, providerOf } from '@shipwright/shared';
import { z } from 'zod';
import { type Engine, SHIPWRIGHT_HOME } from './engine';
import { buildOverview, cliDetector } from './providers';
import { t } from './trpc';

const onPath = (name: string) => (process.env.PATH ?? '').split(delimiter).some((d) => d && existsSync(join(d, name)));

/**
 * The startup check runs once per launch when `startup.check` is on. It is on by default for the real data
 * folder; a temporary SHIPWRIGHT_HOME (tests, demos) has it off unless the setting turns it on.
 */
const STARTUP_DEFAULT = !process.env.SHIPWRIGHT_HOME;

export function providerRouters(engine: Engine) {
  const { store, router, secrets } = engine;
  const detect = cliDetector((n) => engine.resolveBin(n), onPath);
  let startupShown = false;

  const teamOf = (role: string) => {
    try {
      return router.role(role).team;
    } catch {
      return 'rivet';
    }
  };
  const roleLabel = (role: string) => {
    try {
      return router.role(role).label;
    } catch {
      return role;
    }
  };

  const verifyContext = (): VerifyContext => ({
    logins: store
      .accounts()
      .filter((a) => lane(a.kind) === 1 && !isFreeKind(a.kind))
      .map((a) => ({
        id: a.id,
        provider: providerOf(a.kind),
        label: a.label,
        configDir: a.configDir,
        health: a.health,
      })),
    keychain: () => {
      try {
        secrets.has('SHIPWRIGHT_KEYCHAIN_PROBE');
        return true;
      } catch {
        return false;
      }
    },
    dataDir: SHIPWRIGHT_HOME,
    skipped: store.getSetting<string[]>('startup.skipped', []),
  });

  // One emitter for "something a provider shows changed": sessions, health, decisions, cache hits.
  const changes = new EventEmitter();
  changes.setMaxListeners(50);
  let pending: ReturnType<typeof setTimeout> | null = null;
  const ping = () => {
    if (pending) return;
    pending = setTimeout(() => {
      pending = null;
      changes.emit('change', Date.now());
    }, 500);
  };
  store.onEvent((e) => {
    if (/^(session|account|route|usage)\./.test(e.type) || e.type === 'pipeline.step_cached') ping();
  });
  store.onDecision(() => ping());

  return {
    providers: t.router({
      overview: t.procedure
        .input(z.object({ windowMin: z.number().min(5).max(1440).default(60) }).default({ windowMin: 60 }))
        .query(async ({ input }) =>
          buildOverview({
            store,
            teamOf,
            roleLabel,
            keyStored: (k) => secrets.has(k),
            keySpend: (id, since) => router.keySpend(id, since),
            clis: await detect(),
            windowMin: input.windowMin,
          }),
        ),
      /** Test all: re-reads the CLIs and checks every CLI and login now (the startup checks for providers). */
      test: t.procedure.mutation(async () => {
        await detect(true);
        const steps = verifySteps({ ...verifyContext(), skipped: [] }).filter(
          (s) => s.group === 'CLIs' || s.group === 'Logins',
        );
        const results = [];
        for (const s of steps) {
          try {
            results.push({ id: s.id, label: s.label, ...(await s.run()) });
          } catch (e) {
            results.push({
              id: s.id,
              label: s.label,
              status: 'fail' as const,
              line: (e as Error).message,
              version: null,
              action: null,
            });
          }
        }
        return results;
      }),
      /** Fires (throttled) when anything on the Providers page changed. */
      onChange: t.procedure.subscription(async function* (opts) {
        for await (const [at] of on(changes, 'change', { signal: opts.signal })) yield at as number;
      }),
    }),

    startup: t.router({
      /** Whether the startup check should open now (once per launch), and its settings. */
      state: t.procedure.query(() => {
        const enabled = store.getSetting<boolean>('startup.check', STARTUP_DEFAULT);
        return {
          pending: enabled && !startupShown && store.getSetting('firstRun.done', false),
          enabled,
          skipped: store.getSetting<string[]>('startup.skipped', []),
          last: store.getSetting<Record<string, VerifyStatus>>('startup.last', {}),
        };
      }),
      seen: t.procedure.mutation(() => {
        startupShown = true;
      }),
      configure: t.procedure
        .input(z.object({ enabled: z.boolean().optional(), skipped: z.array(z.string()).optional() }))
        .mutation(({ input }) => {
          if (input.enabled !== undefined) store.setSetting('startup.check', input.enabled);
          if (input.skipped) store.setSetting('startup.skipped', input.skipped);
        }),
      /** Streams every check as it starts and ends; a check that was green last time and fails now notifies. */
      run: t.procedure.subscription(async function* (opts) {
        startupShown = true;
        const ctx = verifyContext();
        const now: Record<string, VerifyStatus> = {};
        for await (const ev of verifyMachine(ctx, opts.signal)) {
          if (ev.type === 'result') now[ev.id] = ev.status;
          if (ev.type === 'done') {
            const last = store.getSetting<Record<string, VerifyStatus>>('startup.last', {});
            const broke = regressions(last, now, ctx.skipped);
            store.setSetting('startup.last', now);
            if (broke.length)
              store.notify({
                source: 'Rivet',
                link: '/startup',
                text: `Startup check: ${broke.join(', ')} worked last time and fails now.`,
              });
          }
          yield ev as VerifyEvent;
        }
      }),
    }),
  };
}
