/**
 * Admin panel and analytics plan, generated from the module contracts (P3) and read back by Shipwright's Analytics
 * and "Admin & config" views. Pure functions over files: no network, no tokens.
 *
 * A module contract (docs/05-modules/<id>.md) may declare, in its front matter or under a `## Admin` / `## Analytics`
 * heading:
 *
 *   admin:
 *     entities: [listings, orders]          # CRUD tables in the admin panel
 *     moderation: [reviews]                 # a moderation queue
 *     actions: [refunds, push-notifications]
 *     config:
 *       - max_photos: int = 5 # Photos per listing
 *       - new_checkout: flag = false # Feature flag
 *   analytics:
 *     events:
 *       - listing_created: listing_id, price
 *     funnel: [app_open, signup_done, listing_created]
 *
 * The admin module aggregates every module's needs (CRUD per entity, moderation, config and flags, user management,
 * audit log); docs/04-architecture/analytics.md lists every event and funnel for P5 to implement.
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { AppStack } from '@shipwright/library';

// ---------- decision ----------

export type AdminAnswer = 'auto' | 'yes' | 'no';

/** Signals that an app needs people to manage it from a web panel. */
export const ADMIN_TRIGGERS: { reason: string; re: RegExp }[] = [
  { reason: 'marketplace', re: /\b(marketplace|vendors?|sellers?|listings?|buyers? and sellers?)\b/i },
  {
    reason: 'user content',
    re: /\b(posts?|feeds?|articles?|recipes?|comments?|user[- ]generated|ugc|community|forums?|moderat\w*|uploads?)\b/i,
  },
  {
    reason: 'multi-user',
    re: /\b(households?|famil(?:y|ies)|teams?|organi[sz]ations?|workspaces?|multi[- ]user|shared with|members?|roles?)\b/i,
  },
  {
    reason: 'payments',
    re: /\b(payments?|subscriptions?|checkout|purchases?|refunds?|billing|paywall|orders?|bookings?|invoices?)\b/i,
  },
];

export interface AdminDecision {
  needed: boolean;
  /** Why: the intake answer, the rule's matches, or modules that declared admin needs. */
  reasons: string[];
  source: 'intake' | 'rule' | 'contracts' | 'none';
}

/**
 * The rule the PM and architect follow: an explicit intake answer wins; otherwise marketplaces, user content,
 * multi-user (households, teams) and payments need an admin panel, and so does any app whose modules declare admin needs.
 */
export function decideAdmin(input: {
  answer: AdminAnswer;
  text: string;
  declaredBy?: string[];
  /** The PM's `admin_panel:` in the PRD, used when the intake left it to auto. */
  pm?: AdminAnswer;
}): AdminDecision {
  if (input.answer === 'yes') return { needed: true, reasons: ['asked for at intake'], source: 'intake' };
  if (input.answer === 'no') return { needed: false, reasons: ['turned off at intake'], source: 'intake' };
  const hits = ADMIN_TRIGGERS.filter((t) => t.re.test(input.text)).map((t) => t.reason);
  const declared = input.declaredBy?.length ? [`declared by ${input.declaredBy.join(', ')}`] : [];
  if (input.pm === 'yes') return { needed: true, reasons: ['the PM asked for one', ...hits], source: 'rule' };
  if (input.pm === 'no' && !declared.length)
    return { needed: false, reasons: ['the PM decided against one'], source: 'rule' };
  if (hits.length) return { needed: true, reasons: hits, source: 'rule' };
  if (declared.length) return { needed: true, reasons: declared, source: 'contracts' };
  return { needed: false, reasons: [], source: 'none' };
}

const readOr = (p: string) => {
  try {
    return readFileSync(p, 'utf8');
  } catch {
    return '';
  }
};

/** `admin_panel: yes|no|auto` from a doc's front matter (docs/00-intake.md, docs/03-prd.md); auto when absent. */
export function intakeAdminAnswer(intake: string): AdminAnswer {
  const fm = /^---\n([\s\S]*?)\n---/.exec(intake.replace(/\r\n/g, '\n'))?.[1] ?? '';
  const v = /^admin_panel:\s*(\w+)/m.exec(fm)?.[1]?.toLowerCase();
  return v === 'yes' || v === 'no' ? v : 'auto';
}

