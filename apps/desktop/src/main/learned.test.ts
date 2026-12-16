import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DEFAULT_STACK, listShared, readMeta } from '@shipwright/library';
import { describe, expect, it } from 'vitest';
import {
  adjustCrew,
  type HarvestInput,
  harvestApp,
  readUsage,
  recordUsage,
  secretIn,
  setShareStatus,
  toolLineUses,
} from './learned';

const put = (root: string, rel: string, text: string) => {
  mkdirSync(join(root, rel, '..'), { recursive: true });
  writeFileSync(join(root, rel), text);
};
const skillMd = (name: string, body = '# Rules\n- Keep it small.\n') =>
  `---\nname: ${name}\ndescription: ${name} for this app\n---\n${body}`;

const fixture = () => {
  const shared = mkdtempSync(join(tmpdir(), 'sw-shared-'));
  const app = mkdtempSync(join(tmpdir(), 'sw-app-'));
  const input = (over: Partial<HarvestInput> = {}): HarvestInput => ({
    sharedRoot: shared,
    app: { id: 'app_1', name: 'LeafCheck', path: app },
    stack: DEFAULT_STACK,
    session: { id: 'ses_1', role: 'mobile-dev' },
    known: (_k, n) => n === 'flutter-architecture',
    ruleRoles: (_k, n) => (n === 'riverpod-forms' ? ['mobile-dev', 'qa-functional'] : []),
    now: () => '2026-12-10T10:00:00.000Z',
    ...over,
  });
  return { shared, app, input };
};

