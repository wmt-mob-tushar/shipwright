import type { Account, Provider } from '@shipwright/shared';
import { Store } from '@shipwright/store';
import { describe, expect, it } from 'vitest';
import {
  optionalServicesNote,
  phaseRoles,
  type ResolveInput,
  resolveRequirements,
  servicesFor,
  syncRequirementNeeds,
} from './requirements';
import type { ToolPlanRow } from './tools';

const login = (id: string, kind: Account['kind'], health: Account['health'] = 'healthy'): Account => ({
  id,
  kind,
  label: id,
  owner: 'you',
  configDir: null,
  keyName: null,
  plan: null,
  health,
  coolingUntil: null,
  reservePct: 0,
  slotsMax: 2,
  monthCapUsd: null,
});
const row = (name: ToolPlanRow['name'], wanted: boolean, on: boolean): ToolPlanRow => ({
  name,
  label: name,
  wanted,
  on,
  note: '',
  command: on ? name : null,
});

const base = (over: Partial<ResolveInput> = {}): ResolveInput => ({
  roles: [{ role: 'mobile-dev', label: 'Flutter developer', models: ['sonnet', 'gpt-6.2-sol'], phases: ['P5'] }],
  installed: () => true,
  logins: [login('max', 'claude_login')],
  tools: () => [],
  services: [],
  bin: () => true,
  secret: () => true,
  ...over,
});

describe('resolveRequirements: required (a step cannot run)', () => {
  it('is empty when one of the role models has its CLI and a login', () => {
    const r = resolveRequirements(base());
    expect(r.items).toEqual([]);
    expect(r.ok).toEqual(expect.arrayContaining(['harness:claude', 'login:claude', 'harness:codex']));
  });

  it('one runnable model is enough: a missing Codex login is not a requirement when Claude works', () => {
    const r = resolveRequirements(base({ installed: (p: Provider) => p === 'claude' }));
    expect(r.items).toEqual([]);
  });

  it('walks model → harness → login for the home provider when nothing can run', () => {
    const r = resolveRequirements(base({ installed: () => false, logins: [] }));
    expect(r.items.map((i) => [i.id, i.kind, i.required, i.link])).toEqual([
      ['harness:claude', 'install', true, '/settings/harnesses'],
      ['login:claude', 'sign-in', true, '/settings/providers'],
    ]);
    expect(r.items[0]?.command).toContain('claude.ai/install.sh');
  });

  it('dedupes across roles and phases, keeping every role and phase', () => {
    const r = resolveRequirements(
      base({
        logins: [login('max', 'claude_login', 'expired')],
        roles: [
          { role: 'pm', label: 'PM', models: ['opus'], phases: ['P3'] },
          { role: 'mobile-dev', label: 'Dev', models: ['sonnet'], phases: ['P5'] },
        ],
      }),
    );
    expect(r.items).toHaveLength(1);
    expect(r.items[0]).toMatchObject({
      id: 'login:claude',
      title: 'Sign in to Claude Code again',
      roles: ['pm', 'mobile-dev'],
    });
    expect(r.items[0]?.phases).toEqual(['P3', 'P5']);
  });

  it('Pencil for design and the device server for device QA are required; CodeGraph and Context7 are optional', () => {
    const r = resolveRequirements(
      base({
        roles: [
          { role: 'screens', label: 'Screens', models: ['sonnet'], phases: ['P4'] },
          { role: 'qa-device', label: 'Device QA', models: ['sonnet'], phases: ['P5'] },
        ],
        tools: (role) =>
          role === 'screens'
            ? [row('codegraph', true, false), row('pencil', true, false), row('context7', false, false)]
            : [row('device', true, false), row('context7', true, false)],
      }),
    );
    const by = Object.fromEntries(r.items.map((i) => [i.id, i.required]));
    expect(by).toEqual({ 'mcp:pencil': true, 'mcp:device': true, 'mcp:codegraph': false, 'mcp:context7': false });
    expect(r.items.slice(0, 2).every((i) => i.required)).toBe(true);
  });
});

