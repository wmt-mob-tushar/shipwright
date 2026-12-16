/**
 * Source control rules every app follows, as pure functions (no network, no gh): the branch model (main =
 * production, develop = development, feature/<module>, release/x.y.z, hotfix/*), conventional commit messages with a
 * Shipwright co-author trailer, semantic versions and build numbers written into pubspec.yaml / app.json /
 * package.json, CHANGELOG.md from conventional commits, the environment mapping, and the push guard (held apps,
 * protected production, secrets in what would leave the machine). ./github runs gh and git with these.
 */
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { secretIn } from './learned';

// ---------- branches ----------

export interface BranchModel {
  /** Production: changes only through a merged pull request or the release step. */
  production: string;
  /** Development: modules merge here (locally) and it is pushed. */
  development: string;
  /** Prefixes. Module worktree branches (`module/<m>`) are pushed as `<feature><m>`. */
  feature: string;
  release: string;
  hotfix: string;
}

export const DEFAULT_BRANCHES: BranchModel = {
  production: 'main',
  development: 'develop',
  feature: 'feature/',
  release: 'release/',
  hotfix: 'hotfix/',
};

export type BranchKind = 'production' | 'development' | 'feature' | 'release' | 'hotfix' | 'other';

/** The environment badge of a branch (local `module/<m>` branches are features). */
export function branchKind(name: string, m: BranchModel = DEFAULT_BRANCHES): BranchKind {
  if (name === m.production) return 'production';
  if (name === m.development) return 'development';
  if (name.startsWith(m.release)) return 'release';
  if (name.startsWith(m.hotfix)) return 'hotfix';
  if (name.startsWith(m.feature) || name.startsWith('module/')) return 'feature';
  return 'other';
}

/** The branch name on GitHub for a local branch: `module/auth` → `feature/auth`, everything else as is. */
export const remoteBranchOf = (local: string, m: BranchModel = DEFAULT_BRANCHES): string =>
  local.startsWith('module/') ? `${m.feature}${local.slice('module/'.length)}` : local;

export const releaseBranchOf = (version: string, m: BranchModel = DEFAULT_BRANCHES) => `${m.release}${version}`;

/** A valid branch name or prefix (no spaces, no `..`, no leading `-`). */
export const validBranch = (s: string): boolean =>
  /^[A-Za-z0-9][A-Za-z0-9._/-]{0,80}$/.test(s) && !s.includes('..') && !s.endsWith('.lock');

// ---------- conventional commits ----------

export type CommitType = 'feat' | 'fix' | 'docs' | 'chore' | 'test' | 'refactor' | 'build' | 'ci' | 'perf' | 'style';

const scopeOf = (s: string) =>
  s
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 30);

/** `Co-Authored-By: Shipwright <role> <shipwright+<role>@localhost>`: which Shipwright role wrote the change. */
export const coAuthor = (role: string) => {
  const r = scopeOf(role) || 'rivet';
  return `Co-Authored-By: Shipwright ${r} <shipwright+${r}@localhost>`;
};

/** `type(scope)!: subject`, an optional body, and the Shipwright co-author trailer when a role wrote it. */
export function conventionalMessage(i: {
  type: CommitType;
  scope?: string | null;
  subject: string;
  body?: string | null;
  role?: string | null;
  breaking?: boolean;
}): string {
  const scope = i.scope ? scopeOf(i.scope) : '';
  const subject = i.subject.replace(/\s+/g, ' ').trim().replace(/\.$/, '');
  const head = `${i.type}${scope ? `(${scope})` : ''}${i.breaking ? '!' : ''}: ${subject.charAt(0).toLowerCase()}${subject.slice(1)}`;
  const parts = [head.length > 100 ? `${head.slice(0, 99)}…` : head];
  if (i.body?.trim()) parts.push(i.body.trim());
  if (i.role) parts.push(coAuthor(i.role));
  return parts.join('\n\n');
}

export interface ParsedCommit {
  type: string;
  scope: string | null;
  breaking: boolean;
  subject: string;
}

/** Parses a conventional subject line; null for anything else (merges, old-style messages). */
export function parseConventional(line: string): ParsedCommit | null {
  const m = /^([a-z]+)(?:\(([^)]+)\))?(!)?:\s+(.+)$/.exec(line.trim());
  if (!m) return null;
  return { type: m[1]!, scope: m[2] ?? null, breaking: !!m[3], subject: m[4]! };
}

