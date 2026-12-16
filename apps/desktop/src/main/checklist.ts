// Module plan and checklist (zero tokens). Each module of docs/05-modules/<id>.md becomes a checklist: its build
// stages, every acceptance criterion (AC-<id>-NN), every screen and every file it owns. An audit of the code ticks
// what is already built, so a re-run builds only what is still open and the Modules tab shows real progress.
//
// Evidence is checked, never self-reported: a stage from git and the pipeline's run state, an acceptance criterion
// from a test that names its id, a file from the module's tree (its worktree while it is being built, else the
// main branch), a screen from the module having merged.
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { readModules } from './modules';
import { git, mainBranch, worktreePath } from './worktrees';

export type ItemKind = 'stage' | 'ac' | 'screen' | 'file';
export interface CheckItem {
  id: string;
  kind: ItemKind;
  text: string;
  done: boolean;
  /** Where it was seen: file:line of the test, the merge commit, the path. */
  evidence?: string;
}
export type ModuleState = 'todo' | 'building' | 'review' | 'merged' | 'done';
export interface ModuleChecklist {
  id: string;
  title: string;
  depends: string[];
  state: ModuleState;
  /** The merge commit on the main branch, when merged. */
  merged: string | null;
  /** Whether a worktree (module/<id>) exists now. */
  building: boolean;
  items: CheckItem[];
  done: number;
  total: number;
}
export interface Checklist {
  at: string;
  main: string;
  modules: ModuleChecklist[];
  done: number;
  total: number;
}

/** Pipeline facts the audit can't read from the folder: step run states by step id (passed, done, …). */
export interface AuditFacts {
  runs?: Record<string, string | undefined>;
}

export const CHECKLIST_FILE = join('.shipwright', 'checklist.json');

const frontMatter = (text: string): string => /^---\n([\s\S]*?)\n---/.exec(text)?.[1] ?? '';

