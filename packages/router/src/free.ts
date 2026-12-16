/**
 * Free & local providers: a versioned catalogue of model providers that cost nothing (a model server on this
 * machine, or a cloud free tier), plus the policy that keeps them on light work.
 *
 * - Every free model runs through OpenCode as a custom OpenAI-compatible provider (Chat Completions), passed in
 *   `OPENCODE_CONFIG_CONTENT` for that one process: nothing is written to the person's own OpenCode config, and
 *   the API key goes in an env var read from the OS keychain at spawn time. Codex 0.174 only speaks the
 *   Responses API (`wire_api = "chat"` is rejected), so `codexOverrides` exists for the providers that serve
 *   /v1/responses only.
 * - A free model id is `free:<provider>/<model>` (e.g. `free:groq/openai/gpt-oss-120b`). An account of kind
 *   `free_key` (key in the keychain) or `free_local` (a server on localhost) serves one provider, named in its
 *   `plan` field.
 * - Free models never appear in a role's model list. The router adds them at pick time for light roles (triage,
 *   scouts, summaries, store and marketing drafts, analyst B) when "Use free providers" is on, and for any other
 *   role only when the person opts that role in; then they are overflow only (picked when plan logins can't).
 *
 * Limits and terms below were read from each provider's own docs on the date in `sources`; free tiers change
 * often, so the catalogue carries its version and check date and the UI shows them.
 */
import { type Account, type AccountKind, isFreeKind, type ModelInfo, type SessionRow } from '@shipwright/shared';

export { isFreeKind };

export const FREE_CATALOGUE_VERSION = '2026-12-10.3';
export const FREE_PREFIX = 'free:';

export type FreeKind = 'local' | 'free-cloud' | 'trial';

export interface FreeModel {
  /** The provider's own model id (what goes in the request). */
  id: string;
  label: string;
  /** Context window in tokens. */
  context: number;
  /** Native tool (function) calling: required for agent sessions. */
  tools: boolean;
  /** Good enough to drive an agent CLI on coding tasks (tool use over many turns). */
  agentic: boolean;
  /** Router quality tier, 1 (small) … 4 (frontier). Free models are capped at 3. */
  tier: 1 | 2 | 3;
  /**
   * The provider expects the model's reasoning sent back in later turns (`reasoning_content`, interleaved
   * thinking). Off by default: providers such as Groq reject a request that carries it.
   */
  interleaved?: boolean;
}

export interface FreeLimits {
  rpm?: number;
  rpd?: number;
  tpm?: number;
  tpd?: number;
  /** Plain-language summary shown on the card (the numbers above apply to the first model). */
  text: string;
  /** When the daily allowance resets: UTC midnight, or a rolling 24 h window. */
  reset: 'utc-midnight' | 'rolling';
}

export interface FreeProvider {
  id: string;
  label: string;
  kind: FreeKind;
  vendor: string;
  /**
   * OpenAI-compatible base URL (…/v1). `{env:NAME}` is filled from the keychain (Cloudflare's account id).
   * Local providers can be moved with `setFreeBaseUrl`.
   */
  baseUrl: string;
  auth:
    | { type: 'none' }
    | {
        type: 'key';
        /** Keychain entry name (also the env var people know it by). */
        keyName: string;
        /** Where to create a key. */
        keyPage: string;
        /** Other values the provider needs, also kept in the keychain (never in a config file). */
        extra?: { name: string; label: string }[];
      };
  /** Serves POST /v1/responses (needed for Codex). OpenCode only needs /chat/completions. */
  responsesApi: boolean;
  /** Local only: how to find a running server (probed on localhost only, on request). */
  detect?: { path: string; style: 'ollama' | 'openai' };
  limits: FreeLimits | null;
  /** What the provider may do with prompts on this tier. Shown on the card when it matters. */
  dataUse: string;
  /** Show the data-use note as a warning (prompts may be used to improve the provider's products). */
  dataWarning: boolean;
  /** Card needed to start? */
  card: boolean;
  docs: string;
  sources: { url: string; checked: string }[];
  /** Catalogue models; local providers list what the server reports instead. */
  models: FreeModel[];
}

const CHECKED = '2026-12-10';
const src = (...urls: string[]) => urls.map((url) => ({ url, checked: CHECKED }));

