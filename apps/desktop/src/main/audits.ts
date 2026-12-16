/**
 * Each phase's audit verdict, read from the files its audit step leaves (no tokens): Research → the reconcile
 * verdict, Plan → the tech lead's consistency audit, Design → the QA design review, Build → the module code reviews and
 * the security review, Release → the release audit script, Store → the guideline pre-check and the ASO/SEO audit
 * script. The owners come from PHASE_AUDITS in @shipwright/shared; the Pipeline shows one chip per audit.
 *
 * The two script audits (release, ASO) are pure checks over the drafts and the build output; they write their
 * result next to what they checked so the gate screen and later runs can read it.
 */
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { type AuditPhase, crewProfile, PHASE_AUDITS } from '@shipwright/shared';

export type AuditVerdict = 'pass' | 'warn' | 'fail' | 'pending';

export interface AuditResult {
  id: string;
  phase: AuditPhase;
  role: string;
  label: string;
  /** The owner's squad and mascot, for the chip's tooltip. */
  squad: string;
  mascot: string;
  verdict: AuditVerdict;
  summary: string;
  /** The file the verdict comes from, relative to the app. */
  file: string | null;
}

const readJson = (path: string): Record<string, unknown> | null => {
  try {
    return existsSync(path) ? (JSON.parse(readFileSync(path, 'utf8')) as Record<string, unknown>) : null;
  } catch {
    return null;
  }
};
const readText = (path: string): string | null => {
  try {
    return existsSync(path) ? readFileSync(path, 'utf8') : null;
  } catch {
    return null;
  }
};
const arr = (x: unknown): Record<string, unknown>[] => (Array.isArray(x) ? (x as Record<string, unknown>[]) : []);
const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? '' : 's'}`;

/** Front matter `status` of a bug file. */
const bugOpen = (text: string) => !/^status:\s*(fixed|closed|wontfix)/im.test(text);

function market(app: string): Omit<AuditResult, 'id' | 'phase' | 'role' | 'label' | 'squad' | 'mascot'> {
  const file = 'docs/02-research/verdict.json';
  const j = readJson(join(app, file));
  if (!j) return { verdict: 'pending', summary: 'Waiting for the reconcile verdict', file: null };
  const v = String(j.verdict ?? '').toLowerCase();
  const claims = arr(j.claimsChecked);
  const contradicted = claims.filter((c) => c.status === 'contradicted').length;
  const verdict: AuditVerdict = v === 'go' ? 'pass' : v === 'narrow' ? 'warn' : v ? 'fail' : 'pending';
  return {
    verdict: contradicted && verdict === 'pass' ? 'warn' : verdict,
    summary: `${v || 'no verdict'}${typeof j.score === 'number' ? ` · ${j.score}/10` : ''} · ${plural(arr(j.competitors).length, 'competitor')} · ${plural(claims.length, 'claim')} checked${contradicted ? `, ${contradicted} contradicted` : ''}`,
    file,
  };
}

export interface ConsistencyIssue {
  role: string;
  severity: 'blocking' | 'minor';
  issue: string;
  fix: string;
}

/** The tech lead's consistency audit (docs/04-architecture/consistency.json). */
export function readConsistency(app: string): { verdict: 'pass' | 'changes'; issues: ConsistencyIssue[] } | null {
  const j = readJson(join(app, CONSISTENCY_JSON));
  if (!j) return null;
  const issues = arr(j.issues).map((i) => ({
    role: String(i.role ?? i.owner ?? ''),
    severity: (String(i.severity ?? '').toLowerCase() === 'blocking'
      ? 'blocking'
      : 'minor') as ConsistencyIssue['severity'],
    issue: String(i.issue ?? ''),
    fix: String(i.fix ?? ''),
  }));
  const blocking = issues.some((i) => i.severity === 'blocking');
  return { verdict: String(j.verdict).toLowerCase() === 'changes' || blocking ? 'changes' : 'pass', issues };
}

export const SYSTEM_DESIGN_MD = 'docs/04-architecture/system-design.md';
export const CONSISTENCY_JSON = 'docs/04-architecture/consistency.json';
export const INTERFACES_MD = 'docs/04-architecture/interfaces.md';
export const RELEASE_AUDIT_JSON = 'docs/09-releases/audit.json';
export const ASO_AUDIT_JSON = 'docs/10-marketing/aso-audit.json';

function consistency(app: string) {
  const c = readConsistency(app);
  if (!c) return { verdict: 'pending' as const, summary: 'Waiting for the tech lead', file: null };
  const blocking = c.issues.filter((i) => i.severity === 'blocking').length;
  return {
    verdict: (blocking ? 'fail' : c.issues.length ? 'warn' : 'pass') as AuditVerdict,
    summary: c.issues.length
      ? `${plural(blocking, 'blocking issue')}, ${plural(c.issues.length - blocking, 'minor issue')}`
      : 'PRD, architecture, database and threat model agree',
    file: CONSISTENCY_JSON,
  };
}

function design(app: string) {
  const file = 'docs/06-design/review.md';
  const t = readText(join(app, file));
  if (t === null) return { verdict: 'pending' as const, summary: 'Waiting for the design review', file: null };
  const said = t.match(/verdict:\s*(pass|changes)/i)?.[1]?.toLowerCase();
  const needsWork = (t.match(/needs work/gi) ?? []).length;
  const high = (t.match(/\|\s*high\s*\|/gi) ?? []).length;
  const verdict: AuditVerdict =
    said === 'changes' || high ? 'fail' : said === 'pass' ? 'pass' : needsWork ? 'warn' : 'pass';
  return {
    verdict,
    summary:
      high || needsWork
        ? `${plural(high, 'high issue')} · ${plural(needsWork, 'module')} needs work`
        : 'Every module ready',
    file,
  };
}

function code(app: string) {
  const dir = join(app, 'docs', '08-reviews');
  let files: string[] = [];
  try {
    files = readdirSync(dir).filter((f) => f.endsWith('.json') && !f.includes('.lead'));
  } catch {
    /* no reviews yet */
  }
  if (!files.length) return { verdict: 'pending' as const, summary: 'No module reviewed yet', file: null };
  const changes = files.filter((f) => String(readJson(join(dir, f))?.verdict).toLowerCase() === 'changes');
  return {
    verdict: (changes.length ? 'warn' : 'pass') as AuditVerdict,
    summary: changes.length
      ? `${plural(changes.length, 'module')} with changes asked: ${changes.map((f) => f.replace(/\.json$/, '')).join(', ')}`
      : `${plural(files.length, 'module')} passed review`,
    file: 'docs/08-reviews/',
  };
}

function security(app: string) {
  const file = 'docs/09-security.md';
  const t = readText(join(app, file));
  const bugs = join(app, 'docs', '08-bugs');
  let open = 0;
  try {
    for (const f of readdirSync(bugs))
      if (f.includes('-security-') && bugOpen(readFileSync(join(bugs, f), 'utf8'))) open += 1;
  } catch {
    /* no bugs folder */
  }
  if (t === null) return { verdict: 'pending' as const, summary: 'Waiting for the security review', file: null };
  return {
    verdict: (open ? 'fail' : 'pass') as AuditVerdict,
    summary: open ? `${plural(open, 'High finding')} still open` : 'No open High findings',
    file,
  };
}

function fromScript(app: string, file: string, waiting: string) {
  const j = readJson(join(app, file));
  if (!j) return { verdict: 'pending' as const, summary: waiting, file: null };
  const v = String(j.verdict);
  return {
    verdict: (['pass', 'warn', 'fail'].includes(v) ? v : 'pending') as AuditVerdict,
    summary: String(j.summary ?? ''),
    file,
  };
}

function storePrecheck(app: string) {
  const file = 'docs/11-store/precheck.json';
  const j = readJson(join(app, file));
  if (!j) return { verdict: 'pending' as const, summary: 'Waiting for the store pre-check', file: null };
  const checks = arr(j.checks);
  const fail = checks.filter((c) => c.result === 'fail').length;
  const warn = checks.filter((c) => c.result === 'warning').length;
  return {
    verdict: (fail ? 'fail' : warn ? 'warn' : 'pass') as AuditVerdict,
    summary: `${plural(checks.length, 'rule')} · ${fail} fail · ${warn} warning${warn === 1 ? '' : 's'}`,
    file,
  };
}

/** Every phase's audits for an app (all phases, or one). */
export function phaseAudits(appPath: string, phase?: AuditPhase): AuditResult[] {
  return PHASE_AUDITS.filter((a) => !phase || a.phase === phase).map((a) => {
    const r =
      a.id === 'market'
        ? market(appPath)
        : a.id === 'consistency'
          ? consistency(appPath)
          : a.id === 'design'
            ? design(appPath)
            : a.id === 'code'
              ? code(appPath)
              : a.id === 'security'
                ? security(appPath)
                : a.id === 'release'
                  ? fromScript(appPath, RELEASE_AUDIT_JSON, 'Runs after the release notes')
                  : a.id === 'store'
                    ? storePrecheck(appPath)
                    : fromScript(appPath, ASO_AUDIT_JSON, 'Runs after the listing');
    const p = crewProfile(a.role);
    return { ...a, squad: p.squad, mascot: p.mascot, ...r };
  });
}

// ---------------------------------------------------------------- the two zero-token audit scripts

export interface ScriptAudit {
  verdict: 'pass' | 'warn' | 'fail';
  summary: string;
  checks: { id: string; result: 'pass' | 'warn' | 'fail'; note: string }[];
}

const verdictOf = (checks: ScriptAudit['checks']): ScriptAudit['verdict'] =>
  checks.some((c) => c.result === 'fail') ? 'fail' : checks.some((c) => c.result === 'warn') ? 'warn' : 'pass';

/** Release audit (P6): notes and version in order, the artifact built, no open High bugs. Writes docs/09-releases/audit.json. */
export function releaseAudit(app: string, o: { artifact: string | null }): ScriptAudit {
  const checks: ScriptAudit['checks'] = [];
  const rel = readJson(join(app, 'docs/09-releases/release.json'));
  checks.push(
    rel && typeof rel.version === 'string' && rel.version
      ? { id: 'version', result: 'pass', note: `Version ${rel.version}${rel.previous ? ` after ${rel.previous}` : ''}` }
      : { id: 'version', result: 'fail', note: 'docs/09-releases/release.json has no version' },
  );
  if (rel?.previous && rel.previous === rel.version)
    checks.push({ id: 'bump', result: 'fail', note: `The version was not bumped (still ${rel.version})` });
  const notes = readText(join(app, 'docs/09-releases/notes.md'));
  checks.push(
    notes && /what to test/i.test(notes)
      ? { id: 'notes', result: 'pass', note: 'Tester notes have "What to test"' }
      : { id: 'notes', result: 'warn', note: 'Tester notes are missing or have no "What to test" section' },
  );
  if (o.artifact)
    checks.push(
      existsSync(join(app, o.artifact))
        ? { id: 'artifact', result: 'pass', note: `${o.artifact} is built` }
        : { id: 'artifact', result: 'warn', note: `${o.artifact} is missing: send to testers can't run` },
    );
  let high = 0;
  try {
    const bugs = join(app, 'docs', '08-bugs');
    for (const f of readdirSync(bugs)) {
      const t = readFileSync(join(bugs, f), 'utf8');
      if (bugOpen(t) && /^severity:\s*high/im.test(t)) high += 1;
    }
  } catch {
    /* no bugs */
  }
  checks.push(
    high
      ? { id: 'bugs', result: 'fail', note: `${plural(high, 'High bug')} still open in docs/08-bugs` }
      : { id: 'bugs', result: 'pass', note: 'No open High bugs' },
  );
  const verdict = verdictOf(checks);
  const bad = checks.filter((c) => c.result !== 'pass');
  const r: ScriptAudit = {
    verdict,
    summary: bad.length ? bad.map((c) => c.note).join(' · ') : 'Ready to send to testers',
    checks,
  };
  writeFileSync(
    join(app, RELEASE_AUDIT_JSON),
    `${JSON.stringify({ ...r, ranAt: new Date().toISOString() }, null, 2)}\n`,
  );
  return r;
}

