import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { harness } from '@shipwright/shared';
import { describe, expect, it } from 'vitest';
import {
  compareVersions,
  credentialStamp,
  fetchLatest,
  harnessDetector,
  installerOf,
  loginEnvVar,
  parseOllamaList,
  runnable,
  updateCommand,
} from './harness';

const H = (id: string) => harness(id)!;

describe('harness installs', () => {
  it('tells the installer from the real path', () => {
    expect(installerOf('/home/u/.local/share/claude/versions/2.1.341', H('claude'))).toEqual({
      kind: 'official',
      label: 'Official installer',
    });
    expect(
      installerOf('/home/u/.nvm/versions/node/v22.22.0/lib/node_modules/@openai/codex/bin/codex.js', H('codex')),
    ).toEqual({ kind: 'npm', label: 'npm global · node v22.22.0' });
    expect(
      installerOf('/home/u/.bun/install/global/node_modules/opencode-ai/bin/opencode.exe', H('opencode')).kind,
    ).toBe('bun');
    expect(installerOf('/usr/local/bin/ollama', H('ollama')).kind).toBe('script');
    expect(installerOf('/home/u/.kimi-code/bin/kimi', H('kimi')).kind).toBe('official');
  });

  it('updates the way it was installed, and never runs root scripts', () => {
    expect(updateCommand(H('codex'), { kind: 'npm', label: '' })).toBe('npm install -g @openai/codex@latest');
    expect(updateCommand(H('opencode'), { kind: 'bun', label: '' })).toBe('bun add -g opencode-ai@latest');
    expect(updateCommand(H('claude'), { kind: 'official', label: '' })).toBe('claude update');
    expect(updateCommand(H('gemini'), null)).toBe('npm install -g @google/gemini-cli');
    expect(runnable(H('ollama'), H('ollama').install)).toBe(false);
    expect(runnable(H('codex'), 'sudo npm i -g @openai/codex')).toBe(false);
    expect(runnable(H('codex'), 'npm install -g @openai/codex@latest')).toBe(true);
  });

  it('compares versions and reads ollama list', () => {
    expect(compareVersions('2.1.342', '2.1.341')).toBe(1);
    expect(compareVersions('v0.22.0', '0.22.0')).toBe(0);
    expect(compareVersions('1.9.0', '1.19.5')).toBe(-1);
    expect(
      parseOllamaList(
        'NAME            ID              SIZE      MODIFIED\nqwen3:0.6b      7df6b6e09427    522 MB    2 days ago\n',
      ),
    ).toEqual(['qwen3:0.6b']);
    expect(parseOllamaList('NAME    ID    SIZE    MODIFIED\n')).toEqual([]);
  });

  it('reads the latest version from the registry, and returns null offline', async () => {
    const ok = (async () => new Response(JSON.stringify({ version: '0.30.0' }))) as unknown as typeof fetch;
    expect(await fetchLatest(H('gemini'), ok)).toBe('0.30.0');
    const gh = (async () => new Response(JSON.stringify({ tag_name: 'v0.23.1' }))) as unknown as typeof fetch;
    expect(await fetchLatest(H('ollama'), gh)).toBe('0.23.1');
    const offline = (async () => {
      throw new TypeError('fetch failed');
    }) as unknown as typeof fetch;
    expect(await fetchLatest(H('codex'), offline)).toBeNull();
    expect(await fetchLatest(H('droid'), ok)).toBeNull();
  });

  it('detects a launcher that is not the CLI and an install off PATH', async () => {
    const exec = async (cmd: string) =>
      cmd.endsWith('copilot')
        ? { ok: false, stdout: 'GitHub Copilot CLI was not found.', stderr: '' }
        : { ok: true, stdout: '0.50.0', stderr: '' };
    const detect = harnessDetector(
      (n) => (n === 'copilot' ? '/usr/bin/copilot' : n === 'codex' ? '/opt/x/codex' : null),
      (n) => n === 'copilot',
      exec,
    );
    const all = await detect();
    expect(all.find((d) => d.id === 'copilot')).toMatchObject({ launcherOnly: true, version: null });
    expect(all.find((d) => d.id === 'codex')).toMatchObject({ version: '0.50.0', onPath: false });
    expect(all.find((d) => d.id === 'gemini')).toMatchObject({ path: null });
  });
});

describe('login folders', () => {
  it('a credential file or a non-empty credential folder means signed in', () => {
    const dir = mkdtempSync(join(tmpdir(), 'sw-h-'));
    expect(credentialStamp('kimi_login', dir)).toBe(0);
    mkdirSync(join(dir, 'credentials'));
    expect(credentialStamp('kimi_login', dir)).toBe(0);
    writeFileSync(join(dir, 'credentials', 'kimi-code.json'), '{}');
    expect(credentialStamp('kimi_login', dir)).toBeGreaterThan(0);
    writeFileSync(join(dir, 'oauth_creds.json'), '{}');
    expect(credentialStamp('gemini_login', dir)).toBeGreaterThan(0);
  });

  it('points each login command at its own folder', () => {
    expect(loginEnvVar('gemini', '/sw/accounts/a/.gemini')).toEqual(['GEMINI_CLI_HOME', '/sw/accounts/a']);
    expect(loginEnvVar('opencode', '/sw/accounts/b/data/opencode')).toEqual(['XDG_DATA_HOME', '/sw/accounts/b/data']);
    expect(loginEnvVar('kimi', '/sw/accounts/c')).toEqual(['KIMI_CODE_HOME', '/sw/accounts/c']);
  });
});
