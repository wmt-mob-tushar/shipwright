/**
 * Pure helpers for screen 12 (Recommended build plan): totals, the soon-phase role groups, the stack sentence
 * and the "Why Rivet picked these" bullets. Every figure comes from pipeline.view estimates, apps.plan,
 * routing.roles and routing.models; nothing here invents a number.
 */
import type { inferRouterOutputs } from '@trpc/server';
import type { AppRouter } from '../../../lib/trpc';

type Out = inferRouterOutputs<AppRouter>;
export type View = Out['pipeline']['view'];
export type Phase = View['phases'][number];
export type Step = Phase['steps'][number];
export type WokenRole = Out['apps']['plan']['woken'][number];
export type ModelInfo = Out['routing']['models'][number];
export type RoleConfig = Out['routing']['roles'][number];
export type AppStack = Out['library']['stack'];

/** A phase still to run in this plan: buildable now, not signed off and not skipped. */
export const toRun = (p: Phase) => !p.soon && p.steps.length > 0 && !['approved', 'skipped'].includes(p.status);

export interface Sum {
  claudeTokens: number;
  codexTokens: number;
  usd: number;
  codexSteps: number;
}

export function sumSteps(steps: Step[]): Sum {
  const s: Sum = { claudeTokens: 0, codexTokens: 0, usd: 0, codexSteps: 0 };
  for (const st of steps) {
    if (st.estimate.provider === 'codex') {
      s.codexTokens += st.estimate.freshTokens;
      s.codexSteps += 1;
    } else s.claudeTokens += st.estimate.freshTokens;
    s.usd += st.estimate.usd;
  }
  return s;
}

/** "$0", "$0.42", "$12.30", "$140". */
export const usd = (n: number) =>
  n === 0 ? '$0' : n < 0.01 ? '<$0.01' : n >= 100 ? `$${n.toFixed(0)}` : `$${n.toFixed(2)}`;

/** Roles woken for phases that are not built yet, grouped as the plan reads: design → P4, build and QA → P5. */
export function soonGroups(woken: WokenRole[], inSteps: Set<string>) {
  const rest = woken.filter((r) => !inSteps.has(r.role));
  return {
    P4: rest.filter((r) => r.team === 'design'),
    P5: rest.filter((r) => ['mobile', 'backend', 'qa'].includes(r.team)),
    P6: rest.filter((r) => r.team === 'devops'),
    P7: [] as WokenRole[],
    marketing: rest.filter((r) => r.team === 'marketing'),
  };
}

const MOBILE: Record<string, string> = {
  flutter: 'Flutter',
  'react-native': 'React Native',
  native: 'native iOS and Android',
};
const BACKEND: Record<string, string> = {
  node: 'Node.js',
  supabase: 'Supabase',
  firebase: 'Firebase',
  laravel: 'Laravel',
  python: 'Python',
  existing: 'your existing API',
};
const WEB: Record<string, string> = { nextjs: 'Next.js web', react: 'React web' };

export function stackText(stack: AppStack | undefined): string {
  if (!stack) return 'your intake';
  const parts: string[] = [];
  if (stack.mobile)
    parts.push(
      stack.mobile === 'flutter'
        ? `Flutter (${stack.flutterState === 'riverpod' ? 'Riverpod' : 'BLoC'})`
        : (MOBILE[stack.mobile] ?? stack.mobile),
    );
  if (stack.backend) parts.push(BACKEND[stack.backend] ?? stack.backend);
  if (stack.web) parts.push(WEB[stack.web] ?? stack.web);
  return parts.length ? parts.join(', ') : 'your intake';
}

const list = (xs: string[], max = 5) =>
  xs.length <= max ? xs.join(', ') : `${xs.slice(0, max).join(', ')} and ${xs.length - max} more`;
const pct = (a: number, b: number) => (b > 0 ? Math.round((a / b) * 100) : 0);

