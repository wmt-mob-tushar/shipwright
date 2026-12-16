import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  crewFor,
  crewGaps,
  DEFAULT_STACK,
  indexLibrary,
  installAppCrew,
  installCrew,
  parseFrontmatter,
  rolesForStack,
  ruleFor,
  syncLibrary,
  teamOf,
} from './index';

function fixture(): string {
  const root = mkdtempSync(join(tmpdir(), 'swlib-'));
  const put = (rel: string, text: string) => {
    mkdirSync(join(root, rel, '..'), { recursive: true });
    writeFileSync(join(root, rel), text);
  };
  put(
    'Flutter_Agentic_coding_guidelines/agents/flutter-developer.md',
    '---\nname: flutter-developer\ndescription: Implements Flutter features\nmodel: opus\n---\n\nBuild screens the WMT way.\n',
  );
  put(
    'Flutter_Agentic_coding_guidelines/agents/flutter-code-reviewer.md',
    '---\nname: flutter-code-reviewer\ndescription: Reviews Flutter\n---\nReview.\n',
  );
  for (const s of ['flutter-architecture', 'screen-ui-guidelines', 'bloc-state', 'reusable-ui-components'])
    put(
      `Flutter_Agentic_coding_guidelines/skills/${s}/SKILL.md`,
      `---\nname: ${s}\ndescription: >\n  ${s} rules\n---\nBody\n`,
    );
  put('Flutter_Agentic_coding_guidelines/skills/flutter-architecture/references/layers.md', 'ref');
  put('QA_Agentic_Guideline/agents/qa-engineer.md', '---\nname: qa-engineer\ndescription: QA\n---\nNegative first.\n');
  put(
    'MERN_Agentic_coding_guidelines/backend-development-process/agents/senior-node-backend.md',
    '---\nname: senior-node-backend\ndescription: Node\n---\nNode.\n',
  );
  put('README.md', '# index');
  return root;
}

