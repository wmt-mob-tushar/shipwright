/**
 * tRPC `readiness.*`: Workspace › Keys and secrets. The owner's answers to the before-Build decisions (the backend
 * stack first), the app's keys per environment (stored in the OS keychain under app-scoped names, written to the env
 * files), and the accounts checklist. Every change re-checks the pipeline, so development starts once all are in.
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { AppStack } from '@shipwright/library';
import { TRPCError } from '@trpc/server';
import { z } from 'zod';
import type { Engine } from './engine';
import {
  appSecretName,
  decodeFile,
  ENVS,
  encodeFile,
  readinessState,
  readReadiness,
  type SecretAccess,
  syncSameAs,
  writeDecisions,
  writeEnvFiles,
} from './readiness';
import { t } from './trpc';

const BACKENDS: Record<string, AppStack['backend']> = {
  none: null,
  supabase: 'supabase',
  firebase: 'firebase',
  node: 'node',
  laravel: 'laravel',
  python: 'python',
  existing: 'existing',
};

/** Rewrites `backend:` in docs/00-intake.md's front matter, so every later prompt reads the owner's choice. */
export function setIntakeBackend(appPath: string, backend: string): void {
  const p = join(appPath, 'docs', '00-intake.md');
  if (!existsSync(p)) return;
  const s = readFileSync(p, 'utf8');
  const m = /^---\n([\s\S]*?)\n---/.exec(s);
  const cur = m?.[1];
  if (cur === undefined) return;
  const fm = /^backend:.*$/m.test(cur)
    ? cur.replace(/^backend:.*$/m, `backend: ${backend}`)
    : `${cur}\nbackend: ${backend}`;
  writeFileSync(p, s.replace(cur, fm));
}