export const FREE_PROVIDERS: FreeProvider[] = [
  /* ---------------- local ---------------- */
  {
    id: 'ollama',
    label: 'Ollama',
    kind: 'local',
    vendor: 'Ollama',
    baseUrl: 'http://127.0.0.1:11434/v1',
    auth: { type: 'none' },
    responsesApi: true,
    detect: { path: '/api/tags', style: 'ollama' },
    limits: null,
    dataUse: 'Runs on this machine; prompts never leave it.',
    dataWarning: false,
    card: false,
    docs: 'https://docs.ollama.com/api/openai-compatibility',
    sources: src(
      'https://docs.ollama.com/api/openai-compatibility',
      'https://docs.ollama.com/capabilities/tool-calling',
    ),
    models: [],
  },
  {
    id: 'lmstudio',
    label: 'LM Studio',
    kind: 'local',
    vendor: 'LM Studio',
    baseUrl: 'http://127.0.0.1:1234/v1',
    auth: { type: 'none' },
    responsesApi: true,
    detect: { path: '/v1/models', style: 'openai' },
    limits: null,
    dataUse: 'Runs on this machine; prompts never leave it.',
    dataWarning: false,
    card: false,
    docs: 'https://lmstudio.ai/docs/developer/openai-compat',
    sources: src('https://lmstudio.ai/docs/developer/openai-compat'),
    models: [],
  },
  {
    id: 'llamacpp',
    label: 'llama.cpp server',
    kind: 'local',
    vendor: 'ggml',
    // Current llama-server default port is 9931 (older builds and Docker examples use 8080: "Move" the server).
    baseUrl: 'http://127.0.0.1:9931/v1',
    auth: { type: 'none' },
    responsesApi: true,
    detect: { path: '/v1/models', style: 'openai' },
    limits: null,
    dataUse: 'Runs on this machine; prompts never leave it. Tool calls use the chat template (--jinja, on by default).',
    dataWarning: false,
    card: false,
    docs: 'https://github.com/ggml-org/llama.cpp/tree/master/tools/server',
    sources: src(
      'https://github.com/ggml-org/llama.cpp/blob/master/tools/server/README.md',
      'https://github.com/ggml-org/llama.cpp/blob/master/docs/function-calling.md',
    ),
    models: [],
  },
  {
    id: 'vllm',
    label: 'vLLM',
    kind: 'local',
    vendor: 'vLLM',
    baseUrl: 'http://127.0.0.1:8000/v1',
    auth: { type: 'none' },
    responsesApi: true,
    detect: { path: '/v1/models', style: 'openai' },
    limits: null,
    dataUse: 'Runs on this machine; prompts never leave it. Tool calls need --enable-auto-tool-choice.',
    dataWarning: false,
    card: false,
    docs: 'https://docs.vllm.ai/en/latest/serving/openai_compatible_server.html',
    sources: src(
      'https://docs.vllm.ai/en/latest/serving/openai_compatible_server.html',
      'https://docs.vllm.ai/en/latest/features/tool_calling.html',
    ),
    models: [],
  },
  /* ---------------- free cloud tiers ---------------- */
  {
    id: 'groq',
    label: 'Groq',
    kind: 'free-cloud',
    vendor: 'Groq',
    baseUrl: 'https://api.groq.com/openai/v1',
    auth: { type: 'key', keyName: 'GROQ_API_KEY', keyPage: 'https://console.groq.com/keys' },
    responsesApi: true,
    limits: {
      rpm: 30,
      rpd: 1000,
      tpm: 8000,
      tpd: 200000,
      text: 'Free plan, gpt-oss-120b: 30 req/min · 1,000 req/day · 8K tok/min · 200K tok/day',
      reset: 'rolling',
    },
    dataUse: 'Not stated on the rate-limit and model pages; Groq’s services terms apply.',
    dataWarning: false,
    card: false,
    docs: 'https://console.groq.com/docs/rate-limits',
    sources: src(
      'https://console.groq.com/docs/rate-limits',
      'https://console.groq.com/docs/models',
      'https://console.groq.com/docs/responses-api',
    ),
    models: [
      { id: 'openai/gpt-oss-120b', label: 'gpt-oss-120b', context: 131072, tools: true, agentic: true, tier: 3 },
      { id: 'qwen/qwen3.8-27b', label: 'Qwen 3.8 27B', context: 131072, tools: true, agentic: true, tier: 2 },
      { id: 'openai/gpt-oss-20b', label: 'gpt-oss-20b', context: 131072, tools: true, agentic: false, tier: 2 },
    ],
  },
  {
    id: 'cloudflare',
    label: 'Cloudflare Workers AI',
    kind: 'free-cloud',
    vendor: 'Cloudflare',
    baseUrl: 'https://api.cloudflare.com/client/v4/accounts/{env:CLOUDFLARE_ACCOUNT_ID}/ai/v1',
    auth: {
      type: 'key',
      keyName: 'CLOUDFLARE_API_KEY',
      keyPage: 'https://dash.cloudflare.com/profile/api-tokens',
      extra: [{ name: 'CLOUDFLARE_ACCOUNT_ID', label: 'Account ID' }],
    },
    // /v1/responses only for the GPT-OSS models, so Codex is not offered here.
    responsesApi: false,
    limits: {
      rpm: 300,
      text: 'Workers Free: 10,000 neurons/day (≈ 300K input or 150K output tokens on gpt-oss-120b) · 300 req/min, resets 00:00 UTC',
      reset: 'utc-midnight',
    },
    dataUse: 'Model pages mark gpt-oss-120b and glm-4.7-flash as zero data retention.',
    dataWarning: false,
    card: false,
    docs: 'https://developers.cloudflare.com/workers-ai/platform/pricing/',
    sources: src(
      'https://developers.cloudflare.com/workers-ai/platform/pricing/',
      'https://developers.cloudflare.com/workers-ai/platform/limits/',
      'https://developers.cloudflare.com/workers-ai/configuration/open-ai-compatibility/',
      'https://developers.cloudflare.com/workers-ai/models/gpt-oss-120b/',
    ),
    models: [
      { id: '@cf/openai/gpt-oss-120b', label: 'gpt-oss-120b', context: 128000, tools: true, agentic: true, tier: 3 },
      { id: '@cf/zai-org/glm-4.7-flash', label: 'GLM 4.7 Flash', context: 131072, tools: true, agentic: true, tier: 2 },
      {
        id: '@cf/meta/llama-4-scout-17b-16e-instruct',
        label: 'Llama 4 Scout',
        context: 131000,
        tools: true,
        agentic: false,
        tier: 2,
      },
    ],
  },
  {
    id: 'gemini',
    label: 'Google AI Studio (Gemini API)',
    kind: 'free-cloud',
    vendor: 'Google',
    baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai',
    auth: { type: 'key', keyName: 'GEMINI_API_KEY', keyPage: 'https://aistudio.google.com/apikey' },
    responsesApi: false,
    limits: {
      text: 'Free of charge on Flash and Flash-Lite; per-model limits are shown only in AI Studio for your project',
      reset: 'utc-midnight',
    },
    dataUse:
      'Free tier: Google uses your prompts and responses to improve its products (paid tier: not used). Do not send secrets or code you would not share.',
    dataWarning: true,
    card: false,
    docs: 'https://aistudio.google.com/docs/rate-limits',
    sources: src(
      'https://ai.google.dev/gemini-api/docs/pricing',
      'https://aistudio.google.com/docs/rate-limits',
      'https://aistudio.google.com/docs/openai',
    ),
    models: [
      { id: 'gemini-3.8-flash', label: 'Gemini 3.8 Flash', context: 1048576, tools: true, agentic: true, tier: 3 },
      {
        id: 'gemini-3.5-flash-lite',
        label: 'Gemini 3.5 Flash-Lite',
        context: 1048576,
        tools: true,
        agentic: false,
        tier: 2,
      },
    ],
  },
  {
    id: 'openrouter',
    label: 'OpenRouter (free models)',
    kind: 'free-cloud',
    vendor: 'OpenRouter',
    baseUrl: 'https://openrouter.ai/api/v1',
    auth: { type: 'key', keyName: 'OPENROUTER_API_KEY', keyPage: 'https://openrouter.ai/settings/keys' },
    responsesApi: true,
    limits: {
      rpm: 20,
      rpd: 50,
      text: ':free models: 20 req/min · 50 req/day (1,000/day once $10 of credits were ever bought); the free roster changes',
      reset: 'utc-midnight',
    },
    dataUse:
      'Depends on the upstream provider serving each free model; your OpenRouter privacy settings decide which you reach.',
    dataWarning: true,
    card: false,
    docs: 'https://openrouter.ai/docs/api-reference/limits',
    sources: src('https://openrouter.ai/docs/api-reference/limits', 'https://openrouter.ai/api/v1/models'),
    models: [
      {
        id: 'nvidia/nemotron-3-ultra-550b-a55b:free',
        label: 'Nemotron 3 Ultra (free)',
        context: 1000000,
        tools: true,
        agentic: true,
        tier: 3,
      },
      {
        id: 'google/gemma-4-31b-it:free',
        label: 'Gemma 4 31B (free)',
        context: 262144,
        tools: true,
        agentic: false,
        tier: 2,
      },
    ],
  },
  {
    id: 'nvidia',
    label: 'NVIDIA NIM (build.nvidia.com)',
    kind: 'free-cloud',
    vendor: 'NVIDIA',
    baseUrl: 'https://integrate.api.nvidia.com/v1',
    auth: { type: 'key', keyName: 'NVIDIA_API_KEY', keyPage: 'https://build.nvidia.com/' },
    responsesApi: false,
    limits: {
      rpm: 40,
      rpd: 10000,
      text: 'Free serverless APIs for development: up to 40 req/min · 10,000 req/day (varies by model and load)',
      reset: 'rolling',
    },
    dataUse: 'For prototyping only; production use needs an NVIDIA AI Enterprise license. Data use not stated.',
    dataWarning: false,
    card: false,
    docs: 'https://docs.api.nvidia.com/nim/reference/llm-apis',
    sources: src('https://integrate.api.nvidia.com/v1/models', 'https://build.nvidia.com/explore/discover'),
    // gpt-oss-120b, DeepSeek V4 Flash and Kimi K3 reached end of life on the API (HTTP 410 Gone, e.g. "The model
    // 'openai/gpt-oss-120b' has reached its end of life on 2026-09-03"). These ids are the ones GET /v1/models
    // listed on the check date; Test offers the live list when one retires again.
    models: [
      {
        id: 'nvidia/nemotron-3-ultra-550b-a55b',
        label: 'Nemotron 3 Ultra',
        context: 262144,
        tools: true,
        agentic: true,
        tier: 3,
      },
      { id: 'moonshotai/kimi-k3.1-pro', label: 'Kimi K3.1 Pro', context: 131072, tools: true, agentic: true, tier: 3 },
      { id: 'z-ai/glm-5.3-flash', label: 'GLM 5.3 Flash', context: 131072, tools: true, agentic: true, tier: 2 },
      {
        id: 'minimaxai/minimax-m3.1-flash',
        label: 'MiniMax M3.1 Flash',
        context: 131072,
        tools: true,
        agentic: false,
        tier: 2,
      },
    ],
  },
  {
    id: 'sambanova',
    label: 'SambaNova Cloud',
    kind: 'free-cloud',
    vendor: 'SambaNova',
    baseUrl: 'https://api.sambanova.ai/v1',
    auth: { type: 'key', keyName: 'SAMBANOVA_API_KEY', keyPage: 'https://cloud.sambanova.ai/apis' },
    responsesApi: true,
    limits: {
      rpm: 20,
      rpd: 20,
      tpd: 200000,
      text: 'Free tier (no payment method): 20 req/min · 20 req/day · 200K tok/day per model',
      reset: 'rolling',
    },
    dataUse: 'Not stated on the rate-limit and API pages.',
    dataWarning: false,
    card: false,
    docs: 'https://docs.sambanova.ai/docs/en/models/rate-limits',
    sources: src(
      'https://docs.sambanova.ai/docs/en/models/rate-limits',
      'https://docs.sambanova.ai/docs/en/features/openai-compatibility',
    ),
    models: [
      { id: 'gpt-oss-120b', label: 'gpt-oss-120b', context: 131072, tools: true, agentic: true, tier: 3 },
      { id: 'gemma-4-31B-it', label: 'Gemma 4 31B', context: 131072, tools: true, agentic: false, tier: 2 },
    ],
  },
  /* ---------------- trials (not free: shown, never routed) ---------------- */
  {
    id: 'cerebras',
    label: 'Cerebras',
    kind: 'trial',
    vendor: 'Cerebras',
    baseUrl: 'https://api.cerebras.ai/v1',
    auth: { type: 'key', keyName: 'CEREBRAS_API_KEY', keyPage: 'https://cloud.cerebras.ai/' },
    responsesApi: false,
    limits: {
      rpm: 5,
      tpd: 1000000,
      text: 'No permanent free tier: $5 trial credit (card required) that expires after 30 days',
      reset: 'rolling',
    },
    dataUse: 'Trial credit, then pay as you go. Never used by the Free tier router.',
    dataWarning: false,
    card: true,
    docs: 'https://inference-docs.cerebras.ai/support/rate-limits',
    sources: src('https://inference-docs.cerebras.ai/support/rate-limits', 'https://www.cerebras.ai/pricing'),
    models: [{ id: 'gpt-oss-120b', label: 'gpt-oss-120b', context: 131072, tools: true, agentic: true, tier: 3 }],
  },
];

