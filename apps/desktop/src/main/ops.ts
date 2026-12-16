import { closeSync, type Dirent, existsSync, openSync, readdirSync, readFileSync, readSync, statSync } from 'node:fs';
import { extname, join, relative, sep } from 'node:path';
import { MODELS } from '@shipwright/router';
import { type AccountKind, lane, type SessionRow } from '@shipwright/shared';
import type { Store } from '@shipwright/store';

// ---------------------------------------------------------------- tokens and cost (37)

/** Pipeline phases a session's task is tagged with (`P5 Build · …`); anything else is `other`. */
export const PHASE_IDS = ['P2', 'P3', 'P4', 'P5', 'P6', 'P7'] as const;
export type PhaseKey = (typeof PHASE_IDS)[number] | 'other';
export const phaseOf = (task: string): PhaseKey => {
  const m = /^(P[2-7])\s/.exec(task);
  return (m?.[1] as PhaseKey | undefined) ?? 'other';
};

const dayOf = (iso: string) => iso.slice(0, 10);

export interface TokenReport {
  days: number;
  totals: {
    sessions: number;
    /** Fresh input + cache reads + output: everything the sessions sent and received. */
    sessionTokens: number;
    fresh: number;
    cacheRead: number;
    output: number;
    usd: number;
    /** Prompt-cache savings against uncached input (usage_hourly), and step/script cache savings. */
    savedUsd: number;
    cacheSavedUsd: number;
    claudeTokens: number;
    codexTokens: number;
  };
  /** One row per day of the window, oldest first, cost per phase. */
  daily: { day: string; usd: number; tokens: number; byPhase: Partial<Record<PhaseKey, number>> }[];
  byPhase: { phase: PhaseKey; usd: number; tokens: number; sessions: number }[];
  byModel: {
    model: string;
    label: string;
    provider: string;
    /** Runs on a plan login (Lane 1): its dollars are API-equivalent, paid from plan quota. */
    plan: boolean;
    roles: string[];
    tokens: number;
    fresh: number;
    usd: number;
  }[];
  byRole: { role: string; usd: number; tokens: number; sessions: number }[];
  byApp: { appId: string; usd: number; tokens: number }[];
}

/**
 * Spend for one app (or all apps when `appId` is null) over the last `days`, from session rows (tokens, cost,
 * role, model, phase) and usage_hourly (prompt-cache savings).
 */
