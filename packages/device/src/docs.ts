/**
 * What device QA leaves in the app folder: bug files (docs/08-bugs), test cases (docs/07-tests/cases), saved flows
 * (docs/07-tests/flows), the device run table (docs/07-tests/device-run.md) and a run history for the Device lab
 * (.shipwright/device/runs.jsonl). Formats follow the pipeline's: front matter + Steps / Expected / Actual / Evidence.
 */
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { type Flow, type FlowResult, flowToYaml, parseFlow } from './flow';

export const FLOWS_DIR = 'docs/07-tests/flows';
export const CASES_DIR = 'docs/07-tests/cases';
export const BUGS_DIR = 'docs/08-bugs';
export const DEVICE_RUN = 'docs/07-tests/device-run.md';
export const RUNS_LOG = '.shipwright/device/runs.jsonl';
export const SHOTS_DIR = '.shipwright/device/shots';

export const slugify = (s: string, max = 48): string =>
  s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, max)
    .replace(/-$/, '') || 'item';

const oneLine = (s: string) => s.replace(/\s+/g, ' ').trim();
const fm = (o: Record<string, string | number | null | undefined>) =>
  `---\n${Object.entries(o)
    .filter(([, v]) => v !== null && v !== undefined && v !== '')
    .map(([k, v]) => `${k}: ${typeof v === 'string' && /[:#[\]{}]/.test(v) ? JSON.stringify(v) : v}`)
    .join('\n')}\n---\n`;

// ---------------------------------------------------------------- bugs

export interface BugInput {
  title: string;
  module?: string | null;
  severity: 'critical' | 'high' | 'medium' | 'low';
  ac?: string | null;
  category?: string | null;
  steps: string[];
  expected: string;
  actual: string;
  reproducibility?: 'always' | 'intermittent' | 'once' | null;
  device?: string | null;
  /** Paths relative to the app folder. */
  evidence?: string[];
  logs?: string[];
}

/** Writes docs/08-bugs/<module>-<slug>.md (never overwrites: adds -2, -3…). Returns its path, relative. */
export function writeBug(appDir: string, b: BugInput): string {
  const dir = join(appDir, BUGS_DIR);
  mkdirSync(dir, { recursive: true });
  const base = `${b.module ? `${slugify(b.module, 24)}-` : ''}${slugify(b.title, 40)}`;
  let name = `${base}.md`;
  for (let i = 2; existsSync(join(dir, name)); i++) name = `${base}-${i}.md`;
  const md = `${fm({
    status: 'open',
    module: b.module ?? null,
    severity: b.severity === 'critical' ? 'high' : b.severity,
    priority: b.severity === 'critical' ? 'critical' : null,
    ac: b.ac ?? null,
    category: b.category ?? null,
    reproducibility: b.reproducibility ?? null,
    device: b.device ?? null,
    owner: 'qa-device',
    found: new Date().toISOString().slice(0, 10),
  })}
# ${oneLine(b.title)}

## Steps
${b.steps.map((s, i) => `${i + 1}. ${oneLine(s)}`).join('\n')}

## Expected
${b.expected.trim()}

## Actual
${b.actual.trim()}

## Evidence
${[...(b.evidence ?? []).map((e) => `- ![${e}](${relative(dir, join(appDir, e))})`), ...(b.logs?.length ? ['', '```', ...b.logs, '```'] : [])].join('\n') || '- none captured'}
`;
  writeFileSync(join(dir, name), md);
  return `${BUGS_DIR}/${name}`;
}

/** Open bug files (front matter status not closed/fixed). */
export function openBugs(appDir: string): { file: string; title: string; severity: string; module: string | null }[] {
  const dir = join(appDir, BUGS_DIR);
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((f) => f.endsWith('.md'))
    .map((f) => {
      const t = readFileSync(join(dir, f), 'utf8');
      const get = (k: string) => new RegExp(`^${k}:\\s*"?([^"\\n]*)"?$`, 'm').exec(t)?.[1]?.trim() ?? null;
      return {
        file: `${BUGS_DIR}/${f}`,
        title: /^# (.+)$/m.exec(t)?.[1] ?? f,
        severity: get('severity') ?? 'medium',
        module: get('module'),
        status: get('status') ?? 'open',
      };
    })
    .filter((b) => !/^(closed|fixed|done|resolved|wontfix)$/i.test(b.status))
    .map(({ status: _s, ...b }) => b);
}

