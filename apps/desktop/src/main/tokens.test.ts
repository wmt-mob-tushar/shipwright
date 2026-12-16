import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildLaunch } from '@shipwright/sessions';
import type { Account } from '@shipwright/shared';
import { describe, expect, it } from 'vitest';
import {
  accountHasRtkHook,
  promptRules,
  RTK_PROMPT_LINE,
  TERSE_RULE,
  TOKEN_DEFAULTS,
  type TokenOptions,
  tokenLaunch,
  tokenOptions,
} from './tokens';
import { type McpServer, TOOL_DEFAULTS, type ToolSetting, toolsFor } from './tools';

const on: TokenOptions = { terse: true, rtkBin: '/opt/bin/rtk', strictMcp: true, isolateUser: true };
const tmp = () => mkdtempSync(join(tmpdir(), 'tok-'));

describe('terse output and RTK prompt rules', () => {
  it('adds the terse rule for every CLI and the rtk line only for Codex', () => {
    expect(promptRules('claude', on)).toEqual([TERSE_RULE]);
    expect(promptRules('codex', on)).toEqual([TERSE_RULE, RTK_PROMPT_LINE]);
    expect(promptRules('codex', { ...on, terse: false, rtkBin: null })).toEqual([]);
  });

  it('keeps deliverables out of terse mode', () => {
    for (const w of [
      'PRD',
      'architecture',
      'module contracts',
      'design docs',
      'verdict',
      'user-facing copy',
      'code',
      'commit messages',
    ])
      expect(TERSE_RULE).toContain(w);
    expect(TERSE_RULE).toMatch(/NOT for deliverables/);
    expect(RTK_PROMPT_LINE).toContain('rtk git status');
  });
});

describe('token launch flags', () => {
  it('Claude: RTK hook settings file, strict MCP, project/local settings only, no dynamic sections', () => {
    const dir = tmp();
    const t = tokenLaunch({ cli: 'claude', configDir: null, dir, options: on });
    expect(t).toMatchObject({
      strictMcpConfig: true,
      settingSources: 'project,local',
      excludeDynamicSections: true,
      settingsPath: join(dir, 'rtk-hook.json'),
    });
    const hook = JSON.parse(readFileSync(join(dir, 'rtk-hook.json'), 'utf8'));
    expect(hook.hooks.PreToolUse[0]).toEqual({
      matcher: 'Bash',
      hooks: [{ type: 'command', command: '/opt/bin/rtk hook claude' }],
    });
  });

  it('never writes the account config; skips a second hook only when user settings still load', () => {
    const cfg = tmp();
    const userSettings = JSON.stringify({
      hooks: { PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: 'rtk hook claude' }] }] },
    });
    writeFileSync(join(cfg, 'settings.json'), userSettings);
    expect(accountHasRtkHook(cfg)).toBe(true);
    expect(accountHasRtkHook(tmp())).toBe(false);
    const dir = tmp();
    // User settings load (isolateUser off) and already run rtk: no second hook.
    expect(
      tokenLaunch({ cli: 'claude', configDir: cfg, dir, options: { ...on, isolateUser: false } }).settingsPath,
    ).toBe(undefined);
    // Isolated from user settings: Shipwright's own hook is the only one.
    expect(tokenLaunch({ cli: 'claude', configDir: cfg, dir, options: on }).settingsPath).toBe(
      join(dir, 'rtk-hook.json'),
    );
    expect(readFileSync(join(cfg, 'settings.json'), 'utf8')).toBe(userSettings);
  });

  it('Codex gets no Claude flags; RTK off gives no hook', () => {
    expect(tokenLaunch({ cli: 'codex', configDir: null, dir: tmp(), options: on })).toEqual({});
    const t = tokenLaunch({ cli: 'claude', configDir: null, dir: tmp(), options: { ...on, rtkBin: null } });
    expect(t.settingsPath).toBeUndefined();
  });

  it('turns into the claude command line', () => {
    const dir = tmp();
    const t = tokenLaunch({ cli: 'claude', configDir: null, dir, options: on });
    const account: Account = {
      id: 'a',
      kind: 'claude_login',
      label: 'A',
      owner: 'you',
      configDir: null,
      keyName: null,
      plan: null,
      health: 'healthy',
      coolingUntil: null,
      reservePct: 0,
      slotsMax: 2,
      monthCapUsd: null,
    };
    const l = buildLaunch({
      mode: 'new',
      account,
      modelId: 'sonnet',
      effort: 'medium',
      cwd: dir,
      sessionId: 's',
      name: 'n',
      mcpConfigPath: '/m.json',
      ...t,
    });
    expect(l.display).toContain('--strict-mcp-config');
    expect(l.display).toContain('--setting-sources project,local');
    expect(l.display).toContain(`--settings ${join(dir, 'rtk-hook.json')}`);
    expect(l.display).toContain('--exclude-dynamic-system-prompt-sections');
  });

  it('reads settings: rtk null = on when installed, false = off', () => {
    const get = (over: Record<string, unknown>) => (k: keyof typeof TOKEN_DEFAULTS) =>
      k in over ? over[k] : TOKEN_DEFAULTS[k];
    // Terse output is off unless turned on explicitly (it lowered the quality of agents' work).
    expect(tokenOptions(get({}), () => '/x/rtk')).toEqual({ ...on, terse: false, rtkBin: '/x/rtk' });
    expect(tokenOptions(get({ 'tokens.terse': true }), () => null).terse).toBe(true);
    expect(tokenOptions(get({}), () => null).rtkBin).toBeNull();
    expect(tokenOptions(get({ 'tokens.rtk': false }), () => '/x/rtk').rtkBin).toBeNull();
    expect(tokenOptions(get({ 'tokens.terse': false, 'tokens.isolateUser': false }), () => null)).toMatchObject({
      terse: false,
      isolateUser: false,
    });
  });
});

describe('MCP trim', () => {
  const codegraph: McpServer = { name: 'codegraph', command: '/bin/codegraph', args: ['serve', '--mcp'] };
  const all = [TOOL_DEFAULTS['tools.pencil.command'], '/app/out/main/device-mcp.js'];
  const deps = {
    deviceMcp: { command: '/app/shipwright', script: '/app/out/main/device-mcp.js', control: '/tmp/device' },
    // biome-ignore lint/suspicious/noExplicitAny: settings are loosely typed like the store's
    setting: (k: ToolSetting) => TOOL_DEFAULTS[k] as any,
    resolveBin: (n: string) => (n === 'node' ? '/usr/bin/node' : null),
    exists: (p: string) => all.includes(p),
    codegraph,
  };
  it('loads CodeGraph once per role; Pencil only for designers and the device server only for QA, security and store', () => {
    const roles = [
      'analyst-a',
      'pm',
      'architect',
      'mobile-dev',
      'qa-tests',
      'reviewer',
      'security',
      'design-system',
      'screens',
      'qa-device',
    ];
    for (const r of roles) {
      const names = toolsFor(r, deps).map((s) => s.name);
      expect(names.filter((n) => n === 'codegraph')).toHaveLength(1);
      expect(names.includes('pencil')).toBe(['design-system', 'screens'].includes(r));
      expect(names.includes('device')).toBe(['qa-device', 'security'].includes(r));
    }
  });
});

it('keeps generated settings under the given folder', () => {
  const dir = join(tmp(), 'claude');
  mkdirSync(dir, { recursive: true });
  tokenLaunch({ cli: 'claude', configDir: null, dir, options: on });
  expect(readFileSync(join(dir, 'rtk-hook.json'), 'utf8')).toContain('hook claude');
});