export function tokenReport(
  store: Pick<Store, 'sessions' | 'usageHourly' | 'cacheSavings' | 'account'>,
  opts: { appId: string | null; days: number; now?: number },
): TokenReport {
  const now = opts.now ?? Date.now();
  const days = Math.max(1, Math.min(90, Math.round(opts.days)));
  const first = new Date(now - (days - 1) * 86_400_000);
  const since = dayOf(first.toISOString());
  const rows = store
    .sessions({ appId: opts.appId ?? undefined, limit: 20_000 })
    .filter((s) => dayOf(s.startedAt) >= since);
  const tok = (s: SessionRow) => s.freshTokens + s.cacheReadTokens + s.outputTokens;

  const daily = new Map<string, TokenReport['daily'][number]>();
  for (let i = 0; i < days; i++) {
    const d = dayOf(new Date(first.getTime() + i * 86_400_000).toISOString());
    daily.set(d, { day: d, usd: 0, tokens: 0, byPhase: {} });
  }
  const phases = new Map<PhaseKey, { usd: number; tokens: number; sessions: number }>();
  const models = new Map<string, TokenReport['byModel'][number]>();
  const roles = new Map<string, { usd: number; tokens: number; sessions: number }>();
  const apps = new Map<string, { usd: number; tokens: number }>();
  const planOf = new Map<string, boolean>();
  const isPlan = (accountId: string) => {
    if (!planOf.has(accountId)) {
      const a = store.account(accountId);
      planOf.set(accountId, a ? lane(a.kind as AccountKind) === 1 : false);
    }
    return planOf.get(accountId) as boolean;
  };

  const totals: TokenReport['totals'] = {
    sessions: rows.length,
    sessionTokens: 0,
    fresh: 0,
    cacheRead: 0,
    output: 0,
    usd: 0,
    savedUsd: 0,
    cacheSavedUsd: 0,
    claudeTokens: 0,
    codexTokens: 0,
  };
  for (const s of rows) {
    const t = tok(s);
    totals.sessionTokens += t;
    totals.fresh += s.freshTokens;
    totals.cacheRead += s.cacheReadTokens;
    totals.output += s.outputTokens;
    totals.usd += s.costUsd;
    if (s.cli === 'codex') totals.codexTokens += t;
    else totals.claudeTokens += t;

    const ph = phaseOf(s.task);
    const d = daily.get(dayOf(s.startedAt));
    if (d) {
      d.usd += s.costUsd;
      d.tokens += t;
      d.byPhase[ph] = (d.byPhase[ph] ?? 0) + s.costUsd;
    }
    const p = phases.get(ph) ?? { usd: 0, tokens: 0, sessions: 0 };
    p.usd += s.costUsd;
    p.tokens += t;
    p.sessions++;
    phases.set(ph, p);

    const info = MODELS.find((m) => m.id === s.model);
    const m = models.get(s.model) ?? {
      model: s.model,
      label: info?.label ?? s.model,
      provider: info?.provider ?? s.cli,
      plan: false,
      roles: [],
      tokens: 0,
      fresh: 0,
      usd: 0,
    };
    m.tokens += t;
    m.fresh += s.freshTokens;
    m.usd += s.costUsd;
    if (isPlan(s.accountId)) m.plan = true;
    if (!m.roles.includes(s.role)) m.roles.push(s.role);
    models.set(s.model, m);

    const r = roles.get(s.role) ?? { usd: 0, tokens: 0, sessions: 0 };
    r.usd += s.costUsd;
    r.tokens += t;
    r.sessions++;
    roles.set(s.role, r);

    if (s.appId) {
      const a = apps.get(s.appId) ?? { usd: 0, tokens: 0 };
      a.usd += s.costUsd;
      a.tokens += t;
      apps.set(s.appId, a);
    }
  }
  totals.savedUsd = store
    .usageHourly({ since: `${since}T00:00`, appId: opts.appId })
    .reduce((n, r) => n + r.savedUsd, 0);
  totals.cacheSavedUsd = Object.values(store.cacheSavings({ since, appId: opts.appId })).reduce((n, v) => n + v.usd, 0);

  const byUsd = <T extends { usd: number; tokens: number }>(a: T, b: T) => b.usd - a.usd || b.tokens - a.tokens;
  return {
    days,
    totals,
    daily: [...daily.values()],
    byPhase: [...PHASE_IDS, 'other' as const]
      .map((phase) => ({ phase, ...(phases.get(phase) ?? { usd: 0, tokens: 0, sessions: 0 }) }))
      .filter((p) => p.sessions > 0 || p.phase !== 'other'),
    byModel: [...models.values()].sort(byUsd),
    byRole: [...roles.entries()].map(([role, v]) => ({ role, ...v })).sort(byUsd),
    byApp: [...apps.entries()].map(([appId, v]) => ({ appId, ...v })).sort(byUsd),
  };
}

// ---------------------------------------------------------------- security review (30)

export type Severity = 'critical' | 'high' | 'medium' | 'low';
export interface Finding {
  severity: Severity;
  title: string;
  /** First path-like reference in the finding (backticked, or file:line). */
  file: string | null;
  detail: string;
  /** From a matching bug file (docs/08-bugs/*-security-*.md) or a status word in the finding. */
  status: 'open' | 'fixed' | 'accepted' | null;
}

