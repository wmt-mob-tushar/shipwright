import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  BUILT_IN_SKILLS,
  learningsSection,
  QA_GUIDES,
  QA_GUIDES_BY_ROLE,
  SKILL_FILES,
  writeBuiltInSkills,
} from './index';

const root = join(import.meta.dirname, '..');

describe('built-in QA skills', () => {
  it('ships every QA skill as a SKILL.md with name and description front matter', () => {
    expect(BUILT_IN_SKILLS.map((s) => s.name).sort()).toEqual([
      'qa-playbook',
      'sw-appium-scripts',
      'sw-bug-reporter',
      'sw-device-qa',
      'sw-locator-healer',
      'sw-playwright-scripts',
      'sw-security-tester',
      'sw-store-readiness',
      'sw-test-case-writer',
    ]);
    for (const s of BUILT_IN_SKILLS) {
      expect(s.files['SKILL.md']).toMatch(new RegExp(`^---\\nname: ${s.name}\\ndescription: .{40,}\\n---\\n`));
      // Each skill stays small: detail lives in references/ and is read only when needed.
      expect(s.files['SKILL.md']?.split('\n').length, s.name).toBeLessThan(90);
      for (const ref of s.body.match(/references\/[\w-]+\.md/g) ?? [])
        expect(s.files[ref], `${s.name} → ${ref}`).toBeDefined();
    }
  });

  it('names only Shipwright tools, never the MobPilot API', () => {
    for (const [path, text] of Object.entries(SKILL_FILES))
      expect(text, path).not.toMatch(/mcp__mobpilot__|8686|get_context|write_script/);
    expect(SKILL_FILES['sw-device-qa/SKILL.md']).toContain('A 429 blocks the case');
  });

  it('keeps the MIT licences of the third-party QA skills next to the playbook', () => {
    expect(SKILL_FILES['qa-playbook/LICENSE-qa-skills.txt']).toMatch(/MIT License/);
    expect(SKILL_FILES['qa-playbook/LICENSE-security-audit.txt']).toMatch(/MIT License/);
  });

  it('skills.gen.ts is up to date with skills/', () => {
    const before = readFileSync(join(root, 'src/skills.gen.ts'), 'utf8');
    execFileSync('bun', [join(root, 'scripts/gen-skills.ts')], { stdio: 'pipe' });
    expect(readFileSync(join(root, 'src/skills.gen.ts'), 'utf8')).toBe(before);
  });

  it('installs into a folder and maps roles to guides', () => {
    const dir = mkdtempSync(join(tmpdir(), 'sw-skills-'));
    expect(writeBuiltInSkills(dir).length).toBe(Object.keys(SKILL_FILES).length);
    expect(writeBuiltInSkills(dir)).toEqual([]);
    expect(readFileSync(join(dir, 'sw-device-qa/references/flows.md'), 'utf8')).toContain('ac: [AC-auth-01');
    for (const names of Object.values(QA_GUIDES_BY_ROLE))
      for (const n of names)
        expect(
          QA_GUIDES.some((g) => g.name === n),
          n,
        ).toBe(true);
    expect(QA_GUIDES.find((g) => g.name === 'sw-device-qa')?.body).toContain('### references/flows.md');
  });

  it('loads short learnings per role', () => {
    const device = learningsSection('qa-device');
    expect(device).toContain('Android (L003): Long press every button');
    expect(device).not.toContain('Product insights');
    expect(device.length).toBeLessThan(learningsSection().length / 2);
  });
});
