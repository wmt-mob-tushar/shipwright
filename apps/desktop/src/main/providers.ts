/**
 * Settings › Providers: every model provider, its health and how traffic flowed to it. Everything is computed
 * from the store (sessions, session first-token times, route decisions, usage windows, account health events,
 * step-cache hits); providers that are not set up are listed honestly as not connected or off, with the CLI
 * version found on this machine. Nothing here starts a CLI session or spends tokens.
 */
import { type Exec, realExec } from '@shipwright/machine';
import { effectiveHealth, MODELS, modelLabel } from '@shipwright/router';
import { type Account, type AccountKind, harnessOfProvider, isFreeKind, lane } from '@shipwright/shared';
import type { Store } from '@shipwright/store';

/** Colour of a provider in the flow, the cards and the 24-hour grid. */
export type FlowHealth = 'healthy' | 'cooling' | 'down' | 'standby';
export type ProviderStatus = FlowHealth | 'off' | 'not-connected';
type Tone = 'qa' | 'research' | 'dev' | 'plan' | 'neutral';

export interface ProviderCard {
  /** Account id, or `slot:<kind>` / `cli:<bin>` for a provider that is not set up. */
  id: string;
  accountId: string | null;
  name: string;
  /** One letter for the badge, and the vendor that colours it. */
  glyph: string;
  vendor: 'anthropic' | 'openai' | 'google' | 'local' | 'other';
  kindLabel: string;
  status: ProviderStatus;
  statusText: string;
  enabled: boolean;
  canToggle: boolean;
  priority: number | null;
  firstTokenMs: number | null;
  errorPct: number | null;
  requestsToday: number;
  /** Requests in the flow window. */
  windowRequests: number;
  meter: { label: string; right: string; pct: number } | null;
  models: string[];
  /** 24 hourly cells, oldest first. */
  hours: FlowHealth[];
}

export interface FlowData {
  windowMin: number;
  total: number;
  apps: { id: string; name: string; color: string; n: number; phase: string | null }[];
  teams: { team: string; label: string; n: number }[];
  links: { from: string; to: string; n: number }[];
  routerMs: number | null;
  /** Calls running right now, each drawn as a moving dotted route app → team → router → provider. */
  live: { id: string; appId: string; team: string; accountId: string; model: string; task: string }[];
}

export interface RequestRow {
  id: string;
  at: string;
  appName: string | null;
  appColor: string | null;
  team: string;
  agent: string;
  model: string;
  claude: boolean;
  provider: string;
  tokens: number | null;
  result: { tone: Tone; text: string };
}

export interface ProvidersOverview {
  summary: { connected: number; healthy: number; cooling: number; notConnected: number; routerMs: number | null };
  providers: ProviderCard[];
  flow: FlowData;
  requests: RequestRow[];
  live: number;
}

export interface DetectedCli {
  bin: string;
  version: string | null;
  onPath: boolean;
}

export interface OverviewDeps {
  store: Store;
  /** Team of a routing role ('rivet' when unknown). */
  teamOf: (role: string) => string;
  /** Agent name of a routing role. */
  roleLabel: (role: string) => string;
  keyStored: (keyName: string) => boolean;
  keySpend: (accountId: string, since: string) => number;
  /** CLIs found on this machine, by binary name (claude, codex, gemini, ollama, …). */
  clis: Record<string, DetectedCli | null>;
  now?: number;
  windowMin?: number;
}

export const TEAM_LABEL: Record<string, string> = {
  rivet: 'Rivet',
  product: 'Product',
  design: 'Design',
  qa: 'QA',
  mobile: 'Mobile',
  backend: 'Backend',
  devops: 'DevOps',
  marketing: 'Marketing',
};

const SLOTS: { kind: AccountKind; name: string; glyph: string; vendor: ProviderCard['vendor']; bin: string }[] = [
  { kind: 'claude_login', name: 'Claude plan', glyph: 'A', vendor: 'anthropic', bin: 'claude' },
  { kind: 'codex_login', name: 'ChatGPT plan', glyph: 'O', vendor: 'openai', bin: 'codex' },
  { kind: 'anthropic_key', name: 'Anthropic API key', glyph: 'A', vendor: 'anthropic', bin: '' },
  { kind: 'openai_key', name: 'OpenAI API key', glyph: 'O', vendor: 'openai', bin: '' },
];

