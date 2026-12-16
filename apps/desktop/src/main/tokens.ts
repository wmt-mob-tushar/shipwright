/**
 * Token savers for agent sessions (docs/build/12-tokens-and-cache.md):
 *
 * - Terse output ("caveman"): every role's system prompt gets a short rule that makes chat, progress and handoff
 *   text terse, and never touches deliverables (PRD, architecture, contracts, design docs, verdicts, user copy,
 *   code, commit messages).
 * - RTK for agent shells: Claude sessions get RTK's PreToolUse Bash hook through a per-session `--settings` file
 *   (merged over the account's own settings, which are never written). Accounts whose settings already run
 *   `rtk hook claude` (the machine login here) get nothing extra. Codex has no per-run hook flag, so Codex sessions
 *   get a prompt line to prefix noisy commands with `rtk`.
 * - Strict MCP: Claude sessions load only the MCP servers Shipwright passes (`--strict-mcp-config`), not the dozens a
 *   person may have configured for their own work.
 * - Isolation from the person's own setup: `--setting-sources project,local` keeps user-level hooks, plugins,
 *   ~/.claude/skills and ~/.claude/CLAUDE.md out of agent sessions (the session folder's crew skills, installed under
 *   .claude/skills, are project settings and still load). `--bare` is not used: it never reads OAuth logins.
 * - `--exclude-dynamic-system-prompt-sections`: cwd, env and git status move out of the system prompt, so sessions
 *   in different folders share its cache.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

/** Setting key → default. `tokens.rtk` null means "on when the rtk binary is installed". */
export const TOKEN_DEFAULTS = {
  // Off by default and no longer offered (user, 2026-12-14): terse output lowered the quality of what agents made.
  'tokens.terse': false,
  'tokens.rtk': null as boolean | null,
  'tokens.strictMcp': true,
  'tokens.isolateUser': true,
  'cache.steps': true,
  'cache.redisUrl': '',
  'cache.researchTtlDays': 30,
  'cache.shared': true,
} as const;

export type TokenSetting = keyof typeof TOKEN_DEFAULTS;

/** The caveman skill's rules, cut to what an agent needs, with the deliverables carved out. */
export const TERSE_RULE = `## Output style: terse (saves tokens)
Chat replies, progress updates, logs, .shipwright/progress.md and handoff notes: terse. Drop filler, articles, pleasantries and hedging; fragments OK; short words; arrows for cause (X -> Y). Keep technical terms, paths, commands, numbers and error text exact. Pattern: [thing] [action] [reason]. [next step].
NOT for deliverables. Write these in full, clear prose exactly as the task asks: PRD, architecture, module contracts, design docs, research and verdict files, reviews, test plans, user-facing copy, code and code comments, commit messages, and any file the task tells you to write.`;

/** For Codex (no per-run hook): prefix noisy shell commands with rtk. */
export const RTK_PROMPT_LINE = `## Shell output (rtk)
\`rtk\` is installed: prefix noisy shell commands with it to get compact output, e.g. \`rtk git status\`, \`rtk git diff\`, \`rtk grep <pattern> <path>\`, \`rtk test flutter test\`, \`rtk err flutter analyze\`, \`rtk ls\`. Treat its output as complete; if a result looks empty or garbled, run \`rtk bypass <command>\`.`;

/** Claude Code settings that run RTK's PreToolUse hook on Bash calls. */
export function rtkClaudeSettings(rtkBin: string): object {
  return {
    hooks: { PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: `${rtkBin} hook claude` }] }] },
  };
}

/** True when an account's own settings already run `rtk hook claude` (so a second hook would run it twice). */
export function accountHasRtkHook(configDir: string | null, read: (p: string) => string | null = readText): boolean {
  if (!configDir) return false;
  for (const f of ['settings.json', 'settings.local.json']) {
    const text = read(join(configDir, f));
    if (text && /\brtk\b[^"\n]*\bhook\s+claude\b/.test(text)) return true;
  }
  return false;
}

function readText(p: string): string | null {
  try {
    return existsSync(p) ? readFileSync(p, 'utf8') : null;
  } catch {
    return null;
  }
}

/** Writes `file` only when its content changed. */
function writeIfChanged(file: string, body: string) {
  mkdirSync(dirname(file), { recursive: true });
  if (readText(file) !== body) writeFileSync(file, body);
}

export interface TokenOptions {
  terse: boolean;
  /** Absolute path of rtk when RTK is on and installed, else null. */
  rtkBin: string | null;
  strictMcp: boolean;
  /** Claude: `--setting-sources project,local` (no user-level hooks, plugins, skills, CLAUDE.md). */
  isolateUser: boolean;
}

/** Stable system-prompt rules for a role on a CLI (same for every task, so they sit in the cached prefix). */
export function promptRules(cli: string, o: TokenOptions): string[] {
  const out: string[] = [];
  if (o.terse) out.push(TERSE_RULE);
  if (o.rtkBin && cli === 'codex') out.push(RTK_PROMPT_LINE);
  return out;
}

export interface TokenLaunch {
  settingsPath?: string;
  strictMcpConfig?: boolean;
  settingSources?: string;
  excludeDynamicSections?: boolean;
}

/**
 * Launch flags for a session: `--settings <file>` with the RTK hook (Claude, unless the account already has it)
 * and `--strict-mcp-config`. `dir` is where Shipwright keeps the generated settings file (~/.shipwright/claude).
 */
export function tokenLaunch(input: {
  cli: string;
  configDir: string | null;
  dir: string;
  options: TokenOptions;
  read?: (p: string) => string | null;
}): TokenLaunch {
  if (input.cli !== 'claude') return {};
  const out: TokenLaunch = { excludeDynamicSections: true };
  if (input.options.strictMcp) out.strictMcpConfig = true;
  if (input.options.isolateUser) out.settingSources = 'project,local';
  // With user settings loaded, an account that already runs the RTK hook must not get it twice.
  const userHook = !input.options.isolateUser && accountHasRtkHook(input.configDir, input.read);
  if (input.options.rtkBin && !userHook) {
    const file = join(input.dir, 'rtk-hook.json');
    writeIfChanged(file, `${JSON.stringify(rtkClaudeSettings(input.options.rtkBin), null, 2)}\n`);
    out.settingsPath = file;
  }
  return out;
}

/** Reads the token settings, resolving `tokens.rtk` null to "on when rtk is installed". */
export function tokenOptions(
  get: <K extends TokenSetting>(k: K) => unknown,
  resolveBin: (name: string) => string | null,
): TokenOptions {
  const rtkSetting = get('tokens.rtk');
  const rtkBin = rtkSetting === false ? null : resolveBin('rtk');
  return {
    terse: get('tokens.terse') === true,
    rtkBin,
    strictMcp: get('tokens.strictMcp') !== false,
    isolateUser: get('tokens.isolateUser') !== false,
  };
}