export const freeProvider = (id: string): FreeProvider | undefined => FREE_PROVIDERS.find((p) => p.id === id);

/* ---------------- accounts ---------------- */

export const FREE_KINDS: AccountKind[] = ['free_key', 'free_local'];
/** The free provider an account serves (its `plan` field), when it is a free account. */
export const freeProviderOf = (a: Pick<Account, 'kind' | 'plan'>): FreeProvider | undefined =>
  isFreeKind(a.kind) && a.plan ? freeProvider(a.plan) : undefined;
export const freeAccountId = (providerId: string): string => `acc_free_${providerId}`;

/* ---------------- models ---------------- */

/** Models a local server reported (set by detection); catalogue providers use their own list. */
const detectedModels = new Map<string, string[]>();
const baseUrlOverride = new Map<string, string>();

export function setDetectedModels(providerId: string, names: string[]): void {
  detectedModels.set(providerId, [...new Set(names)]);
}
export const detectedModelsOf = (providerId: string): string[] => detectedModels.get(providerId) ?? [];

/** Moves a local provider (e.g. LM Studio on another port). Only localhost URLs are accepted. */
export function setFreeBaseUrl(providerId: string, url: string | null): void {
  if (!url) baseUrlOverride.delete(providerId);
  else {
    if (!isLocalUrl(url)) throw new Error(`Local providers must be on this machine (got ${url})`);
    baseUrlOverride.set(providerId, url.replace(/\/+$/, ''));
  }
}
export const freeBaseUrl = (p: FreeProvider): string => baseUrlOverride.get(p.id) ?? p.baseUrl;

