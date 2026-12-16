import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { simulatedPhone } from '../__fixtures__/phone';
import { riskyApk } from '../audit/testing';
import { answerAsk, LiveLog, liveSessions, pendingAsks } from '../control';
import { Device } from '../device';
import { readRuns } from '../docs';
import { handleRpc } from './server';
import { buildTools, latestApk, type ToolProfile } from './tools';

const tmp = () => mkdtempSync(join(tmpdir(), 'sw-mcp-'));

function setup(
  profile: ToolProfile = 'device',
  devices = 'List of devices attached\nemulator-5554 device model:Pixel_8\n',
) {
  const cwd = tmp();
  const control = tmp();
  const phone = simulatedPhone({ devices });
  const live = new LiveLog(control, { cwd, profile });
  const tools = buildTools({
    device: new Device(phone.runner, { sleep: async () => undefined }),
    cwd,
    control,
    profile,
    live,
    liveShots: false,
    askTimeoutMs: 5000,
  });
  const call = async (name: string, args: Record<string, unknown> = {}) => {
    const r = await handleRpc(
      { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } },
      tools,
      (n, a, res, ms) => live.call({ tool: n, summary: JSON.stringify(a), ok: !res.isError, ms }, null),
    );
    const result = r?.result as { content: { type: string; text?: string; data?: string }[]; isError?: boolean };
    return {
      ...result,
      text: result.content
        .filter((c) => c.type === 'text')
        .map((c) => c.text)
        .join('\n'),
    };
  };
  return { cwd, control, phone, tools, call, live };
}