describe('resolveRequirements: optional (steps run without them)', () => {
  it('outside services are optional, with a Connect link to Settings › Connections', () => {
    const r = resolveRequirements(
      base({
        services: servicesFor(
          { mobile: 'flutter', backend: 'supabase', web: null, flutterState: 'riverpod' },
          { github: true, firebase: true },
        ),
        bin: () => false,
        secret: () => false,
      }),
    );
    expect(r.items.length).toBeGreaterThan(0);
    expect(r.items.every((i) => !i.required)).toBe(true);
    expect(r.items.map((i) => i.id).sort()).toEqual(
      [
        'bin:adb',
        'bin:docker',
        'bin:firebase',
        'bin:gh',
        'bin:supabase',
        'service:firebase',
        'service:supabase',
      ].sort(),
    );
    expect(r.items.find((i) => i.id === 'service:supabase')).toMatchObject({
      kind: 'connect',
      link: '/settings/connections',
    });
    expect(r.items.find((i) => i.id === 'bin:adb')?.link).toBe('/devices');
  });

  it('optionalServicesNote names the missing services for the agents, and is empty when none', () => {
    const r = resolveRequirements(
      base({ services: [{ id: 'supabase', phases: ['P5'] }], bin: () => true, secret: () => false }),
    );
    const note = optionalServicesNote(r.items);
    expect(note).toContain('Supabase account');
    expect(note).toMatch(/local or mock alternatives/);
    expect(optionalServicesNote([])).toBe('');
  });
});

describe('phaseRoles', () => {
  it('lists the agent roles each phase wakes for the stack', () => {
    const stack = { mobile: 'flutter', backend: 'supabase', web: null, flutterState: 'riverpod' } as const;
    const p = phaseRoles(stack);
    expect(p.P2).toEqual(expect.arrayContaining(['analyst-a', 'analyst-b', 'reconcile']));
    expect(p.P3).toEqual(expect.arrayContaining(['pm', 'architect', 'db-designer', 'security']));
    expect(p.P4).toEqual(expect.arrayContaining(['design-system', 'screens', 'qa-flow']));
    expect(p.P5).toEqual(expect.arrayContaining(['mobile-dev', 'qa-tests', 'reviewer', 'debugger', 'qa-device']));
    expect(p.P5).not.toContain('devops'); // script steps need no model
    expect(phaseRoles(stack, { discovery: false }).P2).toBeUndefined();
    expect(phaseRoles({ ...stack, backend: null }).P3).not.toContain('db-designer');
  });
});

describe('syncRequirementNeeds', () => {
  const req = (id: string, required: boolean) => ({
    id,
    kind: 'install' as const,
    what: id,
    title: `Fix ${id}`,
    fix: 'do it',
    command: null,
    link: '/settings/harnesses',
    linkLabel: 'Harnesses',
    roles: ['pm'],
    phases: ['P3' as const],
    required,
  });

  it('opens one Needs-you item per required thing, never for optional ones, and never twice', () => {
    const store = new Store(':memory:');
    const a = syncRequirementNeeds(store, { items: [req('harness:codex', true), req('service:supabase', false)] });
    expect(a.opened).toEqual(['harness:codex']);
    const b = syncRequirementNeeds(store, { items: [req('harness:codex', true)] }, 'other-app');
    expect(b.opened).toEqual([]);
    const open = store.needs().filter((n) => n.status === 'open');
    expect(open.map((n) => n.title)).toEqual(['Fix harness:codex']);
    expect(open[0]?.type).toBe('HUMAN_ONLY');
    expect(open[0]?.appId).toBeNull();
    syncRequirementNeeds(store, { items: [req('login:codex', true)] }, 'app_1');
    expect(store.needs().find((n) => n.title === 'Fix login:codex')?.appId).toBe('app_1');
  });

  it('resolves the item once the requirement is met, and opens a new one if it goes missing again', () => {
    const store = new Store(':memory:');
    syncRequirementNeeds(store, { items: [req('login:claude', true)] });
    const r = syncRequirementNeeds(store, { items: [], ok: ['login:claude'] });
    expect(r.resolved).toEqual(['login:claude']);
    expect(store.needs().filter((n) => n.status === 'open')).toHaveLength(0);
    expect(syncRequirementNeeds(store, { items: [req('login:claude', true)] }).opened).toEqual(['login:claude']);
  });
});
