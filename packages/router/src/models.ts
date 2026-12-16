import type { ModelInfo } from '@shipwright/shared';
import { freeModelInfo } from './free';

/**
 * Model catalogue. Claude prices are Anthropic's list prices (USD per million tokens). Cache writes are
 * billed at 1.25x input for the 5-minute TTL and 2x for the 1-hour TTL; Claude's usage reports the split
 * (`cache_creation.ephemeral_5m/1h_input_tokens`). Without the split we assume 1 h (2x, the old default,
 * verified against a real `total_cost_usd`). Cache reads are 0.1x input. Codex runs on ChatGPT plan quota, so its prices are 0 unless the user enters API prices.
 */
export const MODELS: ModelInfo[] = [
  {
    id: 'fable',
    provider: 'claude',
    label: 'Fable 5.2',
    cliAlias: 'fable',
    tier: 5,
    price: { input: 8, output: 40, cacheRead: 0.8 },
  },
  {
    id: 'opus',
    provider: 'claude',
    label: 'Opus 5.5',
    cliAlias: 'opus',
    tier: 4,
    price: { input: 4, output: 20, cacheRead: 0.4 },
  },
  {
    id: 'sonnet',
    provider: 'claude',
    label: 'Sonnet 5.5',
    cliAlias: 'sonnet',
    tier: 3,
    price: { input: 2, output: 10, cacheRead: 0.2 },
  },
  {
    id: 'haiku',
    provider: 'claude',
    label: 'Haiku 5.5',
    cliAlias: 'haiku',
    tier: 1,
    price: { input: 0.1, output: 0.5, cacheRead: 0.01 },
  },
  {
    id: 'gpt-6.2-astra',
    provider: 'codex',
    label: 'GPT-6.2-Astra',
    cliAlias: 'gpt-6.2-astra',
    tier: 4,
    price: { input: 0, output: 0, cacheRead: 0 },
  },
  {
    id: 'gpt-6.2-sol',
    provider: 'codex',
    label: 'GPT-6.2-Sol',
    cliAlias: 'gpt-6.2-sol',
    tier: 3,
    price: { input: 0, output: 0, cacheRead: 0 },
  },
  {
    id: 'gpt-6.1-terra',
    provider: 'codex',
    label: 'GPT-6.1 Terra',
    cliAlias: 'gpt-6.1-terra',
    tier: 3,
    price: { input: 0, output: 0, cacheRead: 0 },
  },
  {
    id: 'gpt-6-luna',
    provider: 'codex',
    label: 'GPT-6-Luna',
    cliAlias: 'gpt-6-luna',
    tier: 1,
    price: { input: 0, output: 0, cacheRead: 0 },
  },
  // Harness models. They run on each CLI's own sign-in (Google account, OpenCode's providers, Kimi plan, local
  // Ollama), so like Codex their price is 0: Shipwright reports their tokens, not a made-up bill.
  {
    id: 'gemini-pro',
    provider: 'gemini',
    label: 'Gemini Pro',
    cliAlias: 'pro',
    tier: 4,
    price: { input: 0, output: 0, cacheRead: 0 },
  },
  {
    id: 'gemini-flash',
    provider: 'gemini',
    label: 'Gemini Flash',
    cliAlias: 'flash',
    tier: 2,
    price: { input: 0, output: 0, cacheRead: 0 },
  },
  {
    id: 'gemini-flash-lite',
    provider: 'gemini',
    label: 'Gemini Flash-Lite',
    cliAlias: 'flash-lite',
    tier: 1,
    price: { input: 0, output: 0, cacheRead: 0 },
  },
  {
    // Empty alias: no --model flag, the login's own default model (`opencode models` lists the rest).
    id: 'opencode-default',
    provider: 'opencode',
    label: 'OpenCode default model',
    cliAlias: '',
    tier: 2,
    price: { input: 0, output: 0, cacheRead: 0 },
  },
  {
    id: 'kimi-default',
    provider: 'kimi',
    label: 'Kimi default model',
    cliAlias: '',
    tier: 3,
    price: { input: 0, output: 0, cacheRead: 0 },
  },
];

/**
 * Ollama models are whatever this machine has pulled, so they are not in the catalogue: an id `ollama:<name>`
 * (e.g. `ollama:qwen3:8b`) is a local model, free and tier 1. `registerModel` adds pulled models to MODELS so
 * the routing screens can list them.
 */
export const OLLAMA_PREFIX = 'ollama:';
const ollamaModel = (id: string): ModelInfo => ({
  id,
  provider: 'ollama',
  label: `${id.slice(OLLAMA_PREFIX.length)} (local)`,
  cliAlias: id.slice(OLLAMA_PREFIX.length),
  tier: 1,
  price: { input: 0, output: 0, cacheRead: 0 },
});

/** Adds a local model (from `ollama list`) to the catalogue once. */
export function registerModel(m: ModelInfo): void {
  if (!MODELS.some((x) => x.id === m.id)) MODELS.push(m);
}
export const registerOllamaModel = (name: string): void => registerModel(ollamaModel(`${OLLAMA_PREFIX}${name}`));

export const CACHE_WRITE_MULTIPLIER = 2;
export const CACHE_WRITE_5M_MULTIPLIER = 1.25;

export function model(id: string): ModelInfo {
  const m =
    MODELS.find((x) => x.id === id) ??
    (id.startsWith(OLLAMA_PREFIX) && id.length > OLLAMA_PREFIX.length ? ollamaModel(id) : undefined) ??
    freeModelInfo(id);
  if (!m) throw new Error(`Unknown model ${id}`);
  return m;
}

export const modelLabel = (id: string): string =>
  MODELS.find((m) => m.id === id)?.label ??
  (id.startsWith(OLLAMA_PREFIX) ? ollamaModel(id).label : (freeModelInfo(id)?.label ?? id));

/**
 * Same tier on the other provider, for cross-provider fallback. Claude and Codex cross to each other only; the
 * other harnesses are used when a role lists their models, never as an automatic fallback.
 */
export function counterpart(id: string): string | undefined {
  const m = model(id);
  const main = (p: string) => p === 'claude' || p === 'codex';
  if (!main(m.provider)) return undefined;
  const other = MODELS.filter((x) => x.provider !== m.provider && main(x.provider));
  return (
    other.find((x) => x.tier === m.tier) ??
    other.sort((a, b) => Math.abs(a.tier - m.tier) - Math.abs(b.tier - m.tier))[0]
  )?.id;
}

/** API-equivalent cost of a token mix. */
export function costUsd(
  modelId: string,
  t: { input: number; output: number; cacheRead: number; cacheWrite: number; cacheWrite1h?: number },
): number {
  const p = model(modelId).price;
  const write =
    t.cacheWrite1h === undefined
      ? t.cacheWrite * CACHE_WRITE_MULTIPLIER
      : t.cacheWrite1h * CACHE_WRITE_MULTIPLIER +
        Math.max(0, t.cacheWrite - t.cacheWrite1h) * CACHE_WRITE_5M_MULTIPLIER;
  return (t.input * p.input + t.output * p.output + t.cacheRead * p.cacheRead + write * p.input) / 1_000_000;
}

/** Blended $/M used for ranking: assumes ~88% cache reads, 8% fresh input, 4% output (agent sessions). */
export function blendedPrice(modelId: string): number {
  const p = model(modelId).price;
  return 0.88 * p.cacheRead + 0.08 * p.input + 0.04 * p.output;
}
