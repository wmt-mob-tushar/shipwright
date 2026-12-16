import { accessSync, constants, realpathSync, statSync } from 'node:fs';
import { extname, isAbsolute } from 'node:path';

/**
 * What Shipwright hands to the system opener (`shell.openPath`, i.e. xdg-open / Finder / Explorer). Folders are fine;
 * files only when they are documents, data or images and not executable. Agents write the files we open (docs,
 * transcripts, notes), and on Linux "opening" a .desktop file, a script or an executable can run it.
 */
const SAFE_EXT = new Set([
  '.md',
  '.markdown',
  '.txt',
  '.log',
  '.json',
  '.jsonl',
  '.yaml',
  '.yml',
  '.toml',
  '.csv',
  '.pdf',
  '.png',
  '.jpg',
  '.jpeg',
  '.webp',
  '.gif',
  '.svg',
  '.pen',
]);

export function openablePath(path: string): { ok: true } | { ok: false; reason: string } {
  if (!isAbsolute(path)) return { ok: false, reason: 'Only absolute paths open from Shipwright' };
  let st: ReturnType<typeof statSync>;
  try {
    st = statSync(path); // follows symlinks: what is checked is what opens
  } catch {
    return { ok: false, reason: 'Not found' };
  }
  if (st.isDirectory()) return { ok: true };
  if (!st.isFile()) return { ok: false, reason: 'Not a file or folder' };
  // Both the name asked for and the real file behind any symlink must be a safe type.
  for (const p of [path, realpathSync(path)])
    if (!SAFE_EXT.has(extname(p).toLowerCase()))
      return {
        ok: false,
        reason: `Shipwright does not open ${extname(p) || 'extensionless'} files; open the folder instead`,
      };
  try {
    accessSync(path, constants.X_OK);
    return { ok: false, reason: 'That file is executable; Shipwright will not open it' };
  } catch {
    return { ok: true };
  }
}

/** `shell.openPath` behind `openablePath`; resolves to '' on success or the reason, as openPath does. */
export async function safeOpenPath(path: string, open: (p: string) => Promise<string>): Promise<string> {
  const ok = openablePath(path);
  return ok.ok ? open(path) : ok.reason;
}