/** The commit message for a pipeline step's work in its module worktree. */
export function stepCommitMessage(step: { id?: string; title: string; role: string; module?: string | null }): string {
  const [kind = '', mod = step.module ?? ''] = (step.id ?? '').split(':');
  const m = step.module ?? mod;
  const debug = /Debug|Fix/i.test(step.title);
  const table: Record<string, [CommitType, string]> = {
    dev: debug ? ['fix', `fix the bugs found in ${m}`] : ['feat', `build the ${m} module`],
    tests: ['test', `add tests for ${m}`],
    review: ['chore', `apply the review of ${m}`],
    check: ['chore', `make the checks pass for ${m}`],
    merge: ['fix', `resolve merge conflicts in ${m}`],
    screens: ['feat', `design the ${m} screens`],
  };
  const [type, subject] = table[kind] ?? [
    'chore' as CommitType,
    step.title
      .replace(/^[A-Za-z]+ · /, '')
      .replace(/ · /g, ' ')
      .toLowerCase(),
  ];
  return conventionalMessage({ type, scope: m || null, subject, role: step.role });
}

// ---------- versions ----------

export interface AppVersion {
  /** Semantic version, e.g. 0.1.0. */
  version: string;
  /** Build number: +1 on every release. */
  build: number;
  /** When this version was released (tagged), or null while it is the version in progress. */
  released: string | null;
}

export const INITIAL_VERSION: AppVersion = { version: '0.1.0', build: 1, released: null };

export function parseSemver(v: string): [number, number, number] | null {
  const m = /^v?(\d+)\.(\d+)\.(\d+)$/.exec(v.trim());
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null;
}

export type Bump = 'major' | 'minor' | 'patch';

export function bumpVersion(v: string, kind: Bump): string {
  const p = parseSemver(v) ?? [0, 1, 0];
  if (kind === 'major') return `${p[0] + 1}.0.0`;
  if (kind === 'minor') return `${p[0]}.${p[1] + 1}.0`;
  return `${p[0]}.${p[1]}.${p[2] + 1}`;
}

/** The bump conventional commits ask for: breaking → major (minor before 1.0), feat → minor, else patch. */
export function bumpFor(subjects: string[], current: string): Bump {
  const parsed = subjects.map(parseConventional).filter((x): x is ParsedCommit => !!x);
  const pre1 = (parseSemver(current)?.[0] ?? 0) < 1;
  if (parsed.some((c) => c.breaking)) return pre1 ? 'minor' : 'major';
  if (parsed.some((c) => c.type === 'feat')) return 'minor';
  return 'patch';
}

/**
 * The version the next release gets. An unreleased version (the first, 0.1.0) ships as it is; after a release
 * the commits since decide the bump.
 */
export function nextVersion(cur: AppVersion, subjects: string[], force?: Bump): { version: string; build: number } {
  const version =
    cur.released || force ? bumpVersion(cur.version, force ?? bumpFor(subjects, cur.version)) : cur.version;
  return { version, build: cur.build + (cur.released ? 1 : 0) };
}

const SKIP_DIRS = new Set(['node_modules', '.git', '.shipwright', '.dart_tool', 'build', 'ios', 'android', '.expo']);

/** Files named `name` at the app root and up to two folders down (backend/, app/, …), skipping build output. */
export function findFiles(root: string, name: string, depth = 2): string[] {
  const out: string[] = [];
  const walk = (dir: string, d: number) => {
    let list: import('node:fs').Dirent[];
    try {
      list = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of list) {
      if (e.isFile() && e.name === name) out.push(join(dir, e.name));
      else if (e.isDirectory() && d < depth && !SKIP_DIRS.has(e.name) && !e.name.startsWith('.'))
        walk(join(dir, e.name), d + 1);
    }
  };
  walk(root, 0);
  return out.sort();
}

