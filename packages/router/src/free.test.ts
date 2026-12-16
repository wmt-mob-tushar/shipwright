import { mkdtempSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Account, SessionRow } from '@shipwright/shared';
import { Store } from '@shipwright/store';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  chatModelIds,
  chosenFreeModelOf,
  codexOverrides,
  defaultRoles,
  detectLocal,
  errorMessageOf,
  explainTestFailure,
  FREE_PROVIDERS,
  freeAccountId,
  freeCoolUntil,
  freeModelId,
  freeModelInfo,
  freeModelsFor,
  freeProvider,
  freeUsage,
  freeUseFor,
  isLocalUrl,
  limitBlock,
  model,
  modelsOf,
  modelsRequest,
  opencodeConfig,
  parseFreeModelId,
  pick,
  Router,
  redactKeys,
  setChosenFreeModel,
  setDetectedModels,
  setFreeBaseUrl,
  setRetiredModels,
  testRequest,
  validateCatalogue,
} from './index';

const acc = (a: Partial<Account> & Pick<Account, 'id' | 'kind' | 'label'>): Account => ({
  owner: 'you',
  configDir: null,
  keyName: null,
  plan: null,
  health: 'healthy',
  coolingUntil: null,
  reservePct: 0,
  slotsMax: 2,
  monthCapUsd: null,
  ...a,
});
const role = (id: string) => defaultRoles().find((r) => r.role === id)!;
const claude = acc({ id: 'acc_claude', kind: 'claude_login', label: 'Claude Max' });
const groq = acc({ id: freeAccountId('groq'), kind: 'free_key', label: 'Groq', plan: 'groq', keyName: 'GROQ_API_KEY' });
const GROQ_120B = freeModelId('groq', 'openai/gpt-oss-120b');
/** Groq's limits without its 8K-a-minute cap: the daily and minute logic, apart from the agent-size block. */
const groqRoomy = () => {
  const p = freeProvider('groq')!;
  return { ...p, limits: { ...p.limits!, tpm: undefined } };
};
const nvidiaFree = acc({
  id: freeAccountId('nvidia'),
  kind: 'free_key',
  label: 'NVIDIA NIM',
  plan: 'nvidia',
  keyName: 'NVIDIA_API_KEY',
});

describe('free provider catalogue', () => {
  it('is valid: ids, https cloud URLs, localhost-only local servers, limits, sources, data-use notes', () => {
    expect(validateCatalogue()).toEqual([]);
  });

  it('catches bad entries', () => {
    const bad = { ...freeProvider('groq')!, id: 'groq', limits: null, sources: [] };
    const local = { ...freeProvider('ollama')!, id: 'lan', baseUrl: 'http://192.168.1.5:11434/v1' };
    const errs = validateCatalogue([bad, bad, local]);
    expect(errs).toContain('groq: duplicate id');
    expect(errs).toContain('groq: cloud provider must document its limits');
    expect(errs).toContain('groq: no sources');
    expect(errs).toContain('lan: local provider must be on localhost');
  });

  it('marks Cerebras as a trial and Gemini free tier with a data-use warning', () => {
    expect(freeProvider('cerebras')!.kind).toBe('trial');
    expect(freeProvider('gemini')!.dataWarning).toBe(true);
    expect(freeProvider('gemini')!.dataUse).toMatch(/improve/i);
    expect(FREE_PROVIDERS.filter((p) => p.kind === 'local').map((p) => p.id)).toEqual([
      'ollama',
      'lmstudio',
      'llamacpp',
      'vllm',
    ]);
  });

  it('resolves free model ids to zero-priced OpenCode models', () => {
    expect(parseFreeModelId(GROQ_120B)).toEqual({ provider: 'groq', model: 'openai/gpt-oss-120b' });
    expect(parseFreeModelId('free:groq')).toBeNull();
    const m = model(GROQ_120B);
    expect(m.provider).toBe('opencode');
    expect(m.cliAlias).toBe('sw-groq/openai/gpt-oss-120b');
    expect(m.price).toEqual({ input: 0, output: 0, cacheRead: 0 });
    expect(freeModelInfo('free:nope/x')).toBeUndefined();
    // Local models resolve from any name (what the server reports).
    expect(model('free:ollama/qwen3-coder:30b').label).toContain('local');
  });

  it('only offers tool-calling models, agentic ones first; trials offer none', () => {
    const ids = freeModelsFor(groq);
    expect(ids[0]).toBe(GROQ_120B);
    expect(ids.every((id) => freeModelInfo(id))).toBe(true);
    expect(freeModelsFor({ kind: 'free_key', plan: 'cerebras' })).toEqual([]);
    setDetectedModels('ollama', ['qwen3-coder:30b', 'nomic-embed-text']);
    expect(freeModelsFor({ kind: 'free_local', plan: 'ollama' })).toEqual(['free:ollama/qwen3-coder:30b']);
    setDetectedModels('ollama', []);
  });
});