export const freeModelId = (providerId: string, model: string): string => `${FREE_PREFIX}${providerId}/${model}`;
export const isFreeModelId = (id: string): boolean => id.startsWith(FREE_PREFIX);
export function parseFreeModelId(id: string): { provider: string; model: string } | null {
  if (!isFreeModelId(id)) return null;
  const rest = id.slice(FREE_PREFIX.length);
  const i = rest.indexOf('/');
  if (i <= 0 || i === rest.length - 1) return null;
  return { provider: rest.slice(0, i), model: rest.slice(i + 1) };
}

/** Local model names whose families call tools reliably (Ollama / LM Studio / llama.cpp report no capability). */
const TOOL_FAMILIES =
  /qwen3|qwen2\.5|gpt-oss|llama3\.[1-9]|llama-3\.[1-9]|llama4|mistral|devstral|granite|command-r|hermes|glm-4|kimi|deepseek-v3/i;
const AGENTIC_FAMILIES = /qwen3-coder|qwen3:(14|30|32|235)|gpt-oss|devstral|glm-4\.[5-9]|kimi-k2|deepseek-v3/i;

/** A local model's catalogue entry, inferred from its name. */
export function localModel(name: string): FreeModel {
  const agentic = AGENTIC_FAMILIES.test(name);
  return {
    id: name,
    label: name,
    context: 32768,
    tools: TOOL_FAMILIES.test(name),
    agentic,
    tier: agentic ? 2 : 1,
  };
}

/**
 * Cloud models the provider told us are gone (HTTP 404/410 on Test), and the model the person picked from the
 * provider's live list. Both are kept in settings by the app and applied at start; the router never picks a
 * retired model, and puts the picked one first.
 */