/** The decision for an app folder: its intake answer, the idea and PRD text, and what the contracts declare. */
export function adminDecisionOf(appPath: string): AdminDecision {
  const intake = readOr(join(appPath, 'docs', '00-intake.md'));
  const prd = readOr(join(appPath, 'docs', '03-prd.md'));
  const declaredBy = readContracts(appPath)
    .filter((c) => c.id !== 'admin' && hasAdminNeeds(c.admin))
    .map((c) => c.id);
  // The intake's front matter carries the stack words (e.g. "backend: supabase"), not the idea: rule on the body.
  const body = (s: string) => s.replace(/^---\n[\s\S]*?\n---\n?/, '');
  return decideAdmin({
    answer: intakeAdminAnswer(intake),
    pm: intakeAdminAnswer(prd),
    text: `${body(intake)}\n${body(prd)}`,
    declaredBy,
  });
}

// ---------- contract parsing ----------

export type ConfigType = 'bool' | 'int' | 'number' | 'string' | 'json';
export interface ConfigKey {
  key: string;
  type: ConfigType;
  default: string | number | boolean | null;
  description: string;
  /** Feature flags are bool keys declared as `flag`. */
  flag: boolean;
  module: string;
}
export interface AdminNeeds {
  entities: string[];
  moderation: string[];
  actions: string[];
  config: ConfigKey[];
}
export interface AnalyticsEvent {
  name: string;
  properties: string[];
  module: string;
}
export interface Funnel {
  module: string;
  steps: string[];
}
export interface ContractExtras {
  id: string;
  admin: AdminNeeds;
  events: AnalyticsEvent[];
  funnels: Funnel[];
}

