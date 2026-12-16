import { join } from 'node:path';
import { summarizeAgentText } from '@shipwright/shared';
import { app, BrowserWindow, Notification, protocol, shell } from 'electron';
import { createIPCHandler } from 'electron-trpc/main';
import { stopAdminServers } from './analyticsapi';
import { createApi } from './api';
import { DESIGN_SCHEME, designResponse } from './design';
import { createEngine } from './engine';
import { desktopAlert, notifyPrefs } from './notifyprefs';
import { t } from './trpc';

// Read-only image protocol for the design viewer: shipwright-design://<appId>/<path inside docs/06-design>.
// It must be registered before the app is ready.
protocol.registerSchemesAsPrivileged([
  { scheme: DESIGN_SCHEME, privileges: { standard: true, secure: true, supportFetchAPI: true } },
]);

/** The app icon, built from the logo exported from Pencil (resources/brand, see scripts/brand-icons.py). */
const ICON = join(app.getAppPath(), 'resources', 'icon.png');
// Linux: setDesktopName makes the window class "shipwright", matching shipwright.desktop (scripts/install-desktop-entry.ts), so
// docks and app switchers show the Shipwright icon instead of the default one.
if (process.platform === 'linux') app.setDesktopName('shipwright.desktop');
// Grayscale text antialiasing, as the Pencil frames (and macOS) render Geist. Subpixel (LCD) text on Linux and
// Windows gives light-on-dark text coloured fringes and makes it look a weight heavier. Must be set before ready.
if (process.platform !== 'darwin') app.commandLine.appendSwitch('disable-lcd-text');

async function main(): Promise<void> {
  await app.whenReady();
  const engine = await createEngine();
  const api = createApi(engine);
  createIPCHandler({ router: api });
  // Field tests (scripts/field-test.ts) drive the real app from Playwright's main-process evaluate: the same tRPC
  // procedures the screens call. Off unless the launcher sets SHIPWRIGHT_DRIVER=1; nothing is exposed to pages.
  if (process.env.SHIPWRIGHT_DRIVER === '1')
    (globalThis as { __shipwright?: unknown }).__shipwright = { engine, call: t.createCallerFactory(api)({}) };
  protocol.handle(DESIGN_SCHEME, (req) => {
    const url = new URL(req.url);
    // Standard-scheme hosts are lowercased; app ids are lowercase already.
    const found = engine.store.apps().find((a) => a.id.toLowerCase() === url.hostname);
    if (req.method !== 'GET' || !found) return new Response('Not found', { status: 404 });
    return designResponse(found.path, url.pathname);
  });

  const win = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 960,
    minHeight: 640,
    backgroundColor: '#111113', // dark bg token: the default theme, so a resize never flashes light
    title: 'Shipwright',
    icon: ICON,
    show: false,
    webPreferences: {
      // Sandboxed: the preload (CommonJS, see electron.vite.config.ts) only bridges ipcRenderer; pages get no Node.
      preload: join(import.meta.dirname, '../preload/index.cjs'),
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
    },
  });
  win.once('ready-to-show', () => {
    win.maximize();
    win.show();
  });
  const isWeb = (url: string) => /^(https?|mailto):/i.test(url);
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (isWeb(url)) void shell.openExternal(url);
    return { action: 'deny' };
  });
  // A plain link to a web page (idea sources, references, docs, agent text) opens in the browser instead of
  // replacing Shipwright's own page.
  win.webContents.on('will-navigate', (e, url) => {
    const own = url.startsWith('file:') || url.startsWith(process.env.ELECTRON_RENDERER_URL ?? '\u0000');
    if (own) return;
    e.preventDefault();
    if (isWeb(url)) void shell.openExternal(url);
  });
  // Desktop alerts for everything Shipwright tells you (gates, failures, retries, handoffs, finished work). The
  // in-app feed shows them too. Set SHIPWRIGHT_NO_OS_NOTIFY=1 to keep them in-app only (tests).
  const liveAlerts = new Set<Notification>();
  if (Notification.isSupported() && !process.env.SHIPWRIGHT_NO_OS_NOTIFY)
    engine.store.onNotify((n) => {
      // Settings › Notifications: all, only what needs you, or off; quiet hours; silent.
      const prefs = notifyPrefs(engine.store);
      if (!desktopAlert(n, prefs)) return;
      const appName = n.appId ? engine.store.apps().find((a) => a.id === n.appId)?.name : null;
      const alert = new Notification({
        title: appName ? `${appName} · ${n.source}` : `Shipwright · ${n.source}`,
        // Agents' replies can be a page of markdown: the alert shows the question or first sentence.
        body: summarizeAgentText(n.text).summary || n.text,
        icon: ICON,
        silent: prefs.silent,
      });
      // Keep a reference until it is clicked or closed: a collected Notification loses its click handler, so the
      // click would only raise the window (or do nothing) instead of opening the page.
      liveAlerts.add(alert);
      const drop = () => liveAlerts.delete(alert);
      alert.on('close', drop);
      alert.on('failed', drop);
      alert.on('click', () => {
        drop();
        if (win.isMinimized()) win.restore();
        win.show();
        win.focus();
        engine.store.markRead(n.id);
        win.webContents.send('shipwright:navigate', n.link ?? (n.appId ? `/apps/${n.appId}` : '/'));
      });
      alert.show();
    });
  if (process.env.ELECTRON_RENDERER_URL) await win.loadURL(process.env.ELECTRON_RENDERER_URL);
  else await win.loadFile(join(import.meta.dirname, '../renderer/index.html'));

  app.on('window-all-closed', () => {
    stopAdminServers();
    engine.close();
    app.quit();
  });
}

void main();