const retiredModels = new Map<string, Set<string>>();
const chosenModels = new Map<string, string>();

export function setRetiredModels(providerId: string, ids: string[]): void {
  if (ids.length) retiredModels.set(providerId, new Set(ids));
  else retiredModels.delete(providerId);
}
export const retiredModelsOf = (providerId: string): string[] => [...(retiredModels.get(providerId) ?? [])];
export function setChosenFreeModel(providerId: string, id: string | null): void {
  if (id) chosenModels.set(providerId, id);
  else chosenModels.delete(providerId);
}
export const chosenFreeModelOf = (providerId: string): string | null => chosenModels.get(providerId) ?? null;

/** A cloud model the person picked from the provider's list: the catalogue entry, or one inferred from its id. */
function cloudModel(p: FreeProvider, id: string): FreeModel {
  return (
    p.models.find((m) => m.id === id) ?? {
      id,
      label: id.slice(id.lastIndexOf('/') + 1),
      context: 131072,
      // Picked for chat: the provider serves it on /chat/completions; tool use is assumed and Test checks it.
      tools: true,
      agentic: AGENTIC_FAMILIES.test(id),
      tier: 2,
    }
  );
}

/** Every model a provider offers right now (catalogue, or what its local server reported). */
export function modelsOf(p: FreeProvider): FreeModel[] {
  if (p.kind === 'local') return detectedModelsOf(p.id).map(localModel);
  const dead = retiredModels.get(p.id);
  const list = dead ? p.models.filter((m) => !dead.has(m.id)) : p.models;
  const chosen = chosenModels.get(p.id);
  if (!chosen || dead?.has(chosen)) return list;
  return [cloudModel(p, chosen), ...list.filter((m) => m.id !== chosen)];
}

function findFreeModel(providerId: string, model: string): { p: FreeProvider; m: FreeModel } | null {
  const p = freeProvider(providerId);
  if (!p) return null;
  const m =
    p.models.find((x) => x.id === model) ??
    (p.kind === 'local' ? localModel(model) : chosenModels.get(p.id) === model ? cloudModel(p, model) : undefined);
  return m ? { p, m } : null;
}

/** OpenCode's provider id for a free provider (kept apart from OpenCode's own built-in ids). */
export const opencodeProviderId = (providerId: string): string => `sw-${providerId}`;

/** ModelInfo for a `free:` id, or undefined. Free models run through OpenCode and cost nothing. */
export function freeModelInfo(id: string): ModelInfo | undefined {
  const f = parseFreeModelId(id);
  const hit = f && findFreeModel(f.provider, f.model);
  if (!hit) return undefined;
  return {
    id,
    provider: 'opencode',
    label: `${hit.m.label} (${hit.p.kind === 'local' ? 'local' : hit.p.kind === 'trial' ? 'trial' : 'free'} · ${hit.p.label})`,
    cliAlias: `${opencodeProviderId(hit.p.id)}/${hit.m.id}`,
    tier: hit.m.tier,
    price: { input: 0, output: 0, cacheRead: 0 },
  };
}

/** Free models an account can run for agent sessions (tool calling required). */
export function freeModelsFor(a: Pick<Account, 'kind' | 'plan'>): string[] {
  const p = freeProviderOf(a);
  if (!p || p.kind === 'trial') return [];
  const chosen = chosenModels.get(p.id);
  return modelsOf(p)
    .filter((m) => m.tools)
    .sort(
      (x, y) =>
        Number(y.id === chosen) - Number(x.id === chosen) || Number(y.agentic) - Number(x.agentic) || y.tier - x.tier,
    )
    .map((m) => freeModelId(p.id, m.id));
}

/** Does this account serve this model? Free accounts serve only their provider's free models, and back. */
export function servesModel(a: Pick<Account, 'kind' | 'plan'>, modelId: string): boolean | null {
  const f = parseFreeModelId(modelId);
  if (!isFreeKind(a.kind) && !f) return null; // not a free pairing: the caller's own rule applies
  return !!f && isFreeKind(a.kind) && a.plan === f.provider;
}

/* ---------------- policy ---------------- */

/**
 * Light roles: work where a free model's quality is enough and a wrong answer is cheap to catch. Summaries,
 * handoff notes and radar run under `triage`; analyst B also has a tier-3 floor, so only the bigger free models
 * qualify.
 */
export const LIGHT_ROLES = [
  'triage',
  'scout-sort',
  'scout-shortlist',
  'analyst-b',
  'store',
  'marketing',
  'radar',
  'summary',
  'handoff',
] as const;
const LIGHT = new Set<string>(LIGHT_ROLES);
export const isLightRole = (role: string): boolean => LIGHT.has(role.split('#')[0]!);

export interface FreePolicy {
  /** "Use free providers": off until the person turns it on. */
  enabled: boolean;
  /** Per-role override: true = may use free models (opt-in for heavy roles), false = never. */
  roles: Record<string, boolean>;
}
export const DEFAULT_FREE_POLICY: FreePolicy = { enabled: false, roles: {} };

export type FreeUse = 'prefer' | 'overflow' | 'never';