describe('free policy', () => {
  const on = { enabled: true, roles: {} };
  it('light roles prefer free models; build roles never unless opted in, then overflow only', () => {
    expect(freeUseFor('triage', { enabled: false, roles: {} })).toBe('never');
    expect(freeUseFor('triage', on)).toBe('prefer');
    expect(freeUseFor('scout-sort', on)).toBe('prefer');
    expect(freeUseFor('analyst-b', on)).toBe('prefer');
    for (const r of ['mobile-dev', 'reviewer', 'architect', 'backend-dev']) expect(freeUseFor(r, on)).toBe('never');
    expect(freeUseFor('mobile-dev', { enabled: true, roles: { 'mobile-dev': true } })).toBe('overflow');
    expect(freeUseFor('triage', { enabled: true, roles: { triage: false } })).toBe('never');
  });

  it('pick puts a free model first for a light role', () => {
    const d = pick({
      role: role('triage'),
      task: 't',
      appId: null,
      accounts: [claude, groq],
      usage: [],
      running: {},
      providersByRole: {},
      warm: {},
      free: { models: freeModelsFor(groq), use: 'prefer', blocked: {} },
    });
    expect(d.picked?.accountId).toBe(groq.id);
    // Triage wants tier 1: the smaller free model that calls tools fits it best.
    expect(d.picked?.model).toBe('free:groq/qwen/qwen3.8-27b');
    expect(d.reasons.some((r) => r.factor === 'free')).toBe(true);
  });

  it('pick never routes a build role to free models without opt-in, and only as overflow with it', () => {
    const base = {
      role: role('mobile-dev'),
      task: 't',
      appId: null,
      accounts: [claude, groq],
      usage: [],
      running: {},
      providersByRole: {},
      warm: {},
    };
    expect(pick(base).picked?.accountId).toBe(claude.id);
    const opted = { ...base, free: { models: freeModelsFor(groq), use: 'overflow' as const, blocked: {} } };
    expect(pick(opted).picked?.accountId).toBe(claude.id);
    // Claude cooling: the free tier takes the overflow.
    const cooling = {
      ...claude,
      health: 'cooling' as const,
      coolingUntil: new Date(Date.now() + 600_000).toISOString(),
    };
    const d = pick({ ...opted, accounts: [cooling, groq] });
    expect(d.picked?.accountId).toBe(groq.id);
    expect(d.reasons.find((r) => r.factor === 'free')?.text).toMatch(/Overflow/);
  });

  it('never pairs a free account with non-free models or an OpenCode login with free models', () => {
    const oc = acc({ id: 'acc_oc', kind: 'opencode_login', label: 'OpenCode' });
    const d = pick({
      role: { ...role('triage'), models: ['opencode-default'], fallback: null, floor: 1 },
      task: 't',
      appId: null,
      accounts: [oc, groq],
      usage: [],
      running: {},
      providersByRole: {},
      warm: {},
      free: { models: [GROQ_120B], use: 'prefer', blocked: {} },
    });
    const pairs = [d.picked, ...d.runnersUp].map((c) => `${c?.accountId}|${c?.model}`);
    expect(pairs).toContain(`${groq.id}|${GROQ_120B}`);
    expect(pairs).toContain('acc_oc|opencode-default');
    expect(pairs).not.toContain(`acc_oc|${GROQ_120B}`);
    expect(pairs).not.toContain(`${groq.id}|opencode-default`);
  });

  it('a free tier that allows fewer tokens a minute than one agent request is never picked for agents', () => {
    expect(limitBlock(freeProvider('groq')!, undefined)).toMatch(/allows 8K tokens a minute/);
    expect(limitBlock(freeProvider('nvidia')!, undefined)).toBeNull();
  });

  it('a free account at its daily limit is blocked and the plan login takes the work', () => {
    const p = groqRoomy();
    const why = limitBlock(p, { requests: 1000, tokens: 0, lastMinute: 0 });
    expect(why).toMatch(/daily limit/);
    const d = pick({
      role: role('triage'),
      task: 't',
      appId: null,
      accounts: [claude, groq],
      usage: [],
      running: {},
      providersByRole: {},
      warm: {},
      free: { models: freeModelsFor(groq), use: 'prefer', blocked: { [groq.id]: why! } },
    });
    expect(d.picked?.accountId).toBe(claude.id);
  });

  it('counts requests per UTC day from sessions and limits by tokens and minute too', () => {
    const now = Date.parse('2026-12-10T12:00:00Z');
    const s = (accountId: string, at: string, turns: number, tokens: number) =>
      ({
        accountId,
        startedAt: at,
        lastEventAt: at,
        turns,
        freshTokens: tokens,
        outputTokens: 0,
        cacheReadTokens: 0,
      }) as Pick<
        SessionRow,
        'accountId' | 'startedAt' | 'lastEventAt' | 'turns' | 'freshTokens' | 'outputTokens' | 'cacheReadTokens'
      >;
    const u = freeUsage(
      [
        s(groq.id, '2026-12-10T11:59:30Z', 3, 100),
        s(groq.id, '2026-12-10T08:00:00Z', 0, 50),
        s(groq.id, '2026-12-09T23:00:00Z', 9, 999),
        s('other', '2026-12-10T11:00:00Z', 5, 5),
      ],
      [groq.id],
      now,
      { [groq.id]: 2 },
    );
    expect(u[groq.id]).toEqual({ requests: 6, tokens: 150, lastMinute: 1 });
    const p = groqRoomy();
    expect(limitBlock(p, { requests: 1, tokens: 200_000, lastMinute: 0 })).toMatch(/token/);
    expect(limitBlock(p, { requests: 1, tokens: 1, lastMinute: 30 })).toMatch(/minute/);
    expect(limitBlock(p, { requests: 1, tokens: 1, lastMinute: 1 })).toBeNull();
  });

  it('429 cools for a minute, or until the daily reset when the day is nearly used', () => {
    const now = Date.parse('2026-12-10T12:00:00Z');
    const gem = freeProvider('openrouter')!;
    expect(freeCoolUntil(gem, { requests: 3, tokens: 0, lastMinute: 3 }, now)).toBe('2026-12-10T12:01:00.000Z');
    expect(freeCoolUntil(gem, { requests: 48, tokens: 0, lastMinute: 0 }, now)).toBe('2026-12-11T00:00:00.000Z');
  });
});

