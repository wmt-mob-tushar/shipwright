/**
 * Reuse of shared items across apps: skills and agents learned in one app (or generated, or installed) that a
 * person approved are given to the matching roles of every other app.
 *
 * - A shared skill is added to a role's crew when it is approved, its roles tags include the role and its stack
 *   tags all fit the app's stack. At most `cap` (2) such skills per role, after the rule-named ones, to keep the
 *   per-request skill descriptions small.
 * - A shared agent with `replaces: <role>` that is approved (and fits the stack) becomes that role's lead.
 * - Drafts and retired items are never added; they show up as suggestions in the Marketplace.
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { type AppStack, type Crew, type LibEntry, parseFrontmatter } from './index';
import {
  originOf,
  readMeta,
  SHARE_META,
  type ShareMeta,
  type ShareOrigin,
  type ShareStatus,
  shareMetaPath,
  statusOf,
} from './share';

export interface SharedItem {
  kind: 'agent' | 'skill';
  name: string;
  description: string;
  /** SKILL.md or the agent .md. */
  path: string;
  dir: string | null;
  /** Role a shared agent replaces as lead. */
  replaces: string | null;
  status: ShareStatus;
  origin: ShareOrigin;
  meta: ShareMeta | null;
  roles: string[];
  stack: string[];
  entry: LibEntry;
}

/** The app's stack as tags: flutter + riverpod, supabase, nextjs… */
export function stackTags(stack: AppStack): string[] {
  const tags: (string | null)[] = [
    stack.mobile,
    stack.mobile === 'flutter' ? stack.flutterState : null,
    stack.backend && stack.backend !== 'existing' ? stack.backend : null,
    stack.web,
  ];
  return tags.filter((x): x is string => !!x);
}

const read = (p: string) => {
  try {
    return readFileSync(p, 'utf8');
  } catch {
    return null;
  }
};

function sharedItem(kind: 'agent' | 'skill', path: string, dir: string | null, metaFile: string): SharedItem | null {
  const text = read(path);
  if (text === null) return null;
  const { data } = parseFrontmatter(text);
  const meta = readMeta(metaFile);
  const name = data.name || (dir ? basename(dir) : basename(path, '.md'));
  const description = data.description ?? '';
  return {
    kind,
    name,
    description,
    path,
    dir,
    replaces: kind === 'agent' ? data.replaces || null : null,
    status: statusOf(meta, data.status),
    origin: originOf(meta),
    meta,
    roles: Array.isArray(meta?.roles) ? meta.roles.filter((r) => typeof r === 'string') : [],
    stack: Array.isArray(meta?.stack) ? meta.stack.filter((r) => typeof r === 'string') : [],
    entry: {
      kind,
      name,
      description,
      team: 'shipwright',
      model: data.model ?? null,
      tools: data.tools ?? null,
      path,
      dir,
      lines: text.split('\n').length,
      builtIn: false,
    },
  };
}

/** Every skill and agent in the shared folder, with its provenance, status and tags. */
export function listShared(sharedRoot: string): SharedItem[] {
  const out: SharedItem[] = [];
  const skills = join(sharedRoot, 'skills');
  if (existsSync(skills))
    for (const n of readdirSync(skills).sort()) {
      const d = join(skills, n);
      if (!existsSync(join(d, 'SKILL.md'))) continue;
      const it = sharedItem('skill', join(d, 'SKILL.md'), d, join(d, SHARE_META));
      if (it) out.push(it);
    }
  const agents = join(sharedRoot, 'agents');
  if (existsSync(agents))
    for (const f of readdirSync(agents).sort()) {
      if (!f.endsWith('.md')) continue;
      const name = f.slice(0, -3);
      const it = sharedItem('agent', join(agents, f), null, shareMetaPath('agent', sharedRoot, name));
      if (it) out.push(it);
    }
  return out;
}

/** True when an item's stack tags all fit the app (no tags: any stack). */
export const fitsStack = (it: Pick<SharedItem, 'stack'>, stack: AppStack) => {
  const tags = stackTags(stack);
  return it.stack.every((t) => tags.includes(t));
};

/** Approved shared skills for a role on a stack, most used first (the candidates `withShared` picks from). */
export function sharedSkillsFor(
  shared: SharedItem[],
  role: string,
  stack: AppStack,
  usage: (it: SharedItem) => number = () => 0,
): SharedItem[] {
  return shared
    .filter((it) => it.kind === 'skill' && it.status === 'approved' && it.roles.includes(role) && fitsStack(it, stack))
    .sort(
      (a, b) =>
        usage(b) - usage(a) ||
        (b.meta?.approvedAt ?? '').localeCompare(a.meta?.approvedAt ?? '') ||
        a.name.localeCompare(b.name),
    );
}

/**
 * The crew with approved shared items for this role and stack: an agent that replaces the role becomes the lead,
 * and up to `cap` tagged skills are added after the rule-named ones. Returns what was added as `reused`.
 */
export function withShared(
  crew: Crew,
  input: { shared: SharedItem[]; role: string; stack: AppStack; cap?: number; usage?: (it: SharedItem) => number },
): { crew: Crew; reused: SharedItem[] } {
  const out: Crew = { ...crew, skills: [...crew.skills], helpers: [...crew.helpers] };
  const reused: SharedItem[] = [];
  const lead = input.shared
    .filter(
      (it) =>
        it.kind === 'agent' && it.status === 'approved' && it.replaces === input.role && fitsStack(it, input.stack),
    )
    .sort((a, b) => (b.meta?.approvedAt ?? '').localeCompare(a.meta?.approvedAt ?? ''))[0];
  if (lead && out.lead?.path !== lead.path) {
    out.lead = lead.entry;
    reused.push(lead);
  }
  let added = 0;
  for (const it of sharedSkillsFor(input.shared, input.role, input.stack, input.usage)) {
    if (added >= (input.cap ?? 2)) break;
    if (out.skills.some((s) => s.name === it.name)) continue;
    out.skills.push(it.entry);
    reused.push(it);
    added++;
  }
  return { crew: out, reused };
}
