/**
 * One connect dialog for every service (Analytics › Data sources, Settings › Connections, Marketplace › Connectors,
 * the Store tab): the server says what the service needs, the dialog draws it.
 * - browser: sign in through the service's CLI in the browser (./cli-login), with "Change account" once connected;
 * - fields: a value to type (id, token) or a file to drop (a .p8 key, a service-account .json), each kept in the OS
 *   keychain under its name. Values never come back to the screen: only whether each one is stored.
 */
import { CONNECT_NEEDS } from './publish';

export type FieldKind = 'secret' | 'text' | 'file';

export interface FormField {
  /** Keychain name (and env variable). */
  name: string;
  label: string;
  kind: FieldKind;
  /** File types the drop zone takes (".p8", ".json"). */
  accept?: string;
  /** Where to get it. */
  where?: string;
  /** Also stored under these names (an app's own key list may use another name for the same value). */
  aliases?: string[];
  optional?: boolean;
}

export interface ConnectForm {
  id: string;
  title: string;
  description: string;
  /** cli-login id for "Sign in with browser"; `reauth` is the id that switches to another account. */
  browser?: { login: string; reauth: string; note: string } | null;
  fields: FormField[];
  /** After saving: a setting to turn on when every required field is stored (store connect). */
  enable?: string | null;
  docs?: string | null;
}

const fileKind = (name: string): { kind: FieldKind; accept?: string } =>
  /_JSON$/.test(name)
    ? { kind: 'file', accept: '.json,application/json' }
    : /PRIVATE_KEY$|_P8$/.test(name)
      ? { kind: 'file', accept: '.p8,.pem,.key,.txt' }
      : /_ID$|_URL$|_NAME$/.test(name)
        ? { kind: 'text' }
        : { kind: 'secret' };

/** The forms of the built-in connections (Analytics data sources, Settings › Connections). */
export const FORMS: Record<string, ConnectForm> = {
  supabase: {
    id: 'supabase',
    title: 'Supabase',
    description: 'Projects, tables and logs, read-only. Sign in with the browser, or paste a personal access token.',
    browser: {
      login: 'supabase',
      reauth: 'supabase',
      note: 'Through the Supabase CLI: it keeps its own token on this computer.',
    },
    fields: [
      {
        name: 'SUPABASE_ACCESS_TOKEN',
        label: 'Personal access token',
        kind: 'secret',
        where: 'https://supabase.com/dashboard/account/tokens',
        optional: true,
      },
    ],
    docs: 'https://supabase.com/docs/guides/cli/getting-started',
  },
  firebase: {
    id: 'firebase',
    title: 'Firebase',
    description: 'Projects, App Distribution, Crashlytics and Analytics through the Firebase CLI sign-in.',
    browser: {
      login: 'firebase',
      reauth: 'firebase-reauth',
      note: 'Through the Firebase CLI (firebase login): approve in your browser.',
    },
    fields: [],
    docs: 'https://firebase.google.com/docs/cli#sign-in-test-cli',
  },
  github: {
    id: 'github',
    title: 'GitHub',
    description: 'Repositories, pull requests and Actions through the GitHub CLI sign-in.',
    browser: { login: 'github', reauth: 'github', note: 'Through the GitHub CLI (gh auth login --web).' },
    fields: [],
    docs: 'https://cli.github.com/manual/gh_auth_login',
  },
  revenuecat: {
    id: 'revenuecat',
    title: 'RevenueCat',
    description: 'Revenue for Analytics: MRR, subscribers, trials. A read-only v2 secret key.',
    fields: [
      {
        name: 'REVENUECAT_API_KEY',
        label: 'Secret API key (v2, charts_metrics:overview:read)',
        kind: 'secret',
        where: 'https://app.revenuecat.com › Project settings › API keys',
      },
    ],
    docs: 'https://www.revenuecat.com/docs/api-v2',
  },
  clarity: {
    id: 'clarity',
    title: 'Microsoft Clarity',
    description: 'Behaviour for Analytics: rage taps, dead clicks, quick backs, scroll depth (Data Export API).',
    fields: [
      {
        name: 'CLARITY_API_TOKEN',
        label: 'Data Export API token',
        kind: 'secret',
        where: 'https://clarity.microsoft.com › your project › Settings › Data Export',
      },
    ],
    docs: 'https://learn.microsoft.com/en-us/clarity/setup-and-installation/clarity-data-export-api',
  },
  'app-store-connect': {
    id: 'app-store-connect',
    title: 'App Store Connect',
    description: 'Store connect: TestFlight uploads, review status and listings with an App Store Connect API key.',
    fields: CONNECT_NEEDS.apple.map((n) => ({
      name: n.name,
      label: n.what.replace(/^the /, '').replace(/^\w/, (c) => c.toUpperCase()),
      ...fileKind(n.name),
      where: 'App Store Connect › Users and Access › Integrations › App Store Connect API',
    })),
    enable: 'store.connect.apple',
    docs: 'https://developer.apple.com/documentation/appstoreconnectapi/creating-api-keys-for-app-store-connect-api',
  },
  'google-play': {
    id: 'google-play',
    title: 'Google Play Console',
    description: 'Store connect: uploads, tracks, reviews and purchase checks with a service account.',
    fields: CONNECT_NEEDS.google.map((n) => ({
      name: n.name,
      label: 'Service account key (.json)',
      ...fileKind(n.name),
      aliases: ['GOOGLE_PLAY_SERVICE_ACCOUNT_JSON'],
      where:
        'Google Cloud console › IAM › Service accounts › Keys › Add key (JSON); then Play Console › Users and permissions › invite it',
    })),
    enable: 'store.connect.google',
    docs: 'https://developers.google.com/android-publisher/getting_started',
  },
};

/** A connector (Marketplace › Connectors) as a form: its keys as fields, its browser sign-in when it has one. */
export function connectorForm(c: {
  id: string;
  name: string;
  description: string;
  docs: string;
  browser?: string;
  keys: { name: string; label: string; where: string; aliases?: string[] }[];
}): ConnectForm {
  const base = c.browser ? FORMS[c.browser] : undefined;
  return {
    id: `cx:${c.id}`,
    title: c.name,
    description: c.description,
    browser: base?.browser ?? null,
    fields: c.keys.map((k) => ({
      name: k.name,
      label: k.label,
      ...fileKind(k.name),
      where: k.where,
      ...(k.aliases ? { aliases: k.aliases } : {}),
      ...(base?.browser ? { optional: true } : {}),
    })),
    docs: c.docs || null,
  };
}

/** Checks a value before it goes to the keychain: a JSON file must parse, a .p8 must look like a PEM key. */
export function checkValue(f: FormField, value: string): string | null {
  const v = value.trim();
  if (!v) return null;
  if (f.kind === 'file' && /json/.test(f.accept ?? '')) {
    try {
      const j = JSON.parse(v) as { type?: string; client_email?: string };
      if (/SERVICE_ACCOUNT/.test(f.name) && (j.type !== 'service_account' || !j.client_email))
        return `${f.label}: not a service account key (it needs "type": "service_account" and a client_email)`;
    } catch {
      return `${f.label}: the file is not valid JSON`;
    }
  }
  if (f.kind === 'file' && /p8/.test(f.accept ?? '') && !/-----BEGIN [A-Z ]*PRIVATE KEY-----/.test(v))
    return `${f.label}: not a private key file (it starts with -----BEGIN PRIVATE KEY-----)`;
  return null;
}
