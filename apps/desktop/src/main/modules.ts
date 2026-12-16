/**
 * The module list the architect writes to docs/05-modules/*.md, read into a DAG for Design and Build.
 *
 * Each file is one module. Its id and dependencies come from, in order: YAML front matter (`id:`, `depends:`),
 * else a heading block in the body (`id: auth` / `depends: [foundation]` / `Depends on: auth, profile`), else the
 * file name. Dependencies that are not modules (e.g. `03-prd`, `foundation`) are dropped, and an edge that would
 * close a cycle is dropped too, so the result is always a DAG.
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { basename, join } from 'node:path';

export interface ModuleDef {
  id: string;
  title: string;
  /** Other module ids this one builds on, after cleaning. */
  depends: string[];
  /** docs/05-modules/<file>.md, relative to the app folder. */
  file: string;
}

const slug = (s: string) =>
  s
    .trim()
    .replace(/^['"`[]+|['"`\]]+$/g, '')
    .replace(/\.md$/i, '')
    .replace(/^\[\[|\]\]$/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, '-')
    .replace(/^-+|-+$/g, '');

/** `[a, b]`, `a, b`, `"a" "b"`, `[[a]], [[b]]` → ['a', 'b']. */
function listOf(raw: string): string[] {
  return raw
    .replace(/^\s*\[(?!\[)|(?<!\])\]\s*$/g, '')
    .split(/[,;]|\s+and\s+/)
    .map(slug)
    .filter((x) => x && x !== 'none' && x !== '-' && x !== 'n-a');
}

/** Reads `key: value` pairs and YAML block lists (`key:\n  - a\n  - b`) from a front-matter-like block. */
function fields(block: string): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  let cur: string | null = null;
  for (const line of block.split('\n')) {
    const item = /^\s*-\s+(.+)$/.exec(line);
    if (item && cur) {
      out[cur]?.push(...listOf(item[1] ?? ''));
      continue;
    }
    const kv = /^\s*(?:[-*]\s*)?(?:\*\*)?([A-Za-z][A-Za-z ]*?)(?:\*\*)?\s*:(?:\*\*)?\s*(.*)$/.exec(line);
    if (!kv) {
      if (line.trim()) cur = null;
      continue;
    }
    const key = (kv[1] ?? '').trim().toLowerCase().replace(/\s+/g, ' ');
    const name = key === 'depends on' || key === 'dependencies' || key === 'deps' ? 'depends' : key;
    cur = name;
    out[name] = listOf(kv[2] ?? '');
  }
  return out;
}

/** Parses one module file. Exported for tests. */
export function parseModuleDoc(text: string, file: string): ModuleDef {
  const src = text.replace(/\r\n/g, '\n');
  const fm = /^---\n([\s\S]*?)\n---\n?/.exec(src);
  const front = fm ? fields(fm[1] ?? '') : {};
  const body = fm ? src.slice(fm[0].length) : src;
  // A heading block: the lines right under the first heading, or anywhere as `id:` / `depends:` lines.
  const bodyFields = fields(
    body
      .split('\n')
      .filter((l) => /^\s*(?:[-*]\s*)?(?:\*\*)?(id|depends(?: on)?|dependencies)(?:\*\*)?\s*:/i.test(l))
      .join('\n'),
  );
  const heading = /^#\s+(.+)$/m.exec(body)?.[1]?.trim();
  const id = front.id?.[0] || bodyFields.id?.[0] || slug(basename(file));
  const depends = front.depends ?? bodyFields.depends ?? [];
  return { id, title: heading || id, depends: [...new Set(depends)].filter((d) => d !== id), file };
}

/** Keeps only real module ids and drops edges that would close a cycle (first file wins). */
export function toDag(mods: ModuleDef[]): ModuleDef[] {
  const ids = new Set(mods.map((m) => m.id));
  const byId = new Map(mods.map((m) => [m.id, { ...m, depends: m.depends.filter((d) => ids.has(d)) }]));
  const kept = new Map<string, string[]>();
  for (const m of byId.values()) kept.set(m.id, []);
  for (const m of byId.values()) {
    for (const d of m.depends) {
      // Adding m -> d closes a cycle if d already reaches m through kept edges.
      const reachesBack = (from: string, seen = new Set<string>()): boolean => {
        if (from === m.id) return true;
        if (seen.has(from)) return false;
        seen.add(from);
        return (kept.get(from) ?? []).some((x) => reachesBack(x, seen));
      };
      if (!reachesBack(d)) kept.get(m.id)?.push(d);
    }
  }
  return [...byId.values()].map((m) => ({ ...m, depends: kept.get(m.id) ?? [] }));
}

/** Modules of an app in a stable topological order (dependencies first, then by file name). */
export function readModules(appPath: string): ModuleDef[] {
  const dir = join(appPath, 'docs', '05-modules');
  if (!existsSync(dir)) return [];
  const files = readdirSync(dir)
    .filter((f) => f.endsWith('.md') && f.toLowerCase() !== 'readme.md' && !f.startsWith('_'))
    .sort();
  const seen = new Set<string>();
  const mods: ModuleDef[] = [];
  for (const f of files) {
    let text = '';
    try {
      text = readFileSync(join(dir, f), 'utf8');
    } catch {
      continue;
    }
    const m = parseModuleDoc(text, `docs/05-modules/${f}`);
    if (!m.id || m.id === 'foundation' || seen.has(m.id)) continue;
    seen.add(m.id);
    mods.push(m);
  }
  return topo(toDag(mods));
}

function topo(mods: ModuleDef[]): ModuleDef[] {
  const out: ModuleDef[] = [];
  const done = new Set<string>();
  const left = [...mods];
  while (left.length) {
    const i = left.findIndex((m) => m.depends.every((d) => done.has(d)));
    const [m] = left.splice(Math.max(i, 0), 1);
    if (!m) break;
    out.push(m);
    done.add(m.id);
  }
  return out;
}
