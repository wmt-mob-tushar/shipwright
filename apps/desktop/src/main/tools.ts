/**
 * Per-role tools: which MCP servers a session gets and which skills its prompt points at.
 *
 * Every role gets CodeGraph (when the folder, or a folder above it, is indexed). Designers get Pencil; device QA,
 * flow writers, security and store get Shipwright's own device server (packages/device, built into
 * out/main/device-mcp.js), each with only the tools its job needs. Commands and paths come from settings with the
 * defaults below; a tool whose binary is missing is left out rather than breaking the launch. Claude Code gets one `--mcp-config` file
 * per tool set; Codex gets `-c mcp_servers.<name>.…` overrides.
 */
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join } from 'node:path';
import type { AppStack } from '@shipwright/library';

export interface McpServer {
  name: string;
  command: string;
  args: string[];
  env?: Record<string, string>;
  /**
   * Variables the server reads from the session's environment (never written to a config file): Claude Code expands
   * `${VAR}` in its MCP config, Codex forwards them with `env_vars`. The engine puts their values in the session env.
   */
  passEnv?: string[];
  /** A remote (streamable HTTP) server: the URL, and the env variable holding its bearer token. `command` is ''. */
  url?: string;
  bearerEnv?: string;
}

/** Keychain secret with a Context7 API key (optional: higher rate limits). Sessions get it as CONTEXT7_API_KEY. */
export const CONTEXT7_KEY = 'CONTEXT7_API_KEY';

/** Setting key → default. Change them in settings; the pipeline reads them at every launch. */
export const TOOL_DEFAULTS = {
  'tools.pencil.command': join(homedir(), 'Applications/Pen/resources/app.asar.unpacked/out/mcp-server-linux-x64'),
  'tools.pencil.args': ['--app', 'desktop', '--agent', 'claudeCodeCLI'],
  // Device server: empty command = the built-in one. Set a command and args to use another MCP server instead.
  'tools.device.command': '',
  'tools.device.args': [] as string[],
  // Which roles get each server ('*' = every role). A server no role uses is never launched.
  'tools.codegraph.roles': ['*'],
  'tools.pencil.roles': ['design-system', 'screens'],
  'tools.device.roles': ['qa-device', 'qa-flow', 'security', 'store'],
  // Ask you: ask_user / request_approval for every agent (device roles have them in the device server already).
  'tools.ask.roles': ['*'],
  /** Minutes an agent waits for your answer before it goes on with its safest assumption. */
  'tools.ask.timeoutMin': '30',
  // Default device serial for the device server ('' = the one connected device).
  'device.serial': '',
  /** true: device testing may use an emulator too (default: a real phone only). */
  'devices.allowEmulator': '',
  // Context7 (up-to-date library docs) for developer roles; skipped when npx is missing. Empty roles list = off.
  'tools.context7.command': 'npx',
  'tools.context7.args': ['-y', '@upstash/context7-mcp'],
  'tools.context7.roles': [
    'architect',
    'tech-lead',
    'mobile-dev',
    'backend-dev',
    'web-dev',
    'supabase',
    'db-designer',
    'debugger',
    'reviewer',
    'qa-tests',
    'crew-builder',
  ],
} as const;

export type ToolSetting = keyof typeof TOOL_DEFAULTS;

/** Roles that draw in Pencil (default of `tools.pencil.roles`). */
export const DESIGN_ROLES = ['design-system', 'screens'];
/** Roles that drive a device (the device server's full tool set). */
export const DEVICE_ROLES = ['qa-device'];
/** Which device tools a role gets: device QA all, security and store the build audit, others the test-case tools. */
export const deviceProfile = (role: string): 'device' | 'audit' | 'cases' =>
  DEVICE_ROLES.includes(role) ? 'device' : role === 'security' || role === 'store' ? 'audit' : 'cases';

/** Every MCP server Shipwright can attach, with what it is for and who gets it by default. */
export const MCP_SERVERS = [
  {
    name: 'codegraph',
    label: 'CodeGraph',
    purpose: 'Code map: symbols, callers, blast radius',
    offNote: 'Off for this role',
  },
  {
    name: 'context7',
    label: 'Context7',
    purpose: 'Current library docs (resolve-library-id, query-docs)',
    offNote: 'Developer roles only',
  },
  { name: 'pencil', label: 'Pencil', purpose: 'Draws in the .pen design file', offNote: 'Design roles only' },
  {
    name: 'ask',
    label: 'Ask you',
    purpose: 'Agents ask you a question or for approval and wait: a notification and a card in the Pipeline',
    offNote: 'Off for this role',
  },
  {
    name: 'device',
    label: 'Device lab',
    purpose: 'Built-in device tools: drive phones and emulators, saved flows, bugs, test cases, APK audit',
    offNote: 'QA, security and store only',
  },
] as const;
export type McpName = (typeof MCP_SERVERS)[number]['name'];

