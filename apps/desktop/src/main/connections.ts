/**
 * Settings › Connections: every outside account an app can need, one row each, with what's connected and how to
 * connect it. Data-driven: another feature adds a row with `registerConnection` (a check, and optionally a token
 * stored in the OS keychain or a link to its own screen). Checks are read-only (`--version`, `auth status`, `whoami`,
 * a GET); tokens are never logged or returned. tRPC `connections.*`, merged into ./api.
 */
import { TRPCError } from '@trpc/server';
import { z } from 'zod';
import { hint, parseDockerInfo, type RunResult, run } from './backend-cli';
import { supabaseApi } from './backend-supabase';
import { loginRunner } from './cli-login';
import { SUPABASE_TOKEN, secretStore, supabaseBase, supabaseToken } from './connect-secrets';
import type { Engine } from './engine';
import { CONNECT_NEEDS } from './publish';
import { t } from './trpc';

/** `skipped`: an optional service that needs a pasted key; nothing waits on it. */
export type ConnectionState = 'connected' | 'disconnected' | 'missing' | 'off' | 'error' | 'skipped';

export interface ConnectionStatus {
  state: ConnectionState;
  /** Who or what is connected: an account, a project count. Never a secret. */
  who: string | null;
  detail: string | null;
  /** A command to copy when the CLI is missing or the daemon is down. */
  fix?: { label: string; command: string; docs?: string } | null;
}

export interface ConnectionCtx {
  bin: (name: string) => string | null;
  run: (bin: string, args: string[], timeoutMs?: number) => Promise<RunResult>;
  secret: { has: (name: string) => boolean; get: (name: string) => string | null };
  setting: <T>(key: string, fallback: T) => T;
  supabaseToken: () => { token: string; source: 'cli' | 'pasted' } | null;
}

export interface ConnectionDef {
  id: string;
  label: string;
  description: string;
  check: (ctx: ConnectionCtx) => Promise<ConnectionStatus>;
  /** Connect by pasting a token, kept in the OS keychain under `secret`. `verify` returns who it belongs to. */
  token?: { secret: string; placeholder: string; url: string; verify?: (token: string) => Promise<string | null> };
  /** Connect elsewhere: a screen in the app or a terminal command (`gh auth login`). */
  link?: string | null;
  /** A terminal command, for services without a browser sign-in (shown to copy). */
  login?: string | null;
  /** Signs in through the tool's CLI and the browser (./cli-login LOGIN_SPECS). */
  browserLogin?: boolean;
  /** Needs a pasted key: shown as "Optional · skipped" until added, never as a blocker. */
  optional?: boolean;
}

const firstLine = (s: string) =>
  s
    .split('\n')
    .find((l) => l.trim())
    ?.trim() ?? '';

