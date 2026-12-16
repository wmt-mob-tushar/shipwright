import type { RoleConfig } from '@shipwright/shared';
import { describe, expect, it } from 'vitest';
import {
  CREW_BUILDER,
  ensureCrewBuilderRole,
  evalsPrompt,
  generationPrompt,
  readExtras,
  wouldLoad,
} from './crewbuilder';

describe('crew builder', () => {
  it('adds its role once and keeps the user edits', () => {
    const roles: RoleConfig[] = [];
    const store = { roles: () => roles, setRole: (r: RoleConfig) => void roles.push(r) };
    ensureCrewBuilderRole(store);
    roles[0] = { ...roles[0]!, effort: 'high' };
    ensureCrewBuilderRole(store);
    expect(roles).toHaveLength(1);
    expect(roles[0]).toMatchObject({ role: 'crew-builder', effort: 'high' });
    expect(CREW_BUILDER.team).toBe('rivet');
  });

  it('tells an agent generation which skills to reuse and the one file to write', () => {
    const p = generationPrompt({
      kind: 'agent',
      name: 'flutter-developer-riverpod',
      description: 'Flutter developer on Riverpod 3',
      path: '/s/agents/flutter-developer-riverpod.md',
      team: 'mobile',
      role: 'mobile-dev',
      reuse: [{ name: 'form-validation', source: 'team', description: 'Validates forms', path: '/lib/SKILL.md' }],
      basedOn: { name: 'flutter-developer', path: '/lib/flutter-developer.md' },
    });
    expect(p).toContain('Write exactly one file: /s/agents/flutter-developer-riverpod.md');
    expect(p).toContain('- form-validation (team): Validates forms');
    expect(p).toContain('replaces the Shipwright role "mobile-dev"');
    expect(p).toContain('Start from the existing agent flutter-developer');
    const s = generationPrompt({
      kind: 'skill',
      name: 'pricing',
      description: 'Plan tiers',
      path: '/s/skills/pricing/SKILL.md',
      team: 'product',
      reuse: [],
    });
    expect(s).toContain('Write SKILL.md at: /s/skills/pricing/SKILL.md');
    expect(s).toContain('evals/cases.json');
    expect(evalsPrompt('/s/skills/pricing')).toContain('evals/results.json');
  });

  it('estimates whether a skill loads for a prompt from its name and description', () => {
    const skill = {
      name: 'pricing-subscription',
      description: 'Plan subscription tiers, trials, RevenueCat entitlements and paywall placements for a mobile app.',
    };
    expect(wouldLoad(skill, 'Plan Pro pricing for QuickInvoice')).toBe(true);
    expect(wouldLoad(skill, 'Where should the paywall placements go in the app flow?')).toBe(true);
    expect(wouldLoad(skill, 'Fix the button colour')).toBe(false);
  });

  it('reads only well-formed extras', () => {
    expect(
      readExtras([{ kind: 'skill', name: 'a', source: 'shared' }, { kind: 'tool', name: 'b', source: 'shared' }, null]),
    ).toEqual([{ kind: 'skill', name: 'a', source: 'shared', appId: null, role: null }]);
    expect(readExtras('x')).toEqual([]);
  });
});
