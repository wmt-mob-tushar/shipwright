/**
 * Reads an app's database schema from whatever the app has: SQL migrations (Supabase or any `migrations/*.sql`),
 * Prisma, Drift/Floor (Flutter), Sequelize models, Laravel migrations, Firestore rules and the database designer's
 * docs/04-database.md (Mermaid erDiagram, one Markdown table per entity, ```sql blocks). Pure parsing, no I/O
 * except `readSchema`, which walks the app folder. Used by ./backend (Workspace › Database).
 */
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';

export type SourceKind = 'sql' | 'prisma' | 'drift' | 'floor' | 'sequelize' | 'laravel' | 'doc' | 'firestore';

export interface ColumnRef {
  table: string;
  column: string;
}
export interface Column {
  name: string;
  type: string;
  nullable: boolean;
  pk: boolean;
  unique: boolean;
  default: string | null;
  references: ColumnRef | null;
}
export interface Index {
  name: string;
  columns: string[];
  unique: boolean;
}
export interface Policy {
  name: string;
  command: string;
  roles: string[];
  using: string | null;
  check: string | null;
}
export interface SourceRef {
  file: string;
  line: number;
  kind: SourceKind;
}
/** on: RLS enabled with policies; no-policies: enabled, nothing allowed; off: never enabled; null: not Postgres. */
export type RlsState = 'on' | 'no-policies' | 'off' | null;
export interface Table {
  name: string;
  schema: string;
  columns: Column[];
  indexes: Index[];
  policies: Policy[];
  rlsEnabled: boolean | null;
  rls: RlsState;
  /** Where it is defined; the first is the one its columns come from. */
  sources: SourceRef[];
  /** Only described in docs/04-database.md while the app has real migrations or models. */
  planned: boolean;
}
export interface Relation {
  from: string;
  fromColumn: string | null;
  to: string;
  toColumn: string | null;
  label: string | null;
}
export interface Schema {
  tables: Table[];
  relations: Relation[];
  sources: { file: string; kind: SourceKind; tables: number }[];
  /** Policies on tables the schema doesn't define (storage.objects and friends). */
  otherPolicies: (Policy & { table: string })[];
  warnings: string[];
}

/** A table while parsing: RLS and policies are kept apart until the end. */
interface Draft {
  name: string;
  schema: string;
  columns: Column[];
  indexes: Index[];
  policies: Policy[];
  rlsEnabled: boolean | null;
  source: SourceRef;
}
export interface Parsed {
  tables: Draft[];
  relations: Relation[];
  otherPolicies: (Policy & { table: string })[];
}