const LIMITS: [string, string, number][] = [
  ['apple', 'name', 30],
  ['apple', 'subtitle', 30],
  ['apple', 'keywords', 100],
  ['apple', 'promoText', 170],
  ['google', 'title', 30],
  ['google', 'shortDescription', 80],
  ['google', 'fullDescription', 4000],
];

/** ASO / SEO audit (P7): store limits, keyword placement, sourced volumes. Writes docs/10-marketing/aso-audit.json. */
export function asoAudit(app: string): ScriptAudit {
  const checks: ScriptAudit['checks'] = [];
  const listing = readJson(join(app, 'docs/10-marketing/store-listing.json'));
  if (!listing) checks.push({ id: 'listing', result: 'fail', note: 'store-listing.json is missing or not JSON' });
  else
    for (const [store, field, max] of LIMITS) {
      const v = (listing[store] as Record<string, unknown> | undefined)?.[field];
      if (typeof v !== 'string' || !v.trim())
        checks.push({ id: `${store}.${field}`, result: 'warn', note: `${store} ${field} is empty` });
      else if (v.length > max)
        checks.push({
          id: `${store}.${field}`,
          result: 'fail',
          note: `${store} ${field} is ${v.length} > ${max} characters`,
        });
    }
  const kw = arr(readJson(join(app, 'docs/10-marketing/aso-keywords.json'))?.keywords);
  if (!kw.length) checks.push({ id: 'keywords', result: 'warn', note: 'No ASO keywords researched' });
  else {
    const unsourced = kw.filter((k) => typeof k.volume === 'number' && k.estimate !== true && k.estimate !== false);
    if (unsourced.length)
      checks.push({
        id: 'estimates',
        result: 'warn',
        note: `${plural(unsourced.length, 'volume')} not marked sourced or estimate`,
      });
    const top = kw.filter((k) => k.placedIn === 'Title' || k.placedIn === 'Subtitle');
    const titleText = listing
      ? `${(listing.apple as Record<string, string> | undefined)?.name ?? ''} ${(listing.apple as Record<string, string> | undefined)?.subtitle ?? ''} ${(listing.google as Record<string, string> | undefined)?.title ?? ''}`.toLowerCase()
      : '';
    const missing = top.filter((k) => !titleText.includes(String(k.keyword ?? '').toLowerCase()));
    if (!top.length)
      checks.push({ id: 'placement', result: 'warn', note: 'No keyword placed in the title or subtitle' });
    else if (missing.length)
      checks.push({
        id: 'placement',
        result: 'warn',
        note: `Placed in title/subtitle but not there: ${missing.map((k) => k.keyword).join(', ')}`,
      });
  }
  if (!checks.length) checks.push({ id: 'all', result: 'pass', note: 'Limits, placement and sources check out' });
  const verdict = verdictOf(checks);
  const bad = checks.filter((c) => c.result !== 'pass');
  const r: ScriptAudit = {
    verdict,
    summary: bad.length
      ? `${plural(bad.length, 'finding')}: ${bad[0]!.note}`
      : 'Limits, placement and sources check out',
    checks,
  };
  writeFileSync(join(app, ASO_AUDIT_JSON), `${JSON.stringify({ ...r, ranAt: new Date().toISOString() }, null, 2)}\n`);
  return r;
}