const indentOf = (text: string) => /^\{\n([ \t]+)"/.exec(text)?.[1] ?? '  ';

/**
 * Writes `version` and `build` into every pubspec.yaml (`version: x.y.z+b`), Expo app.json (expo.version,
 * ios.buildNumber, android.versionCode) and package.json (`version`) of the app. Returns the files changed.
 */
export function writeVersionFiles(root: string, version: string, build: number): string[] {
  const changed: string[] = [];
  const save = (abs: string, before: string, after: string) => {
    if (after === before) return;
    writeFileSync(abs, after);
    changed.push(relative(root, abs));
  };
  for (const f of findFiles(root, 'pubspec.yaml')) {
    const t = readFileSync(f, 'utf8');
    const line = `version: ${version}+${build}`;
    const next = /^version:.*$/m.test(t)
      ? t.replace(/^version:.*$/m, line)
      : /^description:.*$/m.test(t)
        ? t.replace(/^(description:.*)$/m, `$1\n${line}`)
        : `${t.replace(/\n?$/, '\n')}${line}\n`;
    save(f, t, next);
  }
  for (const f of findFiles(root, 'app.json')) {
    const t = readFileSync(f, 'utf8');
    let j: { expo?: { version?: string; ios?: { buildNumber?: string }; android?: { versionCode?: number } } };
    try {
      j = JSON.parse(t);
    } catch {
      continue;
    }
    if (!j.expo) continue;
    j.expo.version = version;
    j.expo.ios = { ...(j.expo.ios ?? {}), buildNumber: String(build) };
    j.expo.android = { ...(j.expo.android ?? {}), versionCode: build };
    save(f, t, `${JSON.stringify(j, null, indentOf(t))}\n`);
  }
  for (const f of findFiles(root, 'package.json')) {
    const t = readFileSync(f, 'utf8');
    let j: Record<string, unknown>;
    try {
      j = JSON.parse(t);
    } catch {
      continue;
    }
    if (j.version === version) continue;
    // Keep key order: version right after name when it is new.
    const out: Record<string, unknown> = {};
    if (!('version' in j)) {
      for (const [k, v] of Object.entries(j)) {
        out[k] = v;
        if (k === 'name') out.version = version;
      }
      if (!('version' in out)) out.version = version;
    } else Object.assign(out, j, { version });
    save(f, t, `${JSON.stringify(out, null, indentOf(t))}\n`);
  }
  return changed;
}

/** The version files of an app hold (for the Releases card). */
export function readVersionFiles(root: string): { file: string; version: string }[] {
  const out: { file: string; version: string }[] = [];
  for (const f of findFiles(root, 'pubspec.yaml')) {
    const v = /^version:\s*(\S+)/m.exec(readFileSync(f, 'utf8'))?.[1];
    if (v) out.push({ file: relative(root, f), version: v });
  }
  for (const f of [...findFiles(root, 'app.json'), ...findFiles(root, 'package.json')]) {
    try {
      const j = JSON.parse(readFileSync(f, 'utf8'));
      const v = j.expo?.version ?? (f.endsWith('package.json') ? j.version : undefined);
      if (typeof v === 'string') out.push({ file: relative(root, f), version: v });
    } catch {
      /* not JSON */
    }
  }
  return out;
}

// ---------- changelog ----------

const GROUPS: [string, string[]][] = [
  ['Features', ['feat']],
  ['Fixes', ['fix', 'perf']],
  ['Docs', ['docs']],
  ['Tests', ['test']],
  ['Other', ['chore', 'refactor', 'build', 'ci', 'style']],
];

/** A CHANGELOG.md section for a version from the commit subjects since the last release. */
export function changelogSection(version: string, date: string, subjects: string[]): string {
  const parsed = subjects
    .map(parseConventional)
    .filter((c): c is ParsedCommit => !!c && !(c.type === 'chore' && c.scope === 'release'));
  const lines = [`## v${version} (${date})`, ''];
  const breaking = parsed.filter((c) => c.breaking);
  if (breaking.length) lines.push('### Breaking changes', ...breaking.map((c) => `- ${c.subject}`), '');
  for (const [title, types] of GROUPS) {
    const xs = parsed.filter((c) => types.includes(c.type));
    if (!xs.length) continue;
    const seen = new Set<string>();
    lines.push(`### ${title}`);
    for (const c of xs) {
      const l = `- ${c.scope ? `**${c.scope}:** ` : ''}${c.subject}`;
      if (!seen.has(l)) lines.push(l);
      seen.add(l);
    }
    lines.push('');
  }
  if (lines.length === 2) lines.push('- Maintenance release.', '');
  return lines.join('\n').trimEnd();
}

/** Puts a section at the top of CHANGELOG.md (under its title), creating the file when missing. */
export function prependChangelog(root: string, section: string): string {
  const file = join(root, 'CHANGELOG.md');
  const head = '# Changelog\n\nAll notable changes, newest first. Written from conventional commits by Shipwright.\n';
  const cur = existsSync(file) ? readFileSync(file, 'utf8') : head;
  const at = cur.search(/^## /m);
  const next = at < 0 ? `${cur.trimEnd()}\n\n${section}\n` : `${cur.slice(0, at)}${section}\n\n${cur.slice(at)}`;
  writeFileSync(file, next);
  return 'CHANGELOG.md';
}

// ---------- environments ----------

export interface EnvMapping {
  name: 'development' | 'production';
  branch: string;
  envFile: string;
  backend: string;
}

export function environments(m: BranchModel, backend: string | null): EnvMapping[] {
  const dev =
    backend === 'supabase'
      ? 'Supabase local stack (`supabase start`) or the dev project'
      : backend === 'firebase'
        ? 'Firebase emulators or the dev project'
        : backend
          ? `${backend} dev server (localhost)`
          : 'none';
  return [
    { name: 'development', branch: m.development, envFile: '.env.development', backend: dev },
    {
      name: 'production',
      branch: m.production,
      envFile: '.env.production',
      backend: backend ? 'production project (keys from the keychain, never committed)' : 'none',
    },
  ];
}

const ENV_HEADING = '## Environments and branches';

/** The section docs/04-architecture.md gets (flavors / schemes are the architect's to scaffold). */
export function environmentsSection(m: BranchModel, envs: EnvMapping[]): string {
  return `${ENV_HEADING}

| Environment | Branch | Config | Backend |
|---|---|---|---|
${envs.map((e) => `| ${e.name} | \`${e.branch}\` | \`${e.envFile}\` (not committed) | ${e.backend} |`).join('\n')}

Branches: \`${m.production}\` is production and changes only through a merged pull request or the release step; \`${m.development}\` is development (modules merge here); \`${m.feature}<module>\` per module, \`${m.release}x.y.z\` per release, \`${m.hotfix}*\` for urgent production fixes. Tags \`vX.Y.Z\` mark releases; CHANGELOG.md is written from conventional commits. The architect maps the environments to Flutter flavors or Expo schemes / EAS profiles.`;
}