describe('Router with free providers', () => {
  const home = mkdtempSync(join(tmpdir(), 'sw-free-'));
  const store = new Store(join(home, 'db.sqlite'));
  const router = new Router(store, home);
  store.upsertAccount(claude);
  store.upsertAccount(nvidiaFree);
  router.ensureDefaults();

  it('is off until "Use free providers" is on; then light roles go free, build roles stay on the plan', () => {
    expect(router.preview({ role: 'triage', task: 't', appId: null }).picked?.accountId).toBe(claude.id);
    router.setFreePolicy({ enabled: true });
    expect(router.preview({ role: 'triage', task: 't', appId: null }).picked?.accountId).toBe(nvidiaFree.id);
    expect(router.preview({ role: 'mobile-dev', task: 't', appId: null }).picked?.accountId).toBe(claude.id);
    router.setFreePolicy({ role: { id: 'triage', on: false } });
    expect(router.preview({ role: 'triage', task: 't', appId: null }).picked?.accountId).toBe(claude.id);
    router.setFreePolicy({ role: { id: 'triage', on: null } });
    expect(router.freePolicy().roles).toEqual({});
  });

  it('free accounts never make OpenCode an assignable provider', () => {
    expect(router.usableProviders()).toEqual(['claude']);
  });

  it('a 429 from a free tier cools the account with the provider reset', () => {
    router.signal(nvidiaFree.id, { kind: 'rate_limited' });
    const a = store.account(nvidiaFree.id)!;
    expect(a.health).toBe('cooling');
    const ms = Date.parse(a.coolingUntil!) - Date.now();
    expect(ms).toBeGreaterThan(50_000);
    expect(ms).toBeLessThan(70_000);
    expect(router.preview({ role: 'triage', task: 't', appId: null }).picked?.accountId).toBe(claude.id);
  });
});

