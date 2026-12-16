/**
 * Who a plan login belongs to, read from the CLI's own files on this machine (never sent anywhere):
 * Claude Code keeps the signed-in account in <config>/.claude.json (~/.claude.json for the default ~/.claude);
 * Codex keeps an OpenID id_token in <CODEX_HOME>/auth.json.
 */
import { readFileSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';

export interface LoginIdentity {
  email: string | null;
  name: string | null;
  /** Plan or seat as the CLI reports it, e.g. "max", "plus", "team". */
  plan: string | null;
  org: string | null;
  /**
   * The organisation or workspace the login uses (Claude organizationUuid, ChatGPT chatgpt_account_id). One email can
   * hold several (ChatGPT Pro and a Business workspace, a personal and a team Claude org); each has its own limits.
   */
  orgId: string | null;
}

/**
 * ChatGPT plan types as the id_token spells them, under the names people know: "team" is ChatGPT Business (renamed
 * from Team), so a Business workspace never shows as Pro or Team.
 */
const CHATGPT_PLAN: Record<string, string> = {
  free: 'Free',
  go: 'Go',
  plus: 'Plus',
  pro: 'Pro',
  team: 'Business',
  business: 'Business',
  enterprise: 'Enterprise',
  edu: 'Edu',
};
export const chatgptPlan = (raw: string | null): string | null =>
  raw ? (CHATGPT_PLAN[raw.toLowerCase()] ?? raw.charAt(0).toUpperCase() + raw.slice(1)) : null;

/**
 * The name a login gets from what it signed in to, e.g. "ChatGPT Business", "Claude Max 20x"; null when the plan is
 * unknown.
 */
export function planName(kind: string, id: LoginIdentity | null): string | null {
  if (!id?.plan) return null;
  const plan = id.plan.charAt(0).toUpperCase() + id.plan.slice(1);
  if (kind === 'codex_login') return `ChatGPT ${plan}`;
  if (kind === 'claude_login') return `Claude ${plan}`;
  return null;
}

/** Names the add dialog gives a login before anyone knows its plan; Shipwright renames these once it does. */
export const DEFAULT_LOGIN_LABELS = ['ChatGPT Pro', 'ChatGPT login', 'Claude Team seat', 'Claude login'];

/** Same account = same email in the same organisation or workspace. Null when the email is unknown. */
export const identityKey = (id: LoginIdentity | null): string | null =>
  id?.email ? `${id.email.toLowerCase()}#${id.orgId ?? ''}` : null;

/** For messages: the email with the workspace or plan that tells two logins of one email apart. */
export const identityText = (id: LoginIdentity | null): string => {
  if (!id?.email) return 'an unknown account';
  const extra = [id.org, id.plan].filter(Boolean).join(', ');
  return extra ? `${id.email} (${extra})` : id.email;
};

const cache = new Map<string, { mtime: number; id: LoginIdentity | null }>();

function cached(file: string, read: () => LoginIdentity | null): LoginIdentity | null {
  let mtime: number;
  try {
    mtime = statSync(file).mtimeMs;
  } catch {
    return null;
  }
  const hit = cache.get(file);
  if (hit && hit.mtime === mtime) return hit.id;
  let id: LoginIdentity | null = null;
  try {
    id = read();
  } catch {
    id = null;
  }
  cache.set(file, { mtime, id });
  return id;
}

const str = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v.trim() : null);

export function claudeIdentity(configDir: string): LoginIdentity | null {
  const dir = configDir.replace(/\/+$/, '');
  const file = dir === join(homedir(), '.claude') ? join(dirname(dir), '.claude.json') : join(dir, '.claude.json');
  return cached(file, () => {
    const o = JSON.parse(readFileSync(file, 'utf8'))?.oauthAccount;
    if (!o) return null;
    const tier = str(o.userRateLimitTier) ?? str(o.organizationRateLimitTier);
    return {
      email: str(o.emailAddress),
      name: str(o.displayName) ?? str(o.fullName),
      plan: tier ? tier.replace(/^default_claude_/, '').replace(/_/g, ' ') : str(o.billingType),
      org: str(o.organizationName),
      orgId: str(o.organizationUuid),
    };
  });
}

