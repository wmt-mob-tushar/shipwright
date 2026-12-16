import type { inferRouterOutputs } from '@trpc/server';
import type { AppRouter } from '../../../lib/trpc';

export type View = inferRouterOutputs<AppRouter>['pipeline']['view'];
export type Phase = View['phases'][number];
export type Step = Phase['steps'][number];
export type PhaseId = Phase['id'];

/** docs/02-research/verdict.json, written by the reconcile agent: every field may be missing. */
export type Verdict = {
  score?: number;
  verdict?: 'go' | 'narrow' | 'no-go';
  summary?: string;
  claimsChecked?: { claim?: string; status?: string }[];
} | null;

/** docs/07-tests/testability.json, written by the QA lead. */
export type Testability = { checked?: number; testable?: number; sentBack?: unknown[] } | null;

export const LIVE = ['queued', 'starting', 'running', 'pausing'];
export const CURRENT = ['running', 'blocked', 'gate', 'rejected'];

/** Station and rail colour per phase, as in the design (Research amber, Plan and Design blue, Build red). */
export const PHASE_BG: Record<string, string> = {
  P0: 'bg-ink',
  P2: 'bg-research',
  P3: 'bg-plan',
  P4: 'bg-plan',
  P5: 'bg-dev',
  P6: 'bg-ship',
  P7: 'bg-ship',
};
export const PHASE_BORDER: Record<string, string> = {
  P0: 'border-ink',
  P2: 'border-research',
  P3: 'border-plan',
  P4: 'border-plan',
  P5: 'border-dev',
  P6: 'border-ship',
  P7: 'border-ship',
};
export const PHASE_TONE: Record<string, 'neutral' | 'research' | 'plan' | 'dev'> = {
  P0: 'neutral',
  P2: 'research',
  P3: 'plan',
  P4: 'plan',
  P5: 'dev',
  P6: 'neutral',
  P7: 'neutral',
};

/** What each phase does, for phases that have not run yet. */
export const PHASE_NOTE: Record<string, string> = {
  P0: 'Your idea, the stack and the references to study',
  P2: 'Two analysts research on their own, then a third reconciles them into a verdict',
  P3: 'The PM writes the PRD, the architect splits it into modules, QA checks every criterion is testable',
  P4: 'Screens with empty, loading, error and offline states, and the design tokens',
  P5: 'Foundation first, then the modules in order, each with its tests',
  P6: 'Full test suite, release builds and tester notes; Firebase App Distribution sends it at G6',
  P7: 'Store guidelines pre-check, privacy label drafts, listing and ASO; submission needs Store connect',
};

export const MOBILE: Record<string, string> = { flutter: 'Flutter', 'react-native': 'React Native', native: 'Native' };
export const BACKEND: Record<string, string> = {
  node: 'Node.js',
  supabase: 'Supabase',
  firebase: 'Firebase',
  laravel: 'Laravel',
  python: 'Python',
  existing: 'Existing backend',
};
export const WEB: Record<string, string> = { nextjs: 'Next.js', react: 'React' };

/** 1_900_000 → "1.9M", 820_000 → "820k". */
export const tok = (n: number) =>
  n >= 1_000_000 ? `${(n / 1_000_000).toFixed(1)}M` : n >= 1000 ? `${Math.round(n / 1000)}k` : `${n}`;

/** 41 → "41 min", 130 → "2h 10m". */
export const mins = (m: number) => (m < 60 ? `${m} min` : `${Math.floor(m / 60)}h ${String(m % 60).padStart(2, '0')}m`);

