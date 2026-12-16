/**
 * Marketplace sources outside the team library: the open skills registry at https://skills.sh (the index behind
 * `npx skills find/add`), and installs into <SHIPWRIGHT_HOME>/shared/skills (every app, via library.extraSkillRoots)
 * or into one app's .claude/skills.
 *
 * skills.sh answers `GET /api/search?q=<query>&limit=<n>` with `{ skills: [{ id, source, skillId, name, installs }] }`,
 * where `source` is the GitHub repo ("owner/repo"). Installing shallow-clones that repo with hooks off, finds the
 * skill's SKILL.md, validates its front matter and copies only that folder. Nothing from the skill is ever run:
 * scripts it ships are listed, not executed. Offline or a registry error gives an empty list with the reason.
 */
import { execFile } from 'node:child_process';
import {
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join, relative } from 'node:path';
import { parseFrontmatter } from '@shipwright/library';

export const SKILLS_SH = 'https://skills.sh';

export interface RemoteSkill {
  /** "owner/repo/skill". */
  id: string;
  /** GitHub repo, "owner/repo". */
  source: string;
  skillId: string;
  name: string;
  installs: number | null;
  url: string;
}

const REPO = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const SKILL_NAME = /^[a-z0-9][a-z0-9._-]{0,63}$/i;

/** Parses a skills.sh search answer; malformed rows are dropped. */
export function parseSkillsSearch(json: unknown): RemoteSkill[] {
  const rows = (json as { skills?: unknown })?.skills;
  if (!Array.isArray(rows)) return [];
  const out: RemoteSkill[] = [];
  for (const r of rows) {
    if (!r || typeof r !== 'object') continue;
    const x = r as Record<string, unknown>;
    const source = typeof x.source === 'string' ? x.source : '';
    const skillId = typeof x.skillId === 'string' ? x.skillId : typeof x.name === 'string' ? x.name : '';
    if (!REPO.test(source) || !SKILL_NAME.test(skillId)) continue;
    out.push({
      id: typeof x.id === 'string' ? x.id : `${source}/${skillId}`,
      source,
      skillId,
      name: typeof x.name === 'string' && x.name ? x.name : skillId,
      installs: typeof x.installs === 'number' && Number.isFinite(x.installs) ? x.installs : null,
      url: `${SKILLS_SH}/${source}/${skillId}`,
    });
  }
  return out;
}

export type Fetch = (
  url: string,
  init?: { signal?: AbortSignal; headers?: Record<string, string> },
) => Promise<{
  ok: boolean;
  status: number;
  json(): Promise<unknown>;
}>;

/** Searches skills.sh. Never throws: offline or an error gives `ok: false` and no items. */
export async function searchSkillsSh(
  query: string,
  opts: { fetch?: Fetch; limit?: number; timeoutMs?: number } = {},
): Promise<{ ok: boolean; items: RemoteSkill[]; error: string | null }> {
  const q = query.trim();
  if (q.length < 2) return { ok: true, items: [], error: null };
  const f = opts.fetch ?? (globalThis.fetch as unknown as Fetch);
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), opts.timeoutMs ?? 8000);
  try {
    const res = await f(`${SKILLS_SH}/api/search?q=${encodeURIComponent(q)}&limit=${opts.limit ?? 20}`, {
      signal: ctl.signal,
      headers: { accept: 'application/json' },
    });
    if (!res.ok) return { ok: false, items: [], error: `skills.sh answered ${res.status}` };
    return { ok: true, items: parseSkillsSearch(await res.json()), error: null };
  } catch (e) {
    const msg = (e as Error).name === 'AbortError' ? 'skills.sh did not answer in time' : (e as Error).message;
    return { ok: false, items: [], error: `Offline or unreachable: ${msg}` };
  } finally {
    clearTimeout(timer);
  }
}

// ---------------------------------------------------------------- validation

export interface SkillCheck {
  ok: boolean;
  name: string;
  description: string;
  errors: string[];
  /** Files that look runnable (scripts, executables). Listed for the person; never run. */
  scripts: string[];
  files: number;
}

const SCRIPT = /\.(sh|bash|zsh|py|js|mjs|cjs|ts|rb|pl|ps1|bat|cmd|exe)$/i;

function filesUnder(dir: string, depth = 0, out: string[] = []): string[] {
  if (depth > 6 || !existsSync(dir)) return out;
  for (const n of readdirSync(dir)) {
    if (n === '.git' || n === 'node_modules') continue;
    const p = join(dir, n);
    const st = lstatSync(p);
    if (st.isSymbolicLink()) continue;
    if (st.isDirectory()) filesUnder(p, depth + 1, out);
    else out.push(p);
  }
  return out;
}