/** 3 or 4 bullets from the real role models. */
export function whyBullets(input: {
  woken: WokenRole[];
  models: ModelInfo[];
  roles: RoleConfig[];
  steps: Step[];
  discovery: boolean;
}): string[] {
  const { woken, models, roles, steps, discovery } = input;
  if (!woken.length || !models.length) return [];
  const m = (id: string) => models.find((x) => x.id === id);
  const out: string[] = [];

  // 1. The strongest model in use, who gets it, and its share of the steps that run now.
  const top = woken
    .map((r) => m(r.model))
    .reduce<ModelInfo | undefined>((a, b) => (b && (!a || b.tier > a.tier) ? b : a), undefined);
  if (top) {
    const who = woken.filter((r) => r.model === top.id);
    let line = `${top.label} is the strongest model in this plan and runs ${who.length} of ${woken.length} roles: ${list(who.map((r) => r.label))}.`;
    const claude = steps.filter((s) => s.estimate.provider === 'claude');
    const topSteps = claude.filter((s) => s.estimate.model === top.id);
    if (top.provider === 'claude' && topSteps.length && claude.length > topSteps.length) {
      const t = (xs: Step[]) => xs.reduce((n, s) => n + s.estimate.freshTokens, 0);
      const c = (xs: Step[]) => xs.reduce((n, s) => n + s.estimate.usd, 0);
      line += ` In the phases that run now that's about ${pct(t(topSteps), t(claude))}% of Claude tokens and ${pct(c(topSteps), c(claude))}% of the estimated cost.`;
    }
    out.push(line);

    // 2. The model doing most of the remaining Claude work.
    const counts = new Map<string, WokenRole[]>();
    for (const r of woken) {
      const info = m(r.model);
      if (!info || info.id === top.id || info.provider !== 'claude') continue;
      counts.set(info.id, [...(counts.get(info.id) ?? []), r]);
    }
    const main = [...counts.entries()].sort((a, b) => b[1].length - a[1].length)[0];
    if (main) {
      const info = m(main[0])!;
      out.push(
        `${info.label} runs ${main[1].length} ${main[1].length === 1 ? 'role' : 'roles'}: ${list(main[1].map((r) => r.label))}. It costs ${pct(info.price.input, top.price.input || info.price.input)}% of ${top.label} per input token.`,
      );
    }
  }

  // 3. What runs on Codex (plan quota).
  const codex = woken.filter((r) => m(r.model)?.provider === 'codex');
  out.push(
    codex.length
      ? `${codex.length} ${codex.length === 1 ? 'role runs' : 'roles run'} on Codex, on your ChatGPT plan quota, so they add no dollars here: ${list(
          codex.map((r) => `${r.label} (${m(r.model)?.label ?? r.model})`),
          4,
        )}.`
      : 'Nothing runs on Codex in this preset, so every role uses your Claude quota or API spend.',
  );

  // 4. Roles that must use a different provider from another role (Analyst B vs A, tests vs code).
  const pairs: string[] = [];
  for (const r of roles) {
    if (!r.mustDifferFrom) continue;
    const a = woken.find((x) => x.role === r.mustDifferFrom);
    const b = woken.find((x) => x.role === r.role);
    if (!a || !b) continue;
    const pa = m(a.model)?.provider;
    const pb = m(b.model)?.provider;
    const la = m(a.model)?.label ?? a.model;
    const lb = m(b.model)?.label ?? b.model;
    if (r.role === 'analyst-b')
      pairs.push(
        pa !== pb
          ? `Analyst A uses ${la} and Analyst B ${lb}: two providers research on their own, so one model's blind spots don't repeat in the verdict.`
          : `Analysts A and B both use ${pa === 'codex' ? 'Codex' : 'Claude'} (${la}, ${lb}); set one to the other provider in Customize roles for a truly independent second pass.`,
      );
    else if (pa !== pb) pairs.push(`${b.label} (${lb}) runs on a different provider from ${a.label} (${la}).`);
  }
  if (!discovery && !pairs.length) pairs.push('Discovery is off, so no analysts run; Plan starts from your intake.');
  if (pairs.length) out.push(pairs.slice(0, 2).join(' '));

  // Fill to 4 with a stronger model that is not used, if there is one.
  if (out.length < 4 && top) {
    const unused = models
      .filter((x) => x.provider === top.provider && x.tier > top.tier && !woken.some((r) => r.model === x.id))
      .sort((a, b) => b.tier - a.tier)[0];
    if (unused)
      out.push(
        `${unused.label} isn't used. At $${unused.price.input} / $${unused.price.output} per M tokens it costs ${(unused.price.input / (top.price.input || 1)).toFixed(0)}× ${top.label}; you can pick it for one role in Customize roles.`,
      );
  }
  return out.slice(0, 4);
}