/** Adds (or refreshes) the environments section of docs/04-architecture.md. Returns true when it changed. */
export function writeEnvironmentsDoc(root: string, m: BranchModel, envs: EnvMapping[]): boolean {
  const file = join(root, 'docs', '04-architecture.md');
  if (!existsSync(file)) return false;
  const cur = readFileSync(file, 'utf8');
  const section = environmentsSection(m, envs);
  const at = cur.indexOf(ENV_HEADING);
  let next: string;
  if (at < 0) next = `${cur.trimEnd()}\n\n${section}\n`;
  else {
    const rest = cur.slice(at + ENV_HEADING.length);
    const end = rest.search(/^## /m);
    next = `${cur.slice(0, at)}${section}\n${end < 0 ? '' : `\n${rest.slice(end)}`}`;
  }
  if (next === cur) return false;
  writeFileSync(file, next);
  return true;
}

/** `.env.development` for a new app: no secrets, just where the dev backend is. */
export function devEnvText(backend: string | null): string {
  const lines = [
    '# Development environment (develop branch). Not committed. No production keys here.',
    'APP_ENV=development',
  ];
  if (backend === 'supabase')
    lines.push(
      'SUPABASE_URL=http://127.0.0.1:54321',
      '# SUPABASE_ANON_KEY= from `supabase status` (local, not secret)',
    );
  if (backend === 'node') lines.push('API_URL=http://localhost:3000');
  if (backend === 'firebase') lines.push('USE_FIREBASE_EMULATORS=true');
  return `${lines.join('\n')}\n`;
}

/** Makes sure .gitignore keeps every .env file out of git (except .env.example). */
export function ensureEnvIgnored(root: string): boolean {
  const file = join(root, '.gitignore');
  const cur = existsSync(file) ? readFileSync(file, 'utf8') : '';
  const lines = new Set(cur.split('\n').map((l) => l.trim()));
  const add = ['.env', '.env.*', '!.env.example'].filter((l) => !lines.has(l));
  if (!add.length) return false;
  writeFileSync(file, `${cur.replace(/\n?$/, cur ? '\n' : '')}${add.join('\n')}\n`);
  return true;
}

/** Variable names an app's .env.example lists (what production needs). */
export function envKeysOf(root: string): string[] {
  const file = join(root, '.env.example');
  if (!existsSync(file)) return [];
  return [
    ...new Set(
      readFileSync(file, 'utf8')
        .split('\n')
        .map((l) => /^\s*([A-Z][A-Z0-9_]*)\s*=/.exec(l)?.[1])
        .filter((x): x is string => !!x),
    ),
  ];
}

// ---------- push guard ----------

/** Apps that must never get a repo or a push, whatever the settings say (LeafDoc is on hold). */
export const NEVER_PUBLISH = new Set(['app_9f2bf87b2bd1']);

export type Guard = { ok: true } | { ok: false; reason: string };

/**
 * Whether a branch may be pushed. Held apps push nothing; production is never pushed except the very first push
 * that creates the repo (after that it changes only through a merged pull request or the release step). There is
 * no force push anywhere in Shipwright.
 */
export function pushGuard(i: {
  appId: string;
  held: boolean;
  /** The branch name on GitHub. */
  branch: string;
  model: BranchModel;
  /** Whether GitHub has this branch already. */
  remoteHas: boolean;
}): Guard {
  if (NEVER_PUBLISH.has(i.appId) || i.held)
    return { ok: false, reason: 'This app is on hold: nothing leaves this machine until the hold is released.' };
  if (!validBranch(i.branch)) return { ok: false, reason: `"${i.branch}" is not a valid branch name.` };
  if (i.branch === i.model.production && i.remoteHas)
    return {
      ok: false,
      reason: `${i.model.production} is production: it changes only through a merged pull request or the release step.`,
    };
  return { ok: true };
}

/** Files that hold keys by their name, whatever is inside (keystores, signing keys, real .env files). */
const KEY_FILE =
  /(^|\/)(\.env(\.(?!example$)[\w.-]+)?|key\.properties|[^/]+\.(jks|keystore|p8|p12|pem|mobileprovision)|service-account[^/]*\.json)$/i;

export interface SecretHit {
  file: string;
  kind: string;
}

/**
 * Secrets in patches (`git log -p base..branch`): files that are keys by name, and added lines that look like a key
 * or a hard-coded credential. Deleted files and removed lines are fine.
 */
export function secretsInDiff(diff: string): SecretHit[] {
  const hits: SecretHit[] = [];
  let file = '';
  let deleted = false;
  let added: string[] = [];
  const flush = () => {
    if (!file || deleted) return;
    const kind = KEY_FILE.test(file) ? 'key file' : added.length ? secretIn(added.join('\n')) : null;
    // `git log -p` repeats a file per commit: one hit per file and kind.
    if (kind && !hits.some((h) => h.file === file && h.kind === kind)) hits.push({ file, kind });
  };
  for (const line of diff.split('\n')) {
    const head = /^diff --git a\/(.+?) b\/(.+)$/.exec(line);
    if (head) {
      flush();
      file = head[2]!;
      deleted = false;
      added = [];
    } else if (line.startsWith('deleted file mode')) deleted = true;
    else if (line.startsWith('+') && !line.startsWith('+++')) added.push(line.slice(1));
  }
  flush();
  return hits;
}

/** The repo name an app gets from the naming pattern ({slug}, {name}, {id}). */
export function repoNameFor(pattern: string, app: { id: string; name: string; path: string }): string {
  const slug = (s: string) =>
    s
      .toLowerCase()
      .replace(/[^a-z0-9._-]+/g, '-')
      .replace(/^-+|-+$/g, '');
  const folder = app.path.split(/[\\/]/).filter(Boolean).pop() ?? app.name;
  const name = (pattern || '{slug}')
    .replace(/\{slug\}/g, slug(folder))
    .replace(/\{name\}/g, slug(app.name))
    .replace(/\{id\}/g, app.id.replace(/^app_/, ''));
  return slug(name).slice(0, 100) || slug(folder) || 'app';
}