/** How a role may use free models: light roles prefer them, opted-in roles use them as overflow only. */
export function freeUseFor(role: string, policy: FreePolicy): FreeUse {
  if (!policy.enabled) return 'never';
  const own = policy.roles[role];
  if (own === false) return 'never';
  if (isLightRole(role)) return 'prefer';
  return own === true ? 'overflow' : 'never';
}

/* ---------------- usage and limits ---------------- */

export interface FreeUsageToday {
  requests: number;
  tokens: number;
  /** Requests in the last minute. */
  lastMinute: number;
}

const dayStart = (now: number): number => {
  const d = new Date(now);
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate());
};

/**
 * Today's requests and tokens per free account, from stored sessions: each model turn is one request (at least
 * one per session), plus `extra` (Test clicks). Days are UTC; rolling windows are approximated by the UTC day.
 */
export function freeUsage(
  sessions: Pick<
    SessionRow,
    'accountId' | 'startedAt' | 'lastEventAt' | 'turns' | 'freshTokens' | 'outputTokens' | 'cacheReadTokens'
  >[],
  accountIds: string[],
  now = Date.now(),
  extra: Record<string, number> = {},
): Record<string, FreeUsageToday> {
  const from = dayStart(now);
  const out: Record<string, FreeUsageToday> = {};
  for (const id of accountIds) out[id] = { requests: extra[id] ?? 0, tokens: 0, lastMinute: 0 };
  for (const s of sessions) {
    const u = out[s.accountId];
    if (!u) continue;
    const last = Date.parse(s.lastEventAt || s.startedAt);
    if (last < from) continue;
    u.requests += Math.max(1, s.turns);
    u.tokens += s.freshTokens + s.outputTokens + s.cacheReadTokens;
    if (now - last <= 60_000) u.lastMinute += 1;
  }
  return out;
}

/** Next reset of a provider's daily allowance. */
export function nextReset(p: FreeProvider, now = Date.now()): string {
  return new Date(p.limits?.reset === 'rolling' ? now + 3600_000 : dayStart(now) + 86_400_000).toISOString();
}

/** Why a free account can't take more work today, or null. */
/**
 * Tokens one agent request carries at the least: the agent CLI's own instructions and tool definitions (~10K for
 * OpenCode) plus the task and its context pack. A free tier that allows fewer tokens a minute can never run an
 * agent session: every request is refused as "too large" (Groq's free plan: 8K a minute vs ~50K a request).
 */
export const MIN_AGENT_TPM = 30_000;

export function limitBlock(p: FreeProvider, u: FreeUsageToday | undefined): string | null {
  const l = p.limits;
  if (l?.tpm && l.tpm < MIN_AGENT_TPM)
    return `allows ${Math.round(l.tpm / 1000)}K tokens a minute; one agent request needs about ${MIN_AGENT_TPM / 1000}K or more`;
  if (!l || !u) return null;
  if (l.rpd && u.requests >= l.rpd) return `daily limit reached (${u.requests}/${l.rpd} requests)`;
  if (l.tpd && u.tokens >= l.tpd) return `daily token limit reached (${u.tokens}/${l.tpd})`;
  if (l.rpm && u.lastMinute >= l.rpm) return `minute limit reached (${l.rpm} req/min)`;
  return null;
}

/**
 * Cooling after a 429 from a free provider: until the daily reset when today's count is at (or near) the daily
 * limit, else one minute (the per-minute window).
 */
export function freeCoolUntil(p: FreeProvider, u: FreeUsageToday | undefined, now = Date.now()): string {
  const l = p.limits;
  const nearDay = !!l && !!u && ((!!l.rpd && u.requests >= l.rpd * 0.9) || (!!l.tpd && u.tokens >= l.tpd * 0.9));
  return nearDay ? nextReset(p, now) : new Date(now + 60_000).toISOString();
}

/* ---------------- savings ---------------- */

/** Paid model a free session is priced against: same tier on the Claude plan's API prices. */
export const SAVING_REFERENCE: Record<number, string> = { 1: 'haiku', 2: 'haiku', 3: 'sonnet', 4: 'opus', 5: 'opus' };

/* ---------------- running sessions ---------------- */

/** Env var OpenCode reads the free provider's key from (filled from the keychain at spawn time). */
export const FREE_KEY_ENV = 'SHIPWRIGHT_FREE_API_KEY';

/**
 * OpenCode config for one free model, passed in OPENCODE_CONFIG_CONTENT. Holds no secret: the key is
 * `{env:SHIPWRIGHT_FREE_API_KEY}` and Cloudflare's account id `{env:CLOUDFLARE_ACCOUNT_ID}`.
 */
export function opencodeConfig(modelId: string): {
  config: Record<string, unknown>;
  secretEnv: Record<string, string>;
} {
  const f = parseFreeModelId(modelId);
  const hit = f && findFreeModel(f.provider, f.model);
  if (!hit) throw new Error(`Unknown free model ${modelId}`);
  const { p, m } = hit;
  const secretEnv: Record<string, string> = {};
  const options: Record<string, unknown> = { baseURL: freeBaseUrl(p) };
  if (p.auth.type === 'key') {
    options.apiKey = `{env:${FREE_KEY_ENV}}`;
    secretEnv[FREE_KEY_ENV] = p.auth.keyName;
    for (const e of p.auth.extra ?? []) secretEnv[e.name] = e.name;
  }
  return {
    config: {
      $schema: 'https://opencode.ai/config.json',
      provider: {
        [opencodeProviderId(p.id)]: {
          npm: '@ai-sdk/openai-compatible',
          name: `${p.label} (Shipwright)`,
          options,
          models: {
            [m.id]: {
              name: m.label,
              tool_call: m.tools,
              // OpenCode would otherwise copy the setting of a same-named model it knows (many reasoning models
              // send `reasoning_content` back), and Groq rejects every request that carries it.
              interleaved: m.interleaved === true ? { field: 'reasoning_content' } : false,
              limit: { context: m.context, output: 8192 },
            },
          },
        },
      },
    },
    secretEnv,
  };
}