const rolesKey = (name: McpName) => `tools.${name}.roles` as const;

/** The roles a server is attached for, from settings ('*' = every role). */
export function toolRoles(name: McpName, deps: Pick<ToolDeps, 'setting'>): string[] {
  return list(deps.setting(rolesKey(name)), TOOL_DEFAULTS[rolesKey(name)]);
}

export const usesTool = (name: McpName, role: string, deps: Pick<ToolDeps, 'setting'>): boolean => {
  const rs = toolRoles(name, deps);
  return rs.includes('*') || rs.includes(role);
};

/** The new roles list after turning a server on or off for one role ('*' expands to every other role). */
export function toggleToolRole(current: string[], role: string, on: boolean, allRoles: string[]): string[] {
  const base = current.includes('*') ? (on ? current : allRoles) : current;
  const next = on ? [...new Set([...base, role])] : base.filter((r) => r !== role && r !== '*');
  return next.includes('*') ? ['*'] : next.sort();
}

export interface ToolDeps {
  setting: <K extends ToolSetting>(key: K) => (typeof TOOL_DEFAULTS)[K] | string | string[];
  /** Full path of a command on PATH, or null. */
  resolveBin: (name: string) => string | null;
  /** Whether a keychain secret is stored (the optional Context7 API key). */
  hasSecret?: (name: string) => boolean;
  exists?: (path: string) => boolean;
  /** The built-in device server: Electron (run as Node) and out/main/device-mcp.js. */
  deviceMcp?: { command: string; script: string; control: string } | null;
  /** The session the tools are for: its questions carry its task and id (Needs you, minutes cap). */
  session?: { id: string; task: string } | null;
}

const str = (v: unknown, d: string): string => (typeof v === 'string' && v ? v : d);
const list = (v: unknown, d: readonly string[]): string[] =>
  Array.isArray(v) && v.every((x) => typeof x === 'string') ? v : [...d];

/** A command that is a path must exist; a bare name must be on PATH. Returns the runnable command or null. */
function runnable(cmd: string, deps: ToolDeps): string | null {
  const exists = deps.exists ?? existsSync;
  if (isAbsolute(cmd) || cmd.includes('/')) return exists(cmd) ? cmd : null;
  return deps.resolveBin(cmd);
}

export function pencilServer(deps: ToolDeps): McpServer | null {
  const command = runnable(str(deps.setting('tools.pencil.command'), TOOL_DEFAULTS['tools.pencil.command']), deps);
  if (!command) return null;
  return { name: 'pencil', command, args: list(deps.setting('tools.pencil.args'), TOOL_DEFAULTS['tools.pencil.args']) };
}

/**
 * The device server for a role: the built-in one (out/main/device-mcp.js run by Electron as Node), or the command
 * in `tools.device.command` / `.args` when set. Its tools depend on the role (see deviceProfile).
 */
export function deviceServer(role: string, deps: ToolDeps): McpServer | null {
  const exists = deps.exists ?? existsSync;
  const serial = str(deps.setting('device.serial'), '');
  const env: Record<string, string> = {
    SHIPWRIGHT_DEVICE_PROFILE: deviceProfile(role),
    ...(serial ? { SHIPWRIGHT_DEVICE_SERIAL: serial } : {}),
    // Builds are tested on a real phone; emulators only when the owner turns devices.allowEmulator on.
    SHIPWRIGHT_DEVICE_PHYSICAL_ONLY: String(deps.setting('devices.allowEmulator')) === 'true' ? '0' : '1',
  };
  const custom = str(deps.setting('tools.device.command'), '');
  if (custom) {
    const command = runnable(custom, deps);
    return command ? { name: 'device', command, args: list(deps.setting('tools.device.args'), []), env } : null;
  }
  const b = deps.deviceMcp;
  if (!b || !exists(b.script)) return null;
  return {
    name: 'device',
    command: b.command,
    args: [b.script],
    env: { ELECTRON_RUN_AS_NODE: '1', SHIPWRIGHT_DEVICE_CONTROL: b.control, ...env, ...askerEnv(role, deps) },
  };
}