export function readinessRouter(engine: Engine, advance: (appId: string) => void) {
  const { store, secrets } = engine;
  const access: SecretAccess = {
    has: (n) => secrets.has(n),
    read: (n) => {
      try {
        return secrets.inject({ V: n }).V ?? null;
      } catch {
        return null;
      }
    },
  };
  const appOf = (appId: string) => {
    const app = store.apps().find((a) => a.id === appId);
    if (!app) throw new TRPCError({ code: 'NOT_FOUND', message: `No app ${appId}` });
    return app;
  };
  const stateOf = (appId: string) => {
    const app = appOf(appId);
    const s = readinessState(appId, app.path, (k, f) => store.getSetting(k, f), access);
    // Per key, never a value: the stored file's name per environment, and whether dev and prod hold the same value.
    const keys = s.keys.map((k) => {
      const dev = k.stored.development ? access.read(appSecretName(appId, 'development', k.name)) : null;
      const prod = k.stored.production ? access.read(appSecretName(appId, 'production', k.name)) : null;
      return {
        ...k,
        fileNames: {
          development: dev ? (decodeFile(dev)?.name ?? null) : null,
          production: prod ? (decodeFile(prod)?.name ?? null) : null,
        },
        same: dev !== null && dev === prod,
        // The saved choice of a setting with fixed values (only when it is one of its options; never a secret).
        picked:
          k.options.length && !k.secret
            ? {
                development: dev !== null && k.options.includes(dev) ? dev : null,
                production: prod !== null && k.options.includes(prod) ? prod : null,
              }
            : null,
      };
    });
    return {
      ...s,
      keys,
      backend: engine.stackOf(appId).backend,
      /** The keys a step is waiting for right now (the Pipeline asks for these). */
      waiting: store.getSetting<{ step: string; label: string; names: string[] } | null>(
        `app.${appId}.keysWaiting`,
        null,
      ),
      envFiles: ['.env.example', ...ENVS.map((e) => `.env.${e}`)].filter((f) => existsSync(join(app.path, f))),
    };
  };
  /** After a change: refresh the env files and decisions doc, then let the pipeline re-check its wait. */
  const sync = (appId: string) => {
    const app = appOf(appId);
    try {
      syncSameAs(appId, app.path, { ...access, set: (n, v) => secrets.set(n, v) });
    } catch {
      /* a key that can't be copied is asked for as before */
    }
    const s = readinessState(appId, app.path, (k, f) => store.getSetting(k, f), access);
    if (s.keys.length)
      writeEnvFiles(
        appId,
        app.path,
        s.keys.filter((k) => k.active),
        access,
      );
    if (s.decisions.length) writeDecisions(app.path, s.decisions);
    advance(appId);
    return stateOf(appId);
  };

  const record = (appId: string, appPath: string, id: string, option: string | null, note: string | null) => {
    const key = `app.${appId}.decisions`;
    const answers = { ...store.getSetting<Record<string, string>>(key, {}) };
    if (option) answers[id] = option;
    else delete answers[id];
    store.setSetting(key, answers);
    const nk = `app.${appId}.decisions.notes`;
    const notes = { ...store.getSetting<Record<string, string>>(nk, {}) };
    if (option === 'other' && note) notes[id] = note;
    else delete notes[id];
    store.setSetting(nk, notes);
    if (id === 'backend' && option && option in BACKENDS) {
      store.setSetting(`app.${appId}.stack`, { ...engine.stackOf(appId), backend: BACKENDS[option] });
      setIntakeBackend(appPath, option);
    }
  };

  return t.router({
    state: t.procedure.input(z.object({ appId: z.string() })).query(({ input }) => stateOf(input.appId)),

    /** One answer: an option id, 'other' with your own words (note), or null to clear it. */
    answer: t.procedure
      .input(
        z.object({
          appId: z.string(),
          id: z.string().min(1),
          option: z.string().min(1).nullable(),
          note: z.string().trim().max(4000).nullable().default(null),
        }),
      )
      .mutation(({ input }) => {
        const app = appOf(input.appId);
        const d = readReadiness(app.path)?.decisions.find((x) => x.id === input.id);
        if (!d) throw new TRPCError({ code: 'NOT_FOUND', message: `No decision ${input.id}` });
        if (input.option === 'other' && !input.note)
          throw new TRPCError({ code: 'BAD_REQUEST', message: 'Write your answer' });
        if (input.option && input.option !== 'other' && !d.options.some((o) => o.id === input.option))
          throw new TRPCError({ code: 'BAD_REQUEST', message: `No option ${input.option}` });
        record(input.appId, app.path, input.id, input.option, input.note);
        return sync(input.appId);
      }),

    /** Answers every open decision with its recommended option. */
    answerRecommended: t.procedure.input(z.object({ appId: z.string() })).mutation(({ input }) => {
      const app = appOf(input.appId);
      const s = readinessState(input.appId, app.path, (k, f) => store.getSetting(k, f), access);
      let n = 0;
      for (const d of s.decisions)
        if (!d.answer && d.recommended && d.options.some((o) => o.id === d.recommended)) {
          record(input.appId, app.path, d.id, d.recommended, null);
          n++;
        }
      return { ...sync(input.appId), answered: n };
    }),

    /** The value goes to the OS keychain only; it is never returned. */
    setKey: t.procedure
      .input(
        z.object({
          appId: z.string(),
          name: z.string().regex(/^[A-Z][A-Z0-9_]{1,38}$/),
          /** 'both': the same value for development and production. */
          env: z.enum([...ENVS, 'both']),
          value: z.string().min(1).max(20_000).optional(),
          /** A picked file instead of a value (512 KB at most). */
          file: z.object({ name: z.string().min(1).max(200), base64: z.string().min(1).max(700_000) }).optional(),
          /** Copy the stored value of another key of this app (its sameAs), per environment; never sent to the UI. */
          from: z
            .string()
            .regex(/^[A-Z][A-Z0-9_]{1,38}$/)
            .optional(),
        }),
      )
      .mutation(({ input }) => {
        appOf(input.appId);
        const envs = input.env === 'both' ? ENVS : [input.env];
        if (input.from) {
          const from = input.from;
          const copied = envs.map((env) => [env, access.read(appSecretName(input.appId, env, from))] as const);
          const gone = copied.filter(([, v]) => !v).map(([env]) => env);
          if (gone.length)
            throw new TRPCError({ code: 'BAD_REQUEST', message: `${from} has no ${gone.join(' or ')} value yet` });
          for (const [env, v] of copied) secrets.set(appSecretName(input.appId, env, input.name), v as string);
          return sync(input.appId);
        }
        const value = input.file ? encodeFile(input.file.name, input.file.base64) : input.value;
        if (!value) throw new TRPCError({ code: 'BAD_REQUEST', message: 'Paste a value or pick a file' });
        for (const env of envs) secrets.set(appSecretName(input.appId, env, input.name), value);
        return sync(input.appId);
      }),

    removeKey: t.procedure
      .input(z.object({ appId: z.string(), name: z.string(), env: z.enum(ENVS) }))
      .mutation(({ input }) => {
        appOf(input.appId);
        try {
          secrets.delete(appSecretName(input.appId, input.env, input.name));
        } catch {
          /* already gone */
        }
        return sync(input.appId);
      }),

    /** Skip a key for now: the code uses its mock, and Build no longer waits for it. */
    skipKey: t.procedure
      .input(z.object({ appId: z.string(), name: z.string(), skip: z.boolean() }))
      .mutation(({ input }) => {
        const key = `app.${input.appId}.keys.skip`;
        store.setSetting(key, { ...store.getSetting<Record<string, boolean>>(key, {}), [input.name]: input.skip });
        return sync(input.appId);
      }),

    account: t.procedure
      .input(z.object({ appId: z.string(), name: z.string(), done: z.boolean() }))
      .mutation(({ input }) => {
        const key = `app.${input.appId}.accounts.done`;
        store.setSetting(key, { ...store.getSetting<Record<string, boolean>>(key, {}), [input.name]: input.done });
        return stateOf(input.appId);
      }),

    writeEnv: t.procedure.input(z.object({ appId: z.string() })).mutation(({ input }) => sync(input.appId)),
  });
}