describe('library', () => {
  it('parses front matter, including folded values', () => {
    const { data, body } = parseFrontmatter(
      '---\nname: a\ndescription: >\n  long\n  text\nmodel: "sonnet"\n---\nhello',
    );
    expect(data).toEqual({ name: 'a', description: '> long text', model: 'sonnet' });
    expect(body).toBe('hello');
  });

  it('maps folders to teams', () => {
    expect(teamOf('MERN_Agentic_coding_guidelines/nextjs-development-process/agents/x.md')).toBe('nextjs');
    expect(teamOf('QA_Agentic_Guideline/skills/a/SKILL.md')).toBe('qa');
    expect(teamOf('docs/x.md')).toBeNull();
  });

  it('indexes agents and skills plus the built-in Shipwright agents', () => {
    const idx = indexLibrary(fixture());
    const names = idx.entries.map((e) => `${e.kind}:${e.name}`);
    expect(names).toContain('agent:flutter-developer');
    expect(names).toContain('skill:flutter-architecture');
    expect(names).toContain('agent:sw-scout');
    expect(names).not.toContain('agent:README');
    expect(indexLibrary(null).entries.every((e) => e.builtIn)).toBe(true);
  });

  it('picks the crew for a Flutter developer, leaving out BLoC skills on Riverpod apps', () => {
    const idx = indexLibrary(fixture());
    const crew = crewFor(idx, 'mobile-dev', DEFAULT_STACK);
    expect(crew.lead?.name).toBe('flutter-developer');
    // The team's UI skills are written for BLoC streams, so a Riverpod app leaves them out too.
    expect(crew.skills.map((s) => s.name)).toEqual(['flutter-architecture']);
    expect(crew.helpers.map((h) => h.name)).toEqual([
      'sw-scout',
      'sw-gatekeeper',
      'flutter-code-reviewer',
      'sw-handoff',
    ]);
    const bloc = crewFor(idx, 'mobile-dev', { ...DEFAULT_STACK, flutterState: 'wmt-bloc' });
    expect(bloc.skills.map((s) => s.name)).toContain('bloc-state');
    expect(bloc.skills.map((s) => s.name)).toContain('screen-ui-guidelines');
    expect(crewFor(idx, 'backend-dev', { ...DEFAULT_STACK, backend: 'node' }).lead?.name).toBe('senior-node-backend');
  });

  it('installs skills and helpers without touching the app’s own files, and excludes them from git', () => {
    const bloc = { ...DEFAULT_STACK, flutterState: 'wmt-bloc' as const };
    const root = fixture();
    const idx = indexLibrary(root);
    const cwd = mkdtempSync(join(tmpdir(), 'swapp-'));
    mkdirSync(join(cwd, '.git', 'info'), { recursive: true });
    mkdirSync(join(cwd, '.claude', 'skills', 'screen-ui-guidelines'), { recursive: true });
    writeFileSync(join(cwd, '.claude', 'skills', 'screen-ui-guidelines', 'SKILL.md'), 'the app’s own');
    const out = installCrew({ cwd, crew: crewFor(idx, 'mobile-dev', bloc), libraryRoot: root });
    expect(out.instructions).toBe('Build screens the WMT way.');
    expect(out.skills).toEqual(['flutter-architecture', 'reusable-ui-components', 'bloc-state']);
    expect(readFileSync(join(cwd, '.claude', 'skills', 'screen-ui-guidelines', 'SKILL.md'), 'utf8')).toBe(
      'the app’s own',
    );
    expect(existsSync(join(cwd, '.claude', 'skills', 'flutter-architecture', 'references', 'layers.md'))).toBe(true);
    expect(readFileSync(join(cwd, '.claude', 'agents', 'sw-scout.md'), 'utf8')).toMatch(/^---\nname: sw-scout\n/);
    const exclude = readFileSync(join(cwd, '.git', 'info', 'exclude'), 'utf8');
    expect(exclude).toContain('.claude/skills/flutter-architecture/');
    expect(exclude).toContain('.claude/agents/sw-scout.md');
    expect(out.index).toContain('Company guidelines:');
    // A second install replaces Shipwright's own copies and still leaves the app's skill alone.
    expect(installCrew({ cwd, crew: crewFor(idx, 'mobile-dev', bloc), libraryRoot: root }).skills).toEqual([
      'flutter-architecture',
      'reusable-ui-components',
      'bloc-state',
    ]);
  });

  it('adds skills from extra folders for stacks the team library lacks, and prunes ones no role uses', () => {
    const root = fixture();
    const extra = mkdtempSync(join(tmpdir(), 'swextra-'));
    mkdirSync(join(extra, 'flutter-riverpod-expert'), { recursive: true });
    writeFileSync(
      join(extra, 'flutter-riverpod-expert', 'SKILL.md'),
      '---\nname: flutter-riverpod-expert\ndescription: Riverpod\n---\nUse riverpod.',
    );
    const idx = indexLibrary(root, [extra, join(extra, 'missing')]);
    expect(crewFor(idx, 'mobile-dev', DEFAULT_STACK).skills.map((s) => s.name)).toEqual([
      'flutter-architecture',
      'flutter-riverpod-expert',
    ]);
    const cwd = mkdtempSync(join(tmpdir(), 'swapp-'));
    // An older install left a BLoC skill behind; the app's own skill is never touched.
    const skills = join(cwd, '.claude', 'skills');
    mkdirSync(join(skills, 'screen-ui-guidelines'), { recursive: true });
    mkdirSync(join(skills, 'my-own'), { recursive: true });
    writeFileSync(join(skills, '.shipwright-managed'), 'screen-ui-guidelines');
    installAppCrew({ cwd, index: idx, stack: DEFAULT_STACK, roles: ['mobile-dev'] });
    expect(existsSync(join(skills, 'screen-ui-guidelines'))).toBe(false);
    expect(existsSync(join(skills, 'my-own'))).toBe(true);
    expect(existsSync(join(skills, 'flutter-riverpod-expert', 'SKILL.md'))).toBe(true);
  });

  it('clones once, then fast-forwards', async () => {
    const home = mkdtempSync(join(tmpdir(), 'swhome-'));
    const calls: string[] = [];
    const exec = async (bin: string, args: string[]) => {
      calls.push(`${bin} ${args.join(' ')}`);
      if (args[0] === 'clone') mkdirSync(join(args.at(-1)!, '.git'), { recursive: true });
      return { stdout: 'Already up to date.', stderr: '' };
    };
    expect((await syncLibrary({ home, exec })).message).toBe('Cloned development');
    expect((await syncLibrary({ home, exec })).message).toBe('Already up to date.');
    expect(calls[0]).toMatch(/^git clone --depth 50 --branch development /);
    expect(calls.slice(1).map((c) => c.split(' ')[1])).toEqual(['fetch', 'checkout', 'merge']);
  });

  const real = join(__dirname, '../../../../agentic-coding-guidelines');
  it.skipIf(!existsSync(join(real, 'README.md')))('indexes the real team library', () => {
    const idx = indexLibrary(real);
    expect(idx.entries.filter((e) => e.kind === 'agent' && !e.builtIn).length).toBeGreaterThanOrEqual(20);
    expect(idx.entries.filter((e) => e.kind === 'skill').length).toBeGreaterThanOrEqual(35);
    const crew = crewFor(idx, 'mobile-dev');
    expect(crew.lead?.name).toBe('flutter-developer');
    expect(crew.skills.length).toBeGreaterThanOrEqual(5);
    expect(crewFor(idx, 'qa-tests').lead?.name).toBe('flutter-test-engineer');
    expect(crewFor(idx, 'devops').skills.map((s) => s.name)).toContain('wmt-devops');
  });

  it.skipIf(!existsSync(join(real, 'README.md')))('installs the whole crew for a new Flutter + Supabase app', () => {
    const idx = indexLibrary(real);
    const { woken, notWoken } = rolesForStack(DEFAULT_STACK);
    expect(woken).toContain('mobile-dev');
    expect(woken).toContain('supabase');
    expect(woken).not.toContain('backend-dev');
    expect(notWoken).toContain('scout-sort');
    expect(rolesForStack({ ...DEFAULT_STACK, backend: 'node' }, { discovery: false }).woken).not.toContain('analyst-a');
    const cwd = mkdtempSync(join(tmpdir(), 'app-'));
    mkdirSync(join(cwd, '.git', 'info'), { recursive: true });
    const r = installAppCrew({
      cwd,
      index: idx,
      stack: DEFAULT_STACK,
      roles: woken,
      describe: (role) => ({ label: role, model: 'sonnet', effort: 'medium' }),
    });
    expect(r.roles.find((x) => x.role === 'mobile-dev')?.lead).toBe('flutter-developer');
    expect(r.skills).toContain('flutter-architecture');
    expect(r.skills).not.toContain('bloc-state');
    expect(existsSync(join(cwd, '.claude/skills/flutter-architecture/SKILL.md'))).toBe(true);
    expect(existsSync(join(cwd, '.claude/agents/sw-scout.md'))).toBe(true);
    const doc = readFileSync(join(cwd, '.shipwright/crew.md'), 'utf8');
    expect(doc).toContain('| mobile-dev (`mobile-dev`) | sonnet · medium | flutter-developer |');
    expect(readFileSync(join(cwd, '.git/info/exclude'), 'utf8')).toContain('.claude/skills/flutter-architecture/');
  });
  it('wakes the database designer for database backends and names its skills', () => {
    expect(rolesForStack(DEFAULT_STACK).woken).toContain('db-designer');
    expect(rolesForStack({ ...DEFAULT_STACK, backend: 'laravel' }).woken).toContain('db-designer');
    expect(rolesForStack({ ...DEFAULT_STACK, backend: 'firebase' }).woken).not.toContain('db-designer');
    expect(rolesForStack({ ...DEFAULT_STACK, backend: null }).notWoken).toContain('db-designer');
    expect(ruleFor('db-designer', DEFAULT_STACK).skills).toEqual([
      'database-schema-designer',
      'supabase',
      'supabase-postgres-best-practices',
    ]);
    expect(ruleFor('db-designer', { ...DEFAULT_STACK, backend: 'node' }).skills).toContain('sequelize-db-generator');
    expect(ruleFor('security', DEFAULT_STACK).skills).toContain('security-threat-model');
    expect(ruleFor('mobile-dev', DEFAULT_STACK).leftOut).toEqual([
      'screen-ui-guidelines',
      'reusable-ui-components',
      'bloc-state',
    ]);
  });

  it('lists the skills and agents a rule names that no index has', () => {
    const idx = indexLibrary(fixture());
    const gaps = crewGaps(idx, ['db-designer', 'security'], DEFAULT_STACK);
    const names = gaps.map((g) => `${g.kind}:${g.name}`);
    expect(names).toContain('skill:database-schema-designer');
    expect(names).toContain('skill:security-threat-model');
    expect(names).toContain('agent:qa-security-tester');
    // Built-in helpers are always there.
    expect(names).not.toContain('agent:sw-scout');
    expect(gaps.find((g) => g.name === 'supabase-postgres-best-practices')?.roles).toEqual(['db-designer', 'security']);
  });
});

