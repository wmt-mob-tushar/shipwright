/**
 * Account tokens for Settings › Connections and Workspace › Supabase (Supabase, Codemagic, …). Values live in the OS
 * keychain and never leave the main process. Under tests (SHIPWRIGHT_TEST_SECRETS=1, or a fake Supabase API in
 * SHIPWRIGHT_SUPABASE_API) they live in memory instead, so a test never reads or writes the real keychain and a fake
 * server never receives a real token.
 */

import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { SUPABASE_API, supabaseApi } from './backend-supabase';

const require = createRequire(import.meta.url);

import type { Engine } from './engine';

export const SUPABASE_TOKEN = 'SUPABASE_ACCESS_TOKEN';

const memory = new Map<string, string>();
let seeded = false;
export const testSecrets = () => process.env.SHIPWRIGHT_TEST_SECRETS === '1' || !!process.env.SHIPWRIGHT_SUPABASE_API;

export interface SecretStore {
  has(name: string): boolean;
  get(name: string): string | null;
  set(name: string, value: string): void;
  delete(name: string): void;
}

export function secretStore(engine: Pick<Engine, 'secrets'>): SecretStore {
  if (testSecrets()) {
    if (!seeded) {
      seeded = true;
      if (process.env.SHIPWRIGHT_SUPABASE_TEST_TOKEN)
        memory.set(SUPABASE_TOKEN, process.env.SHIPWRIGHT_SUPABASE_TEST_TOKEN);
    }
    return {
      has: (n) => memory.has(n),
      get: (n) => memory.get(n) ?? null,
      set: (n, v) => void memory.set(n, v.trim()),
      delete: (n) => void memory.delete(n),
    };
  }
  const { secrets } = engine;
  return {
    has: (n) => secrets.has(n),
    get: (n) => {
      try {
        return secrets.inject({ V: n }).V ?? null;
      } catch {
        return null;
      }
    },
    set: (n, v) => void secrets.set(n, v),
    delete: (n) => secrets.delete(n),
  };
}

export const supabaseBase = () => process.env.SHIPWRIGHT_SUPABASE_API || SUPABASE_API;

const KEYRING_PREFIX = 'go-keyring-base64:';
/** The CLI stores some values base64-encoded with a prefix (go-keyring). */
export const normalizeCliToken = (v: string | null | undefined) =>
  v
    ? (v.startsWith(KEYRING_PREFIX)
        ? Buffer.from(v.slice(KEYRING_PREFIX.length), 'base64').toString('utf8')
        : v
      ).trim() || null
    : null;

/**
 * The token `supabase login` saved: the OS keyring (service "Supabase CLI", the profile account, then the legacy
 * "access-token" account), else `<SUPABASE_HOME or ~/.supabase>/access-token`. Read-only; never copied or shown.
 * Under tests only the file is read (a fake `supabase login` writes it), never the keyring.
 */
export function cliToken(): string | null {
  if (!testSecrets()) {
    try {
      const { Entry } = require('@napi-rs/keyring') as typeof import('@napi-rs/keyring');
      for (const account of [process.env.SUPABASE_PROFILE || 'supabase', 'access-token']) {
        try {
          const v = normalizeCliToken(new Entry('Supabase CLI', account).getPassword());
          if (v) return v;
        } catch {
          /* no entry */
        }
      }
    } catch {
      /* no keyring module or backend */
    }
  }
  try {
    const home = process.env.SUPABASE_HOME || join(homedir(), '.supabase');
    return normalizeCliToken(readFileSync(join(home, 'access-token'), 'utf8'));
  } catch {
    return null;
  }
}

/** Where the Supabase account comes from: the CLI's sign-in first, then a pasted token. */
export function supabaseToken(engine: Pick<Engine, 'secrets'>): { token: string; source: 'cli' | 'pasted' } | null {
  const cli = cliToken();
  if (cli) return { token: cli, source: 'cli' };
  const pasted = secretStore(engine).get(SUPABASE_TOKEN);
  return pasted ? { token: pasted, source: 'pasted' } : null;
}

/** A Management API client on the account token, or null when no account is connected. */
export function supabaseAccount(engine: Pick<Engine, 'secrets'>) {
  const t = supabaseToken(engine);
  return t ? supabaseApi({ token: t.token, base: supabaseBase() }) : null;
}