// ---------------------------------------------------------------- test cases

export interface TestCase {
  code?: string;
  title: string;
  module: string;
  ac?: string | null;
  type?: string | null;
  priority?: 'Critical' | 'High' | 'Medium' | 'Low' | null;
  preconditions?: string | null;
  testData?: string | null;
  steps: string[];
  expected: string;
}

const caseBlock = (c: TestCase & { code: string }) =>
  `## ${c.code} · ${oneLine(c.title)}
${[
  c.ac && `- AC: ${c.ac}`,
  c.type && `- Type: ${c.type}`,
  c.priority && `- Priority: ${c.priority}`,
  c.preconditions && `- Preconditions: ${oneLine(c.preconditions)}`,
  c.testData && `- Test data: ${oneLine(c.testData)}`,
]
  .filter(Boolean)
  .join('\n')}

Steps:
${c.steps.map((s, i) => `${i + 1}. ${oneLine(s)}`).join('\n')}

Expected: ${oneLine(c.expected)}
`;

/**
 * Saves cases into docs/07-tests/cases/<module>.md, one section per case. A case without a code gets the next
 * TC_<MODULE>_<NNN>; an existing code is replaced in place. Returns the codes.
 */
export function saveTestCases(appDir: string, cases: TestCase[], owner = 'qa-flow'): string[] {
  const codes: string[] = [];
  const byModule = new Map<string, TestCase[]>();
  for (const c of cases) byModule.set(slugify(c.module, 32), [...(byModule.get(slugify(c.module, 32)) ?? []), c]);
  for (const [mod, list] of byModule) {
    const dir = join(appDir, CASES_DIR);
    mkdirSync(dir, { recursive: true });
    const file = join(dir, `${mod}.md`);
    const text = existsSync(file) ? readFileSync(file, 'utf8') : '';
    const sections = new Map<string, string>();
    for (const m of text.matchAll(/^## (TC_[\w]+) · [\s\S]*?(?=^## TC_|(?![\s\S]))/gm))
      sections.set(m[1] as string, m[0].trimEnd());
    const prefix = `TC_${mod.toUpperCase().replace(/-/g, '_')}_`;
    let next = Math.max(0, ...[...sections.keys()].map((k) => Number(k.slice(prefix.length)) || 0)) + 1;
    for (const c of list) {
      const code = c.code && /^TC_\w+$/.test(c.code) ? c.code : `${prefix}${String(next++).padStart(3, '0')}`;
      sections.set(code, caseBlock({ ...c, code }).trimEnd());
      codes.push(code);
    }
    const body = [...sections.entries()]
      .sort(([a], [b]) => a.localeCompare(b, undefined, { numeric: true }))
      .map(([, s]) => s)
      .join('\n\n');
    writeFileSync(
      file,
      `${fm({ status: 'done', owner, module: list[0]?.module ?? mod })}\n# Test cases · ${list[0]?.module ?? mod}\n\n${body}\n`,
    );
  }
  return codes;
}

// ---------------------------------------------------------------- flows

export interface SavedFlow {
  file: string;
  flow: Flow | null;
  error: string | null;
}

/** Every flow file under docs/07-tests/flows (parse errors are reported, not thrown). */
export function readFlows(appDir: string): SavedFlow[] {
  const dir = join(appDir, FLOWS_DIR);
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((f) => /\.(ya?ml|json)$/i.test(f) && !f.startsWith('.'))
    .sort()
    .map((f) => {
      const rel = `${FLOWS_DIR}/${f}`;
      try {
        return { file: rel, flow: parseFlow(readFileSync(join(dir, f), 'utf8'), f.replace(/\.\w+$/, '')), error: null };
      } catch (e) {
        return { file: rel, flow: null, error: (e as Error).message };
      }
    });
}

/** Writes a flow as YAML; returns the relative path. */
export function saveFlow(appDir: string, flow: Flow, name?: string): string {
  const dir = join(appDir, FLOWS_DIR);
  mkdirSync(dir, { recursive: true });
  const file = `${slugify(name ?? flow.ac[0] ?? flow.name, 60)}.yaml`;
  writeFileSync(join(dir, file), flowToYaml(flow));
  return `${FLOWS_DIR}/${file}`;
}

/** Acceptance criteria named in the module docs (AC-<module>-NN). */
export function acceptanceCriteria(appDir: string): string[] {
  const dir = join(appDir, 'docs', '05-modules');
  if (!existsSync(dir)) return [];
  const out = new Set<string>();
  for (const f of readdirSync(dir).filter((x) => x.endsWith('.md')))
    for (const m of readFileSync(join(dir, f), 'utf8').matchAll(/\bAC-[A-Za-z0-9][\w-]*?-\d+\b/g)) out.add(m[0]);
  return [...out].sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
}

// ---------------------------------------------------------------- run history

export interface RunRecord {
  at: string;
  source: 'pipeline' | 'lab' | 'agent';
  device: string;
  model: string | null;
  flows: {
    name: string;
    file: string | null;
    status: 'passed' | 'failed';
    failedAt: number | null;
    error: string | null;
    ac: string[];
    screenshot: string | null;
  }[];
  bugs: string[];
  ms: number;
}

export function recordRun(appDir: string, r: RunRecord): void {
  const file = join(appDir, RUNS_LOG);
  mkdirSync(join(file, '..'), { recursive: true });
  appendFileSync(file, `${JSON.stringify(r)}\n`);
}

export function readRuns(appDir: string, limit = 20): RunRecord[] {
  const file = join(appDir, RUNS_LOG);
  if (!existsSync(file)) return [];
  return readFileSync(file, 'utf8')
    .split('\n')
    .filter(Boolean)
    .slice(-limit)
    .flatMap((l) => {
      try {
        return [JSON.parse(l) as RunRecord];
      } catch {
        return [];
      }
    })
    .reverse();
}

export const toRunFlows = (results: FlowResult[]): RunRecord['flows'] =>
  results.map((r) => ({
    name: r.name,
    file: r.file,
    status: r.status,
    failedAt: r.failedAt,
    error: r.error,
    ac: r.ac,
    screenshot: r.screenshot,
  }));

/** docs/07-tests/device-run.md from flow results: AC id | Steps | Result | Evidence (the pipeline's table). */
export function writeDeviceRun(
  appDir: string,
  results: FlowResult[],
  device: string,
  uncovered: string[] = [],
): string {
  const rows: string[] = [];
  for (const r of results)
    for (const ac of r.ac.length ? r.ac : ['—'])
      rows.push(
        `| ${ac} | ${r.name} (${r.steps.length} steps${r.file ? `, ${r.file}` : ''}) | ${r.status === 'passed' ? 'pass' : `fail at step ${r.failedAt}: ${oneLine(r.error ?? '').replace(/\|/g, '/')}`} | ${r.screenshot ?? '—'} |`,
      );
  for (const ac of uncovered) rows.push(`| ${ac} | no saved flow yet | blocked | — |`);
  const md = `${fm({ status: 'done', owner: 'qa-device' })}
# Device run · ${device}

Saved flows run by Shipwright on ${new Date().toISOString().slice(0, 16).replace('T', ' ')} (no agent).

| AC id | Steps | Result | Evidence |
|---|---|---|---|
${rows.join('\n')}
`;
  mkdirSync(join(appDir, 'docs', '07-tests'), { recursive: true });
  writeFileSync(join(appDir, DEVICE_RUN), md);
  return DEVICE_RUN;
}
