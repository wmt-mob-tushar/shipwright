/**
 * Shipwright's QA knowledge, ported from MobPilot (mobpilot @ 342bef1): built-in skills for the QA, security and
 * store roles (skills/<name>/SKILL.md + references, bundled in skills.gen.ts), the QA playbook, the team's
 * learnings and the untrusted-content rule. Vendored MobPilot sources are under ../vendor; licences in
 * vendor/qa-playbook/README.md (and copied into skills/qa-playbook).
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { QA_LEARNINGS, type QaLearning } from '../vendor/mobpilot/learnings';
import { sectionsOf } from '../vendor/mobpilot/skills';
import { UNTRUSTED_RULE, wrapUntrusted } from '../vendor/mobpilot/untrusted';
import SKILL_MD from '../vendor/qa-playbook/skill-md';
import { SKILL_FILES } from './skills.gen';

export type { QaLearning };
export { QA_LEARNINGS, SKILL_FILES, sectionsOf, UNTRUSTED_RULE, wrapUntrusted };

export interface BuiltInSkill {
  name: string;
  description: string;
  /** SKILL.md without its front matter. */
  body: string;
  /** Every file of the skill folder, path relative to the folder → text. */
  files: Record<string, string>;
}

const frontmatter = (md: string): { data: Record<string, string>; body: string } => {
  const m = /^---\n([\s\S]*?)\n---\n/.exec(md);
  const data: Record<string, string> = {};
  for (const l of (m?.[1] ?? '').split('\n')) {
    const kv = /^([\w-]+):\s*(.*)$/.exec(l);
    if (kv) data[kv[1] as string] = (kv[2] as string).replace(/^"(.*)"$/, '$1');
  }
  return { data, body: md.slice(m?.[0].length ?? 0).trim() };
};

/** The built-in skills, from skills.gen.ts. */
export const BUILT_IN_SKILLS: BuiltInSkill[] = (() => {
  const byName = new Map<string, Record<string, string>>();
  for (const [path, text] of Object.entries(SKILL_FILES)) {
    const [name, ...rest] = path.split('/');
    if (!name) continue;
    byName.set(name, { ...(byName.get(name) ?? {}), [rest.join('/')]: text });
  }
  return [...byName.entries()].map(([name, files]) => {
    const { data, body } = frontmatter(files['SKILL.md'] ?? '');
    return { name: data.name || name, description: data.description ?? '', body, files };
  });
})();

/**
 * Writes every built-in skill to `<root>/<name>/…` (only files whose text changed). The library indexes
 * that folder as built-in skills; sessions get the ones their role's rule names in .claude/skills.
 */
export function writeBuiltInSkills(root: string): string[] {
  const written: string[] = [];
  for (const s of BUILT_IN_SKILLS)
    for (const [rel, text] of Object.entries(s.files)) {
      const file = join(root, s.name, rel);
      try {
        if (readFileSync(file, 'utf8') === text) continue;
      } catch {
        /* missing */
      }
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, text);
      written.push(file);
    }
  return written;
}

/** A guide document per skill: SKILL.md body with its references inlined (for .shipwright/guides). */
export interface SkillDoc {
  name: string;
  description: string;
  body: string;
}

export const QA_GUIDES: SkillDoc[] = BUILT_IN_SKILLS.filter((s) => s.name !== 'qa-playbook').map((s) => ({
  name: s.name,
  description: s.description,
  body: [
    s.body,
    ...Object.entries(s.files)
      .filter(([rel]) => rel.startsWith('references/'))
      .map(([rel, text]) => `### ${rel}\n${text.trim().replace(/^# .+\n/, '')}`),
  ].join('\n\n'),
}));

/** Which QA guides (built-in skills) each Shipwright role reads. */
export const QA_GUIDES_BY_ROLE: Record<string, string[]> = {
  'qa-flow': ['sw-test-case-writer', 'sw-bug-reporter'],
  'qa-tests': ['sw-test-case-writer', 'sw-appium-scripts', 'sw-playwright-scripts', 'sw-locator-healer'],
  'qa-device': ['sw-device-qa', 'sw-test-case-writer', 'sw-bug-reporter', 'sw-locator-healer'],
  security: ['sw-security-tester', 'sw-bug-reporter'],
  store: ['sw-store-readiness'],
};

/** The QA playbook markdown without its skill frontmatter (the single-file form, for .shipwright/guides). */
export function qaPlaybook(): string {
  return SKILL_MD.replace(/\r\n/g, '\n').replace(/^---\n[\s\S]*?\n---\n+/, '');
}

/** The playbook as one SKILL.md (MobPilot's form). */
export function qaPlaybookSkillFile(): string {
  return SKILL_MD;
}

const AREAS_BY_ROLE: Record<string, QaLearning['area'][]> = {
  'qa-flow': ['Test cases', 'Content', 'App + web', 'Security'],
  'qa-tests': ['Test cases', 'Forms'],
  'qa-device': ['Test cases', 'Android', 'UI', 'Content', 'Forms', 'Bugs'],
  security: ['Security', 'Bugs'],
  store: ['Android', 'Security'],
};

/** First sentence of a rule: the instruction, without the examples. */
const firstSentence = (s: string) => /^(.+?[.!?])(\s+[A-Z(]|$)/.exec(s)?.[1] ?? s;

/**
 * The QA team's lessons, loaded once in a session's system prompt: only the areas the role works in, one short
 * line each. Without a role: all of them in full (MobPilot's CLAUDE.md section).
 */
export function learningsSection(role?: string): string {
  const areas = role ? AREAS_BY_ROLE[role] : undefined;
  const list = QA_LEARNINGS.filter((l) => !areas || areas.includes(l.area));
  return `## Lessons from the QA team (always apply)
${list.map((l) => `- ${l.area} (${l.id}): ${areas ? firstSentence(l.rule) : l.rule}`).join('\n')}
`;
}
