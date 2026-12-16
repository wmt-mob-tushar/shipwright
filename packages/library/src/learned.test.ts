import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  crewFor,
  DEFAULT_STACK,
  indexLibrary,
  installAppCrew,
  listShared,
  type ShareMeta,
  stackTags,
  statusOf,
  withShared,
} from './index';

const put = (root: string, rel: string, text: string) => {
  mkdirSync(join(root, rel, '..'), { recursive: true });
  writeFileSync(join(root, rel), text);
};
const skill = (shared: string, name: string, meta: ShareMeta | null, fm = '') => {
  put(shared, `skills/${name}/SKILL.md`, `---\nname: ${name}\ndescription: ${name} skill\n${fm}---\n# ${name}\n`);
  if (meta) put(shared, `skills/${name}/.source.json`, JSON.stringify(meta));
};

describe('review status', () => {
  it('defaults: learned and generated start as drafts, installs and hand-placed items count as approved', () => {
    expect(statusOf({ origin: 'learned' })).toBe('draft');
    expect(statusOf({ origin: 'generated' })).toBe('draft');
    expect(statusOf({ from: 'skills.sh' })).toBe('approved');
    expect(statusOf(null)).toBe('approved');
    expect(statusOf(null, 'draft')).toBe('draft');
    expect(statusOf({ origin: 'learned', status: 'approved' }, 'draft')).toBe('approved');
  });

  it('crewFor never gets a draft or retired shared skill, even when the rule names it', () => {
    const shared = mkdtempSync(join(tmpdir(), 'sw-shared-'));
    skill(shared, 'flutter-riverpod-expert', { origin: 'learned', status: 'draft' });
    skill(shared, 'supabase', { from: 'skills.sh' });
    skill(shared, 'old', { origin: 'learned', status: 'retired' });
    skill(shared, 'fm-draft', null, 'status: draft\n');
    const names = indexLibrary(null, [join(shared, 'skills')])
      .entries.filter((e) => e.kind === 'skill')
      .map((e) => e.name);
    expect(names).toContain('supabase');
    expect(names).not.toContain('flutter-riverpod-expert');
    expect(names).not.toContain('old');
    expect(names).not.toContain('fm-draft');
    // Both are rule-named for mobile-dev on Flutter + Riverpod + Supabase; only the approved one is given.
    const crew = crewFor(indexLibrary(null, [join(shared, 'skills')]), 'mobile-dev', DEFAULT_STACK);
    expect(crew.skills.map((s) => s.name)).toEqual(['supabase']);
  });
});

describe('reuse in new apps', () => {
  const setup = () => {
    const shared = mkdtempSync(join(tmpdir(), 'sw-shared-'));
    const approved = (name: string, extra: Partial<ShareMeta> = {}) =>
      skill(shared, name, {
        origin: 'learned',
        status: 'approved',
        roles: ['mobile-dev'],
        stack: ['flutter', 'riverpod'],
        approvedAt: '2026-12-01T00:00:00Z',
        ...extra,
      });
    return { shared, approved };
  };

  it('adds at most two approved skills whose role and stack tags match, after the rule-named ones', () => {
    const { shared, approved } = setup();
    approved('a-skill');
    approved('b-skill');
    approved('c-skill');
    approved('bloc-only', { stack: ['flutter', 'wmt-bloc'] });
    approved('qa-only', { roles: ['qa-functional'] });
    skill(shared, 'draft-one', { origin: 'learned', status: 'draft', roles: ['mobile-dev'], stack: [] });
    const base = crewFor(indexLibrary(null), 'mobile-dev', DEFAULT_STACK);
    const items = listShared(shared);
    const usage = (it: { name: string }) => (it.name === 'c-skill' ? 5 : 0);
    const r = withShared(base, { shared: items, role: 'mobile-dev', stack: DEFAULT_STACK, usage });
    expect(r.crew.skills.map((s) => s.name)).toEqual(['c-skill', 'a-skill']);
    expect(r.reused.map((x) => x.name)).toEqual(['c-skill', 'a-skill']);
    // Base crew untouched.
    expect(base.skills).toEqual([]);
    expect(stackTags(DEFAULT_STACK)).toEqual(['flutter', 'riverpod', 'supabase']);
  });

  it('an approved shared agent with replaces: <role> becomes that role lead; a draft does not', () => {
    const shared = mkdtempSync(join(tmpdir(), 'sw-shared-'));
    put(
      shared,
      'agents/flutter-riverpod-dev.md',
      '---\nname: flutter-riverpod-dev\ndescription: Riverpod dev\nreplaces: mobile-dev\n---\nYou build with Riverpod.\n',
    );
    put(
      shared,
      'agents/draft-lead.md',
      '---\nname: draft-lead\ndescription: Draft\nreplaces: backend-dev\nstatus: draft\n---\nNo.\n',
    );
    const items = listShared(shared);
    const mobile = withShared(crewFor(indexLibrary(null), 'mobile-dev'), {
      shared: items,
      role: 'mobile-dev',
      stack: DEFAULT_STACK,
    });
    expect(mobile.crew.lead?.name).toBe('flutter-riverpod-dev');
    const backend = withShared(crewFor(indexLibrary(null), 'backend-dev'), {
      shared: items,
      role: 'backend-dev',
      stack: DEFAULT_STACK,
    });
    expect(backend.crew.lead?.name).not.toBe('draft-lead');
  });

  it('installAppCrew installs what adjust adds and writes the lead instructions', () => {
    const { shared, approved } = setup();
    approved('learned-forms');
    const app = mkdtempSync(join(tmpdir(), 'sw-app-'));
    const items = listShared(shared);
    const r = installAppCrew({
      cwd: app,
      index: indexLibrary(null),
      stack: DEFAULT_STACK,
      roles: ['mobile-dev'],
      adjust: (role, crew) => withShared(crew, { shared: items, role, stack: DEFAULT_STACK }).crew,
    });
    expect(r.skills).toContain('learned-forms');
  });
});
