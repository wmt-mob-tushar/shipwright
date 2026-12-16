/**
 * Router for Settings › Harnesses (frames IFwLU dark / A0UrZv light): every agent CLI, how it is installed,
 * whether an update exists, and per harness its models, health, routing and import state. Logins themselves
 * stay on `accounts.*` (./api). Merged into ./api.
 */
import { existsSync, readdirSync } from 'node:fs';
import { delimiter, join } from 'node:path';
import { MODELS, ROUTING_ROLES, registerOllamaModel } from '@shipwright/router';
import { HARNESSES, type HarnessId, harness, isFreeKind, lane, providerOf } from '@shipwright/shared';
import { TRPCError } from '@trpc/server';
import { z } from 'zod';
import type { Engine } from './engine';
import {
  compareVersions,
  type Detected,
  fetchLatest,
  harnessDetector,
  installStatus,
  machineDirOf,
  runnable,
  startInstall,
  updateCommand,
} from './harness';
import { t } from './trpc';

const onPath = (name: string) => (process.env.PATH ?? '').split(delimiter).some((d) => d && existsSync(join(d, name)));
const LATEST_TTL_MS = 6 * 3600_000;
const HarnessIdIn = z.enum(HARNESSES.map((h) => h.id) as [HarnessId, ...HarnessId[]]);

