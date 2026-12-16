/** Reads what `codex login` / `claude auth login` print while a sign-in is in progress. */
export interface LoginOutput {
  /** Output without ANSI colour codes. */
  text: string;
  /** The page to open: the device page for a code sign-in, otherwise the sign-in link. */
  url: string | null;
  /** One-time code to enter on the device page (Codex `--device-auth`). */
  code: string | null;
  /** Port of the CLI's local callback server (browser sign-in), e.g. 1455. */
  callbackPort: number | null;
  /** A code sign-in was asked for but the CLI fell back to the browser flow (device code is off for the account). */
  deviceUnavailable: boolean;
}

// biome-ignore lint/suspicious/noControlCharactersInRegex: strips ANSI colour codes from CLI output
const ANSI = /\x1b\[[0-9;?]*[A-Za-z]|\x1b\][^\x07]*\x07|\r/g;

export function parseLoginOutput(raw: string, wantedDevice = false): LoginOutput {
  const text = raw.replace(ANSI, '');
  const urls = [...text.matchAll(/https:\/\/[^\s"'<>]+/g)].map((m) => m[0].replace(/[)\].,]+$/, ''));
  const device = urls.find((u) => /\/device\b/.test(u)) ?? null;
  const signIn = urls.find((u) => /oauth\/authorize|\/authorize\?/.test(u)) ?? null;
  const code = device ? (text.match(/\b([A-Z0-9]{4}-[A-Z0-9]{4,6})\b/)?.[1] ?? null) : null;
  const port = Number(text.match(/login server on https?:\/\/(?:localhost|127\.0\.0\.1):(\d+)/i)?.[1] ?? 0) || null;
  return {
    text,
    url: device ?? signIn ?? urls[0] ?? null,
    code,
    callbackPort: port,
    deviceUnavailable: wantedDevice && !device && (!!signIn || !!port),
  };
}

/**
 * Checks an address pasted from a browser on another device after a browser sign-in: the page that would not load
 * (`http://localhost:1455/auth/callback?code=…`). Returns the local URL to call on this machine, or an error.
 */
export function callbackUrl(pasted: string, port: number | null): { url: string } | { error: string } {
  let u: URL;
  try {
    u = new URL(pasted.trim());
  } catch {
    return { error: 'That is not a web address. Copy the whole address from the browser bar.' };
  }
  if (!['localhost', '127.0.0.1'].includes(u.hostname))
    return { error: 'Paste the address that starts with http://localhost, the page that would not load.' };
  if (!u.searchParams.get('code'))
    return { error: 'That address has no sign-in code in it. Finish signing in first, then copy the address.' };
  const p = Number(u.port || 80);
  if (!port || p !== port) return { error: `This sign-in is waiting on port ${port ?? '?'}; start it again.` };
  return { url: `http://127.0.0.1:${p}${u.pathname}${u.search}` };
}