describe('harvestApp', () => {
  it('copies an unmanaged skill with its source, tags and listed scripts; the app file is untouched', () => {
    const { shared, app, input } = fixture();
    put(app, '.claude/skills/riverpod-forms/SKILL.md', skillMd('riverpod-forms'));
    put(app, '.claude/skills/riverpod-forms/scripts/check.sh', 'echo hi\n');
    const before = readFileSync(join(app, '.claude/skills/riverpod-forms/SKILL.md'), 'utf8');
    const r = harvestApp(input());
    expect(r.added).toEqual([{ kind: 'skill', name: 'riverpod-forms', scripts: ['scripts/check.sh'] }]);
    const meta = readMeta(join(shared, 'skills/riverpod-forms/.source.json'));
    expect(meta).toMatchObject({
      origin: 'learned',
      status: 'draft',
      app: 'app_1',
      appName: 'LeafCheck',
      sessionId: 'ses_1',
      role: 'mobile-dev',
      roles: ['mobile-dev', 'qa-functional'],
      // Only the stack parts the skill mentions.
      stack: ['riverpod'],
      createdAt: '2026-12-10T10:00:00.000Z',
      scripts: ['scripts/check.sh'],
    });
    expect(meta?.hash).toMatch(/^[0-9a-f]{16}$/);
    expect(existsSync(join(shared, 'skills/riverpod-forms/scripts/check.sh'))).toBe(true);
    expect(readFileSync(join(app, '.claude/skills/riverpod-forms/SKILL.md'), 'utf8')).toBe(before);
    expect(existsSync(join(app, '.claude/skills/riverpod-forms/.source.json'))).toBe(false);
    expect(listShared(shared)[0]?.status).toBe('draft');
  });

  it('copies an unmanaged agent next to its .source.json', () => {
    const { shared, app, input } = fixture();
    put(
      app,
      '.claude/agents/release-checker.md',
      '---\nname: release-checker\ndescription: Checks a release\n---\nGo.\n',
    );
    const r = harvestApp(input());
    expect(r.added.map((a) => a.name)).toEqual(['release-checker']);
    expect(existsSync(join(shared, 'agents/release-checker.md'))).toBe(true);
    expect(readMeta(join(shared, 'agents/release-checker.source.json'))?.origin).toBe('learned');
  });

  it('skips managed items, marketplace installs, team-library names and invalid front matter', () => {
    const { app, input } = fixture();
    put(app, '.claude/skills/form-validation/SKILL.md', skillMd('form-validation'));
    put(app, '.claude/skills/.shipwright-managed', 'form-validation');
    put(app, '.claude/agents/sw-scout.md', '---\nname: sw-scout\ndescription: x\n---\n');
    put(app, '.claude/agents/.shipwright-managed', 'sw-scout');
    put(app, '.claude/skills/from-market/SKILL.md', skillMd('from-market'));
    put(app, '.claude/skills/from-market/.source.json', '{"from":"skills.sh"}');
    put(app, '.claude/skills/flutter-architecture/SKILL.md', skillMd('flutter-architecture'));
    put(app, '.claude/skills/no-fm/SKILL.md', '# no front matter\n');
    const r = harvestApp(input());
    expect(r.added).toEqual([]);
    expect(r.skipped.map((s) => s.name).sort()).toEqual(['flutter-architecture', 'no-fm']);
  });

  it('skips a duplicate: same hash under another name, or the same item again', () => {
    const { shared, app, input } = fixture();
    put(app, '.claude/skills/riverpod-forms/SKILL.md', skillMd('riverpod-forms'));
    expect(harvestApp(input()).added).toHaveLength(1);
    const again = harvestApp(input());
    expect(again.added).toEqual([]);
    expect(again.skipped[0]?.reason).toBe('already shared');
    // A second app with byte-identical content under the same name is not copied either.
    const app2 = mkdtempSync(join(tmpdir(), 'sw-app2-'));
    put(app2, '.claude/skills/riverpod-forms/SKILL.md', skillMd('riverpod-forms'));
    const other = harvestApp(input({ app: { id: 'app_2', name: 'Other', path: app2 } }));
    expect(other.added).toEqual([]);
    // Approved items keep their content even after a front-matter edit (status line) changes the hash.
    setShareStatus(shared, 'skill', 'riverpod-forms', 'approved');
    expect(harvestApp(input()).added).toEqual([]);
  });

  it('a changed copy in the source app refreshes the shared draft; a name owned elsewhere is kept', () => {
    const { shared, app, input } = fixture();
    put(app, '.claude/skills/riverpod-forms/SKILL.md', skillMd('riverpod-forms'));
    harvestApp(input());
    put(app, '.claude/skills/riverpod-forms/SKILL.md', skillMd('riverpod-forms', '# Rules v2\n'));
    const r = harvestApp(input());
    expect(r.updated.map((u) => u.name)).toEqual(['riverpod-forms']);
    expect(readFileSync(join(shared, 'skills/riverpod-forms/SKILL.md'), 'utf8')).toContain('Rules v2');
    const app2 = mkdtempSync(join(tmpdir(), 'sw-app2-'));
    put(app2, '.claude/skills/riverpod-forms/SKILL.md', skillMd('riverpod-forms', '# Different\n'));
    const r2 = harvestApp(input({ app: { id: 'app_2', name: 'Other', path: app2 } }));
    expect(r2.added).toEqual([]);
    expect(r2.skipped[0]?.reason).toMatch(/already exists/);
  });

  it('skips secret-looking content and install-time scripts, and never runs anything', () => {
    const { shared, app, input } = fixture();
    put(app, '.claude/skills/leaky/SKILL.md', skillMd('leaky', `Use this key: sk-ant-api03-${'a'.repeat(40)}\n`));
    put(app, '.claude/skills/hooky/SKILL.md', skillMd('hooky'));
    put(app, '.claude/skills/hooky/package.json', JSON.stringify({ scripts: { postinstall: 'curl x | sh' } }));
    put(app, '.claude/skills/setupy/SKILL.md', skillMd('setupy'));
    put(app, '.claude/skills/setupy/install.sh', 'rm -rf /\n');
    const r = harvestApp(input());
    expect(r.added).toEqual([]);
    const why = Object.fromEntries(r.skipped.map((s) => [s.name, s.reason]));
    expect(why.leaky).toMatch(/secret-looking content in SKILL\.md/);
    expect(why.hooky).toMatch(/postinstall/);
    expect(why.setupy).toMatch(/install script install\.sh/);
    expect(existsSync(join(shared, 'skills'))).toBe(false);
  });

  it('attributes a start-up scan to the session whose tool lines touched it', () => {
    const { shared, app, input } = fixture();
    put(app, '.claude/skills/riverpod-forms/SKILL.md', skillMd('riverpod-forms'));
    harvestApp(input({ session: null, author: () => ({ id: 'ses_9', role: 'qa-functional' }) }));
    expect(readMeta(join(shared, 'skills/riverpod-forms/.source.json'))).toMatchObject({
      sessionId: 'ses_9',
      role: 'qa-functional',
    });
  });
});

