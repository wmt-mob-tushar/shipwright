/**
 * Activity dashboard: every event in the log (sessions, routing, accounts, Needs-you, the session doctor, apps and
 * configuration) as readable rows with a link to the exact page, plus counts per category and per hour.
 * Pure functions over the store's event log; `activity.*` in ./api serves them and streams new events live.
 */
import type { Store } from '@shipwright/store';

export const CATEGORIES = ['sessions', 'routing', 'accounts', 'needs', 'doctor', 'apps', 'config'] as const;
export type ActivityCategory = (typeof CATEGORIES)[number];

/** Type prefixes per category. `config` (every settings and role save) is noisy, so the screen hides it by default. */
const PREFIXES: Record<ActivityCategory, string[]> = {
  sessions: ['session.'],
  routing: ['route.', 'chain.'],
  accounts: ['account.'],
  needs: ['needs.'],
  doctor: ['doctor.'],
  apps: ['app.', 'pipeline.', 'gate.'],
  config: ['setting.', 'role.'],
};

export function categoryOf(type: string): ActivityCategory {
  for (const c of CATEGORIES) if (PREFIXES[c].some((p) => type.startsWith(p))) return c;
  return 'apps';
}

export type Tone = 'ok' | 'warn' | 'bad' | 'info';

export interface ActivityItem {
  seq: number;
  at: string;
  type: string;
  category: ActivityCategory;
  appId: string | null;
  subject: string | null;
  /** The role (agent) the event is about, when there is one. */
  role: string | null;
  title: string;
  detail: string;
  tone: Tone;
  link: string | null;
}

type Row = Record<string, unknown>;
const str = (v: unknown) => (typeof v === 'string' && v ? v : null);
const parse = (v: unknown): Record<string, unknown> => {
  try {
    const d = JSON.parse(String(v ?? '{}'));
    return d && typeof d === 'object' ? (d as Record<string, unknown>) : {};
  } catch {
    return {};
  }
};
const firstReason = (d: Record<string, unknown>) => {
  const r = Array.isArray(d.reasons) ? (d.reasons as { text?: string }[]) : [];
  return r
    .map((x) => x?.text)
    .filter(Boolean)
    .slice(0, 2)
    .join(' · ');
};
const picked = (d: Record<string, unknown>) => {
  const p = d.picked as { accountId?: string; model?: string } | null | undefined;
  return p?.model ? `${p.model}${p.accountId ? ` on ${p.accountId}` : ''}` : null;
};

/** One readable row for an event. */
export function describe(r: Row): ActivityItem {
  const type = String(r.type);
  const d = parse(r.data);
  const subject = str(r.subject);
  const appId = str(r.app_id);
  const role = str(r.s_role) ?? str(d.role) ?? (type.startsWith('route.') || type.startsWith('role.') ? subject : null);
  const task = str(r.s_task) ?? str(d.task);
  const who = [role, task].filter(Boolean).join(' · ') || subject || '';
  const model = str(r.s_model) ?? str(d.model);
  const sessionLink = subject?.startsWith('ses_') ? `/agents/sessions?id=${subject}` : null;
  const base = { seq: Number(r.seq), at: String(r.at), type, category: categoryOf(type), appId, subject, role };
  const row = (title: string, detail: string, tone: Tone, link: string | null): ActivityItem => ({
    ...base,
    title,
    detail,
    tone,
    link,
  });

  switch (type) {
    case 'session.queued':
      return row('Session queued', who, 'info', sessionLink);
    case 'session.started':
      return row('Session started', [who, model && `· ${model}`].filter(Boolean).join(' '), 'ok', sessionLink);
    case 'session.ended':
      return row('Session finished', who, 'ok', sessionLink);
    case 'session.failed':
      return row('Session failed', who, 'bad', sessionLink);
    case 'session.stopped':
      return row('Session stopped', who, 'warn', sessionLink);
    case 'session.interrupted':
      return row('Session interrupted', who, 'warn', sessionLink);
    case 'session.limited':
      return row('Hit a usage limit', who, 'warn', sessionLink);
    case 'session.waiting':
      return row('Waiting for capacity', who, 'warn', sessionLink);
    case 'session.retry_scheduled':
      return row('Retry scheduled', who, 'warn', sessionLink);
    case 'session.handed_off':
    case 'session.cold_resume_handoff':
      return row('Handed off to another account', who, 'warn', sessionLink);
    case 'session.message':
      return row(
        'You sent a message',
        `${who}${str(d.text) ? ` — ${String(d.text).slice(-140)}` : ''}`,
        'info',
        sessionLink,
      );
    case 'route.decided':
      return row('Router picked', `${who}${picked(d) ? ` → ${picked(d)}` : ''}`, 'info', null);
    case 'route.fallback':
      return row('Router fell back', `${who}${picked(d) ? ` → ${picked(d)}` : ''} · ${firstReason(d)}`, 'warn', null);
    case 'route.wait':
      return row('Router is waiting', `${who} · ${firstReason(d)}`, 'warn', null);
    case 'chain.updated':
      return row('Fallback chain changed', subject ?? '', 'info', '/routing');
    case 'account.added':
      return row('Account added', str(d.label) ?? subject ?? '', 'ok', '/accounts');
    case 'account.removed':
      return row('Account removed', subject ?? '', 'warn', '/accounts');
    case 'account.health': {
      const h = str(d.health) ?? '';
      return row(`Account ${h || 'health changed'}`, subject ?? '', h === 'healthy' ? 'ok' : 'warn', '/accounts');
    }
    case 'needs.opened':
      return row(
        'Needs you',
        `${str(d.title) ?? ''}${str(d.type) ? ` (${d.type})` : ''}`,
        'warn',
        appId ? `/apps/${appId}` : '/',
      );
    case 'needs.resolved':
      return row('Needs-you item resolved', subject ?? '', 'ok', appId ? `/apps/${appId}` : '/');
    case 'doctor.action':
      return row(
        `Doctor: ${str(d.cls) ?? 'action'} → ${str(d.action) ?? ''}`,
        str(d.text) ?? '',
        d.action === 'skipped' ? 'info' : 'warn',
        str(d.sessionId) ? `/agents/sessions?id=${d.sessionId}` : sessionLink,
      );
    case 'app.registered':
      return row('App created', str(d.name) ?? subject ?? '', 'ok', appId ? `/apps/${appId}` : null);
    case 'setting.updated':
      return row('Setting saved', str(d.key) ?? '', 'info', '/settings');
    case 'role.updated':
      return row('Role settings saved', str(d.label) ?? subject ?? '', 'info', '/models');
    default:
      return row(type, who, 'info', sessionLink ?? (appId ? `/apps/${appId}` : null));
  }
}