/**
 * Codex `-c` overrides for a free provider that serves the Responses API (Codex 0.174 rejects chat-only
 * providers). The key is read from FREE_KEY_ENV.
 */
export function codexOverrides(providerId: string, model: string): string[] {
  const p = freeProvider(providerId);
  if (!p) throw new Error(`Unknown free provider ${providerId}`);
  if (!p.responsesApi) throw new Error(`${p.label} has no Responses API; Codex can't use it (OpenCode can)`);
  const id = opencodeProviderId(p.id).replace(/-/g, '_');
  const out = [
    `model_providers.${id}.name="${p.label}"`,
    `model_providers.${id}.base_url="${freeBaseUrl(p)}"`,
    `model_providers.${id}.wire_api="responses"`,
    `model_provider="${id}"`,
    `model="${model}"`,
  ];
  if (p.auth.type === 'key') out.splice(2, 0, `model_providers.${id}.env_key="${FREE_KEY_ENV}"`);
  return out;
}

/* ---------------- local detection ---------------- */

export function isLocalUrl(url: string): boolean {
  try {
    const u = new URL(url);
    return (
      (u.protocol === 'http:' || u.protocol === 'https:') &&
      ['127.0.0.1', 'localhost', '[::1]', '::1'].includes(u.hostname)
    );
  } catch {
    return false;
  }
}

export interface LocalDetection {
  id: string;
  label: string;
  baseUrl: string;
  running: boolean;
  models: string[];
  error: string | null;
}

type FetchLike = (
  url: string,
  init?: { signal?: AbortSignal; headers?: Record<string, string> },
) => Promise<{
  ok: boolean;
  status: number;
  json(): Promise<unknown>;
}>;

/** Probes one local provider (GET only, localhost only, short timeout). */
export async function detectLocal(p: FreeProvider, fetchImpl: FetchLike, timeoutMs = 800): Promise<LocalDetection> {
  const base = freeBaseUrl(p);
  const res: LocalDetection = { id: p.id, label: p.label, baseUrl: base, running: false, models: [], error: null };
  if (p.kind !== 'local' || !p.detect) return { ...res, error: 'not a local provider' };
  if (!isLocalUrl(base)) return { ...res, error: 'refused: not a localhost URL' };
  const root = base.replace(/\/v1$/, '');
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), timeoutMs);
  try {
    const r = await fetchImpl(`${root}${p.detect.path}`, { signal: ctl.signal });
    if (!r.ok) return { ...res, error: `HTTP ${r.status}` };
    const body = (await r.json()) as { models?: { name?: string; model?: string }[]; data?: { id?: string }[] };
    const names =
      p.detect.style === 'ollama'
        ? (body.models ?? []).map((m) => String(m.name ?? m.model ?? '')).filter(Boolean)
        : (body.data ?? []).map((m) => String(m.id ?? '')).filter(Boolean);
    return { ...res, running: true, models: names };
  } catch (e) {
    return { ...res, error: (e as Error).name === 'AbortError' ? 'not running' : 'not running' };
  } finally {
    clearTimeout(timer);
  }
}

/** The one tiny request the Test button sends (≤ 10 output tokens). */
export function testRequest(
  p: FreeProvider,
  model: string,
  secrets: Record<string, string>,
): { url: string; init: { method: 'POST'; headers: Record<string, string>; body: string } } {
  let base = freeBaseUrl(p);
  for (const e of p.auth.type === 'key' ? (p.auth.extra ?? []) : [])
    base = base.replace(`{env:${e.name}}`, encodeURIComponent(secrets[e.name] ?? ''));
  const headers: Record<string, string> = { 'content-type': 'application/json' };
  if (p.auth.type === 'key') headers.authorization = `Bearer ${secrets[p.auth.keyName] ?? ''}`;
  return {
    url: `${base}/chat/completions`,
    init: {
      method: 'POST',
      headers,
      body: JSON.stringify({ model, messages: [{ role: 'user', content: 'Reply with OK.' }], max_tokens: 10 }),
    },
  };
}

/** GET /v1/models on a cloud provider (OpenAI-compatible): the live model list Test offers when a model retires. */
export function modelsRequest(
  p: FreeProvider,
  secrets: Record<string, string>,
): { url: string; init: { method: 'GET'; headers: Record<string, string> } } {
  const { url, init } = testRequest(p, '', secrets);
  const { 'content-type': _ct, ...headers } = init.headers;
  return { url: url.replace(/\/chat\/completions$/, '/models'), init: { method: 'GET', headers } };
}

/** Embedding, safety, retrieval, speech and other non-chat models some providers list next to chat ones. */
const NON_CHAT =
  /embed|rerank|retriever|clip|guard|safety|detector|gliner|pii|translate|calibration|reward|whisper|tts|asr|ocr|parse|vlm-embed|starcoder/i;