/** `gh auth status` (stdout or stderr, by version): "✓ Logged in to github.com account octo (keyring)". */
export function parseGhStatus(r: RunResult): ConnectionStatus {
  const out = `${r.stdout}\n${r.stderr}`;
  const m = /Logged in to (\S+) (?:account|as) ([^\s(]+)/.exec(out);
  if (m) return { state: 'connected', who: m[2]!, detail: m[1]!, fix: null };
  return {
    state: 'disconnected',
    who: null,
    detail: /not logged in/i.test(out) ? 'Not signed in' : firstLine(out) || null,
  };
}

/** `firebase login:list`: "Logged in as dev@example.com" (one per line), or "No authorized accounts". */
export function parseFirebaseLogins(r: RunResult): ConnectionStatus {
  const emails = [...`${r.stdout}\n${r.stderr}`.matchAll(/Logged in as (\S+@\S+)/g)].map((m) =>
    m[1]!.replace(/[.,]$/, ''),
  );
  if (emails.length) return { state: 'connected', who: emails.join(', '), detail: null };
  return { state: 'disconnected', who: null, detail: 'Not signed in' };
}

/** `eas whoami`: the username on the first line, or "Not logged in". */
export function parseEasWhoami(r: RunResult): ConnectionStatus {
  const out = `${r.stdout}\n${r.stderr}`;
  if (r.code !== 0 || /not logged in/i.test(out)) return { state: 'disconnected', who: null, detail: 'Not signed in' };
  return { state: 'connected', who: firstLine(r.stdout) || null, detail: null };
}

const cliMissing = (tool: string, command: string, docs: string): ConnectionStatus => ({
  state: 'missing',
  who: null,
  detail: `${tool} is not installed`,
  fix: { label: `Install ${tool}`, command, docs },
});

const storeRow = (platform: 'apple' | 'google'): ConnectionDef => ({
  id: platform === 'apple' ? 'app-store-connect' : 'google-play',
  label: platform === 'apple' ? 'App Store Connect' : 'Google Play',
  description: 'Store connect: uploads and review status. Off by default; its keys go to the keychain.',
  check: async (ctx) => {
    const needs = CONNECT_NEEDS[platform];
    const stored = needs.filter((n) => ctx.secret.has(n.name)).length;
    const on = ctx.setting<boolean>(`store.connect.${platform}`, false) === true;
    if (on && stored === needs.length)
      return { state: 'connected', who: 'Store connect on', detail: `${stored}/${needs.length} keys in the keychain` };
    return {
      state: 'skipped',
      who: null,
      detail: `${stored}/${needs.length} keys (${needs.map((n) => n.name).join(', ')}); add them in an app's Store tab`,
    };
  },
  link: null,
  optional: true,
});

/** The built-in rows. Other features append with `registerConnection`. */
export const CONNECTIONS: ConnectionDef[] = [
  {
    id: 'supabase',
    label: 'Supabase',
    description:
      'One personal access token for your account: pick or create each app’s project, see analytics and advisors.',
    check: async (ctx) => {
      const found = ctx.supabaseToken();
      if (!found) {
        if (!ctx.bin('supabase')) {
          const h = hint('supabase');
          return {
            ...cliMissing('the Supabase CLI', h.command, h.docs),
            detail: 'Install the Supabase CLI to sign in with the browser',
          };
        }
        return { state: 'disconnected', who: null, detail: 'Not signed in' };
      }
      const token = found.token;
      try {
        const api = supabaseApi({ token, base: supabaseBase() });
        const [projects, orgs] = await Promise.all([api.projects(), api.organizations()]);
        return {
          state: 'connected',
          who: orgs.map((o) => o.name).join(', ') || 'Supabase account',
          detail: `${projects.length} project${projects.length === 1 ? '' : 's'} · ${found.source === 'cli' ? 'signed in with the Supabase CLI' : 'access token'}`,
        };
      } catch (e) {
        return { state: 'error', who: null, detail: (e as Error).message };
      }
    },
    browserLogin: true,
    // Secondary: "Paste an access token instead".
    token: {
      secret: SUPABASE_TOKEN,
      placeholder: 'sbp_…',
      url: 'https://supabase.com/dashboard/account/tokens',
      verify: async (token) => {
        const projects = await supabaseApi({ token, base: supabaseBase() }).projects();
        return `${projects.length} project${projects.length === 1 ? '' : 's'}`;
      },
    },
  },
  {
    id: 'github',
    label: 'GitHub',
    description: 'Source control: pushes, pull requests and CI through the gh CLI.',
    check: async (ctx) => {
      const b = ctx.bin('gh');
      if (!b)
        return cliMissing(
          'the GitHub CLI',
          process.platform === 'darwin'
            ? 'brew install gh'
            : process.platform === 'win32'
              ? 'winget install GitHub.cli'
              : 'sudo apt install gh',
          'https://cli.github.com',
        );
      return parseGhStatus(await ctx.run(b, ['auth', 'status'], 10_000));
    },
    browserLogin: true,
    // Owner, auto-create repos, branches and the command log live on the Source control screen.
    link: '/settings/source-control',
  },
  {
    id: 'firebase',
    label: 'Firebase',
    description: 'Firebase projects, App Distribution and the emulators, through firebase-tools.',
    check: async (ctx) => {
      const b = ctx.bin('firebase');
      if (!b) {
        const h = hint('firebase');
        return cliMissing('firebase-tools', h.command, h.docs);
      }
      return parseFirebaseLogins(await ctx.run(b, ['login:list'], 15_000));
    },
    browserLogin: true,
  },
  {
    id: 'docker',
    label: 'Docker',
    description: 'Runs the local Supabase stack and Docker Compose backends.',
    check: async (ctx) => {
      const b = ctx.bin('docker');
      const h = hint('docker');
      if (!b) return cliMissing('Docker', h.command, h.docs);
      const d = parseDockerInfo(await ctx.run(b, ['info', '--format', '{{json .}}'], 8000));
      if (d.running) return { state: 'connected', who: `Docker ${d.version}`, detail: 'Daemon running' };
      return {
        state: 'error',
        who: null,
        detail: d.problem,
        fix: {
          label: 'Start Docker',
          command:
            process.platform === 'darwin'
              ? 'open -a Docker'
              : process.platform === 'win32'
                ? 'start "" "Docker Desktop"'
                : 'sudo systemctl start docker',
          docs: h.docs,
        },
      };
    },
  },
  {
    id: 'expo',
    label: 'Expo / EAS',
    description: 'EAS builds and submissions for React Native apps.',
    check: async (ctx) => {
      const b = ctx.bin('eas');
      // `eas login` asks for a username and password in the terminal: no browser sign-in, so it's optional.
      if (!b) return { state: 'skipped', who: null, detail: 'eas-cli not installed' };
      const s = parseEasWhoami(await ctx.run(b, ['whoami'], 15_000));
      return s.state === 'connected' ? s : { state: 'skipped', who: null, detail: 'Not signed in' };
    },
    login: 'eas login',
    optional: true,
  },
  {
    id: 'codemagic',
    label: 'Codemagic',
    description: 'Cloud builds for Flutter apps. The API token stays in the keychain.',
    check: async (ctx) =>
      ctx.secret.has('CODEMAGIC_API_TOKEN')
        ? { state: 'connected', who: 'API token saved', detail: null }
        : { state: 'skipped', who: null, detail: 'No API token' },
    optional: true,
    token: { secret: 'CODEMAGIC_API_TOKEN', placeholder: 'Codemagic API token', url: 'https://codemagic.io/teams' },
  },
  storeRow('apple'),
  storeRow('google'),
];

/** Adds (or replaces) a row: for features built elsewhere, such as a GitHub source-control screen. */
export function registerConnection(def: ConnectionDef): void {
  const i = CONNECTIONS.findIndex((c) => c.id === def.id);
  if (i >= 0) CONNECTIONS[i] = { ...CONNECTIONS[i], ...def };
  else CONNECTIONS.push(def);
}

const withTimeout = <T>(p: Promise<T>, ms: number, fallback: T) =>
  Promise.race([p, new Promise<T>((r) => setTimeout(() => r(fallback), ms))]);

/** The context a connection check runs with (also used by ./analyticsapi for the data source rows). */
export function connectionCtx(engine: Engine): ConnectionCtx {
  return {
    bin: (n) => engine.resolveBin(n),
    run: (b, args, timeoutMs) => run(b, args, { timeoutMs }),
    secret: secretStore(engine),
    setting: (k, f) => engine.store.getSetting(k, f),
    supabaseToken: () => supabaseToken(engine),
  };
}

/** One row's status by id, with the same timeout and error handling as the Connections screen. */
export async function checkConnection(id: string, ctx: ConnectionCtx): Promise<ConnectionStatus | null> {
  const d = CONNECTIONS.find((c) => c.id === id);
  if (!d) return null;
  try {
    return await withTimeout(d.check(ctx), 20_000, {
      state: 'error',
      who: null,
      detail: 'The check did not answer in time',
    });
  } catch (e) {
    return { state: 'error', who: null, detail: (e as Error).message };
  }
}

export function connectionsRouters(engine: Engine) {
  const sec = secretStore(engine);
  const ctx = connectionCtx(engine);
  const logins = loginRunner({ resolveBin: (n) => engine.resolveBin(n) });
  const view = async (d: ConnectionDef) => {
    let status: ConnectionStatus;
    try {
      status = await withTimeout(d.check(ctx), 20_000, {
        state: 'error',
        who: null,
        detail: 'The check did not answer in time',
      });
    } catch (e) {
      status = { state: 'error', who: null, detail: (e as Error).message };
    }
    return {
      id: d.id,
      label: d.label,
      description: d.description,
      ...status,
      fix: status.fix ?? null,
      token: d.token ? { placeholder: d.token.placeholder, url: d.token.url, saved: sec.has(d.token.secret) } : null,
      link: d.link ?? null,
      login: d.login ?? null,
      browserLogin: !!d.browserLogin,
      optional: !!d.optional,
    };
  };
  const def = (id: string) => {
    const d = CONNECTIONS.find((c) => c.id === id);
    if (!d) throw new TRPCError({ code: 'NOT_FOUND', message: 'Unknown connection' });
    return d;
  };
  return {
    connections: t.router({
      list: t.procedure.query(() => Promise.all(CONNECTIONS.map(view))),
      check: t.procedure.input(z.object({ id: z.string() })).query(({ input }) => view(def(input.id))),
      /** Saves a token row's token in the keychain, after its own check when it has one. */
      setToken: t.procedure
        .input(z.object({ id: z.string(), token: z.string().trim().min(8) }))
        .mutation(async ({ input }) => {
          const d = def(input.id);
          if (!d.token)
            throw new TRPCError({ code: 'BAD_REQUEST', message: `${d.label} doesn't connect with a token` });
          let who: string | null = null;
          try {
            who = (await d.token.verify?.(input.token)) ?? null;
          } catch (e) {
            throw new TRPCError({ code: 'BAD_REQUEST', message: (e as Error).message });
          }
          sec.set(d.token.secret, input.token);
          return { who };
        }),
      /** Browser sign-in through the tool's CLI: start it, follow it, type back a code, cancel. */
      login: t.router({
        start: t.procedure.input(z.object({ id: z.string() })).mutation(({ input }) => {
          try {
            return logins.start(input.id);
          } catch (e) {
            throw new TRPCError({ code: 'PRECONDITION_FAILED', message: (e as Error).message });
          }
        }),
        state: t.procedure.input(z.object({ id: z.string() })).query(({ input }) => logins.view(input.id)),
        code: t.procedure
          .input(z.object({ id: z.string(), code: z.string().trim().min(1).max(64) }))
          .mutation(({ input }) => {
            logins.code(input.id, input.code);
            return true;
          }),
        cancel: t.procedure.input(z.object({ id: z.string() })).mutation(({ input }) => {
          logins.cancel(input.id);
          return true;
        }),
      }),
      /** Opens a sign-in page in the browser (https only). Tests set SHIPWRIGHT_NO_BROWSER. */
      openUrl: t.procedure
        .input(z.object({ url: z.string().url().startsWith('https://') }))
        .mutation(async ({ input }) => {
          if (process.env.SHIPWRIGHT_NO_BROWSER) return false;
          const { shell } = await import('electron');
          await shell.openExternal(input.url);
          return true;
        }),
      clearToken: t.procedure.input(z.object({ id: z.string() })).mutation(({ input }) => {
        const d = def(input.id);
        if (d.token) sec.delete(d.token.secret);
        return true;
      }),
    }),
  };
}