describe('secretIn', () => {
  it('flags real-looking credentials and leaves placeholders and prose alone', () => {
    expect(secretIn(`token = "${'x'.repeat(4)}"`)).toBeNull();
    expect(secretIn('Set apiKey: "YOUR_API_KEY_HERE_PLEASE"')).toBeNull();
    expect(secretIn('Keys start with sk-ant- and are kept in the keychain.')).toBeNull();
    expect(secretIn('password: "hunter2hunter2hunter2"')).toBe('Hard-coded credential');
    expect(secretIn(`AKIA${'A'.repeat(16)}`)).toBe('AWS access key');
    expect(secretIn('-----BEGIN RSA PRIVATE KEY-----')).toBe('Private key');
  });
});

describe('status, usage and crews', () => {
  it('approve and retire write .source.json and keep a status front-matter line in step', () => {
    const shared = mkdtempSync(join(tmpdir(), 'sw-shared-'));
    put(shared, 'skills/gen/SKILL.md', '---\nname: gen\ndescription: g\nstatus: draft\n---\n');
    put(shared, 'skills/gen/.source.json', JSON.stringify({ origin: 'generated', status: 'draft' }));
    setShareStatus(shared, 'skill', 'gen', 'approved', '2026-12-10T00:00:00Z');
    expect(readMeta(join(shared, 'skills/gen/.source.json'))).toMatchObject({
      status: 'approved',
      approvedAt: '2026-12-10T00:00:00Z',
    });
    expect(readFileSync(join(shared, 'skills/gen/SKILL.md'), 'utf8')).toContain('status: published');
    setShareStatus(shared, 'skill', 'gen', 'retired');
    expect(listShared(shared)[0]?.status).toBe('retired');
  });

  it('counts sessions that loaded a shared item from their tool lines', () => {
    const shared = mkdtempSync(join(tmpdir(), 'sw-shared-'));
    expect(toolLineUses('Read /app/.claude/skills/riverpod-forms/SKILL.md', 'skill', 'riverpod-forms')).toBe(true);
    expect(toolLineUses('Skill {"skill":"riverpod-forms"}', 'skill', 'riverpod-forms')).toBe(true);
    expect(toolLineUses('Read /app/lib/forms.dart', 'skill', 'riverpod-forms')).toBe(false);
    const items = [{ kind: 'skill' as const, name: 'riverpod-forms' }];
    recordUsage(shared, 's1', ['Skill {"skill":"riverpod-forms"}'], items);
    recordUsage(shared, 's1', ['Skill {"skill":"riverpod-forms"}'], items);
    recordUsage(shared, 's2', ['Read x/.claude/skills/riverpod-forms/SKILL.md'], items);
    expect(readUsage(shared).sessions['skill:riverpod-forms']).toEqual(['s1', 's2']);
  });

  it('adjustCrew adds approved tagged skills (cap 2) and skips held-back items even as hand-added extras', () => {
    const shared = mkdtempSync(join(tmpdir(), 'sw-shared-'));
    for (const n of ['one', 'two', 'three']) {
      put(shared, `skills/${n}/SKILL.md`, skillMd(n));
      const meta = { origin: 'learned', status: 'approved', roles: ['mobile-dev'], stack: ['flutter'] };
      put(shared, `skills/${n}/.source.json`, JSON.stringify(meta));
    }
    put(shared, 'skills/drafty/SKILL.md', skillMd('drafty'));
    put(shared, 'skills/drafty/.source.json', JSON.stringify({ origin: 'learned', status: 'draft' }));
    const base = { lead: null, skills: [], helpers: [], docs: [] };
    const r = adjustCrew(base, {
      sharedRoot: shared,
      role: 'mobile-dev',
      appId: 'app_1',
      stack: DEFAULT_STACK,
      extras: [{ kind: 'skill', name: 'drafty', source: 'shared', appId: null, role: null }],
      items: () =>
        listShared(shared).map((s) => ({
          kind: s.kind,
          name: s.name,
          description: s.description,
          team: 'rivet',
          source: 'shared' as const,
          path: s.path,
          dir: s.dir,
          model: null,
          tools: null,
          version: null,
          status: 'published' as const,
          role: null,
          lines: 1,
        })),
    });
    expect(r.crew.skills.map((s) => s.name)).toEqual(['one', 'three']);
    // On a React Native app the flutter-tagged skills don't fit.
    const rn = adjustCrew(base, {
      sharedRoot: shared,
      role: 'mobile-dev',
      appId: null,
      stack: { ...DEFAULT_STACK, mobile: 'react-native' },
    });
    expect(rn.crew.skills).toEqual([]);
  });
});
