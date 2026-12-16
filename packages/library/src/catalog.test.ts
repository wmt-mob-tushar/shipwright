import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  applyExtras,
  catalog,
  crewFor,
  DEFAULT_STACK,
  indexLibrary,
  installedIn,
  installItem,
  removeItem,
  searchCatalog,
  setFrontmatter,
  sharedPath,
  skillFiles,
  writeDraft,
} from './index';

function setup() {
  const base = mkdtempSync(join(tmpdir(), 'swcat-'));
  const lib = join(base, 'lib');
  const put = (root: string, rel: string, text: string) => {
    mkdirSync(join(root, rel, '..'), { recursive: true });
    writeFileSync(join(root, rel), text);
  };
  put(
    lib,
    'Flutter_Agentic_coding_guidelines/agents/flutter-developer.md',
    '---\nname: flutter-developer\ndescription: Implements Flutter features\nmodel: opus\n---\nBuild.\n',
  );
  put(
    lib,
    'Flutter_Agentic_coding_guidelines/skills/form-validation/SKILL.md',
    '---\nname: form-validation\ndescription: Validates Flutter forms\n---\nBody\n',
  );
  const shared = join(base, 'shared');
  put(
    shared,
    'skills/pricing-subscription/SKILL.md',
    '---\nname: pricing-subscription\ndescription: Plan subscription tiers and paywalls\nteam: product\nstatus: draft\nversion: 0.1.0\n---\nRules\n',
  );
  put(shared, 'skills/pricing-subscription/references/tiers.md', 'tiers');
  put(
    shared,
    'agents/flutter-developer-riverpod.md',
    '---\nname: flutter-developer-riverpod\ndescription: Flutter developer on Riverpod 3\nteam: mobile\nreplaces: mobile-dev\n---\nYou build one module.\n',
  );
  const claude = join(base, 'claude-skills');
  put(claude, 'caveman/SKILL.md', '---\nname: caveman\ndescription: Terse output\n---\nx\n');
  const app = join(base, 'app');
  mkdirSync(app, { recursive: true });
  const items = catalog({ index: indexLibrary(lib), sharedRoot: shared, claudeSkillsDir: claude });
  return { base, shared, app, items, lib };
}

describe('catalog', () => {
  it('lists built-in, team, shared and personal items with their source and status', () => {
    const { items } = setup();
    const by = (n: string) => items.find((i) => i.name === n);
    expect(by('sw-scout')?.source).toBe('built-in');
    expect(by('flutter-developer')?.source).toBe('team');
    expect(by('pricing-subscription')).toMatchObject({ source: 'shared', status: 'draft', team: 'product' });
    expect(by('flutter-developer-riverpod')).toMatchObject({ source: 'shared', role: 'mobile-dev', status: 'published' });
    expect(by('caveman')?.source).toBe('claude');
  });

  it('finds existing items by name and description words, name first', () => {
    const { items } = setup();
    const hits = searchCatalog(items, 'Flutter developer using Riverpod');
    expect(hits[0]?.name).toBe('flutter-developer-riverpod');
    expect(hits.map((h) => h.name)).toContain('flutter-developer');
    expect(searchCatalog(items, 'flutter forms', { kind: 'skill' }).map((h) => h.name)).toEqual(['form-validation']);
    expect(searchCatalog(items, 'a')).toEqual([]);
  });
});

