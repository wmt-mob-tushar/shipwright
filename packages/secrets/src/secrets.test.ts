import { describe, expect, it } from 'vitest';
import { detectFormat, isValidSecretName, MissingSecretsError, memoryBackend, Secrets } from './index';

describe('Secrets', () => {
  it('stores by name and reports status without values', () => {
    const s = new Secrets(memoryBackend());
    const r = s.set('REVENUECAT_ANDROID_KEY', 'goog_abc123');
    expect(r.format).toMatch(/RevenueCat Android/);
    expect(s.status(['REVENUECAT_ANDROID_KEY', 'APPLE_TEAM_ID'])).toEqual([
      { name: 'REVENUECAT_ANDROID_KEY', stored: true },
      { name: 'APPLE_TEAM_ID', stored: false },
    ]);
  });

  it('keeps an index of names (never values) for Settings › Keychain', () => {
    let saved: string[] = [];
    const s = new Secrets(memoryBackend(), { get: () => saved, set: (n) => (saved = n) });
    s.set('ZED_KEY', 'v1');
    s.set('ALPHA_TOKEN', 'v2');
    s.set('ZED_KEY', 'v3');
    expect(s.names()).toEqual(['ALPHA_TOKEN', 'ZED_KEY']);
    expect(JSON.stringify(saved)).not.toMatch(/v1|v2|v3/);
    s.delete('ZED_KEY');
    expect(s.names()).toEqual(['ALPHA_TOKEN']);
    expect(new Secrets(memoryBackend()).names()).toEqual([]);
  });
  it('injects env for one process and reports every missing secret', () => {
    const s = new Secrets(memoryBackend());
    s.set('ANTHROPIC_KEY_A', 'sk-ant-xyz');
    expect(s.inject({ ANTHROPIC_API_KEY: 'ANTHROPIC_KEY_A' })).toEqual({ ANTHROPIC_API_KEY: 'sk-ant-xyz' });
    try {
      s.inject({ A: 'ANTHROPIC_KEY_A', B: 'NOPE_ONE', C: 'NOPE_TWO' });
      expect.unreachable();
    } catch (e) {
      expect(e).toBeInstanceOf(MissingSecretsError);
      expect((e as MissingSecretsError).names).toEqual(['NOPE_ONE', 'NOPE_TWO']);
    }
  });

  it('rejects bad names and empty values', () => {
    const s = new Secrets(memoryBackend());
    expect(isValidSecretName('lower')).toBe(false);
    expect(() => s.set('lower', 'x')).toThrow(/UPPER_SNAKE_CASE/);
    expect(() => s.set('OK_NAME', '  ')).toThrow(/empty/);
  });

  it('detects common formats', () => {
    expect(detectFormat('sk-ant-api03-xxxx')).toBe('Anthropic API key');
    expect(detectFormat('https://abcd.supabase.co')).toBe('Supabase project URL');
    expect(detectFormat('hello')).toBeNull();
  });
});
