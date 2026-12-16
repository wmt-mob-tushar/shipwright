import { homedir } from 'node:os';
import { join } from 'node:path';
import { model } from '@shipwright/router';
import type { Account, Effort } from '@shipwright/shared';
import { buildHarnessLaunch } from './harnesses';

export type LaunchMode = 'new' | 'resume' | 'fork';

export interface LaunchSpec {
  mode: LaunchMode;
  account: Account;
  modelId: string;
  effort: Effort;
  cwd: string;
  /** Shipwright session id (new sessions use it as the Claude --session-id). */
  sessionId: string;
  /** CLI session/thread id to resume or fork. */
  cliSessionId?: string | null;
  name: string;
  fallbackModelId?: string | null;
  /** Instructions + guide index appended to the system prompt (Claude) or prefixed to the prompt (Codex). */
  appendSystemPrompt?: string;
  mcpConfigPath?: string | null;
  permissionMode?: 'acceptEdits' | 'auto' | 'dontAsk' | 'plan';
  allowedTools?: string[];
  maxBudgetUsd?: number | null;
  /** Env var → keychain secret name, injected for this process only. */
  secretEnv?: Record<string, string>;
  /** Plain env for this launch (shown in the command), e.g. ENABLE_PROMPT_CACHING_1H=1. */
  extraEnv?: Record<string, string>;
  /** Extra `-c key=value` overrides for Codex (e.g. an MCP server). */
  codexConfig?: string[];
  /**
   * Claude: an extra settings file for this session only (`--settings`, merged over the user's settings, never
   * written into them), e.g. the RTK PreToolUse hook.
   */
  settingsPath?: string | null;
  /** Claude: load only the MCP servers from --mcp-config (`--strict-mcp-config`), not the user's own. */
  strictMcpConfig?: boolean;
  /**
   * Claude: which settings files load (`--setting-sources`), e.g. `project,local` keeps a person's own hooks,
   * plugins, skills and CLAUDE.md (user source) out of agent sessions; the folder's crew skills still load.
   */
  settingSources?: string | null;
  /** Claude: move per-machine sections (cwd, env, git status) out of the system prompt so its cache is shared. */
  excludeDynamicSections?: boolean;
}

export interface Launch {
  /** CLI binary name (claude, codex, gemini, opencode, kimi, ollama); the manager resolves its path. */
  bin: string;
  /**
   * Where the prompt goes: undefined/null = stdin (Claude, Codex, Gemini, Ollama); '' = last positional argument
   * (OpenCode); a flag such as '--prompt' = that flag's value (Kimi).
   */
  promptAsArg?: string | null;
  args: string[];
  /** Non-secret env for the process (account folders). Secrets are added by the manager at spawn time. */
  env: Record<string, string>;
  /** Env var → secret name the manager must inject. */
  secretEnv: Record<string, string>;
  /** Prompt prefix for CLIs without a system-prompt flag. */
  promptPrefix: string;
  /** Human-readable command for the UI ("WHAT WILL RUN"); never contains secret values. */
  display: string;
}

/** Env names that hold a secret: their value is never shown, even when passed as plain env by mistake. */
const SECRET_NAME = /(KEY|TOKEN|SECRET|PASSWORD|PASS|CREDENTIALS?)(_|$)/i;
const envShown = (k: string, v: string) => `${k}=${SECRET_NAME.test(k) ? '$(hidden)' : quote(v)}`;