/** "29 Nov". */
export const day = (iso: string | null | undefined) =>
  iso ? new Date(iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' }) : '';

/** "29 Nov, 14:05". */
export const dayTime = (iso: string) =>
  `${day(iso)}, ${new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false })}`;

/** Minutes a session has run: to now while live, else to its last event. */
export const elapsed = (s: { state: string; startedAt: string; lastEventAt: string }, now: number) =>
  Math.max(
    0,
    Math.round(((LIVE.includes(s.state) ? now : Date.parse(s.lastEventAt)) - Date.parse(s.startedAt)) / 60_000),
  );

/** Anything that changes on its own: a running phase or a live step session. */
export const busy = (v: View) =>
  v.phases.some((p) => p.status === 'running' || p.steps.some((s) => s.session && LIVE.includes(s.session.state)));

/** "P2 Research · Analyst A" → "Analyst A"; "P3 Plan · PRD (attempt 2)" → "PRD (attempt 2)". */
export const shortTask = (task: string) => {
  const t = task.replace(/^P\d\s+/, '');
  const i = t.lastIndexOf(' · ');
  return i >= 0 ? t.slice(i + 3) : t;
};

export type Lane = Phase['lanes'][number];
export type StartPhase = 'P2' | 'P3' | 'P4' | 'P5' | 'P6' | 'P7';
export const STARTABLE: string[] = ['P2', 'P3', 'P4', 'P5', 'P6', 'P7'];
export const PHASE_VERB: Record<string, string> = {
  P2: 'Research',
  P3: 'Plan',
  P4: 'Design',
  P5: 'Build',
  P6: 'Release',
  P7: 'Store',
};

/** Strikes 1 and 2 re-run the developer, strike 3 hands the module to the debugger (engine MAX_STRIKES). */
export const MAX_STRIKES = 3;

/** A step's state as a lane chip shows it. */
export type StageState = 'pending' | 'waiting' | 'running' | 'done' | 'skipped' | 'failed' | 'blocked';

const BAD_SESSION = ['failed', 'stopped'];

/**
 * Agent steps follow their session; script and merge steps their run. A merged module is done throughout (its
 * worktree is gone). Scanner findings (`scan:*` that "failed") are input for the security review, so they count as
 * done. A blocked module shows `blocked` on the step that stopped it.
 */
export function stepState(s: Step, merged = false): StageState {
  if (merged) return 'done';
  let st: StageState;
  if (s.kind === 'agent' || (s.kind === 'merge' && s.session && s.run?.status === 'running')) {
    const ses = s.session;
    if (ses && LIVE.includes(ses.state)) st = 'running';
    else if (ses?.state === 'ended') st = s.kind === 'merge' ? 'running' : 'done';
    else if (ses && BAD_SESSION.includes(ses.state)) st = 'failed';
    else if (ses)
      st = 'waiting'; // paused, waiting for an account, interrupted (resumes by itself)
    else st = s.run?.status === 'waiting' ? 'waiting' : 'pending';
  } else {
    const r = s.run?.status;
    st =
      r === 'running'
        ? 'running'
        : r === 'passed' || r === 'done'
          ? 'done'
          : r === 'skipped'
            ? 'skipped'
            : r === 'failed'
              ? s.id.startsWith('scan:')
                ? 'done'
                : 'failed'
              : r === 'waiting'
                ? 'waiting'
                : 'pending';
  }
  if (s.blocked && (st === 'failed' || st === 'waiting')) return 'blocked';
  return st;
}

/** Done for what comes after it: passed, skipped or merged. */
export const settled = (st: StageState) => st === 'done' || st === 'skipped';

/** Script result in words: "passed", "skipped · flutter not installed", "3 findings". */
export function runText(s: Step): string | null {
  const r = s.run;
  if (!r) return null;
  if (r.status === 'failed' && s.id.startsWith('scan:')) return 'findings for the security review';
  if (r.status === 'skipped') return r.reason ? `skipped · ${r.reason}` : 'skipped';
  if (r.status === 'failed') return r.reason ? `failed · ${r.reason}` : 'failed';
  if (r.status === 'passed') return 'passed';
  if (r.status === 'waiting') return r.reason ? `waiting · ${r.reason}` : 'waiting';
  return r.status;
}

/** Module ids in the order the engine builds them, from the P5 developer steps. */
export const modulesOf = (p: Phase) =>
  p.steps.filter((s) => s.id.startsWith('dev:') && s.module).map((s) => s.module as string);

/** Modules a lane waits for: its developer's `merge:<m>` predecessors. */
export const dependsOf = (p: Phase, m: string) =>
  (p.steps.find((s) => s.id === `dev:${m}`)?.after ?? [])
    .filter((a) => a.startsWith('merge:'))
    .map((a) => a.slice('merge:'.length));

/** Open bugs: docs/08-bugs/*.md whose front matter status isn't fixed, closed or done (as the engine reads them). */
export const isOpenBug = (f: { path: string; dir: boolean; status: string | null }) =>
  !f.dir &&
  /^docs\/08-bugs\/[^/]+\.md$/i.test(f.path) &&
  !/\/readme\.md$/i.test(f.path) &&
  !/^(fixed|closed|done|resolved|wontfix|won't fix)$/i.test((f.status ?? '').trim());

const cells = (line: string) =>
  line
    .trim()
    .replace(/^\||\|$/g, '')
    .split('|')
    .map((c) => c.trim());

/** Pass / fail / blocked rows in docs/07-tests/device-run.md (table AC id | Steps | Result | Evidence). */
export function deviceRunCounts(text: string): { pass: number; fail: number; blocked: number } | null {
  const out = { pass: 0, fail: 0, blocked: 0 };
  let col = -1;
  for (const line of text.split('\n')) {
    if (!line.trim().startsWith('|') || /^\|?[\s:|-]+\|?$/.test(line.trim())) continue;
    const row = cells(line);
    const head = row.findIndex((c) => /^result$/i.test(c));
    if (head >= 0) {
      col = head;
      continue;
    }
    const pick = col >= 0 ? [row[col] ?? ''] : row;
    for (const c of pick.map((x) => x.toLowerCase().replace(/[*_`]/g, ''))) {
      if (/^(pass|passed|ok)\b/.test(c)) out.pass++;
      else if (/^(fail|failed)\b/.test(c)) out.fail++;
      else if (/^blocked\b/.test(c)) out.blocked++;
      else continue;
      break;
    }
  }
  return out.pass + out.fail + out.blocked ? out : null;
}

/** Findings by severity in docs/09-security.md: table rows with a severity cell, else items under High/Medium/Low. */
export function securityCounts(text: string): { high: number; medium: number; low: number } | null {
  const out = { high: 0, medium: 0, low: 0 };
  const sev = (c: string) => /^(high|medium|low)$/i.exec(c.replace(/[*_`]/g, '').trim())?.[1]?.toLowerCase();
  let table = false;
  for (const line of text.split('\n'))
    if (line.trim().startsWith('|')) {
      const s = cells(line).map(sev).find(Boolean) as keyof typeof out | undefined;
      if (s) {
        out[s]++;
        table = true;
      }
    }
  if (!table) {
    // Per severity section: ### sub-headings are findings; without them, top-level list items are.
    const subs = { high: 0, medium: 0, low: 0 };
    const items = { high: 0, medium: 0, low: 0 };
    let cur: keyof typeof out | null = null;
    for (const line of text.split('\n')) {
      const h = /^(#{1,6})\s+(.*)$/.exec(line);
      if (h) {
        const s = /^(high|medium|low)\b/i.exec(h[2]?.trim() ?? '')?.[1]?.toLowerCase() as keyof typeof out | undefined;
        if (s) cur = s;
        else if (cur && (h[1]?.length ?? 0) >= 3) subs[cur]++;
        else cur = null;
        continue;
      }
      if (cur && /^([-*]|\d+\.)\s+\S/.test(line)) items[cur]++;
    }
    for (const k of ['high', 'medium', 'low'] as const) out[k] = subs[k] || items[k];
  }
  return out.high + out.medium + out.low ? out : null;
}
