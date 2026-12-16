/**
 * Linux: installs a launcher for this checkout so the dock, app grid and alt-tab show the Shipwright logo.
 * Copies resources/icons/<n>x<n>.png into ~/.local/share/icons/hicolor and writes
 * ~/.local/share/applications/shipwright.desktop (StartupWMClass matches the window class). Re-run after
 * `python3 scripts/brand-icons.py`. Remove with `bun scripts/install-desktop-entry.ts --remove`.
 *
 *     bun apps/desktop/scripts/install-desktop-entry.ts
 */
import { copyFileSync, existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';

const desktopDir = resolve(import.meta.dir, '..');
const share = join(homedir(), '.local', 'share');
const entry = join(share, 'applications', 'shipwright.desktop');
const sizes = [16, 24, 32, 48, 64, 128, 256, 512];
const iconFile = (n: number) => join(share, 'icons', 'hicolor', `${n}x${n}`, 'apps', 'shipwright.png');

if (process.argv.includes('--remove')) {
  rmSync(entry, { force: true });
  for (const n of sizes) rmSync(iconFile(n), { force: true });
  console.log('Removed the Shipwright launcher and icons.');
  process.exit(0);
}

for (const n of sizes) {
  const src = join(desktopDir, 'resources', 'icons', `${n}x${n}.png`);
  if (!existsSync(src)) throw new Error(`Missing ${src}: run python3 scripts/brand-icons.py first`);
  mkdirSync(dirname(iconFile(n)), { recursive: true });
  copyFileSync(src, iconFile(n));
}
// Launches this checkout's dev build (electron-vite), the same as `bun run dev` in apps/desktop.
const bun = process.execPath;
mkdirSync(dirname(entry), { recursive: true });
writeFileSync(
  entry,
  [
    '[Desktop Entry]',
    'Type=Application',
    'Name=Shipwright',
    'Comment=Agentic app factory',
    `Exec=sh -c 'cd "${desktopDir}" && "${bun}" run dev'`,
    'Icon=shipwright',
    'Terminal=false',
    'Categories=Development;',
    'StartupWMClass=shipwright',
    '',
  ].join('\n'),
);
console.log(`Installed ${entry} and icons (${sizes.join(', ')} px).`);
