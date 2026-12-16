/**
 * Crew builder: makes new agents and skills for the marketplace (screens 09 Create agent, 10 Create skill).
 *
 * Generation is a normal Shipwright session with the `crew-builder` role, so it is routed, logged and visible on the
 * Agents board. It runs in <SHIPWRIGHT_HOME>/shared and writes only the draft it was asked for. The prompt hands it
 * the existing skills to reuse first: a new skill is written only when nothing in the team library, the shared
 * folder or the person's own skills fits.
 */
import type { CatalogItem, CrewExtra } from '@shipwright/library';
import type { RoleConfig } from '@shipwright/shared';

export const CREW_BUILDER: RoleConfig = {
  role: 'crew-builder',
  label: 'Crew builder',
  team: 'rivet',
  models: ['sonnet', 'gpt-6.2-sol'],
  effort: 'medium',
  fallback: 'gpt-6.2-sol',
  floor: 3,
  strategy: 'auto',
  capTurns: 30,
  capFreshTokens: 150_000,
  capMinutes: 20,
  mustDifferFrom: null,
  why: 'Writes agent and skill drafts for the marketplace',
};

/** Adds the crew-builder role once (older databases were seeded without it). The user's edits are kept. */
export function ensureCrewBuilderRole(store: { roles(): RoleConfig[]; setRole(cfg: RoleConfig): void }): void {
  if (!store.roles().some((r) => r.role === CREW_BUILDER.role)) store.setRole(CREW_BUILDER);
}

const bullet = (i: Pick<CatalogItem, 'name' | 'source' | 'description' | 'path'>) =>
  `- ${i.name} (${i.source}): ${i.description.slice(0, 200)}${i.path ? ` · ${i.path}` : ''}`;

/** The task prompt for a generation session. `path` is the draft file the session must write (and only that). */
export function generationPrompt(input: {
  kind: 'agent' | 'skill';
  name: string;
  description: string;
  path: string;
  team: string;
  role?: string | null;
  /** Existing skills to attach (agent) or to stay distinct from (skill). */
  reuse: Pick<CatalogItem, 'name' | 'source' | 'description' | 'path'>[];
  /** For a role replacement: the agent it replaces, as a starting point. */
  basedOn?: Pick<CatalogItem, 'name' | 'path'> | null;
}): string {
  const { kind } = input;
  const common = [
    `Write exactly one file: ${input.path}. Keep its front matter keys name, description, team, version and status (status stays "draft"). Edit nothing else.`,
    'Write for a coding agent: short imperative rules, concrete paths and commands, no filler. Keep the body under 120 lines.',
  ];
  if (kind === 'agent')
    return [
      `Write a Claude Code agent file named "${input.name}" for the ${input.team} team.`,
      `What it is for: ${input.description}`,
      input.role ? `It replaces the Shipwright role "${input.role}" as that role's lead agent.` : '',
      input.basedOn
        ? `Start from the existing agent ${input.basedOn.name} (${input.basedOn.path}); change only what the description asks for.`
        : '',
      input.reuse.length
        ? `Reuse these existing skills instead of restating their rules; list them in a "skills:" front-matter line:\n${input.reuse.map(bullet).join('\n')}`
        : 'No existing skill fits; keep the rules in the agent body.',
      'Front matter must also have model (haiku, sonnet or opus) and tools (comma-separated Claude Code tools).',
      ...common,
    ]
      .filter(Boolean)
      .join('\n\n');
  return [
    `Write a Claude Code skill named "${input.name}" for the ${input.team} team.`,
    `What it is for: ${input.description}`,
    'The description in the front matter decides when the skill loads: say what it does and "Use when …" with the triggers, and what it is not for.',
    input.reuse.length
      ? `These existing skills are close. Do not duplicate them; point to them where they apply:\n${input.reuse.map(bullet).join('\n')}`
      : '',
    `You may add reference files next to SKILL.md (references/*.md) and evals/cases.json with 3 to 6 cases: [{"name": "...", "prompt": "...", "expect": "..."}]. Also write notes.json next to SKILL.md: [{"line": <SKILL.md line>, "text": "<one thing the author should check>"}] (at most 3).`,
    ...common.map((c) => c.replace('Write exactly one file', 'Write SKILL.md at')),
  ]
    .filter(Boolean)
    .join('\n\n');
}

/** The prompt for an evals run of a skill: read the cases, judge each, write evals/results.json. */
export function evalsPrompt(skillDir: string): string {
  return [
    `Run the evals of the skill in ${skillDir}.`,
    'Read SKILL.md and evals/cases.json. For each case, decide from SKILL.md alone whether an agent following the skill would meet "expect" for "prompt". Do not change SKILL.md.',
    'Write evals/results.json: [{"name": "<case name>", "pass": true|false, "why": "<one line>"}]. Write nothing else.',
  ].join('\n\n');
}

/**
 * Would a skill load for this prompt? A keyword estimate from the description (the model makes the real call):
 * loads when at least two distinctive words of the prompt are in the description, or one is in the name.
 */
export function wouldLoad(skill: { name: string; description: string }, prompt: string): boolean {
  const ws = (s: string) =>
    s
      .toLowerCase()
      .split(/[^a-z0-9]+/)
      .filter((w) => w.length > 3 && !STOP.has(w));
  const desc = new Set(ws(skill.description));
  const name = new Set(ws(skill.name.replace(/-/g, ' ')));
  const p = new Set(ws(prompt));
  let d = 0;
  for (const w of p) {
    if (name.has(w)) return true;
    if (desc.has(w)) d++;
  }
  return d >= 2;
}
const STOP = new Set([
  'this',
  'that',
  'with',
  'when',
  'what',
  'where',
  'should',
  'from',
  'into',
  'your',
  'have',
  'show',
]);

/** Validates the extras setting (it is user-editable JSON). */
export function readExtras(v: unknown): CrewExtra[] {
  if (!Array.isArray(v)) return [];
  return v
    .filter(
      (x): x is CrewExtra =>
        !!x &&
        typeof x === 'object' &&
        (x.kind === 'agent' || x.kind === 'skill') &&
        typeof x.name === 'string' &&
        typeof x.source === 'string',
    )
    .map((x) => ({ ...x, appId: x.appId ?? null, role: x.role ?? null }));
}
