/**
 * Router for the "Free & local" group (Settings › Providers and Settings › Harnesses): the free-provider
 * catalogue (packages/router/src/free.ts) with each provider's account, today's usage against its limits, its
 * data-use note, local detection and a Test button. Merged into ./api.
 *
 * - Keys go to the OS keychain only (packages/secrets); the account row keeps the keychain name, never the value.
 * - Local servers are probed on localhost only (GET /api/tags or /v1/models), when this page asks.
 * - Test sends one request of at most 10 output tokens, only when clicked, and counts it toward today's usage.
 *   A 404/410 means the model was retired: it is remembered (the router skips it) and the provider's live
 *   GET /v1/models list comes back so the card can offer another. Key values never reach a message or a log.
 */
import {
  chatModelIds,
  chosenFreeModelOf,
  costUsd,
  detectLocal,
  explainTestFailure,
  FREE_CATALOGUE_VERSION,
  FREE_PROVIDERS,
  type FreeProvider,
  freeAccountId,
  freeBaseUrl,
  freeModelsFor,
  freeProvider,
  freeUseFor,
  isLightRole,
  type LocalDetection,
  model,
  modelsOf,
  modelsRequest,
  redactKeys,
  retiredModelsOf,
  SAVING_REFERENCE,
  setChosenFreeModel,
  setDetectedModels,
  setFreeBaseUrl,
  setRetiredModels,
  testRequest,
} from '@shipwright/router';
import type { Account } from '@shipwright/shared';
import { TRPCError } from '@trpc/server';
import { z } from 'zod';
import type { Engine } from './engine';
import { t } from './trpc';

const DETECT_TTL_MS = 60_000;

export interface FreeProviderView {
  id: string;
  label: string;
  kind: FreeProvider['kind'];
  vendor: string;
  baseUrl: string;
  docs: string;
  keyPage: string | null;
  keyName: string | null;
  extras: { name: string; label: string; stored: boolean }[];
  keyStored: boolean;
  limits: FreeProvider['limits'];
  dataUse: string;
  dataWarning: boolean;
  card: boolean;
  sources: FreeProvider['sources'];
  account: { id: string; health: Account['health']; coolingUntil: string | null } | null;
  usage: { requests: number; tokens: number };
  detected: LocalDetection | null;
  models: { id: string; label: string; context: number; tools: boolean; agentic: boolean; tier: number }[];
  /** Cloud: the model picked from the provider's live list (first choice), and models the provider retired. */
  chosenModel: string | null;
  retired: string[];
}

export interface FreeTestResult {
  ok: boolean;
  status: number;
  ms: number;
  text: string;
  /** The model the request asked for. */
  model?: string;
  /** The model is gone: pick another from `models`. */
  retired?: boolean;
  /** Chat models the provider lists right now (GET /v1/models), when the test failed on the model. */
  models?: string[];
}

export interface FreeOverview {
  version: string;
  policy: { enabled: boolean; roles: Record<string, boolean> };
  roles: { role: string; label: string; light: boolean; use: 'prefer' | 'overflow' | 'never'; own: boolean | null }[];
  providers: FreeProviderView[];
  saved: { usd: number; sessions: number; days: number };
}

