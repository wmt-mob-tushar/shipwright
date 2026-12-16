/**
 * Secret values live only in the OS keychain (service "shipwright"). Callers get names back, never values,
 * except `inject`, which builds the environment for one spawned process.
 */
export interface SecretBackend {
  get(name: string): string | null;
  set(name: string, value: string): void;
  delete(name: string): void;
}

const SERVICE = 'shipwright';
const NAME_RE = /^[A-Z][A-Z0-9_]{1,63}$/;

export function isValidSecretName(name: string): boolean {
  return NAME_RE.test(name);
}

/** Real backend on the OS keychain (libsecret on Linux, Keychain on macOS, Credential Manager on Windows). */
export async function keychainBackend(): Promise<SecretBackend> {
  const { Entry } = await import('@napi-rs/keyring');
  return {
    get: (name) => {
      try {
        return new Entry(SERVICE, name).getPassword() ?? null;
      } catch {
        return null;
      }
    },
    set: (name, value) => new Entry(SERVICE, name).setPassword(value),
    delete: (name) => {
      try {
        new Entry(SERVICE, name).deletePassword();
      } catch {
        /* already gone */
      }
    },
  };
}

/** In-memory backend for tests. */
export function memoryBackend(): SecretBackend {
  const m = new Map<string, string>();
  return {
    get: (n) => m.get(n) ?? null,
    set: (n, v) => void m.set(n, v),
    delete: (n) => void m.delete(n),
  };
}

/** Recognizes common key formats so the UI can say "looks like a RevenueCat Android key" without echoing it. */
export function detectFormat(value: string): string | null {
  const v = value.trim();
  if (v.startsWith('sk-ant-')) return 'Anthropic API key';
  if (/^sk-(proj-)?[A-Za-z0-9_-]{20,}/.test(v)) return 'OpenAI API key';
  if (v.startsWith('goog_')) return 'RevenueCat Android public key (starts with goog_)';
  if (v.startsWith('appl_')) return 'RevenueCat iOS public key (starts with appl_)';
  if (v.startsWith('sk_') && v.length > 20) return 'Secret key (starts with sk_)';
  if (/^eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\./.test(v)) return 'JWT (e.g. Supabase anon or service key)';
  if (/^https:\/\/[a-z0-9]+\.supabase\.co\/?$/.test(v)) return 'Supabase project URL';
  if (v.startsWith('-----BEGIN')) return 'PEM key';
  return null;
}

/** Where the names of stored secrets are kept (never the values): the keychain can't list its own entries. */
export interface SecretIndex {
  get(): string[];
  set(names: string[]): void;
}

export class Secrets {
  constructor(
    private readonly backend: SecretBackend,
    private readonly index?: SecretIndex,
  ) {}

  /** Names saved through Shipwright (Settings › Keychain), sorted. Values are never listed. */
  names(): string[] {
    return [...new Set(this.index?.get() ?? [])].sort();
  }

  private track(name: string, on: boolean): void {
    if (!this.index) return;
    const cur = new Set(this.index.get());
    if (on === cur.has(name)) return;
    if (on) cur.add(name);
    else cur.delete(name);
    this.index.set([...cur].sort());
  }

  has(name: string): boolean {
    return this.backend.get(name) !== null;
  }

  set(name: string, value: string): { format: string | null } {
    if (!isValidSecretName(name)) throw new Error(`Invalid secret name "${name}": use UPPER_SNAKE_CASE`);
    if (!value.trim()) throw new Error('Secret value is empty');
    this.backend.set(name, value.trim());
    this.track(name, true);
    return { format: detectFormat(value) };
  }

  delete(name: string): void {
    this.backend.delete(name);
    this.track(name, false);
  }

  /** Which of these names are stored. */
  status(names: string[]): { name: string; stored: boolean }[] {
    return names.map((name) => ({ name, stored: this.has(name) }));
  }

  /**
   * Environment for one process: `{ ENV_VAR: value }` for each mapping `ENV_VAR → secret name`.
   * Throws if any secret is missing, so the caller can open a Needs-you item instead of starting.
   */
  inject(map: Record<string, string>): Record<string, string> {
    const env: Record<string, string> = {};
    const missing: string[] = [];
    for (const [envVar, name] of Object.entries(map)) {
      const v = this.backend.get(name);
      if (v === null) missing.push(name);
      else env[envVar] = v;
    }
    if (missing.length) throw new MissingSecretsError(missing);
    return env;
  }
}

export class MissingSecretsError extends Error {
  constructor(readonly names: string[]) {
    super(`Missing secrets: ${names.join(', ')}`);
  }
}
