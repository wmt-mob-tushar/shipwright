import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DEFAULT_STACK } from '@shipwright/library';
import { describe, expect, it } from 'vitest';
import {
  codexPluginOverride,
  type McpServer,
  mcpLaunch,
  mcpOverview,
  skillsNote,
  TOOL_DEFAULTS,
  type ToolSetting,
  toggleToolRole,
  toolPlan,
  toolsFor,
} from './tools';

const codegraph: McpServer = { name: 'codegraph', command: '/bin/codegraph', args: ['serve', '--mcp'] };
const SCRIPT = '/app/out/main/device-mcp.js';
const deviceMcp = { command: '/app/shipwright', script: SCRIPT, control: '/home/u/.shipwright/device' };
const deps = (settings: Partial<Record<ToolSetting, unknown>> = {}, present: string[] = []) => ({
  // biome-ignore lint/suspicious/noExplicitAny: settings are loosely typed like the store's
  setting: (k: ToolSetting) => (k in settings ? settings[k] : TOOL_DEFAULTS[k]) as any,
  resolveBin: (n: string) => (n === 'node' ? '/usr/bin/node' : null),
  exists: (p: string) => present.includes(p),
  codegraph,
  deviceMcp,
});

describe('per-role tools', () => {
  it('gives every role CodeGraph, designers Pencil and QA, security and store the built-in device server', () => {
    const all = [TOOL_DEFAULTS['tools.pencil.command'], SCRIPT];
    // Every role without the device server gets the ask tools (questions reach you as Needs you + Pipeline).
    expect(toolsFor('mobile-dev', deps({}, all)).map((s) => s.name)).toEqual(['codegraph', 'ask']);
    const pencil = toolsFor('screens', deps({}, all));
    expect(pencil.map((s) => s.name)).toEqual(['codegraph', 'pencil', 'ask']);
    expect(pencil[1]?.args).toEqual(['--app', 'desktop', '--agent', 'claudeCodeCLI']);
    const qa = toolsFor('qa-device', deps({ 'device.serial': 'emulator-5554' }, all));
    expect(qa.map((s) => s.name)).toEqual(['codegraph', 'device']);
    expect(qa[1]).toMatchObject({ command: '/app/shipwright', args: [SCRIPT] });
    expect(qa[1]?.env).toEqual({
      ELECTRON_RUN_AS_NODE: '1',
      SHIPWRIGHT_DEVICE_CONTROL: '/home/u/.shipwright/device',
      SHIPWRIGHT_DEVICE_PROFILE: 'device',
      SHIPWRIGHT_DEVICE_SERIAL: 'emulator-5554',
      // Builds are tested on a real phone unless the owner allows emulators.
      SHIPWRIGHT_DEVICE_PHYSICAL_ONLY: '1',
      // Its ask_user questions say who asks; it waits 30 minutes for an answer.
      SHIPWRIGHT_ASK_ROLE: 'qa-device',
      SHIPWRIGHT_ASK_TIMEOUT_MIN: '30',
    });
    expect(
      toolsFor('qa-device', deps({ 'devices.allowEmulator': 'true' }, all)).find((x) => x.name === 'device')?.env
        ?.SHIPWRIGHT_DEVICE_PHYSICAL_ONLY,
    ).toBe('0');
    // Each role gets only the device tools its job needs; nobody needs MobPilot or its API.
    const profile = (r: string) =>
      toolsFor(r, deps({}, all)).find((x) => x.name === 'device')?.env?.SHIPWRIGHT_DEVICE_PROFILE;
    expect(['qa-device', 'qa-flow', 'security', 'store', 'mobile-dev'].map(profile)).toEqual([
      'device',
      'cases',
      'audit',
      'audit',
      undefined,
    ]);
    expect(JSON.stringify(TOOL_DEFAULTS)).not.toMatch(/mobpilot|8686/i);
  });

  it('leaves out a tool whose binary (or server script) is missing', () => {
    expect(toolsFor('design-system', deps()).map((s) => s.name)).toEqual(['codegraph']);
    expect(toolsFor('qa-device', deps()).map((s) => s.name)).toEqual(['codegraph']);
    expect(toolsFor('qa-device', { ...deps(), codegraph: null })).toEqual([]);
  });

  it('reads commands from settings, including an external device server', () => {
    const custom = toolsFor(
      'screens',
      deps({ 'tools.pencil.command': '/opt/pen', 'tools.pencil.args': ['--x'] }, ['/opt/pen']),
    );
    expect(custom[1]).toEqual({ name: 'pencil', command: '/opt/pen', args: ['--x'] });
    const ext = toolsFor(
      'qa-device',
      deps({ 'tools.device.command': 'node', 'tools.device.args': ['/opt/other-mcp.mjs'] }),
    ).find((x) => x.name === 'device');
    expect(ext).toEqual({
      name: 'device',
      command: '/usr/bin/node',
      args: ['/opt/other-mcp.mjs'],
      env: { SHIPWRIGHT_DEVICE_PROFILE: 'device', SHIPWRIGHT_DEVICE_PHYSICAL_ONLY: '1' },
    });
  });

  it('writes one --mcp-config file for Claude and allows its servers', () => {
    const dir = mkdtempSync(join(tmpdir(), 'mcp-'));
    const servers: McpServer[] = [
      codegraph,
      { name: 'device', command: 'node', args: ['b.mjs'], env: { SHIPWRIGHT_DEVICE_PROFILE: 'device' } },
    ];
    const out = mcpLaunch(servers, 'claude', dir);
    expect(out.allowedTools).toEqual(['mcp__codegraph', 'mcp__device']);
    const cfg = JSON.parse(readFileSync(out.mcpConfigPath as string, 'utf8'));
    expect(cfg.mcpServers.device).toEqual({
      type: 'stdio',
      command: 'node',
      args: ['b.mjs'],
      env: { SHIPWRIGHT_DEVICE_PROFILE: 'device' },
    });
    expect(mcpLaunch([codegraph], 'claude', dir).mcpConfigPath).toBe(join(dir, 'codegraph.json'));
    expect(mcpLaunch([], 'claude', dir)).toEqual({});
  });

  it('passes the same servers to Codex as -c overrides', () => {
    const out = mcpLaunch(
      [
        { name: 'pencil', command: '/opt/pen', args: ['--app', 'desktop'] },
        { name: 'device', command: 'node', args: ['b.mjs'], env: { SHIPWRIGHT_DEVICE_PROFILE: 'cases' } },
      ],
      'codex',
      '/unused',
    );
    expect(out.codexConfig).toEqual([
      'mcp_servers.pencil.command="/opt/pen"',
      'mcp_servers.pencil.args=["--app","desktop"]',
      // codex exec can't ask anyone: attached servers' tools are approved, or every call is rejected.
      'mcp_servers.pencil.default_tools_approval_mode="approve"',
      'mcp_servers.device.command="node"',
      'mcp_servers.device.args=["b.mjs"]',
      'mcp_servers.device.env.SHIPWRIGHT_DEVICE_PROFILE="cases"',
      'mcp_servers.device.default_tools_approval_mode="approve"',
    ]);
  });

  it("lists the stack's skills for developers, Pencil's own guidance for designers and the device rules for QA", () => {
    const dev = skillsNote('mobile-dev', DEFAULT_STACK);
    expect(dev).toMatch(/Riverpod v3 with code generation/);
    expect(dev).toMatch(/go_router/);
    expect(dev).toMatch(/Claude Code skills/);
    const design = skillsNote('screens', DEFAULT_STACK);
    expect(design).toMatch(/get_app_state, then read_skill/);
    expect(design).not.toMatch(/ui-ux-pro-max|interface-design/);
    expect(skillsNote('qa-device', DEFAULT_STACK)).toMatch(/`device` MCP tools: get_screen .*sw-device-qa skill/);
    expect(skillsNote('qa-flow', DEFAULT_STACK)).toBe('');
  });
});