/** Counts files with an extension under a folder, two levels deep, stopping at `cap` (read-only). */
function countFiles(dir: string, ext: string, cap = 5000): number {
  let n = 0;
  const walk = (d: string, depth: number) => {
    let names: import('node:fs').Dirent[];
    try {
      names = readdirSync(d, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of names) {
      if (n >= cap) return;
      if (e.isFile() && e.name.endsWith(ext)) n++;
      else if (e.isDirectory() && depth > 0) walk(join(d, e.name), depth - 1);
    }
  };
  walk(dir, 3);
  return n;
}

export function harnessRouters(engine: Engine) {
  const { store, router } = engine;
  const detect = harnessDetector((n) => engine.resolveBin(n), onPath);

  const detected = async (fresh = false): Promise<Detected[]> => {
    const all = await detect(fresh);
    // Pulled Ollama models become routable models (ollama:<name>).
    for (const m of all.find((d) => d.id === 'ollama')?.models ?? []) registerOllamaModel(m);
    return all;
  };

  const latestCache = () =>
    store.getSetting<{ at: number; versions: Record<string, string | null> } | null>('harness.latest', null);

  const rolesUsing = (provider: string) =>
    store
      .roles()
      .filter((r) => r.models.some((m) => MODELS.find((x) => x.id === m)?.provider === provider))
      .map((r) => ({
        role: r.role,
        label: r.label,
        team: r.team,
        models: r.models.filter((m) => MODELS.find((x) => x.id === m)?.provider === provider),
      }));

  return {
    harnesses: t.router({
      /** Every harness with what is installed here; `latest` comes from the 6-hour cache only (no network). */
      list: t.procedure
        .input(z.object({ fresh: z.boolean().default(false) }).default({ fresh: false }))
        .query(async ({ input }) => {
          const all = await detected(input.fresh);
          const accounts = store.accounts();
          const latest = latestCache();
          const fresh = latest && Date.now() - latest.at < LATEST_TTL_MS ? latest.versions : {};
          return HARNESSES.map((h) => {
            const d = all.find((x) => x.id === h.id)!;
            const mine = h.provider
              ? accounts.filter((a) => providerOf(a.kind) === h.provider && lane(a.kind) === 1 && !isFreeKind(a.kind))
              : [];
            const newest = fresh[h.id] ?? null;
            const updateReady = !!(d.version && newest && compareVersions(newest, d.version) > 0);
            const command = d.version ? updateCommand(h, d.installer) : h.install;
            const status = !d.path
              ? 'missing'
              : d.launcherOnly
                ? 'warning'
                : updateReady
                  ? 'update'
                  : !d.onPath
                    ? 'warning'
                    : 'installed';
            return {
              ...h,
              path: d.path,
              realPath: d.realPath,
              version: d.version,
              onPath: d.onPath,
              launcherOnly: d.launcherOnly,
              installer: d.installer,
              models: d.models,
              latest: newest,
              updateReady,
              command,
              canRun: runnable(h, command),
              status: status as 'missing' | 'warning' | 'update' | 'installed',
              accounts: mine.length,
              usedByRoles: h.provider ? rolesUsing(h.provider).length : 0,
            };
          });
        }),
      /** Newest releases from npm / PyPI / GitHub, cached 6 h. Offline or unknown → null, never a guess. */
      latest: t.procedure
        .input(z.object({ force: z.boolean().default(false) }).default({ force: false }))
        .query(async ({ input }) => {
          const c = latestCache();
          if (c && !input.force && Date.now() - c.at < LATEST_TTL_MS) return c.versions;
          const pairs = await Promise.all(HARNESSES.map(async (h) => [h.id, await fetchLatest(h)] as const));
          const versions = Object.fromEntries(pairs) as Record<string, string | null>;
          // Only a check that reached at least one registry is cached; offline keeps the last good answer.
          if (pairs.some(([, v]) => v)) store.setSetting('harness.latest', { at: Date.now(), versions });
          return c && !pairs.some(([, v]) => v) ? c.versions : versions;
        }),
      /** Per-harness data for the Models, Health, Routing and Import tabs and the account token totals. */
      detail: t.procedure.input(z.object({ id: HarnessIdIn })).query(({ input }) => {
        const h = harness(input.id)!;
        const p = h.provider;
        const since = new Date(Date.now() - 30 * 86_400_000).toISOString();
        const accounts = p
          ? store.accounts().filter((a) => providerOf(a.kind) === p && lane(a.kind) === 1 && !isFreeKind(a.kind))
          : [];
        const ids = new Set(accounts.map((a) => a.id));
        const sessions = store.sessions({ limit: 5000 }).filter((s) => ids.has(s.accountId) && s.startedAt >= since);
        const tokens = Object.fromEntries(
          accounts.map((a) => [
            a.id,
            sessions.filter((s) => s.accountId === a.id).reduce((n, s) => n + s.freshTokens + s.cacheReadTokens, 0),
          ]),
        );
        const roles = p ? rolesUsing(p) : [];
        const models = p
          ? MODELS.filter((m) => m.provider === p).map((m) => ({
              ...m,
              roles: roles.filter((r) => r.models.includes(m.id)).map((r) => r.label),
            }))
          : [];
        const sesIds = new Set(sessions.map((s) => s.id));
        const errors = store
          .linesWhere({ kinds: ['error'], limit: 400 })
          .filter((l) => sesIds.has(l.sessionId))
          .slice(0, 8)
          .map((l) => ({ at: l.at, text: l.text.slice(0, 240), sessionId: l.sessionId }));
        const chains = store.chains();
        const routing = ROUTING_ROLES.map((r) => ({
          role: r,
          steps: (chains[r] ?? [])
            .map((s, i) => ({ ...s, position: i + 1, label: store.account(s.accountId)?.label ?? s.accountId }))
            .filter((s) => ids.has(s.accountId)),
          length: (chains[r] ?? []).length,
        }));
        let imports: { source: string; dir: string; files: number }[] = [];
        if (p === 'claude' || p === 'codex') {
          const dirs = new Set([...accounts.map((a) => a.configDir).filter((d): d is string => !!d)]);
          const machine = machineDirOf(p);
          if (machine) dirs.add(machine);
          imports = [...dirs].map((dir) =>
            p === 'claude'
              ? { source: 'Claude Code transcripts', dir, files: countFiles(join(dir, 'projects'), '.jsonl') }
              : { source: 'Codex rollouts', dir, files: countFiles(join(dir, 'sessions'), '.jsonl') },
          );
        }
        return {
          id: h.id,
          tokens,
          roles,
          models,
          health: {
            sessions: sessions.length,
            ended: sessions.filter((s) => s.state === 'ended').length,
            failed: sessions.filter((s) => s.state === 'failed').length,
            waiting: sessions.filter((s) => s.state === 'waiting' || s.state === 'blocked').length,
            accounts: accounts.map((a) => ({
              id: a.id,
              label: a.label,
              health: a.health,
              coolingUntil: a.coolingUntil,
              failures: store.accountFailures(a.id),
            })),
            errors,
          },
          routing,
          toggles: router.toggles(),
          imports,
        };
      }),
      /** Runs the install/update command shown in the dialog, after the person confirmed it there. */
      install: t.procedure
        .input(z.object({ id: HarnessIdIn, command: z.string().min(1) }))
        .mutation(async ({ input }) => {
          const h = harness(input.id)!;
          const d = (await detected()).find((x) => x.id === h.id);
          const allowed = [h.install, d?.version ? updateCommand(h, d.installer) : null].filter(
            (c): c is string => !!c,
          );
          if (!allowed.includes(input.command) || !runnable(h, input.command))
            throw new TRPCError({
              code: 'FORBIDDEN',
              message: 'Shipwright only runs the install command it showed you, and never one that needs root.',
            });
          return startInstall(h.id, input.command);
        }),
      installStatus: t.procedure.input(z.object({ id: HarnessIdIn })).query(async ({ input }) => {
        const r = installStatus(input.id);
        // A finished install re-detects versions on the next list.
        if (r && !r.running) await detected(true);
        return r;
      }),
    }),
  };
}
