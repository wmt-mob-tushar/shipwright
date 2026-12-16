import { contextBridge, ipcRenderer } from 'electron';

// electron-trpc registers its own preload on the default session; this one only exposes harmless facts and the
// "open this page" signal sent when you click a desktop notification.
contextBridge.exposeInMainWorld('shipwright', {
  platform: process.platform,
  user: process.env.USER ?? process.env.USERNAME ?? 'you',
  onNavigate: (fn: (path: string) => void) => {
    const listener = (_e: unknown, path: string) => fn(path);
    ipcRenderer.on('shipwright:navigate', listener);
    return () => ipcRenderer.removeListener('shipwright:navigate', listener);
  },
});