/** Checks a skill folder: SKILL.md with front matter `name` (a safe slug) and `description` (≤ 1024 chars). */
export function validateSkill(dir: string): SkillCheck {
  const errors: string[] = [];
  const file = join(dir, 'SKILL.md');
  const text = existsSync(file) ? readFileSync(file, 'utf8') : null;
  if (text === null) errors.push('No SKILL.md');
  const hasFm = !!text && /^---\r?\n[\s\S]*?\r?\n---/.test(text);
  if (text !== null && !hasFm) errors.push('SKILL.md has no front matter');
  const { data } = parseFrontmatter(text ?? '');
  const name = data.name ?? '';
  const description = data.description ?? '';
  if (hasFm && !name) errors.push('Front matter has no name');
  else if (name && (!SKILL_NAME.test(name) || name.includes('..'))) errors.push(`Name "${name}" is not a safe slug`);
  if (hasFm && !description) errors.push('Front matter has no description');
  else if (description.length > 1024) errors.push('Description is longer than 1024 characters');
  const all = filesUnder(dir);
  const scripts = all
    .filter((p) => {
      if (SCRIPT.test(p)) return true;
      try {
        return (statSync(p).mode & 0o111) !== 0;
      } catch {
        return false;
      }
    })
    .map((p) => relative(dir, p))
    .sort();
  return { ok: errors.length === 0, name, description, errors, scripts, files: all.length };
}

/** The folder of a skill inside a cloned repo: SKILL.md whose name (or folder) is `skillId`. */
export function findSkillDir(root: string, skillId: string): string | null {
  const hits = filesUnder(root).filter((p) => basename(p) === 'SKILL.md');
  const byName = hits.find((p) => parseFrontmatter(readFileSync(p, 'utf8')).data.name === skillId);
  const byDir = hits.find((p) => basename(dirname(p)) === skillId);
  const only = hits.length === 1 ? hits[0] : undefined;
  const hit = byName ?? byDir ?? only;
  return hit ? dirname(hit) : null;
}

// ---------------------------------------------------------------- installing

export interface SourceInfo {
  /** "skills.sh", "team", "shared", "claude" … */
  from: string;
  repo: string | null;
  skillId: string;
  installs: number | null;
  url: string | null;
  installedAt: string;
}

const SOURCE_FILE = '.source.json';

export function readSource(dir: string): SourceInfo | null {
  try {
    return JSON.parse(readFileSync(join(dir, SOURCE_FILE), 'utf8')) as SourceInfo;
  } catch {
    return null;
  }
}

export interface InstallResult {
  ok: boolean;
  message: string;
  path: string | null;
  scripts: string[];
}

/**
 * Copies a validated skill folder to <destRoot>/<name>. Refuses to replace a folder Shipwright did not install
 * (one without .source.json). Symlinks and .git are not copied.
 */
export function copySkill(src: string, destRoot: string, source: Omit<SourceInfo, 'installedAt'>): InstallResult {
  const check = validateSkill(src);
  if (!check.ok)
    return { ok: false, message: `Not a valid skill: ${check.errors.join('; ')}`, path: null, scripts: [] };
  const dest = join(destRoot, check.name);
  if (existsSync(dest) && !readSource(dest))
    return {
      ok: false,
      message: `${check.name} already exists in ${destRoot} and is not one Shipwright installed`,
      path: null,
      scripts: [],
    };
  rmSync(dest, { recursive: true, force: true });
  mkdirSync(destRoot, { recursive: true });
  cpSync(src, dest, {
    recursive: true,
    filter: (p) => {
      const b = basename(p);
      if (b === '.git' || b === 'node_modules') return false;
      try {
        return !lstatSync(p).isSymbolicLink();
      } catch {
        return false;
      }
    },
  });
  writeFileSync(join(dest, SOURCE_FILE), JSON.stringify({ ...source, installedAt: new Date().toISOString() }, null, 2));
  const note = check.scripts.length ? ` It ships ${check.scripts.length} script(s); none were run.` : '';
  return { ok: true, message: `Installed ${check.name}.${note}`, path: dest, scripts: check.scripts };
}

/** Shallow-clones a public GitHub repo with hooks off. */
export type Clone = (repo: string, into: string) => Promise<void>;

export const gitClone: Clone = (repo, into) =>
  new Promise((res, rej) => {
    execFile(
      'git',
      [
        '-c',
        'core.hooksPath=/dev/null',
        'clone',
        '--depth',
        '1',
        '--no-tags',
        '--single-branch',
        `https://github.com/${repo}.git`,
        into,
      ],
      { timeout: 90_000, env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_LFS_SKIP_SMUDGE: '1' } },
      (err) => (err ? rej(err) : res()),
    );
  });

/** Installs a skills.sh skill: clone its repo (no scripts run), find the skill, validate, copy. */
export async function installRemoteSkill(input: {
  skill: Pick<RemoteSkill, 'source' | 'skillId' | 'installs' | 'url'>;
  destRoot: string;
  clone?: Clone;
}): Promise<InstallResult> {
  const { skill } = input;
  if (!REPO.test(skill.source) || !SKILL_NAME.test(skill.skillId))
    return { ok: false, message: 'Bad source or skill name', path: null, scripts: [] };
  const tmp = mkdtempSync(join(tmpdir(), 'sw-skill-'));
  try {
    try {
      await (input.clone ?? gitClone)(skill.source, join(tmp, 'repo'));
    } catch (e) {
      return {
        ok: false,
        message: `Could not fetch ${skill.source}: ${(e as Error).message.split('\n')[0]}`,
        path: null,
        scripts: [],
      };
    }
    const dir = findSkillDir(join(tmp, 'repo'), skill.skillId);
    if (!dir)
      return { ok: false, message: `${skill.source} has no skill named ${skill.skillId}`, path: null, scripts: [] };
    return copySkill(dir, input.destRoot, {
      from: 'skills.sh',
      repo: skill.source,
      skillId: skill.skillId,
      installs: skill.installs,
      url: skill.url,
    });
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}