/** Who asks, for the ask tools in the device server and the ask server. */
function askerEnv(role: string, deps: ToolDeps): Record<string, string> {
  const min = Number(deps.setting('tools.ask.timeoutMin'));
  return {
    SHIPWRIGHT_ASK_ROLE: role,
    ...(deps.session ? { SHIPWRIGHT_ASK_TASK: deps.session.task, SHIPWRIGHT_ASK_SESSION: deps.session.id } : {}),
    ...(min > 0 ? { SHIPWRIGHT_ASK_TIMEOUT_MIN: String(min) } : {}),
  };
}

/** Every agent but Rivet: questions go through the ask tool, so they reach the owner and the run waits. */
export const ASK_RULE =
  'If you need something only the owner can decide or give (a product or scope decision, an account, a test login, a key by its NAME, access, approval for something destructive), call the ask_user tool (or request_approval for a plan) and wait for the answer: it reaches them as a notification and in the Pipeline. Do not end your run with an open question in your reply, and do not ask about what you can decide or find out yourself.';

/**
 * Ask you: the built-in device server with only ask_user and request_approval, for every role that has no device
 * server (that one has them already). Not for Rivet, who talks with you in chat.
 */
export function askServer(role: string, deps: ToolDeps): McpServer | null {
  if (role === 'rivet' || !usesTool('ask', role, deps) || usesTool('device', role, deps)) return null;
  const b = deps.deviceMcp;
  if (!b || !(deps.exists ?? existsSync)(b.script)) return null;
  return {
    name: 'ask',
    command: b.command,
    args: [b.script],
    env: {
      ELECTRON_RUN_AS_NODE: '1',
      SHIPWRIGHT_DEVICE_CONTROL: b.control,
      SHIPWRIGHT_DEVICE_PROFILE: 'ask',
      ...askerEnv(role, deps),
    },
  };
}

/** Context7: current docs for the libraries a developer role writes against. */
export function context7Server(role: string, deps: ToolDeps): McpServer | null {
  if (!usesTool('context7', role, deps)) return null;
  const command = runnable(str(deps.setting('tools.context7.command'), 'npx'), deps);
  if (!command) return null;
  return {
    name: 'context7',
    command,
    args: list(deps.setting('tools.context7.args'), TOOL_DEFAULTS['tools.context7.args']),
    // No key needed; with one (Settings › Crew setup › Context7) it reads CONTEXT7_API_KEY for higher limits.
    ...(deps.hasSecret?.(CONTEXT7_KEY) ? { passEnv: [CONTEXT7_KEY] } : {}),
  };
}

export interface ToolPlanRow {
  name: McpName;
  label: string;
  /** The server will be attached at launch. */
  on: boolean;
  /** The role is in the server's roles list (on unless the binary is missing). */
  wanted: boolean;
  /** Why it is on or off, for the Crew setup screen. */
  note: string;
  command: string | null;
}

/** Every per-role tool with whether this role gets it on this machine (CodeGraph also needs an indexed folder). */
export function toolPlan(role: string, deps: ToolDeps & { codegraphBin: string | null }): ToolPlanRow[] {
  const fmt = (s: McpServer | null) => (s ? [s.command, ...s.args].join(' ') : null);
  const available: Record<McpName, { server: string | null; missing: string; on: string }> = {
    codegraph: {
      server: deps.codegraphBin ? `${deps.codegraphBin} serve --mcp` : null,
      missing: 'codegraph is not on PATH',
      on: 'Every role, when the app folder is indexed',
    },
    context7: {
      server: fmt(
        context7Server(role, { ...deps, setting: (k) => (k === 'tools.context7.roles' ? ['*'] : deps.setting(k)) }),
      ),
      missing: 'npx is not on PATH',
      on: 'Current library docs (resolve-library-id, query-docs)',
    },
    pencil: { server: fmt(pencilServer(deps)), missing: 'Pencil app not found', on: 'Draws in the .pen file' },
    ask: {
      server: fmt(askServer(role, deps)) ?? (usesTool('device', role, deps) ? fmt(deviceServer(role, deps)) : null),
      missing: 'Device server not built (out/main/device-mcp.js)',
      on: usesTool('device', role, deps) ? 'In the device tools' : 'Asks you and waits (notification + Pipeline)',
    },
    device: {
      server: fmt(deviceServer(role, deps)),
      missing: 'Device server not built (out/main/device-mcp.js)',
      on: `Device tools (${deviceProfile(role) === 'device' ? 'drive devices, flows, bugs' : deviceProfile(role) === 'audit' ? 'APK audit, bugs' : 'test cases, flows'})`,
    },
  };
  return MCP_SERVERS.map((m) => {
    const wanted = usesTool(m.name, role, deps);
    const a = available[m.name];
    return {
      name: m.name,
      label: m.label,
      wanted,
      on: wanted && !!a.server,
      note: !wanted ? m.offNote : a.server ? a.on : a.missing,
      command: wanted ? a.server : null,
    };
  });
}