const SEV = /\b(critical|high|medium|low)\b/i;
const sevOf = (s: string): Severity | null => (SEV.exec(s)?.[1]?.toLowerCase() as Severity | undefined) ?? null;
const stripMd = (s: string) =>
  s
    .replace(/\*\*|__|`/g, '')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .trim();
const fileIn = (s: string): string | null => {
  const tick = /`([^`\s]+(?:\/|\.)[^`\s]*)`/.exec(s)?.[1];
  if (tick) return tick;
  return /(?:^|\s)((?:[\w.-]+\/)+[\w.-]+\.\w+(?::\d+)?)/.exec(s)?.[1] ?? null;
};
const statusIn = (s: string): Finding['status'] =>
  /\b(fixed|resolved)\b/i.test(s) ? 'fixed' : /\baccepted\b/i.test(s) ? 'accepted' : null;

/**
 * Findings from the security reviewer's docs/09-security.md. The reviewer is asked for High / Medium / Low
 * sections with file, risk and fix; this accepts headings (`## High`), bullets or `###` items under them, table
 * rows with a severity column, and bullets that start with their own severity (`- **High**: …`).
 */
export function parseSecurityDoc(md: string): Finding[] {
  const body = md.replace(/^---\n[\s\S]*?\n---\n?/, '');
  const out: Finding[] = [];
  let section: Severity | null = null;
  let cur: Finding | null = null;
  let header: string[] | null = null;
  const push = () => {
    if (cur) {
      cur.detail = cur.detail.trim();
      cur.file ??= fileIn(cur.detail);
      cur.status ??= statusIn(cur.detail);
      out.push(cur);
    }
    cur = null;
  };
  const start = (severity: Severity, text: string) => {
    push();
    const clean = stripMd(text).replace(/^(critical|high|medium|low)\s*[:\-–—·]\s*/i, '');
    cur = {
      severity,
      title: clean.split(/\s[—–-]\s|\.\s/)[0]?.slice(0, 160) || clean,
      file: fileIn(text),
      detail: '',
      status: statusIn(text),
    };
    if (clean !== cur.title) cur.detail = clean;
  };
  for (const raw of body.split('\n')) {
    const line = raw.trimEnd();
    const h = /^(#{1,6})\s+(.*)$/.exec(line);
    if (h) {
      const level = h[1]!.length;
      const text = h[2]!;
      const sev = sevOf(text);
      // A short heading that names a severity opens that section ("## High", "### Medium findings").
      if (sev && level <= 3 && stripMd(text).split(/\s+/).length <= 4) {
        push();
        section = sev;
        header = null;
        continue;
      }
      if (section && level >= 3) {
        start(section, text);
        continue;
      }
      push();
      if (level <= 2) section = null;
      continue;
    }
    if (/^\s*\|/.test(line)) {
      const cells = line
        .split('|')
        .slice(1, -1)
        .map((c) => c.trim());
      if (cells.every((c) => /^:?-{2,}:?$/.test(c))) continue;
      if (!header) {
        header = cells.map((c) => stripMd(c).toLowerCase());
        continue;
      }
      const at = (k: RegExp) => {
        const i = header?.findIndex((c) => k.test(c)) ?? -1;
        return i >= 0 ? (cells[i] ?? '') : '';
      };
      const sev = sevOf(at(/sever|risk|level|priority/)) ?? section;
      if (!sev) continue;
      const title = at(/finding|issue|title|summary|what|description/) || cells.find((c) => !sevOf(c) && c) || '';
      push();
      const file = at(/file|where|location|path/);
      cur = {
        severity: sev,
        title: stripMd(title).slice(0, 160),
        file: file ? stripMd(file) : fileIn(line),
        detail: stripMd(at(/fix|remed|risk|impact/)),
        status: statusIn(at(/status|state/)),
      };
      push();
      continue;
    }
    header = null;
    const b = /^(\s*)(?:[-*+]|\d+[.)])\s+(.*)$/.exec(line);
    if (b) {
      const nested = b[1]!.length >= 2;
      const own = /^\**(critical|high|medium|low)\**\s*[:\-–—·]/i.exec(b[2]!);
      if (own) {
        start(own[1]!.toLowerCase() as Severity, b[2]!);
        continue;
      }
      if (section && !nested) {
        start(section, b[2]!);
        continue;
      }
      if (cur) (cur as Finding).detail += `\n${stripMd(b[2]!)}`;
      continue;
    }
    if (cur && line.trim()) (cur as Finding).detail += `\n${stripMd(line)}`;
  }
  push();
  return out;
}

/** gitleaks' JSON report: one entry per leaked secret (values are redacted: `--redact`). */
export function parseGitleaks(json: string): { rule: string; file: string; line: number | null }[] {
  try {
    const arr = JSON.parse(json) as unknown;
    if (!Array.isArray(arr)) return [];
    return arr.map((x: Record<string, unknown>) => ({
      rule: String(x.RuleID ?? x.Description ?? 'secret'),
      file: String(x.File ?? ''),
      line: typeof x.StartLine === 'number' ? x.StartLine : null,
    }));
  } catch {
    return [];
  }
}

/** osv-scanner's table output: one row per vulnerability (OSV id, CVSS, ecosystem, package, version, source). */
export function parseOsv(
  text: string,
): { id: string; pkg: string; version: string; ecosystem: string; score: string }[] {
  const out: { id: string; pkg: string; version: string; ecosystem: string; score: string }[] = [];
  const seen = new Set<string>();
  for (const line of text.split('\n')) {
    if (!/^\s*\|/.test(line)) continue;
    const c = line
      .split('|')
      .slice(1, -1)
      .map((x) => x.trim());
    const id =
      /([A-Z]+-[\w-]+)\s*$/.exec(c[0] ?? '')?.[1] ?? /osv\.dev\/(?:vulnerability\/)?([\w-]+)/.exec(c[0] ?? '')?.[1];
    if (!id || /^OSV/i.test(c[0] ?? '') || !c[3]) continue;
    const key = `${id}:${c[3]}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ id, score: c[1] ?? '', ecosystem: c[2] ?? '', pkg: c[3] ?? '', version: c[4] ?? '' });
  }
  return out;
}

const readText = (p: string): string | null => {
  try {
    return statSync(p).isFile() ? readFileSync(p, 'utf8') : null;
  } catch {
    return null;
  }
};
const frontMatter = (md: string): Record<string, string> => {
  const m = /^---\n([\s\S]*?)\n---/.exec(md);
  const out: Record<string, string> = {};
  for (const l of m?.[1]?.split('\n') ?? []) {
    const kv = /^([\w-]+):\s*(.*)$/.exec(l);
    if (kv) out[kv[1]!] = kv[2]!.replace(/^["']|["']$/g, '');
  }
  return out;
};

export interface SecurityReport {
  doc: { path: string; exists: boolean; status: string | null; findings: Finding[] };
  secrets: {
    log: string;
    ran: boolean;
    skipped: string | null;
    leaks: { rule: string; file: string; line: number | null }[];
  };
  deps: { log: string; ran: boolean; skipped: string | null; vulns: ReturnType<typeof parseOsv> };
  bugs: { path: string; title: string; severity: string | null; status: string; module: string | null }[];
}

/** Everything the security steps left in an app folder: the review doc, scan logs and security bug files. */
export function securityReport(appPath: string): SecurityReport {
  const docRel = 'docs/09-security.md';
  const md = readText(join(appPath, docRel));
  const fm = md ? frontMatter(md) : {};
  const skippedIn = (log: string | null) => /^skipped: (.*)$/m.exec(log ?? '')?.[1] ?? null;
  const secretsLog = readText(join(appPath, '.shipwright/logs/scan_secrets.log'));
  const depsLog = readText(join(appPath, '.shipwright/logs/scan_deps.log'));
  const leaks = parseGitleaks(readText(join(appPath, '.shipwright/logs/gitleaks.json')) ?? '[]');
  const bugsDir = join(appPath, 'docs/08-bugs');
  const bugs: SecurityReport['bugs'] = [];
  try {
    for (const f of readdirSync(bugsDir).sort()) {
      if (!f.endsWith('.md')) continue;
      const text = readText(join(bugsDir, f));
      if (!text) continue;
      const b = frontMatter(text);
      if (!/security/i.test(f) && !/security/i.test(b.owner ?? '') && !/security/i.test(b.found_by ?? '')) continue;
      bugs.push({
        path: `docs/08-bugs/${f}`,
        title: /^#\s+(.*)$/m.exec(text)?.[1]?.trim() ?? f.replace(/\.md$/, ''),
        severity: b.severity ?? null,
        status: b.status ?? 'open',
        module: b.module ?? null,
      });
    }
  } catch {
    /* no bugs folder yet */
  }
  const findings = md ? parseSecurityDoc(md) : [];
  // A finding whose file a bug file names takes that bug's status.
  for (const f of findings)
    if (!f.status) {
      const b = bugs.find((x) => (f.file && x.title.includes(f.file)) || x.title === f.title);
      if (b) f.status = /fix|done|closed|merged/i.test(b.status) ? 'fixed' : 'open';
    }
  return {
    doc: { path: docRel, exists: !!md, status: fm.status ?? null, findings },
    secrets: {
      log: '.shipwright/logs/scan_secrets.log',
      ran: !!secretsLog && !skippedIn(secretsLog),
      skipped: skippedIn(secretsLog),
      leaks,
    },
    deps: {
      log: '.shipwright/logs/scan_deps.log',
      ran: !!depsLog && !skippedIn(depsLog),
      skipped: skippedIn(depsLog),
      vulns: parseOsv(depsLog ?? ''),
    },
    bugs,
  };
}

// ---------------------------------------------------------------- asset studio (28)

export type AssetKind = 'app-icon' | 'splash' | 'store' | 'design' | 'icon' | 'image';
export interface Asset {
  path: string;
  kind: AssetKind;
  bytes: number;
  width: number | null;
  height: number | null;
  /** data: URL for small files (≤ 200 kB), else null. */
  thumb: string | null;
}

const IMAGE_EXT: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.svg': 'image/svg+xml',
};
const SKIP_DIRS = new Set([
  'node_modules',
  '.git',
  '.dart_tool',
  'build',
  'dist',
  'out',
  'Pods',
  '.gradle',
  '.expo',
  '.next',
  '.idea',
  '.symlinks',
  'ephemeral',
  'worktrees',
  'coverage',
  '.codegraph',
]);

export function assetKind(rel: string): AssetKind {
  const p = rel.toLowerCase();
  if (
    /(^|\/)(mipmap-[\w-]+|appiconset)\//.test(p) ||
    /(ic_launcher|app[-_]?icon|favicon|adaptive[-_]icon|(^|\/)icon\.(png|jpe?g|webp))/.test(p)
  )
    return 'app-icon';
  if (/(splash|launchimage|launch_background|launchscreen)/.test(p)) return 'splash';
  if (/(^|\/)(fastlane|store|screenshots|metadata)\//.test(p) || /feature[-_]?graphic/.test(p)) return 'store';
  if (p.startsWith('docs/06-design/') || p.startsWith('docs/')) return 'design';
  if (p.endsWith('.svg') || /(^|\/)icons?\//.test(p)) return 'icon';
  return 'image';
}

/** Width and height from a PNG, GIF or SVG header (others: null). */
export function imageSize(buf: Buffer, ext: string): { width: number | null; height: number | null } {
  if (ext === '.png' && buf.length >= 24 && buf.toString('ascii', 12, 16) === 'IHDR')
    return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
  if (ext === '.gif' && buf.length >= 10) return { width: buf.readUInt16LE(6), height: buf.readUInt16LE(8) };
  if (ext === '.svg') {
    const head = buf.toString('utf8', 0, Math.min(buf.length, 2000));
    const w = /\bwidth="([\d.]+)(?:px)?"/.exec(head)?.[1];
    const h = /\bheight="([\d.]+)(?:px)?"/.exec(head)?.[1];
    const vb = /viewBox="[\d.-]+\s+[\d.-]+\s+([\d.]+)\s+([\d.]+)"/.exec(head);
    return {
      width: w ? Math.round(Number(w)) : vb ? Math.round(Number(vb[1])) : null,
      height: h ? Math.round(Number(h)) : vb ? Math.round(Number(vb[2])) : null,
    };
  }
  return { width: null, height: null };
}

const THUMB_MAX = 200_000;

/** Images in an app folder (build output, dependencies and worktrees skipped), at most `limit`. */
export function listAssets(
  appPath: string,
  limit = 400,
): { assets: Asset[]; truncated: boolean; designFile: string | null; licenses: string | null } {
  const assets: Asset[] = [];
  let truncated = false;
  const walk = (dir: string, depth: number) => {
    if (depth > 9 || truncated) return;
    let entries: Dirent[];
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries.sort((a, b) => a.name.localeCompare(b.name))) {
      if (truncated) return;
      const abs = join(dir, e.name);
      if (e.isDirectory()) {
        if (SKIP_DIRS.has(e.name) || (e.name.startsWith('.') && e.name !== '.shipwright')) continue;
        if (e.name === '.shipwright') continue;
        walk(abs, depth + 1);
        continue;
      }
      const ext = extname(e.name).toLowerCase();
      const mime = IMAGE_EXT[ext];
      if (!e.isFile() || !mime) continue;
      if (assets.length >= limit) {
        truncated = true;
        return;
      }
      const rel = relative(appPath, abs).split(sep).join('/');
      let bytes = 0;
      let buf: Buffer | null = null;
      try {
        bytes = statSync(abs).size;
        buf = bytes <= THUMB_MAX ? readFileSync(abs) : readHead(abs, 64);
      } catch {
        continue;
      }
      const size = imageSize(buf, ext);
      assets.push({
        path: rel,
        kind: assetKind(rel),
        bytes,
        ...size,
        thumb: bytes <= THUMB_MAX ? `data:${mime};base64,${buf.toString('base64')}` : null,
      });
    }
  };
  walk(appPath, 0);
  const pen = ['docs/06-design/app.pen', 'docs/06-design/design.pen'].find((p) => existsSync(join(appPath, p))) ?? null;
  const lic = ['assets/LICENSES.md', 'app/assets/LICENSES.md', 'docs/06-design/LICENSES.md'].find((p) =>
    existsSync(join(appPath, p)),
  );
  return { assets, truncated, designFile: pen, licenses: lic ?? null };
}

function readHead(abs: string, n: number): Buffer {
  const fd = openSync(abs, 'r');
  try {
    const b = Buffer.alloc(n);
    return b.subarray(0, readSync(fd, b, 0, n, 0));
  } finally {
    closeSync(fd);
  }
}

// ---------------------------------------------------------------- device lab (31)

export interface DeviceRunRow {
  ac: string;
  steps: string;
  result: 'pass' | 'fail' | 'blocked' | 'other';
  evidence: string;
}

/** The device QA's docs/07-tests/device-run.md table: AC id | Steps | Result | Evidence. */
export function parseDeviceRun(md: string): DeviceRunRow[] {
  const out: DeviceRunRow[] = [];
  let header: string[] | null = null;
  for (const line of md.split('\n')) {
    if (!/^\s*\|/.test(line)) {
      header = null;
      continue;
    }
    const cells = line
      .split('|')
      .slice(1, -1)
      .map((c) => stripMd(c));
    if (cells.every((c) => /^:?-{2,}:?$/.test(c))) continue;
    if (!header) {
      header = cells.map((c) => c.toLowerCase());
      continue;
    }
    const at = (k: RegExp, d: number) => {
      const i = header?.findIndex((c) => k.test(c)) ?? -1;
      return cells[i >= 0 ? i : d] ?? '';
    };
    const r = at(/result|status/, 2).toLowerCase();
    out.push({
      ac: at(/\bac\b|id|criteri/, 0),
      steps: at(/step|case|what/, 1),
      result: /pass|ok|✅/.test(r) ? 'pass' : /fail|❌/.test(r) ? 'fail' : /block|skip/.test(r) ? 'blocked' : 'other',
      evidence: at(/evidence|screenshot|proof/, 3),
    });
  }
  return out;
}