/** CLIs Shipwright can find but has no connector for yet: listed as off, with their version. */
export const OTHER_CLIS: { bin: string; name: string; glyph: string; vendor: ProviderCard['vendor']; kind: string }[] =
  [
    { bin: 'gemini', name: 'Google Gemini', glyph: 'G', vendor: 'google', kind: 'Gemini CLI' },
    { bin: 'ollama', name: 'Ollama', glyph: 'L', vendor: 'local', kind: 'local' },
    { bin: 'opencode', name: 'OpenCode', glyph: 'C', vendor: 'other', kind: 'OpenCode CLI' },
    { bin: 'copilot', name: 'GitHub Copilot', glyph: 'G', vendor: 'other', kind: 'Copilot CLI' },
    { bin: 'kimi', name: 'Kimi', glyph: 'K', vendor: 'other', kind: 'Kimi CLI' },
  ];

const vendorOf = (kind: AccountKind): ProviderCard['vendor'] =>
  kind === 'claude_login' || kind === 'anthropic_key' ? 'anthropic' : 'openai';

export function median(xs: number[]): number | null {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m]! : Math.round((s[m - 1]! + s[m]!) / 2);
}

const hourKey = (ms: number) => new Date(ms).toISOString().slice(0, 13);

/** Health of an hour: failures or a sign-out are down, a limit or cooling is cooling, traffic is healthy. */
export function hourHealth(h: { requests: number; failed: number; limited: number; health: string[] } | undefined) {
  if (!h) return 'standby' as const;
  if (h.failed > 0 || h.health.includes('expired')) return 'down' as const;
  if (h.limited > 0 || h.health.includes('cooling')) return 'cooling' as const;
  return h.requests > 0 ? ('healthy' as const) : ('standby' as const);
}

