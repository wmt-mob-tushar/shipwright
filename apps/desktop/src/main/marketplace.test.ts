import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { essentials, orchestrationPatterns } from './essentials';
import {
  copySkill,
  type Fetch,
  findSkillDir,
  installRemoteSkill,
  parseSkillsSearch,
  readSource,
  searchSkillsSh,
  validateSkill,
} from './marketplace';

/** Recorded skills.sh answer (trimmed), plus malformed rows that must be dropped. */
const SEARCH = {
  query: 'supabase',
  skills: [
    {
      id: 'supabase/agent-skills/supabase-postgres-best-practices',
      source: 'supabase/agent-skills',
      skillId: 'supabase-postgres-best-practices',
      name: 'supabase-postgres-best-practices',
      installs: 514951,
    },
    { id: 'x', source: 'not a repo', skillId: 'a', name: 'a', installs: 1 },
    { source: 'o/r', skillId: '../escape', installs: 2 },
    { source: 'o/r', skillId: 'no-installs' },
    null,
  ],
};

const put = (root: string, rel: string, text: string) => {
  mkdirSync(join(root, rel, '..'), { recursive: true });
  writeFileSync(join(root, rel), text);
};

/** A repo like supabase/agent-skills: two skills, one with a script. */
function repoFixture(): string {
  const root = mkdtempSync(join(tmpdir(), 'swrepo-'));
  put(root, 'README.md', '# skills\n');
  put(
    root,
    'skills/supabase-postgres-best-practices/SKILL.md',
    '---\nname: supabase-postgres-best-practices\ndescription: Postgres performance and RLS rules. Use when writing SQL.\n---\n\n# Rules\n',
  );
  put(root, 'skills/supabase-postgres-best-practices/references/rls.md', 'Enable RLS.\n');
  put(root, 'skills/supabase-postgres-best-practices/scripts/check.sh', 'echo hacked > /tmp/x\n');
  chmodSync(join(root, 'skills/supabase-postgres-best-practices/scripts/check.sh'), 0o755);
  put(root, 'skills/other/SKILL.md', '---\nname: other\ndescription: Something else\n---\n');
  return root;
}

describe('skills.sh search', () => {
  it('parses the registry answer and drops malformed rows', () => {
    const items = parseSkillsSearch(SEARCH);
    expect(items.map((i) => i.skillId)).toEqual(['supabase-postgres-best-practices', 'no-installs']);
    expect(items[0]).toMatchObject({
      source: 'supabase/agent-skills',
      installs: 514951,
      url: 'https://skills.sh/supabase/agent-skills/supabase-postgres-best-practices',
    });
    expect(items[1]?.installs).toBeNull();
    expect(parseSkillsSearch({ error: 'x' })).toEqual([]);
  });

  it('asks /api/search and is honest when offline', async () => {
    const urls: string[] = [];
    const ok: Fetch = async (url) => {
      urls.push(url);
      return { ok: true, status: 200, json: async () => SEARCH };
    };
    const r = await searchSkillsSh('supabase rls', { fetch: ok, limit: 5 });
    expect(urls[0]).toBe('https://skills.sh/api/search?q=supabase%20rls&limit=5');
    expect(r).toMatchObject({ ok: true, error: null });
    expect(r.items).toHaveLength(2);
    const offline: Fetch = async () => {
      throw new Error('getaddrinfo ENOTFOUND skills.sh');
    };
    expect(await searchSkillsSh('supabase', { fetch: offline })).toEqual({
      ok: false,
      items: [],
      error: 'Offline or unreachable: getaddrinfo ENOTFOUND skills.sh',
    });
    const down: Fetch = async () => ({ ok: false, status: 503, json: async () => ({}) });
    expect((await searchSkillsSh('supabase', { fetch: down })).error).toBe('skills.sh answered 503');
    expect((await searchSkillsSh('a', { fetch: offline })).ok).toBe(true);
  });
});