/** `files:` entries of a module doc's front matter. */
export function docFiles(text: string): string[] {
  const fm = frontMatter(text);
  const block = /^files:\s*\n((?:[ \t]+-.*\n?)+)/m.exec(fm)?.[1] ?? '';
  return block
    .split('\n')
    .map((l) =>
      l
        .replace(/^\s*-\s*/, '')
        .replace(/\s+#.*$/, '')
        .trim(),
    )
    .filter(Boolean);
}

/** `- **AC-<id>-NN** text` lines (bold optional). */
export function docCriteria(text: string): { id: string; text: string }[] {
  const out: { id: string; text: string }[] = [];
  const seen = new Set<string>();
  for (const m of text.matchAll(/^\s*[-*]\s*\**(AC-[A-Za-z0-9_-]+?-\d+)\**[:.]?\s+(.+)$/gm)) {
    if (seen.has(m[1]!)) continue;
    seen.add(m[1]!);
    out.push({ id: m[1]!, text: m[2]!.trim() });
  }
  return out;
}

/** Rows of the `## Screens` table: first column is the screen, second its route (when it looks like one). */
export function docScreens(text: string): string[] {
  const sec = /^##\s+Screens\s*\n([\s\S]*?)(?=^##\s|(?![\s\S]))/m.exec(text)?.[1] ?? '';
  const rows = sec.split('\n').filter((l) => /^\s*\|/.test(l) && !/^\s*\|\s*:?-{2,}/.test(l));
  return rows
    .slice(1) // header
    .map((r) => r.split('|').map((c) => c.trim()))
    .map((c) => {
      const name = c[1] ?? '';
      const route = c[2] && /^`?\/|^\(/.test(c[2]) ? ` ${c[2].replace(/`/g, '')}` : '';
      return `${name}${route}`.trim();
    })
    .filter(Boolean);
}

/** A files[] entry exists in the tree: a path, a folder (with files), or a simple `*` glob in its last part. */
function present(tree: string, entry: string): string | null {
  const clean = entry.replace(/\/$/, '');
  if (!clean.includes('*')) {
    const p = join(tree, clean);
    if (!existsSync(p)) return null;
    try {
      if (statSync(p).isDirectory() && !readdirSync(p).length) return null;
    } catch {
      return null;
    }
    return clean;
  }
  const dir = dirname(clean);
  const re = new RegExp(
    `^${clean
      .slice(dir.length + 1)
      .replace(/[.+?^${}()|[\]\\]/g, '\\$&')
      .replace(/\*/g, '.*')}$`,
  );
  try {
    const hit = readdirSync(join(tree, dir)).find((f) => re.test(f));
    return hit ? join(dir, hit) : null;
  } catch {
    return null;
  }
}

/** First test line naming each AC id in the tree's test folders. `AC-x-09/11` counts for 09 and 11. */
export function criteriaEvidence(tree: string, moduleId: string): Map<string, string> {
  const dirs = [
    'test',
    'integration_test',
    'supabase/tests',
    'e2e',
    'tests',
    '__tests__',
    'src',
    '.maestro',
    'maestro',
    'flows',
    'docs/07-tests/flows',
  ].filter((d) => existsSync(join(tree, d)));
  const out = new Map<string, string>();
  if (!dirs.length) return out;
  let text = '';
  try {
    text = execFileSync('grep', ['-rnE', '--exclude-dir=node_modules', `AC-${moduleId}-[0-9]+`, ...dirs], {
      cwd: tree,
      encoding: 'utf8',
      maxBuffer: 16 * 1024 * 1024,
      timeout: 20_000,
    });
  } catch (e) {
    text = String((e as { stdout?: string }).stdout ?? ''); // grep exits 1 when nothing matches
  }
  const esc = moduleId.replace(/[-.*+?^${}()|[\]\\]/g, '\\$&');
  for (const line of text.split('\n')) {
    const at = /^([^:]+):(\d+):/.exec(line);
    if (!at) continue;
    for (const m of line.matchAll(new RegExp(`AC-${esc}-(\\d+)((?:/\\d+)*)`, 'g'))) {
      for (const n of [m[1]!, ...m[2]!.split('/').filter(Boolean)]) {
        const id = `AC-${moduleId}-${n.padStart(m[1]!.length, '0')}`;
        if (!out.has(id)) out.set(id, `${at[1]}:${at[2]}`);
      }
    }
  }
  return out;
}

/** The merge commit of module/<id> on the main branch, or null. */
function mergeCommit(appPath: string, main: string, id: string): string | null {
  try {
    return (
      git(appPath, ['log', main, '--format=%h', '-n', '1', '--fixed-strings', `--grep=Merge module ${id}`], 15_000)
        .trim()
        .split('\n')[0] || null
    );
  } catch {
    return null;
  }
}

function reviewVerdict(tree: string, appPath: string, id: string): 'approved' | 'changes' | null {
  for (const base of [tree, appPath]) {
    const p = join(base, 'docs', '08-reviews', `${id}.json`);
    if (!existsSync(p)) continue;
    try {
      const v = JSON.parse(readFileSync(p, 'utf8')) as { verdict?: string };
      return v.verdict === 'changes' ? 'changes' : 'approved';
    } catch {
      /* unreadable: try the other tree */
    }
  }
  return null;
}

const ok = (s: string | undefined) => s === 'passed' || s === 'done' || s === 'skipped';

/** Builds every module's checklist from its doc and ticks what the code already has. */
export function auditModules(appPath: string, facts: AuditFacts = {}): Checklist {
  let main = 'main';
  try {
    main = mainBranch(appPath);
  } catch {
    /* not a repo yet */
  }
  const runs = facts.runs ?? {};
  const modules = readModules(appPath).map((m): ModuleChecklist => {
    let text = '';
    try {
      text = readFileSync(join(appPath, m.file), 'utf8');
    } catch {
      /* deleted while reading */
    }
    const wt = worktreePath(appPath, m.id);
    const building = existsSync(wt);
    const tree = building ? wt : appPath;
    const merged = mergeCommit(appPath, main, m.id);
    const files = docFiles(text);
    const isTest = (f: string) =>
      /(^|\/)(test|tests|integration_test|e2e|__tests__)\//.test(f) || /_test|\.test\./.test(f);
    const fileItems: CheckItem[] = files.map((f) => {
      const hit = present(tree, f);
      return { id: `file:${f}`, kind: 'file', text: f, done: !!hit, ...(hit ? { evidence: hit } : {}) };
    });
    const codeFiles = fileItems.filter((f) => !isTest(f.text));
    const testFiles = fileItems.filter((f) => isTest(f.text));
    const ev = criteriaEvidence(tree, m.id);
    const acItems: CheckItem[] = docCriteria(text).map((c) => {
      const at = ev.get(c.id);
      return { id: c.id, kind: 'ac', text: c.text, done: !!at, ...(at ? { evidence: at } : {}) };
    });
    const verdict = reviewVerdict(tree, appPath, m.id);
    const stage = (id: string, text: string, done: boolean, evidence?: string): CheckItem => ({
      id: `stage:${id}`,
      kind: 'stage',
      text,
      done,
      ...(done && evidence ? { evidence } : {}),
    });
    const codeDone = ok(runs[`dev:${m.id}`]) || (codeFiles.length > 0 && codeFiles.some((f) => f.done)) || !!merged;
    const testsDone =
      ok(runs[`tests:${m.id}`]) || testFiles.some((f) => f.done) || acItems.some((a) => a.done) || !!merged;
    const stages = [
      stage('code', 'Code written', codeDone, merged ? 'merged' : codeFiles.find((f) => f.done)?.evidence),
      stage('tests', 'Tests written', testsDone, testFiles.find((f) => f.done)?.evidence),
      stage('checks', 'Checks pass (analyze, build, tests)', ok(runs[`check:${m.id}`]) || !!merged),
      stage(
        'review',
        'Review approved',
        verdict === 'approved' || ok(runs[`review:${m.id}`]),
        `docs/08-reviews/${m.id}.json`,
      ),
      stage('merge', `Merged into ${main}`, !!merged, merged ?? undefined),
    ];
    const screenItems: CheckItem[] = docScreens(text).map((s) => ({
      id: `screen:${s}`,
      kind: 'screen',
      text: s,
      done: !!merged,
      ...(merged ? { evidence: `merged ${merged}` } : {}),
    }));
    const items = [...stages, ...acItems, ...screenItems, ...fileItems];
    const done = items.filter((i) => i.done).length;
    const openAc = acItems.some((a) => !a.done);
    // A worktree after a merge means a new round (a change request, a review round): it is being built again.
    const state: ModuleState = building
      ? verdict || ok(runs[`check:${m.id}`])
        ? 'review'
        : 'building'
      : merged
        ? openAc
          ? 'merged'
          : 'done'
        : verdict
          ? 'review'
          : codeDone
            ? 'building'
            : 'todo';
    return { id: m.id, title: m.title, depends: m.depends, state, merged, building, items, done, total: items.length };
  });
  return {
    at: new Date().toISOString(),
    main,
    modules,
    done: modules.reduce((n, m) => n + m.done, 0),
    total: modules.reduce((n, m) => n + m.total, 0),
  };
}

/** Audits and saves .shipwright/checklist.json (agents and the Modules tab read it). */
export function writeChecklist(appPath: string, facts: AuditFacts = {}): Checklist {
  const c = auditModules(appPath, facts);
  try {
    mkdirSync(join(appPath, '.shipwright'), { recursive: true });
    writeFileSync(join(appPath, CHECKLIST_FILE), `${JSON.stringify(c, null, 2)}\n`);
  } catch {
    /* read-only folder: the in-memory result still serves */
  }
  return c;
}

export function readChecklist(appPath: string): Checklist | null {
  try {
    return JSON.parse(readFileSync(join(appPath, CHECKLIST_FILE), 'utf8')) as Checklist;
  } catch {
    return null;
  }
}

/** The open acceptance criteria of one module. */
export const openCriteria = (m: ModuleChecklist): CheckItem[] => m.items.filter((i) => i.kind === 'ac' && !i.done);

/**
 * The part of a dev, tests or review prompt that says what is already built and what is still open, so a re-run
 * builds only the gaps instead of starting the module again.
 */
export function checklistBrief(m: ModuleChecklist | undefined): string {
  if (!m) return '';
  const ac = m.items.filter((i) => i.kind === 'ac');
  const done = ac.filter((i) => i.done);
  const open = ac.filter((i) => !i.done);
  const files = m.items.filter((i) => i.kind === 'file' && i.done).map((i) => i.evidence ?? i.text);
  const lines = [
    `## Module checklist (${m.done}/${m.total} done; .shipwright/checklist.json)`,
    'Earlier runs already built part of this module: keep what works, build only what is still open, and never rewrite a finished part from scratch.',
    "Name each acceptance criterion's id in the test that proves it (e.g. `test('AC-" +
      m.id +
      "-01 …')`): that is how the checklist ticks it.",
  ];
  if (files.length) lines.push(`Already present: ${files.slice(0, 20).join(', ')}${files.length > 20 ? ' …' : ''}`);
  if (done.length) lines.push(`Proven by a test already: ${done.map((i) => i.id).join(', ')}`);
  lines.push(
    open.length
      ? `Still open (build and test these):\n${open.map((i) => `- ${i.id} ${i.text}`).join('\n')}`
      : 'Every acceptance criterion has a test: only fix what the checks or review report.',
  );
  return `\n\n${lines.join('\n')}`;
}