export interface ActivityFilter {
  appId?: string | null;
  categories?: ActivityCategory[];
  q?: string;
  before?: number;
  limit?: number;
}

const prefixesFor = (cats?: ActivityCategory[]) =>
  (cats?.length ? cats : CATEGORIES.filter((c) => c !== 'config')).flatMap((c) => PREFIXES[c]);

/** A page of rows, newest first; `next` is the cursor for older rows. */
export function activityPage(store: Store, f: ActivityFilter = {}) {
  const limit = Math.min(Math.max(f.limit ?? 100, 1), 500);
  const q = f.q?.trim().toLowerCase();
  if (!q) {
    const items = store
      .activityRows({ appId: f.appId ?? null, prefixes: prefixesFor(f.categories), before: f.before, limit })
      .map(describe);
    return { items, next: items.length === limit ? (items.at(-1)?.seq ?? null) : null };
  }
  // Search what you read on screen (title, detail, type, agent), not the raw event data: scan recent events.
  const items: ActivityItem[] = [];
  let before = f.before;
  for (let page = 0; page < 10 && items.length < limit; page++) {
    const rows = store.activityRows({
      appId: f.appId ?? null,
      prefixes: prefixesFor(f.categories),
      before,
      limit: 1000,
    });
    for (const r of rows) {
      const it = describe(r);
      if (`${it.title} ${it.detail} ${it.type} ${it.role ?? ''}`.toLowerCase().includes(q)) items.push(it);
      if (items.length === limit) break;
    }
    if (rows.length < 1000) break;
    before = Number(rows.at(-1)?.seq);
  }
  return { items, next: items.length === limit ? (items.at(-1)?.seq ?? null) : null };
}

/** Counts for the header: per category, per hour (with problems), and the headline numbers. */
export function activityStats(store: Store, f: { appId?: string | null; hours?: number; now?: Date } = {}) {
  const hours = Math.min(Math.max(f.hours ?? 24, 1), 24 * 14);
  const now = f.now ?? new Date();
  const since = new Date(now.getTime() - hours * 3_600_000).toISOString();
  const rows = store.activityRows({ appId: f.appId ?? null, since, limit: 20000 });
  const byCategory = Object.fromEntries(CATEGORIES.map((c) => [c, 0])) as Record<ActivityCategory, number>;
  const slots = new Map<string, { hour: string; count: number; problems: number }>();
  for (let i = hours - 1; i >= 0; i--) {
    const h = new Date(now.getTime() - i * 3_600_000).toISOString().slice(0, 13);
    slots.set(h, { hour: `${h}:00:00.000Z`, count: 0, problems: 0 });
  }
  let started = 0;
  let failed = 0;
  let fallbacks = 0;
  let waits = 0;
  let needs = 0;
  let doctor = 0;
  for (const r of rows) {
    const type = String(r.type);
    const cat = categoryOf(type);
    byCategory[cat]++;
    if (cat === 'config') continue;
    const item = describe(r);
    const slot = slots.get(String(r.at).slice(0, 13));
    if (slot) {
      slot.count++;
      if (item.tone === 'bad' || item.tone === 'warn') slot.problems++;
    }
    if (type === 'session.started') started++;
    else if (type === 'session.failed') failed++;
    else if (type === 'route.fallback' || type === 'session.handed_off') fallbacks++;
    else if (type === 'route.wait') waits++;
    else if (type === 'needs.opened') needs++;
    else if (type === 'doctor.action') doctor++;
  }
  return { since, hours, byCategory, byHour: [...slots.values()], started, failed, fallbacks, waits, needs, doctor };
}
