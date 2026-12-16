/** `activity.*`: the Activity dashboard (./activity) — a page of events, counts, and a live ping when new ones land. */
import { EventEmitter, on } from 'node:events';
import { z } from 'zod';
import { activityPage, activityStats, CATEGORIES } from './activity';
import type { Engine } from './engine';
import { t } from './trpc';

export function activityRouters(engine: Engine) {
  const { store } = engine;
  const changes = new EventEmitter();
  changes.setMaxListeners(50);
  let pending: ReturnType<typeof setTimeout> | null = null;
  store.onEvent(() => {
    if (pending) return;
    // Events come in bursts (a session start logs several): one refresh per 400 ms is enough.
    pending = setTimeout(() => {
      pending = null;
      changes.emit('change', Date.now());
    }, 400);
  });

  return {
    activity: t.router({
      list: t.procedure
        .input(
          z.object({
            appId: z.string().nullable().optional(),
            categories: z.array(z.enum(CATEGORIES)).optional(),
            q: z.string().max(200).optional(),
            before: z.number().int().positive().optional(),
            limit: z.number().int().min(1).max(500).optional(),
          }),
        )
        .query(({ input }) => activityPage(store, input)),
      stats: t.procedure
        .input(
          z.object({ appId: z.string().nullable().optional(), hours: z.number().int().min(1).max(336).optional() }),
        )
        .query(({ input }) => activityStats(store, input)),
      /** A tick whenever new events were logged; the screen refetches. */
      onChange: t.procedure.subscription(async function* (opts) {
        for await (const [at] of on(changes, 'change', { signal: opts.signal })) yield at as number;
      }),
    }),
    /** The top bar's live status: agents running and their tokens, Needs-you, account health, Pencil while designing. */
    statusbar: t.procedure.query(() => {
      const live = store.sessions({ states: ['queued', 'starting', 'running', 'pausing'] });
      const accounts = store.accounts();
      const bad = accounts.filter((a) => a.health === 'expired' || a.health === 'paused');
      const cooling = accounts.filter((a) => a.health === 'cooling' || a.health === 'retrying');
      let pencil: { appId: string; appName: string; status: string } | null = null;
      for (const a of store.apps()) {
        const p4 = store.getSetting<{ P4?: { status?: string } } | null>(`app.${a.id}.pipeline`, null)?.P4;
        if (!p4 || !['running', 'blocked'].includes(p4.status ?? '')) continue;
        const st = engine.pencilGuard?.check(a.id, a.path);
        if (st) pencil = { appId: a.id, appName: a.name, status: st.status };
        if (pencil && pencil.status !== 'ok') break;
      }
      return {
        running: live.length,
        liveTokens: live.reduce((n, s) => n + s.freshTokens + s.cacheReadTokens + s.outputTokens, 0),
        liveUsd: live.reduce((n, s) => n + s.costUsd, 0),
        needs: store.needs().filter((n) => n.status === 'open').length,
        accounts: { total: accounts.length, bad: bad.length, cooling: cooling.length },
        pencil,
      };
    }),
  };
}