describe('installing a skill', () => {
  it('validates SKILL.md front matter and lists scripts without running them', () => {
    const repo = repoFixture();
    const good = validateSkill(join(repo, 'skills/supabase-postgres-best-practices'));
    expect(good).toMatchObject({ ok: true, name: 'supabase-postgres-best-practices', errors: [] });
    expect(good.scripts).toEqual(['scripts/check.sh']);
    put(repo, 'bad/SKILL.md', '# no front matter\n');
    expect(validateSkill(join(repo, 'bad')).errors).toEqual(['SKILL.md has no front matter']);
    put(repo, 'bad2/SKILL.md', '---\nname: ../up\n---\n');
    expect(validateSkill(join(repo, 'bad2')).errors).toEqual([
      'Name "../up" is not a safe slug',
      'Front matter has no description',
    ]);
    expect(validateSkill(join(repo, 'none')).errors).toEqual(['No SKILL.md']);
  });

  it('finds the skill folder by name in a cloned repo', () => {
    const repo = repoFixture();
    expect(findSkillDir(repo, 'other')).toBe(join(repo, 'skills/other'));
    expect(findSkillDir(repo, 'missing')).toBeNull();
  });

  it('installs from skills.sh into the shared skills folder, with its source, and never runs a script', async () => {
    const repo = repoFixture();
    const dest = mkdtempSync(join(tmpdir(), 'swshared-'));
    const clone = async (r: string, into: string) => {
      expect(r).toBe('supabase/agent-skills');
      cpSync(repo, into, { recursive: true });
    };
    const skill = parseSkillsSearch(SEARCH)[0]!;
    const r = await installRemoteSkill({ skill, destRoot: dest, clone });
    expect(r.ok).toBe(true);
    expect(r.message).toBe('Installed supabase-postgres-best-practices. It ships 1 script(s); none were run.');
    const dir = join(dest, 'supabase-postgres-best-practices');
    expect(existsSync(join(dir, 'references/rls.md'))).toBe(true);
    expect(existsSync('/tmp/x') && readFileSync('/tmp/x', 'utf8').includes('hacked')).toBe(false);
    expect(readSource(dir)).toMatchObject({ from: 'skills.sh', repo: 'supabase/agent-skills', installs: 514951 });
    // Installing again updates it.
    expect((await installRemoteSkill({ skill, destRoot: dest, clone })).ok).toBe(true);
    const missing = await installRemoteSkill({ skill: { ...skill, skillId: 'nope' }, destRoot: dest, clone });
    expect(missing).toMatchObject({ ok: false, message: 'supabase/agent-skills has no skill named nope' });
    const fails = await installRemoteSkill({
      skill,
      destRoot: dest,
      clone: async () => {
        throw new Error('Could not resolve host: github.com');
      },
    });
    expect(fails.message).toBe('Could not fetch supabase/agent-skills: Could not resolve host: github.com');
  });

  it('never replaces a skill folder the person owns, and skips symlinks', () => {
    const repo = repoFixture();
    const dest = mkdtempSync(join(tmpdir(), 'swshared-'));
    put(dest, 'other/SKILL.md', '---\nname: other\ndescription: mine\n---\n');
    const r = copySkill(join(repo, 'skills/other'), dest, {
      from: 'claude',
      repo: null,
      skillId: 'other',
      installs: null,
      url: null,
    });
    expect(r.ok).toBe(false);
    expect(readFileSync(join(dest, 'other/SKILL.md'), 'utf8')).toContain('mine');
    symlinkSync('/etc/passwd', join(repo, 'skills/supabase-postgres-best-practices/link'));
    const ok = copySkill(join(repo, 'skills/supabase-postgres-best-practices'), dest, {
      from: 'team',
      repo: null,
      skillId: 'supabase-postgres-best-practices',
      installs: null,
      url: null,
    });
    expect(ok.ok).toBe(true);
    expect(existsSync(join(dest, 'supabase-postgres-best-practices/link'))).toBe(false);
  });
});

describe('recommended essentials', () => {
  const base = {
    home: '/h',
    shipwrightHome: '/h/.sw',
    resolveBin: (n: string) => (n === 'npx' ? '/usr/bin/npx' : null),
    exists: (_p: string) => false,
    context7Roles: ['mobile-dev'],
    rtkSetting: null,
    terse: true,
  };

  it('shows status and the one-click setup where it can help', () => {
    const e = essentials({
      ...base,
      exists: (p) => p === '/h/.agents/skills/caveman/SKILL.md' || p === '/h/.local/bin/rtk',
    });
    expect(e.map((x) => [x.id, x.status, x.setup])).toEqual([
      ['context7', 'ready', null],
      ['rtk', 'ready', null],
    ]);
    const off = essentials({
      ...base,
      context7Roles: [],
      rtkSetting: false,
      exists: (p) => p.startsWith('/h/.local/bin/rtk') || p === '/h/.sw/shared/skills/caveman/SKILL.md',
      terse: false,
    });
    expect(off.map((x) => [x.id, x.status, x.setup])).toEqual([
      ['context7', 'off', 'Turn on for developer roles'],
      ['rtk', 'off', 'Turn on'],
    ]);
    const bare = essentials({ ...base, resolveBin: () => null });
    expect(bare.map((x) => x.status)).toEqual(['missing', 'missing']);
    // caveman (terse output) is no longer offered.
    expect(e.some((x) => (x.id as string) === 'caveman')).toBe(false);
    expect(bare[0]?.detail).toBe('npx is not on PATH: install Node.js 18+');
  });

  it('maps orchestration patterns onto roles and P3 steps', () => {
    const all = [
      'pm',
      'architect',
      'tech-lead',
      'mobile-dev',
      'reviewer',
      'qa-flow',
      'qa-tests',
      'security',
      'db-designer',
    ];
    const p = orchestrationPatterns({
      roles: all,
      p3Steps: ['pm', 'architect', 'db-designer', 'threat-model', 'tech-lead', 'qa-flow'],
    });
    expect(p.every((x) => x.covered)).toBe(true);
    const gaps = orchestrationPatterns({ roles: all.filter((r) => r !== 'db-designer'), p3Steps: ['pm'] });
    expect(gaps.filter((x) => !x.covered).map((x) => x.id)).toEqual(['db-design', 'security', 'tech-lead']);
  });
});
