/**
 * Harnesses: the agent CLIs Shipwright can find, install and (when it has an adapter) start as sessions.
 * Pure data, safe for the renderer: no node imports. Paths use `~` for the home folder.
 */
import type { AccountKind, Provider } from './index';

export type HarnessId =
  | 'claude'
  | 'codex'
  | 'gemini'
  | 'copilot'
  | 'opencode'
  | 'cursor'
  | 'aider'
  | 'kimi'
  | 'amp'
  | 'droid'
  | 'ollama';

export interface HarnessInfo {
  id: HarnessId;
  name: string;
  /** Badge letters and colour (the vendor's mark colour). */
  glyph: string;
  color: string;
  vendor: string;
  /** Binary names to look for, first is the usual one. */
  bins: string[];
  /** Provider (session `cli`) when Shipwright has a headless adapter for it; null = listed only. */
  provider: Provider | null;
  /** Lane 1 account kind for this harness, when it can run. */
  kind: AccountKind | null;
  docs: string;
  /** Where the newest release is published (checked at most every 6 h). */
  latest: { npm?: string; pypi?: string; github?: string } | null;
  /** The vendor's documented install command. */
  install: string | null;
  /** Self-update command for the official installer, if the CLI has one. */
  selfUpdate?: string;
  /** The install script asks for root (sudo): Shipwright only shows and copies it, never runs it. */
  needsRoot?: boolean;
  /**
   * How a login is stored. `machineDir` is this machine's own login folder; `credential` is the file (or folder)
   * inside a login folder that proves a sign-in. `login` is the CLI's own sign-in command.
   */
  signIn: {
    machineDir: string;
    credential: string;
    /** Interactive sign-ins run in a terminal; `device` prints a link and code Shipwright can show. */
    mode: 'browser' | 'device' | 'terminal' | 'none';
    login: string[] | null;
  } | null;
  /** Non-interactive mode Shipwright uses, or why it can't drive this CLI yet. */
  headless: string;
}

