/**
 * `github.*`: Settings › Source control (gh sign-in, owner, visibility, automatic repos, branch model) and each app's
 * repo (Workspace repo rail, Releases): status, connect, push, the release pull request, releases, environments and
 * the command log. The work is in ./github; merged into ./api.
 */
import { TRPCError } from '@trpc/server';
import { shell } from 'electron';
import { z } from 'zod';
import type { GitHub } from './github';
import { t } from './trpc';

const AppId = z.object({ appId: z.string().min(1) });
const Branch = z.string().min(1).max(80);

export function githubRouters(gh: GitHub) {
  const wrap = async <T>(fn: () => Promise<T> | T): Promise<T> => {
    try {
      return await fn();
    } catch (e) {
      throw new TRPCError({ code: 'BAD_REQUEST', message: (e as Error).message });
    }
  };
  return {
    github: t.router({
      /** The gh login on this machine (cached a minute; `fresh` checks again). */
      auth: t.procedure
        .input(z.object({ fresh: z.boolean().default(false) }).default({ fresh: false }))
        .query(({ input }) => gh.auth(input.fresh)),
      settings: t.procedure.query(() => gh.settings()),
      setSettings: t.procedure
        .input(
          z.object({
            owner: z.string().max(100).nullable().optional(),
            visibility: z.enum(['private', 'public', 'internal']).optional(),
            autoCreate: z.boolean().optional(),
            namePattern: z.string().min(1).max(80).optional(),
            protect: z.boolean().optional(),
            autoPush: z.boolean().optional(),
            modulePrs: z.boolean().optional(),
            branches: z
              .object({ production: Branch, development: Branch, feature: Branch, release: Branch, hotfix: Branch })
              .partial()
              .optional(),
          }),
        )
        .mutation(({ input }) => wrap(() => gh.setSettings(input))),
      /** Confirms the owner once: automatic repos start from here (the setting defaults on). */
      confirmOwner: t.procedure
        .input(z.object({ owner: z.string().min(1).max(100) }))
        .mutation(({ input }) => wrap(() => gh.setSettings({ owner: input.owner, ownerConfirmed: true }))),
      /** Starts `gh auth login --web`; the dialog shows the one-time code and opens github.com/login/device. */
      login: t.procedure.mutation(() => gh.startLogin()),
      loginState: t.procedure.query(() => gh.loginState()),
      cancelLogin: t.procedure.mutation(() => gh.cancelLogin()),
      status: t.procedure.input(AppId).query(({ input }) => wrap(() => gh.status(input.appId))),
      /** Fetches origin (read only) and reloads the pull requests. */
      refresh: t.procedure.input(AppId).mutation(({ input }) => wrap(() => gh.status(input.appId, { refresh: true }))),
      connect: t.procedure.input(AppId).mutation(({ input }) => wrap(() => gh.connect(input.appId))),
      push: t.procedure
        .input(AppId.extend({ branch: Branch.optional() }))
        .mutation(({ input }) => wrap(() => gh.push(input.appId, input.branch))),
      /** The release pull request (release/x.y.z → main) with the version bump and changelog. */
      openPr: t.procedure
        .input(AppId.extend({ bump: z.enum(['major', 'minor', 'patch']).optional() }))
        .mutation(({ input }) => wrap(() => gh.openReleasePr(input.appId, input.bump))),
      createRelease: t.procedure.input(AppId).mutation(({ input }) => wrap(() => gh.createRelease(input.appId))),
      environments: t.procedure
        .input(AppId.extend({ copySecrets: z.boolean().default(false) }))
        .mutation(({ input }) => wrap(() => gh.setupEnvironments(input.appId, input.copySecrets))),
      writeEnvProduction: t.procedure
        .input(AppId)
        .mutation(({ input }) => wrap(() => gh.writeEnvProduction(input.appId))),
      log: t.procedure
        .input(
          z.object({ appId: z.string().nullable().default(null), limit: z.number().int().min(1).max(200).default(40) }),
        )
        .query(({ input }) => gh.log(input.appId, input.limit)),
      /** Opens a GitHub page (repo, pull request, release, device login) in the browser. */
      open: t.procedure.input(z.object({ url: z.string().url() })).mutation(async ({ input }) => {
        if (!/^https:\/\/github\.com\//.test(input.url))
          throw new TRPCError({ code: 'BAD_REQUEST', message: 'Only github.com links open from here' });
        await shell.openExternal(input.url);
        return true;
      }),
    }),
  };
}
