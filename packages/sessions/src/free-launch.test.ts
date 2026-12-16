import type { Account } from '@shipwright/shared';
import { describe, expect, it } from 'vitest';
import { buildLaunch } from './commands';

const account = (a: Partial<Account>): Account => ({
  id: 'acc_free_groq',
  kind: 'free_key',
  label: 'Groq',
  owner: 'you',
  configDir: null,
  keyName: 'GROQ_API_KEY',
  plan: 'groq',
  health: 'healthy',
  coolingUntil: null,
  reservePct: 0,
  slotsMax: 1,
  monthCapUsd: null,
  ...a,
});

const spec = (modelId: string, a: Partial<Account> = {}) => ({
  mode: 'new' as const,
  account: account(a),
  modelId,
  effort: 'low' as const,
  cwd: '/tmp/app',
  sessionId: 's1',
  name: 'triage',
  appendSystemPrompt: 'Be brief.',
});

describe('free provider sessions run through OpenCode', () => {
  it('passes the provider in OPENCODE_CONFIG_CONTENT and the key from the keychain, never a value', () => {
    const l = buildLaunch(spec('free:groq/openai/gpt-oss-120b'));
    expect(l.bin).toBe('opencode');
    expect(l.args).toEqual(['run', '--format', 'json', '--model', 'sw-groq/openai/gpt-oss-120b']);
    expect(l.promptAsArg).toBe('');
    const cfg = JSON.parse(l.env.OPENCODE_CONFIG_CONTENT!);
    expect(cfg.provider['sw-groq'].options).toEqual({
      baseURL: 'https://api.groq.com/openai/v1',
      apiKey: '{env:SHIPWRIGHT_FREE_API_KEY}',
    });
    expect(l.secretEnv).toEqual({ SHIPWRIGHT_FREE_API_KEY: 'GROQ_API_KEY' });
    // The model's reasoning is never sent back: Groq rejects "reasoning_content" in assistant messages.
    expect(cfg.provider['sw-groq'].models['openai/gpt-oss-120b'].interleaved).toBe(false);
    expect(l.display).toContain('SHIPWRIGHT_FREE_API_KEY=$(keychain GROQ_API_KEY)');
    // No login folder env: the person's own OpenCode config and sign-in are left alone.
    expect(l.env.XDG_DATA_HOME).toBeUndefined();
  });

  it('uses the account’s own keychain entry name when it has one', () => {
    const l = buildLaunch(spec('free:groq/openai/gpt-oss-120b', { keyName: 'GROQ_API_KEY_2' }));
    expect(l.secretEnv.SHIPWRIGHT_FREE_API_KEY).toBe('GROQ_API_KEY_2');
  });

  it('runs a local Ollama model with tools through OpenCode, no key', () => {
    const l = buildLaunch(
      spec('free:ollama/qwen3-coder:30b', { id: 'acc_free_ollama', kind: 'free_local', plan: 'ollama', keyName: null }),
    );
    expect(l.args).toContain('sw-ollama/qwen3-coder:30b');
    expect(l.secretEnv).toEqual({});
    expect(JSON.parse(l.env.OPENCODE_CONFIG_CONTENT!).provider['sw-ollama'].options.baseURL).toBe(
      'http://127.0.0.1:11434/v1',
    );
  });
});