const quote = (a: string): string => (/^[\w@%+=:,./-]+$/.test(a) ? a : `'${a.replace(/'/g, `'\\''`)}'`);

function accountEnv(account: Account): { env: Record<string, string>; secretEnv: Record<string, string> } {
  const env: Record<string, string> = {};
  const secretEnv: Record<string, string> = {};
  // The default login lives in ~/.claude with its config at ~/.claude.json; pointing CLAUDE_CONFIG_DIR at
  // ~/.claude would make Claude look for ~/.claude/.claude.json instead. Only extra logins get the variable.
  if (account.kind === 'claude_login' && account.configDir && account.configDir !== join(homedir(), '.claude'))
    env.CLAUDE_CONFIG_DIR = account.configDir;
  if (account.kind === 'codex_login' && account.configDir) env.CODEX_HOME = account.configDir;
  if (account.kind === 'anthropic_key' && account.keyName) secretEnv.ANTHROPIC_API_KEY = account.keyName;
  if (account.kind === 'openai_key' && account.keyName) secretEnv.OPENAI_API_KEY = account.keyName;
  return { env, secretEnv };
}

/** Builds the exact `claude` or `codex` command for a session start, resume or fork. */
export function buildLaunch(spec: LaunchSpec): Launch {
  const m = model(spec.modelId);
  if (m.provider !== 'claude' && m.provider !== 'codex') return buildHarnessLaunch(spec);
  const { env, secretEnv } = accountEnv(spec.account);
  Object.assign(env, spec.extraEnv ?? {});
  Object.assign(secretEnv, spec.secretEnv ?? {});
  if (m.provider === 'claude') {
    const args = ['-p'];
    if (spec.mode === 'new') args.push('--session-id', spec.sessionId);
    else {
      if (!spec.cliSessionId) throw new Error(`Cannot ${spec.mode}: no Claude session id recorded`);
      args.push('--resume', spec.cliSessionId);
      if (spec.mode === 'fork') args.push('--fork-session');
    }
    args.push('-n', spec.name, '--model', m.cliAlias, '--effort', spec.effort);
    if (spec.fallbackModelId && spec.fallbackModelId !== spec.modelId) {
      const f = model(spec.fallbackModelId);
      if (f.provider === 'claude') args.push('--fallback-model', f.cliAlias);
    }
    args.push('--output-format', 'stream-json', '--verbose', '--permission-mode', spec.permissionMode ?? 'acceptEdits');
    if (spec.allowedTools?.length) args.push('--allowedTools', spec.allowedTools.join(','));
    if (spec.mcpConfigPath) args.push('--mcp-config', spec.mcpConfigPath);
    if (spec.strictMcpConfig) args.push('--strict-mcp-config');
    if (spec.settingSources) args.push('--setting-sources', spec.settingSources);
    if (spec.settingsPath) args.push('--settings', spec.settingsPath);
    if (spec.excludeDynamicSections) args.push('--exclude-dynamic-system-prompt-sections');
    if (spec.maxBudgetUsd && spec.account.kind === 'anthropic_key')
      args.push('--max-budget-usd', String(spec.maxBudgetUsd));
    if (spec.appendSystemPrompt) args.push('--append-system-prompt', spec.appendSystemPrompt);
    const shown = args.map((a) => (a === spec.appendSystemPrompt ? '"$(cat .shipwright/context/…)"' : quote(a)));
    return {
      bin: 'claude',
      args,
      env,
      secretEnv,
      promptPrefix: '',
      display: [
        ...Object.entries(env).map(([k, v]) => envShown(k, v)),
        ...Object.keys(secretEnv).map((k) => `${k}=$(keychain ${secretEnv[k]})`),
        'claude',
        ...shown,
      ].join(' '),
    };
  }
  const common = [
    '--json',
    '-m',
    m.cliAlias,
    '-c',
    `model_reasoning_effort=${spec.effort === 'max' ? 'xhigh' : spec.effort}`,
    '--skip-git-repo-check',
    ...(spec.codexConfig ?? []).flatMap((c) => ['-c', c]),
    // `codex exec` is non-interactive: a thread that asks a human for approval gets every request rejected
    // ("This thread is configured to ask a human for approval…"). `never` also overrides the policy a resumed
    // thread saved. Placed after codexConfig so no override can bring approvals back.
    '-c',
    'approval_policy="never"',
    // resume/fork take no --sandbox flag; without this they fall back to read-only.
    '-c',
    'sandbox_mode="workspace-write"',
  ];
  let args: string[];
  if (spec.mode === 'new') args = ['exec', ...common, '-C', spec.cwd, '-'];
  else {
    if (!spec.cliSessionId) throw new Error(`Cannot ${spec.mode}: no Codex thread id recorded`);
    args = ['exec', spec.mode === 'fork' ? 'fork' : 'resume', ...common, spec.cliSessionId, '-'];
  }
  return {
    bin: 'codex',
    args,
    env,
    secretEnv,
    promptPrefix: spec.appendSystemPrompt ? `${spec.appendSystemPrompt}\n\n---\n\n` : '',
    display: [
      ...Object.entries(env).map(([k, v]) => envShown(k, v)),
      ...Object.keys(secretEnv).map((k) => `${k}=$(keychain ${secretEnv[k]})`),
      'codex',
      ...args.map(quote),
    ].join(' '),
  };
}