export function codexIdentity(codexHome: string): LoginIdentity | null {
  const file = join(codexHome, 'auth.json');
  return cached(file, () => {
    const t = JSON.parse(readFileSync(file, 'utf8'))?.tokens?.id_token;
    const part = typeof t === 'string' ? t.split('.')[1] : undefined;
    if (!part) return null;
    const c = JSON.parse(Buffer.from(part, 'base64url').toString('utf8'));
    const auth = c['https://api.openai.com/auth'] ?? {};
    const org = Array.isArray(auth.organizations)
      ? auth.organizations.find((x: { is_default?: boolean }) => x?.is_default)
      : null;
    return {
      email: str(c.email),
      name: str(c.name),
      plan: chatgptPlan(str(auth.chatgpt_plan_type)),
      org: str(org?.title),
      // The ChatGPT workspace: Pro (personal) and a Business workspace on one email differ here.
      orgId: str(auth.chatgpt_account_id) ?? str(org?.id),
    };
  });
}

/** Gemini CLI keeps the signed-in Google account in <home>/.gemini/google_accounts.json ({active: email}). */
export function geminiIdentity(dir: string): LoginIdentity | null {
  const file = join(dir, 'google_accounts.json');
  return cached(file, () => {
    const email = str(JSON.parse(readFileSync(file, 'utf8'))?.active);
    return email ? { email, name: null, plan: null, org: null, orgId: null } : null;
  });
}

/** OpenCode's auth.json holds one entry per provider; only the provider names are read (never the keys). */
export function opencodeIdentity(dir: string): LoginIdentity | null {
  const file = join(dir, 'auth.json');
  return cached(file, () => {
    const names = Object.keys(JSON.parse(readFileSync(file, 'utf8')) ?? {});
    return names.length ? { email: null, name: null, plan: null, org: names.join(', '), orgId: null } : null;
  });
}

export function identityOf(kind: string, configDir: string | null): LoginIdentity | null {
  if (!configDir) return null;
  if (kind === 'claude_login') return claudeIdentity(configDir);
  if (kind === 'codex_login') return codexIdentity(configDir);
  if (kind === 'gemini_login') return geminiIdentity(configDir);
  if (kind === 'opencode_login') return opencodeIdentity(configDir);
  return null;
}

/** A ChatGPT workspace one email belongs to (Personal, a Business workspace…), with its own plan and limits. */
export interface Workspace {
  id: string;
  name: string;
  plan: string | null;
  personal: boolean;
}

/** The workspaces in ChatGPT's account check (the list the sign-in page offers), Business ones first. */
export function parseChatgptWorkspaces(body: unknown): Workspace[] {
  const accounts = (body as { accounts?: Record<string, { account?: Record<string, unknown> }> })?.accounts ?? {};
  const out: Workspace[] = [];
  for (const [key, v] of Object.entries(accounts)) {
    const a = v?.account ?? {};
    const id = str(a.account_id) ?? (key === 'default' ? null : key);
    if (!id || out.some((w) => w.id === id)) continue;
    const personal = a.structure === 'personal';
    out.push({
      id,
      name: personal ? 'Personal' : (str(a.name) ?? 'Workspace'),
      plan: chatgptPlan(str(a.plan_type)),
      personal,
    });
  }
  return out.sort((x, y) => Number(x.personal) - Number(y.personal) || x.name.localeCompare(y.name));
}

/**
 * Every ChatGPT workspace the login's email belongs to, asked from ChatGPT with the login's own token (nothing else
 * is sent). Throws when the login has no token or ChatGPT refuses.
 */
export async function fetchChatgptWorkspaces(codexHome: string, get: typeof fetch = fetch): Promise<Workspace[]> {
  const t = JSON.parse(readFileSync(join(codexHome, 'auth.json'), 'utf8'))?.tokens ?? {};
  if (typeof t.access_token !== 'string') throw new Error('This login has no ChatGPT sign-in');
  const r = await get('https://chatgpt.com/backend-api/accounts/check/v4-2023-04-27', {
    headers: {
      Authorization: `Bearer ${t.access_token}`,
      ...(typeof t.account_id === 'string' ? { 'chatgpt-account-id': t.account_id } : {}),
      originator: 'codex_cli_rs',
    },
    signal: AbortSignal.timeout(20_000),
  });
  if (!r.ok) throw new Error(`ChatGPT answered ${r.status}`);
  return parseChatgptWorkspaces(await r.json());
}
