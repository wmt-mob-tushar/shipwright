/**
 * Change requests: the owner asks for a change after work exists ("use the Stripe SDK instead of in-app purchase",
 * "this screen looks dated", "add offline mode"). Instead of running sessions again from scratch, a change is applied
 * where it lands: the plan documents are updated in place first, then only the affected modules (and steps) amend
 * their own work. Every agent of the app sees the open changes in its context pack (changesBrief), so steps that run
 * later follow them too.
 *
 * Files: docs/changes/<date>-<slug>.md (the note, front matter status: open | applied | reverted) and
 * docs/changes/<date>-<slug>.json (the documents agent's impact: modules and files it changed).
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export const CHANGES_DIR = 'docs/changes';

export const slug = (s: string) =>
  s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 48) || 'change';

export interface ChangeNote {
  /** Path of the note, relative to the app folder. */
  file: string;
  /** Path of the impact file the documents agent writes. */
  impact: string;
}

/** Writes the note every agent reads; returns its paths. */
export function writeChangeNote(
  appPath: string,
  c: { title: string; instruction: string; from: string; at?: string },
): ChangeNote {
  const at = c.at ?? new Date().toISOString();
  const base = `${CHANGES_DIR}/${at.slice(0, 10)}-${slug(c.title)}`;
  let file = `${base}.md`;
  for (let i = 2; existsSync(join(appPath, file)); i++) file = `${base}-${i}.md`;
  mkdirSync(join(appPath, CHANGES_DIR), { recursive: true });
  writeFileSync(
    join(appPath, file),
    `---\nstatus: open\nfrom: ${c.from}\nat: ${at}\n---\n# ${c.title}\n\n${c.instruction.trim()}\n`,
  );
  return { file, impact: file.replace(/\.md$/, '.json') };
}

/** Sets the note's status (open → applied, or reverted). */
export function setChangeStatus(appPath: string, file: string, status: 'open' | 'applied' | 'reverted'): void {
  try {
    const abs = join(appPath, file);
    const t = readFileSync(abs, 'utf8');
    writeFileSync(abs, t.replace(/^status: \w+$/m, `status: ${status}`));
  } catch {
    /* the note is a convenience */
  }
}

/** The documents agent's impact file: modules whose code must change, and the documents it changed. */
export function readImpact(appPath: string, impact: string): { modules: string[]; files: string[]; summary: string } {
  try {
    const j = JSON.parse(readFileSync(join(appPath, impact), 'utf8')) as {
      modules?: unknown;
      files?: unknown;
      summary?: unknown;
    };
    const list = (v: unknown) =>
      Array.isArray(v) ? v.map((x) => String(x).trim()).filter((x) => /^[\w.-]{1,60}$/.test(x)) : [];
    return {
      modules: list(j.modules),
      files: Array.isArray(j.files) ? j.files.map(String).slice(0, 60) : [],
      summary: typeof j.summary === 'string' ? j.summary.slice(0, 600) : '',
    };
  } catch {
    return { modules: [], files: [], summary: '' };
  }
}

/** The documents agent's task: update the plan in place for this change, then say which modules it touches. */
export function changeDocsPrompt(c: {
  app: string;
  title: string;
  instruction: string;
  note: ChangeNote;
  modules: string[];
}) {
  return `You apply a change the owner of ${c.app} asked for to its plan documents. The app is already planned (and maybe partly built): do NOT rewrite the documents from scratch. Update them in place for this change only and keep everything else exactly as it is.

The change (${c.note.file}): ${c.title}
${c.instruction.trim()}

1. Read docs/03-prd.md, docs/04-architecture.md (and docs/04-architecture/*.md), docs/05-modules/*.md, docs/11-technical/readiness.json, docs/11-technical/decisions.md and docs/12-dependencies.md, each if present.
2. Change what this request affects, everywhere it appears: scope and acceptance criteria in the PRD and module specs, the architecture (components, data flow, interfaces, the integration and its SDK, server-side checks, failure handling), the dependencies, and the keys in readiness.json (add the new ones by NAME with where to get them; remove the ones no longer used). A replaced integration leaves no trace of the old one in the documents. Record the decision in decisions.md with the date and the reason (the owner asked).
3. Do not touch code, designs or other documents. Do not ask; when something is unclear, take the reading closest to the owner's words and note it in decisions.md.
4. Write ${c.note.impact}, valid JSON: {"summary": "2-3 sentences: what changed in the plan", "files": ["every document you changed"], "modules": ["module ids from docs/05-modules whose code or tests must change for this"]}.${c.modules.length ? ` The owner expects at least: ${c.modules.join(', ')}.` : ''} List only modules that really change.
Reply with three lines: what changed, which modules, anything the owner must still give (keys, accounts).`;
}

/** The note added to an affected module's next developer run (its fix loop), so it amends instead of rebuilding. */
export function moduleAmendNote(c: { title: string; instruction: string; note: ChangeNote; summary: string }): string {
  return `Change request from the owner (${c.note.file}): ${c.title}
${c.instruction.trim()}
${c.summary ? `\nThe plan documents were updated first: ${c.summary}\n` : ''}
This module is already built. Amend it for this change only: change the code and tests this touches (replace the old integration completely when the change replaces one: its package, its code, its config and its keys), keep everything else as it is, and do not rewrite working parts. Read the updated module spec and architecture first.`;
}

/** Open and recently applied changes, for every agent of the app (newest first, at most 6). */
export function changesBrief(appPath: string, max = 6): string | null {
  const dir = join(appPath, CHANGES_DIR);
  if (!existsSync(dir)) return null;
  const rows: string[] = [];
  for (const f of readdirSync(dir)
    .filter((x) => x.endsWith('.md'))
    .sort()
    .reverse()) {
    if (rows.length >= max) break;
    let t = '';
    try {
      t = readFileSync(join(dir, f), 'utf8');
    } catch {
      continue;
    }
    const status = /^status: (\w+)$/m.exec(t)?.[1] ?? 'open';
    if (status === 'reverted' || status === 'done') continue;
    const title = /^# (.+)$/m.exec(t)?.[1] ?? f;
    const body = t
      .replace(/^---[\s\S]*?---\s*/m, '')
      .replace(/^# .+$/m, '')
      .trim()
      .replace(/\s+/g, ' ')
      .slice(0, 400);
    rows.push(`- ${title} (${CHANGES_DIR}/${f}, ${status}): ${body}`);
  }
  if (!rows.length) return null;
  return ['## Changes the owner asked for (newest first: they override older plans and code)', ...rows].join('\n');
}