const NAME = /^[a-z][a-z0-9_]{0,62}$/;
const CONFIG_NAME = /^[a-z][a-z0-9_.]{0,63}$/;
const cleanName = (s: string) =>
  s
    .trim()
    .replace(/^['"`]+|['"`]+$/g, '')
    .replace(/^\[\[|\]\]$/g, '')
    .toLowerCase()
    .replace(/[\s-]+/g, '_');
const listOf = (raw: string) =>
  raw
    .replace(/^\s*\[|\]\s*$/g, '')
    .split(/[,;]|\s*>\s*|\s*→\s*/)
    .map(cleanName)
    .filter((x) => x && x !== 'none');

const TYPES: Record<string, ConfigType> = {
  bool: 'bool',
  boolean: 'bool',
  flag: 'bool',
  int: 'int',
  integer: 'int',
  number: 'number',
  float: 'number',
  string: 'string',
  text: 'string',
  json: 'json',
};

/** Coerces a declared default to its type (null when it doesn't fit). */
export function coerce(type: ConfigType, raw: string | null | undefined): string | number | boolean | null {
  if (raw == null) return null;
  const v = raw.trim().replace(/^['"]|['"]$/g, '');
  if (type === 'bool') return /^(true|on|yes|1)$/i.test(v) ? true : /^(false|off|no|0)$/i.test(v) ? false : null;
  if (type === 'int') return /^-?\d+$/.test(v) ? Number(v) : null;
  if (type === 'number') return v !== '' && Number.isFinite(Number(v)) ? Number(v) : null;
  if (type === 'json') {
    try {
      JSON.parse(v);
      return v;
    } catch {
      return null;
    }
  }
  return v;
}

/** `max_photos: int = 5 # Photos per listing`, `new_checkout: flag`, `welcome_copy` → a config key. */
export function parseConfigItem(raw: string, module: string): ConfigKey | null {
  const m =
    /^\s*['"`]?([A-Za-z][\w.]*)['"`]?\s*(?::\s*([A-Za-z]+))?\s*(?:=\s*(.*?))?\s*(?:(?:#|—|\s--\s|\s-\s)\s*(.*))?$/.exec(
      raw,
    );
  if (!m) return null;
  const key = m[1]!.toLowerCase();
  if (!CONFIG_NAME.test(key)) return null;
  const word = (m[2] ?? 'string').toLowerCase();
  const type = TYPES[word] ?? 'string';
  const flag = word === 'flag';
  const def = coerce(type, m[3] ?? (flag ? 'false' : null));
  return { key, type, default: def, description: (m[4] ?? '').trim(), flag, module };
}

/** `listing_created: listing_id, price` or `listing_created(listing_id, price)` → an event. */
export function parseEventItem(raw: string, module: string): AnalyticsEvent | null {
  const m = /^\s*['"`]?([A-Za-z][\w-]*)['"`]?\s*(?:[:(]\s*([^)#]*)\)?)?\s*(?:#.*)?$/.exec(raw);
  if (!m) return null;
  const name = cleanName(m[1]!);
  if (!NAME.test(name)) return null;
  return { name, properties: m[2] ? listOf(m[2]).filter((p) => NAME.test(p)) : [], module };
}

const SUBKEYS =
  /^(entities|entity|tables|moderation|moderate|actions|config|flags|feature flags|events|funnel|funnels)$/;

/** The lines of a `key:` block in front matter (indented below it), or under a `## Key` heading in the body. */
function blockOf(src: string, key: 'admin' | 'analytics'): string[] {
  const text = src.replace(/\r\n/g, '\n');
  const fm = /^---\n([\s\S]*?)\n---\n?/.exec(text);
  const out: string[] = [];
  if (fm) {
    const lines = (fm[1] ?? '').split('\n');
    const i = lines.findIndex((l) => new RegExp(`^${key}\\s*:\\s*$`, 'i').test(l));
    if (i >= 0) for (let j = i + 1; j < lines.length && /^(\s+|$)/.test(lines[j]!); j++) out.push(lines[j]!);
  }
  const body = fm ? text.slice(fm[0].length) : text;
  const lines = body.split('\n');
  const h = lines.findIndex((l) => new RegExp(`^#{2,4}\\s+${key}\\b`, 'i').test(l));
  if (h >= 0) for (let j = h + 1; j < lines.length && !/^#{1,4}\s/.test(lines[j]!); j++) out.push(lines[j]!);
  return out;
}

/** `key: value` / `- item` lines grouped under their sub-key. */
function grouped(lines: string[]): Map<string, string[]> {
  const g = new Map<string, string[]>();
  let cur: string | null = null;
  for (const line of lines) {
    const kv = /^\s*(?:[-*]\s+)?(?:\*\*)?([A-Za-z][A-Za-z ]*?)(?:\*\*)?\s*:\s*(.*)$/.exec(line);
    const sub = kv?.[1]?.trim().toLowerCase();
    if (kv && sub && SUBKEYS.test(sub)) {
      cur = sub;
      const v = (kv[2] ?? '').trim();
      if (v) g.set(cur, [...(g.get(cur) ?? []), v]);
      else if (!g.has(cur)) g.set(cur, []);
      continue;
    }
    const item = /^\s*[-*]\s+(.+)$/.exec(line);
    if (item && cur) g.set(cur, [...(g.get(cur) ?? []), item[1]!.trim()]);
    else if (line.trim() && !/^\s/.test(line)) cur = null;
  }
  return g;
}

const isList = (v: string) => /^\[.*\]$/.test(v.trim());
const many = (vals: string[] | undefined) => [...new Set((vals ?? []).flatMap(listOf).filter((x) => NAME.test(x)))];

/** Admin needs, events and funnels of one contract. */
export function parseContractExtras(text: string, id: string): ContractExtras {
  const a = grouped(blockOf(text, 'admin'));
  const n = grouped(blockOf(text, 'analytics'));
  const config: ConfigKey[] = [];
  for (const [k, flag] of [
    ['config', false],
    ['flags', true],
    ['feature flags', true],
  ] as const)
    for (const v of a.get(k) ?? []) {
      const items = isList(v) ? listOf(v) : [v];
      for (const it of items) {
        const c = parseConfigItem(flag && !/:/.test(it) ? `${it}: flag` : it, id);
        if (c && !config.some((x) => x.key === c.key)) config.push(c);
      }
    }
  const events: AnalyticsEvent[] = [];
  for (const v of n.get('events') ?? [])
    for (const it of isList(v) ? listOf(v) : [v]) {
      const e = parseEventItem(it, id);
      if (e && !events.some((x) => x.name === e.name)) events.push(e);
    }
  const funnels: Funnel[] = [...(n.get('funnel') ?? []), ...(n.get('funnels') ?? [])]
    .map((v) => ({ module: id, steps: listOf(v).filter((s) => NAME.test(s)) }))
    .filter((f) => f.steps.length >= 2);
  return {
    id,
    admin: {
      entities: many([...(a.get('entities') ?? []), ...(a.get('entity') ?? []), ...(a.get('tables') ?? [])]),
      moderation: many([...(a.get('moderation') ?? []), ...(a.get('moderate') ?? [])]),
      actions: many(a.get('actions')),
      config,
    },
    events,
    funnels,
  };
}

export const hasAdminNeeds = (a: AdminNeeds) =>
  !!(a.entities.length || a.moderation.length || a.actions.length || a.config.length);

/** Every contract's extras, in file order (README and _files skipped). */
export function readContracts(appPath: string): ContractExtras[] {
  const dir = join(appPath, 'docs', '05-modules');
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((f) => f.endsWith('.md') && f.toLowerCase() !== 'readme.md' && !f.startsWith('_'))
    .sort()
    .map((f) => {
      const text = readOr(join(dir, f));
      const id =
        /^---\n[\s\S]*?^id:\s*([\w.-]+)/m.exec(text.replace(/\r\n/g, '\n'))?.[1]?.toLowerCase() ??
        f.replace(/\.md$/, '').toLowerCase();
      return parseContractExtras(text, id);
    });
}

// ---------- aggregation ----------

export interface AdminPlan {
  entities: { name: string; modules: string[] }[];
  moderation: { name: string; modules: string[] }[];
  actions: { name: string; modules: string[] }[];
  config: ConfigKey[];
  /** Always part of an admin panel. */
  base: string[];
  /** Same key declared twice with different types: the first wins, the rest are listed. */
  conflicts: string[];
  /** Modules that declared something. */
  modules: string[];
}

const BASE = ['users: list, search, disable, roles', 'config and feature flags per environment', 'audit log'];

/** Unions every module's admin needs: one CRUD table per entity, one queue per moderated thing, one row per key. */
export function aggregateAdmin(contracts: ContractExtras[]): AdminPlan {
  const group = (pick: (a: AdminNeeds) => string[]) => {
    const m = new Map<string, string[]>();
    for (const c of contracts) for (const n of pick(c.admin)) m.set(n, [...(m.get(n) ?? []), c.id]);
    return [...m.entries()].map(([name, modules]) => ({ name, modules }));
  };
  const config: ConfigKey[] = [];
  const conflicts: string[] = [];
  for (const c of contracts)
    for (const k of c.admin.config) {
      const prev = config.find((x) => x.key === k.key);
      if (!prev) config.push(k);
      else if (prev.type !== k.type)
        conflicts.push(`${k.key}: ${prev.type} in ${prev.module}, ${k.type} in ${k.module}`);
    }
  return {
    entities: group((a) => a.entities),
    moderation: group((a) => a.moderation),
    actions: group((a) => a.actions),
    config,
    base: BASE,
    conflicts,
    modules: contracts.filter((c) => hasAdminNeeds(c.admin)).map((c) => c.id),
  };
}

export interface AnalyticsPlan {
  events: AnalyticsEvent[];
  funnels: Funnel[];
  /** The same event declared by two modules (the first keeps it). */
  duplicates: string[];
}

/** Core events every app gets, so the default funnel has a start. */
export const CORE_EVENTS: AnalyticsEvent[] = [
  { name: 'app_open', properties: ['platform', 'app_version'], module: 'core' },
  { name: 'signup_completed', properties: ['method'], module: 'core' },
];

export function aggregateAnalytics(contracts: ContractExtras[]): AnalyticsPlan {
  const events: AnalyticsEvent[] = [...CORE_EVENTS];
  const duplicates: string[] = [];
  for (const c of contracts)
    for (const e of c.events) {
      if (events.some((x) => x.name === e.name)) duplicates.push(`${e.name} (${e.module})`);
      else events.push(e);
    }
  const funnels = contracts.flatMap((c) => c.funnels);
  // No funnel declared: core events, then each module's first event, in module order.
  if (!funnels.length) {
    const firsts = contracts.map((c) => c.events[0]?.name).filter((x): x is string => !!x);
    if (firsts.length) funnels.push({ module: 'core', steps: ['app_open', 'signup_completed', ...firsts.slice(0, 4)] });
  }
  return { events, funnels, duplicates };
}

// ---------- generated docs ----------

const jsonLit = (v: unknown) => `'${JSON.stringify(v).replace(/'/g, "''")}'::jsonb`;

/** The migration the admin module adds on Supabase: config per environment, audit log, the admin check. */
export function appConfigMigration(plan: AdminPlan): string {
  const seeds = plan.config.flatMap((k) =>
    ['development', 'production'].map(
      (env) => `  ('${k.key}', '${env}', ${jsonLit(k.default)}, '${k.description.replace(/'/g, "''")}', '${k.module}')`,
    ),
  );
  return `-- Admin module: per-environment config and feature flags, audit log, admin role check.
create or replace function public.is_admin() returns boolean
language sql stable security definer set search_path = ''
as $$ select coalesce((auth.jwt() -> 'app_metadata' ->> 'role') = 'admin', false) $$;

create table if not exists public.app_config (
  key text not null,
  env text not null check (env in ('development', 'production')),
  value jsonb,
  description text not null default '',
  module text not null default '',
  updated_at timestamptz not null default now(),
  updated_by text,
  primary key (key, env)
);
alter table public.app_config enable row level security;
-- The app reads its config; only admins (or the service role, server side) change it.
create policy "Config is readable" on public.app_config for select using (true);
create policy "Admins change config" on public.app_config for all using (public.is_admin()) with check (public.is_admin());

create table if not exists public.admin_audit_log (
  id bigint generated always as identity primary key,
  at timestamptz not null default now(),
  actor text not null,
  action text not null,
  target text,
  detail jsonb
);
alter table public.admin_audit_log enable row level security;
create policy "Admins read the audit log" on public.admin_audit_log for select using (public.is_admin());
create policy "Admins write the audit log" on public.admin_audit_log for insert with check (public.is_admin());

create table if not exists public.analytics_events (
  id bigint generated always as identity primary key,
  name text not null,
  user_id uuid,
  properties jsonb not null default '{}',
  created_at timestamptz not null default now()
);
create index if not exists analytics_events_name_created on public.analytics_events (name, created_at);
alter table public.analytics_events enable row level security;
create policy "Users log their own events" on public.analytics_events for insert with check (auth.uid() = user_id);
create policy "Admins read events" on public.analytics_events for select using (public.is_admin());
${seeds.length ? `\ninsert into public.app_config (key, env, value, description, module) values\n${seeds.join(',\n')}\non conflict (key, env) do nothing;\n` : ''}`;
}

const title = (s: string) => s.replace(/[_-]+/g, ' ').replace(/^\w/, (c) => c.toUpperCase());

/** docs/05-modules/admin.md: the admin module's contract, derived from every other module's `admin:` needs. */
export function adminContract(input: {
  name: string;
  stack: AppStack;
  plan: AdminPlan;
  decision: AdminDecision;
}): string {
  const { plan, stack } = input;
  const web = stack.web === 'react' ? 'React (Vite) + shadcn/ui' : 'Next.js (App Router) + shadcn/ui';
  const supabase = stack.backend === 'supabase';
  const firebase = stack.backend === 'firebase';
  const migration = 'supabase/migrations/<timestamp>_admin.sql';
  let ac = 0;
  const id = () => `AC-admin-${String(++ac).padStart(2, '0')}`;
  const acs = [
    `${id()} Given a signed-in user without the admin role, When they open the admin panel, Then they see "Not allowed" and no data loads.`,
    `${id()} Given an admin, When they open Users, Then they can search by email, see sign-up and last sign-in dates, and disable or re-enable an account; each change writes an audit log row.`,
    ...plan.entities.map(
      (e) =>
        `${id()} Given an admin, When they open ${title(e.name)}, Then they can list (paged, searchable), view, create, edit and delete ${e.name} rows, and each change writes an audit log row.`,
    ),
    ...plan.moderation.map(
      (m) =>
        `${id()} Given reported or new ${m.name}, When an admin opens the moderation queue, Then they can approve, hide or delete each item with a reason that is kept in the audit log.`,
    ),
    ...plan.actions.map(
      (a) =>
        `${id()} Given an admin, When they run "${title(a.name)}", Then they confirm first and the result and actor are kept in the audit log.`,
    ),
    `${id()} Given an admin, When they change a config key or feature flag for development or production, Then the app reads the new value on its next start and the change is in the audit log.`,
    `${id()} Given an admin, When they open the audit log, Then they see who changed what and when, newest first.`,
  ];
  const deps = plan.modules.filter((m) => m !== 'admin');
  return `---
id: admin
status: todo
owner: web-dev
depends: [${deps.join(', ')}]
files: [admin/${supabase ? `, ${migration}` : ''}]
generated: shipwright
---
# Admin panel

Generated by Shipwright at P3 from the other module contracts' \`admin:\` needs (${input.decision.reasons.join(', ') || 'declared needs'}). Edit this file to change the scope; Shipwright regenerates it only while it still says \`generated: shipwright\`.

## Scope

A web admin in \`admin/\` (${web}) for the people who run ${input.name}. It talks to the same backend as the app${
    supabase
      ? ': Supabase. The service-role key is used only on the server (route handlers or server actions), never shipped to the browser; the browser signs in with Supabase Auth and every admin route checks `public.is_admin()` (the `role: admin` claim in app_metadata). RLS stays on for every table; admin policies use `public.is_admin()`.'
      : firebase
        ? ': Firebase. Admin routes use the Admin SDK on the server only; the browser signs in with Firebase Auth and admin access is a custom claim `admin: true`. Config and feature flags live in Remote Config.'
        : ': admin routes under `/admin/*` on the API, behind RBAC middleware (role `admin`) on every route, with the audit log written by the same middleware.'
  }

## Screens

- Sign in (admin role only) and a "Not allowed" page
- Dashboard: users, new sign-ups, active users, the main entities' counts
- Users: list, search, detail, disable / re-enable, set role
${plan.entities.map((e) => `- ${title(e.name)}: CRUD table (from ${e.modules.join(', ')})`).join('\n')}
${plan.moderation.length ? `- Moderation queue: ${plan.moderation.map((m) => `${m.name} (${m.modules.join(', ')})`).join(', ')}` : ''}
${plan.actions.map((a) => `- Action · ${title(a.name)} (from ${a.modules.join(', ')}), with a confirm`).join('\n')}
- Config and feature flags: every key below, per environment (development, production)
- Audit log

## Config keys

| Key | Type | Default | Module | What it does |
|---|---|---|---|---|
${plan.config.map((k) => `| \`${k.key}\` | ${k.flag ? 'flag' : k.type} | ${JSON.stringify(k.default)} | ${k.module} | ${k.description || '—'} |`).join('\n') || '| — | | | | No module declared config yet |'}
${plan.conflicts.length ? `\nConflicts to resolve: ${plan.conflicts.join('; ')}.\n` : ''}
## Acceptance criteria

${acs.map((a) => `- ${a}`).join('\n')}

## Tables and endpoints used

${
  supabase
    ? `- \`public.app_config\` (key, env, value jsonb): config and flags; the app reads it at start.
- \`public.admin_audit_log\`: every admin change.
- \`public.analytics_events\`: the events of docs/04-architecture/analytics.md (Shipwright's Analytics tab reads them, read-only).
- The entities above, through server-side queries with the service role.

Migration (\`${migration}\`), to create as written:

\`\`\`sql
${appConfigMigration(plan).trim()}
\`\`\``
    : firebase
      ? '- Remote Config: every config key with its default (conditions for development and production).\n- Firestore collections of the entities above, through the Admin SDK.\n- `admin_audit_log` collection.'
      : '- `GET/POST/PATCH/DELETE /admin/<entity>` for each entity above; `GET/PUT /admin/config/:env/:key`; `GET /admin/audit`.\n- Tables `app_config (key, env, value)` and `admin_audit_log`, created by a migration.'
}

## Out of scope

Analytics dashboards (Shipwright's Analytics tab shows them), billing setup, and anything not declared by a module.
`.replace(/\n{3,}/g, '\n\n');
}

/** docs/04-architecture/analytics.md: every event per module, its properties, and the funnels. */
export function analyticsDoc(name: string, stack: AppStack, plan: AnalyticsPlan): string {
  const by = new Map<string, AnalyticsEvent[]>();
  for (const e of plan.events) by.set(e.module, [...(by.get(e.module) ?? []), e]);
  const sink =
    stack.backend === 'supabase'
      ? 'Write each event to `public.analytics_events` (name, user_id, properties jsonb) through one small tracker in the app (never block the UI; drop on error).'
      : stack.backend === 'firebase'
        ? 'Log each event with Firebase Analytics (`logEvent(name, properties)`), names as written here.'
        : 'Send each event to the backend (`POST /events`) through one small tracker in the app (never block the UI).';
  return `---
status: done
owner: architect
depends: [03-prd]
generated: shipwright
---
# Analytics plan · ${name}

Events per module, taken from each contract's \`analytics:\` block. P5 implements them: ${sink} No personal data in properties (ids, not emails or names).

## Events

${[...by.entries()]
  .map(
    ([mod, evs]) =>
      `### ${mod}\n\n| Event | Properties |\n|---|---|\n${evs.map((e) => `| \`${e.name}\` | ${e.properties.join(', ') || '—'} |`).join('\n')}`,
  )
  .join('\n\n')}

## Funnels

${plan.funnels.map((f) => `- ${f.module}: ${f.steps.map((s) => `\`${s}\``).join(' → ')}`).join('\n') || 'No funnel declared yet.'}
${plan.duplicates.length ? `\nDeclared twice (the first module keeps it): ${plan.duplicates.join(', ')}.\n` : ''}`;
}

export const ANALYTICS_MD = 'docs/04-architecture/analytics.md';
export const ANALYTICS_JSON = 'docs/04-architecture/analytics.json';
export const ADMIN_MD = 'docs/05-modules/admin.md';

/**
 * The P3 script step: decides whether the app needs an admin panel, writes (or refreshes, while still generated) the
 * admin module's contract, and writes the analytics plan. No tokens.
 */
export function writeAdminPlan(dir: string, input: { name: string; stack: AppStack }): { summary: string } {
  const contracts = readContracts(dir);
  const decision = adminDecisionOf(dir);
  const others = contracts.filter((c) => c.id !== 'admin');
  const analytics = aggregateAnalytics(others);
  mkdirSync(join(dir, 'docs', '04-architecture'), { recursive: true });
  writeFileSync(join(dir, ANALYTICS_MD), analyticsDoc(input.name, input.stack, analytics));
  writeFileSync(join(dir, ANALYTICS_JSON), `${JSON.stringify(analytics, null, 2)}\n`);
  const parts = [`${analytics.events.length} events, ${analytics.funnels.length} funnels`];
  const adminFile = join(dir, ADMIN_MD);
  const existing = readOr(adminFile);
  if (decision.needed) {
    const plan = aggregateAdmin(others);
    if (!existing || /^generated:\s*shipwright/m.test(existing)) {
      writeFileSync(adminFile, adminContract({ name: input.name, stack: input.stack, plan, decision }));
      parts.unshift(
        `admin panel: ${plan.entities.length} entities, ${plan.config.length} config keys (${decision.reasons.join(', ')})`,
      );
    } else parts.unshift('admin panel: kept the architect’s contract');
  } else parts.unshift('no admin panel');
  return { summary: parts.join(' · ') };
}

/** For the PM: when the app needs an admin panel. */
export const PM_ADMIN_RULE =
  'Decide whether the app needs an admin panel and say so in the PRD front matter as `admin_panel: yes` or `admin_panel: no` with a one-line reason under "Admin": yes for marketplaces, user content (posts, reviews, uploads that may need moderation), multi-user apps (households, teams, shared lists) and anything with payments (refunds, subscriptions); no otherwise. An explicit `admin_panel:` answer in docs/00-intake.md wins.';

/** For the architect: how a contract declares its admin and analytics needs. */
export function architectAdminNote(dir: string): string {
  const d = adminDecisionOf(dir);
  return `Admin and analytics in each contract: add to the front matter, only what the module really needs,
admin:
  entities: [tables an admin manages with CRUD]
  moderation: [things people post that an admin may hide]
  actions: [admin-only operations, e.g. refunds, push-notifications]
  config:
    - key_name: int|number|string|bool|json|flag = default # what it changes
analytics:
  events:
    - event_name: property, property
  funnel: [event, event, event]
${
  d.needed
    ? `This app needs an admin panel (${d.reasons.join(', ')}): Shipwright writes docs/05-modules/admin.md from these declarations after you; do not write that file yourself.`
    : 'This app has no admin panel unless a module declares admin needs; still declare config keys and events.'
}`;
}
