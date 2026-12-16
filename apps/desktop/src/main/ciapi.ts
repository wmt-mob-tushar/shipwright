/**
 * `platforms.*` (the Android-only default for new apps; iOS needs a Mac) and `ci.*` (Releases › CI/CD: Fastlane +
 * GitHub Actions files, last runs, and the explicit, confirmed writes: run a workflow, enable iOS, edit the iOS
 * schedule). The work is in ./platforms and ./cicd; merged into ./api.
 */
import type { Store } from '@shipwright/store';
import { TRPCError } from '@trpc/server';
import { z } from 'zod';
import type { Ci } from './cicd';
import { hasMac, platformDefault, setPlatformDefault } from './platforms';
import { t } from './trpc';

const AppId = z.object({ appId: z.string().min(1) });
/** Every write needs `confirm: true`: the UI sends it only from its confirmation dialog. */
const Confirm = z.literal(true);

export function ciRouters(store: Store, ci: Ci, mac: () => boolean = () => hasMac()) {
  const wrap = async <T>(fn: () => Promise<T> | T): Promise<T> => {
    try {
      return await fn();
    } catch (e) {
      throw new TRPCError({ code: 'BAD_REQUEST', message: (e as Error).message });
    }
  };
  return {
    platforms: t.router({
      default: t.procedure.query(() => platformDefault(store, mac())),
      setDefault: t.procedure
        .input(z.object({ android: z.boolean().optional(), ios: z.boolean().optional() }))
        .mutation(({ input }) => wrap(() => setPlatformDefault(store, input, mac()))),
    }),
    ci: t.router({
      status: t.procedure
        .input(AppId.extend({ fresh: z.boolean().default(false) }))
        .query(({ input }) => wrap(() => ci.status(input.appId, { fresh: input.fresh }))),
      /** Writes the Fastlane and workflow files now (P6 does it too) and commits them locally. */
      generate: t.procedure
        .input(AppId.extend({ confirm: Confirm }))
        .mutation(({ input }) => wrap(() => ci.generate(input.appId))),
      run: t.procedure
        .input(AppId.extend({ workflow: z.enum(['android', 'ios']), confirm: Confirm }))
        .mutation(({ input }) => wrap(() => ci.runWorkflow(input.appId, input.workflow))),
      enableIos: t.procedure
        .input(AppId.extend({ confirm: Confirm }))
        .mutation(({ input }) => wrap(() => ci.enableIos(input.appId))),
      setSchedule: t.procedure
        .input(AppId.extend({ cron: z.string().max(60).nullable(), confirm: Confirm }))
        .mutation(({ input }) => wrap(() => ci.setSchedule(input.appId, input.cron))),
    }),
  };
}