/** Chat model ids in a /v1/models response (sorted, non-chat models dropped). */
export function chatModelIds(body: unknown): string[] {
  const data = (body as { data?: { id?: unknown }[] } | null)?.data;
  if (!Array.isArray(data)) return [];
  const ids = data.map((m) => (typeof m?.id === 'string' ? m.id : '')).filter((id) => id && !NON_CHAT.test(id));
  return [...new Set(ids)].sort();
}

/** Keys never reach a message: anything shaped like a bearer token or a known key prefix is masked. */
export function redactKeys(text: string, secrets: Record<string, string> = {}): string {
  let out = text;
  for (const v of Object.values(secrets)) if (v && v.length >= 8) out = out.split(v).join('[key]');
  return out
    .replace(/Bearer\s+[A-Za-z0-9._~+/=-]{8,}/gi, 'Bearer [key]')
    .replace(/\b(nvapi-|sk-|gsk_|csk-|AIza)[A-Za-z0-9_-]{8,}/g, '[key]');
}

/** The error message of a failed OpenAI-compatible call (OpenAI, problem+json and plain shapes). */
export function errorMessageOf(body: unknown): string {
  if (!body || typeof body !== 'object') return typeof body === 'string' ? body : '';
  const b = body as { error?: unknown; detail?: unknown; message?: unknown; title?: unknown };
  const e = b.error;
  if (typeof e === 'string') return e;
  if (e && typeof e === 'object' && typeof (e as { message?: unknown }).message === 'string')
    return (e as { message: string }).message;
  for (const v of [b.detail, b.message, b.title]) if (typeof v === 'string' && v) return v;
  return '';
}

export interface TestFailure {
  /** Short, readable reason shown on the card. */
  reason: string;
  /** The model is gone (404 / 410, or the provider said so): pick another. */
  retired: boolean;
}

const RETIRED_TEXT =
  /end of life|no longer (available|supported|served)|retired|deprecated|decommission|does not exist|not found|unknown model|model .* not (found|available)/i;

/** Turns a failed Test response into a reason a person can act on. */
export function explainTestFailure(status: number, body: unknown, model: string): TestFailure {
  const msg = errorMessageOf(body).replace(/\s+/g, ' ').trim();
  const tail = msg ? ` (${msg.slice(0, 140)})` : '';
  if (status === 410 || status === 404 || (status >= 400 && status < 500 && RETIRED_TEXT.test(msg) && status !== 401))
    return { reason: `Model retired — pick another: ${model} is not served any more${tail}`, retired: true };
  if (status === 401 || status === 403)
    return { reason: `Key rejected — check or replace the key${tail}`, retired: false };
  if (status === 429) return { reason: `Rate limited — wait for the limit to reset${tail}`, retired: false };
  if (status >= 500) return { reason: `Provider error (HTTP ${status}) — try again later${tail}`, retired: false };
  return { reason: `HTTP ${status}${msg ? `: ${msg.slice(0, 160)}` : ''}`, retired: false };
}

/* ---------------- catalogue validation ---------------- */

/** Problems in the catalogue (empty when valid). Run by the tests and on load in development. */
export function validateCatalogue(list: FreeProvider[] = FREE_PROVIDERS): string[] {
  const errs: string[] = [];
  const ids = new Set<string>();
  for (const p of list) {
    if (ids.has(p.id)) errs.push(`${p.id}: duplicate id`);
    ids.add(p.id);
    if (!/^[a-z][a-z0-9]*$/.test(p.id)) errs.push(`${p.id}: id must be lowercase letters/digits`);
    if (!/^https?:\/\//.test(p.baseUrl)) errs.push(`${p.id}: base URL must be http(s)`);
    if (p.kind === 'local') {
      if (!isLocalUrl(p.baseUrl)) errs.push(`${p.id}: local provider must be on localhost`);
      if (!p.detect) errs.push(`${p.id}: local provider needs a detect probe`);
      if (p.auth.type !== 'none') errs.push(`${p.id}: local provider needs no key`);
    } else {
      if (!p.baseUrl.startsWith('https://')) errs.push(`${p.id}: cloud base URL must be https`);
      if (p.auth.type !== 'key') errs.push(`${p.id}: cloud provider needs a key`);
      else if (!/^[A-Z][A-Z0-9_]*$/.test(p.auth.keyName)) errs.push(`${p.id}: bad key name ${p.auth.keyName}`);
      if (!p.limits) errs.push(`${p.id}: cloud provider must document its limits`);
      if (!p.models.length) errs.push(`${p.id}: no models`);
      if (!p.models.some((m) => m.tools)) errs.push(`${p.id}: no tool-calling model`);
    }
    if (!p.sources.length) errs.push(`${p.id}: no sources`);
    for (const s of p.sources) if (!/^https:\/\//.test(s.url) || !s.checked) errs.push(`${p.id}: bad source`);
    if (!p.dataUse) errs.push(`${p.id}: no data-use note`);
    for (const m of p.models) {
      if (m.agentic && !m.tools) errs.push(`${p.id}/${m.id}: agentic without tool calling`);
      if (m.context < 1000) errs.push(`${p.id}/${m.id}: context too small`);
    }
  }
  return errs;
}