/** Per server: which of these roles use it, and whether it can run here. Servers no role uses are never launched. */
export function mcpOverview(
  roles: string[],
  deps: ToolDeps & { codegraphBin: string | null },
): { name: McpName; label: string; purpose: string; roles: string[]; available: boolean; command: string | null }[] {
  const plans = new Map(roles.map((r) => [r, toolPlan(r, deps)]));
  const any = toolPlan('*', { ...deps, setting: (k) => (String(k).endsWith('.roles') ? ['*'] : deps.setting(k)) });
  return MCP_SERVERS.map((m) => {
    const row = any.find((x) => x.name === m.name);
    return {
      name: m.name,
      label: m.label,
      purpose: m.purpose,
      roles: roles.filter((r) => plans.get(r)?.find((x) => x.name === m.name)?.wanted),
      available: !!row?.on,
      command: row?.command ?? null,
    };
  });
}

/** The MCP servers a role gets, CodeGraph first. Only servers whose roles list has this role. */
export function toolsFor(role: string, deps: ToolDeps & { codegraph: McpServer | null }): McpServer[] {
  const out: McpServer[] = [];
  if (deps.codegraph && usesTool('codegraph', role, deps)) out.push(deps.codegraph);
  if (usesTool('pencil', role, deps)) {
    const p = pencilServer(deps);
    if (p) out.push(p);
  }
  if (usesTool('device', role, deps)) {
    const d = deviceServer(role, deps);
    if (d) out.push(d);
  }
  const c7 = context7Server(role, deps);
  if (c7) out.push(c7);
  const ask = askServer(role, deps);
  if (ask) out.push(ask);
  // One server per name: each loaded server costs its tool list on every request.
  return out.filter((x, i) => out.findIndex((y) => y.name === x.name) === i);
}

/** The launch flags for a tool set: a config file for Claude Code, `-c` overrides for Codex. */
/**
 * Codex plugins that bring their own copy of a server Shipwright attaches (the "context7@claude-plugins-official"
 * plugin connects to the hosted Context7, which needs its own sign-in and fails in every run with "AuthRequired").
 * Returns one -c override that keeps the login's plugins table as it is and turns off only those duplicates; null
 * when there are none. Codex reads `-c plugins."a@b".enabled=false` as another key, so the whole table is given.
 */