export function freeRouters(engine: Engine) {
  const { store, router, secrets } = engine;

  // Moved local servers and the models found last time (no network at start).
  const applySaved = () => {
    for (const p of FREE_PROVIDERS.filter((x) => x.kind === 'local')) {
      try {
        setFreeBaseUrl(p.id, store.getSetting<string | null>(`free.${p.id}.baseUrl`, null));
      } catch {
        /* a bad stored URL is ignored (localhost only) */
      }
      setDetectedModels(p.id, store.getSetting<string[]>(`free.detected.${p.id}`, []));
    }
    for (const p of FREE_PROVIDERS.filter((x) => x.kind !== 'local')) {
      setRetiredModels(p.id, store.getSetting<string[]>(`free.retired.${p.id}`, []));
      setChosenFreeModel(p.id, store.getSetting<string | null>(`free.model.${p.id}`, null));
    }
  };
  applySaved();

  let lastDetect: { at: number; results: LocalDetection[] } | null = null;
  const detectAll = async (fresh: boolean): Promise<LocalDetection[]> => {
    if (!fresh && lastDetect && Date.now() - lastDetect.at < DETECT_TTL_MS) return lastDetect.results;
    const results = await Promise.all(
      FREE_PROVIDERS.filter((p) => p.kind === 'local').map((p) => detectLocal(p, (u, i) => fetch(u, i))),
    );
    for (const r of results)
      if (r.running) {
        setDetectedModels(r.id, r.models);
        store.setSetting(`free.detected.${r.id}`, r.models);
      }
    lastDetect = { at: Date.now(), results };
    return results;
  };

  const keyNameOf = (p: FreeProvider, a?: Account) => (p.auth.type === 'key' ? (a?.keyName ?? p.auth.keyName) : null);

  const savings = (days = 30) => {
    const since = new Date(Date.now() - days * 86_400_000).toISOString();
    const ids = new Set(router.freeAccounts().map((a) => a.id));
    let usd = 0;
    let n = 0;
    for (const s of store.sessions({ limit: 5000 })) {
      if (!ids.has(s.accountId) || s.startedAt < since) continue;
      let tier = 2;
      try {
        tier = model(s.model).tier;
      } catch {
        /* unknown model: priced as tier 2 */
      }
      usd += costUsd(SAVING_REFERENCE[tier] ?? 'haiku', {
        input: s.freshTokens,
        output: s.outputTokens,
        cacheRead: s.cacheReadTokens,
        cacheWrite: 0,
      });
      n++;
    }
    return { usd: Math.round(usd * 100) / 100, sessions: n, days };
  };

  const overview = async (fresh: boolean): Promise<FreeOverview> => {
    const detected = await detectAll(fresh);
    const accounts = router.freeAccounts();
    const usage = router.freeUsageToday();
    const policy = router.freePolicy();
    return {
      version: FREE_CATALOGUE_VERSION,
      policy,
      roles: store.roles().map((r) => ({
        role: r.role,
        label: r.label,
        light: isLightRole(r.role),
        use: freeUseFor(r.role, policy),
        own: policy.roles[r.role] ?? null,
      })),
      providers: FREE_PROVIDERS.map((p) => {
        const a = accounts.find((x) => x.plan === p.id);
        const keyName = keyNameOf(p, a);
        const extras =
          p.auth.type === 'key' ? (p.auth.extra ?? []).map((e) => ({ ...e, stored: secrets.has(e.name) })) : [];
        return {
          id: p.id,
          label: p.label,
          kind: p.kind,
          vendor: p.vendor,
          baseUrl: freeBaseUrl(p),
          docs: p.docs,
          keyPage: p.auth.type === 'key' ? p.auth.keyPage : null,
          keyName,
          extras,
          keyStored: keyName ? safeHas(keyName) : false,
          limits: p.limits,
          dataUse: p.dataUse,
          dataWarning: p.dataWarning,
          card: p.card,
          sources: p.sources,
          account: a ? { id: a.id, health: a.health, coolingUntil: a.coolingUntil } : null,
          usage: a
            ? { requests: usage[a.id]?.requests ?? 0, tokens: usage[a.id]?.tokens ?? 0 }
            : { requests: 0, tokens: 0 },
          detected: detected.find((d) => d.id === p.id) ?? null,
          models: modelsOf(p).map((m) => ({
            id: m.id,
            label: m.label,
            context: m.context,
            tools: m.tools,
            agentic: m.agentic,
            tier: m.tier,
          })),
          chosenModel: p.kind === 'local' ? null : chosenFreeModelOf(p.id),
          retired: p.kind === 'local' ? [] : retiredModelsOf(p.id),
        };
      }),
      saved: savings(),
    };
  };

  function safeHas(name: string): boolean {
    try {
      return secrets.has(name);
    } catch {
      return false;
    }
  }

  const upsert = (p: FreeProvider, keyName: string | null) => {
    const id = freeAccountId(p.id);
    const prev = store.account(id);
    store.upsertAccount(
      router.account({
        id,
        kind: p.kind === 'local' ? 'free_local' : 'free_key',
        label: p.label,
        plan: p.id,
        keyName,
        // One at a time: free tiers count requests per minute, and a local server has one GPU.
        slotsMax: prev?.slotsMax ?? 1,
        health: prev?.health === 'paused' ? 'paused' : 'healthy',
      }),
    );
    return id;
  };

  /** Key values for one request, read from the keychain (never logged or returned). */
  const keyValues = (p: FreeProvider, a?: Account): Record<string, string> => {
    if (p.auth.type !== 'key') return {};
    const map: Record<string, string> = { [p.auth.keyName]: a?.keyName ?? p.auth.keyName };
    for (const e of p.auth.extra ?? []) map[e.name] = e.name;
    try {
      return secrets.inject(map);
    } catch {
      return {};
    }
  };

  /** The provider's chat models right now (GET /v1/models); empty when it has no list or the call fails. */
  const liveModels = async (p: FreeProvider, vals: Record<string, string>): Promise<string[]> => {
    if (p.kind === 'local') return [];
    try {
      const req = modelsRequest(p, vals);
      const r = await fetch(req.url, { ...req.init, signal: AbortSignal.timeout(15_000) });
      if (!r.ok) return [];
      return chatModelIds(await r.json().catch(() => null)).slice(0, 200);
    } catch {
      return [];
    }
  };

  const need = (id: string): FreeProvider => {
    const p = freeProvider(id);
    if (!p) throw new TRPCError({ code: 'NOT_FOUND', message: `Unknown free provider ${id}` });
    return p;
  };

  return {
    free: t.router({
      overview: t.procedure
        .input(z.object({ fresh: z.boolean().default(false) }).default({ fresh: false }))
        .query(({ input }) => overview(input.fresh)),

      /** Paste a key: it goes to the OS keychain, the account keeps only its name. */
      connect: t.procedure
        .input(
          z.object({
            id: z.string(),
            key: z.string().max(4096).optional(),
            extras: z.record(z.string(), z.string().max(512)).default({}),
          }),
        )
        .mutation(async ({ input }) => {
          const p = need(input.id);
          if (p.auth.type === 'none') {
            const d = (await detectAll(true)).find((x) => x.id === p.id);
            if (!d?.running)
              throw new TRPCError({
                code: 'PRECONDITION_FAILED',
                message: `${p.label} is not running on this machine`,
              });
            return { accountId: upsert(p, null) };
          }
          const key = input.key?.trim() ?? '';
          if (!key && !secrets.has(p.auth.keyName))
            throw new TRPCError({ code: 'BAD_REQUEST', message: 'Paste the API key first' });
          for (const e of p.auth.extra ?? []) {
            const v = input.extras[e.name]?.trim();
            if (v) secrets.set(e.name, v);
            else if (!secrets.has(e.name))
              throw new TRPCError({ code: 'BAD_REQUEST', message: `${e.label} is needed for ${p.label}` });
          }
          if (key) secrets.set(p.auth.keyName, key);
          return { accountId: upsert(p, p.auth.keyName) };
        }),

      /** Removes the account and, for cloud tiers, the key from the keychain. */
      disconnect: t.procedure.input(z.object({ id: z.string() })).mutation(({ input }) => {
        const p = need(input.id);
        const a = store.account(freeAccountId(p.id));
        if (a) store.removeAccount(a.id);
        if (p.auth.type === 'key') {
          secrets.delete(a?.keyName ?? p.auth.keyName);
          for (const e of p.auth.extra ?? []) secrets.delete(e.name);
        }
        return { ok: true };
      }),

      detect: t.procedure.mutation(() => detectAll(true)),

      /** Local servers on another port (localhost only). */
      setBaseUrl: t.procedure.input(z.object({ id: z.string(), url: z.string().nullable() })).mutation(({ input }) => {
        const p = need(input.id);
        if (p.kind !== 'local') throw new TRPCError({ code: 'BAD_REQUEST', message: 'Only local servers move' });
        try {
          setFreeBaseUrl(p.id, input.url);
        } catch (e) {
          throw new TRPCError({ code: 'BAD_REQUEST', message: (e as Error).message });
        }
        store.setSetting(`free.${p.id}.baseUrl`, input.url);
        lastDetect = null;
        return { baseUrl: freeBaseUrl(p) };
      }),

      /** Cloud: use this model first (picked from the provider's live list after one retired); null = catalogue. */
      setModel: t.procedure
        .input(z.object({ id: z.string(), model: z.string().max(200).nullable() }))
        .mutation(({ input }) => {
          const p = need(input.id);
          if (p.kind === 'local') throw new TRPCError({ code: 'BAD_REQUEST', message: 'Local servers list their own' });
          const m = input.model?.trim() || null;
          setChosenFreeModel(p.id, m);
          store.setSetting(`free.model.${p.id}`, m);
          if (m && retiredModelsOf(p.id).includes(m)) {
            const left = retiredModelsOf(p.id).filter((x) => x !== m);
            setRetiredModels(p.id, left);
            store.setSetting(`free.retired.${p.id}`, left);
          }
          return { model: m };
        }),

      setPolicy: t.procedure
        .input(
          z.object({
            enabled: z.boolean().optional(),
            role: z.object({ id: z.string(), on: z.boolean().nullable() }).optional(),
          }),
        )
        .mutation(({ input }) => router.setFreePolicy(input)),

      /** One tiny request (≤ 10 tokens), only on click. Counts toward today's usage; a 429 cools the account. */
      test: t.procedure.input(z.object({ id: z.string() })).mutation(async ({ input }): Promise<FreeTestResult> => {
        const p = need(input.id);
        const a = store.account(freeAccountId(p.id));
        const first = a ? freeModelsFor(a)[0] : undefined;
        const modelId = first ? first.slice(first.indexOf('/') + 1) : modelsOf(p).find((m) => m.tools)?.id;
        if (!modelId && p.kind !== 'local' && retiredModelsOf(p.id).length) {
          // Every catalogue model retired: say so and offer the live list.
          const models = await liveModels(p, keyValues(p, a));
          return {
            ok: false,
            status: 410,
            ms: 0,
            text: 'Every listed model was retired — pick another',
            retired: true,
            models,
          };
        }
        if (!modelId) return { ok: false, status: 0, ms: 0, text: 'No model to test (start the server and pull one)' };
        let vals: Record<string, string> = {};
        if (p.auth.type === 'key') {
          const map: Record<string, string> = { [p.auth.keyName]: a?.keyName ?? p.auth.keyName };
          for (const e of p.auth.extra ?? []) map[e.name] = e.name;
          try {
            vals = secrets.inject(map);
          } catch {
            return { ok: false, status: 0, ms: 0, text: 'Key not in the keychain: connect first' };
          }
        }
        const req = testRequest(p, modelId, vals);
        if (a) {
          const key = `free.tests.${a.id}.${new Date().toISOString().slice(0, 10)}`;
          store.setSetting(key, store.getSetting<number>(key, 0) + 1);
        }
        const t0 = Date.now();
        try {
          const r = await fetch(req.url, { ...req.init, signal: AbortSignal.timeout(30_000) });
          const ms = Date.now() - t0;
          const body = (await r.json().catch(() => ({}))) as {
            choices?: { message?: { content?: string } }[];
            error?: { message?: string } | string;
          };
          if (a && r.status === 429) router.signal(a.id, { kind: 'rate_limited' });
          else if (a && r.status === 401) router.signal(a.id, { kind: 'auth_failed' });
          else if (a && r.ok) router.signal(a.id, { kind: 'success' });
          if (r.ok)
            return {
              ok: true,
              status: r.status,
              ms,
              model: modelId,
              text: `${modelId}: “${redactKeys((body.choices?.[0]?.message?.content ?? '').trim().slice(0, 60), vals)}”`,
            };
          const why = explainTestFailure(r.status, body, modelId);
          const out: FreeTestResult = {
            ok: false,
            status: r.status,
            ms,
            model: modelId,
            text: redactKeys(why.reason, vals),
          };
          if (why.retired && p.kind !== 'local') {
            // Remember it (the router stops picking it), forget it as the person's pick, and offer the live list.
            const dead = [...new Set([...retiredModelsOf(p.id), modelId])];
            setRetiredModels(p.id, dead);
            store.setSetting(`free.retired.${p.id}`, dead);
            if (chosenFreeModelOf(p.id) === modelId) {
              setChosenFreeModel(p.id, null);
              store.setSetting(`free.model.${p.id}`, null);
            }
            out.retired = true;
            out.models = (await liveModels(p, vals)).filter((m) => !dead.includes(m));
          }
          return out;
        } catch (e) {
          return {
            ok: false,
            status: 0,
            ms: Date.now() - t0,
            text: redactKeys((e as Error).message.slice(0, 160), vals),
          };
        }
      }),
    }),
  };
}