describe('install and remove', () => {
  it('copies a skill folder and an agent file, and tracks them as managed', () => {
    const { app, items } = setup();
    const skill = items.find((i) => i.name === 'pricing-subscription')!;
    const agent = items.find((i) => i.name === 'flutter-developer-riverpod')!;
    expect(installItem(app, skill).ok).toBe(true);
    expect(installItem(app, agent).ok).toBe(true);
    expect(existsSync(join(app, '.claude/skills/pricing-subscription/references/tiers.md'))).toBe(true);
    expect(readFileSync(join(app, '.claude/agents/flutter-developer-riverpod.md'), 'utf8')).toContain('one module');
    expect(installedIn(app)).toEqual(
      expect.arrayContaining([
        { kind: 'skill', name: 'pricing-subscription', managed: true },
        { kind: 'agent', name: 'flutter-developer-riverpod', managed: true },
      ]),
    );
    expect(removeItem(app, 'skill', 'pricing-subscription').ok).toBe(true);
    expect(existsSync(join(app, '.claude/skills/pricing-subscription'))).toBe(false);
  });

  it("never replaces or removes the app's own files", () => {
    const { app, items } = setup();
    mkdirSync(join(app, '.claude/agents'), { recursive: true });
    writeFileSync(join(app, '.claude/agents/flutter-developer-riverpod.md'), 'mine');
    const agent = items.find((i) => i.name === 'flutter-developer-riverpod')!;
    expect(installItem(app, agent).ok).toBe(false);
    expect(readFileSync(join(app, '.claude/agents/flutter-developer-riverpod.md'), 'utf8')).toBe('mine');
    expect(removeItem(app, 'agent', 'flutter-developer-riverpod').ok).toBe(false);
    expect(installedIn(app)).toEqual([{ kind: 'agent', name: 'flutter-developer-riverpod', managed: false }]);
  });

  it('writes built-in agents from their definition', () => {
    const { app, items } = setup();
    expect(installItem(app, items.find((i) => i.name === 'sw-scout')!).ok).toBe(true);
    expect(readFileSync(join(app, '.claude/agents/sw-scout.md'), 'utf8')).toMatch(/^---\nname: sw-scout/);
  });
});

describe('extras', () => {
  it('adds skills, swaps the lead for its role and adds other agents as helpers', () => {
    const { items, lib } = setup();
    const crew = crewFor(indexLibrary(lib), 'mobile-dev', DEFAULT_STACK);
    expect(crew.lead?.name).toBe('flutter-developer');
    const extras = [
      { kind: 'skill' as const, name: 'pricing-subscription', source: 'shared' as const, appId: null, role: null },
      {
        kind: 'agent' as const,
        name: 'flutter-developer-riverpod',
        source: 'shared' as const,
        appId: 'app_1',
        role: 'mobile-dev',
      },
      { kind: 'agent' as const, name: 'gone', source: 'shared' as const, appId: null, role: null },
    ];
    const a = applyExtras(crew, { extras, items, appId: 'app_1', role: 'mobile-dev' });
    expect(a.lead?.name).toBe('flutter-developer-riverpod');
    expect(a.skills.map((s) => s.name)).toContain('pricing-subscription');
    // Another app: the app-scoped agent does not apply; the global skill does.
    const b = applyExtras(crew, { extras, items, appId: 'app_2', role: 'mobile-dev' });
    expect(b.lead?.name).toBe('flutter-developer');
    expect(b.skills.map((s) => s.name)).toContain('pricing-subscription');
    // The crew passed in is not changed.
    expect(crew.skills.map((s) => s.name)).not.toContain('pricing-subscription');
  });
});

describe('drafts', () => {
  it('writes a draft once, edits front matter, and lists skill files with SKILL.md first', () => {
    const { shared } = setup();
    const p = writeDraft(shared, {
      kind: 'agent',
      name: 'release-notes',
      description: 'Writes release notes\nfrom merged modules',
      team: 'devops',
      skills: ['a', 'b'],
    });
    expect(p).toBe(sharedPath(shared, 'agent', 'release-notes'));
    const text = readFileSync(p, 'utf8');
    expect(text).toContain('description: "Writes release notes from merged modules"');
    expect(text).toContain('status: draft');
    writeFileSync(p, 'changed');
    writeDraft(shared, { kind: 'agent', name: 'release-notes', description: 'x', team: 'devops' });
    expect(readFileSync(p, 'utf8')).toBe('changed');
    expect(setFrontmatter('---\nname: a\nstatus: draft\n---\nbody', 'status', 'published')).toBe(
      '---\nname: a\nstatus: published\n---\nbody',
    );
    expect(setFrontmatter('---\nname: a\n---\nbody', 'version', '1.0.0')).toContain('version: 1.0.0\n---\nbody');
    expect(skillFiles(join(shared, 'skills', 'pricing-subscription'))).toEqual([
      { path: 'SKILL.md', dir: false },
      { path: 'references', dir: true },
      { path: 'references/tiers.md', dir: false },
    ]);
    expect(() => sharedPath(shared, 'skill', '../etc')).toThrow();
  });
});
