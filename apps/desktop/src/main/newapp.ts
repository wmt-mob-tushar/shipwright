/**
 * Screen 11 (New app · Intake): creates the app folder with its contract skeleton, so the vault, the context
 * packs and every agent start from the same files. Nothing runs until the user starts a session.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { AppStack } from '@shipwright/library';
import { identityArgs } from './worktrees';

export interface NewAppInput {
  name: string;
  idea: string;
  /** Reference products or links to study (one per line), e.g. a competitor's store page. */
  references: string;
  /** Market category (e.g. "habit tracker", "expense splitting"): shared research is reused per category. */
  category?: string;
  discovery: boolean;
  /** "Needs an admin panel?": auto lets the PM decide at P3 by the rule in ./admin. */
  admin?: 'auto' | 'yes' | 'no';
  stack: AppStack;
  /** For a Node backend: which database. */
  database: 'mongodb' | 'postgres' | null;
  platforms: { android: boolean; ios: boolean };
  parentDir: string;
  /** Sign-in methods the owner wants (empty: the PM decides). */
  signIn?: SignIn[];
  /** How the app makes money (left out: the PM decides from the research). */
  money?: Money;
  /** How the brand should feel; the naming agent and the designer read it. */
  brand?: { tone?: string; colors?: string };
}

export const SIGN_IN = ['guest', 'email', 'magic-link', 'google', 'apple', 'phone'] as const;
export type SignIn = (typeof SIGN_IN)[number];
export const MONEY = ['free', 'freemium-subscription', 'paid', 'one-time-unlock', 'ads'] as const;
export interface Money {
  model: (typeof MONEY)[number];
  monthly?: string;
  yearly?: string;
  trialDays?: number;
}

const SIGN_IN_TEXT: Record<SignIn, string> = {
  guest: 'no account (guest)',
  email: 'email and password',
  'magic-link': 'email magic link',
  google: 'Google',
  apple: 'Sign in with Apple',
  phone: 'phone number (OTP)',
};
const MONEY_TEXT: Record<Money['model'], string> = {
  free: 'Free, no payments',
  'freemium-subscription': 'Freemium with a subscription',
  paid: 'Paid up front',
  'one-time-unlock': 'Free with a one-time unlock',
  ads: 'Free with ads',
};

/** The intake's sign-in, money and brand lines (empty when the owner left them to the agents). */
export function intakeChoices(input: Pick<NewAppInput, 'signIn' | 'money' | 'brand'>): { front: string; body: string } {
  const front: string[] = [];
  const body: string[] = [];
  if (input.signIn?.length) {
    front.push(`sign_in: [${input.signIn.join(', ')}]`);
    body.push(`**Sign-in.** ${input.signIn.map((x) => SIGN_IN_TEXT[x]).join(', ')}. The owner chose these: keep them.`);
  }
  if (input.money) {
    const m = input.money;
    const prices = [
      m.monthly?.trim() && `${m.monthly.trim()} a month`,
      m.yearly?.trim() && `${m.yearly.trim()} a year`,
      m.trialDays ? `${m.trialDays}-day free trial` : null,
    ].filter(Boolean);
    front.push(`monetization: ${m.model}`);
    body.push(
      `**Money.** ${MONEY_TEXT[m.model]}${prices.length ? `: ${prices.join(', ')}` : ''}. The owner chose this model${prices.length ? ' and these prices' : '; prices come from the research'}.`,
    );
  }
  const tone = input.brand?.tone?.trim();
  const colors = input.brand?.colors?.trim();
  if (tone || colors)
    body.push(`**Brand.** ${[tone && `Feels ${tone}.`, colors && `Colours: ${colors}.`].filter(Boolean).join(' ')}`);
  return { front: front.length ? `\n${front.join('\n')}` : '', body: body.length ? `\n${body.join('\n\n')}\n` : '' };
}

export const slugOf = (name: string): string =>
  name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40) || 'app';

const STACK_TEXT: Record<string, string> = {
  flutter: 'Flutter',
  'react-native': 'React Native (Expo)',
  native: 'Native (SwiftUI + Compose)',
  supabase: 'Supabase',
  node: 'Node.js',
  firebase: 'Firebase',
  laravel: 'Laravel',
  python: 'Python',
  existing: 'Existing or client API',
  nextjs: 'Next.js',
  react: 'React',
};