describe('built-in QA skills', () => {
  it('indexes the built-in skill folder as built-in and gives QA roles the device skills', () => {
    // The same folders @shipwright/qa-kit writes to ~/.shipwright/skills (writeBuiltInSkills).
    const dir = mkdtempSync(join(tmpdir(), 'sw-builtin-'));
    for (const n of [
      'sw-device-qa',
      'sw-bug-reporter',
      'sw-locator-healer',
      'qa-playbook',
      'sw-security-tester',
      'sw-store-readiness',
      'sw-test-case-writer',
    ]) {
      mkdirSync(join(dir, n), { recursive: true });
      writeFileSync(join(dir, n, 'SKILL.md'), `---\nname: ${n}\ndescription: QA skill ${n}\n---\n\nBody`);
    }
    const index = indexLibrary(null, [], [dir]);
    const qa = index.entries.find((e) => e.name === 'sw-device-qa');
    expect(qa).toMatchObject({ kind: 'skill', team: 'shipwright', builtIn: true });
    const device = crewFor(index, 'qa-device');
    expect(device.skills.map((s) => s.name)).toEqual([
      'sw-device-qa',
      'sw-bug-reporter',
      'sw-locator-healer',
      'qa-playbook',
    ]);
    expect(device.helpers.map((h) => h.name)).toEqual(['sw-scout', 'sw-flow-author']);
    expect(crewFor(index, 'security').skills[0]?.name).toBe('sw-security-tester');
    expect(crewFor(index, 'store').skills.map((s) => s.name)).toEqual(['sw-store-readiness']);
    expect(crewFor(index, 'qa-flow').skills.map((s) => s.name)).toEqual(['sw-test-case-writer', 'qa-playbook']);
  });

  it('gives React Native apps the Ignite/Expo crew skills', () => {
    const extra = mkdtempSync(join(tmpdir(), 'swrn-'));
    for (const n of ['react-native-best-practices', 'building-native-ui', 'expo-ui']) {
      mkdirSync(join(extra, n), { recursive: true });
      writeFileSync(join(extra, n, 'SKILL.md'), `---\nname: ${n}\ndescription: ${n}\n---\nbody`);
    }
    const idx = indexLibrary(fixture(), [extra]);
    const rn = { ...DEFAULT_STACK, mobile: 'react-native' as const };
    expect(crewFor(idx, 'mobile-dev', rn).skills.map((s) => s.name)).toEqual([
      'react-native-best-practices',
      'building-native-ui',
      'expo-ui',
    ]);
    expect(crewFor(idx, 'architect', rn).skills.map((s) => s.name)).toContain('react-native-best-practices');
  });
});