export const HARNESSES: HarnessInfo[] = [
  {
    id: 'claude',
    name: 'Claude Code',
    glyph: 'C',
    color: '#D97757',
    vendor: 'Anthropic',
    bins: ['claude'],
    provider: 'claude',
    kind: 'claude_login',
    docs: 'https://docs.anthropic.com/en/docs/claude-code/overview',
    latest: { npm: '@anthropic-ai/claude-code' },
    install: 'curl -fsSL https://claude.ai/install.sh | bash',
    selfUpdate: 'claude update',
    signIn: {
      machineDir: '~/.claude',
      credential: '.credentials.json',
      mode: 'browser',
      login: ['auth', 'login', '--claudeai'],
    },
    headless: 'claude -p --output-format stream-json',
  },
  {
    id: 'codex',
    name: 'Codex',
    glyph: 'X',
    color: '#10A37F',
    vendor: 'OpenAI',
    bins: ['codex'],
    provider: 'codex',
    kind: 'codex_login',
    docs: 'https://developers.openai.com/codex/cli',
    latest: { npm: '@openai/codex' },
    install: 'npm install -g @openai/codex',
    signIn: { machineDir: '~/.codex', credential: 'auth.json', mode: 'device', login: ['login'] },
    headless: 'codex exec --json',
  },
  {
    id: 'gemini',
    name: 'Gemini CLI',
    glyph: 'G',
    color: '#4285F4',
    vendor: 'Google',
    bins: ['gemini'],
    provider: 'gemini',
    kind: 'gemini_login',
    docs: 'https://github.com/google-gemini/gemini-cli',
    latest: { npm: '@google/gemini-cli' },
    install: 'npm install -g @google/gemini-cli',
    // GEMINI_CLI_HOME replaces the home folder, so a login folder is <home>/.gemini.
    signIn: { machineDir: '~/.gemini', credential: 'oauth_creds.json', mode: 'terminal', login: [] },
    headless: 'gemini -p --output-format stream-json',
  },
  {
    id: 'copilot',
    name: 'GitHub Copilot',
    glyph: 'GH',
    color: '#24292F',
    vendor: 'GitHub',
    bins: ['copilot'],
    provider: null,
    kind: null,
    docs: 'https://docs.github.com/en/copilot/how-tos/copilot-cli',
    latest: { npm: '@github/copilot' },
    install: 'npm install -g @github/copilot',
    signIn: null,
    headless: 'No adapter yet: its -p mode prints plain text, with no token or session report to read.',
  },
  {
    id: 'opencode',
    name: 'OpenCode',
    glyph: 'O',
    color: '#3A3A40',
    vendor: 'SST',
    bins: ['opencode'],
    provider: 'opencode',
    kind: 'opencode_login',
    docs: 'https://opencode.ai/docs/cli/',
    latest: { npm: 'opencode-ai' },
    install: 'curl -fsSL https://opencode.ai/install | bash',
    selfUpdate: 'opencode upgrade',
    // XDG_DATA_HOME moves auth.json, so a login folder is <data>/opencode.
    signIn: {
      machineDir: '~/.local/share/opencode',
      credential: 'auth.json',
      mode: 'terminal',
      login: ['auth', 'login'],
    },
    headless: 'opencode run --format json',
  },
  {
    id: 'cursor',
    name: 'Cursor CLI',
    glyph: 'Cu',
    color: '#111114',
    vendor: 'Anysphere',
    bins: ['cursor-agent'],
    provider: null,
    kind: null,
    docs: 'https://cursor.com/docs/cli/overview',
    latest: null,
    install: 'curl https://cursor.com/install -fsS | bash',
    signIn: null,
    headless: 'No adapter yet: its documented stream-json mode is not verified on this machine.',
  },
  {
    id: 'aider',
    name: 'Aider',
    glyph: 'Ai',
    color: '#14A07A',
    vendor: 'Aider',
    bins: ['aider'],
    provider: null,
    kind: null,
    docs: 'https://aider.chat/docs/',
    latest: { pypi: 'aider-chat' },
    install: 'python -m pip install aider-install && aider-install',
    signIn: null,
    headless: 'No adapter yet: Aider has no JSON or stream output mode.',
  },
  {
    id: 'kimi',
    name: 'Kimi',
    glyph: 'K',
    color: '#1F6FEB',
    vendor: 'Moonshot AI',
    bins: ['kimi'],
    provider: 'kimi',
    kind: 'kimi_login',
    docs: 'https://moonshotai.github.io/kimi-code/',
    latest: null,
    install: null,
    selfUpdate: 'kimi upgrade',
    signIn: { machineDir: '~/.kimi-code', credential: 'credentials', mode: 'device', login: ['login'] },
    headless: 'kimi -p --output-format stream-json (no token report)',
  },
  {
    id: 'amp',
    name: 'Amp',
    glyph: 'A',
    color: '#E0573D',
    vendor: 'Sourcegraph',
    bins: ['amp'],
    provider: null,
    kind: null,
    docs: 'https://ampcode.com/manual',
    latest: { npm: '@sourcegraph/amp' },
    install: 'npm install -g @sourcegraph/amp',
    signIn: null,
    headless: 'No adapter yet: its documented --stream-json mode is not verified on this machine.',
  },
  {
    id: 'droid',
    name: 'Droid',
    glyph: 'D',
    color: '#5E5CE6',
    vendor: 'Factory',
    bins: ['droid'],
    provider: null,
    kind: null,
    docs: 'https://docs.factory.ai/cli/getting-started/overview',
    latest: null,
    install: 'curl -fsSL https://app.factory.ai/cli | sh',
    signIn: null,
    headless: 'No adapter yet: its documented exec JSON mode is not verified on this machine.',
  },
  {
    id: 'ollama',
    name: 'Ollama',
    glyph: 'L',
    color: '#7A7A7A',
    vendor: 'Ollama',
    bins: ['ollama'],
    provider: 'ollama',
    kind: 'ollama_local',
    docs: 'https://docs.ollama.com/cli',
    latest: { github: 'ollama/ollama' },
    install: 'curl -fsSL https://ollama.com/install.sh | sh',
    needsRoot: true,
    signIn: { machineDir: '~/.ollama', credential: '', mode: 'none', login: null },
    headless: 'ollama run --verbose (plain text, token counts from the timing report)',
  },
];

export const harness = (id: string): HarnessInfo | undefined => HARNESSES.find((h) => h.id === id);
export const harnessOfProvider = (p: string): HarnessInfo | undefined => HARNESSES.find((h) => h.provider === p);

const parentOf = (dir: string): string => dir.replace(/\/+$/, '').replace(/\/[^/]+$/, '') || '/';

/**
 * Env that points a harness at one login folder. The machine's own login (its usual folder) needs none.
 * Gemini and OpenCode don't take the folder itself but its parent (GEMINI_CLI_HOME is a home folder,
 * XDG_DATA_HOME holds an `opencode` folder).
 */
export function loginEnv(provider: Provider, configDir: string | null, home: string): Record<string, string> {
  if (!configDir) return {};
  const h = harnessOfProvider(provider);
  const machine = h?.signIn ? h.signIn.machineDir.replace(/^~/, home) : null;
  if (machine && configDir.replace(/\/+$/, '') === machine)
    return provider === 'codex' ? { CODEX_HOME: configDir } : {};
  switch (provider) {
    case 'claude':
      return { CLAUDE_CONFIG_DIR: configDir };
    case 'codex':
      return { CODEX_HOME: configDir };
    case 'gemini':
      return { GEMINI_CLI_HOME: parentOf(configDir) };
    case 'opencode':
      return { XDG_DATA_HOME: parentOf(configDir) };
    case 'kimi':
      return { KIMI_CODE_HOME: configDir };
    default:
      return {};
  }
}

/** A new login folder for a harness under Shipwright's own accounts folder. */
export function newLoginDir(provider: Provider, accountDir: string): string {
  if (provider === 'gemini') return `${accountDir}/.gemini`;
  if (provider === 'opencode') return `${accountDir}/data/opencode`;
  return accountDir;
}
