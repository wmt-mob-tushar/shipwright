/**
 * Tool health: when an agent's MCP tool is not working (failed to start, wants sign-in, a key, or hit a rate limit),
 * or could not be attached at all (its program is missing), you get one Needs-you card and a notification saying
 * what it needs. A key the tool can use becomes a SECRET card ("Add to keychain"). One card per app, tool and kind
 * while it is open; a dismissed one comes back at most every 6 hours.
 */
import type { ToolProblem } from '@shipwright/sessions';
import type { Store } from '@shipwright/store';

export interface ToolInfo {
  label: string;
  /** Keychain secret the tool reads, when it takes one (rate limits, private docs). */
  secret?: string;
  /** Where to fix it in Shipwright when it is not a key. */
  fix: string;
  link: string;
}

export const TOOL_INFO: Record<string, ToolInfo> = {
  context7: {
    label: 'Context7 (library docs)',
    secret: 'CONTEXT7_API_KEY',
    fix: 'Check Settings › Keychain (CONTEXT7_API_KEY) and that npx works in a terminal.',
    link: '/settings/keychain',
  },
  pencil: {
    label: 'Pencil',
    fix: 'Open the Pencil app with a document; design steps draw in the document it has open.',
    link: '/settings/crew',
  },
  device: {
    label: 'Device tools',
    fix: 'Connect a device or start an emulator, then check Device lab.',
    link: '/devices',
  },
  codegraph: {
    label: 'CodeGraph',
    fix: 'Run `codegraph index` in the app folder, or check that codegraph is on PATH.',
    link: '/settings/crew',
  },
};

const RECUR_MS = 6 * 60 * 60_000;

export type ToolIssue = Omit<ToolProblem, 'sessionId' | 'task' | 'kind'> & {
  sessionId?: string;
  task?: string;
  kind: ToolProblem['kind'] | 'missing';
};

export function reportToolProblem(
  store: Store,
  hasSecret: (name: string) => boolean,
  p: ToolIssue,
): 'card' | 'duplicate' | 'ignored' {
  const info = TOOL_INFO[p.server] ?? { label: p.server, fix: 'Check Settings › Crew setup.', link: '/settings/crew' };
  // A plain tool error with no sign of a key, limit or start-up failure is the agent's business, not yours.
  if (p.kind === 'error') return 'ignored';
  const wantsKey =
    !!info.secret && (p.kind === 'key' || p.kind === 'limit' || p.kind === 'needs-auth') && !hasSecret(info.secret);
  const title = wantsKey
    ? `${info.label} needs an API key`
    : p.kind === 'missing'
      ? `${info.label} could not be attached`
      : p.kind === 'limit'
        ? `${info.label} hit its rate limit`
        : p.kind === 'key' || p.kind === 'needs-auth'
          ? `${info.label} refused its key or sign-in`
          : `${info.label} is not working`;
  // One open card per app and title; a closed one recurs at most every 6 hours.
  if (store.needs().some((n) => n.appId === (p.appId ?? null) && n.title === title)) return 'duplicate';
  const key = `tools.problem.${p.appId ?? 'none'}.${p.server}.${p.kind}`;
  const last = store.getSetting<number>(key, 0);
  if (Date.now() - last < RECUR_MS) return 'duplicate';
  store.setSetting(key, Date.now());
  const where = p.task ? ` (${p.task})` : '';
  const detail = wantsKey
    ? `Agents use ${info.label} without a key on free limits, and it refused or limited them${where}: ${p.detail.slice(0, 200)}. Add ${info.secret} and every later session gets it.`
    : p.kind === 'missing'
      ? `${p.detail} ${info.fix}`
      : `${p.detail.slice(0, 240)}${where}. ${info.fix}`;
  store.openNeed({
    appId: p.appId ?? null,
    type: wantsKey ? 'SECRET' : 'HUMAN_ONLY',
    title,
    detail,
    secretName: wantsKey ? (info.secret ?? null) : null,
    link: wantsKey ? '/settings/keychain' : info.link,
  });
  store.notify({
    appId: p.appId ?? null,
    source: 'Tools',
    text: `${title}${where}.`,
    link: wantsKey ? '/settings/keychain' : info.link,
  });
  return 'card';
}