describe('device MCP server', () => {
  it('speaks MCP: initialize, tools/list, unknown tools and methods', async () => {
    const { tools } = setup();
    const init = await handleRpc(
      { jsonrpc: '2.0', id: 0, method: 'initialize', params: { protocolVersion: '2025-06-18' } },
      tools,
    );
    expect(init?.result).toMatchObject({ protocolVersion: '2025-06-18', serverInfo: { name: 'shipwright-device' } });
    expect(await handleRpc({ jsonrpc: '2.0', method: 'notifications/initialized' }, tools)).toBeNull();
    const list = (await handleRpc({ jsonrpc: '2.0', id: 2, method: 'tools/list' }, tools))?.result as {
      tools: { name: string }[];
    };
    expect(list.tools.map((t) => t.name)).toContain('run_flow');
    expect(
      await handleRpc({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'nope' } }, tools),
    ).toMatchObject({
      error: { code: -32602 },
    });
    expect(await handleRpc({ jsonrpc: '2.0', id: 4, method: 'resources/list' }, tools)).toMatchObject({
      error: { code: -32601 },
    });
  });

  it('gives each role only its tools', () => {
    const names = (p: ToolProfile) => setup(p).tools.map((t) => t.name);
    expect(names('cases')).toEqual(['save_flow', 'save_test_cases', 'ask_user', 'request_approval']);
    expect(names('audit')).toEqual(['report_bug', 'ask_user', 'build_audit']);
    expect(names('device')).toHaveLength(20);
    // The whole tool list stays small: it is sent with every request.
    expect(JSON.stringify(setup().tools.map((t) => [t.name, t.description, t.inputSchema])).length).toBeLessThan(
      16_000,
    );
  });

  it('describes the screen token-lean and taps by ref', async () => {
    const { call, phone } = setup();
    expect((await call('list_devices')).text).toMatch(
      /emulator-5554 · Pixel 8 \(emulator\) · Android 15 \(API 35\) · 1080×2400 · battery 87%/,
    );
    const screen = await call('get_screen');
    expect(screen.text).toMatch(
      /^<untrusted source="app-screen">\napp com\.example\.pantry · \.MainActivity · \d+ elements/,
    );
    expect(screen.text).toContain('e5 FrameLayout "Sign in" @540,1070 tap → id=btn_sign_in');
    expect(screen.content.some((c) => c.type === 'image')).toBe(false);
    const tap = await call('tap', { ref: 'e5', screen: true });
    expect(tap.text).toMatch(/^Tapped e5 FrameLayout "Sign in"/);
    expect(tap.text).toContain('Welcome, Asha');
    expect(phone.state.screen).toBe('home');
    // With screen: true the refs are the new screen's; after a plain action they reset.
    expect((await call('tap', { ref: 'e5' })).text).toMatch(/e5 is not on the last screen/);
    await call('press', { key: 'BACK' });
    expect((await call('tap', { ref: 'e1' })).text).toMatch(/call get_screen first/);
    const withShot = await call('get_screen', { screenshot: true });
    expect(withShot.content[0]).toMatchObject({ type: 'image', mimeType: 'image/png' });
  });

  it('types into a field, waits, asserts several elements in one dump, reads logcat', async () => {
    const { call, phone } = setup();
    await call('type_text', { selector: '~Email', text: 'qa@example.com', submit: true });
    expect(phone.state.typed).toEqual(['qa@example.com']);
    const ok = await call('assert_visible', { selectors: ['~Email', 'text=Sign in', 'Checkout'] });
    expect(ok.isError).toBe(true);
    expect(ok.text).toMatch(/^2\/3 visible\n✔ ~Email\n✔ text=Sign in\n✖ Checkout/);
    expect((await call('wait_for', { selector: 'text=Sign in', timeoutMs: 0 })).text).toMatch(/is on screen/);
    expect((await call('logcat', { level: 'E' })).text).toContain('FATAL EXCEPTION');
  });

  it('runs saved flows in one call and records the run', async () => {
    const { call, cwd } = setup();
    mkdirSync(join(cwd, 'docs/07-tests/flows'), { recursive: true });
    writeFileSync(
      join(cwd, 'docs/07-tests/flows/auth.yaml'),
      'name: Sign in\nappId: com.example.pantry\nac: [AC-auth-01]\n---\n- launchApp\n- tapOn: id=btn_sign_in\n- assertVisible: Welcome, Asha\n',
    );
    const r = await call('run_flow');
    expect(r.text).toContain('1/1 flows passed');
    expect(r.text).toContain('✔ Sign in (AC-auth-01)');
    expect(readRuns(cwd)[0]).toMatchObject({
      source: 'agent',
      model: 'Pixel 8',
      flows: [{ name: 'Sign in', status: 'passed' }],
    });
    const inline = await call('run_flow', {
      yaml: 'name: Add item\nac: [AC-pantry-01]\n---\n- assertVisible: { desc: Add item, timeout: 0 }',
      save: true,
    });
    expect(inline.text).toContain('✔ Add item');
    expect(existsSync(join(cwd, 'docs/07-tests/flows/ac-pantry-01.yaml'))).toBe(true);
  });

  it('files a bug with a screenshot and saves test cases', async () => {
    const { call, cwd } = setup();
    const bug = await call('report_bug', {
      title: 'Sign in crashes offline',
      module: 'auth',
      severity: 'critical',
      steps: ['Airplane mode on', 'Tap Sign in'],
      expected: 'Offline message',
      actual: 'App closes',
    });
    expect(bug.text).toMatch(
      /^Bug saved: docs\/08-bugs\/auth-sign-in-crashes-offline\.md \(screenshot \.shipwright\/device\/shots\/bug-/,
    );
    const md = readFileSync(join(cwd, 'docs/08-bugs/auth-sign-in-crashes-offline.md'), 'utf8');
    expect(md).toContain('severity: high\npriority: critical');
    expect(md).toContain('device: Pixel 8');
    expect(md).toContain('pantry list was null');
    const saved = await call('save_test_cases', {
      cases: [{ title: 'Valid sign in', module: 'auth', steps: ['Open'], expected: 'Home' }],
    });
    expect(saved.text).toBe('Saved 1 test case(s): TC_AUTH_001');
  });

  it('asks the user through the control folder and returns the answer', async () => {
    const { call, control, cwd } = setup('cases');
    const pending = call('ask_user', { question: 'Which test account?', options: ['qa1', 'qa2'] });
    let asks = pendingAsks(control);
    for (let i = 0; i < 50 && !asks.length; i++) {
      await new Promise((r) => setTimeout(r, 20));
      asks = pendingAsks(control);
    }
    expect(asks[0]).toMatchObject({ kind: 'question', title: 'Which test account?', options: ['qa1', 'qa2'], cwd });
    answerAsk(control, asks[0]?.id as string, 'qa2');
    expect((await pending).text).toBe('The user answered: qa2');
    expect(pendingAsks(control)).toEqual([]);
  });

  it('audits an APK build and writes the report', async () => {
    const { call, cwd } = setup('audit');
    mkdirSync(join(cwd, 'build/app/outputs/flutter-apk'), { recursive: true });
    writeFileSync(join(cwd, 'build/app/outputs/flutter-apk/app-release.apk'), riskyApk());
    expect(latestApk(cwd)).toMatch(/app-release\.apk$/);
    const r = await call('build_audit');
    expect(r.text).toMatch(/^<untrusted source="build-audit">\nBuild audit audit_/);
    expect(r.text).toContain('DEBUGGABLE');
    expect(readFileSync(join(cwd, 'docs/09-build-audit.md'), 'utf8')).toMatch(
      /^---\nstatus: done\nowner: security\n---\n# Build audit/,
    );
  });

  it('shows its calls in the live view until it closes', async () => {
    const { call, control, live } = setup();
    await call('list_devices');
    const [l] = liveSessions(control);
    expect(l?.calls.map((c) => c.tool)).toEqual(['list_devices']);
    live.close();
    expect(liveSessions(control)).toEqual([]);
  });
});