/** Writes the app's folder and contract skeleton. Throws if the folder exists and is not empty. */
export function scaffoldApp(input: NewAppInput): string {
  const dir = join(input.parentDir, slugOf(input.name));
  if (existsSync(dir) && readdirSync(dir).length)
    throw new Error(`${dir} already exists and is not empty. Pick another name or folder.`);
  for (const d of [
    'docs/02-research',
    'docs/05-modules',
    'docs/07-tests',
    'docs/08-bugs',
    'docs/09-releases',
    'docs/10-marketing',
  ])
    mkdirSync(join(dir, d), { recursive: true });
  const s = input.stack;
  const backend =
    s.backend === 'node' && input.database
      ? `Node.js + ${input.database === 'mongodb' ? 'MongoDB' : 'PostgreSQL'}`
      : (STACK_TEXT[s.backend ?? ''] ?? 'none');
  const platforms =
    [input.platforms.android && 'Android', input.platforms.ios && 'iOS'].filter(Boolean).join(', ') || 'none yet';
  const refs = input.references
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);
  const write = (rel: string, text: string) => writeFileSync(join(dir, rel), `${text.trim()}\n`);
  const choices = intakeChoices(input);

  write(
    'docs/00-intake.md',
    `---
status: approved
owner: you
phase: P0 Intake
mobile: ${s.mobile ?? 'none'}
backend: ${s.backend ?? 'none'}${input.database ? `\ndatabase: ${input.database}` : ''}
web: ${s.web ?? 'none'}
flutter_state: ${s.flutterState}
platforms: [${platforms}]
discovery: ${input.discovery ? 'yes' : 'skipped'}${input.category?.trim() ? `\ncategory: ${input.category.trim()}` : ''}
admin_panel: ${input.admin ?? 'auto'}${choices.front}
---
# ${input.name} · intake

**Idea.** ${input.idea}
${input.category?.trim() ? `\n**Category.** ${input.category.trim()}\n` : ''}
${choices.body}
**Stack.** ${STACK_TEXT[s.mobile ?? ''] ?? 'No mobile app'} · ${backend}${s.web ? ` · web ${STACK_TEXT[s.web]}` : ''}. Platforms: ${platforms}.

${refs.length ? `**References to study (not to copy).**\n${refs.map((r) => `- ${r}`).join('\n')}\n` : ''}
**Next.** ${input.discovery ? 'Research (`docs/02-research/`: two analysts, then a [[verdict]]) checks the market and the references; you approve it at G2, then the PM writes the [[03-prd]].' : 'Discovery skipped: the PM writes the [[03-prd]] straight from this intake.'} The architect splits the work into modules in \`docs/05-modules/\`.`,
  );
  if (input.discovery)
    write(
      'docs/02-research/README.md',
      `# Research

Analyst A and Analyst B research on their own (\`analyst-a.md\`, \`analyst-b.md\`) from [[00-intake]]. The reconcile step merges them into [[verdict]] (\`verdict.md\`, \`verdict.json\`), which you approve or reject at G2.`,
    );
  write(
    'docs/03-prd.md',
    `---
status: todo
owner: pm
depends: [00-intake${input.discovery ? ', verdict' : ''}]
---
# PRD · ${input.name}

Personas, MoSCoW list, subscription plan, analytics events and the module list with Given/When/Then criteria. Each module gets a contract in \`docs/05-modules/<module>.md\`.`,
  );
  write(
    'docs/04-architecture.md',
    `---
status: todo
owner: architect
depends: [03-prd]
---
# Architecture

${backend} schema and access rules, API contracts, the module dependency graph and each module's context pack.`,
  );
  write(
    'docs/05-modules/README.md',
    `# Modules

One contract per module: scope, screens, criteria, tables and endpoints used, files it owns, and \`depends:\` in the front matter. Link modules with [[wikilinks]] so the graph and the context packs can follow them.`,
  );
  write(
    'AGENTS.md',
    `# ${input.name}

Built with Shipwright. Read \`docs/00-intake.md\` first, then the contract for your module in \`docs/05-modules/\`.

- Crew, models and skills for every role: \`.shipwright/crew.md\` (skills in \`.claude/skills/\`, helper agents in \`.claude/agents/\`).
- Progress checkpoint: \`.shipwright/progress.md\`. Handoff notes from earlier sessions: \`.shipwright/handoffs/\`.
- Code search: this folder is indexed by CodeGraph. Query it (codegraph_explore, or \`codegraph explore "<symbols>"\`) before grep or reading folders.
- Never commit \`.shipwright/\`; never push to a remote unless asked.`,
  );
  write('CLAUDE.md', '@AGENTS.md');
  write(
    '.gitignore',
    ['.shipwright/', '.codegraph/', '.dart_tool/', 'build/', 'node_modules/', '.env', '.env.*', '*.log'].join('\n'),
  );
  try {
    execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: dir, timeout: 15_000, stdio: 'ignore' });
    gitCommit(dir, ['-A'], `docs: intake for ${input.name}`);
  } catch {
    /* git is optional; the app still works without history */
  }
  return dir;
}

/**
 * Commits as Shipwright, synchronously in the UI process, so it must never wait on a person: no signing
 * (a gpg pinentry would hang the app), no user hooks, and a timeout. Returns the new commit, or null.
 */
export function gitCommit(cwd: string, paths: string[], message: string): string | null {
  const opts = {
    cwd,
    timeout: 15_000,
    encoding: 'utf8' as const,
    stdio: ['ignore', 'pipe', 'ignore'] as ('ignore' | 'pipe')[],
  };
  try {
    execFileSync('git', ['add', ...paths], opts);
    execFileSync('git', [...identityArgs(cwd), 'commit', '--no-verify', '--allow-empty', '-qm', message], opts);
    return execFileSync('git', ['rev-parse', 'HEAD'], opts).trim();
  } catch {
    return null;
  }
}