describe('running free models', () => {
  it('builds an OpenCode provider config with no secret in it, key via env from the keychain', () => {
    const { config, secretEnv } = opencodeConfig(GROQ_120B);
    const text = JSON.stringify(config);
    expect(text).toContain('"baseURL":"https://api.groq.com/openai/v1"');
    expect(text).toContain('{env:SHIPWRIGHT_FREE_API_KEY}');
    expect(text).toContain('"sw-groq"');
    expect(text).toContain('@ai-sdk/openai-compatible');
    expect(secretEnv).toEqual({ SHIPWRIGHT_FREE_API_KEY: 'GROQ_API_KEY' });
    const cf = opencodeConfig(freeModelId('cloudflare', '@cf/openai/gpt-oss-120b'));
    expect(JSON.stringify(cf.config)).toContain('accounts/{env:CLOUDFLARE_ACCOUNT_ID}/ai/v1');
    expect(cf.secretEnv).toEqual({
      SHIPWRIGHT_FREE_API_KEY: 'CLOUDFLARE_API_KEY',
      CLOUDFLARE_ACCOUNT_ID: 'CLOUDFLARE_ACCOUNT_ID',
    });
    const local = opencodeConfig(freeModelId('lmstudio', 'qwen3-coder-30b'));
    expect(local.secretEnv).toEqual({});
    expect(JSON.stringify(local.config)).not.toContain('apiKey');
  });

  it('builds Codex overrides only for providers with the Responses API', () => {
    const o = codexOverrides('groq', 'openai/gpt-oss-120b');
    expect(o).toContain('model_providers.sw_groq.wire_api="responses"');
    expect(o).toContain('model_providers.sw_groq.env_key="SHIPWRIGHT_FREE_API_KEY"');
    expect(o).toContain('model_provider="sw_groq"');
    expect(() => codexOverrides('gemini', 'gemini-3.8-flash')).toThrow(/Responses API/);
    expect(codexOverrides('ollama', 'gpt-oss:20b').some((x) => x.includes('env_key'))).toBe(false);
  });

  it('the Test request asks for at most 10 tokens and fills the key from the keychain value', () => {
    const r = testRequest(freeProvider('cloudflare')!, '@cf/openai/gpt-oss-120b', {
      CLOUDFLARE_API_KEY: 'tok',
      CLOUDFLARE_ACCOUNT_ID: 'abc123',
    });
    expect(r.url).toBe('https://api.cloudflare.com/client/v4/accounts/abc123/ai/v1/chat/completions');
    expect(r.init.headers.authorization).toBe('Bearer tok');
    expect(JSON.parse(r.init.body).max_tokens).toBeLessThanOrEqual(10);
  });
});