export function codexPluginOverride(configToml: string | null, attached: string[]): string | null {
  if (!configToml || !attached.length) return null;
  const plugins: { id: string; body: string[] }[] = [];
  let cur: { id: string; body: string[] } | null = null;
  for (const raw of configToml.split('\n')) {
    const line = raw.trim();
    const head = /^\[plugins\."([^"]+)"\]$/.exec(line);
    if (head) {
      cur = { id: head[1]!, body: [] };
      plugins.push(cur);
      continue;
    }
    if (line.startsWith('[')) {
      cur = null;
      continue;
    }
    if (cur && /^[A-Za-z_][\w-]*\s*=/.test(line)) cur.body.push(line.replace(/\s*#.*$/, ''));
  }
  const dup = (id: string) => attached.includes(id.split('@')[0]!.toLowerCase());
  if (!plugins.some((p) => dup(p.id))) return null;
  const entries = plugins.map((p) => {
    const kv = p.body.filter((l) => !/^enabled\s*=/.test(l)).map((l) => l.replace(/\s*=\s*/, '='));
    kv.unshift(`enabled=${dup(p.id) ? 'false' : /^enabled\s*=\s*false/m.test(p.body.join('\n')) ? 'false' : 'true'}`);
    return `${JSON.stringify(p.id)}={${kv.join(',')}}`;
  });
  return `plugins={${entries.join(',')}}`;
}

export function mcpLaunch(
  servers: McpServer[],
  cli: string,
  dir: string,
): { mcpConfigPath?: string; codexConfig?: string[]; allowedTools?: string[] } {
  if (!servers.length) return {};
  if (cli === 'codex')
    return {
      codexConfig: servers
        .flatMap((s) => [
          ...(s.url
            ? [
                `mcp_servers.${s.name}.url=${JSON.stringify(s.url)}`,
                ...(s.bearerEnv ? [`mcp_servers.${s.name}.bearer_token_env_var=${JSON.stringify(s.bearerEnv)}`] : []),
                `mcp_servers.${s.name}.default_tools_approval_mode="approve"`,
              ]
            : []),
        ])
        .concat(
          servers
            .filter((s) => !s.url)
            .flatMap((s) => [
              `mcp_servers.${s.name}.command=${JSON.stringify(s.command)}`,
              `mcp_servers.${s.name}.args=${JSON.stringify(s.args)}`,
              ...Object.entries(s.env ?? {}).map(([k, v]) => `mcp_servers.${s.name}.env.${k}=${JSON.stringify(v)}`),
              ...(s.passEnv?.length ? [`mcp_servers.${s.name}.env_vars=${JSON.stringify(s.passEnv)}`] : []),
              // `codex exec` has no one to approve a tool call: a tool that asks (Codex asks for tools that write or
              // reach out) is rejected ("approvals are disabled"). Shipwright attaches each server on purpose, so its
              // tools run; Rivet's own action tools still only propose a button the person clicks.
              `mcp_servers.${s.name}.default_tools_approval_mode="approve"`,
            ]),
        ),
    };
  const body = JSON.stringify(
    {
      mcpServers: Object.fromEntries(
        servers.map((s) => [
          s.name,
          s.url
            ? {
                type: 'http',
                url: s.url,
                // Claude Code expands ${VAR} from the session env: the token never lands in this file.
                ...(s.bearerEnv ? { headers: { Authorization: `Bearer \${${s.bearerEnv}}` } } : {}),
              }
            : {
                type: 'stdio',
                command: s.command,
                args: s.args,
                ...((s.env && Object.keys(s.env).length) || s.passEnv?.length
                  ? { env: { ...s.env, ...Object.fromEntries((s.passEnv ?? []).map((v) => [v, `\${${v}}`])) } }
                  : {}),
              },
        ]),
      ),
    },
    null,
    2,
  );
  // One file per distinct tool set (codegraph.json for the common case, as before).
  const name =
    servers.length === 1 && servers[0]?.name === 'codegraph'
      ? 'codegraph'
      : `${servers.map((s) => s.name).join('+')}-${createHash('sha1').update(body).digest('hex').slice(0, 8)}`;
  const file = join(dir, `${name}.json`);
  mkdirSync(dirname(file), { recursive: true });
  if (!existsSync(file) || readFileSync(file, 'utf8') !== body) writeFileSync(file, body);
  // `claude -p` denies MCP tools that are not allowed up front; allow each attached server.
  return { mcpConfigPath: file, allowedTools: servers.map((s) => `mcp__${s.name}`) };
}

/** Skills a role's prompt points at for the app's stack. */
export function skillsNote(role: string, stack: AppStack): string {
  const flutter = stack.mobile === 'flutter';
  const dev = ['mobile-dev', 'debugger', 'architect', 'qa-tests', 'reviewer'].includes(role);
  const lines: string[] = [];
  if (dev && flutter)
    lines.push(
      'Stack skills (Flutter): Riverpod v3 with code generation (riverpod_annotation + riverpod_generator, @riverpod providers, no `provider` package), go_router for navigation (typed routes where the app already uses them), and Flutter testing (unit, widget and golden tests with flutter_test; mock with mocktail). Run `dart run build_runner build --delete-conflicting-outputs` after changing annotated code.',
      'Use the Claude Code skills available for this stack (for example flutter-riverpod-expert, flutter-architecture, flutter-testing, flutter-add-widget-test, dart-flutter:flutter-setup-declarative-routing) whenever they fit the task.',
    );
  else if (dev && stack.mobile === 'react-native')
    lines.push(
      'Use the Claude Code skills available for Expo / React Native (expo-*, react-native-best-practices) whenever they fit.',
    );
  if (DESIGN_ROLES.includes(role))
    lines.push(
      "Design only in Pencil through its MCP tools, following Pencil's own guidance: call get_app_state, then read_skill, and build with execute. Shipwright adds no design skills of its own.",
    );
  if (DEVICE_ROLES.includes(role))
    lines.push(
      'Drive the device only with the `device` MCP tools: get_screen (element list) before acting, tap by ref or selector, `screen: true` on actions instead of a new get_screen, run_flow for saved flows, screenshots only for visual checks. Follow the sw-device-qa skill.',
    );
  return lines.length ? `\n\n## Skills\n${lines.map((l) => `- ${l}`).join('\n')}` : '';
}
