import { describe, expect, it } from 'vitest';
import { callbackUrl, parseLoginOutput } from './login-output';

const E = '\x1b';
// Exactly what codex-cli 0.174 prints for `codex login --device-auth` (colours included).
const DEVICE = `Welcome to Codex [v0.174.0]\r\n\r\nFollow these steps to sign in with ChatGPT using device code authorization:\r\n\r\n1. Open this link in your browser and sign in to your account\r\n   ${E}[94mhttps://auth.openai.com/codex/device${E}[0m\r\n\r\n2. Enter this one-time code (expires in 15 minutes)\r\n   ${E}[94mRY41-H2EFO${E}[0m\r\n`;
const BROWSER =
  'Starting local login server on http://localhost:1455.\nIf your browser did not open, navigate to this URL to authenticate:\n\nhttps://auth.openai.com/oauth/authorize?response_type=code&client_id=app_x&redirect_uri=http%3A%2F%2Flocalhost%3A1455%2Fauth%2Fcallback&state=s1\n\nOn a remote or headless machine? Use `codex login --device-auth` instead.\n';

describe('login output', () => {
  it('reads the device link and code through colour codes', () => {
    const r = parseLoginOutput(DEVICE, true);
    expect(r.url).toBe('https://auth.openai.com/codex/device');
    expect(r.code).toBe('RY41-H2EFO');
    expect(r.deviceUnavailable).toBe(false);
    expect(r.text).not.toContain(E);
  });

  it('notices when a code sign-in fell back to the browser flow', () => {
    const r = parseLoginOutput(BROWSER, true);
    expect(r.deviceUnavailable).toBe(true);
    expect(r.code).toBeNull();
    expect(r.callbackPort).toBe(1455);
    expect(r.url).toMatch(/^https:\/\/auth\.openai\.com\/oauth\/authorize\?/);
  });

  it('accepts only the localhost callback address with a code', () => {
    expect(callbackUrl('http://localhost:1455/auth/callback?code=abc&state=s1', 1455)).toEqual({
      url: 'http://127.0.0.1:1455/auth/callback?code=abc&state=s1',
    });
    expect(callbackUrl('https://evil.example/auth/callback?code=abc', 1455)).toHaveProperty('error');
    expect(callbackUrl('http://localhost:1455/auth/callback', 1455)).toHaveProperty('error');
    expect(callbackUrl('http://localhost:9999/auth/callback?code=a', 1455)).toHaveProperty('error');
    expect(callbackUrl('not a url', 1455)).toHaveProperty('error');
  });
});