describe('local detection', () => {
  let server: Server;
  let port = 0;
  const hits: string[] = [];
  beforeAll(async () => {
    server = createServer((req, res) => {
      hits.push(req.url ?? '');
      res.setHeader('content-type', 'application/json');
      if (req.url === '/api/tags')
        res.end(JSON.stringify({ models: [{ name: 'qwen3-coder:30b' }, { name: 'llama3.2:3b' }] }));
      else if (req.url === '/v1/models') res.end(JSON.stringify({ data: [{ id: 'openai/gpt-oss-20b' }] }));
      else {
        res.statusCode = 404;
        res.end('{}');
      }
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    port = (server.address() as AddressInfo).port;
  });
  afterAll(() => {
    server.close();
    setFreeBaseUrl('ollama', null);
    setFreeBaseUrl('lmstudio', null);
  });

  it('finds Ollama models through /api/tags and OpenAI-style servers through /v1/models', async () => {
    setFreeBaseUrl('ollama', `http://127.0.0.1:${port}/v1`);
    const o = await detectLocal(freeProvider('ollama')!, fetch);
    expect(o).toMatchObject({ running: true, models: ['qwen3-coder:30b', 'llama3.2:3b'], error: null });
    setFreeBaseUrl('lmstudio', `http://localhost:${port}/v1`);
    const l = await detectLocal(freeProvider('lmstudio')!, fetch);
    expect(l).toMatchObject({ running: true, models: ['openai/gpt-oss-20b'] });
    expect(hits).toEqual(['/api/tags', '/v1/models']);
  });

  it('reports a stopped server as not running', async () => {
    const r = await detectLocal(freeProvider('vllm')!, async () => {
      throw new TypeError('fetch failed');
    });
    expect(r).toMatchObject({ running: false, error: 'not running' });
  });

  it('probes localhost only', async () => {
    expect(isLocalUrl('http://127.0.0.1:1234/v1')).toBe(true);
    expect(isLocalUrl('http://localhost:8080')).toBe(true);
    expect(isLocalUrl('http://10.0.0.2:8080')).toBe(false);
    expect(isLocalUrl('https://api.groq.com/openai/v1')).toBe(false);
    expect(() => setFreeBaseUrl('ollama', 'http://example.com:11434/v1')).toThrow(/this machine/);
    const r = await detectLocal(freeProvider('groq')!, fetch);
    expect(r.error).toBe('not a local provider');
  });
});

describe('retired models and readable Test failures', () => {
  // The body NVIDIA's API returned for a retired id (problem+json), recorded on the catalogue check date.
  const gone = {
    type: 'about:blank',
    title: 'Gone',
    status: 410,
    detail:
      "The model 'openai/gpt-oss-120b' has reached its end of life on 2026-09-03T08:00:00Z and is no longer available.",
  };
  afterAll(() => {
    setRetiredModels('nvidia', []);
    setChosenFreeModel('nvidia', null);
  });

  it('maps 410 / 404 to "model retired — pick another" with the provider\'s own reason', () => {
    const r = explainTestFailure(410, gone, 'openai/gpt-oss-120b');
    expect(r.retired).toBe(true);
    expect(r.reason).toMatch(/^Model retired — pick another/);
    expect(r.reason).toContain('end of life');
    expect(explainTestFailure(404, { error: { message: 'Not found' } }, 'x/y').retired).toBe(true);
    // A 400 that says the model is unknown counts too; a bad key or a limit does not.
    expect(explainTestFailure(400, { error: 'Unknown model: x/y' }, 'x/y').retired).toBe(true);
    expect(explainTestFailure(401, { error: 'Invalid key' }, 'x/y')).toMatchObject({ retired: false });
    expect(explainTestFailure(401, {}, 'x/y').reason).toMatch(/^Key rejected/);
    expect(explainTestFailure(429, {}, 'x/y').reason).toMatch(/^Rate limited/);
    expect(explainTestFailure(503, {}, 'x/y').reason).toMatch(/^Provider error/);
  });

  it('reads OpenAI, problem+json and plain error shapes', () => {
    expect(errorMessageOf({ error: { message: 'a' } })).toBe('a');
    expect(errorMessageOf({ error: 'b' })).toBe('b');
    expect(errorMessageOf(gone)).toContain('end of life');
    expect(errorMessageOf({ message: 'c' })).toBe('c');
    expect(errorMessageOf(null)).toBe('');
  });

  it('never lets a key into a message', () => {
    const key = 'nvapi-abcdefghijklmnop1234';
    expect(redactKeys(`bad key ${key}`, { NVIDIA_API_KEY: key })).toBe('bad key [key]');
    expect(redactKeys('Authorization: Bearer sk-abcdefghijklmnop')).not.toContain('sk-abc');
    expect(redactKeys('nvapi-zzzzzzzzzzzzzzzz leaked')).toBe('[key] leaked');
  });

  it('lists the live chat models from GET /v1/models (mocked) without embeddings or guards', async () => {
    const nv = freeProvider('nvidia')!;
    const req = modelsRequest(nv, { NVIDIA_API_KEY: 'k' });
    expect(req.url).toBe('https://integrate.api.nvidia.com/v1/models');
    expect(req.init.method).toBe('GET');
    expect(req.init.headers.authorization).toBe('Bearer k');
    const fetchMock = async (url: string) => ({
      ok: true,
      status: 200,
      json: async () =>
        url.endsWith('/models')
          ? {
              data: [
                { id: 'moonshotai/kimi-k3.1-pro' },
                { id: 'nvidia/nemotron-3.5-embed-1b' },
                { id: 'nvidia/llama-3.1-nemotron-safety-guard-8b-v3' },
                { id: 'z-ai/glm-5.3-flash' },
                { id: 'snowflake/arctic-embed-l' },
              ],
            }
          : {},
    });
    const r = await fetchMock(req.url);
    expect(chatModelIds(await r.json())).toEqual(['moonshotai/kimi-k3.1-pro', 'z-ai/glm-5.3-flash']);
    expect(chatModelIds({})).toEqual([]);
  });

  it('the router skips retired models and puts the picked one first', () => {
    const nv = freeProvider('nvidia')!;
    const nvAcc = { kind: 'free_key' as const, plan: 'nvidia' };
    const first = modelsOf(nv)[0]!.id;
    setRetiredModels('nvidia', [first]);
    expect(modelsOf(nv).some((m) => m.id === first)).toBe(false);
    expect(freeModelsFor(nvAcc).some((id) => id.endsWith(`/${first}`))).toBe(false);
    // A model picked from the live list that the catalogue does not know yet.
    setChosenFreeModel('nvidia', 'stepfun-ai/step-5-preview');
    expect(chosenFreeModelOf('nvidia')).toBe('stepfun-ai/step-5-preview');
    expect(freeModelsFor(nvAcc)[0]).toBe(freeModelId('nvidia', 'stepfun-ai/step-5-preview'));
    expect(freeModelInfo(freeModelId('nvidia', 'stepfun-ai/step-5-preview'))?.cliAlias).toBe(
      'sw-nvidia/stepfun-ai/step-5-preview',
    );
  });

  it('the NVIDIA catalogue no longer lists the ids that returned 410', () => {
    const ids = freeProvider('nvidia')!.models.map((m) => m.id);
    for (const dead of ['openai/gpt-oss-120b', 'deepseek-ai/deepseek-v4-flash', 'moonshotai/kimi-k3'])
      expect(ids).not.toContain(dead);
    expect(validateCatalogue()).toEqual([]);
  });
});