export function buildOverview(deps: OverviewDeps): ProvidersOverview {
  const { store } = deps;
  const now = deps.now ?? Date.now();
  const windowMin = deps.windowMin ?? 60;
  const day = new Date(now - 24 * 3600_000).toISOString();
  const windowSince = new Date(now - windowMin * 60_000).toISOString();
  const midnight = new Date(now);
  midnight.setHours(0, 0, 0, 0);
  const today = midnight.toISOString();
  const monthStart = `${new Date(now).toISOString().slice(0, 7)}-01`;

  // Free & local providers have their own section (./freeapi), so they are not cards here.
  const accounts = store.accounts().filter((a) => !isFreeKind(a.kind));
  const stats24 = store.providerStats(day);
  const statsToday = store.providerStats(today);
  const statsWin = windowMin === 24 * 60 ? stats24 : store.providerStats(windowSince);
  const hours = store.accountHours(new Date(now - 23 * 3600_000).toISOString().slice(0, 13));
  const usage = store.usage();
  const chains = store.chains();
  const hourKeys = Array.from({ length: 24 }, (_, i) => hourKey(now - (23 - i) * 3600_000));

  const priorityOf = (id: string) => {
    let best: number | null = null;
    for (const steps of Object.values(chains))
      steps.forEach((s, i) => {
        if (s.accountId === id && (best === null || i < best)) best = i;
      });
    return best === null ? null : best + 1;
  };
  const modelsOf = (a: Account) => {
    const fromChains = new Set<string>();
    for (const steps of Object.values(chains)) for (const s of steps) if (s.accountId === a.id) fromChains.add(s.model);
    const provider = vendorOf(a.kind) === 'anthropic' ? 'claude' : 'codex';
    const list = fromChains.size ? [...fromChains] : MODELS.filter((m) => m.provider === provider).map((m) => m.id);
    return list.map(modelLabel);
  };

  const cards: ProviderCard[] = accounts.map((a) => {
    const s24 = stats24[a.id];
    const isLogin = lane(a.kind) === 1;
    const eff = effectiveHealth({ health: a.health, coolingUntil: a.coolingUntil, failures: 0 }, now);
    const keyMissing = !isLogin && !!a.keyName && !deps.keyStored(a.keyName);
    let status: ProviderStatus;
    let statusText: string;
    if (eff === 'paused') {
      status = 'off';
      statusText = 'Off · paused';
    } else if (eff === 'expired') {
      status = 'down';
      statusText = 'Signed out · sign in again';
    } else if (keyMissing) {
      status = 'down';
      statusText = 'Key missing from the keychain';
    } else if (eff === 'cooling') {
      const s = a.coolingUntil ? Math.max(0, Math.round((Date.parse(a.coolingUntil) - now) / 1000)) : null;
      status = 'cooling';
      statusText =
        s === null ? 'Cooling down' : `Cooling down · retry in ${s < 120 ? `${s} s` : `${Math.round(s / 60)} min`}`;
    } else if (eff === 'retrying') {
      status = 'cooling';
      statusText = 'Retrying';
    } else {
      status = 'healthy';
      statusText = 'Healthy';
    }
    let meter: ProviderCard['meter'] = null;
    if (isLogin) {
      const w = usage.find((u) => u.accountId === a.id && u.window === '5h');
      meter = w
        ? { label: '5-hour window', right: `${Math.round(w.usedPct)}%`, pct: w.usedPct }
        : { label: '5-hour window · not read yet', right: '—', pct: 0 };
    } else {
      const spent = deps.keySpend(a.id, monthStart);
      meter = a.monthCapUsd
        ? {
            label: `$${spent.toFixed(spent < 10 ? 2 : 0)} of $${a.monthCapUsd}`,
            right: `${Math.round((spent / a.monthCapUsd) * 100)}%`,
            pct: (spent / a.monthCapUsd) * 100,
          }
        : { label: `$${spent.toFixed(2)} this month · no cap`, right: '—', pct: 0 };
    }
    const byHour = new Map(hours.filter((h) => h.accountId === a.id).map((h) => [h.hour, h]));
    return {
      id: a.id,
      accountId: a.id,
      name: a.label,
      glyph: vendorOf(a.kind) === 'anthropic' ? 'A' : 'O',
      vendor: vendorOf(a.kind),
      kindLabel: isLogin ? `plan · Lane 1${a.plan ? ` · ${a.plan}` : ''}` : 'API key · Lane 2',
      status,
      statusText,
      enabled: eff !== 'paused',
      canToggle: true,
      priority: priorityOf(a.id),
      firstTokenMs: median(s24?.firstTokenMs ?? []),
      errorPct: s24?.requests ? ((s24.failed + s24.limited) / s24.requests) * 100 : null,
      requestsToday: statsToday[a.id]?.requests ?? 0,
      windowRequests: statsWin[a.id]?.requests ?? 0,
      meter,
      models: modelsOf(a),
      hours: hourKeys.map((k) => hourHealth(byHour.get(k))),
    };
  });

  // Providers that are not set up: a missing plan login is "not connected"; a missing key is just off.
  for (const slot of SLOTS) {
    if (accounts.some((a) => a.kind === slot.kind)) continue;
    const login = lane(slot.kind) === 1;
    const cli = slot.bin ? deps.clis[slot.bin] : null;
    const provider = slot.vendor === 'anthropic' ? 'claude' : 'codex';
    cards.push({
      id: `slot:${slot.kind}`,
      accountId: null,
      name: slot.name,
      glyph: slot.glyph,
      vendor: slot.vendor,
      kindLabel: login ? `plan · ${slot.bin === 'claude' ? 'Claude Code' : 'Codex CLI'}` : 'API key · Lane 2',
      status: login ? 'not-connected' : 'off',
      statusText: login ? 'Not connected' : 'No key added',
      enabled: false,
      canToggle: false,
      priority: null,
      firstTokenMs: null,
      errorPct: null,
      requestsToday: 0,
      windowRequests: 0,
      meter: {
        label: login
          ? cli
            ? `${slot.bin} ${cli.version ?? '?'} found${cli.onPath ? '' : ' · not on PATH'} · not signed in`
            : `${slot.bin} not installed`
          : 'add a key in Settings › Harnesses',
        right: '0%',
        pct: 0,
      },
      models: MODELS.filter((m) => m.provider === provider)
        .slice(0, 3)
        .map((m) => m.label),
      hours: hourKeys.map(() => (login ? 'down' : 'standby')),
    });
  }
  for (const o of OTHER_CLIS) {
    const cli = deps.clis[o.bin];
    if (!cli) continue;
    cards.push({
      id: `cli:${o.bin}`,
      accountId: null,
      name: o.name,
      glyph: o.glyph,
      vendor: o.vendor,
      kindLabel: `${o.kind} · ${o.bin} ${cli.version ?? '?'}`,
      status: 'off',
      // Gemini CLI, OpenCode, Kimi and Ollama have adapters now: they work once a login is added in Harnesses.
      statusText: harnessOfProvider(o.bin) ? 'Found · add a login in Harnesses' : 'Found · no connector yet',
      enabled: false,
      canToggle: false,
      priority: null,
      firstTokenMs: null,
      errorPct: null,
      requestsToday: 0,
      windowRequests: 0,
      meter: null,
      models: [],
      hours: hourKeys.map(() => 'standby'),
    });
  }

  // ---------- flow: apps → agent teams → router → providers ----------
  const apps = store.apps();
  // Calls running now: a long one that started before the window still shows (its route counts once).
  const running = store.sessions({ limit: 60 }).filter((x) => ['starting', 'running', 'pausing'].includes(x.state));
  const flows = [
    ...store.routeFlows(windowSince),
    ...running
      .filter((x) => x.startedAt < windowSince)
      .map((x) => ({ appId: x.appId, role: x.role, accountId: x.accountId, n: 1 })),
  ];
  const appN = new Map<string, number>();
  const teamN = new Map<string, number>();
  const links = new Map<string, number>();
  const add = (m: Map<string, number>, k: string, n: number) => m.set(k, (m.get(k) ?? 0) + n);
  for (const f of flows) {
    const app = f.appId ?? 'none';
    const team = deps.teamOf(f.role);
    add(appN, app, f.n);
    add(teamN, team, f.n);
    add(links, `app:${app}|team:${team}`, f.n);
    add(links, `team:${team}|router`, f.n);
    add(links, `router|prov:${f.accountId}`, f.n);
  }
  const total = flows.reduce((a, f) => a + f.n, 0);
  const routerMs = median(store.launchTimes(day));
  const phaseOf = (id: string) => {
    const s = store.sessions({ appId: id, limit: 1 })[0];
    return s ? (/^(P\d+ \w+)/.exec(s.task)?.[1] ?? null) : null;
  };
  const flow: FlowData = {
    windowMin,
    total,
    apps: [
      ...apps
        .filter((a) => a.status !== 'stopped' || appN.has(a.id))
        .map((a) => ({ id: a.id, name: a.name, color: a.color, n: appN.get(a.id) ?? 0, phase: phaseOf(a.id) })),
      ...(appN.has('none')
        ? [{ id: 'none', name: 'Shipwright', color: '#17171B', n: appN.get('none')!, phase: null }]
        : []),
    ].sort((a, b) => b.n - a.n),
    teams: [...teamN.entries()]
      .map(([team, n]) => ({ team, label: TEAM_LABEL[team] ?? team, n }))
      .sort((a, b) => b.n - a.n),
    links: [...links.entries()].map(([k, n]) => {
      const [from, to] = k.split('|') as [string, string];
      return { from, to, n };
    }),
    routerMs,
    live: running.map((x) => ({
      id: x.id,
      appId: x.appId ?? 'none',
      team: deps.teamOf(x.role),
      accountId: x.accountId,
      model: x.model,
      task: x.task,
    })),
  };

  // ---------- live requests: sessions, step-cache hits and waits, newest first ----------
  const appById = new Map(apps.map((a) => [a.id, a]));
  const accById = new Map(accounts.map((a) => [a.id, a]));
  const recent = store.sessions({ limit: 40 });
  const children = new Set(recent.filter((s) => s.parentId && s.lineage === 'handoff').map((s) => s.parentId));
  const limited = new Set(
    store
      .events({ type: 'session.limited', limit: 200 })
      .map((e) => String(e.subject))
      .filter(Boolean),
  );
  const rows: RequestRow[] = recent.map((s) => {
    const app = s.appId ? appById.get(s.appId) : undefined;
    const acc = accById.get(s.accountId)?.label ?? s.accountId;
    const parent = s.parentId && s.lineage === 'handoff' ? store.session(s.parentId) : undefined;
    const parentAcc = parent ? (accById.get(parent.accountId)?.label ?? parent.accountId) : null;
    let result: RequestRow['result'];
    if (limited.has(s.id))
      result = children.has(s.id)
        ? { tone: 'research', text: '429 → retried' }
        : { tone: 'research', text: '429 · waiting' };
    else if (s.state === 'failed') result = { tone: 'dev', text: 'failed' };
    else if (['queued', 'starting', 'running', 'pausing'].includes(s.state))
      result = { tone: 'plan', text: 'streaming' };
    else if (s.state === 'ended') result = { tone: 'qa', text: 'ok' };
    else result = { tone: 'neutral', text: s.state };
    return {
      id: s.id,
      at: s.startedAt,
      appName: app?.name ?? null,
      appColor: app?.color ?? null,
      team: deps.teamOf(s.role),
      agent: deps.roleLabel(s.role),
      model: modelLabel(s.model),
      claude: s.cli === 'claude',
      provider: parentAcc && parentAcc !== acc ? `${parentAcc} → ${acc}` : acc,
      tokens: s.freshTokens + s.cacheReadTokens + s.outputTokens,
      result,
    };
  });
  for (const e of store.events({ type: 'pipeline.step_cached', limit: 20 })) {
    let d: { step?: string; sessionId?: string; tokens?: number } = {};
    try {
      d = JSON.parse(String(e.data));
    } catch {
      /* skip */
    }
    const src = d.sessionId ? store.session(d.sessionId) : undefined;
    const app = e.app_id ? appById.get(String(e.app_id)) : undefined;
    rows.push({
      id: `cache:${e.seq}`,
      at: String(e.at),
      appName: app?.name ?? null,
      appColor: app?.color ?? null,
      team: src ? deps.teamOf(src.role) : 'rivet',
      agent: src ? deps.roleLabel(src.role) : String(d.step ?? 'step'),
      model: src ? modelLabel(src.model) : '—',
      claude: src?.cli === 'claude',
      provider: src ? (accById.get(src.accountId)?.label ?? src.accountId) : '—',
      tokens: d.tokens ?? null,
      result: { tone: 'qa', text: 'cache hit' },
    });
  }
  for (const d of store.decisions(30).filter((x) => x.kind === 'wait')) {
    const app = d.appId ? appById.get(d.appId) : undefined;
    const blocked = d.reasons.find((r) => r.factor === 'blocked');
    rows.push({
      id: `wait:${d.at}:${d.role}`,
      at: d.at,
      appName: app?.name ?? null,
      appColor: app?.color ?? null,
      team: deps.teamOf(d.role),
      agent: deps.roleLabel(d.role),
      model: '—',
      claude: false,
      provider: '—',
      tokens: null,
      result: { tone: 'dev', text: blocked ? 'no provider → waiting' : 'waiting for capacity' },
    });
  }
  rows.sort((a, b) => b.at.localeCompare(a.at));

  const connected = cards.filter((c) => c.accountId);
  return {
    summary: {
      connected: connected.length,
      healthy: connected.filter((c) => c.status === 'healthy').length,
      cooling: connected.filter((c) => c.status === 'cooling').length,
      notConnected: cards.filter((c) => c.status === 'not-connected' || c.status === 'down').length,
      routerMs,
    },
    providers: cards,
    flow,
    requests: rows.slice(0, 12),
    live: recent.filter((s) => ['starting', 'running'].includes(s.state)).length,
  };
}

const VERSION = /\d+\.\d+(\.\d+)?/;

/** Finds the provider CLIs on this machine (cached for 5 minutes: `--version` can take seconds). */
export function cliDetector(
  resolveBin: (name: string) => string | null,
  onPath: (name: string) => boolean,
  exec: Exec = realExec,
) {
  let cache: { at: number; value: Promise<Record<string, DetectedCli | null>> } | null = null;
  const bins = ['claude', 'codex', ...OTHER_CLIS.map((o) => o.bin)];
  const run = async () => {
    const out: Record<string, DetectedCli | null> = {};
    await Promise.all(
      bins.map(async (bin) => {
        const path = resolveBin(bin);
        if (!path) {
          out[bin] = null;
          return;
        }
        const r = await exec(path, ['--version'], { timeoutMs: 8000 });
        out[bin] = { bin, version: VERSION.exec(`${r.stdout}\n${r.stderr}`)?.[0] ?? null, onPath: onPath(bin) };
      }),
    );
    return out;
  };
  return (fresh = false) => {
    if (!cache || fresh || Date.now() - cache.at > 5 * 60_000) cache = { at: Date.now(), value: run() };
    return cache.value;
  };
}