describe('Context7', () => {
  const withNpx = (settings: Partial<Record<ToolSetting, unknown>> = {}) => ({
    ...deps(settings),
    resolveBin: (n: string) => (n === 'npx' ? '/usr/bin/npx' : n === 'node' ? '/usr/bin/node' : null),
  });

  it('is attached to developer roles when npx is on PATH, and to no one else', () => {
    const dev = toolsFor('mobile-dev', withNpx());
    expect(dev.map((s) => s.name)).toEqual(['codegraph', 'context7']);
    expect(dev[1]).toEqual({ name: 'context7', command: '/usr/bin/npx', args: ['-y', '@upstash/context7-mcp'] });
    expect(toolsFor('marketing', withNpx()).map((s) => s.name)).toEqual(['codegraph']);
    // No npx: skipped, the launch still works.
    expect(toolsFor('mobile-dev', deps()).map((s) => s.name)).toEqual(['codegraph']);
  });

  it('is on for the tech lead by default and passes the optional API key from the session env, never a file', () => {
    expect(toolsFor('tech-lead', withNpx()).map((s) => s.name)).toContain('context7');
    const keyed = toolsFor('mobile-dev', { ...withNpx(), hasSecret: (n: string) => n === 'CONTEXT7_API_KEY' });
    expect(keyed[1]?.passEnv).toEqual(['CONTEXT7_API_KEY']);
    const dir = mkdtempSync(join(tmpdir(), 'mcp-'));
    const claude = mcpLaunch(keyed, 'claude', dir);
    const body = readFileSync(claude.mcpConfigPath as string, 'utf8');
    // biome-ignore lint/suspicious/noTemplateCurlyInString: Claude Code expands ${VAR} in its MCP config
    expect(JSON.parse(body).mcpServers.context7.env).toEqual({ CONTEXT7_API_KEY: '${CONTEXT7_API_KEY}' });
    expect(mcpLaunch(keyed, 'codex', dir).codexConfig).toContain('mcp_servers.context7.env_vars=["CONTEXT7_API_KEY"]');
    // Without a key nothing is passed.
    expect(toolsFor('mobile-dev', withNpx())[1]?.passEnv).toBeUndefined();
  });

  it('follows the roles setting (empty list = off)', () => {
    expect(toolsFor('mobile-dev', withNpx({ 'tools.context7.roles': [] })).map((s) => s.name)).toEqual(['codegraph']);
    expect(toolsFor('pm', withNpx({ 'tools.context7.roles': ['pm'] })).map((s) => s.name)).toContain('context7');
  });

  it('explains per role which tools are on and why', () => {
    const plan = toolPlan('mobile-dev', { ...withNpx(), codegraphBin: '/bin/codegraph' });
    expect(plan.map((p) => [p.name, p.on])).toEqual([
      ['codegraph', true],
      ['context7', true],
      ['pencil', false],
      ['ask', false],
      ['device', false],
    ]);
    expect(plan[1]?.command).toBe('/usr/bin/npx -y @upstash/context7-mcp');
    expect(plan[2]?.note).toBe('Design roles only');
    const off = toolPlan('mobile-dev', { ...deps(), codegraphBin: null });
    expect(off[0]?.note).toBe('codegraph is not on PATH');
    expect(off[1]?.note).toBe('npx is not on PATH');
  });
});