const col = (name: string, type: string, extra: Partial<Column> = {}): Column => ({
  name,
  type,
  nullable: true,
  pk: false,
  unique: false,
  default: null,
  references: null,
  ...extra,
});
const unquote = (s: string) => s.trim().replace(/^["'`[]|["'`\]]$/g, '');
/** `public."Users"` → { schema: public, name: Users }. */
const qualified = (raw: string) => {
  const parts = raw
    .trim()
    .split('.')
    .map((p) => unquote(p));
  return parts.length > 1
    ? { schema: parts[0]!, name: parts[parts.length - 1]! }
    : { schema: 'public', name: parts[0]! };
};
const lineAt = (text: string, idx: number) => text.slice(0, idx).split('\n').length;
const snake = (s: string) =>
  s
    .replace(/([a-z0-9])([A-Z])/g, '$1_$2')
    .replace(/([A-Z])([A-Z][a-z])/g, '$1_$2')
    .toLowerCase();

/** Splits on `sep` at depth 0 (parentheses, brackets, braces) outside quotes. */
export function splitTop(s: string, sepChar = ','): string[] {
  const out: string[] = [];
  let depth = 0;
  let q: string | null = null;
  let cur = '';
  for (let i = 0; i < s.length; i++) {
    const c = s[i]!;
    if (q) {
      cur += c;
      if (c === q) q = null;
      continue;
    }
    if (c === "'" || c === '"' || c === '`') q = c;
    else if (c === '(' || c === '[' || c === '{') depth++;
    else if (c === ')' || c === ']' || c === '}') depth--;
    if (c === sepChar && depth === 0) {
      out.push(cur);
      cur = '';
    } else cur += c;
  }
  if (cur.trim()) out.push(cur);
  return out.map((x) => x.trim()).filter(Boolean);
}

/** Index of the parenthesis closing the one at `open`. */
function closeParen(s: string, open: number): number {
  let depth = 0;
  let q: string | null = null;
  for (let i = open; i < s.length; i++) {
    const c = s[i]!;
    if (q) {
      if (c === q) q = null;
      continue;
    }
    if (c === "'" || c === '"') q = c;
    else if (c === '(') depth++;
    else if (c === ')' && --depth === 0) return i;
  }
  return -1;
}

// ---------- SQL ----------

/** Statements with the line each starts on; comments removed, dollar-quoted bodies kept whole. */
export function sqlStatements(sql: string): { text: string; line: number }[] {
  const out: { text: string; line: number }[] = [];
  let cur = '';
  let start = -1;
  let line = 1;
  let i = 0;
  const push = () => {
    if (cur.trim()) out.push({ text: cur.trim(), line: start });
    cur = '';
    start = -1;
  };
  while (i < sql.length) {
    const c = sql[i]!;
    if (c === '\n') line++;
    if (c === '-' && sql[i + 1] === '-') {
      while (i < sql.length && sql[i] !== '\n') i++;
      continue;
    }
    if (c === '/' && sql[i + 1] === '*') {
      const end = sql.indexOf('*/', i + 2);
      const stop = end < 0 ? sql.length : end + 2;
      line += sql.slice(i, stop).split('\n').length - 1;
      i = stop;
      continue;
    }
    if (start < 0 && !/\s/.test(c)) start = line;
    if (c === "'") {
      const end = sql.indexOf("'", i + 1);
      const stop = end < 0 ? sql.length : end + 1;
      const chunk = sql.slice(i, stop);
      line += chunk.split('\n').length - 1;
      cur += chunk;
      i = stop;
      continue;
    }
    if (c === '$') {
      const m = /^\$[A-Za-z0-9_]*\$/.exec(sql.slice(i));
      if (m) {
        const end = sql.indexOf(m[0], i + m[0].length);
        const stop = end < 0 ? sql.length : end + m[0].length;
        const chunk = sql.slice(i, stop);
        line += chunk.split('\n').length - 1;
        cur += chunk;
        i = stop;
        continue;
      }
    }
    if (c === ';') {
      push();
      i++;
      continue;
    }
    cur += c;
    i++;
  }
  push();
  return out;
}

const COL_STOP = /\s+(?:not\s+null|null|default|primary\s+key|references|unique|check|generated|constraint|collate)\b/i;
const NAME = String.raw`((?:"[^"]+"|[\w$]+)(?:\s*\.\s*(?:"[^"]+"|[\w$]+))?)`;

function parseColumnDef(def: string): Column | null {
  const m = /^("[^"]+"|[\w$]+)\s+([\s\S]+)$/.exec(def.trim());
  if (!m) return null;
  const name = unquote(m[1]!);
  const rest = m[2]!;
  const stop = COL_STOP.exec(` ${rest}`);
  const type = (stop ? ` ${rest}`.slice(0, stop.index) : rest).trim().replace(/\s+/g, ' ');
  const mods = stop ? ` ${rest}`.slice(stop.index) : '';
  const c = col(name, type.toLowerCase());
  if (/\bnot\s+null\b/i.test(mods)) c.nullable = false;
  if (/\bprimary\s+key\b/i.test(mods)) {
    c.pk = true;
    c.nullable = false;
  }
  if (/\bunique\b/i.test(mods)) c.unique = true;
  if (/^\s*(big)?serial\b/i.test(type)) c.nullable = false;
  const d =
    /\bdefault\s+([\s\S]+?)(?=\s+(?:not\s+null|null|primary\s+key|references|unique|check|constraint|generated)\b|$)/i.exec(
      mods,
    );
  if (d) c.default = d[1]!.trim();
  const r = new RegExp(String.raw`\breferences\s+${NAME}\s*(?:\(\s*("[^"]+"|[\w$]+)\s*\))?`, 'i').exec(mods);
  if (r) c.references = { table: qualified(r[1]!).name, column: r[2] ? unquote(r[2]) : 'id' };
  return c;
}

const colsOf = (list: string) => splitTop(list).map((x) => unquote(x.replace(/\s+(asc|desc).*$/i, '')));

/** One action of an ALTER TABLE on a known table. */
function applyAlter(d: Draft, part: string): void {
  const col = (n: string) => d.columns.find((x) => x.name === unquote(n));
  const addCol =
    /^add\s+(?:column\s+)?(?:if\s+not\s+exists\s+)?(?!constraint\b|primary\b|foreign\b|unique\b)(.+)$/i.exec(part);
  if (addCol) {
    const c = parseColumnDef(addCol[1]!);
    if (c && !d.columns.some((x) => x.name === c.name)) d.columns.push(c);
    return;
  }
  const fk = new RegExp(
    String.raw`^add\s+(?:constraint\s+\S+\s+)?foreign\s+key\s*\(([^)]*)\)\s*references\s+${NAME}\s*(?:\(([^)]*)\))?`,
    'i',
  ).exec(part);
  if (fk) {
    const to = fk[3] ? colsOf(fk[3]) : ['id'];
    colsOf(fk[1]!).forEach((n, i) => {
      const c = col(n);
      if (c) c.references = { table: qualified(fk[2]!).name, column: to[i] ?? 'id' };
    });
    return;
  }
  const pk = /^add\s+(?:constraint\s+\S+\s+)?primary\s+key\s*\(([^)]*)\)/i.exec(part);
  if (pk) {
    for (const n of colsOf(pk[1]!)) {
      const c = col(n);
      if (c) Object.assign(c, { pk: true, nullable: false });
    }
    return;
  }
  const drop = /^drop\s+column\s+(?:if\s+exists\s+)?("[^"]+"|[\w$]+)/i.exec(part);
  if (drop) {
    const n = unquote(drop[1]!);
    d.columns = d.columns.filter((x) => x.name !== n);
    return;
  }
  const rename = /^rename\s+column\s+("[^"]+"|[\w$]+)\s+to\s+("[^"]+"|[\w$]+)/i.exec(part);
  if (rename) {
    const c = col(rename[1]!);
    if (c) c.name = unquote(rename[2]!);
    return;
  }
  const nn = /^alter\s+(?:column\s+)?("[^"]+"|[\w$]+)\s+(set|drop)\s+not\s+null/i.exec(part);
  if (nn) {
    const c = col(nn[1]!);
    if (c) c.nullable = nn[2]!.toLowerCase() === 'drop';
  }
}

interface SqlState {
  tables: Map<string, Draft>;
  otherPolicies: (Policy & { table: string })[];
}

/** Parses one SQL file (or a ```sql block) into tables, RLS flags, indexes and policies. */
export function parseSql(sql: string, file: string, lineOffset = 0): Parsed {
  const state: SqlState = { tables: new Map(), otherPolicies: [] };
  applySql(state, sql, file, lineOffset);
  return { tables: [...state.tables.values()], relations: [], otherPolicies: state.otherPolicies };
}

/** Migrations in file name order against one set of tables, so later ALTERs and policies land on earlier CREATEs. */
export function parseSqlFiles(
  files: { file: string; text: string }[],
): { parsed: Parsed; kind: SourceKind; file: string }[] {
  const state: SqlState = { tables: new Map(), otherPolicies: [] };
  const ordered = [...files].sort((a, b) => a.file.localeCompare(b.file));
  for (const f of ordered) applySql(state, f.text, f.file, 0);
  return ordered.map((f, i) => ({
    file: f.file,
    kind: 'sql' as const,
    parsed: {
      tables: [...state.tables.values()].filter((t) => t.source.file === f.file),
      relations: [],
      otherPolicies: i === 0 ? state.otherPolicies : [],
    },
  }));
}

function applySql(state: SqlState, sql: string, file: string, lineOffset: number): void {
  const { tables, otherPolicies } = state;
  const key = (raw: string) => {
    const q = qualified(raw);
    return { ...q, key: `${q.schema}.${q.name}`.toLowerCase() };
  };
  for (const st of sqlStatements(sql)) {
    const s = st.text.replace(/\s+/g, ' ');
    const line = st.line + lineOffset;
    let m: RegExpExecArray | null;
    m = new RegExp(String.raw`^create\s+(?:unlogged\s+)?table\s+(?:if\s+not\s+exists\s+)?${NAME}\s*\(`, 'i').exec(s);
    if (m) {
      const t = key(m[1]!);
      const open = m[0].length - 1;
      const close = closeParen(s, open);
      const body = s.slice(open + 1, close < 0 ? undefined : close);
      const d: Draft = {
        name: t.name,
        schema: t.schema,
        columns: [],
        indexes: [],
        policies: [],
        rlsEnabled: false,
        source: { file, line, kind: 'sql' },
      };
      for (const item of splitTop(body)) {
        const pk = /^(?:constraint\s+\S+\s+)?primary\s+key\s*\(([^)]*)\)/i.exec(item);
        if (pk) {
          for (const n of colsOf(pk[1]!)) {
            const c = d.columns.find((x) => x.name === n);
            if (c) Object.assign(c, { pk: true, nullable: false });
          }
          continue;
        }
        const fk = new RegExp(
          String.raw`^(?:constraint\s+\S+\s+)?foreign\s+key\s*\(([^)]*)\)\s*references\s+${NAME}\s*(?:\(([^)]*)\))?`,
          'i',
        ).exec(item);
        if (fk) {
          const from = colsOf(fk[1]!);
          const to = fk[3] ? colsOf(fk[3]) : ['id'];
          from.forEach((n, i) => {
            const c = d.columns.find((x) => x.name === n);
            if (c) c.references = { table: qualified(fk[2]!).name, column: to[i] ?? 'id' };
          });
          continue;
        }
        const uq = /^(?:constraint\s+\S+\s+)?unique\s*\(([^)]*)\)/i.exec(item);
        if (uq) {
          const cols = colsOf(uq[1]!);
          if (cols.length === 1) {
            const c = d.columns.find((x) => x.name === cols[0]);
            if (c) c.unique = true;
          } else d.indexes.push({ name: `${t.name}_${cols.join('_')}_key`, columns: cols, unique: true });
          continue;
        }
        if (/^(?:constraint|check|exclude|like)\b/i.test(item)) continue;
        const c = parseColumnDef(item);
        if (c) d.columns.push(c);
      }
      tables.set(t.key, d);
      continue;
    }
    m = new RegExp(String.raw`^alter\s+table\s+(?:only\s+)?(?:if\s+exists\s+)?(?:only\s+)?${NAME}\s+(.*)$`, 'i').exec(
      s,
    );
    if (m) {
      const t = key(m[1]!);
      const d = tables.get(t.key);
      const action = m[2]!;
      if (/^(enable|force)\s+row\s+level\s+security/i.test(action)) {
        if (d) d.rlsEnabled = true;
        continue;
      }
      if (/^disable\s+row\s+level\s+security/i.test(action)) {
        if (d) d.rlsEnabled = false;
        continue;
      }
      if (!d) continue;
      for (const part of splitTop(action)) applyAlter(d, part);
      continue;
    }
    m = new RegExp(
      String.raw`^create\s+(unique\s+)?index\s+(?:concurrently\s+)?(?:if\s+not\s+exists\s+)?("[^"]+"|[\w$]+)?\s*on\s+(?:only\s+)?${NAME}\s*(?:using\s+\w+\s*)?\(`,
      'i',
    ).exec(s);
    if (m) {
      const d = tables.get(key(m[3]!).key);
      const open = m[0].length - 1;
      const close = closeParen(s, open);
      if (d)
        d.indexes.push({
          name: m[2] ? unquote(m[2]) : `${d.name}_idx`,
          columns: colsOf(s.slice(open + 1, close)),
          unique: !!m[1],
        });
      continue;
    }
    m = new RegExp(String.raw`^create\s+policy\s+("[^"]+"|[\w$]+)\s+on\s+${NAME}\s*(.*)$`, 'i').exec(s);
    if (m) {
      const rest = m[3]!;
      const command = /\bfor\s+(all|select|insert|update|delete)\b/i.exec(rest)?.[1]?.toLowerCase() ?? 'all';
      const roles = /\bto\s+([\w\s,"]+?)(?=\s+(?:using|with\s+check)\b|$)/i.exec(rest)?.[1];
      const clause = (word: RegExp) => {
        const w = word.exec(rest);
        if (!w) return null;
        const open = rest.indexOf('(', w.index + w[0].length - 1);
        const close = open < 0 ? -1 : closeParen(rest, open);
        return open < 0 || close < 0 ? null : rest.slice(open + 1, close).trim();
      };
      const p: Policy = {
        name: unquote(m[1]!),
        command,
        roles: roles ? roles.split(',').map((r) => unquote(r)) : ['public'],
        using: clause(/\busing\s*\(/i),
        check: clause(/\bwith\s+check\s*\(/i),
      };
      const t = key(m[2]!);
      const d = tables.get(t.key);
      if (d) d.policies.push(p);
      else otherPolicies.push({ ...p, table: `${t.schema}.${t.name}` });
      continue;
    }
    m = new RegExp(String.raw`^drop\s+policy\s+(?:if\s+exists\s+)?("[^"]+"|[\w$]+)\s+on\s+${NAME}`, 'i').exec(s);
    if (m) {
      const d = tables.get(key(m[2]!).key);
      if (d) d.policies = d.policies.filter((p) => p.name !== unquote(m![1]!));
      continue;
    }
    m = new RegExp(String.raw`^drop\s+table\s+(?:if\s+exists\s+)?${NAME}`, 'i').exec(s);
    if (m) {
      tables.delete(key(m[1]!).key);
    }
  }
}

// ---------- Prisma ----------

export function parsePrisma(text: string, file: string): Parsed {
  const tables: Draft[] = [];
  const models = new Set([...text.matchAll(/^\s*model\s+(\w+)\s*\{/gm)].map((m) => m[1]!));
  const names = new Map<string, string>();
  for (const m of text.matchAll(/^\s*model\s+(\w+)\s*\{([\s\S]*?)^\s*\}/gm))
    names.set(m[1]!, /@@map\(\s*"([^"]+)"\s*\)/.exec(m[2]!)?.[1] ?? m[1]!);
  for (const m of text.matchAll(/^\s*model\s+(\w+)\s*\{([\s\S]*?)^\s*\}/gm)) {
    const body = m[2]!;
    const d: Draft = {
      name: names.get(m[1]!)!,
      schema: 'public',
      columns: [],
      indexes: [],
      policies: [],
      rlsEnabled: null,
      source: { file, line: lineAt(text, m.index!), kind: 'prisma' },
    };
    const refs: { fields: string[]; target: string; to: string[] }[] = [];
    for (const raw of body.split('\n')) {
      const ln = raw.replace(/\/\/.*$/, '').trim();
      if (!ln) continue;
      if (ln.startsWith('@@')) {
        const idx = /^@@(id|index|unique)\(\s*(?:fields:\s*)?\[([^\]]*)\]/.exec(ln);
        if (idx) {
          const cols = idx[2]!.split(',').map((x) => x.trim().replace(/\(.*$/, ''));
          if (idx[1] === 'id')
            for (const n of cols) {
              const c = d.columns.find((x) => x.name === n);
              if (c) Object.assign(c, { pk: true, nullable: false });
            }
          else
            d.indexes.push({
              name: `${d.name}_${cols.join('_')}_${idx[1] === 'unique' ? 'key' : 'idx'}`,
              columns: cols,
              unique: idx[1] === 'unique',
            });
        }
        continue;
      }
      const f = /^(\w+)\s+(\w+)(\[\])?(\?)?\s*(.*)$/.exec(ln);
      if (!f) continue;
      const name = f[1]!;
      const type = f[2]!;
      const list = f[3];
      const opt = f[4];
      const attrs = f[5] ?? '';
      if (models.has(type)) {
        const rel = /@relation\(([^)]*)\)/.exec(attrs);
        const fields = rel && /fields:\s*\[([^\]]*)\]/.exec(rel[1]!);
        const refsTo = rel && /references:\s*\[([^\]]*)\]/.exec(rel[1]!);
        if (fields)
          refs.push({
            fields: fields[1]!.split(',').map((x) => x.trim()),
            target: names.get(type) ?? type,
            to: refsTo ? refsTo[1]!.split(',').map((x) => x.trim()) : ['id'],
          });
        continue;
      }
      const mapped = /@map\(\s*"([^"]+)"\s*\)/.exec(attrs)?.[1];
      const c = col(mapped ?? name, `${type}${list ? '[]' : ''}`, { nullable: !!opt });
      if (/@id\b/.test(attrs)) Object.assign(c, { pk: true, nullable: false });
      if (/@unique\b/.test(attrs)) c.unique = true;
      const def = /@default\((.*?)\)(?:\s|$)/.exec(attrs);
      if (def) c.default = def[1]!;
      d.columns.push(c);
    }
    for (const r of refs)
      r.fields.forEach((n, i) => {
        const c = d.columns.find((x) => x.name === n);
        if (c) c.references = { table: r.target, column: r.to[i] ?? 'id' };
      });
    tables.push(d);
  }
  return { tables, relations: [], otherPolicies: [] };
}

// ---------- Drift and Floor (Flutter) ----------

const DRIFT_TYPES: Record<string, string> = {
  integer: 'int',
  int64: 'bigint',
  text: 'text',
  boolean: 'bool',
  dateTime: 'datetime',
  real: 'real',
  blob: 'blob',
};

export function parseDrift(text: string, file: string): Parsed {
  const tables: Draft[] = [];
  for (const m of text.matchAll(/class\s+(\w+)\s+extends\s+Table\s*\{/g)) {
    const open = m.index! + m[0].length - 1;
    const body = braceBody(text, open);
    const name = /String\s+get\s+tableName\s*=>\s*['"]([^'"]+)['"]/.exec(body)?.[1] ?? snake(m[1]!);
    const d: Draft = {
      name,
      schema: 'main',
      columns: [],
      indexes: [],
      policies: [],
      rlsEnabled: null,
      source: { file, line: lineAt(text, m.index!), kind: 'drift' },
    };
    for (const c of body.matchAll(/(\w+)Column\s+get\s+(\w+)\s*=>\s*([\s\S]*?)\(\)\s*;/g)) {
      const chain = c[3]!;
      const builder = /^(\w+)\(/.exec(chain.trim())?.[1] ?? c[1]!.toLowerCase();
      const named = /\.named\(\s*['"]([^'"]+)['"]/.exec(chain)?.[1];
      const column = col(named ?? snake(c[2]!), DRIFT_TYPES[builder] ?? builder, {
        nullable: /\.nullable\(\)/.test(chain),
      });
      if (/\.autoIncrement\(\)/.test(chain)) Object.assign(column, { pk: true, nullable: false });
      if (/\.unique\(\)/.test(chain)) column.unique = true;
      const def = /\.withDefault\(([^)]*\)?)\)/.exec(chain);
      if (def) column.default = def[1]!;
      const ref = /\.references\(\s*(\w+)\s*,\s*#(\w+)/.exec(chain);
      if (ref) column.references = { table: snake(ref[1]!), column: snake(ref[2]!) };
      d.columns.push(column);
    }
    const pk = /get\s+primaryKey\s*=>\s*\{([^}]*)\}/.exec(body);
    if (pk)
      for (const n of pk[1]!.split(',').map((x) => snake(x.trim()))) {
        const c = d.columns.find((x) => x.name === n);
        if (c) Object.assign(c, { pk: true, nullable: false });
      }
    tables.push(d);
  }
  return { tables, relations: [], otherPolicies: [] };
}

export function parseFloor(text: string, file: string): Parsed {
  const tables: Draft[] = [];
  for (const m of text.matchAll(/@(?:Entity|entity)(\([\s\S]*?\))?\s*class\s+(\w+)[^{]*\{/g)) {
    const args = m[1] ?? '';
    const body = braceBody(text, m.index! + m[0].length - 1);
    const d: Draft = {
      name: /tableName:\s*['"]([^'"]+)['"]/.exec(args)?.[1] ?? m[2]!,
      schema: 'main',
      columns: [],
      indexes: [],
      policies: [],
      rlsEnabled: null,
      source: { file, line: lineAt(text, m.index!), kind: 'floor' },
    };
    for (const f of body.matchAll(/((?:@\w+(?:\([^)]*\))?\s*)*)final\s+([\w<>]+)(\?)?\s+(\w+)\s*;/g)) {
      const ann = f[1] ?? '';
      const named = /ColumnInfo\(\s*name:\s*['"]([^'"]+)['"]/.exec(ann)?.[1];
      const c = col(named ?? f[4]!, f[2]!, { nullable: !!f[3] });
      if (/@primaryKey|@PrimaryKey/.test(ann)) c.pk = true;
      d.columns.push(c);
    }
    for (const fk of args.matchAll(/ForeignKey\(([\s\S]*?)\)/g)) {
      const child = /childColumns:\s*\[\s*['"]([^'"]+)/.exec(fk[1]!)?.[1];
      const parent = /parentColumns:\s*\[\s*['"]([^'"]+)/.exec(fk[1]!)?.[1] ?? 'id';
      const entity = /entity:\s*(\w+)/.exec(fk[1]!)?.[1];
      const c = d.columns.find((x) => x.name === child);
      if (c && entity) c.references = { table: entity, column: parent };
    }
    tables.push(d);
  }
  return { tables, relations: [], otherPolicies: [] };
}

function braceBody(text: string, open: number): string {
  let depth = 0;
  for (let i = open; i < text.length; i++) {
    if (text[i] === '{') depth++;
    else if (text[i] === '}' && --depth === 0) return text.slice(open + 1, i);
  }
  return text.slice(open + 1);
}

// ---------- Sequelize ----------

export function parseSequelize(text: string, file: string): Parsed {
  const tables: Draft[] = [];
  const found: { name: string; idx: number; open: number }[] = [];
  for (const m of text.matchAll(/\.define\(\s*['"`](\w+)['"`]\s*,\s*\{/g))
    found.push({ name: m[1]!, idx: m.index!, open: m.index! + m[0].length - 1 });
  for (const m of text.matchAll(/(\w+)\.init\(\s*\{/g))
    found.push({ name: m[1]!, idx: m.index!, open: m.index! + m[0].length - 1 });
  for (const f of found) {
    const body = braceBody(text, f.open);
    const after = text.slice(f.open + body.length + 2, f.open + body.length + 400);
    const tableName = /tableName:\s*['"`]([^'"`]+)['"`]/.exec(after)?.[1] ?? f.name;
    const d: Draft = {
      name: tableName,
      schema: 'public',
      columns: [],
      indexes: [],
      policies: [],
      rlsEnabled: null,
      source: { file, line: lineAt(text, f.idx), kind: 'sequelize' },
    };
    for (const entry of splitTop(body)) {
      const kv = /^['"`]?(\w+)['"`]?\s*:\s*([\s\S]+)$/.exec(entry);
      if (!kv) continue;
      const v = kv[2]!.trim();
      const type = /(?:DataTypes|Sequelize)\.(\w+)/.exec(v)?.[1]?.toLowerCase() ?? 'unknown';
      const c = col(kv[1]!, type);
      if (v.startsWith('{')) {
        if (/allowNull:\s*false/.test(v)) c.nullable = false;
        if (/primaryKey:\s*true/.test(v)) Object.assign(c, { pk: true, nullable: false });
        if (/unique:\s*true/.test(v)) c.unique = true;
        const ref = /references:\s*\{[^}]*model:\s*['"`](\w+)['"`][^}]*?(?:key:\s*['"`](\w+)['"`])?/.exec(v);
        if (ref) c.references = { table: ref[1]!, column: ref[2] ?? 'id' };
        const field = /field:\s*['"`](\w+)['"`]/.exec(v)?.[1];
        if (field) c.name = field;
      }
      d.columns.push(c);
    }
    tables.push(d);
  }
  return { tables, relations: [], otherPolicies: [] };
}

// ---------- Laravel ----------

const LARAVEL_TYPES: Record<string, string> = {
  id: 'bigint',
  bigIncrements: 'bigint',
  increments: 'int',
  foreignId: 'bigint',
  foreignUuid: 'uuid',
  string: 'varchar',
  longText: 'longtext',
  unsignedBigInteger: 'bigint',
  bigInteger: 'bigint',
  integer: 'int',
  boolean: 'bool',
};
/** users_id → users, category_id → categories (Laravel's own guess for constrained()). */
const plural = (s: string) => (s.endsWith('y') ? `${s.slice(0, -1)}ies` : s.endsWith('s') ? `${s}es` : `${s}s`);

export function parseLaravel(text: string, file: string): Parsed {
  const tables: Draft[] = [];
  for (const m of text.matchAll(
    /Schema::(create|table)\(\s*['"](\w+)['"]\s*,\s*function\s*\([^)]*\)\s*(?:use\s*\([^)]*\)\s*)?\{/g,
  )) {
    const body = braceBody(text, m.index! + m[0].length - 1);
    const d: Draft = {
      name: m[2]!,
      schema: 'public',
      columns: [],
      indexes: [],
      policies: [],
      rlsEnabled: null,
      source: { file, line: lineAt(text, m.index!), kind: 'laravel' },
    };
    for (const st of body.split(';')) {
      const s = st.trim();
      const call = /^\$table->(\w+)\(([^)]*)\)([\s\S]*)$/.exec(s);
      if (!call) continue;
      const [, fn, argsRaw, chain] = call as unknown as [string, string, string, string];
      const args = [...argsRaw.matchAll(/['"]([^'"]+)['"]/g)].map((x) => x[1]!);
      const arr = /^\s*\[([^\]]*)\]/.exec(argsRaw);
      if (fn === 'timestamps' || fn === 'timestampsTz') {
        d.columns.push(col('created_at', 'timestamp'), col('updated_at', 'timestamp'));
        continue;
      }
      if (fn === 'softDeletes') {
        d.columns.push(col('deleted_at', 'timestamp'));
        continue;
      }
      if (fn === 'rememberToken') {
        d.columns.push(col('remember_token', 'varchar'));
        continue;
      }
      if (fn === 'index' || fn === 'unique' || fn === 'primary') {
        const cols = arr ? [...arr[1]!.matchAll(/['"]([^'"]+)['"]/g)].map((x) => x[1]!) : args.slice(0, 1);
        if (fn === 'primary')
          for (const n of cols) {
            const c = d.columns.find((x) => x.name === n);
            if (c) Object.assign(c, { pk: true, nullable: false });
          }
        else
          d.indexes.push({
            name: `${d.name}_${cols.join('_')}_${fn === 'unique' ? 'unique' : 'index'}`,
            columns: cols,
            unique: fn === 'unique',
          });
        continue;
      }
      if (fn === 'foreign') {
        const c = d.columns.find((x) => x.name === args[0]);
        const to = /->references\(\s*['"](\w+)['"]\s*\)\s*->on\(\s*['"](\w+)['"]/.exec(chain);
        if (c && to) c.references = { table: to[2]!, column: to[1]! };
        continue;
      }
      if (fn === 'dropColumn') {
        d.columns = d.columns.filter((x) => !args.includes(x.name));
        continue;
      }
      const name = fn === 'id' || fn === 'bigIncrements' || fn === 'increments' ? (args[0] ?? 'id') : args[0];
      if (!name) continue;
      const c = col(name, LARAVEL_TYPES[fn] ?? fn.toLowerCase(), { nullable: /->nullable\(\)/.test(chain) });
      if (fn === 'id' || fn === 'bigIncrements' || fn === 'increments') Object.assign(c, { pk: true, nullable: false });
      if (/->unique\(\)/.test(chain)) c.unique = true;
      if (/->primary\(\)/.test(chain)) Object.assign(c, { pk: true, nullable: false });
      const def = /->default\(([^)]*)\)/.exec(chain);
      if (def) c.default = def[1]!.replace(/^['"]|['"]$/g, '');
      const constrained = /->constrained\(\s*(?:['"](\w+)['"])?/.exec(chain);
      if (constrained) c.references = { table: constrained[1] ?? plural(name.replace(/_id$/, '')), column: 'id' };
      const refOn = /->references\(\s*['"](\w+)['"]\s*\)\s*->on\(\s*['"](\w+)['"]/.exec(chain);
      if (refOn) c.references = { table: refOn[2]!, column: refOn[1]! };
      if (/->index\(\)/.test(chain))
        d.indexes.push({ name: `${d.name}_${name}_index`, columns: [name], unique: false });
      d.columns.push(c);
    }
    tables.push(d);
  }
  return { tables, relations: [], otherPolicies: [] };
}

// ---------- Firestore rules ----------

/** Collections from `match /users/{userId}` blocks; nested ones are named `users/{userId}/posts`. */
export function parseFirestoreRules(text: string, file: string): Parsed {
  const tables: Draft[] = [];
  const stack: { path: string; depth: number }[] = [];
  let depth = 0;
  const lines = text.split('\n');
  lines.forEach((ln, i) => {
    const m = /match\s+\/([^{\s]+(?:\{[^}]+\})?(?:\/[^\s{]*(?:\{[^}]+\})?)*)\s*\{/.exec(ln);
    if (m && !m[1]!.startsWith('databases/')) {
      const parent = stack.at(-1)?.path;
      const segs = m[1]!.split('/').filter(Boolean);
      const coll = segs[0]!;
      if (!coll.startsWith('{')) {
        const path = parent ? `${parent}/${coll}` : coll;
        const docVar = segs[1]?.replace(/[{}=*]/g, '') ?? 'id';
        tables.push({
          name: path,
          schema: 'firestore',
          columns: [col(docVar, 'document id', { pk: true, nullable: false })],
          indexes: [],
          policies: [],
          rlsEnabled: null,
          source: { file, line: i + 1, kind: 'firestore' },
        });
        // The rules for this collection: `allow read, write: if …;`
        const end = lines.slice(i + 1).findIndex((l) => /^\s*\}/.test(l) && !/match/.test(l));
        for (const a of lines
          .slice(i + 1, end < 0 ? undefined : i + 1 + end)
          .join('\n')
          .matchAll(/allow\s+([\w\s,]+?)(?::\s*if\s+([^;]+))?;/g))
          tables.at(-1)!.policies.push({
            name: `allow ${a[1]!.trim()}`,
            command: a[1]!.trim(),
            roles: [],
            using: a[2]?.trim() ?? 'true',
            check: null,
          });
        stack.push({ path: `${path}/{${docVar}}`, depth: depth + 1 });
      }
    }
    // Path wildcards ({userId}, {doc=**}) aren't blocks.
    for (const ch of ln.replace(/\{[^{}\s]*\}/g, '')) {
      if (ch === '{') depth++;
      else if (ch === '}') {
        depth--;
        while (stack.length && stack.at(-1)!.depth > depth) stack.pop();
      }
    }
  });
  return { tables, relations: [], otherPolicies: [] };
}

// ---------- docs/04-database.md ----------

const MERMAID_REL = /^\s*("?[\w-]+"?)\s+([|}o][|o]?(?:--|\.\.)[|o]?[|{o])\s+("?[\w-]+"?)\s*:\s*(.+)$/;

/** Mermaid erDiagram, Markdown column tables under a heading naming the table, and ```sql blocks. */
export function parseDoc(text: string, file: string): Parsed {
  const out: Parsed = { tables: [], relations: [], otherPolicies: [] };
  const byName = new Map<string, Draft>();
  const ensure = (name: string, line: number) => {
    const k = name.toLowerCase();
    let d = byName.get(k);
    if (!d) {
      d = {
        name,
        schema: 'public',
        columns: [],
        indexes: [],
        policies: [],
        rlsEnabled: null,
        source: { file, line, kind: 'doc' },
      };
      byName.set(k, d);
      out.tables.push(d);
    }
    return d;
  };
  const lines = text.split('\n');
  // Fenced blocks first.
  for (let i = 0; i < lines.length; i++) {
    const fence = /^\s*```\s*(\w+)?/.exec(lines[i]!);
    if (!fence) continue;
    const end = lines.findIndex((l, j) => j > i && /^\s*```/.test(l));
    const stop = end < 0 ? lines.length : end;
    const body = lines.slice(i + 1, stop);
    const lang = (fence[1] ?? '').toLowerCase();
    if (lang === 'mermaid' && body.some((l) => /^\s*erDiagram\b/.test(l))) {
      for (let j = 0; j < body.length; j++) {
        const ln = body[j]!;
        const ent = /^\s*("?[\w-]+"?)\s*\{\s*$/.exec(ln);
        if (ent) {
          const d = ensure(unquote(ent[1]!), i + 2 + j);
          for (j++; j < body.length && !/^\s*\}/.test(body[j]!); j++) {
            const a = /^\s*([\w<>[\](),]+)\s+([\w-]+)((?:\s+(?:PK|FK|UK)\s*,?)*)\s*(?:"([^"]*)")?/.exec(body[j]!);
            if (!a) continue;
            const keys = (a[3] ?? '').toUpperCase();
            if (d.columns.some((c) => c.name === a[2])) continue;
            const c = col(a[2]!, a[1]!.toLowerCase(), { pk: keys.includes('PK'), unique: keys.includes('UK') });
            if (c.pk) c.nullable = false;
            const comment = a[4] ?? '';
            if (/not\s+null|required/i.test(comment)) c.nullable = false;
            const ref = /(?:->|→|references?|fk\s*(?:to)?:?)\s*([\w-]+)\.([\w-]+)/i.exec(comment);
            if (ref) c.references = { table: ref[1]!, column: ref[2]! };
            else if (keys.includes('FK')) c.references = { table: '', column: 'id' };
            d.columns.push(c);
          }
          continue;
        }
        const r = MERMAID_REL.exec(ln);
        if (r) {
          // Cardinality: the side with the crow's foot (`{`/`}`) is the child that holds the foreign key.
          const left = unquote(r[1]!);
          const right = unquote(r[3]!);
          const childRight = /[{]$/.test(r[2]!) || (!/^[}]/.test(r[2]!) && !/[{]$/.test(r[2]!));
          const [child, parent] = childRight ? [right, left] : [left, right];
          ensure(left, i + 2 + j);
          ensure(right, i + 2 + j);
          out.relations.push({
            from: child,
            fromColumn: null,
            to: parent,
            toColumn: null,
            label: unquote(r[4]!.trim()),
          });
        }
      }
    } else if (lang === 'sql' || lang === 'pgsql' || lang === 'postgresql') {
      const p = parseSql(body.join('\n'), file, i + 1);
      for (const t of p.tables) {
        const d = ensure(t.name, t.source.line);
        if (!d.columns.length) d.columns = t.columns;
        d.indexes.push(...t.indexes);
        d.policies.push(...t.policies);
        if (t.rlsEnabled) d.rlsEnabled = true;
      }
      out.otherPolicies.push(...p.otherPolicies);
      // RLS and policies on tables created in another block.
      for (const st of sqlStatements(body.join('\n'))) {
        const s = st.text.replace(/\s+/g, ' ');
        const rls = new RegExp(
          String.raw`^alter\s+table\s+(?:only\s+)?(?:if\s+exists\s+)?${NAME}\s+(enable|force)\s+row\s+level\s+security`,
          'i',
        ).exec(s);
        if (rls) ensure(qualified(rls[1]!).name, i + 1 + st.line).rlsEnabled = true;
        const pol = new RegExp(String.raw`^create\s+policy\s+("[^"]+"|[\w$]+)\s+on\s+${NAME}\s*(.*)$`, 'i').exec(s);
        if (pol && !p.tables.some((t) => t.name.toLowerCase() === qualified(pol[2]!).name.toLowerCase())) {
          const q = qualified(pol[2]!);
          if (q.schema !== 'public') continue;
          const one = parseSql(`create table ${q.name} (); ${st.text}`, file).tables[0];
          const d = ensure(q.name, i + 1 + st.line);
          d.policies.push(...(one?.policies ?? []));
          out.otherPolicies = out.otherPolicies.filter(
            (x) => !(x.table === `public.${q.name}` && x.name === unquote(pol[1]!)),
          );
        }
      }
    }
    i = stop;
  }
  // Markdown column tables under a heading that names the table: "### profiles", "### `profiles` table".
  let heading: { name: string; line: number } | null = null;
  for (let i = 0; i < lines.length; i++) {
    const ln = lines[i]!;
    if (/^\s*```/.test(ln)) {
      const end = lines.findIndex((l, j) => j > i && /^\s*```/.test(l));
      i = end < 0 ? lines.length : end;
      continue;
    }
    const h =
      /^#{2,5}\s+(?:table:?\s*)?`?([A-Za-z_][\w.]*)`?(?:\s+(?:table|entity|collection))?\s*(?:\(.*\))?\s*$/i.exec(ln);
    if (h) {
      heading = { name: h[1]!.split('.').at(-1)!, line: i + 1 };
      continue;
    }
    if (/^#{1,5}\s/.test(ln)) heading = null;
    if (!heading || !/^\s*\|/.test(ln)) continue;
    const cells = (l: string) =>
      l
        .trim()
        .replace(/^\||\|$/g, '')
        .split('|')
        .map((c) => c.trim().replace(/`/g, ''));
    const head = cells(ln).map((c) => c.toLowerCase());
    const nameCol = head.findIndex((c) => /^(column|name|field|attribute)s?$/.test(c));
    const typeCol = head.findIndex((c) => /^type$|data type/.test(c));
    if (nameCol < 0 || typeCol < 0 || !/^\s*\|[\s:|-]+\|?\s*$/.test(lines[i + 1] ?? '')) continue;
    const nullCol = head.findIndex((c) => /null/.test(c));
    const keyCol = head.findIndex((c) => /^(key|keys|pk|fk|constraints?|notes?|references?)$/.test(c));
    const defCol = head.findIndex((c) => /^default/.test(c));
    const d = ensure(heading.name, heading.line);
    const fromDoc: Column[] = [];
    let j = i + 2;
    for (; j < lines.length && /^\s*\|/.test(lines[j]!); j++) {
      const row = cells(lines[j]!);
      const name = row[nameCol];
      if (!name) continue;
      const type = row[typeCol] ?? '';
      const keys = keyCol >= 0 ? (row[keyCol] ?? '') : '';
      const all = `${type} ${keys}`;
      const c = col(name, type.replace(/\s+(not\s+null|primary\s+key|pk)\b.*$/i, '').toLowerCase());
      if (/\bPK\b|primary/i.test(all)) Object.assign(c, { pk: true, nullable: false });
      if (/\bunique\b|\bUK\b/i.test(all)) c.unique = true;
      if (/not\s+null/i.test(all)) c.nullable = false;
      if (nullCol >= 0) {
        const v = (row[nullCol] ?? '').toLowerCase();
        if (/^(no|false|not null|n|✗|❌)$/.test(v)) c.nullable = false;
        if (/^(yes|true|y|✓|✅|null)$/.test(v)) c.nullable = true;
        if (/nullable/.test(head[nullCol]!) && /^(no|false)$/.test(v)) c.nullable = false;
      }
      if (defCol >= 0 && row[defCol] && row[defCol] !== '-' && row[defCol] !== '—') c.default = row[defCol]!;
      const ref = /(?:→|->|references?|fk\s*(?:to|→|->)?:?)\s*`?([\w]+)(?:\.|\s*\(\s*)([\w]+)/i.exec(all);
      if (ref) c.references = { table: ref[1]!, column: ref[2]! };
      else if (/\bFK\b/.test(all)) c.references = { table: '', column: 'id' };
      fromDoc.push(c);
    }
    // The column table wins over the Mermaid sketch (it has nullability and defaults).
    if (fromDoc.length) d.columns = fromDoc;
    i = j - 1;
    heading = null;
  }
  // An FK without a target: guess from the name (owner_id → owners/owner) or a Mermaid relation.
  for (const d of out.tables)
    for (const c of d.columns) {
      if (!c.references || c.references.table) continue;
      const base = c.name.replace(/_?id$/i, '');
      const target =
        out.tables.find((t) => [base, plural(base), `${base}s`].includes(t.name.toLowerCase())) ??
        out.tables.find((t) => out.relations.some((r) => r.from === d.name && r.to === t.name));
      c.references = target ? { table: target.name, column: 'id' } : null;
    }
  // RLS flags written as prose: "RLS: enabled" under a table heading are rare; ```sql is the contract.
  return out;
}

// ---------- merge ----------

const PRIORITY: Record<SourceKind, number> = {
  sql: 0,
  prisma: 1,
  laravel: 1,
  sequelize: 2,
  drift: 1,
  floor: 2,
  firestore: 3,
  doc: 9,
};

/**
 * One schema from many sources. The first source by priority (migrations, then models, then docs) gives a table
 * its columns; the doc only fills tables nothing else defines (marked `planned` when real sources exist).
 * `postgres` turns RLS states on (Supabase).
 */
export function mergeSchema(parts: { parsed: Parsed; kind: SourceKind; file: string }[], postgres: boolean): Schema {
  const sorted = [...parts].sort((a, b) => PRIORITY[a.kind] - PRIORITY[b.kind]);
  const real = parts.some((p) => p.kind !== 'doc' && p.parsed.tables.length);
  const byName = new Map<string, Table>();
  const warnings: string[] = [];
  for (const p of sorted)
    for (const d of p.parsed.tables) {
      const k = `${d.schema === 'main' || d.schema === 'firestore' ? 'public' : d.schema}.${d.name}`.toLowerCase();
      const have = byName.get(k);
      if (!have) {
        byName.set(k, {
          name: d.name,
          schema: d.schema,
          columns: d.columns,
          indexes: [...d.indexes],
          policies: [...d.policies],
          rlsEnabled: d.rlsEnabled,
          rls: null,
          sources: [d.source],
          planned: p.kind === 'doc' && real,
        });
        continue;
      }
      have.sources.push(d.source);
      // Same kind in another file (later migrations alter the table): add what's new.
      if (PRIORITY[p.kind] === PRIORITY[have.sources[0]!.kind]) {
        for (const c of d.columns) if (!have.columns.some((x) => x.name === c.name)) have.columns.push(c);
        have.indexes.push(...d.indexes.filter((i) => !have.indexes.some((x) => x.name === i.name)));
        have.policies.push(...d.policies.filter((i) => !have.policies.some((x) => x.name === i.name)));
        if (d.rlsEnabled) have.rlsEnabled = true;
      }
    }
  const tables = [...byName.values()];
  for (const t of tables) {
    const pg = postgres && t.sources[0]!.kind === 'sql';
    const docPg = postgres && t.sources[0]!.kind === 'doc';
    t.rls = pg || docPg ? (t.rlsEnabled ? (t.policies.length ? 'on' : 'no-policies') : 'off') : null;
    if (!pg && !docPg) t.rlsEnabled = null;
  }
  const names = new Map(tables.map((t) => [t.name.toLowerCase(), t.name]));
  const relations: Relation[] = [];
  for (const t of tables)
    for (const c of t.columns) {
      if (!c.references) continue;
      const to = names.get(c.references.table.toLowerCase());
      if (!to) {
        if (!['users', 'auth.users'].includes(c.references.table))
          warnings.push(`${t.name}.${c.name} references ${c.references.table}, which isn't defined here`);
        continue;
      }
      relations.push({ from: t.name, fromColumn: c.name, to, toColumn: c.references.column, label: null });
    }
  for (const p of parts)
    for (const r of p.parsed.relations) {
      const from = names.get(r.from.toLowerCase());
      const to = names.get(r.to.toLowerCase());
      if (from && to && !relations.some((x) => (x.from === from && x.to === to) || (x.from === to && x.to === from)))
        relations.push({ ...r, from, to });
    }
  return {
    tables: tables.sort((a, b) => a.name.localeCompare(b.name)),
    relations,
    sources: parts.map((p) => ({ file: p.file, kind: p.kind, tables: p.parsed.tables.length })),
    otherPolicies: parts.flatMap((p) => p.parsed.otherPolicies),
    warnings,
  };
}

// ---------- app folder ----------

const SKIP_DIRS = new Set([
  'node_modules',
  '.git',
  'build',
  '.dart_tool',
  '.gradle',
  'Pods',
  '.shipwright',
  'vendor',
  'dist',
  '.next',
  'out',
  'ios',
  'android',
  '.venv',
  'venv',
  '__pycache__',
  'coverage',
]);
const MAX_FILES = 6000;
const MAX_BYTES = 400_000;

/** Every file of the app (relative, posix), skipping build output and dependencies. Capped. */
export function walk(root: string, filter: (rel: string) => boolean = () => true): string[] {
  const out: string[] = [];
  let seen = 0;
  const go = (dir: string) => {
    let entries: import('node:fs').Dirent[];
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      if (seen++ > MAX_FILES * 4) return;
      const abs = join(dir, e.name);
      if (e.isDirectory()) {
        if (!SKIP_DIRS.has(e.name) && !(e.name.startsWith('.') && e.name !== '.firebase')) go(abs);
      } else if (e.isFile()) {
        const rel = relative(root, abs).split(sep).join('/');
        if (filter(rel) && out.length < MAX_FILES) out.push(rel);
      }
    }
  };
  go(root);
  return out.sort();
}

const read = (abs: string) => {
  try {
    if (statSync(abs).size > MAX_BYTES) return null;
    return readFileSync(abs, 'utf8');
  } catch {
    return null;
  }
};

/** Files that can hold schema: what the live view watches for. */
export const SCHEMA_PATH =
  /(^|\/)(migrations\/.*\.(sql|php)|.*\.sql|schema\.prisma|04-database\.md|firestore\.rules|models?\/.*\.(js|ts|cjs|mjs)|.*(database|tables?|entities|entity|db)\b.*\.dart)$/i;

/** Reads and merges every schema source of an app folder. */
export function readSchema(root: string, opts: { backend?: string | null } = {}): Schema {
  const parts: { parsed: Parsed; kind: SourceKind; file: string }[] = [];
  if (!existsSync(root)) return mergeSchema([], false);
  const files = walk(root, (rel) => /\.(sql|prisma|dart|php|js|ts|cjs|mjs|rules|md)$/.test(rel));
  const sqlFiles: { file: string; text: string }[] = [];
  for (const rel of files) {
    const lower = rel.toLowerCase();
    let kind: SourceKind | null = null;
    if (lower.endsWith('.sql') && !/(^|\/)(seed|seeds)(\.sql|\/)/.test(lower)) kind = 'sql';
    else if (lower.endsWith('schema.prisma') || (lower.endsWith('.prisma') && lower.includes('prisma/')))
      kind = 'prisma';
    else if (lower.endsWith('firestore.rules')) kind = 'firestore';
    else if (lower === 'docs/04-database.md') kind = 'doc';
    else if (lower.endsWith('.php') && lower.includes('migrations/')) kind = 'laravel';
    else if (lower.endsWith('.dart') && !lower.endsWith('.g.dart') && lower.startsWith('lib/')) kind = 'drift';
    else if (/\.(js|ts|cjs|mjs)$/.test(lower) && !/\.(test|spec|d)\.[jt]s$/.test(lower)) kind = 'sequelize';
    if (!kind) continue;
    const text = read(join(root, rel));
    if (!text) continue;
    let parsed: Parsed | null = null;
    if (kind === 'sql') {
      sqlFiles.push({ file: rel, text });
      continue;
    }
    if (kind === 'prisma') parsed = parsePrisma(text, rel);
    else if (kind === 'firestore') parsed = parseFirestoreRules(text, rel);
    else if (kind === 'doc') parsed = parseDoc(text, rel);
    else if (kind === 'laravel') parsed = /Schema::(create|table)/.test(text) ? parseLaravel(text, rel) : null;
    else if (kind === 'drift') {
      if (/extends\s+Table\b/.test(text)) parsed = parseDrift(text, rel);
      else if (/@(Entity|entity)\b/.test(text)) {
        parsed = parseFloor(text, rel);
        kind = 'floor';
      }
    } else if (kind === 'sequelize')
      parsed =
        /DataTypes\.|Sequelize\./.test(text) && /\.define\(|\.init\(/.test(text) ? parseSequelize(text, rel) : null;
    if (parsed && (parsed.tables.length || parsed.otherPolicies.length)) parts.push({ parsed, kind, file: rel });
  }
  parts.push(...parseSqlFiles(sqlFiles).filter((p) => p.parsed.tables.length || p.parsed.otherPolicies.length));
  return mergeSchema(parts, isPostgres(opts.backend, root));
}

const isPostgres = (backend: string | null | undefined, root: string) =>
  backend === 'supabase' ||
  existsSync(join(root, 'supabase', 'config.toml')) ||
  existsSync(join(root, 'supabase', 'migrations'));

// ---------- usage ----------

export interface Usage {
  path: string;
  line: number;
  text: string;
  module: string | null;
}
const CODE = /\.(dart|ts|tsx|js|jsx|mjs|cjs|py|php|kt|swift|go|rb|sql)$/;

/** Where the app's code uses a table: `.from('t')`, `collection('t')`, `table('t')`, or the quoted name. */
export function tableUsage(root: string, table: string, limit = 60): Usage[] {
  const name =
    table.split('/').at(-2) === undefined
      ? table
      : (table
          .split('/')
          .filter((s) => !s.startsWith('{'))
          .at(-1) ?? table);
  const quoted = new RegExp(String.raw`['"\`]${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}['"\`]`);
  const out: Usage[] = [];
  for (const rel of walk(
    root,
    (r) => CODE.test(r) && !r.startsWith('supabase/migrations/') && !r.includes('/migrations/'),
  )) {
    const text = read(join(root, rel));
    if (!text?.includes(name)) continue;
    const lines = text.split('\n');
    for (let i = 0; i < lines.length && out.length < limit; i++)
      if (quoted.test(lines[i]!))
        out.push({
          path: rel,
          line: i + 1,
          text: lines[i]!.trim().slice(0, 160),
          module: /(?:^|\/)(?:features|modules|feature)\/([^/]+)\//.exec(rel)?.[1] ?? null,
        });
    if (out.length >= limit) break;
  }
  return out;
}