describe('MCP servers per role', () => {
  const all = [TOOL_DEFAULTS['tools.pencil.command'], SCRIPT];

  it('attaches a server only to the roles in its list', () => {
    const d = deps(
      { 'tools.pencil.roles': ['screens'], 'tools.codegraph.roles': ['mobile-dev'], 'tools.ask.roles': [] },
      all,
    );
    expect(toolsFor('design-system', d).map((s) => s.name)).toEqual([]);
    expect(toolsFor('screens', d).map((s) => s.name)).toEqual(['pencil']);
    expect(toolsFor('mobile-dev', d).map((s) => s.name)).toEqual(['codegraph']);
  });

  it('turns a server on or off for one role', () => {
    expect(toggleToolRole(['screens'], 'design-system', true, [])).toEqual(['design-system', 'screens']);
    expect(toggleToolRole(['screens', 'x'], 'screens', false, [])).toEqual(['x']);
    expect(toggleToolRole(['*'], 'pm', false, ['pm', 'qa', 'dev'])).toEqual(['dev', 'qa']);
    expect(toggleToolRole(['*'], 'pm', true, ['pm'])).toEqual(['*']);
  });

  it('lists every server with the roles that use it; unused ones are launched for no one', () => {
    const d = { ...deps({ 'tools.device.roles': [] }, all), codegraphBin: '/bin/codegraph' };
    const o = mcpOverview(['mobile-dev', 'screens', 'qa-device'], d);
    expect(o.map((x) => [x.name, x.roles])).toEqual([
      ['codegraph', ['mobile-dev', 'screens', 'qa-device']],
      ['context7', ['mobile-dev']],
      ['pencil', ['screens']],
      // The device server is off for everyone here, so qa-device asks through the ask server.
      ['ask', ['mobile-dev', 'screens', 'qa-device']],
      ['device', []],
    ]);
    expect(o.find((x) => x.name === 'pencil')?.available).toBe(true);
    expect(o.find((x) => x.name === 'context7')?.available).toBe(false);
    expect(toolsFor('qa-device', { ...d, codegraph }).map((s) => s.name)).toEqual(['codegraph', 'ask']);
    const plan = toolPlan('qa-device', d);
    expect(plan.find((p) => p.name === 'device')).toMatchObject({
      on: false,
      wanted: false,
      note: 'QA, security and store only',
    });
  });

  it('turns off a Codex plugin that duplicates an attached server, keeping the other plugins as they are', () => {
    const toml = [
      'model = "gpt-6.2-sol"',
      '[plugins."browser@openai-bundled"]',
      'enabled = true',
      '[plugins."context7@claude-plugins-official"]',
      'enabled = true',
      '[plugins."figma@claude-plugins-official"]',
      'enabled = false',
      '[mcp_servers.localnest]',
      'command = "npx"',
    ].join('\n');
    expect(codexPluginOverride(toml, ['codegraph', 'context7'])).toBe(
      'plugins={"browser@openai-bundled"={enabled=true},"context7@claude-plugins-official"={enabled=false},"figma@claude-plugins-official"={enabled=false}}',
    );
    // Nothing to turn off: no override at all.
    expect(codexPluginOverride(toml, ['codegraph'])).toBeNull();
    expect(codexPluginOverride(null, ['context7'])).toBeNull();
  });
});
